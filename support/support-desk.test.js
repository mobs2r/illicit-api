'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { createSupportDesk, registerSupportDeskRoutes, guestHash, clean } = require('./support-desk');
const { accessRoleIsAdmin } = require('./access-role');
const ticketId = crypto.randomUUID();
const guest = { guestHash: guestHash('g'.repeat(43)), accountId: null, staff: false };
const account = { accountId: 'local:verified', guestHash: guest.guestHash, staff: false };
const staff = { accountId: 'local:admin', guestHash: null, staff: true };
const baseTicket = { id: ticketId, account_id: null, guest_hash: guest.guestHash, guest_name: 'mobs2r', subject: 'Help', status: 'open', assigned_to: null };
function script(steps) {
  const queries = [];
  const db = { release() {}, async query(sql, args = []) {
    const flat = sql.replace(/\s+/g, ' ').trim(); queries.push({ sql: flat, args });
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(flat)) return { rows: [] };
    const step = steps.shift(); assert.ok(step, `Unexpected query: ${flat}`); assert.match(flat, step.sql);
    if (step.check) step.check(args, flat);
    return { rows: step.rows || [] };
  } };
  return { pool: { query: db.query, connect: async () => db }, queries, done: () => assert.equal(steps.length, 0) };
}
const lockedTicket = { sql: /WHERE t.id = \$1::uuid AND \(t.account_id = \$2::text OR \(t.account_id IS NULL AND t.guest_hash = \$3::text\)\) FOR UPDATE OF t/, rows: [baseTicket] };

test('guest secrets are bounded and stored only as hashes; bodies stay literal text', () => {
  assert.match(guest.guestHash, /^[a-f0-9]{64}$/); assert.notEqual(guest.guestHash, 'g'.repeat(43));
  for (const value of ['', 'short', 'g'.repeat(44), '../../etc/passwd']) assert.equal(guestHash(value), null);
  assert.equal(clean('<img src=x onerror=alert(1)>\nHello', 2000), '<img src=x onerror=alert(1)>\nHello');
  assert.throws(() => clean('x'.repeat(2001), 2000)); assert.throws(() => clean({}, 2000));
});

test('guest, signed-in account and ordinary moderator cannot request staff scope', async () => {
  const h = script([]), desk = createSupportDesk(h.pool);
  for (const actor of [guest, account, { ...account, staff: accessRoleIsAdmin('moderator') }]) {
    await assert.rejects(desk.list(actor, { scope: 'staff' }), e => e.statusCode === 403);
    await assert.rejects(desk.read(actor, ticketId, { scope: 'staff' }), e => e.statusCode === 403);
    await assert.rejects(desk.send(actor, ticketId, { scope: 'staff', nonce: crypto.randomUUID(), body: 'Hi' }), e => e.statusCode === 403);
    await assert.rejects(desk.update(actor, ticketId, { scope: 'staff', assign: true }), e => e.statusCode === 403);
  }
  assert.equal(h.queries.filter(q => !/^(BEGIN|ROLLBACK)$/.test(q.sql)).length, 0);
});

test('a different guest/account gets 404 on reads, sends and updates; no transcript query follows', async () => {
  for (const method of ['read', 'send', 'update']) for (const actor of [guest, account]) {
    const h = script([{ ...lockedTicket, rows: [], check(args) { assert.deepEqual(args, [ticketId, actor.accountId, actor.guestHash]); } }]);
    await assert.rejects(createSupportDesk(h.pool)[method](actor, ticketId, { body: 'Hi', nonce: crypto.randomUUID(), status: 'closed' }), e => e.statusCode === 404);
    h.done(); assert.equal(h.queries.at(-1).sql, 'ROLLBACK');
  }
});

test('linking requires a verified account and atomically revokes the guest capability', async () => {
  const h = script([{ sql: /UPDATE support_desk_tickets SET account_id = \$1, guest_hash = NULL.*WHERE account_id IS NULL AND guest_hash = \$2 RETURNING id/, rows: [{ id: ticketId }], check(args) { assert.deepEqual(args, [account.accountId, guest.guestHash]); } }]);
  const desk = createSupportDesk(h.pool);
  await assert.rejects(desk.claim(guest), e => e.statusCode === 401);
  assert.deepEqual(await desk.claim(account), { linked: 1 }); h.done();
});

test('ticket lists bind the real identity, use tuple cursors and never return secret hashes', async () => {
  const h = script([{ sql: /WHERE \(\$6::boolean OR \(t.account_id = \$1::text OR \(t.account_id IS NULL AND t.guest_hash = \$2::text\)\)\).*\(t.updated_at, t.id\) <.*LIMIT 50/, rows: [baseTicket], check(args) { assert.deepEqual(args.slice(0, 2), [null, guest.guestHash]); assert.equal(args[5], false); } }]);
  const data = await createSupportDesk(h.pool).list(guest, { account_id: 'someone-else', isAdmin: true });
  assert.equal(data.tickets[0].name, 'mobs2r'); assert.equal(data.tickets[0].linked, false);
  assert.ok(!JSON.stringify(data).includes(guest.guestHash)); h.done();
});

