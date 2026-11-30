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

function awardHarness({ claimed = true, inserted = true, ledger = true, failOn = null, failError = null } = {}) {
  const queries = [];
  const client = {
    release() {},
    async query(sql, params) {
      const text = sql.trim();
      queries.push({ sql: text, params });
      if (failOn && failOn.test(text)) throw failError;
      if (/FOR UPDATE/.test(sql)) return { rows: [{ balance: '100' }] };
      if (/^UPDATE pachinko_drops/.test(text)) return { rows: claimed ? [{ drop_id: params[0] }] : [] };
      if (/^INSERT INTO pachinko_drops/.test(text)) return { rows: inserted ? [{ drop_id: params[0] }] : [] };
      if (/^SELECT 1 FROM pachinko_drops/.test(text)) return { rows: [] };
      if (/pachinko_daily_activity/.test(sql)) return { rows: [{ activity_date: '2026-10-27', drops: 1, wagered: 10, winnings: 5 }] };
      return { rows: [] };
    }
  };
  const shared = { normalizeCoinAmount: value => Number(value), GAME_MAX_BET: 5000, Number, String, Math, Object, Error };
  const award = serverFn('awardPachinkoScore', {
    ...shared,
    dbConnected: true, pachinkoLedgerReady: ledger, pool: { connect: async () => client },
    lockPachinkoAccount: serverFn('lockPachinkoAccount'),
    claimPachinkoDrop: serverFn('claimPachinkoDrop', shared),
    getB1BonusForSteamId: async () => null, applyB1BonusAmount: value => value,
    cleanItemId: value => (value ? String(value) : ''), addLotteryContribution: async () => {}, incrementSeasonStats: async () => {},
    applyInventoryWear: async () => {}, getArcadeItem: () => null, grantInventoryItem: async () => [{}],
    invalidatePublicEconomyCache() {}, clearPublicProfileCache() {},
    console: { error() {}, warn() {} }, pachinkoDailyState: null
  });
  return { queries, award };
}

const settleOpts = { id: 'pb-a-1', batchId: 'pf-a-1-0123456789ab', bet: 10, ownerName: 'Crab', itemId: 'clash', social: true, slot: 2, multiplier: 0.5 };

test('ledger mode: a drop ID pays out at most once; a second settle rolls back without touching the balance', async () => {
  const first = awardHarness();
  const ok = await first.award('user', 5, settleOpts);
  assert.equal(ok.score, 5);
  const order = first.queries.map(q => q.sql.split('\n')[0]);
  assert.ok(order.indexOf('SELECT pg_advisory_xact_lock(hashtext($1))') < order.findIndex(sql => /FOR UPDATE/.test(sql)), 'advisory lock before row lock, same as bets');
  assert.ok(first.queries.some(q => /INSERT INTO transactions/.test(q.sql) && q.params[3] === 'pb-a-1'), 'transaction row carries the drop ID');
  assert.equal(first.queries.at(-1).sql, 'COMMIT');

  const replay = awardHarness({ claimed: false, inserted: false });
  const dup = await replay.award('user', 5, settleOpts);
  assert.equal(dup.duplicate, true);
  assert.equal(replay.queries.some(q => /^UPDATE players/.test(q.sql)), false);
  assert.equal(replay.queries.some(q => /INSERT INTO transactions/.test(q.sql)), false);
  assert.equal(replay.queries.at(-1).sql, 'ROLLBACK');
});

test('ledger mode: a drop with no ledger row is recorded as settled before it can pay, and only once', async () => {
  const fresh = awardHarness({ claimed: false, inserted: true });
  assert.equal((await fresh.award('user', 5, settleOpts)).score, 5);
  const insert = fresh.queries.find(q => /^INSERT INTO pachinko_drops/.test(q.sql));
  assert.match(insert.sql, /ON CONFLICT \(drop_id\) DO NOTHING/);
  assert.equal(insert.params[2], 'settled');
  assert.ok(fresh.queries.indexOf(insert) < fresh.queries.findIndex(q => /^UPDATE players/.test(q.sql)), 'ledger row before balance write');

  const missingDetails = awardHarness({ claimed: false });
  await assert.rejects(missingDetails.award('user', 5, { id: 'pb-a-2' }), /missing ledger details/);
  assert.equal(missingDetails.queries.some(q => /^UPDATE players/.test(q.sql)), false);
  const noId = awardHarness();
  await assert.rejects(noId.award('user', 5, {}), /without a drop ID/);
});

