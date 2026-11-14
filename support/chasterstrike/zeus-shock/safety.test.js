'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

const { loadConfigFiles, normalizeConfig, publicConfig } = require('./config');
const { parseConsoleLine } = require('./detect');
const { createLogger } = require('./log');
const { APP_NAME, OPERATE_URL, buildOperateBody, operate } = require('./pishock');
const { createCore } = require('./runtime');
const { createDispatcher, createGate } = require('./safety');

const WEARER = '76561197960265839';
const ENEMY = '76561197960265950';
const LINES = require('./fixtures/console-lines.json');
const GSI_DEATH = require('./fixtures/gsi-local-death.json');
const SECRET = {
  username: 'wearername',
  apiKey: 'secret-key-value',
  code: 'SHARECODE123'
};

function zeusLine() {
  return LINES.find((sample) => sample.name === 'zeus kill of the local player');
}

function rifleLine() {
  return LINES.find((sample) => sample.name === 'ak47 headshot of the local player');
}

function attackLine() {
  return LINES.find((sample) => sample.name === 'fatal zeus attack');
}

function mockFetch(calls, text = 'Operation Succeeded.') {
  return async (url, options) => {
    calls.push({
      url,
      method: options.method,
      headers: options.headers,
      body: JSON.parse(options.body)
    });
    return { ok: true, status: 200, text: async () => text };
  };
}

function liveSettings(overrides = {}) {
  return {
    dryRun: false,
    mode: 'shock',
    intensity: 80,
    duration: 9,
    maxIntensity: 25,
    maxDuration: 2,
    cooldownSeconds: 10,
    correlationWindowMs: 5000,
    localPlayerName: 'Wearer',
    localSteamId: WEARER,
    ...SECRET,
    ...overrides
  };
}

test('intensity, duration, and cooldown cannot pass the hard caps', () => {
  const normalized = normalizeConfig({
    intensity: 500,
    duration: 99,
    maxIntensity: 250,
    maxDuration: 40,
    cooldownSeconds: 0,
    correlationWindowMs: 10,
    dryRun: false,
    mode: 'shock'
  });
  assert.deepEqual(normalized.errors, []);
  assert.equal(normalized.config.maxIntensity, 100);
  assert.equal(normalized.config.intensity, 100);
  assert.equal(normalized.config.maxDuration, 15);
  assert.equal(normalized.config.duration, 15);
  assert.equal(normalized.config.cooldownSeconds, 1);
  assert.equal(normalized.config.correlationWindowMs, 500);
  assert.equal(normalized.config.dryRun, false);
});

test('a wearer cap is applied under the absolute cap', () => {
  const normalized = normalizeConfig({ intensity: 80, duration: 9, maxIntensity: 25, maxDuration: 2 });
  assert.equal(normalized.config.intensity, 25);
  assert.equal(normalized.config.duration, 2);
  assert.equal(normalized.config.dryRun, true);
  assert.equal(normalized.config.mode, 'shock');
});

test('an unknown mode fails closed', () => {
  const normalized = normalizeConfig({ mode: 'explode', dryRun: false });
  assert.equal(normalized.config.mode, null);
  assert.equal(normalized.config.dryRun, true);
  assert.ok(normalized.errors.some((error) => error.includes('mode')));
});

test('example config stays in dry-run and does not embed credentials', () => {
  const example = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.example.json'), 'utf8'));
  const normalized = normalizeConfig(example);
  assert.deepEqual(normalized.errors, []);
  assert.equal(normalized.config.dryRun, true);
  assert.equal(normalized.config.username, '');
  assert.equal(normalized.config.apiKey, '');
  assert.equal(normalized.config.code, '');
  const printed = JSON.stringify(publicConfig(normalized.config));
  assert.equal(printed.includes('apiKey'), false);
  assert.equal(publicConfig({ ...normalized.config, ...SECRET }).credentialsSet, true);
  assert.equal(JSON.stringify(publicConfig({ ...normalized.config, ...SECRET })).includes(SECRET.apiKey), false);
});