test('only verified staff can read across tickets and their SQL still has bounded cursors', async () => {
  const h = script([{ sql: /WHERE t.id = \$1::uuid FOR UPDATE OF t/, rows: [baseTicket] },
    { sql: /WHERE m.ticket_id = \$1 AND m.id > \$2::bigint ORDER BY m.id LIMIT 100/, rows: [], check(args) { assert.deepEqual(args, [ticketId, '20', 'mobs2r']); } }]);
  const data = await createSupportDesk(h.pool).read(staff, ticketId, { scope: 'staff', after: '20' }); assert.equal(data.ticket.subject, 'Help'); h.done();
});

test('guest replies ignore forged staff/account/emote fields and use no owned-emote lookup', async () => {
  let resolved = 0;
  const h = script([lockedTicket, { sql: /SELECT body, account_id, sender_kind/, rows: [] },
    { sql: /INSERT INTO support_desk_messages/, check(args) { assert.deepEqual(args.slice(1, 5), [null, 'guest', ':owned:', '[]']); } },
    { sql: /UPDATE support_desk_tickets SET status/, check(args) { assert.equal(args[1], 'open'); } }]);
  await createSupportDesk(h.pool, { resolveEmotes: async () => { resolved++; return []; } }).send(guest, ticketId, { nonce: crypto.randomUUID(), body: ':owned:', account_id: 'admin', sender_kind: 'staff', emotes: [{ iconUrl: 'https://evil.invalid' }] });
  assert.equal(resolved, 0); h.done();
});

test('account replies use server-owned emotes; staff replies mark waiting and audit the actor', async () => {
  for (const actor of [account, staff]) {
    const h = script([{ ...lockedTicket, sql: /FOR UPDATE OF t/ }, { sql: /SELECT body, account_id, sender_kind/ },
      { sql: /INSERT INTO support_desk_messages/, check(args) { assert.equal(args[1], actor.accountId); assert.equal(args[2], actor.staff ? 'staff' : 'account'); assert.equal(args[4], '[{"name":"owned"}]'); } },
      { sql: /UPDATE support_desk_tickets SET status/, check(args) { assert.equal(args[1], actor.staff ? 'waiting' : 'open'); } }]);
    const desk = createSupportDesk(h.pool, { resolveEmotes: async (id, body) => { assert.equal(id, actor.accountId); assert.equal(body, ':owned:'); return [{ name: 'owned' }]; } });
    await desk.send(actor, ticketId, { nonce: crypto.randomUUID(), body: ':owned:', scope: actor.staff ? 'staff' : 'mine' }); h.done();
  }
});

test('reply retries are idempotent even after close; changed content/actor returns 409', async () => {
  for (const prior of [{ body: 'Hi', account_id: null, sender_kind: 'guest' }, { body: 'Changed', account_id: null, sender_kind: 'guest' }, { body: 'Hi', account_id: account.accountId, sender_kind: 'account' }]) {
    const h = script([{ ...lockedTicket, rows: [{ ...baseTicket, status: 'closed' }] }, { sql: /SELECT body, account_id, sender_kind/, rows: [prior] }]);
    const request = createSupportDesk(h.pool).send(guest, ticketId, { nonce: crypto.randomUUID(), body: 'Hi' });
    if (prior.body === 'Hi' && prior.account_id === null) assert.deepEqual(await request, { ok: true });
    else await assert.rejects(request, e => e.statusCode === 409);
    h.done();
  }
});

test('closed tickets reject new messages and all updates create a system audit entry', async () => {
  const h = script([{ ...lockedTicket, rows: [{ ...baseTicket, status: 'closed' }] }, { sql: /SELECT body, account_id, sender_kind/ }]);
  await assert.rejects(createSupportDesk(h.pool).send(guest, ticketId, { nonce: crypto.randomUUID(), body: 'Hi' }), e => e.statusCode === 409); h.done();
  const update = script([lockedTicket, { sql: /UPDATE support_desk_tickets SET status/, check(args) { assert.equal(args[1], 'closed'); } }, { sql: /'system'/, check(args) { assert.equal(args[2], 'Ticket closed.'); } }]);
  await createSupportDesk(update.pool).update(guest, ticketId, { status: 'closed' }); update.done();
});

test('creating a ticket is atomic and refuses excessive open tickets', async () => {
  const h = script([{ sql: /pg_advisory_xact_lock/ }, { sql: /SELECT id FROM support_desk_tickets/ }, { sql: /count\(\*\).*account_id = \$1::text.*guest_hash = \$2::text/, rows: [{ count: 10 }] }]);
  await assert.rejects(createSupportDesk(h.pool).create(guest, { id: ticketId, subject: 'Hi', body: 'Hi' }), e => e.statusCode === 429); h.done();
  assert.equal(h.queries.at(-1).sql, 'ROLLBACK');
});

