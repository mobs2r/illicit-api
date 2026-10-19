'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { formatClassicStatus, classicSessionStatus, CLASSIC_STATUS_SQL } = require('./status');

test('status names active CS:S and 1.6 sessions and hides lock times', () => {
  assert.equal(formatClassicStatus([
    { game_id: 'css', status: 'active', ends_at: 'secret' },
    { game_id: 'cs16', status: 'created' }
  ]), 'Counter-Strike: Source: active Locked Launch session.\nCounter-Strike 1.6: active Locked Launch session.');
  assert.equal(formatClassicStatus([{ game_id: 'cs2', status: 'active' }, { game_id: 'css', status: 'ended' }]), '');
  assert.match(CLASSIC_STATUS_SQL, /public\.locked_launch_sessions/);
  assert.doesNotMatch(CLASSIC_STATUS_SQL, /ends_at|bridge_token|chaster_lock/);
});

test('status lookup failure does not break the shared bot reply', async () => {
  assert.equal(await classicSessionStatus({ pool: { query: async () => { throw new Error('db'); } } }, '76561197960290419'), '');
  const text = await classicSessionStatus({
    pool: { query: async () => ({ rows: [{ game_id: 'cs16', status: 'active' }] }) }
  }, '76561197960290419');
  assert.match(text, /Counter-Strike 1\.6: active Locked Launch session\./);
});
