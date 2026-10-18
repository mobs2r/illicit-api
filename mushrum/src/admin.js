import crypto from 'node:crypto';
import { parseEd25519PublicKey, readAdminToken, signAdminToken, verifyBearerSecret } from './crypto.js';
import { createRateLimiter } from './ratelimit.js';
import { ADVISORY } from './responses.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_ID = /^[A-Za-z0-9]{8,64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{1,40}$/;
const BANDS = new Set(['trusted', 'normal', 'watch', 'review']);
const BUCKETS = new Set(['0-19', '20-39', '40-59', '60-79', '80-100']);
const REVIEWS = new Set(['none', 'pending', 'cleared', 'confirmed']);
const SESSION_MS = 12 * 60 * 60 * 1000;
const TICKET_MS = 60 * 1000;

const NOTICES = {
  saved: 'Saved.',
  created: 'Operator created.',
  registered: 'Public key registered. The private key stays with the operator.',
  revoked: 'Key revoked.',
  rotated: 'Key rotated. The previous key id no longer signs.',
  status: 'Operator status updated.',
  appeal: 'Appeal updated. Accepting one clears the review flag for a person to look at. It is not an automatic ban.',
  dispute: 'Opt-out dispute updated. Upholding one turns sharing off for the next lookup.'
};

const OPERATOR_SCOPES = Object.freeze(['id:read', 'trust:read']);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const CSS = `
  :root { color-scheme: dark; }
  body { margin: 0; background: #100e0c; color: #e7d7b1; font: 15px/1.45 ui-monospace, "Cascadia Mono", monospace; }
  main { width: min(1100px, calc(100% - 28px)); margin: 28px auto 64px; }
  h1 { margin: 0 0 8px; font-size: 28px; letter-spacing: .08em; color: #d6ff4a; text-shadow: 3px 0 #ff4d6d; }
  h2 { margin: 28px 0 8px; color: #d6ff4a; font-size: 16px; letter-spacing: .06em; }
  p, li { color: #c8b89a; }
  form, table, .secret { background: #1a1612; border: 2px solid #d6ff4a; box-shadow: 6px 6px 0 #ff4d6d; padding: 16px; margin: 12px 0; }
  label { display: block; margin: 8px 0; }
  input, select, textarea { width: min(420px, 100%); background: #0c0b09; color: #d6ff4a; border: 1px dashed #d6ff4a; padding: 8px; font: inherit; }
  textarea { min-height: 72px; }
  button { margin-top: 8px; background: #d6ff4a; color: #16120c; border: 0; padding: 8px 14px; font: inherit; font-weight: 700; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; vertical-align: top; padding: 8px; border-bottom: 1px solid #3a3228; }
  .warn { color: #ffb4c0; }
  .inline { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; }
  .inline form { border: 0; box-shadow: none; padding: 0; margin: 0; background: transparent; }
  code { color: #d6ff4a; word-break: break-all; }
`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}

export function gatePage() {
  return page('Mushrum console', `
    <h1>MUSHRUM // CONSOLE</h1>
    <p>This console is for Omerta admins. Open it from Omerta privacy settings while you are signed in. There is no separate password.</p>
    <p>${escapeHtml(ADVISORY)}</p>`);
}

function presentOperator(row) {
  return {
    operatorId: row.operator_id,
    slug: row.slug,
    status: row.status === 'suspended' ? 'suspended' : 'active',
    createdAt: row.created_at ?? null,
    keyId: row.key_id || null,
    keyStatus: row.key_status === 'revoked' ? 'revoked' : (row.key_status === 'active' ? 'active' : null),
    scopes: Array.isArray(row.scopes) ? row.scopes.map(item => String(item)) : [],
    rateLimitPerMin: row.rate_limit_per_min ?? null,
    quotaLimit: row.quota_limit ?? null,
    quotaPeriod: row.quota_period === 'month' ? 'month' : (row.quota_period ? 'day' : null)
  };
}

