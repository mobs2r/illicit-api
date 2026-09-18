'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
function source(name) {
  const start = html.search(new RegExp('    (?:async )?function ' + name + '\\('));
  assert.ok(start >= 0, name);
  const tail = html.slice(start + 1);
  const end = tail.search(/\n    (?:async )?function /);
  return html.slice(start, start + 1 + end);
}
function helpers(names, context) {
  vm.createContext(context);
  vm.runInContext(names.map(source).join('\n'), context);
  return context;
}
test('Crash exposes one stateful action throughout a round', () => {
  const c = helpers(['crashActionState'], {});
  const state = (phase, status, pending) => c.crashActionState({ phase, mine: { status } }, pending);
  assert.equal(state('betting').action, 'bet');
  assert.equal(state('betting', 'active').disabled, true);
  assert.equal(state('running', 'active').action, 'cashout');
  assert.equal(state('running', 'active').disabled, false);
  assert.equal(state('running', 'cashed_out').disabled, true);
  assert.equal(state('crashed', 'crashed').disabled, true);
  assert.equal(state('running', 'active', true).disabled, true);
  assert.equal((html.match(/id="crashPlaceBet"/g) || []).length, 1);
  assert.doesNotMatch(html, /id="crashCashout"/);
});
test('Crash ignores repeated activation while a mutation is pending and unlocks after errors', async () => {
  let finish, bets = 0, cashouts = 0;
  const c = helpers(['crashActionState', 'submitCrashAction'], {
    crashState: { phase: 'betting' }, crashActionPending: false, updateCrashUI() {},
    placeCrashBet: () => { bets++; return new Promise(resolve => { finish = resolve; }); },
    cashoutCrash: async () => { cashouts++; throw new Error('fixture network error'); },
  });
  const first = c.submitCrashAction();
  await c.submitCrashAction();
  assert.equal(bets, 1);
  assert.equal(c.crashActionPending, true);
  finish(); await first;
  assert.equal(c.crashActionPending, false);
  c.crashState = { phase: 'running', mine: { status: 'active' } };
  await assert.rejects(c.submitCrashAction(), /fixture network error/);
  assert.equal(cashouts, 1);
  assert.equal(c.crashActionPending, false);
});
test('Chess only locks live participant matches, not pristine boards or spectators', () => {
  const code = fs.readFileSync(path.join(__dirname, 'arcade-lab/chess.js'), 'utf8');
  const start = code.indexOf('export function chessMatchIsActive('), end = code.indexOf('export function mount(', start);
  const active = vm.runInNewContext(code.slice(start, end).replace('export ', '') + ';chessMatchIsActive');
  assert.equal(active('local', null, false, false, 0), false);
  assert.equal(active('computer', null, false, false, 1), true);
  assert.equal(active('local', null, true, false, 3), false);
  assert.equal(active('local', null, false, true, 3), false);
  for (const status of ['waiting', 'playing']) assert.equal(active('online', { side: 'w', status }, false, false, 0), true);
  assert.equal(active('online', { status: 'playing' }, false, false, 2), false);
  assert.equal(active('online', { side: 'w', status: 'finished' }, false, false, 2), false);
  assert.match(code, /event\.returnValue = ""/);
  assert.match(html, /frame\.dataset\.arcadeLab==='chess'/);
  assert.match(source('getActiveArcadeSession'), /if \(chessSessionActive\)/);
});
// Specific rule regressions: WPA 4.3, 4.4, 4.8 and 5.6 (not a full
// tournament-rules certification; this arcade still omits called pockets).
// https://www.wpapool.com/wp-content/uploads/2026/01/2026.01.02-WPA-Rules.pdf
function shot(overrides = {}) {
  const c = helpers(['classifyPoolBall', 'poolFirstHitLegalFor', 'poolLegalPocketedFor', 'endPoolShot'], {
    poolMode: 8, poolMatchOver: false, poolTurn: 'player', poolBreakShot: false,
    poolGroups: { player: null, bot: null }, poolScores: { player: [], bot: [] },
    poolShotPocketed: [{ num: '10', group: 'stripes' }], poolFirstHit: '1', poolRequiredFirstHit: null,
    poolEightPocketedBy: null, poolNinePocketedBy: null, poolRailContactAfterHit: false,
    poolObjectRailContacts: new Set(), spotted: [], messages: [], placements: [], wins: [],
    spotPoolObjectBall(n) { c.spotted.push(n); }, preparePoolBallInHand(...args) { c.placements.push(args); },
    beginPoolTurn(message) { c.messages.push(message); }, setPoolStatus(message) { c.messages.push(message); },
    settlePoolMatch(winner) { c.wins.push(winner); }, setTimeout() {}, ...overrides,
  });
  c.endPoolShot(); return c;
}
test('Eight-ball chooses groups only after a legal non-break shot, not by first collision', () => {
  const c = shot();
  assert.equal(c.poolGroups.player, 'stripes');
  assert.equal(c.poolTurn, 'player');
  for (const overrides of [
    { poolBreakShot: true },
    { poolShotPocketed: [{ num: '10', group: 'stripes' }, { num: 'cue', group: 'scratch' }] },
  ]) {
    const state = shot(overrides);
    assert.equal(state.poolGroups.player, null);
    assert.equal(state.poolGroups.bot, null);
  }
  assert.doesNotMatch(source('pocketBall'), /poolGroups\[shooter\] = group/);
});
test('A scratched 9 is spotted with ball in hand, never an instant loss', () => {
  const c = shot({ poolMode: 9, poolRequiredFirstHit: '1', poolNinePocketedBy: 'player', poolShotPocketed: [{ num: '9', group: 'nine' }, { num: 'cue', group: 'scratch' }] });
  assert.deepEqual(c.spotted, [9]); assert.equal(c.poolMatchOver, false);
  assert.equal(c.poolTurn, 'bot'); assert.equal(c.wins.length, 0);
  assert.equal(c.placements[0][1], false);
});
test('Eight on the break is spotted, including a scratched break; a late scratched eight loses', () => {
  for (const scratch of [false, true]) {
    const c = shot({ poolBreakShot: true, poolFirstHit: '8', poolEightPocketedBy: 'player', poolShotPocketed: [{ num: '8', group: 'eight' }, ...(scratch ? [{ num: 'cue', group: 'scratch' }] : [])] });
    assert.deepEqual(c.spotted, [8]); assert.equal(c.poolMatchOver, false);
    assert.equal(c.poolTurn, scratch ? 'bot' : 'player');
    if (scratch) assert.equal(c.placements[0][1], true);
  }
  const c = shot({ poolGroups: { player: 'solids', bot: 'stripes' }, poolRequiredFirstHit: '8', poolFirstHit: '8', poolEightPocketedBy: 'player', poolShotPocketed: [{ num: '8', group: 'eight' }, { num: 'cue', group: 'scratch' }] });
  assert.equal(c.poolMatchOver, true); assert.deepEqual(c.wins, ['bot']);
});
test('Ball in hand rejects rails, holes, overlaps and illegal break-scratch placement', () => {
  const c = helpers(['cuePlacementLegalAt'], {
    POOL_BOUNDS: { minX: 5.4, maxX: 94.6, minY: 11.8, maxY: 88.2 },
    POOL_TABLE_ASPECT: 2, POOL_BALL_COLLISION_DIAMETER: 3.2,
    poolCuePlacementBehindHeadString: false, poolBallsState: [{ id: 'ball1', x: 50, y: 50 }],
    pocketForBall: b => b.x === 50 && b.y < 14,
  });
  assert.equal(c.cuePlacementLegalAt(24, 50), true);
  for (const [x, y] of [[24, 10], [24, 90], [50, 12], [50, 50], [NaN, 50]]) assert.equal(c.cuePlacementLegalAt(x, y), false);
  c.poolCuePlacementBehindHeadString = true;
  assert.equal(c.cuePlacementLegalAt(30, 50), false);
  assert.equal(c.cuePlacementLegalAt(24, 50), true);
});
test('Pocket funnel does not bend a tangential or departing shot back into a scratch', () => {
  const c = helpers(['applyPocketGravity'], {
    nearestPoolPocket: () => ({ dx: 0, dy: -3, dist: 3 }),
    POOL_TABLE_ASPECT: 2, POOL_POCKET_MOUTH_RADIUS: 4.6, POOL_POCKET_SINK_RADIUS: 2.4,
  });
  for (const ball of [{ vx: 1, vy: 0 }, { vx: 1, vy: 1 }, { vx: 0, vy: 0 }]) {
    const original = { ...ball }; c.applyPocketGravity(ball); assert.deepEqual(ball, original);
  }
});
test('Re-spotted object balls avoid occupied foot spots and leave the pocketed tray', () => {
  const c = helpers(['spotPoolObjectBall'], {
    poolMode: 9, POOL_TABLE_ASPECT: 2, POOL_BALL_COLLISION_DIAMETER: 3.2,
    POOL_BOUNDS: { minX: 5.4, maxX: 94.6 },
    poolRackSlots: () => [{ num: 9, x: 70, y: 50 }],
    poolBallsState: [{ id: 'cue', num: 'cue', x: 70, y: 50 }],
    poolScores: { player: ['1', '9'], bot: ['9'] }, poolNeedsTableRebuild: false,
  });
  c.spotPoolObjectBall(9);
  const ball = c.poolBallsState.at(-1);
  assert.ok(ball.x >= 73.21 && ball.x <= 73.4);
  assert.equal(ball.y, 50); assert.equal(ball.vx, 0); assert.equal(ball.vy, 0);
  assert.equal(c.poolScores.player.join(','), '1'); assert.equal(c.poolScores.bot.length, 0);
  assert.equal(c.poolNeedsTableRebuild, true);
});

