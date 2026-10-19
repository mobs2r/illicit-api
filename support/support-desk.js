'use strict';

const crypto = require('crypto');
const path = require('path');
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const id = value => { if (!UUID.test(String(value || ''))) throw fail(400, 'Invalid request ID.'); return value.toLowerCase(); };
const clean = (value, max) => {
  if (typeof value !== 'string') throw fail(400, 'Enter text for this field.');
  const result = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (!result || [...result].length > max) throw fail(400, `Use between 1 and ${max} characters.`);
  return result;
};
function guestHash(value) {
  return /^[A-Za-z0-9_-]{43}$/.test(String(value || '')) ? crypto.createHash('sha256').update(value).digest('hex') : null;
}
const visibleTicket = row => ({ id: row.id, subject: row.subject, status: row.status,
  name: row.owner_name || row.guest_name, linked: !!row.account_id,
  assignedTo: row.assigned_name || null, createdAt: row.created_at, updatedAt: row.updated_at });
const TICKET_SELECT = `SELECT t.*, p.username AS owner_name, a.username AS assigned_name
  FROM support_desk_tickets t LEFT JOIN players p ON p.steam_id = t.account_id
  LEFT JOIN players a ON a.steam_id = t.assigned_to`;
const OWNED = `(t.account_id = $2::text OR (t.account_id IS NULL AND t.guest_hash = $3::text))`;

