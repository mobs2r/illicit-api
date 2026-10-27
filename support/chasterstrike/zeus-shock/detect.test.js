'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

const { createCorrelator } = require('./correlate');
const {
  diffGsi,
  parseConsoleLine,
  playerMatches,
  steamIdsEqual,
  toAccountId
} = require('./detect');
const { createGsiServer, evaluateGsiRequest } = require('./gsi');
const { consumeAppend, createTailer } = require('./tail');

const WEARER = '76561197960265839';
const ENEMY = '76561197960265950';
const LINES = require('./fixtures/console-lines.json');
const GSI_DEATH = require('./fixtures/gsi-local-death.json');

function gsi({
  steam = WEARER,
  name = 'Wearer',
  health = 100,
  deaths = 0,
  prevHealth,
  prevDeaths,
  playerSteam,
  playerName,
  weapons,
  allplayers,
  appid = 730
} = {}) {
  const payload = {
    provider: { name: 'Counter-Strike 2', appid, steamid: steam, timestamp: 1710000000 },
    player: {
      steamid: playerSteam || steam,
      name: playerName || name,
      team: 'CT',
      activity: 'playing',
      state: { health, armor: 0, helmet: false, flashed: 0, burning: 0, money: 0, round_kills: 0 },
      match_stats: { kills: 0, assists: 0, deaths, mvps: 0, score: 0 }
    }
  };
  if (weapons) payload.player.weapons = weapons;
  if (allplayers) payload.allplayers = allplayers;
  if (prevHealth != null || prevDeaths != null) {
    payload.previously = { player: {} };
    if (prevHealth != null) payload.previously.player.state = { health: prevHealth };
    if (prevDeaths != null) payload.previously.player.match_stats = { deaths: prevDeaths };
  }
  return payload;
}

function feed(state, payload) {
  const diff = diffGsi(state, payload);
  return diff;
}

test('console fixtures distinguish zeus deaths, other deaths, and non-deaths', () => {
  assert.ok(LINES.length >= 10);
  for (const sample of LINES) {
    const parsed = parseConsoleLine(sample.line);
    assert.equal(parsed.type, sample.type, sample.name);
    if (sample.type === 'ignore') continue;
    assert.equal(parsed.zeus, sample.zeus, sample.name);
    assert.equal(parsed.fatal, sample.fatal, sample.name);
    assert.equal(parsed.suicide, sample.suicide, sample.name);
    assert.equal(parsed.victim.name, sample.victimName, sample.name);
    assert.equal(toAccountId(parsed.victim.steamId), sample.victimAccount, sample.name);
    if (sample.attackerAccount) assert.equal(toAccountId(parsed.attacker.steamId), sample.attackerAccount, sample.name);
    if (sample.weapon) assert.equal(parsed.weapon, sample.weapon, sample.name);
  }
});

test('steam id forms for the wearer compare equal', () => {
  assert.equal(toAccountId(WEARER), '111');
  assert.equal(toAccountId('[U:1:111]'), '111');
  assert.equal(toAccountId('STEAM_1:1:55'), '111');
  assert.equal(toAccountId(ENEMY), '222');
  assert.equal(steamIdsEqual(WEARER, 'STEAM_1:1:55'), true);
  assert.equal(steamIdsEqual(WEARER, ENEMY), false);
  assert.equal(steamIdsEqual('BOT', WEARER), false);
});

test('steam id is authoritative when both sides have one', () => {
  assert.equal(playerMatches(
    { name: 'Wearer', steamId: '[U:1:222]' },
    { name: 'Wearer', steamId: WEARER }
  ), false);
  assert.equal(playerMatches(
    { name: 'Renamed', steamId: 'STEAM_1:1:55' },
    { name: 'Wearer', steamId: WEARER }
  ), true);
  assert.equal(playerMatches({ name: 'wearer', steamId: '' }, { name: 'Wearer', steamId: '' }), true);
});

