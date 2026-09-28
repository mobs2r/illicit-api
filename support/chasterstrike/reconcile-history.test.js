'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { INVALID_RESPONSE, confirmedRepairs, createHistoryReconciler } = require('./reconcile-history');
const row = { id: 'r', chaster_lock_id: 'l', action_status: 'failed', action_error: INVALID_RESPONSE, planned_actions: [{ name: 'add_time', seconds: 855 }], applied_actions: [], relief_reserved_at: '2026-09-28T02:30:16.857Z' };
const log = { _id: 'receipt', lock: 'l', role: 'extension', prefix: 'default', type: 'time_changed', payload: { duration: 855 }, createdAt: '2026-09-28T02:30:17.100Z' };

function apiHarness(response) {
  const source = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const api = source.slice(source.indexOf('async function chasterExtensionApiJson('), source.indexOf('async function chasterAccountIdForUser('));
  const action = source.slice(source.indexOf('async function applyChasterStrikeAction('), source.indexOf('async function applyChasterStrikeAction(') + source.slice(source.indexOf('async function applyChasterStrikeAction(')).indexOf('  const accessToken =')) + '\n}';
  const calls = [];
  const context = { CHASTER_EXTENSION_CLIENT_ID_VALUE: 'client', CHASTER_EXTENSION_API_TOKEN_VALUE: 'secret', CHASTER_API_ORIGIN: 'https://chaster.test', AbortSignal,
    chasterExtensionError: (status, message) => Object.assign(new Error(message), { status }),
    chasterStrikeHttpError: (status, message) => Object.assign(new Error(message), { status }),
    fetch: async (url, options) => { calls.push({ url, options }); if (response instanceof Error) throw response; return response; }
  };
  vm.createContext(context);
  vm.runInContext(api + action, context);
  return { context, calls };
}

test('confirmed action responses accept empty 200, 201 and 204 exactly once', async () => {
  for (const status of [200, 201, 204]) {
    const { context, calls } = apiHarness(new Response(null, { status }));
    await context.applyChasterStrikeAction('a', 'l', { name: 'add_time', seconds: 855 }, 's');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.redirect, 'error');
    assert.equal(calls[0].url, 'https://chaster.test/api/extensions/sessions/s/action');
    assert.deepEqual(JSON.parse(calls[0].options.body), { action: { name: 'add_time', params: 855 } });
  }
});

test('unconfirmed HTTP/network failures do not become successful actions; session JSON stays strict', async () => {
  for (const response of [new Response(null, { status: 202 }), new Response(null, { status: 401 }), new Response(null, { status: 403 }), new Response(null, { status: 500 }), new Error('timeout')]) {
    const { context, calls } = apiHarness(response);
    await assert.rejects(context.applyChasterStrikeAction('a', 'l', { name: 'remove_time', seconds: 15 }, 's'));
    assert.equal(calls.length, 1);
  }
  const { context } = apiHarness(new Response('', { status: 200 }));
  await assert.rejects(context.chasterExtensionApiJson('/auth/sessions/token'), /invalid extension response/);
});

test('history repairs require unique signed, same-lock, close-time extension evidence', () => {
  assert.equal(confirmedRepairs([row], [log], 'l').length, 1);
  const removal = { ...row, planned_actions: [{ name: 'remove_time', seconds: 15 }] };
  assert.equal(confirmedRepairs([removal], [{ ...log, payload: { duration: -15 } }], 'l').length, 1);
  for (const change of [{ lock: 'other' }, { role: 'keyholder' }, { prefix: 'other' }, { type: 'frozen' }, { createdAt: '2026-09-28T02:31:17Z' }, { payload: { duration: -855 } }, { payload: { duration: '855' } }, { payload: {} }]) {
    assert.deepEqual(confirmedRepairs([row], [{ ...log, ...change }], 'l'), []);
  }
  assert.deepEqual(confirmedRepairs([row], [log, { ...log, _id: 'another' }], 'l'), []);
  assert.deepEqual(confirmedRepairs([row, { ...row, id: 'other' }], [log], 'l'), []);
  assert.deepEqual(confirmedRepairs([row, { receipt: { id: log._id } }], [log], 'l'), []);
  assert.deepEqual(confirmedRepairs([{ ...row, applied_actions: row.planned_actions }], [log], 'l'), []);
  assert.deepEqual(confirmedRepairs([{ ...row, action_error: 'Other error' }], [log], 'l'), []);
});

test('reconciliation only reads remote history and conditionally repairs stored evidence, never reapplies actions', async () => {
  const queries = [], requests = [];
  const pool = { query: async (sql, args) => { queries.push({ sql, args }); return sql.startsWith('SELECT') ? { rows: [row] } : { rowCount: 1 }; } };
  const reconcile = createHistoryReconciler({ pool, chasterApi: async (url, options) => { requests.push({ url, options }); return { results: [log], hasMore: false }; } });
  assert.equal(await reconcile({ sessionId: 's', lockId: 'l', role: 'visitor' }), 0);
  assert.equal(await reconcile({ sessionId: 's', lockId: 'l', role: 'wearer' }), 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/sessions/s/logs/search');
  assert.deepEqual(requests[0].options.body, { role: 'wearer', limit: 100, showOnlyExtensionActions: true });
  assert.match(queries[1].sql, /action_status='failed' AND action_error=\$8 AND applied_actions='\[\]'::jsonb/);
  assert.equal(queries[1].args[1], 'applied');
  assert.deepEqual(JSON.parse(queries[1].args[0]), row.planned_actions);
  assert.equal(JSON.parse(queries[1].args[4]).id, log._id);
  assert.equal(await reconcile({ sessionId: 's', lockId: 'l', role: 'wearer' }), 0);
});

test('partial plans only recover the first attempted action; incomplete history is not used', async () => {
  let saved;
  const pool = { query: async (sql, args) => sql.startsWith('SELECT') ? { rows: [{ ...row, planned_actions: [...row.planned_actions, { name: 'freeze' }] }] } : (saved = args, { rowCount: 1 }) };
  const reconcile = createHistoryReconciler({ pool, chasterApi: async () => ({ results: [log], hasMore: false }) });
  assert.equal(await reconcile({ sessionId: 's', lockId: 'l', role: 'keyholder' }), 1);
  assert.equal(saved[1], 'partial');
  assert.deepEqual(JSON.parse(saved[0]), row.planned_actions);
  saved = null;
  const incomplete = createHistoryReconciler({ pool, chasterApi: async () => ({ results: [log], hasMore: true }) });
  assert.equal(await incomplete({ sessionId: 's', lockId: 'l', role: 'wearer' }), 0);
  assert.equal(saved, null);
});
