import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupBody, ADVISORY } from '../src/responses.js';
import { loadConfig, parseDefaultShare, parseOwnerIds } from '../src/config.js';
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
    'band', 'hasActiveGlobalBan', 'reviewStatus', 'scoreBucket'
  ]);
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes('2026-01-02'), false);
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
  assert.equal(Object.hasOwn(body.trust, 'lastUpdated'), false);
});

test('default share fails closed unless explicitly enabled', () => {
  for (const value of [undefined, '', '0', 'false', 'no', 'off', 'maybe']) {
    assert.equal(parseDefaultShare(value), false);
  }
  for (const value of ['1', 'true', 'YES', 'on']) {
    assert.equal(parseDefaultShare(value), true);
  }
  const config = loadConfig({});
  assert.equal(config.defaultShare, false);
  assert.deepEqual(config.ownerIds, []);
  assert.equal(config.consoleTicketSecret, '');
});

test('owner ids are a comma-separated allowlist of illicit ids', () => {
  assert.deepEqual(parseOwnerIds(undefined), []);
  assert.deepEqual(parseOwnerIds('not-a-uuid, , also-bad'), []);
  assert.deepEqual(
    parseOwnerIds(' B306BD00-43E4-46A2-A6B2-919B192F6145, nope, 11111111-1111-1111-1111-111111111111 '),
    ['b306bd00-43e4-46a2-a6b2-919b192f6145', '11111111-1111-1111-1111-111111111111']
  );
});

test('live review statuses pass through and anything else is dropped', () => {
  for (const status of ['none', 'pending', 'cleared', 'confirmed']) {
    const body = lookupBody({
      outcome: 'data',
      band: 'normal',
      score_bucket: '40-59',
      review_status: status,
      has_active_global_ban: false
    });
    assert.equal(body.trust.reviewStatus, status);
  }
  assert.equal(lookupBody({
    outcome: 'data',
    band: 'normal',
    score_bucket: '40-59',
    review_status: 'approved',
    has_active_global_ban: false
  }).trust.reviewStatus, null);
});

test('ticket and audit secrets shorter than 32 bytes are treated as unset', () => {
  const short = loadConfig({
    MUSHRUM_AUDIT_PEPPER: 'short-pepper',
    MUSHRUM_CONSOLE_TICKET_SECRET: 'x'.repeat(31)
  });
  assert.equal(short.auditPepper, '');
  assert.equal(short.consoleTicketSecret, '');
  const ok = loadConfig({
    MUSHRUM_AUDIT_PEPPER: 'y'.repeat(32),
    MUSHRUM_CONSOLE_TICKET_SECRET: 'z'.repeat(32)
  });
  assert.equal(ok.auditPepper, 'y'.repeat(32));
  assert.equal(ok.consoleTicketSecret, 'z'.repeat(32));
});

test('audit subject hashes do not contain the steam id', () => {
  const steam = '76561198000000000';
  const hash = subjectHash(steam, 'pepper');
  assert.equal(hash.length, 64);
  assert.equal(hash.includes(steam), false);
  assert.notEqual(subjectHash(steam, 'pepper'), subjectHash(steam, 'other-pepper'));
});