test('gsi fixture death does not attribute a zeus from inventory or allplayers', () => {
  let state = null;
  const deaths = [];
  for (const payload of GSI_DEATH) {
    const diff = feed(state, payload);
    state = diff.state;
    if (diff.death) deaths.push(diff.death);
  }
  assert.equal(deaths.length, 1);
  assert.equal(deaths[0].health, 0);
  assert.equal(deaths[0].previousHealth, 100);
  assert.equal(deaths[0].deaths, 2);
  assert.equal(deaths[0].implied, false);
  assert.equal(deaths[0].id, 'gsi:111:2');
  assert.equal(Object.hasOwn(deaths[0], 'weapon'), false);
  assert.equal(JSON.stringify(deaths[0]).includes('taser'), false);
  assert.equal(JSON.stringify(deaths[0]).includes('allplayers'), false);
});

test('a health drop that stays above zero is not a death', () => {
  let state = null;
  state = feed(state, gsi({ health: 100, deaths: 1 })).state;
  const diff = feed(state, gsi({ health: 40, deaths: 1, prevHealth: 100 }));
  assert.equal(diff.death, null);
});

test('joining while already dead is not a new death', () => {
  const diff = feed(null, gsi({ health: 0, deaths: 2 }));
  assert.equal(diff.death, null);
});

test('a deaths-counter update for the same corpse is still one death', () => {
  let state = feed(null, gsi({ health: 100, deaths: 1 })).state;
  const first = feed(state, gsi({ health: 0, deaths: 1, prevHealth: 100 }));
  assert.ok(first.death);
  const second = feed(first.state, gsi({ health: 0, deaths: 2, prevDeaths: 1 }));
  assert.equal(second.death, null);
  const respawn = feed(second.state, gsi({ health: 100, deaths: 2 }));
  const again = feed(respawn.state, gsi({ health: 0, deaths: 3, prevHealth: 100, prevDeaths: 2 }));
  assert.equal(again.death && again.death.id, 'gsi:111:3');
});

test('a spectated player dying is not the local player, and their zeus is ignored', () => {
  let state = feed(null, gsi({ health: 0, deaths: 2, prevHealth: 100, prevDeaths: 1 })).state;
  const watched = feed(state, gsi({
    playerSteam: ENEMY,
    playerName: 'Enemy',
    health: 0,
    deaths: 1,
    prevHealth: 80,
    allplayers: {
      [ENEMY]: {
        name: 'Enemy',
        weapons: { weapon_2: { name: 'weapon_taser', state: 'active' } }
      }
    }
  }));
  assert.equal(watched.death, null);
});

test('switching from a living local player to another living player counts as a death with no weapon', () => {
  let state = feed(null, gsi({ health: 80, deaths: 1 })).state;
  const diff = feed(state, gsi({
    playerSteam: ENEMY,
    playerName: 'Enemy',
    health: 100,
    weapons: { weapon_2: { name: 'weapon_taser', state: 'active' } }
  }));
  assert.equal(diff.death && diff.death.implied, true);
  assert.equal(JSON.stringify(diff.death).includes('taser'), false);
});

test('a different game appid is ignored', () => {
  const diff = feed(null, gsi({ appid: 570, health: 0, prevHealth: 100 }));
  assert.equal(diff.ignored, 'wrong-app');
  assert.equal(diff.death, null);
});

test('correlator fires only for a local zeus death', async () => {
  const triggers = [];
  const notes = [];
  const correlator = createCorrelator({
    identity: { name: 'Wearer', steamId: WEARER },
    windowMs: 5000,
    onZeusDeath: async (death) => { triggers.push(death); },
    onNote: (message, fields) => notes.push({ message, ...fields })
  });
  const zeus = LINES.find((sample) => sample.name === 'zeus kill of the local player');
  const rifle = LINES.find((sample) => sample.name === 'ak47 headshot of the local player');
  const ownKill = LINES.find((sample) => sample.name === 'local player kills someone else with a zeus');
  const chat = LINES.find((sample) => sample.name === 'chat that mentions a taser kill');
  const graze = LINES.find((sample) => sample.name === 'non-lethal zeus hit');
  const suicide = LINES.find((sample) => sample.name === 'self zeus line');
  const attack = LINES.find((sample) => sample.name === 'fatal zeus attack');

  await correlator.onGsi(gsi({ health: 100, deaths: 1 }), 0);
  await correlator.onLine(parseConsoleLine(rifle.line), rifle.line, 100);
  await correlator.onLine(parseConsoleLine(chat.line), chat.line, 120);
  await correlator.onLine(parseConsoleLine(graze.line), graze.line, 140);
  await correlator.onLine(parseConsoleLine(ownKill.line), ownKill.line, 160);
  await correlator.onLine(parseConsoleLine(suicide.line), suicide.line, 180);
  assert.equal(triggers.length, 0);

  await correlator.onGsi(GSI_DEATH[1], 200);
  await correlator.onLine(parseConsoleLine(zeus.line), zeus.line, 400);
  await correlator.onLine(parseConsoleLine(attack.line), attack.line, 450);
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].source, 'gsi+console');
  assert.equal(triggers[0].weapon, 'taser');
  assert.equal(triggers[0].deathId, 'gsi:111:2');

  await correlator.tick(6000);
  assert.equal(triggers.length, 1);
  assert.equal(notes.some((note) => /shock/i.test(note.message) && /sent/i.test(note.message)), false);
});