test('ticket creation ignores supplied ownership and retry inserts no duplicate messages', async () => {
  const h = script([{ sql: /pg_advisory_xact_lock/ }, { sql: /SELECT id FROM support_desk_tickets/ }, { sql: /count\(\*\)/, rows: [{ count: 0 }] },
    { sql: /INSERT INTO support_desk_tickets/, check(args) { assert.deepEqual(args, [ticketId, null, guest.guestHash, 'Guest', 'Help']); } },
    { sql: /INSERT INTO support_desk_messages/, check(args) { assert.deepEqual(args, [ticketId, null, 'guest', 'Hi', '[]']); } },
    { sql: /WHERE t.id = \$1::uuid AND/, rows: [baseTicket] }]);
  const result = await createSupportDesk(h.pool).create(guest, { id: ticketId, subject: 'Help', body: 'Hi', account_id: 'admin', isAdmin: true });
  assert.equal(result.id, ticketId); h.done();
  const retry = script([{ sql: /pg_advisory_xact_lock/ }, { sql: /SELECT id FROM support_desk_tickets/, rows: [{ id: ticketId }] },
    { sql: /WHERE t.id = \$1::uuid AND/, rows: [baseTicket] }, { sql: /SELECT body FROM support_desk_messages/, rows: [{ body: 'Hi' }] }]);
  assert.equal((await createSupportDesk(retry.pool).create(guest, { id: ticketId, subject: 'Help', body: 'Hi' })).id, ticketId); retry.done();
});

test('schema is private, indexed, idempotent and only trusts the existing API database role', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261019001015_support_desk.sql'), 'utf8');
  for (const name of ['support_desk_tickets', 'support_desk_messages']) assert.match(sql, new RegExp(`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY`));
  assert.match(sql, /REVOKE ALL ON support_desk_tickets, support_desk_messages FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /CREATE POLICY support_api_only.*TO omerta_app/); assert.doesNotMatch(sql, /SECURITY DEFINER|CREATE ROLE|TO anon|TO authenticated|DROP TABLE/);
  assert.match(sql, /UNIQUE \(ticket_id, client_nonce\)/); assert.match(sql, /support_desk_message_cursor/);
  assert.ok(require('./schema-bootstrap').TAIL_MIGRATION_FILES.includes('20261019001015_support_desk.sql'));
  const grantSql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261019001556_support_desk_least_privilege.sql'), 'utf8');
  assert.match(grantSql, /REVOKE ALL ON support_desk_tickets, support_desk_messages FROM omerta_app/);
  assert.match(grantSql, /GRANT SELECT, INSERT ON support_desk_messages TO omerta_app/);
  assert.doesNotMatch(grantSql, /GRANT.*DELETE/);
});

test('HTTP auth fails closed, rate limits writes, keeps transcripts private and serves a strict iframe policy', async t => {
  const app = express(); app.use(express.json()); let allow = true;
  const pool = { query: async () => ({ rows: [] }) };
  registerSupportDeskRoutes(app, { pool, requireUser(req, res, next) { if (req.get('Authorization') !== 'Bearer valid') return res.status(401).json({ error: 'Expired' }); req.steamId = 'verified'; next(); },
    accessRole: async () => null, accessRoleIsAdmin, rateLimit: () => allow });
  const server = http.createServer(app); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  let response = await fetch(`${base}/api/support/tickets?scope=staff`, { headers: { 'X-Support-Guest': 'g'.repeat(43) } }); assert.equal(response.status, 403); assert.match(response.headers.get('cache-control'), /no-store/);
  response = await fetch(`${base}/api/support/session`, { headers: { Authorization: 'Bearer expired' } }); assert.equal(response.status, 401);
  response = await fetch(`${base}/api/support/session`, { headers: { Authorization: 'Basic forged' } }); assert.equal(response.status, 401);
  response = await fetch(`${base}/support/desk`); const csp = response.headers.get('content-security-policy'); assert.match(csp, /script-src 'self';/); assert.match(csp, /https:\/\/mobs2r.github.io/); assert.doesNotMatch(csp, /unsafe-inline/); assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
  allow = false; response = await fetch(`${base}/api/support/link`, { method: 'POST' }); assert.equal(response.status, 429);
});

test('client renders text safely and auth messages require origin, source and one-time nonce', () => {
  const js = fs.readFileSync(path.join(__dirname, 'support-desk/desk.js'), 'utf8');
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|\.cookie|auth.*searchParams\.set/);
  assert.match(js, /event.origin !== location.origin/); assert.match(js, /event.source !== loginPopup/); assert.match(js, /event.data.nonce !== loginNonce/);
  assert.match(js, /refreshSession\(received\)/); assert.match(js, /pendingReply.nonce/); assert.match(js, /credentials: 'omit'/);
  assert.match(js, /createTextNode\(part\)/); assert.match(js, /document.hidden/);
  const html = fs.readFileSync(path.join(__dirname, 'support-desk/index.html'), 'utf8'); assert.doesNotMatch(html, /\son\w+=|<script>|\sstyle=/);
});
