'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
function helper(name, context) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  const end = source.indexOf('\n}', start) + 2;
  assert.ok(start >= 0 && end > start);
  return vm.runInNewContext(`(${source.slice(start, end)})`, context);
}
function zapHarness({ replay = false, limited = false, fail = false } = {}) {
  const queries = [];
  const client = { release() {}, async query(sql, params) {
    queries.push({ sql, params });
    if (sql.startsWith('SELECT balance')) return { rows: [{ balance: '12.345' }] };
    if (sql.startsWith('SELECT id FROM transactions')) return { rows: replay ? [{ id: 1 }] : [] };
    if (sql.startsWith('INSERT INTO clicker_stats')) return { rows: limited ? [] : [{ clicks: 1 }] };
    if (sql.startsWith('UPDATE players')) return { rows: [{ balance: '13.345' }] };
    if (fail && sql.startsWith('INSERT INTO transactions')) throw new Error('ledger unavailable');
    return { rows: [] };
  } };
  return { queries, award: helper('awardWelcomeZap', { pool: { connect: async () => client }, invalidatePublicEconomyCache() {}, clearPublicProfileCache() {} }) };
}
test('zap commits exactly one coin, locks account and records receipt in the same transaction', async () => {
  const { queries, award } = zapHarness();
  const result = await award('user', 'receipt');
  assert.equal(result.amount, 1); assert.equal(result.new_balance, 13.345);
  assert.match(queries[1].sql, /FOR UPDATE/);
  assert.equal(queries.at(-1).sql, 'COMMIT');
  assert.equal(queries.find(q => q.sql.startsWith('INSERT INTO transactions')).params[2], 'zap:receipt');
});
test('zap retries return current balance without a second credit', async () => {
  const { queries, award } = zapHarness({ replay: true });
  const result = await award('user', 'receipt');
  assert.equal(result.replayed, true);
  assert.equal(result.new_balance, 12.345);
  assert.equal(queries.some(q => /^(INSERT|UPDATE)/.test(q.sql)), false);
});
test('rate-limited or failed zap writes roll back', async () => {
  for (const options of [{ limited: true }, { fail: true }]) {
    const { queries, award } = zapHarness(options);
    await assert.rejects(award('user', 'receipt'));
    assert.equal(queries.at(-1).sql, 'ROLLBACK');
    assert.equal(queries.some(q => q.sql === 'COMMIT'), false);
  }
});
test('failed Pachinko settlement never broadcasts phantom winnings', async () => {
  const sent = [], broadcast = [];
  const settle = helper('settlePachinkoAwards', { awardPachinkoScore: async () => null, sendPachinkoToSteamId: (_id,payload) => sent.push(payload), broadcastPachinko: payload => broadcast.push(payload) });
  await settle([{ id: 'drop', steamId: 'user', clientId: 'client', score: 84.561 }]);
  assert.equal(broadcast.length, 0);
  assert.equal(sent[0].type, 'pachinko_error');
});
test('Pachinko fractional score conversion and optional-wear savepoint remain installed', () => {
  assert.ok(source.includes("('pachinko_scores','score')"));
  assert.ok(source.includes("ROLLBACK TO SAVEPOINT pachinko_cosmetics"));
  assert.ok(source.includes("WHERE id::text = ANY($1::text[])"));
});