function presentAudit(row) {
  const detail = row.detail && typeof row.detail === 'object' && !Array.isArray(row.detail) ? row.detail : {};
  const subject = typeof detail.subject === 'string' && /^[a-f0-9]{64}$/.test(detail.subject) ? detail.subject : null;
  const keyId = typeof detail.key_id === 'string' && KEY_ID.test(detail.key_id) ? detail.key_id : null;
  return {
    at: row.at ?? null,
    action: 'cloud_lookup',
    targetId: row.target_id || null,
    keyId,
    outcome: detail.outcome === 'data' ? 'data' : 'no_data',
    subject
  };
}

function presentAppeal(row) {
  return {
    illicitId: row.illicit_id,
    appealAt: row.appeal_at ?? null,
    appealNote: String(row.appeal_note || ''),
    reviewStatus: REVIEWS.has(row.review_status) ? row.review_status : 'none',
    band: BANDS.has(row.band) ? row.band : null,
    scoreBucket: BUCKETS.has(row.score_bucket) ? row.score_bucket : null
  };
}

function presentDispute(row) {
  return {
    disputeId: row.dispute_id,
    illicitId: row.illicit_id,
    note: String(row.note || ''),
    status: row.status === 'open' ? 'open' : String(row.status || ''),
    createdAt: row.created_at ?? null
  };
}

export function presentConsole(data) {
  return {
    advisory: ADVISORY,
    operators: (data.operators || []).map(presentOperator),
    audit: (data.audit || []).map(presentAudit),
    appeals: (data.appeals || []).map(presentAppeal),
    disputes: (data.disputes || []).map(presentDispute)
  };
}

