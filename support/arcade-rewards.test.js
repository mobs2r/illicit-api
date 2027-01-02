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
function zapHarness({ replay = false, replayAmount = 1, roll = 30, limited = false, fail = false } = {}) {
  const queries = [];
  let rolls = 0;
  const client = { release() {}, async query(sql, params) {
    queries.push({ sql, params });
    if (sql.startsWith('SELECT balance')) return { rows: [{ balance: '12.345' }] };
    if (sql.startsWith('SELECT amount FROM transactions')) return { rows: replay ? [{ amount: replayAmount }] : [] };
    if (sql.startsWith('INSERT INTO clicker_stats')) return { rows: limited ? [] : [{ clicks: 1 }] };
    if (sql.startsWith('UPDATE players')) return { rows: [{ balance: String(12.345 + params[1]) }] };
    if (fail && sql.startsWith('INSERT INTO transactions')) throw new Error('ledger unavailable');
    return { rows: [] };
  } };
  return { queries, rolls:()=>rolls, award: helper('awardWelcomeZap', { crypto:{randomInt(min,max){assert.equal(min,0);assert.equal(max,100);rolls++;return roll;}}, pool: { connect: async () => client }, invalidatePublicEconomyCache() {}, clearPublicProfileCache() {} }) };
}
test('zap commits exactly one coin, locks account and records receipt in the same transaction', async () => {
  const { queries, award } = zapHarness();
  const result = await award('user', 'receipt');
  assert.equal(result.amount, 1); assert.equal(result.new_balance, 13.345);
  assert.match(queries[1].sql, /FOR UPDATE/);
  assert.equal(queries.at(-1).sql, 'COMMIT');
  assert.equal(queries.find(q => q.sql.startsWith('INSERT INTO transactions')).params[3], 'zap:receipt');
});
test('zap retries return current balance without a second credit', async () => {
  for (const replayAmount of [1,5]) {
    const { queries, award, rolls } = zapHarness({ replay: true, replayAmount });
    const result = await award('user', 'receipt');
    assert.equal(result.replayed, true);
    assert.equal(result.new_balance, 12.345);
    assert.equal(result.amount, replayAmount);assert.equal(result.bonus,replayAmount===5);
    assert.equal(rolls(),0);
    assert.equal(queries.some(q => /^(INSERT|UPDATE)/.test(q.sql)), false);
  }
});

test('exactly 15 of 100 server roll outcomes award five coins consistently across the ledger', async () => {
  let bonuses=0;
  for(let roll=0;roll<100;roll++){
    const {queries,award,rolls}=zapHarness({roll});
    const result=await award('user','receipt');
    const expected=roll<15?5:1;
    assert.equal(result.amount,expected);assert.equal(result.bonus,expected===5);
    assert.equal(result.new_balance,12.345+expected);assert.equal(rolls(),1);
    for(const prefix of ['INSERT INTO clicker_stats','UPDATE players','INSERT INTO transactions']){
      assert.equal(queries.find(q=>q.sql.startsWith(prefix)).params[1],expected);
    }
    assert.match(queries.find(q=>q.sql.startsWith('INSERT INTO clicker_stats')).sql,/total_earned = clicker_stats.total_earned \+ EXCLUDED.total_earned/);
    assert.match(queries.find(q=>q.sql.startsWith('UPDATE players')).sql,/balance = balance \+ \$2/);
    bonuses+=Number(result.bonus);
  }
  assert.equal(bonuses,15);
});
test('rate-limited or failed zap writes roll back', async () => {
  for (const options of [{ limited: true }, { fail: true }, { limited: true, roll: 0 }, { fail: true, roll: 0 }]) {
    const { queries, award } = zapHarness(options);
    await assert.rejects(award('user', 'receipt'));
    assert.equal(queries.at(-1).sql, 'ROLLBACK');
    assert.equal(queries.some(q => q.sql === 'COMMIT'), false);
  }
});
test('failed Pachinko settlement never broadcasts phantom winnings', async () => {
  const sent = [], broadcast = [];
  const settle = helper('settlePachinkoAward', {
    awardPachinkoScore: async () => { throw Object.assign(new Error('boom'), { pachinkoRetryable: false }); },
    refundPachinkoDrop: async () => null,
    isSafePachinkoSettleRetry: () => false,
    touchPachinkoDropAttempt: async () => {},
    pachinkoUnconfirmedMessage: id => `unconfirmed ${id}`,
    pachinkoLedgerReady: false,
    pachinkoFeed: [],
    pachinkoSettlingIds: new Set(),
    sendPachinkoToSteamId: (_id, payload) => sent.push(payload),
    broadcastPachinko: payload => broadcast.push(payload),
    broadcastPachinkoFeed: () => broadcast.push('feed'),
    pachinkoClients: new Set()
  });
  assert.equal(await settle({ id: 'drop', steamId: 'user', clientId: 'client', score: 84.561 }), 'failed');
  assert.equal(broadcast.length, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'pachinko_unconfirmed');
  assert.equal(sent[0].dropId, 'drop');
});
test('Pachinko fractional score conversion and optional-wear savepoint remain installed', () => {
  const bootstrap = fs.readFileSync(path.join(__dirname, 'schema-bootstrap.js'), 'utf8');
  assert.ok(bootstrap.includes("('pachinko_scores','score')"));
  assert.ok(source.includes("ROLLBACK TO SAVEPOINT pachinko_cosmetics"));
  assert.ok(source.includes("WHERE id::text = ANY($1::text[])"));
});
