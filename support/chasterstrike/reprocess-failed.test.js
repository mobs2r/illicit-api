'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  DEFAULT_REPROCESS_SINCE,
  reprocessConfigFromEnv,
  requeueFailedChasterStrikeShareCodes
} = require('./reprocess-failed');

test('reprocessing is off by default in env configuration', () => {
  const cfg = reprocessConfigFromEnv({});
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.dryRun, false);
  assert.equal(cfg.since, DEFAULT_REPROCESS_SINCE);
  assert.equal(cfg.limit, 50);
  assert.equal(cfg.includeAllFailed, false);
});

test('requeueFailedChasterStrikeShareCodes is a no-op when disabled', async () => {
  let called = 0;
  const pool = { async query() { called += 1; return { rows: [] }; } };
  const result = await requeueFailedChasterStrikeShareCodes({ pool, enabled: false });
  assert.deepEqual(result, { enabled: false, dryRun: false, requeued: 0, candidates: 0, ids: [] });
  assert.equal(called, 0);
});

test('dryRun lists eligible failed matches without mutating share_codes', async () => {
  const queries = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      return { rows: [{ id: 'sc-1' }, { id: 'sc-2' }] };
    }
  };
  const result = await requeueFailedChasterStrikeShareCodes({
    pool,
    enabled: true,
    dryRun: true,
    since: '2026-12-20T00:00:00Z',
    limit: 10
  });
  assert.equal(queries.length, 1);
  assert.match(queries[0].sql, /code\.reprocess_attempted_at IS NULL/);
  assert.match(queries[0].sql, /NOT EXISTS/);
  assert.equal(result.dryRun, true);
  assert.equal(result.candidates, 2);
  assert.equal(result.requeued, 0);
  assert.deepEqual(result.ids, ['sc-1', 'sc-2']);
});

test('apply requeues each eligible failed share code once and sets reprocess_attempted_at', async () => {
  const queries = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (queries.length === 1) return { rows: [{ id: 'sc-1' }, { id: 'sc-2' }] };
      return { rows: [{ id: 'sc-1' }] };
    }
  };
  const result = await requeueFailedChasterStrikeShareCodes({
    pool,
    enabled: true,
    dryRun: false,
    limit: 25
  });
  assert.equal(queries.length, 2);
  assert.match(queries[1].sql, /SET status = 'queued'/);
  assert.match(queries[1].sql, /attempts = 0/);
  assert.match(queries[1].sql, /reprocess_attempted_at = NOW\(\)/);
  assert.match(queries[1].sql, /AND code\.analysis_id IS NULL/);
  assert.match(queries[1].sql, /AND code\.reprocess_attempted_at IS NULL/);
  assert.equal(result.candidates, 2);
  assert.equal(result.requeued, 1);
  assert.deepEqual(result.ids, ['sc-1']);
});