export function consolePage(data, notice) {
  const view = presentConsole(data);
  const operators = view.operators;
  const seen = new Map();
  for (const row of operators) {
    if (!seen.has(row.operatorId)) seen.set(row.operatorId, row);
  }
  const operatorOptions = [...seen.values()].map(row => `<option value="${escapeHtml(row.operatorId)}">${escapeHtml(row.slug)}</option>`).join('');
  const operatorRows = [...seen.values()].map(row => `
    <tr>
      <td>${escapeHtml(row.slug)}</td>
      <td>${escapeHtml(row.status)}</td>
      <td>
        <form method="post" action="/admin/operators/status" class="inline">
          <input type="hidden" name="csrf" value="${escapeHtml(data.csrf)}">
          <input type="hidden" name="operatorId" value="${escapeHtml(row.operatorId)}">
          <input type="hidden" name="status" value="${row.status === 'active' ? 'suspended' : 'active'}">
          <button type="submit">${row.status === 'active' ? 'Suspend' : 'Activate'}</button>
        </form>
      </td>
    </tr>`).join('') || '<tr><td colspan="3">No operators yet.</td></tr>';
  const keyRows = operators.filter(row => row.keyId).map(row => `
    <tr>
      <td>${escapeHtml(row.slug)}</td>
      <td><code>${escapeHtml(row.keyId)}</code></td>
      <td>${escapeHtml(row.keyStatus || '')}</td>
      <td>${escapeHtml(row.rateLimitPerMin)} / min</td>
      <td>${escapeHtml(row.quotaLimit)} / ${escapeHtml(row.quotaPeriod)}</td>
      <td>${escapeHtml((row.scopes || []).join(', '))}</td>
      <td>
        <form method="post" action="/admin/keys/revoke">
          <input type="hidden" name="csrf" value="${escapeHtml(data.csrf)}">
          <input type="hidden" name="keyId" value="${escapeHtml(row.keyId)}">
          <button type="submit">Revoke</button>
        </form>
        <form method="post" action="/admin/keys/rotate">
          <input type="hidden" name="csrf" value="${escapeHtml(data.csrf)}">
          <input type="hidden" name="keyId" value="${escapeHtml(row.keyId)}">
          <label>New public key <input name="publicKey" required></label>
          <button type="submit">Rotate</button>
        </form>
        <form method="post" action="/admin/keys/quota">
          <input type="hidden" name="csrf" value="${escapeHtml(data.csrf)}">
          <input type="hidden" name="keyId" value="${escapeHtml(row.keyId)}">
          <label>Rate <input name="rateLimitPerMin" inputmode="numeric" value="${escapeHtml(row.rateLimitPerMin)}" required></label>
          <label>Quota <input name="quotaLimit" inputmode="numeric" value="${escapeHtml(row.quotaLimit)}" required></label>
          <label>Period
            <select name="quotaPeriod">
              <option value="day" ${row.quotaPeriod === 'day' ? 'selected' : ''}>day</option>
              <option value="month" ${row.quotaPeriod === 'month' ? 'selected' : ''}>month</option>
            </select>
          </label>
          <button type="submit">Set quota</button>
        </form>
      </td>
    </tr>`).join('') || '<tr><td colspan="7">No keys yet.</td></tr>';
  const auditRows = view.audit.map(row => `
    <tr>
      <td>${escapeHtml(row.at || '')}</td>
      <td><code>${escapeHtml(row.keyId || '')}</code></td>
      <td>${escapeHtml(row.outcome)}</td>
      <td><code>${escapeHtml(row.subject || '')}</code></td>
      <td><code>${escapeHtml(row.targetId || '')}</code></td>
    </tr>`).join('') || '<tr><td colspan="5">No lookups yet.</td></tr>';
  const appealRows = view.appeals.map(row => `
    <tr>
      <td><code>${escapeHtml(row.illicitId)}</code></td>
      <td>${escapeHtml(row.appealAt || '')}</td>
      <td>${escapeHtml(row.band || '—')} / ${escapeHtml(row.scoreBucket || '—')}</td>
      <td>${escapeHtml(row.reviewStatus)}</td>
      <td>${escapeHtml(row.appealNote)}</td>
      <td>
        <form method="post" action="/admin/appeals">
          <input type="hidden" name="csrf" value="${escapeHtml(data.csrf)}">
          <input type="hidden" name="illicitId" value="${escapeHtml(row.illicitId)}">
          <label>Note <input name="note" maxlength="2000"></label>
          <button type="submit" name="decision" value="accepted">Accept and clear</button>
          <button type="submit" name="decision" value="rejected">Reject</button>
        </form>
      </td>
    </tr>`).join('') || '<tr><td colspan="6">No open appeals.</td></tr>';
  const disputeRows = view.disputes.map(row => `
    <tr>
      <td><code>${escapeHtml(row.disputeId)}</code></td>
      <td><code>${escapeHtml(row.illicitId)}</code></td>
      <td>${escapeHtml(row.createdAt || '')}</td>
      <td>${escapeHtml(row.note)}</td>
      <td>
        <form method="post" action="/admin/disputes">
          <input type="hidden" name="csrf" value="${escapeHtml(data.csrf)}">
          <input type="hidden" name="disputeId" value="${escapeHtml(row.disputeId)}">
          <label>Note <input name="note" maxlength="2000"></label>
          <button type="submit" name="decision" value="upheld">Uphold opt-out</button>
          <button type="submit" name="decision" value="rejected">Reject</button>
        </form>
      </td>
    </tr>`).join('') || '<tr><td colspan="5">No open opt-out disputes.</td></tr>';

  return page('Mushrum console', `
    <h1>MUSHRUM // CONSOLE</h1>
    <p>${escapeHtml(ADVISORY)}</p>
    <p>You are signed in as an Omerta admin. Registering a public key, changing a quota, clearing an appeal, or upholding an opt-out is written to the audit log. Operators still only receive the public trust projection. This console never generates or stores a private key.</p>
    ${notice ? `<p class="warn">${escapeHtml(notice)}</p>` : ''}
    <h2>OPERATORS</h2>
    <form method="post" action="/admin/operators">
      <input type="hidden" name="csrf" value="${escapeHtml(data.csrf)}">
      <label>Slug <input name="slug" pattern="[a-z0-9][a-z0-9-]{1,40}" required placeholder="example-host"></label>
      <button type="submit">Create operator</button>
    </form>
    <table>
      <thead><tr><th>Slug</th><th>Status</th><th></th></tr></thead>
      <tbody>${operatorRows}</tbody>
    </table>
    <h2>KEYS</h2>
    <p>Paste the operator's Ed25519 public key (32 bytes, hex or base64). Lookup requires both id:read and trust:read. coins:read is not a Mushrum scope.</p>
    <form method="post" action="/admin/keys">
      <input type="hidden" name="csrf" value="${escapeHtml(data.csrf)}">
      <label>Operator <select name="operatorId" required>${operatorOptions}</select></label>
      <label>Public key <input name="publicKey" required></label>
      <label><input type="checkbox" name="scopes" value="id:read" checked> id:read</label>
      <label><input type="checkbox" name="scopes" value="trust:read" checked> trust:read</label>
      <label>Rate per minute <input name="rateLimitPerMin" inputmode="numeric" value="60" required></label>
      <label>Quota <input name="quotaLimit" inputmode="numeric" value="1000" required></label>
      <label>Period
        <select name="quotaPeriod"><option value="day">day</option><option value="month">month</option></select>
      </label>
      <button type="submit">Register public key</button>
    </form>
    <table>
      <thead><tr><th>Operator</th><th>Key</th><th>State</th><th>Rate</th><th>Quota</th><th>Scope</th><th></th></tr></thead>
      <tbody>${keyRows}</tbody>
    </table>
    <h2>LOOKUP AUDIT</h2>
    <p>Each row is one Cloud lookup. The subject column is an HMAC, not a SteamID. Names, IP addresses, linked accounts, and product lists are not in this table.</p>
    <table>
      <thead><tr><th>When</th><th>Key</th><th>Outcome</th><th>Subject hash</th><th>Target</th></tr></thead>
      <tbody>${auditRows}</tbody>
    </table>
    <h2>APPEALS</h2>
    <p>Accepting an appeal marks it accepted and clears the review flag so a person can look again. Rejecting it leaves the trust result as it is. Neither one bans the player.</p>
    <table>
      <thead><tr><th>Illicit ID</th><th>When</th><th>Band / range</th><th>Review</th><th>Note</th><th></th></tr></thead>
      <tbody>${appealRows}</tbody>
    </table>
    <h2>OPT-OUT DISPUTES</h2>
    <p>Upholding a dispute writes an explicit opt-out. The next lookup returns no data, the same response as an unknown player.</p>
    <table>
      <thead><tr><th>Dispute</th><th>Illicit ID</th><th>When</th><th>Note</th><th></th></tr></thead>
      <tbody>${disputeRows}</tbody>
    </table>
    <form method="post" action="/admin/disputes/open">
      <input type="hidden" name="csrf" value="${escapeHtml(data.csrf)}">
      <label>Open a dispute for an Illicit ID <input name="illicitId" required></label>
      <label>Note <textarea name="note" maxlength="2000" required></textarea></label>
      <button type="submit">Open dispute</button>
    </form>
    <form method="post" action="/admin/logout"><button type="submit">Leave</button></form>`);
}

