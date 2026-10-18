'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseBotCommand } = require('../../services/cs2-demo-resolver/command-parse');
const { createCommandGuard } = require('../../services/cs2-demo-resolver/command-guard');
const { createCommands } = require('../chasterstrike/commands');

const STEAM = '76561198000000000';

test('the shared grammar accepts tf2 views and the existing command limits', () => {
  assert.equal(parseBotCommand('!tf2').command, 'tf2');
  assert.equal(parseBotCommand('!tf2 last').command, 'tf2 last');
  assert.equal(parseBotCommand('!tf2 stats').command, 'tf2 stats');
  assert.equal(parseBotCommand('!tf2 foo').kind, 'unknown');
  const guard = createCommandGuard({ overrides: { perMinute: 1, cooldownMs: 0, duplicateWindowMs: 0, dailyCap: 10 }, log: () => {} });
  assert.equal(guard.consider('1', parseBotCommand('!tf2').command).allow, true);
  assert.equal(guard.consider('1', parseBotCommand('!tf2 stats').command).reason, 'minute');
});

test('tf2 commands answer without a CS2 session and status keeps the old text without the hook', async () => {
  const plain = createCommands({ pool: { query: async () => ({ rows: [] }) }, chasterApi: async () => ({}), steamIdentity: async () => null });
  assert.match(await plain.answer('status', STEAM, true), /No active linked session/);
  assert.match(await plain.answer('tf2', STEAM, true), /No active TF2 session/);
  const help = await plain.answer('help', STEAM, true);
  assert.match(help, /• !status.*\n• !last/);
  assert.match(help, /• !tf2 — last TF2 match/);
  assert.doesNotMatch(help, /omerta\.chat/);

  const hooked = createCommands({
    pool: { query: async () => ({ rows: [] }) },
    chasterApi: async () => ({}),
    steamIdentity: async () => null,
    tf2Command: async command => `ran ${command}`,
    tf2Status: async () => 'TF2: active session.'
  });
  assert.equal(await hooked.answer('tf2 stats', STEAM, false), 'ran tf2 stats');
  assert.equal(await hooked.answer('status', STEAM, true), 'TF2: active session.');
});

test('an active CS2 status appends the TF2 line', async () => {
  const commands = createCommands({
    pool: { query: async sql => {
      if (sql.includes('chasterstrike_extension_sessions')) return { rows: [{ session_id: 's1', lock_id: 'lock', chaster_user_id: 'user', account_id: STEAM }] };
      if (sql.includes('chasterstrike_card_preferences')) return { rows: [{ enabled: true, discreet: false, performance: true }] };
      if (sql.includes('chasterstrike_steam_connections')) return { rows: [{ connection_status: 'ready' }] };
      if (sql.includes('COUNT(*) FILTER')) return { rows: [{ queued: 0, processing: 0, failed: 0 }] };
      return { rows: [] };
    } },
    chasterApi: async () => ({ session: { lock: { _id: 'lock', status: 'locked', user: { _id: 'user', username: 'wearer' }, displayRemainingTime: true, hideTimeLogs: false } } }),
    steamIdentity: async id => id === 'user' ? STEAM : null,
    tf2Status: async () => 'TF2: active session.'
  });
  const text = await commands.answer('status', STEAM, true);
  assert.match(text, /Steam: connected/);
  assert.match(text, /TF2: active session/);
});
