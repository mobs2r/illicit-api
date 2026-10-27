'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function serverFn(name, context = {}) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, `${name} not found`);
  const end = source.indexOf('\n}', start) + 2;
  return vm.runInNewContext(`(${source.slice(start, end)})`, context);
}

function serverConsts(names) {
  const lines = names.map(name => {
    const match = new RegExp(`^const ${name} = [^\\n]+;$`, 'm').exec(source);
    assert.ok(match, `${name} missing`);
    return match[0];
  });
  const context = {};
  vm.runInNewContext(`${lines.join('\n')}\n${names.map(n => `this.${n} = ${n};`).join('\n')}`, context);
  return context;
}

function browserFn(name, context = {}) {
  const start = index.search(new RegExp(`^    (?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, `${name} not found in index.html`);
  const end = index.indexOf('\n    }\n', start) + 6;
  return vm.runInNewContext(`(${index.slice(start, end).trim()})`, context);
}

const consts = serverConsts([
  'PACHINKO_MAX_ACTIVE_BALLS', 'PACHINKO_DROP_RATE_WINDOW_MS', 'PACHINKO_DROP_RATE_MAX', 'PACHINKO_MAX_INFLIGHT_PER_USER',
  'PACHINKO_SETTLE_MAX_ATTEMPTS', 'PACHINKO_SETTLE_RETRY_BASE_MS', 'PACHINKO_SETTLE_RETRY_MAX_MS', 'PACHINKO_SETTLE_CONCURRENCY',
  'PACHINKO_TRANSCRIPT_MAX_BALLS', 'PACHINKO_RETRYABLE_SQLSTATES'
]);

test('deadlocks, lock timeouts and dropped connections are retried; logic errors are not', () => {
  const retryable = serverFn('isRetryablePachinkoError', consts);
  for (const code of ['40P01', '40001', '55P03', '57014', '08006']) assert.equal(retryable({ code }), true, code);
  assert.equal(retryable(new Error('deadlock detected')), true);
  assert.equal(retryable(new Error('timeout exceeded when trying to connect')), true);
  assert.equal(retryable(new Error('Pachinko account not found')), false);
  assert.equal(retryable({ code: '40P01', pachinkoRetryable: false }), false);
  assert.equal(retryable(null), false);
});

test('settle retry delay backs off exponentially and is capped', () => {
  const delay = serverFn('pachinkoRetryDelay', consts);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map(delay), [400, 800, 1600, 3200, 6000, 6000, 6000]);
  assert.ok(consts.PACHINKO_SETTLE_MAX_ATTEMPTS >= 5);
  assert.ok(consts.PACHINKO_SETTLE_CONCURRENCY < 10, 'settles must leave pool connections for other routes');
});

test('per-player queue runs one task at a time in order, and survives failures', async () => {
  const queue = serverFn('createKeyedSerialQueue', { Map, Promise })();
  const log = [];
  let active = 0;
  let maxActive = 0;
  const task = (label, fail = false) => async () => {
    active += 1; maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    log.push(label); active -= 1;
    if (fail) throw new Error(label);
    return label;
  };
  const results = await Promise.allSettled([
    queue('alice', task('a1')), queue('alice', task('a2', true)), queue('alice', task('a3')), queue('bob', task('b1'))
  ]);
  assert.deepEqual(log.filter(x => x.startsWith('a')), ['a1', 'a2', 'a3']);
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[2].value, 'a3');
  assert.equal(maxActive, 2, 'different players still run in parallel');
});

test('global limiter caps concurrent settle transactions', async () => {
  const limit = serverFn('createConcurrencyLimiter', { Promise, Math, Number })(3);
  let active = 0;
  let peak = 0;
  await Promise.all(Array.from({ length: 12 }, () => limit(async () => {
    active += 1; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 3));
    active -= 1;
  })));
  assert.equal(peak, 3);
});

test('in-flight cap and table-full checks refuse drops instead of evicting paid balls', () => {
  const inflight = serverFn('pachinkoInflightForOwner', {});
  const balls = new Map([
    ['1', { owner: 'a', scored: false }], ['2', { owner: 'a', scored: true }], ['3', { owner: 'b', scored: false }]
  ]);
  assert.equal(inflight(balls, 'a', 4), 5);
  const reject = serverFn('pachinkoDropRejection', consts);
  assert.equal(reject({ count: 25, inflight: 0, activeTotal: 0 }), null);
  assert.equal(reject({ count: 25, inflight: 30, activeTotal: 30 }).code, 'inflight_cap');
  assert.equal(reject({ count: 5, inflight: 0, activeTotal: 178 }).code, 'table_full');
  const create = source.slice(source.indexOf('async function createPachinkoBall('), source.indexOf('\n}\n', source.indexOf('async function createPachinkoBall(')));
  assert.doesNotMatch(create, /pachinkoBalls\.delete\(oldest\)/);
  assert.match(create, /await ws\.authPending/);
  assert.match(create, /rateLimit\(`pachinko-drop:\$\{steamId\}`/);
  assert.match(create, /pachinkoReservedBalls\.set\(steamId/);
});

test('shared-table viewers never receive another player\'s balance or bonuses', () => {
  const strip = serverFn('pachinkoPublicScorePayload', {});
  const out = plain(strip({
    type: 'pachinko_score', ballId: 'pb-x-1', steamId: 'owner', score: 12.5, new_balance: 999, balance_seq: 7,
    b1_bonus_percent: 10, sar_level: 3, coin_booster_multiplier: 2, coin_bonus_percent: 25,
    item_reward: { item_id: 'repairKit', kind: 'repair', instance_id: 'secret-instance' }
  }));
  for (const key of ['new_balance', 'balance_seq', 'b1_bonus_percent', 'sar_level', 'coin_booster_multiplier', 'coin_bonus_percent']) {
    assert.equal(key in out, false, key);
  }
  assert.deepEqual(out.item_reward, { item_id: 'repairKit', kind: 'repair' });
  assert.equal(out.score, 12.5);
});

test('bet transcript is ordered, public-only, and hides private bets', () => {
  const transcript = serverFn('pachinkoTranscriptPayload', {
    ...consts,
    pachinkoTranscriptStatus: serverFn('pachinkoTranscriptStatus'),
    pachinkoDropSeq: serverFn('pachinkoDropSeq'),
    pachinkoIsoTime: serverFn('pachinkoIsoTime')
  });
  const base = { owner_name: 'Crab', item_id: 'clash', social: true, bet: '10.000', created_at: '2026-10-27T12:28:10.117Z' };
  const rows = [
    { ...base, drop_id: 'pb-mvqnvmrp-80', status: 'reserved', slot: 3 },
    { ...base, drop_id: 'pb-mvqnvmrp-78', status: 'settled', slot: 4, multiplier: '1.5', payout: '15.000', settled_at: '2026-10-27T12:28:13Z' },
    { ...base, drop_id: 'pb-mvqnvmrp-79', status: 'settled', slot: 9, multiplier: '0', payout: '0', item_reward_id: 'repairKit', item_reward_kind: 'repair', settled_at: '2026-10-27T12:28:14Z' },
    { ...base, drop_id: 'pb-mvqnvmrp-100', status: 'refunded', payout: '10.000', settled_at: '2026-10-27T12:30:00Z' }
  ];
  const out = plain(transcript('pf-mvqnvmrp-78', rows, id => (id === 'repairKit' ? 'Repair Kit' : id)));
  assert.deepEqual(out.balls.map(b => b.drop_id), ['pb-mvqnvmrp-78', 'pb-mvqnvmrp-79', 'pb-mvqnvmrp-80', 'pb-mvqnvmrp-100']);
  assert.deepEqual(out.balls.map(b => b.status), ['confirmed', 'confirmed', 'pending', 'refunded']);
  assert.equal(out.balls[1].item.name, 'Repair Kit');
  assert.equal(out.balls[2].payout, null, 'pending balls show no outcome');
  assert.equal(out.balls[3].refund, 10);
  assert.deepEqual(out.totals, { balls: 4, confirmed: 2, pending: 1, refunded: 1, items: 1, bet: 40, result: 15, refunds: 10 });
  const text = JSON.stringify(out);
  for (const leak of ['steam_id', 'balance', 'new_balance']) assert.equal(text.includes(leak), false, leak);
  assert.equal(transcript('pf-x-1', [{ ...rows[0], social: false }]), null);
  assert.equal(transcript('pf-x-1', []), null);
});

function awardHarness({ claimed = true, existing = null } = {}) {
  const queries = [];
  const client = {
    release() {},
    async query(sql, params) {
      queries.push({ sql: sql.trim(), params });
      if (/FOR UPDATE/.test(sql)) return { rows: [{ balance: '100' }] };
      if (/^UPDATE pachinko_drops/.test(sql.trim())) return { rows: claimed ? [{ drop_id: params[0] }] : [] };
      if (/^SELECT status FROM pachinko_drops/.test(sql.trim())) return { rows: existing ? [{ status: existing }] : [] };
      if (/pachinko_daily_activity/.test(sql)) return { rows: [{ activity_date: '2026-10-27', drops: 1, wagered: 10, winnings: 5 }] };
      return { rows: [] };
    }
  };
  const lockPachinkoAccount = serverFn('lockPachinkoAccount');
  const award = serverFn('awardPachinkoScore', {
    dbConnected: true, pachinkoLedgerReady: true, pool: { connect: async () => client }, lockPachinkoAccount,
    normalizeCoinAmount: value => Number(value), getB1BonusForSteamId: async () => null, applyB1BonusAmount: value => value,
    cleanItemId: value => (value ? String(value) : ''), addLotteryContribution: async () => {}, incrementSeasonStats: async () => {},
    applyInventoryWear: async () => {}, getArcadeItem: () => null, grantInventoryItem: async () => [{}],
    invalidatePublicEconomyCache() {}, clearPublicProfileCache() {}, isRetryablePachinkoError: () => false,
    console: { error() {}, warn() {} }, Number, String, Object, Error, pachinkoDailyState: null
  });
  return { queries, award };
}

test('a drop ID pays out at most once: a second settle rolls back without touching the balance', async () => {
  const first = awardHarness();
  const ok = await first.award('user', 5, { id: 'pb-a-1', slot: 2, multiplier: 0.5 });
  assert.equal(ok.score, 5);
  const order = first.queries.map(q => q.sql.split('\n')[0]);
  assert.ok(order.indexOf('SELECT pg_advisory_xact_lock(hashtext($1))') < order.findIndex(sql => /FOR UPDATE/.test(sql)), 'advisory lock before row lock, same as bets');
  assert.ok(first.queries.some(q => /INSERT INTO transactions/.test(q.sql) && q.params[3] === 'pb-a-1'), 'transaction row carries the drop ID');
  assert.equal(first.queries.at(-1).sql, 'COMMIT');

  const replay = awardHarness({ claimed: false, existing: 'settled' });
  const dup = await replay.award('user', 5, { id: 'pb-a-1' });
  assert.equal(dup.duplicate, true);
  assert.equal(replay.queries.some(q => /^UPDATE players/.test(q.sql)), false);
  assert.equal(replay.queries.some(q => /INSERT INTO transactions/.test(q.sql)), false);
  assert.equal(replay.queries.at(-1).sql, 'ROLLBACK');
});

test('a deadlocked settle is retried privately and then confirmed, with no failure toast', async () => {
  const sent = [];
  const timers = [];
  let calls = 0;
  const context = {
    awardPachinkoScore: async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
      return { newBalance: 120, score: 20, itemReward: null };
    },
    refundPachinkoDrop: async () => null,
    isRetryablePachinkoError: serverFn('isRetryablePachinkoError', consts),
    pachinkoRetryDelay: serverFn('pachinkoRetryDelay', consts),
    PACHINKO_SETTLE_MAX_ATTEMPTS: 6,
    pachinkoUnconfirmedMessage: id => id,
    pachinkoLedgerReady: true,
    pachinkoFeed: [{ id: 'pf-a-1', winnings: 0, settled: 0, itemRewards: [], retrying: 0 }],
    pachinkoSettlingIds: new Set(),
    sendPachinkoToSteamId: (_id, payload) => sent.push(payload),
    broadcastPachinkoFeed() {},
    pachinkoClients: new Set(),
    coinGainBonusFields: () => ({}),
    normalizeCoinAmount: Number,
    nextPachinkoBalanceSeq: () => 1,
    pachinkoPublicScorePayload: serverFn('pachinkoPublicScorePayload'),
    sendPachinkoClient() {},
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return {}; },
    Number, String, JSON
  };
  context.queuePachinkoSettle = (award, attempt) => context.settlePachinkoAward(award, attempt);
  context.settlePachinkoAward = serverFn('settlePachinkoAward', context);
  const award = { id: 'pb-a-1', batchId: 'pf-a-1', steamId: 'user', clientId: 'c1', score: 20, social: true };
  assert.equal(await context.settlePachinkoAward(award, 1), 'retrying');
  assert.equal(sent[0].type, 'pachinko_settle_retrying');
  assert.equal(timers[0].ms, 400);
  assert.equal(context.pachinkoFeed[0].retrying, 1);
  assert.equal(await context.settlePachinkoAward(award, 2), 'settled');
  assert.equal(sent.some(p => p.type === 'pachinko_unconfirmed' || p.type === 'pachinko_error'), false);
  assert.equal(sent.at(-1).type, 'pachinko_score');
  assert.equal(sent.at(-1).new_balance, 120, 'owner still gets their own balance');
  assert.equal(context.pachinkoFeed[0].retrying, 0);
  assert.equal(context.pachinkoFeed[0].settled, 1);
});

test('expired balls are refunded instead of silently deleted', () => {
  const step = source.slice(source.indexOf('function stepPachinkoServer('), source.indexOf('\n}\n', source.indexOf('function stepPachinkoServer(')));
  assert.match(step, /refund: true,\s*refundReason: 'expired'/);
  const refund = source.slice(source.indexOf('async function refundPachinkoDrop('), source.indexOf('\n}\n', source.indexOf('async function refundPachinkoDrop(')));
  assert.match(refund, /status = 'refunded'[\s\S]*WHERE drop_id = \$1 AND steam_id = \$2 AND status = 'reserved'/);
  assert.match(refund, /'pachinko_refund'/);
  assert.match(source, /reason IN \('pachinko_win', 'pachinko_loss', 'pachinko_refund'\)/);
});

test('mini feed collapses several item pickups into one clickable line', () => {
  const escapeHtml = value => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const render = browserFn('pachinkoFeedPickupHtml', { escapeHtml, getCatalogItem: id => ({ name: id === 'repairKit' ? 'Repair Kit' : id }), Math, Number, Array, String });
  const multi = render({ id: 'pf-abcd-12', count: 25, itemRewards: [{ itemId: 'repairKit' }, { itemId: 'coinBooster2x' }, { itemId: 'dailyScratcher' }], itemRewardCount: 3 });
  assert.match(multi, /<button[^>]+class="pachinko-feed-pickup pachinko-feed-transcript"[^>]+data-pachinko-bet="pf-abcd-12"/);
  assert.match(multi, />Picked up 3 items\.<\/button>/);
  assert.doesNotMatch(multi, /Repair Kit|coinBooster2x/);
  // Server caps the itemRewards list at 4; the count still reflects every pickup.
  assert.match(render({ id: 'pf-abcd-13', count: 25, itemRewards: [1, 2, 3, 4].map(() => ({ itemId: 'repairKit' })), itemRewardCount: 7 }), /Picked up 7 items\./);
  assert.equal(render({ id: 'pf-abcd-14', count: 5, itemRewards: [{ itemId: 'repairKit' }], itemRewardCount: 1 }), '<small class="pachinko-feed-pickup">Picked up Repair Kit</small>');
  assert.equal(render({ id: 'pf-abcd-15', count: 1, itemRewards: [] }), '<small class="pachinko-feed-pickup">1 ball</small>');
  assert.doesNotMatch(index, /Picked up \$\{escapeHtml\(pickups\.join/);
});

test('feed result shows pending, confirming and delayed states', () => {
  const state = browserFn('pachinkoFeedResultState', { Math, Number });
  assert.equal(state({ count: 5, settled: 2 }).text, '2/5');
  assert.equal(state({ count: 5, settled: 2, retrying: 1 }).text, 'Confirming…');
  assert.equal(state({ count: 5, settled: 4, unconfirmed: 1 }).text, '1 delayed');
  assert.deepEqual(plain(state({ count: 2, settled: 2, winnings: -3 })), { text: '-3.000', cls: 'is-loss' });
});

test('transcript dialog renders server data with statuses and no balances', () => {
  const escapeHtml = value => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const html = browserFn('pachinkoTranscriptHtml', {
    escapeHtml, Number, Array, pachinkoTranscriptTime: () => '06:28:10', pachinkoMultiplierLabel: v => `${v}x`
  })({
    owner_name: '<b>Crab</b>',
    balls: [
      { ball: 1, drop_id: 'pb-a-1', status: 'confirmed', slot: 4, multiplier: 1.5, payout: 15, item: null, dropped_at: 'x', settled_at: 'y' },
      { ball: 2, drop_id: 'pb-a-2', status: 'pending', slot: null, multiplier: null, payout: null, item: null },
      { ball: 3, drop_id: 'pb-a-3', status: 'confirmed', slot: 9, multiplier: 0, payout: 0, item: { item_id: 'repairKit', name: 'Repair Kit' } }
    ],
    totals: { balls: 3, confirmed: 2, pending: 1, refunded: 0, items: 1, bet: 30, result: 15 }
  });
  assert.match(html, /&#60;b&#62;Crab/);
  assert.match(html, /pb-a-2[\s\S]*Pending/);
  assert.match(html, /Repair Kit/);
  assert.match(html, /\+15\.000/);
  assert.doesNotMatch(html, /balance/i);
});

test('client waits for socket auth and never plays a local fallback wager', () => {
  assert.doesNotMatch(index, /pachinkoLocalFallbackUntil/);
  assert.doesNotMatch(index, /function activatePendingPachinkoFallback/);
  assert.match(index, /if \(data\.type === 'auth_success'\) \{\s*pachinkoSocketAuthed = true;[\s\S]{0,200}flushQueuedPachinkoDrops\(\)/);
  const blocked = browserFn('pachinkoClientDropBlocked', {
    pachinkoLastDropAt: 1000, PACHINKO_CLIENT_DROP_DEBOUNCE_MS: 350, pachinkoSocket: { readyState: 1 }, WebSocket: { OPEN: 1 }
  });
  assert.equal(blocked(1200), 'debounce');
  assert.equal(blocked(1400), '');
});

test('transcript route validates IDs, rate limits, and reads only the ledger', () => {
  const route = source.slice(source.indexOf("app.get('/api/public/pachinko/bets/:batchId'"), source.indexOf("app.get('/api/public/profile/username/:username'"));
  assert.match(route, /\^pf-\[a-z0-9\]\{4,16\}-\\d\{1,9\}\$/);
  assert.match(route, /rateLimit\(`pachinko-transcript:/);
  assert.match(route, /FROM pachinko_drops/);
  assert.doesNotMatch(route, /players|steam_id/);
});

test('ledger migration is held (written, not auto-applied)', () => {
  const bootstrap = require('./schema-bootstrap.js');
  const file = '20261027130000_pachinko_drop_ledger.sql';
  const held = bootstrap.HELD_MIGRATIONS || [];
  assert.ok(held.includes(file));
  assert.equal(bootstrap.migrationFilesToRun().includes(file), false);
  const sql = fs.readFileSync(path.join(root, 'supabase/migrations', file), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS pachinko_drops/i);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/i);
});

test('deploy migrations no longer lock transactions when nothing changed', () => {
  const startup = fs.readFileSync(path.join(root, 'support/start-up.sql'), 'utf8');
  assert.doesNotMatch(startup, /^DROP TRIGGER IF EXISTS transactions_capture_balance/m);
  assert.match(startup, /IF NOT EXISTS \(\s*SELECT 1 FROM pg_trigger\s*WHERE tgname = 'transactions_capture_balance'/);
});