function field(body, name) {
  const value = body?.[name];
  return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '');
}

function boundedInt(value, min, max, httpError) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw httpError('bad_request', 400);
  return number;
}

function periodOf(value, httpError) {
  if (value !== 'day' && value !== 'month') throw httpError('bad_request', 400);
  return value;
}

function publicKeyOf(body, httpError) {
  const key = parseEd25519PublicKey(field(body, 'publicKey'));
  if (!key) throw httpError('bad_request', 400);
  return key;
}

function scopesOf(body, httpError) {
  let values = body?.scopes;
  if (values == null || values === '') values = [];
  if (!Array.isArray(values)) values = [values];
  const scopes = [...new Set(values.map(item => String(item)))];
  if (!scopes.length || scopes.some(scope => !OPERATOR_SCOPES.includes(scope))) throw httpError('bad_request', 400);
  return scopes;
}

export function registerAdmin(app, { config, db, now, httpError, accountId, requireConsent, bearer, cookie, onAdminFallback }) {
  const mintLimit = new Map();
  const adminLimit = createRateLimiter({ limit: 60, windowMs: 60_000, now });

  function secret() {
    const value = config.consoleTicketSecret;
    if (!value) throw httpError('admin_unconfigured', 503);
    return value;
  }

  function noteFallback(request, who) {
    if (!who?.fallback) return;
    const payload = { fallback: String(who.fallback), allowed: who.allowed === true };
    request.log?.warn?.(payload, 'mushrum admin role fallback');
    onAdminFallback?.(payload);
  }

  function mintAllowed(account) {
    const slot = Math.floor(now() / 60_000);
    const current = mintLimit.get(account);
    if (!current || current.slot !== slot) {
      mintLimit.set(account, { slot, count: 1 });
      return true;
    }
    current.count += 1;
    return current.count <= 10;
  }

  function sessionFrom(request) {
    const header = bearer(request);
    const raw = header.startsWith('ma_') ? header.slice(3) : cookie(request.headers.cookie, 'mushrum_admin');
    const parsed = readAdminToken(raw, secret(), now());
    if (!parsed || parsed.kind !== 'session') return null;
    if (!accountIdSafe(parsed.accountId)) return null;
    return parsed;
  }

  function accountIdSafe(value) {
    try {
      accountId(value);
      return true;
    } catch {
      return false;
    }
  }

  function requireSession(request) {
    const session = sessionFrom(request);
    if (!session) throw httpError('unauthorized', 401);
    return session;
  }

  function assertCsrf(request, session) {
    if (!verifyBearerSecret(field(request.body, 'csrf'), session.csrf)) throw httpError('forbidden', 403);
  }

  function setAdminCookie(reply, token) {
    const secure = config.secureCookies ? '; Secure' : '';
    reply.header('set-cookie', `mushrum_admin=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/admin; Max-Age=${SESSION_MS / 1000}${secure}`);
  }

  function clearAdminCookie(reply) {
    reply.header('set-cookie', 'mushrum_admin=; HttpOnly; SameSite=Lax; Path=/admin; Max-Age=0');
  }

  async function load(account) {
    const [operators, audit, appeals, disputes] = await Promise.all([
      db.listOperators(account),
      db.lookupAudit(account),
      db.listAppeals(account),
      db.listDisputes(account)
    ]);
    return { operators, audit, appeals, disputes };
  }

  function chargeAdmin(key) {
    if (!adminLimit.allow(key).ok) throw httpError('rate_limited', 429);
  }

  // Session traffic is per account. Everything else on /admin and /v1/admin is
  // the client IP, including a productAccountId hint. The two consent routes
  // wait until the token has been checked, then use the verified account.
  app.addHook('preHandler', async (request) => {
    const path = request.url.split('?')[0];
    const adminPage = path === '/admin' || path.startsWith('/admin/');
    const adminApi = path === '/v1/admin' || path.startsWith('/v1/admin/');
    if (!adminPage && !adminApi) return;
    if (path === '/v1/admin/access' || path === '/v1/admin/session') return;
    const session = sessionFrom(request);
    const key = session?.accountId ? `admin:acct:${session.accountId}` : `admin:ip:${request.ip}`;
    chargeAdmin(key);
  });

  async function consentedAdmin(request, readId) {
    let id = '';
    try {
      const product = requireConsent(request);
      id = readId();
      chargeAdmin(`admin:acct:${id}`);
      if (product !== 'omerta') throw httpError('forbidden', 403);
      return id;
    } catch (err) {
      if (!id) chargeAdmin(`admin:ip:${request.ip}`);
      throw err;
    }
  }

  function quotaFields(body) {
    return {
      rateLimitPerMin: boundedInt(field(body, 'rateLimitPerMin'), 1, 6000, httpError),
      quotaLimit: boundedInt(field(body, 'quotaLimit'), 0, 1_000_000, httpError),
      quotaPeriod: periodOf(field(body, 'quotaPeriod'), httpError)
    };
  }

  app.get('/v1/admin/access', async (request) => {
    const id = await consentedAdmin(request, () => accountId(request.query.productAccountId || request.query.product_account_id));
    const who = await db.consoleAdmin(id);
    noteFallback(request, who);
    return { allowed: who?.allowed === true };
  });

  app.post('/v1/admin/session', async (request) => {
    const id = await consentedAdmin(request, () => accountId(request.body?.productAccountId || request.body?.product_account_id));
    if (!mintAllowed(id)) throw httpError('rate_limited', 429);
    const who = await db.consoleAdmin(id);
    noteFallback(request, who);
    if (who?.allowed !== true) throw httpError('forbidden', 403);
    const exp = now() + TICKET_MS;
    const jti = crypto.randomBytes(16).toString('hex');
    await db.issueConsoleTicket({ accountId: id, jti, expiresAt: exp });
    const ticket = signAdminToken({ kind: 'ticket', exp, accountId: id, jti }, secret());
    return { ticket, expiresAt: new Date(exp).toISOString() };
  });

  app.post('/admin/session', async (request, reply) => {
    const ticket = readAdminToken(field(request.body, 'ticket'), secret(), now());
    if (!ticket || ticket.kind !== 'ticket' || !accountIdSafe(ticket.accountId) || !/^[a-f0-9]{32}$/.test(String(ticket.jti || ''))) {
      throw httpError('unauthorized', 401);
    }
    if (ticket.exp > now() + TICKET_MS) throw httpError('unauthorized', 401);
    const who = await db.consoleAdmin(ticket.accountId);
    noteFallback(request, who);
    if (who?.allowed !== true) throw httpError('unauthorized', 401);
    const consumed = await db.consumeConsoleTicket({ accountId: ticket.accountId, jti: ticket.jti });
    if (consumed !== true) throw httpError('unauthorized', 401);
    await db.openAdminSession(ticket.accountId);
    const csrf = crypto.randomBytes(18).toString('base64url');
    const token = signAdminToken({
      kind: 'session',
      exp: now() + SESSION_MS,
      accountId: ticket.accountId,
      csrf
    }, secret());
    setAdminCookie(reply, token);
    return reply.redirect('/admin');
  });

  app.post('/admin/logout', async (request, reply) => {
    clearAdminCookie(reply);
    return reply.redirect('/admin');
  });

  app.get('/admin', async (request, reply) => {
    reply.type('text/html; charset=utf-8');
    const session = sessionFrom(request);
    if (!session) return reply.code(401).send(gatePage());
    const who = await db.consoleAdmin(session.accountId);
    noteFallback(request, who);
    if (who?.allowed !== true) {
      clearAdminCookie(reply);
      return reply.code(403).send(gatePage());
    }
    const data = await load(session.accountId);
    const notice = NOTICES[String(request.query.notice || '')] || '';
    return consolePage({ ...data, csrf: session.csrf }, notice);
  });

  app.get('/v1/admin/overview', async (request) => {
    const session = requireSession(request);
    const who = await db.consoleAdmin(session.accountId);
    noteFallback(request, who);
    if (who?.allowed !== true) throw httpError('forbidden', 403);
    return presentConsole(await load(session.accountId));
  });

  async function withSession(request, html, fn) {
    const session = requireSession(request);
    if (html) assertCsrf(request, session);
    else if (request.body?.csrf && !verifyBearerSecret(field(request.body, 'csrf'), session.csrf)) {
      throw httpError('forbidden', 403);
    }
    const who = await db.consoleAdmin(session.accountId);
    noteFallback(request, who);
    if (who?.allowed !== true) throw httpError('forbidden', 403);
    return fn(session);
  }

  app.post('/admin/operators', async (request, reply) => {
    const session = await withSession(request, true, async (current) => current);
    const slug = field(request.body, 'slug').trim().toLowerCase();
    if (!SLUG.test(slug)) throw httpError('bad_request', 400);
    await db.createOperator({ accountId: session.accountId, slug });
    return reply.redirect('/admin?notice=created');
  });

  app.post('/v1/admin/operators', async (request) => {
    const session = await withSession(request, false, async (current) => current);
    const slug = field(request.body, 'slug').trim().toLowerCase();
    if (!SLUG.test(slug)) throw httpError('bad_request', 400);
    const operatorId = await db.createOperator({ accountId: session.accountId, slug });
    return { operatorId, slug };
  });

  app.post('/admin/operators/status', async (request, reply) => {
    const session = await withSession(request, true, async (current) => current);
    const operatorId = field(request.body, 'operatorId');
    const status = field(request.body, 'status');
    if (!UUID.test(operatorId) || (status !== 'active' && status !== 'suspended')) throw httpError('bad_request', 400);
    await db.setOperatorStatus({ accountId: session.accountId, operatorId, status });
    return reply.redirect('/admin?notice=status');
  });

  app.post('/v1/admin/operators/status', async (request) => {
    const session = await withSession(request, false, async (current) => current);
    const operatorId = field(request.body, 'operatorId');
    const status = field(request.body, 'status');
    if (!UUID.test(operatorId) || (status !== 'active' && status !== 'suspended')) throw httpError('bad_request', 400);
    await db.setOperatorStatus({ accountId: session.accountId, operatorId, status });
    return { ok: true, operatorId, status };
  });

  async function issue(session, body) {
    const operatorId = field(body, 'operatorId');
    if (!UUID.test(operatorId)) throw httpError('bad_request', 400);
    const limits = quotaFields(body);
    const publicKey = publicKeyOf(body, httpError);
    const scopes = scopesOf(body, httpError);
    const keyId = crypto.randomBytes(8).toString('hex');
    await db.issueKey({
      accountId: session.accountId,
      operatorId,
      keyId,
      publicKey,
      scopes,
      ...limits
    });
    return { operatorId, keyId, scopes, advisory: ADVISORY };
  }

  app.post('/admin/keys', async (request, reply) => {
    const session = await withSession(request, true, async (current) => current);
    await issue(session, request.body);
    return reply.redirect('/admin?notice=registered');
  });

  app.post('/v1/admin/keys', async (request) => {
    const session = await withSession(request, false, async (current) => current);
    return issue(session, request.body);
  });

  app.post('/admin/keys/revoke', async (request, reply) => {
    const session = await withSession(request, true, async (current) => current);
    const keyId = field(request.body, 'keyId');
    if (!KEY_ID.test(keyId)) throw httpError('bad_request', 400);
    await db.revokeKey({ accountId: session.accountId, keyId });
    return reply.redirect('/admin?notice=revoked');
  });

  app.post('/v1/admin/keys/revoke', async (request) => {
    const session = await withSession(request, false, async (current) => current);
    const keyId = field(request.body, 'keyId');
    if (!KEY_ID.test(keyId)) throw httpError('bad_request', 400);
    await db.revokeKey({ accountId: session.accountId, keyId });
    return { ok: true, keyId };
  });

  async function rotate(session, body) {
    const keyId = field(body, 'keyId');
    if (!KEY_ID.test(keyId)) throw httpError('bad_request', 400);
    const publicKey = publicKeyOf(body, httpError);
    const newKeyId = crypto.randomBytes(8).toString('hex');
    await db.rotateKey({ accountId: session.accountId, keyId, newKeyId, publicKey });
    return { keyId, newKeyId, advisory: ADVISORY };
  }

  app.post('/admin/keys/rotate', async (request, reply) => {
    const session = await withSession(request, true, async (current) => current);
    await rotate(session, request.body);
    return reply.redirect('/admin?notice=rotated');
  });

  app.post('/v1/admin/keys/rotate', async (request) => {
    const session = await withSession(request, false, async (current) => current);
    return rotate(session, request.body);
  });

  app.post('/admin/keys/quota', async (request, reply) => {
    const session = await withSession(request, true, async (current) => current);
    const keyId = field(request.body, 'keyId');
    if (!KEY_ID.test(keyId)) throw httpError('bad_request', 400);
    await db.setQuota({ accountId: session.accountId, keyId, ...quotaFields(request.body) });
    return reply.redirect('/admin?notice=saved');
  });

  app.post('/v1/admin/keys/quota', async (request) => {
    const session = await withSession(request, false, async (current) => current);
    const keyId = field(request.body, 'keyId');
    if (!KEY_ID.test(keyId)) throw httpError('bad_request', 400);
    const limits = quotaFields(request.body);
    await db.setQuota({ accountId: session.accountId, keyId, ...limits });
    return { ok: true, keyId, ...limits };
  });

  app.post('/admin/appeals', async (request, reply) => {
    const session = await withSession(request, true, async (current) => current);
    const illicitId = field(request.body, 'illicitId');
    const decision = field(request.body, 'decision');
    if (!UUID.test(illicitId) || (decision !== 'accepted' && decision !== 'rejected')) throw httpError('bad_request', 400);
    await db.resolveAppeal({ accountId: session.accountId, illicitId, decision, note: field(request.body, 'note').slice(0, 2000) });
    return reply.redirect('/admin?notice=appeal');
  });

  app.post('/v1/admin/appeals', async (request) => {
    const session = await withSession(request, false, async (current) => current);
    const illicitId = field(request.body, 'illicitId');
    const decision = field(request.body, 'decision');
    if (!UUID.test(illicitId) || (decision !== 'accepted' && decision !== 'rejected')) throw httpError('bad_request', 400);
    await db.resolveAppeal({ accountId: session.accountId, illicitId, decision, note: field(request.body, 'note').slice(0, 2000) });
    return { ok: true, illicitId, decision, advisory: ADVISORY };
  });

  app.post('/admin/disputes', async (request, reply) => {
    const session = await withSession(request, true, async (current) => current);
    const disputeId = field(request.body, 'disputeId');
    const decision = field(request.body, 'decision');
    if (!UUID.test(disputeId) || (decision !== 'upheld' && decision !== 'rejected')) throw httpError('bad_request', 400);
    await db.resolveDispute({ accountId: session.accountId, disputeId, decision, note: field(request.body, 'note').slice(0, 2000) });
    return reply.redirect('/admin?notice=dispute');
  });

  app.post('/v1/admin/disputes', async (request) => {
    const session = await withSession(request, false, async (current) => current);
    const disputeId = field(request.body, 'disputeId');
    const decision = field(request.body, 'decision');
    if (!UUID.test(disputeId) || (decision !== 'upheld' && decision !== 'rejected')) throw httpError('bad_request', 400);
    await db.resolveDispute({ accountId: session.accountId, disputeId, decision, note: field(request.body, 'note').slice(0, 2000) });
    return { ok: true, disputeId, decision, advisory: ADVISORY };
  });

  app.post('/admin/disputes/open', async (request, reply) => {
    const session = await withSession(request, true, async (current) => current);
    const illicitId = field(request.body, 'illicitId').trim();
    const note = field(request.body, 'note').trim();
    if (!UUID.test(illicitId) || !note || note.length > 2000) throw httpError('bad_request', 400);
    await db.adminOpenDispute({ accountId: session.accountId, illicitId, note });
    return reply.redirect('/admin?notice=dispute');
  });

  app.post('/v1/admin/disputes/open', async (request) => {
    const session = await withSession(request, false, async (current) => current);
    const illicitId = field(request.body, 'illicitId').trim();
    const note = field(request.body, 'note').trim();
    if (!UUID.test(illicitId) || !note || note.length > 2000) throw httpError('bad_request', 400);
    const disputeId = await db.adminOpenDispute({ accountId: session.accountId, illicitId, note });
    return { ok: true, disputeId };
  });
}