test('a local gsi death with no weapon line does not shock', async () => {
  const triggers = [];
  const notes = [];
  const correlator = createCorrelator({
    identity: { name: 'Wearer', steamId: WEARER },
    windowMs: 5000,
    onZeusDeath: async (death) => { triggers.push(death); },
    onNote: (message) => notes.push(message)
  });
  await correlator.onGsi(gsi({ health: 100, deaths: 0 }), 0);
  await correlator.onGsi(gsi({ health: 0, deaths: 1, prevHealth: 100 }), 100);
  await correlator.tick(5200);
  assert.equal(triggers.length, 0);
  assert.ok(notes.some((message) => message.includes('weapon unknown')));
});

test('a zeus line before the gsi death still pairs inside the window', async () => {
  const triggers = [];
  const correlator = createCorrelator({
    identity: { steamId: '[U:1:111]', name: 'Wearer' },
    windowMs: 5000,
    onZeusDeath: async (death) => { triggers.push(death); }
  });
  const zeus = LINES.find((sample) => sample.name === 'steam2 ids for the same accounts');
  await correlator.onGsi({ provider: { name: 'Counter-Strike 2', appid: 730, steamid: WEARER } }, 0);
  await correlator.onLine(parseConsoleLine(zeus.line), zeus.line, 1000);
  assert.equal(triggers.length, 0);
  await correlator.onGsi(gsi({ health: 0, deaths: 4, prevHealth: 90, prevDeaths: 3 }), 2000);
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].source, 'gsi+console');
});

test('gsi connected with no matching death does not shock on a zeus line', async () => {
  const triggers = [];
  const correlator = createCorrelator({
    identity: { name: 'Wearer', steamId: WEARER },
    windowMs: 5000,
    onZeusDeath: async (death) => { triggers.push(death); }
  });
  const zeus = LINES.find((sample) => sample.name === 'zeus kill of the local player');
  await correlator.onGsi({ provider: { name: 'Counter-Strike 2', appid: 730, steamid: WEARER } }, 0);
  await correlator.onLine(parseConsoleLine(zeus.line), zeus.line, 10);
  await correlator.tick(5010);
  assert.equal(triggers.length, 0);
});

test('console-only mode shocks a configured player and ignores everyone else', async () => {
  const triggers = [];
  const correlator = createCorrelator({
    identity: { name: 'Wearer', steamId: WEARER },
    windowMs: 5000,
    onZeusDeath: async (death) => { triggers.push(death); }
  });
  const zeus = LINES.find((sample) => sample.name === 'zeus kill of the local player');
  const other = LINES.find((sample) => sample.name === 'local player kills someone else with a zeus');
  const rifle = LINES.find((sample) => sample.name === 'ak47 headshot of the local player');
  await correlator.onLine(parseConsoleLine(other.line), other.line, 0);
  await correlator.onLine(parseConsoleLine(rifle.line), rifle.line, 0);
  await correlator.onLine(parseConsoleLine(zeus.line), zeus.line, 0);
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].source, 'console');
});

test('console-only mode does nothing until the wearer is identified', async () => {
  const triggers = [];
  const correlator = createCorrelator({
    identity: { name: '', steamId: '' },
    windowMs: 5000,
    onZeusDeath: async (death) => { triggers.push(death); }
  });
  const zeus = LINES.find((sample) => sample.name === 'zeus kill of the local player');
  await correlator.onLine(parseConsoleLine(zeus.line), zeus.line, 0);
  assert.equal(triggers.length, 0);
});

