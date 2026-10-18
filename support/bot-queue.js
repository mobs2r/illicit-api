'use strict';

function createBotQueue({ concurrency = 1, max = 100 } = {}) {
  const cap = Number.isFinite(max) && max > 0 ? Math.floor(max) : 100;
  const lanes = new Map();
  function lane(botId) {
    const id = String(botId);
    let state = lanes.get(id);
    if (!state) {
      state = { active: 0, queue: [], stopped: false, controllers: new Set(), dropped: 0 };
      lanes.set(id, state);
    }
    return state;
  }
  function pump(botId) {
    const state = lanes.get(String(botId));
    if (!state || state.stopped) return;
    while (state.active < concurrency && state.queue.length) {
      const job = state.queue.shift();
      const controller = new AbortController();
      state.controllers.add(controller);
      state.active += 1;
      Promise.resolve()
        .then(() => job(controller.signal))
        .catch(() => {})
        .finally(() => {
          state.controllers.delete(controller);
          state.active -= 1;
          if (state.stopped && state.active === 0) lanes.delete(String(botId));
          else pump(botId);
        });
    }
  }
  function enqueue(botId, job) {
    const state = lane(botId);
    if (state.stopped) return false;
    if (state.queue.length >= cap) {
      state.queue.shift();
      state.dropped += 1;
    }
    state.queue.push(job);
    pump(botId);
    return true;
  }
  function stop(botId) {
    const state = lanes.get(String(botId));
    if (!state) return;
    state.stopped = true;
    state.queue.length = 0;
    for (const controller of state.controllers) controller.abort();
    if (state.active === 0) lanes.delete(String(botId));
  }
  function resume(botId) {
    const state = lanes.get(String(botId));
    if (state) state.stopped = false;
  }
  return { enqueue, stop, resume, lanes };
}

function scheduleAfterCommit(work) {
  setImmediate(() => {
    Promise.resolve().then(work).catch(() => {});
  });
}

module.exports = { createBotQueue, scheduleAfterCommit };
