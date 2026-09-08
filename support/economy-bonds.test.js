'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const extract = name => {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n}', start) + 2);
};
const helpers = ['normalizeCoinAmount', 'requestedCoinAmount', 'ensureBalanceReserve', 'ensurePlayer', 'fundEconomyTreasury', 'payTreasuryYield', 'applyInactivityTaxForUser'].map(extract).join('\n');
const start = source.indexOf("app.post('/api/economy/bonds',");
const end = source.indexOf("app.post('/api/economy/gifts',", start);
const constants = source.slice(source.indexOf('const COIN_BOND_TERMS ='), source.indexOf('const WEBFISHING_DAILY_CREDIT_CAP_VALUE'));
const id = '00000000-0000-4000-8000-000000000001';

// Execute production handlers and money helpers against a deterministic transaction double.
// Unknown SQL fails the test. No production server, database, or account is contacted.
function harness({ balance = 10, treasury = 1, bonds = [] } = {}) {
  let state = { balance, treasury, bonds: structuredClone(bonds), receipts: [], treasuryEvents: [], lottery: 0 };
  let snapshot;
  const queries = [], routes = {};
  const client = {
    release() {},
    async query(raw, args = []) {
      const sql = raw.replace(/\s+/g, ' ').trim();
      queries.push(sql);
      const rows = value => ({ rows: value, rowCount: value.length });
      if (sql === 'BEGIN') { snapshot = structuredClone(state); return rows([]); }
      if (sql === 'COMMIT') { snapshot = null; return rows([]); }
      if (sql === 'ROLLBACK') { if (snapshot) state = snapshot; snapshot = null; return rows([]); }
      if (sql.startsWith('SELECT balance, deleted_at FROM players')) return rows([{ balance: state.balance }]);
      if (sql.startsWith('SELECT balance, b1_count, last_login_at')) return rows([{ balance: state.balance, b1_count: 0, last_login_at: new Date(Date.now() - 31 * 86400000) }]);
      if (sql === 'SELECT balance FROM economy_treasury WHERE id = 1 FOR UPDATE') return rows([{ balance: state.treasury }]);
      if (sql.startsWith('SELECT COALESCE(SUM(principal) FILTER')) {
        const active = state.bonds.filter(b => !b.claimed_at);
        return rows([{ principal: active.filter(b => b.steam_id === args[0]).reduce((n, b) => n + b.principal, 0), coupons: active.reduce((n, b) => n + Math.round(b.principal * b.yield_rate * 1000) / 1000, 0) }]);
      }
      if (sql.startsWith('SELECT * FROM coin_bonds')) return rows(state.bonds.filter(b => b.id === args[0] && b.steam_id === args[1]));
      if (sql.startsWith('UPDATE players SET balance = balance -')) { state.balance -= args[0]; return rows([]); }
      if (sql.startsWith('UPDATE players SET balance = balance +')) { state.balance += args[0]; return rows([]); }
      if (sql.startsWith('UPDATE players SET balance = $2,')) { state.balance = args[1]; return rows([]); }
      if (sql.startsWith('INSERT INTO coin_bonds')) {
        const bond = { id, steam_id: args[0], principal: args[1], yield_rate: args[2], term_days: args[3], matures_at: new Date(Date.now() + args[3] * 86400000), claimed_at: null };
        state.bonds.push(bond); return rows([bond]);
      }
      if (sql.startsWith('UPDATE coin_bonds SET claimed_at')) {
        const bond = state.bonds.find(b => b.id === args[0]);
        bond.claimed_at = new Date(); bond.principal_paid = args[1];
        if (sql.includes('broken_at')) { bond.broken_at = new Date(); bond.haircut_paid = args[2]; bond.yield_paid = 0; }
        else bond.yield_paid = args[2];
        return rows([]);
      }
      if (sql.startsWith('INSERT INTO economy_treasury (')) { state.treasury += args[0]; return rows([]); }
      if (sql.startsWith('UPDATE economy_treasury SET balance = balance -')) { state.treasury -= args[0]; return rows([]); }
      if (sql.startsWith('INSERT INTO economy_treasury_events')) { state.treasuryEvents.push(args); return rows([]); }
      if (sql.startsWith('INSERT INTO transactions')) { state.receipts.push(args); return rows([]); }
      throw new Error(`Unexpected SQL: ${sql}`);
    }
  };
  const context = vm.createContext({
    console, Date, ECONOMY_MIN_AMOUNT: 0.001,
    app: { post(route, ...handlers) { routes[route] = handlers.at(-1); } },
    requireUser() {}, pool: { connect: async () => client }, setNoStore() {},
    cleanAuctionId: value => value === id ? value : '', invalidatePublicEconomyCache() {},
    logEndpointError(_req, err) { throw err; },
    addLotteryContribution: async (_db, amount) => { state.lottery += amount; }
  });
  vm.runInContext(`${constants}\n${helpers}\n${source.slice(start, end)}`, context);
  return {
    state: () => state, queries,
    tax: () => context.applyInactivityTaxForUser(client, 'me'),
    async request(suffix = '', body = {}, account = 'me') {
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.body = data; return this; } };
      await routes[`/api/economy/bonds${suffix}`]({ body, params: { id }, steamId: account }, res);
      return res;
    }
  };
}
const bond = (extra = {}) => ({ id, steam_id: 'me', principal: 1, yield_rate: 0.005, term_days: 7, matures_at: new Date(Date.now() - 1000), claimed_at: null, ...extra });