test('a wrong-game payload does not turn on gsi pairing', async () => {
  const triggers = [];
  const correlator = createCorrelator({
    identity: { steamId: WEARER },
    windowMs: 1000,
    onZeusDeath: async (death) => { triggers.push(death); }
  });
  await correlator.onGsi(gsi({ appid: 570, health: 0, prevHealth: 10 }), 0);
  const zeus = LINES.find((sample) => sample.name === 'zeus kill of the local player');
  await correlator.onLine(parseConsoleLine(zeus.line), zeus.line, 10);
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].source, 'console');
});

test('tailer starts at end of file and then reads appended kill lines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-shock-'));
  const file = path.join(dir, 'console.log');
  const oldLine = LINES.find((sample) => sample.name === 'zeus kill of the local player').line;
  const newLine = LINES.find((sample) => sample.name === 'ak47 headshot of the local player').line;
  fs.writeFileSync(file, `${oldLine}\n`);
  const tailer = createTailer(file);
  const opened = tailer.poll();
  assert.equal(opened.status, 'opened');
  assert.equal(opened.skippedBytes, Buffer.byteLength(`${oldLine}\n`));
  fs.appendFileSync(file, `${newLine}\npartial`);
  const read = tailer.poll();
  assert.deepEqual(read.lines, [newLine]);
  fs.appendFileSync(file, ' line\n');
  const rest = tailer.poll();
  assert.deepEqual(rest.lines, ['partial line']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('consumeAppend keeps a trailing partial line', () => {
  const first = consumeAppend('', 'alpha\r\nbeta');
  assert.deepEqual(first.lines, ['alpha']);
  assert.equal(first.rest, 'beta');
  const second = consumeAppend(first.rest, '\n');
  assert.deepEqual(second.lines, ['beta']);
});

test('gsi request checks loopback, method, json, and token', () => {
  assert.equal(evaluateGsiRequest({ method: 'POST', remoteAddress: '8.8.8.8', rawBody: '{}', token: '' }).status, 403);
  assert.equal(evaluateGsiRequest({ method: 'GET', remoteAddress: '127.0.0.1', rawBody: '{}', token: '' }).status, 405);
  assert.equal(evaluateGsiRequest({ method: 'POST', remoteAddress: '::ffff:127.0.0.1', rawBody: '{', token: '' }).status, 400);
  const denied = evaluateGsiRequest({
    method: 'POST',
    remoteAddress: '127.0.0.1',
    rawBody: JSON.stringify({ auth: { token: 'nope-not-the-token' }, provider: { appid: 730 } }),
    token: 'correct-token-value'
  });
  assert.equal(denied.status, 401);
  const allowed = evaluateGsiRequest({
    method: 'POST',
    remoteAddress: '::1',
    rawBody: JSON.stringify({ auth: { token: 'correct-token-value' }, provider: { appid: 730 } }),
    token: 'correct-token-value'
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.payload.auth, undefined);
  assert.equal(allowed.payload.provider.appid, 730);
  const huge = evaluateGsiRequest({
    method: 'POST', remoteAddress: '127.0.0.1', rawBody: '{"a":"bbbbbbbb"}', token: '', maxBytes: 8
  });
  assert.equal(huge.status, 413);
});

test('gsi server accepts a localhost post and drops the auth token', async () => {
  const received = [];
  const gsi = createGsiServer({
    port: 0,
    token: 'abcdefghijklmnop',
    onPayload: (payload) => received.push(payload)
  });
  const address = await gsi.listen();
  try {
    const ok = await fetch(`http://127.0.0.1:${address.port}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth: { token: 'abcdefghijklmnop' }, provider: { appid: 730, steamid: WEARER } })
    });
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'ok');
    assert.equal(received.length, 1);
    assert.equal(received[0].auth, undefined);
    const denied = await fetch(`http://127.0.0.1:${address.port}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth: { token: 'wrong-token-value!' }, provider: { appid: 730 } })
    });
    assert.equal(denied.status, 401);
    assert.equal(received.length, 1);
  } finally {
    await gsi.close();
  }
});