test('no-ledger mode: only failures that certainly rolled back are retried', async () => {
  const safe = serverFn('isSafePachinkoSettleRetry', {
    isRetryablePachinkoError: serverFn('isRetryablePachinkoError', consts),
    PACHINKO_ROLLED_BACK_SQLSTATES: new Set(['40P01', '40001', '55P03']),
    String
  });
  const failAt = async (pattern, error, ledger = false) => {
    const harness = awardHarness({ ledger, failOn: pattern, failError: error });
    return harness.award('user', 5, settleOpts).then(() => null, err => err);
  };
  const deadlock = await failAt(/^SELECT pg_advisory_xact_lock/, Object.assign(new Error('deadlock detected'), { code: '40P01' }));
  assert.equal(deadlock.pachinkoPhase, 'transaction');
  assert.equal(safe(deadlock, false), true);
  const serialization = await failAt(/^INSERT INTO transactions/, Object.assign(new Error('could not serialize'), { code: '40001' }));
  assert.equal(safe(serialization, false), true);
  const lostOnCommit = await failAt(/^COMMIT$/, new Error('Connection terminated unexpectedly'));
  assert.equal(lostOnCommit.pachinkoPhase, 'commit');
  assert.equal(safe(lostOnCommit, false), false, 'may have committed: never retried without the ledger');
  const reset = await failAt(/^UPDATE players/, Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
  assert.equal(safe(reset, false), false);
  const timeout = await failAt(/^UPDATE players/, Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }));
  assert.equal(safe(timeout, false), false);
  const deadlockOnCommit = Object.assign(new Error('deadlock detected'), { code: '40P01', pachinkoPhase: 'commit' });
  assert.equal(safe(deadlockOnCommit, false), false);
  const connect = Object.assign(new Error('timeout exceeded when trying to connect'), { pachinkoPhase: 'connect' });
  assert.equal(safe(connect, false), true, 'nothing was sent before the connection was acquired');
  // With the ledger, the drop-ID claim makes ambiguous failures safe to retry.
  assert.equal(safe(lostOnCommit, true), true);
  assert.equal(safe(reset, true), true);
  assert.equal(safe(timeout, true), true);
  assert.equal(safe(Object.assign(new Error('Pachinko account not found'), { pachinkoRetryable: false }), true), false);
});