function createSupportDesk(pool, { resolveEmotes = async () => [], checkBody = async body => body } = {}) {
  const transaction = async work => {
    const db = await pool.connect();
    try { await db.query('BEGIN'); const result = await work(db); await db.query('COMMIT'); return result; }
    catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  };
  function credentials(actor) {
    if (!actor.accountId && !actor.guestHash) throw fail(401, 'Open a guest session or sign in to continue.');
    return [actor.accountId || null, actor.guestHash || null];
  }
  async function ticket(db, actor, ticketId, staff = false, lock = false) {
    const key = id(ticketId);
    if (staff && !actor.staff) throw fail(403, 'Admin permission required.');
    const values = staff ? [key] : [key, ...credentials(actor)];
    const found = await db.query(`${TICKET_SELECT} WHERE t.id = $1::uuid ${staff ? '' : `AND ${OWNED}`}${lock ? ' FOR UPDATE OF t' : ''}`, values);
    if (!found.rows[0]) throw fail(404, 'Ticket not found.');
    return found.rows[0];
  }
  async function create(actor, input) {
    const key = id(input.id), subject = clean(input.subject, 160), body = clean(input.body, 2000);
    const name = clean(input.name || 'Guest', 40), owner = credentials(actor);
    return transaction(async db => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`support:${owner[0] || owner[1]}`]);
      const existing = await db.query('SELECT id FROM support_desk_tickets WHERE id = $1', [key]);
      if (existing.rows.length) {
        const row = await ticket(db, actor, key);
        const first = await db.query('SELECT body FROM support_desk_messages WHERE ticket_id = $1 ORDER BY id LIMIT 1', [key]);
        if (row.subject !== subject || first.rows[0]?.body !== body) throw fail(409, 'Request ID already used.');
        return visibleTicket(row);
      }
      const count = await db.query(`SELECT count(*)::int AS count FROM support_desk_tickets t WHERE ${OWNED.replaceAll('$2', '$1').replaceAll('$3', '$2')} AND t.status <> 'closed'`, owner);
      if (count.rows[0].count >= 10) throw fail(429, 'Please continue an existing ticket before opening another.');
      const checked = await checkBody(body, actor.accountId, db);
      await db.query(`INSERT INTO support_desk_tickets(id, account_id, guest_hash, guest_name, subject)
        VALUES ($1, $2, $3, $4, $5)`, [key, owner[0], owner[0] ? null : owner[1], name, subject]);
      const emotes = actor.accountId ? await resolveEmotes(actor.accountId, checked, db) : [];
      await db.query(`INSERT INTO support_desk_messages(ticket_id, account_id, sender_kind, body, emotes, client_nonce)
        VALUES ($1, $2, $3, $4, $5::jsonb, $1)`, [key, owner[0], owner[0] ? 'account' : 'guest', checked, JSON.stringify(emotes)]);
      return visibleTicket(await ticket(db, actor, key));
    });
  }
  async function list(actor, query = {}) {
    const staff = query.scope === 'staff';
    if (staff && !actor.staff) throw fail(403, 'Admin permission required.');
    const status = ['open', 'waiting', 'closed'].includes(query.status) ? query.status : null;
    const before = query.before ? new Date(query.before) : null;
    if (before && !Number.isFinite(before.getTime())) throw fail(400, 'Invalid cursor.');
    const values = [...credentials(actor), status, before, query.beforeId ? id(query.beforeId) : 'ffffffff-ffff-4fff-bfff-ffffffffffff', staff];
    const found = await pool.query(`${TICKET_SELECT} WHERE ($6::boolean OR ${OWNED.replaceAll('$2', '$1').replaceAll('$3', '$2')})
      AND ($3::text IS NULL OR t.status = $3::text)
      AND ($4::timestamptz IS NULL OR (t.updated_at, t.id) < ($4::timestamptz, $5::uuid))
      ORDER BY t.updated_at DESC, t.id DESC LIMIT 50`, values);
    return { tickets: found.rows.map(visibleTicket), next: found.rows.length === 50 ? { before: found.rows.at(-1).updated_at, beforeId: found.rows.at(-1).id } : null };
  }
  async function read(actor, ticketId, query = {}) {
    return transaction(async db => {
      const row = await ticket(db, actor, ticketId, query.scope === 'staff', true);
      const after = /^\d{1,18}$/.test(String(query.after || '0')) ? String(query.after || '0') : null;
      if (!after) throw fail(400, 'Invalid message cursor.');
      const messages = await db.query(`SELECT m.id::text, m.body, m.emotes, m.sender_kind, m.created_at,
        COALESCE(p.username, $3::text) AS name FROM support_desk_messages m
        LEFT JOIN players p ON p.steam_id = m.account_id WHERE m.ticket_id = $1 AND m.id > $2::bigint
        ORDER BY m.id LIMIT 100`, [row.id, after, row.guest_name]);
      return { ticket: visibleTicket(row), messages: messages.rows, more: messages.rows.length === 100 };
    });
  }
  async function send(actor, ticketId, input) {
    const nonce = id(input.nonce), body = clean(input.body, 2000), staff = input.scope === 'staff';
    return transaction(async db => {
      const row = await ticket(db, actor, ticketId, staff, true);
      const previous = await db.query('SELECT body, account_id, sender_kind FROM support_desk_messages WHERE ticket_id = $1 AND client_nonce = $2', [row.id, nonce]);
      if (previous.rows.length) {
        const prior = previous.rows[0];
        if (prior.body !== body || (prior.account_id || null) !== (actor.accountId || null) || (prior.sender_kind === 'staff') !== staff) throw fail(409, 'Request ID already used.');
        return { ok: true };
      }
      if (row.status === 'closed') throw fail(409, 'Reopen this ticket before replying.');
      const checked = await checkBody(body, actor.accountId, db);
      const emotes = actor.accountId ? await resolveEmotes(actor.accountId, checked, db) : [];
      await db.query(`INSERT INTO support_desk_messages(ticket_id, account_id, sender_kind, body, emotes, client_nonce)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6)`, [row.id, actor.accountId || null, staff ? 'staff' : actor.accountId ? 'account' : 'guest', checked, JSON.stringify(emotes), nonce]);
      await db.query(`UPDATE support_desk_tickets SET status = $2, updated_at = now() WHERE id = $1`, [row.id, staff ? 'waiting' : 'open']);
      return { ok: true };
    });
  }
  async function update(actor, ticketId, input) {
    const status = input.status;
    if (status !== undefined && !['open', 'waiting', 'closed'].includes(status)) throw fail(400, 'Invalid status.');
    if (input.assign !== undefined && (input.scope !== 'staff' || !actor.staff)) throw fail(403, 'Admin permission required.');
    return transaction(async db => {
      const row = await ticket(db, actor, ticketId, input.scope === 'staff', true);
      if (input.scope !== 'staff' && status === 'waiting') throw fail(403, 'Admin permission required.');
      const next = status || row.status, assigned = input.assign === true ? actor.accountId : input.assign === false ? null : row.assigned_to;
      if (row.status === next && assigned === row.assigned_to) return { ok: true };
      await db.query('UPDATE support_desk_tickets SET status = $2, assigned_to = $3, updated_at = now() WHERE id = $1', [row.id, next, assigned]);
      await db.query(`INSERT INTO support_desk_messages(ticket_id, account_id, sender_kind, body, client_nonce)
        VALUES ($1, $2, 'system', $3, $4)`, [row.id, actor.accountId || null, `Ticket ${next}${assigned !== row.assigned_to ? assigned ? ' · assigned to support' : ' · unassigned' : ''}.`, crypto.randomUUID()]);
      return { ok: true };
    });
  }
  async function claim(actor) {
    if (!actor.accountId) throw fail(401, 'Sign in to link your tickets.');
    if (!actor.guestHash) return { linked: 0 };
    const result = await pool.query(`UPDATE support_desk_tickets SET account_id = $1, guest_hash = NULL, updated_at = now()
      WHERE account_id IS NULL AND guest_hash = $2 RETURNING id`, [actor.accountId, actor.guestHash]);
    return { linked: result.rows.length };
  }
  return { create, list, read, send, update, claim };
}