test('env overrides config.json and never requires the example file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-config-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    dryRun: true,
    intensity: 10,
    username: 'from-file',
    apiKey: 'file-key-value',
    code: 'FILECODE'
  }));
  fs.writeFileSync(path.join(dir, '.env'), 'CHASTERSTRIKE_INTENSITY=40\nPISHOCK_USERNAME=from-dotenv\n');
  const loaded = loadConfigFiles(dir, {
    CHASTERSTRIKE_CONFIG: path.join(dir, 'config.json'),
    CHASTERSTRIKE_DRY_RUN: 'false',
    CHASTERSTRIKE_INTENSITY: '80',
    CHASTERSTRIKE_MAX_INTENSITY: '25',
    PISHOCK_CODE: 'ENVCODE123'
  });
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.config.dryRun, false);
  assert.equal(loaded.config.intensity, 25);
  assert.equal(loaded.config.username, 'from-dotenv');
  assert.equal(loaded.config.apiKey, 'file-key-value');
  assert.equal(loaded.config.code, 'ENVCODE123');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('invalid config.json is rejected without echoing the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-config-'));
  fs.writeFileSync(path.join(dir, 'config.json'), '{ "apiKey": "secret-key-value" ');
  const loaded = loadConfigFiles(dir, { CHASTERSTRIKE_CONFIG: path.join(dir, 'config.json') });
  assert.ok(loaded.errors.some((error) => error.includes('not valid JSON')));
  assert.equal(loaded.errors.join('\n').includes('secret-key-value'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('one trigger per death and the cooldown both hold', () => {
  const clock = { t: 10_000 };
  const gate = createGate(10_000, () => clock.t);
  assert.equal(gate.attempt('death-1').ok, true);
  assert.equal(gate.attempt('death-1').reason, 'already-triggered');
  assert.equal(gate.attempt('death-2').reason, 'cooldown');
  clock.t += 10_000;
  assert.equal(gate.attempt('death-2').reason, 'already-triggered');
  assert.equal(gate.attempt('death-3').ok, true);
});

test('operate body matches the PiShock contract and refuses out-of-range values', async () => {
  const body = buildOperateBody({ ...SECRET, op: 0, intensity: 25, duration: 2 });
  assert.equal(body.Name, APP_NAME);
  assert.equal(body.Op, '0');
  assert.equal(body.Intensity, '25');
  assert.equal(body.Duration, '2');
  const beep = buildOperateBody({ ...SECRET, op: 2, duration: 1 });
  assert.equal(beep.Op, '2');
  assert.equal(Object.hasOwn(beep, 'Intensity'), false);
  const calls = [];
  await assert.rejects(() => operate({ ...SECRET, op: 0, intensity: 101, duration: 1, fetchImpl: mockFetch(calls) }));
  await assert.rejects(() => operate({ ...SECRET, op: 0, intensity: 1, duration: 16, fetchImpl: mockFetch(calls) }));
  await assert.rejects(() => operate({ ...SECRET, op: 3, intensity: 1, duration: 1, fetchImpl: mockFetch(calls) }));
  assert.equal(calls.length, 0);
});

test('dry-run and missing credentials do not call PiShock', async () => {
  const calls = [];
  const dry = createDispatcher({
    settings: liveSettings({ dryRun: true }),
    fetchImpl: mockFetch(calls),
    now: () => 0
  });
  const dryResult = await dry.trigger({ deathId: 'd1', source: 'test', weapon: 'taser', victim: { name: 'Wearer' } });
  assert.equal(dryResult.sent, false);
  assert.equal(dryResult.dryRun, true);
  const missing = createDispatcher({
    settings: liveSettings(),
    secrets: { username: '', apiKey: '', code: '', complete: false },
    fetchImpl: mockFetch(calls),
    now: () => 0
  });
  const missingResult = await missing.trigger({ deathId: 'd2', source: 'test', weapon: 'taser' });
  assert.equal(missingResult.reason, 'missing-credentials');
  assert.equal(calls.length, 0);
});

test('a rejected or failed shock is not retried for the same death', async () => {
  const calls = [];
  let fail = true;
  const dispatcher = createDispatcher({
    settings: liveSettings(),
    fetchImpl: async () => {
      calls.push(1);
      if (fail) throw new Error('socket hang up secret-key-value');
      return { ok: false, status: 200, text: async () => 'Not Authorized.' };
    },
    log: createLogger({ sink() {}, secrets: SECRET }),
    now: () => 50_000
  });
  const first = await dispatcher.trigger({ deathId: 'same', source: 'test', weapon: 'taser' });
  assert.equal(first.sent, false);
  fail = false;
  const second = await dispatcher.trigger({ deathId: 'same', source: 'test', weapon: 'taser' });
  assert.equal(second.reason, 'already-triggered');
  assert.equal(calls.length, 1);
});

test('logs keep username, api key, and share code out', async () => {
  const lines = [];
  const calls = [];
  const log = createLogger({ sink: (line) => lines.push(line), secrets: SECRET });
  log.write('info', 'leaked secret-key-value wearername SHARECODE123', { apiKey: SECRET.apiKey, weapon: 'taser' });
  const dispatcher = createDispatcher({
    settings: liveSettings({ mode: 'vibrate', intensity: 10, duration: 1, maxIntensity: 25, maxDuration: 2 }),
    secrets: { ...SECRET, complete: true },
    fetchImpl: mockFetch(calls, 'Operation Succeeded. secret-key-value'),
    log,
    now: () => 80_000
  });
  const result = await dispatcher.trigger({
    deathId: 'logged',
    source: 'test',
    weapon: 'taser',
    victim: { name: 'Wearer' },
    attacker: { name: 'Enemy' }
  });
  assert.equal(result.sent, true);
  assert.equal(calls[0].url, OPERATE_URL);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.equal(calls[0].body.Name, 'Chaster-Strike');
  assert.equal(calls[0].body.Op, '1');
  assert.equal(calls[0].body.Intensity, '10');
  assert.equal(calls[0].body.Apikey, SECRET.apiKey);
  const written = lines.join('\n');
  assert.equal(written.includes(SECRET.apiKey), false);
  assert.equal(written.includes(SECRET.username), false);
  assert.equal(written.includes(SECRET.code), false);
  assert.equal(written.includes('[redacted]'), true);
  assert.equal(written.includes('taser'), true);
});

test('test beep sends op 2 during dry-run and does not shock', async () => {
  const calls = [];
  const dispatcher = createDispatcher({
    settings: liveSettings({ dryRun: true, mode: 'shock', intensity: 40, maxIntensity: 40, duration: 1, maxDuration: 2 }),
    fetchImpl: mockFetch(calls),
    now: () => 0
  });
  const result = await dispatcher.testBeep();
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.Op, '2');
  assert.equal(calls[0].body.Duration, '1');
  assert.equal(Object.hasOwn(calls[0].body, 'Intensity'), false);
  assert.equal(calls[0].body.Name, APP_NAME);
  const blocked = await dispatcher.trigger({ deathId: 'dry', source: 'test', weapon: 'taser' });
  assert.equal(blocked.sent, false);
  assert.equal(calls.length, 1);
});

test('a signed-out companion does not call PiShock', async () => {
  const calls = [];
  const dispatcher = createDispatcher({
    settings: liveSettings({ dryRun: false }),
    fetchImpl: mockFetch(calls),
    now: () => 0,
    signedIn: false
  });
  const result = await dispatcher.trigger({ deathId: 'out', source: 'test', weapon: 'taser' });
  const beep = await dispatcher.testBeep();
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'signed-out');
  assert.equal(beep.sent, false);
  assert.equal(beep.reason, 'signed-out');
  assert.equal(calls.length, 0);
});