function settleHarness({ ledger, outcomes }) {
  const sent = [];
  const timers = [];
  const touched = [];
  let calls = 0;
  const context = {
    awardPachinkoScore: async () => {
      const next = outcomes[Math.min(calls, outcomes.length - 1)];
      calls += 1;
      if (next instanceof Error) throw next;
      return next;
    },
    refundPachinkoDrop: async () => null,
    isSafePachinkoSettleRetry: serverFn('isSafePachinkoSettleRetry', {
      isRetryablePachinkoError: serverFn('isRetryablePachinkoError', consts),
      PACHINKO_ROLLED_BACK_SQLSTATES: new Set(['40P01', '40001', '55P03']), String
    }),
    touchPachinkoDropAttempt: async (award, error) => { touched.push(error || 'attempt'); },
    pachinkoRetryDelay: serverFn('pachinkoRetryDelay', consts),
    PACHINKO_SETTLE_MAX_ATTEMPTS: 6,
    pachinkoUnconfirmedMessage: id => id,
    pachinkoLedgerReady: ledger,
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
  return { context, sent, timers, touched, calls: () => calls };
}

const settleAward = { id: 'pb-a-1', batchId: 'pf-a-1', steamId: 'user', clientId: 'c1', score: 20, social: true };

test('no-ledger mode: a connection lost on COMMIT is reported, not retried (no double payout)', async () => {
  const lost = Object.assign(new Error('Connection terminated unexpectedly'), { pachinkoPhase: 'commit' });
  const { context, sent, timers, calls } = settleHarness({ ledger: false, outcomes: [lost, { newBalance: 140, score: 20 }] });
  assert.equal(await context.settlePachinkoAward(settleAward, 1), 'failed');
  assert.equal(calls(), 1);
  assert.equal(timers.length, 0);
  assert.equal(sent.at(-1).type, 'pachinko_unconfirmed');
  assert.equal(sent.at(-1).recoverable, false);
});

test('ledger mode: the same ambiguous failure is retried, and the retry heartbeat is written', async () => {
  const lost = Object.assign(new Error('Connection terminated unexpectedly'), { pachinkoPhase: 'commit' });
  const { context, sent, timers, touched } = settleHarness({ ledger: true, outcomes: [lost, { newBalance: 120, score: 20 }] });
  assert.equal(await context.settlePachinkoAward(settleAward, 1), 'retrying');
  assert.equal(timers.length, 1);
  assert.equal(await context.settlePachinkoAward(settleAward, 2), 'settled');
  assert.ok(touched.length >= 2, 'heartbeat on failure and before the retry');
  assert.equal(sent.at(-1).type, 'pachinko_score');
});

test('a deadlocked settle is retried privately and then confirmed, with no failure toast', async () => {
  const sent = [];
  const timers = [];
  let calls = 0;
  const context = {
    awardPachinkoScore: async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('deadlock detected'), { code: '40P01', pachinkoPhase: 'transaction' });
      return { newBalance: 120, score: 20, itemReward: null };
    },
    refundPachinkoDrop: async () => null,
    isSafePachinkoSettleRetry: serverFn('isSafePachinkoSettleRetry', {
      isRetryablePachinkoError: serverFn('isRetryablePachinkoError', consts),
      PACHINKO_ROLLED_BACK_SQLSTATES: new Set(['40P01', '40001', '55P03']), String
    }),
    touchPachinkoDropAttempt: async () => {},
    pachinkoRetryDelay: serverFn('pachinkoRetryDelay', consts),
    PACHINKO_SETTLE_MAX_ATTEMPTS: 6,
    pachinkoUnconfirmedMessage: id => id,
    pachinkoLedgerReady: false,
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
  assert.match(refund, /claimPachinkoDrop\(client, \{ \.\.\.drop, id: dropId \}, 'refunded'/);
  assert.match(source, /SET status = \$3[\s\S]*WHERE drop_id = \$1 AND steam_id = \$2 AND status = 'reserved'/);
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
  assert.match(route, /PACHINKO_BATCH_ID_PATTERN\.test\(batchId\)/);
  assert.match(route, /rateLimit\(`pachinko-transcript:\$\{requestClientIp\(req\)/);
  assert.match(route, /FROM pachinko_drops d/);
  assert.match(route, /p\.deleted_at IS NULL/, 'deleted players are hidden now that the ledger keeps their history');
  assert.doesNotMatch(route.slice(route.indexOf('SELECT'), route.indexOf('FROM pachinko_drops')), /steam_id/, 'steam IDs are never selected');
  const pattern = new RegExp(/^const PACHINKO_BATCH_ID_PATTERN = \/(.+)\/;$/m.exec(source)[1]);
  assert.equal(pattern.test('pf-mvqnvmrp-78-0123456789ab'), true);
  assert.equal(pattern.test('pf-mvqnvmrp-78'), false, 'old guessable IDs are rejected');
  assert.match(source, /const batchId = `pf-\$\{stamp\}-\$\{pachinkoBallSeq\}-\$\{crypto\.randomBytes\(6\)\.toString\('hex'\)\}`/);
  assert.match(index, /\^pf-\[a-z0-9\]\{4,16\}-\\d\{1,9\}-\[a-f0-9\]\{12\}\$/);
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
  assert.doesNotMatch(sql, /REFERENCES\s+players/i, 'no FK: no players lock, history survives deletion');
  assert.match(sql, /ON pachinko_drops \(steam_id, created_at DESC\)/);
  assert.match(sql, /last_attempt_at timestamptz/);
});

test('deploy migrations no longer lock transactions when nothing changed', () => {
  const startup = fs.readFileSync(path.join(root, 'support/start-up.sql'), 'utf8');
  assert.doesNotMatch(startup, /^DROP TRIGGER IF EXISTS transactions_capture_balance/m);
  assert.match(startup, /IF NOT EXISTS \(\s*SELECT 1 FROM pg_trigger\s*WHERE tgname = 'transactions_capture_balance'/);
});

test('recovery sweep cannot refund a drop another container is still retrying', async () => {
  const recover = source.slice(source.indexOf('async function recoverPachinkoDrops('), source.indexOf('\n}\n', source.indexOf('async function recoverPachinkoDrops(')));
  assert.match(recover, /last_attempt_at IS NULL OR last_attempt_at < now\(\)/);
  assert.match(recover, /leaseMs:/);
  // The lease is re-checked inside the refund's conditional UPDATE, and a
  // leased claim never falls back to inserting a row.
  const queries = [];
  const claim = serverFn('claimPachinkoDrop', { normalizeCoinAmount: Number, GAME_MAX_BET: 5000, Number, Math, String, Object, Error });
  const client = { async query(sql, params) { queries.push({ sql, params }); return { rows: [] }; } };
  assert.equal(await claim(client, { id: 'pb-a-1', steamId: 'u', bet: 10, batchId: 'pf-a-1-0123456789ab', leaseMs: 120000 }, 'refunded', { payout: 10 }), false);
  assert.equal(queries.length, 1);
  assert.match(queries[0].sql, /status = 'reserved'\s+AND created_at < now\(\)[\s\S]*last_attempt_at IS NULL OR last_attempt_at < now\(\)/);
  assert.equal(queries[0].params[9], 120000);
  const touch = source.slice(source.indexOf('async function touchPachinkoDropAttempt('), source.indexOf('\n}\n', source.indexOf('async function touchPachinkoDropAttempt(')));
  assert.match(touch, /await pool\.query/, 'heartbeat is its own statement, not part of the settle transaction');
});

test('client IP for rate limits comes from the edge-set X-Real-IP, not client-supplied headers', () => {
  const ip = serverFn('requestClientIp', {
    cleanClientIp: serverFn('cleanClientIp', { String }),
    firstHeaderValue: serverFn('firstHeaderValue', { Array, String })
  });
  const spoofed = { headers: { 'cf-connecting-ip': '6.6.6.6', 'x-forwarded-for': '7.7.7.7, 10.0.0.1', 'x-real-ip': '203.0.113.9' }, ip: '10.0.0.1' };
  assert.equal(ip(spoofed), '203.0.113.9');
  assert.equal(ip({ headers: { 'cf-connecting-ip': '6.6.6.6', 'x-forwarded-for': '7.7.7.7' }, ip: '198.51.100.4' }), '198.51.100.4');
  assert.equal(ip({ headers: {}, socket: { remoteAddress: '::ffff:192.0.2.1' } }), '192.0.2.1');
  assert.match(source, /^app\.set\('trust proxy', 1\);$/m);
});

test('migrate session sets and verifies lock and statement timeouts', async () => {
  const { applyMigrateSessionTimeouts } = require('./migrate.js');
  const seen = [];
  const settings = await applyMigrateSessionTimeouts({ async query(sql) {
    seen.push(sql);
    if (/current_setting/.test(sql)) return { rows: [{ lock_timeout: '5s', statement_timeout: '1min' }] };
    return { rows: [] };
  } });
  assert.deepEqual(seen.slice(0, 2), ["SET lock_timeout = '5000ms'", "SET statement_timeout = '60000ms'"]);
  assert.equal(settings.lock_timeout, '5s');
  await assert.rejects(applyMigrateSessionTimeouts({ async query(sql) {
    return /current_setting/.test(sql) ? { rows: [{ lock_timeout: '0', statement_timeout: '0' }] } : { rows: [] };
  } }), /not applied/);
  assert.match(fs.readFileSync(path.join(__dirname, 'migrate.js'), 'utf8'), /await applyMigrateSessionTimeouts\(client\);\s*const searchPath/);
});