test('deposit locks principal without funding it into treasury', async () => {
  const h = harness();
  const res = await h.request('', { amount: 1, termDays: 7 });
  assert.equal(res.statusCode, 200);
  assert.equal(h.state().balance, 9);
  assert.equal(h.state().treasury, 1);
  assert.equal(h.state().bonds[0].principal, 1);
  assert.ok(h.queries.includes('SELECT balance FROM economy_treasury WHERE id = 1 FOR UPDATE'));
});

test('premature claim rolls back with no payout', async () => {
  const h = harness({ bonds: [bond({ matures_at: new Date(Date.now() + 86400000) })] });
  const res = await h.request('/:id/claim');
  assert.equal(res.statusCode, 400);
  assert.equal(h.state().balance, 10);
  assert.equal(h.state().bonds[0].claimed_at, null);
});

test('mature claims pay full, partial, or zero coupon strictly from treasury', async () => {
  for (const treasury of [1, 0.002, 0]) {
    const h = harness({ treasury, bonds: [bond()] });
    const res = await h.request('/:id/claim');
    const expectedYield = Math.min(0.005, treasury);
    assert.equal(res.body.yield_paid, expectedYield);
    assert.equal(res.body.principal, 1);
    assert.equal(res.body.treasuryLimited, treasury < 0.005);
    assert.ok(Math.abs(h.state().balance - (11 + expectedYield)) < 1e-9);
    assert.ok(Math.abs(h.state().treasury - (treasury - expectedYield)) < 1e-9);
    assert.equal((await h.request('/:id/claim')).statusCode, 400);
  }
});

test('early breaks return principal less term haircut and fund treasury once', async () => {
  for (const [days, haircut] of [[7, 0.1], [30, 0.2]]) {
    const h = harness({ treasury: 0, bonds: [bond({ term_days: days, matures_at: new Date(Date.now() + 86400000) })] });
    const res = await h.request('/:id/break');
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.haircut, haircut);
    assert.equal(res.body.payout, 1 - haircut);
    assert.equal(h.state().treasury, haircut);
    assert.equal(h.state().treasuryEvents[0][1], 'coin_bond_break_haircut');
    assert.equal((await h.request('/:id/break')).statusCode, 400);
    assert.equal((await h.request('/:id/claim')).statusCode, 400);
  }
});

test('foreign bonds and mature breaks cannot pay', async () => {
  const h = harness({ bonds: [bond()] });
  assert.equal((await h.request('/:id/claim', {}, 'someone-else')).statusCode, 400);
  assert.equal((await h.request('/:id/break', {}, 'someone-else')).statusCode, 400);
  assert.equal((await h.request('/:id/break')).statusCode, 400);
  assert.equal(h.state().balance, 10);
});

test('account principal and global coupon caps reject deposits atomically', async () => {
  const h = harness({ balance: 20000, treasury: 1000 });
  assert.equal((await h.request('', { amount: 10001, termDays: 7 })).statusCode, 400);
  assert.equal(h.state().balance, 20000);
  const empty = harness({ treasury: 0 });
  assert.equal((await empty.request('', { amount: 1, termDays: 7 })).statusCode, 400);
  const global = harness({ treasury: 0.005, bonds: [bond({ steam_id: 'another', principal: 2 })] });
  assert.equal((await global.request('', { amount: 1, termDays: 7 })).statusCode, 400);
  assert.equal(global.state().bonds.length, 1);
});

test('inactivity tax conserves coins across lottery and treasury, including odd milli-coins', async () => {
  const h = harness({ balance: 1.02, treasury: 0 });
  const result = await h.tax();
  assert.equal(result.amount, 0.051);
  assert.equal(h.state().treasury, 0.025);
  assert.equal(h.state().lottery, 0.026);
  assert.equal(h.state().treasuryEvents[0][1], 'inactivity_tax_reserve');
  assert.ok(Math.abs(h.state().balance + h.state().treasury + h.state().lottery - 1.02) < 1e-9);
});
