'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function helper(source, name, context = {}) {
  const pattern = new RegExp('(?:async )?function ' + name + '\\(');
  const start = source.search(pattern);
  assert.ok(start >= 0);
  const rest = source.slice(start);
  const end = rest.indexOf('\n}');
  return vm.runInNewContext(rest.slice(0, end + 2) + ';' + name, context);
}
test('profile bio accepts 2,000 characters and agrees with the editor limit', () => {
  const sanitize = helper(server, 'sanitizeUserSettings');
  assert.equal(sanitize({ profileBio: 'a'.repeat(2500) }).profileBio.length, 2000);
  assert.equal(sanitize({ profileBio: 'line one\nline two' }).profileBio, 'line one\nline two');
  assert.match(html, /id="profileBioInput"[^>]*maxlength="2000"/);
  assert.ok(html.includes('${linkedIdentityHtml}${profileBioHtml(profilePlayer.profile_bio)}'));
  assert.ok(!html.includes("cards.splice(3, 0, ['Bio', bio])"));
});
test('SAR stats accept supported payloads and reject absent or invalid levels', () => {
  const parse = helper(server, 'sarLevelFromStatsPayload');
  assert.equal(parse({ stats: { AccountLevelNew: { value: 134 } } }), 135);
  assert.equal(parse({ AccountLevelNew: 0 }), 1);
  assert.equal(parse({ AccountLevel: '999999' }), 1000000);
  for (const value of [null, undefined, '', false, -1, Infinity, 'not a level']) {
    assert.throws(() => parse({ AccountLevelNew: value }));
  }
});
test('server reward path includes uncapped SAR with B1 and active boosters', async () => {
  const sarLevelMultiplier = helper(server, 'sarLevelMultiplier');
  const apply = helper(server, 'applyB1BonusAmount');
  for (const level of [135, 10000, 1000000]) {
    const bonus = helper(server, 'getB1BonusForSteamId', {
      dbConnected: true, isValidPlayerId: () => true,
      readStoredB1Count: async () => 100,
      readStoredSarLevel: async () => ({ level }),
      b1MultiplierFromCount: () => 1.1,
      sarLevelMultiplier, SAR_LEVEL_BONUS_PER_LEVEL_VALUE: .0001,
      b1BonusPercentFromMultiplier: n => (n - 1) * 100,
      bonusPercentFromMultiplier: n => (n - 1) * 100
    });
    const data = await bonus('account', { query: async () => ({ rows: [{ multiplier: 2 }] }) });
    const expected = (1.1 + level * .0001) * 2;
    assert.ok(Math.abs(data.multiplier - expected) < 1e-9);
    assert.equal(apply(100, data), Math.round(100 * expected * 10000) / 10000);
  }
});

test('empty or zero SAR configuration cannot silently disable the level boost', () => {
  const rate = helper(server, 'normalizeSarBonusRate');
  for (const value of ['', ' ', '0', 0, undefined, null, -1, Infinity, 'invalid']) {
    assert.equal(rate(value), .0001);
  }
  assert.equal(rate('.002'), .002);
  assert.ok(server.includes('const SAR_LEVEL_BONUS_PER_LEVEL_VALUE = normalizeSarBonusRate(SAR_LEVEL_BONUS_PER_LEVEL)'));
});

test('SAR bonus is displayed separately from the combined arcade bonus', () => {
  const sarLevelMultiplier = helper(server, 'sarLevelMultiplier');
  const bonus = helper(server, 'sarBonusPercentForLevel', {
    sarLevelMultiplier,
    bonusPercentFromMultiplier: value => Math.round((Math.max(Number(value) || 1, 1) - 1) * 10000) / 100
  });
  assert.equal(bonus(136), 1.36);
  assert.equal(bonus(877), 8.77);
  assert.match(html, /SAR bonus/);
  assert.match(html, /Total bonus/);
});