function registerSupportDeskRoutes(app, options) {
  const { pool, requireUser, accessRole, accessRoleIsAdmin, rateLimit, available = () => true } = options;
  const desk = createSupportDesk(pool, options);
  const auth = (req, res, next) => {
    if (!available()) return res.status(503).json({ error: 'Support is temporarily unreachable. Please retry.' });
    // This iframe explicitly chooses account or guest mode. Never infer an identity from a display name.
    if (req.get('Authorization')) {
      if (!/^Bearer \S+$/i.test(req.get('Authorization'))) return res.status(401).json({ error: 'Invalid authorization.' });
      return Promise.resolve(requireUser(req, res, next)).catch(next);
    }
    return next();
  };
  const endpoint = (action, write = false) => [auth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      if (write && !rateLimit(`support:${req.ip}:${req.steamId || 'guest'}`, 60000, 25)) throw fail(429, 'Please wait a moment before trying again.');
      const actor = { accountId: req.steamId || null, guestHash: guestHash(req.get('X-Support-Guest')),
        staff: req.steamId ? accessRoleIsAdmin(await accessRole(req.steamId, pool)) : false };
      res.json(await action(actor, req));
    } catch (error) {
      if (!error.statusCode) console.error('Support desk request failed:', error.code || 'internal');
      res.status(error.statusCode || 503).json({ error: error.statusCode ? error.message : 'Support is temporarily unreachable. Please retry.' });
    }
  }];
  app.get('/api/support/session', ...endpoint(async actor => {
    const user = actor.accountId ? (await pool.query('SELECT username FROM players WHERE steam_id = $1', [actor.accountId])).rows[0] : null;
    return { signedIn: !!actor.accountId, name: user?.username || 'Guest', staff: actor.staff };
  }));
  app.get('/api/support/tickets', ...endpoint((actor, req) => desk.list(actor, req.query)));
  app.post('/api/support/tickets', ...endpoint((actor, req) => {
    if (!rateLimit(`support-create:${req.ip}`, 600000, 10)) throw fail(429, 'Please continue an existing ticket, or try again later.');
    return desk.create(actor, req.body);
  }, true));
  app.post('/api/support/link', ...endpoint(actor => desk.claim(actor), true));
  app.get('/api/support/tickets/:id', ...endpoint((actor, req) => desk.read(actor, req.params.id, req.query)));
  app.post('/api/support/tickets/:id/messages', ...endpoint((actor, req) => desk.send(actor, req.params.id, req.body), true));
  app.patch('/api/support/tickets/:id', ...endpoint((actor, req) => desk.update(actor, req.params.id, req.body), true));
  const staticDir = path.join(__dirname, 'support-desk');
  app.get('/support/desk', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.removeHeader('X-Frame-Options');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' https://illicit.page https://www.illicit.page https://mmm.page https://*.mmm.page https://mobs2r.github.io");
    res.sendFile(path.join(staticDir, 'index.html'));
  });
  for (const file of ['desk.js', 'desk.css', 'login-bridge.js']) {
    app.get(`/support/${file}`, (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(staticDir, file)); });
  }
  return desk;
}
module.exports = { createSupportDesk, registerSupportDeskRoutes, guestHash, clean };