test('end to end: only a correlated local zeus death is sent, and the caps stick', async () => {
  const calls = [];
  const lines = [];
  const clock = { t: 0 };
  const log = createLogger({ sink: (line) => lines.push(line), secrets: SECRET });
  const core = createCore({
    settings: liveSettings(),
    fetchImpl: mockFetch(calls),
    log,
    now: () => clock.t
  });
  assert.equal(core.config.intensity, 25);
  assert.equal(core.config.duration, 2);
  assert.equal(core.errors.length, 0);

  await core.correlator.onGsi(GSI_DEATH[0], clock.t);
  clock.t = 1000;
  await core.correlator.onGsi(GSI_DEATH[1], clock.t);
  clock.t = 1200;
  const rifle = rifleLine();
  await core.correlator.onLine(parseConsoleLine(rifle.line), rifle.line, clock.t);
  assert.equal(calls.length, 0);

  clock.t = 1400;
  const zeus = zeusLine();
  const attack = attackLine();
  await core.correlator.onLine(parseConsoleLine(zeus.line), zeus.line, clock.t);
  await core.correlator.onLine(parseConsoleLine(attack.line), attack.line, clock.t);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.Op, '0');
  assert.equal(calls[0].body.Intensity, '25');
  assert.equal(calls[0].body.Duration, '2');
  assert.equal(calls[0].body.Username, SECRET.username);

  clock.t = 2000;
  await core.correlator.onGsi({
    provider: { name: 'Counter-Strike 2', appid: 730, steamid: WEARER },
    player: {
      steamid: WEARER,
      name: 'Wearer',
      state: { health: 100 },
      match_stats: { deaths: 2 }
    }
  }, clock.t);
  clock.t = 3000;
  await core.correlator.onGsi({
    provider: { name: 'Counter-Strike 2', appid: 730, steamid: WEARER },
    player: {
      steamid: WEARER,
      name: 'Wearer',
      state: { health: 0 },
      match_stats: { deaths: 3 }
    },
    previously: { player: { state: { health: 100 }, match_stats: { deaths: 2 } } },
    allplayers: {
      [ENEMY]: { weapons: { weapon_2: { name: 'weapon_taser', state: 'active' } } }
    }
  }, clock.t);
  await core.correlator.onLine(parseConsoleLine(zeus.line), `${zeus.line} `, clock.t);
  assert.equal(calls.length, 1);

  clock.t = 20_000;
  await core.correlator.onGsi({
    provider: { name: 'Counter-Strike 2', appid: 730, steamid: WEARER },
    player: {
      steamid: WEARER,
      name: 'Wearer',
      state: { health: 100 },
      match_stats: { deaths: 3 }
    }
  }, clock.t);
  clock.t = 21_000;
  await core.correlator.onGsi({
    provider: { name: 'Counter-Strike 2', appid: 730, steamid: WEARER },
    player: {
      steamid: WEARER,
      name: 'Wearer',
      state: { health: 0 },
      match_stats: { deaths: 4 }
    },
    previously: { player: { state: { health: 50 }, match_stats: { deaths: 3 } } }
  }, clock.t);
  await core.correlator.onLine(parseConsoleLine(zeus.line), `${zeus.line}  `, clock.t);
  assert.equal(calls.length, 2);
  assert.equal(lines.join('\n').includes(SECRET.apiKey), false);
});
