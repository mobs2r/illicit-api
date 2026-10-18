import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupBody, ADVISORY } from '../src/responses.js';
import { parseDefaultShare } from '../src/config.js';
import { subjectHash } from '../src/crypto.js';

test('lookup bodies drop anything outside the advisory projection', () => {
  const body = lookupBody({
    outcome: 'data',
    band: 'trusted',
    score_bucket: '80-100',
    review_status: 'cleared',
    has_active_global_ban: false,
    last_updated: '2026-01-02T03:04:05.000Z',
    score: 91,
    overridden: true,
    components: { external: 1 },
    steam_id64: '76561198000000000',
    ip: '192.0.2.10',
    email: 'a@example.com',
    name: 'Real Name',
    products: ['omerta'],
    linked_accounts: ['discord:1'],
    evidence: 'ban reason'
  });
  assert.deepEqual(Object.keys(body).sort(), ['advisory', 'result', 'trust']);
  assert.deepEqual(Object.keys(body.trust).sort(), [
    'band', 'hasActiveGlobalBan', 'lastUpdated', 'reviewStatus', 'scoreBucket'
  ]);
  const serialized = JSON.stringify(body);
  for (const hidden of ['91', '192.0.2', 'example.com', 'Real Name', 'omerta', 'discord', 'ban reason', 'overridden']) {
    assert.equal(serialized.includes(hidden), false, hidden);
  }
  assert.equal(body.advisory, ADVISORY);
});

test('no_data is identical for an empty row and a row full of private fields', () => {
  assert.deepEqual(lookupBody(null), lookupBody({
    outcome: 'no_data',
    band: 'review',
    score: 1,
    opt_out: true,
    name: 'Someone'
  }));
  assert.deepEqual(Object.keys(lookupBody({ outcome: 'no_data' })), ['advisory', 'result']);
});

test('unexpected band and bucket values are dropped', () => {
  const body = lookupBody({
    outcome: 'data',
    band: 'banned for cheating',
    score_bucket: '12.5',
    review_status: 'the note says hello',
    has_active_global_ban: 'yes',
    last_updated: 'not-a-date'
  });
  assert.equal(body.trust.band, null);
  assert.equal(body.trust.scoreBucket, null);
  assert.equal(body.trust.reviewStatus, null);
  assert.equal(body.trust.hasActiveGlobalBan, false);
  assert.equal(body.trust.lastUpdated, null);
});

test('default share fails closed unless explicitly enabled', () => {
  for (const value of [undefined, '', '0', 'false', 'no', 'off', 'maybe']) {
    assert.equal(parseDefaultShare(value), false);
  }
  for (const value of ['1', 'true', 'YES', 'on']) {
    assert.equal(parseDefaultShare(value), true);
  }
});

test('audit subject hashes do not contain the steam id', () => {
  const steam = '76561198000000000';
  const hash = subjectHash(steam, 'pepper');
  assert.equal(hash.length, 64);
  assert.equal(hash.includes(steam), false);
  assert.notEqual(subjectHash(steam, 'pepper'), subjectHash(steam, 'other-pepper'));
});
