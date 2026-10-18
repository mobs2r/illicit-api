"use strict";

const crypto = require("crypto");
const { weightRows, dbBanType, dbSeverity, durationClass } = require("../scoring/trust");
const { isId64 } = require("../ids/steam");
const { rotate } = require("../util/rotate");
const { accountFromCases, signalsFrom } = require("../cases/store");

// Signatures observed on the deployed core schema.
//
// core.record_external_ban(...) returns bigint
// core.mark_external_bans_removed(...) returns integer
// core.compute_trust(p_illicit_id uuid) returns numeric
//
// core.review_trust(
//   p_illicit_id uuid,
//   p_reviewer uuid,          -- TRUST_DESK_ADMIN_ID, an omerta admin account
//   p_status text,            -- cleared | confirmed | pending | none
//   p_note text,
//   p_override numeric,       -- null keeps the stored override
//   p_override_reason text,   -- null keeps the stored reason
//   p_clear_override boolean default false
// ) returns void
//
// supabase/migrations/20261018171000_trust_cases.sql grants EXECUTE on review_trust and appeal_trust to
// trust_desk only. The scraper role does not get those functions. It adds:
//   core.trust_cases, core.trust_sessions, core.trust_cache, core.trust_cursors
// A pending case can be refreshed. A decided case is not updated again.
// p_reason and p_link stay null. checker_* weight keys never overwrite live keys.

const SQL = {
  listSteamIds: `
    select illicit_id, external_id
    from core.external_ids
    where kind = 'steam'
  `,
  listBanSources: `
    select source_key, kind, display_name, base_url, reliability, enabled
    from core.ban_sources
  `,
  record: `
    select core.record_external_ban(
      $1::text, $2::text, $3::text, $4::text, $5::text, $6::smallint,
      $7::timestamptz, $8::timestamptz, $9::boolean, $10::text, $11::text, $12::jsonb
    ) as id
  `,
  markRemoved: `
    select core.mark_external_bans_removed($1::text, $2::text, $3::timestamptz) as removed
  `,
  compute: `select core.compute_trust($1::uuid) as score`,
  canInsertWeights: `select has_table_privilege(current_user, 'core.trust_weights', 'INSERT') as ok`,
  seedWeight: `
    insert into core.trust_weights (key, value, note)
    values ($1::text, $2::numeric, $3::text)
    on conflict (key) do nothing
  `,
  canReview: `
    select exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'core'
        and p.proname = 'review_trust'
        and has_function_privilege(p.oid, 'EXECUTE')
    ) as ok
  `,
  reviewerIsAdmin: `select core.trust_reviewer_is_admin($1::uuid) as ok`,
  review: `select core.review_trust($1::uuid, $2::uuid, $3::text, $4::text, $5::numeric, $6::text)`,
  casesForAccount: `
    select id, illicit_id, steam_id64, status, score, band, db_score, note,
           signals, breakdown, audit, created_at, updated_at
    from core.trust_cases
    where illicit_id = $1::uuid
  `,
  listCases: `
    select id, illicit_id, steam_id64, status, score, band, db_score, note,
           signals, breakdown, audit, created_at, updated_at
    from core.trust_cases
    order by created_at desc
  `,
  getCase: `
    select id, illicit_id, steam_id64, status, score, band, db_score, note,
           signals, breakdown, audit, created_at, updated_at
    from core.trust_cases
    where id = $1::uuid
  `,
  refreshPending: `
    update core.trust_cases
    set steam_id64 = $2,
        score = $3,
        band = $4,
        db_score = $5,
        signals = $6::jsonb,
        breakdown = $7::jsonb,
        updated_at = now()
    where illicit_id = $1::uuid
      and status = 'pending'
    returning *
  `,
  insertPending: `
    insert into core.trust_cases (
      id, illicit_id, steam_id64, status, score, band, db_score, note, signals, breakdown, audit
    ) values (
      $1::uuid, $2::uuid, $3::text, 'pending', $4::numeric, $5::text, $6::numeric, '',
      $7::jsonb, $8::jsonb, $9::jsonb
    )
    on conflict (illicit_id) where status = 'pending'
    do update set
      steam_id64 = excluded.steam_id64,
      score = excluded.score,
      band = excluded.band,
      db_score = excluded.db_score,
      signals = excluded.signals,
      breakdown = excluded.breakdown,
      updated_at = now()
    where core.trust_cases.status = 'pending'
    returning *
  `,
  decideCase: `
    update core.trust_cases
    set status = $2,
        note = $3,
        audit = coalesce(audit, '[]'::jsonb) || $4::jsonb
    where id = $1::uuid
      and status = 'pending'
    returning *
  `,
  rememberPending: `
    update core.trust_cases
    set band = $2, updated_at = now()
    where illicit_id = $1::uuid
      and status = 'pending'
  `,
  insertSession: `
    insert into core.trust_sessions (session_hash, csrf, expires_at)
    values ($1, $2, $3::timestamptz)
  `,
  getSession: `
    select session_hash, csrf, expires_at
    from core.trust_sessions
    where session_hash = $1 and expires_at > now()
  `,
  deleteSession: `delete from core.trust_sessions where session_hash = $1`,
  cacheGet: `
    select value from core.trust_cache
    where cache_key = $1 and expires_at > now()
  `,
  cacheSet: `
    insert into core.trust_cache (cache_key, value, expires_at)
    values ($1, $2::jsonb, $3::timestamptz)
    on conflict (cache_key) do update
    set value = excluded.value, expires_at = excluded.expires_at
  `,
  cursorLock: `select position from core.trust_cursors where cursor_key = $1 for update`,
  cursorWrite: `
    insert into core.trust_cursors (cursor_key, position)
    values ($1, $2)
    on conflict (cursor_key) do update
    set position = excluded.position, updated_at = now()
  `,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asIso(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function mapCase(row) {
  if (!row) return null;
  return {
    id: row.id,
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
    illicitId: row.illicit_id,
    steamId64: row.steam_id64,
    score: row.score == null ? null : Number(row.score),
    band: row.band,
    dbScore: row.db_score == null ? null : Number(row.db_score),
    status: row.status,
    note: row.note || "",
    signals: row.signals || [],
    breakdown: row.breakdown || [],
    audit: row.audit || [],
  };
}

function createAdapter(pool) {
  async function rows(sql, params) {
    const result = await pool.query(sql, params);
    return result.rows || [];
  }

  async function savePendingCase(input) {
    if (!UUID.test(String(input.illicitId || "")) || !isId64(input.steamId64)) {
      throw new Error("pending case needs an account uuid and a 17 digit steam id");
    }
    const signals = JSON.stringify(signalsFrom(input.signals || []));
    const breakdown = JSON.stringify(input.breakdown || []);
    if (signals.length > 32000 || breakdown.length > 32000) throw new Error("case payload too large");
    const refreshed = await rows(SQL.refreshPending, [
      input.illicitId,
      input.steamId64,
      input.score,
      input.band,
      input.dbScore ?? null,
      signals,
      breakdown,
    ]);
    if (refreshed[0]) return { created: null, ignored: false, id: refreshed[0].id, row: mapCase(refreshed[0]) };
    const id = UUID.test(String(input.id || "")) ? input.id : crypto.randomUUID();
    const audit = JSON.stringify([{ at: new Date().toISOString(), action: "queued" }]);
    try {
      const inserted = await rows(SQL.insertPending, [
        id,
        input.illicitId,
        input.steamId64,
        input.score,
        input.band,
        input.dbScore ?? null,
        signals,
        breakdown,
        audit,
      ]);
      if (!inserted[0]) return { created: null, ignored: true, id: null, row: null };
      const row = mapCase(inserted[0]);
      const created = row.id === id ? row : null;
      return { created, ignored: false, id: row.id, row };
    } catch (error) {
      if (error.code === "23505") return { created: null, ignored: true, id: null, row: null };
      throw error;
    }
  }

  const cache = {
    async get(key) {
      const found = await rows(SQL.cacheGet, [String(key)]);
      if (!found[0]) return null;
      return found[0].value;
    },
    async set(key, value, ttlMs) {
      const expires = new Date(Date.now() + Number(ttlMs)).toISOString();
      await rows(SQL.cacheSet, [String(key), JSON.stringify(value), expires]);
    },
  };

  const cursor = {
    async get(key) {
      const found = await rows("select position from core.trust_cursors where cursor_key = $1", [key]);
      return found[0] ? Number(found[0].position) : 0;
    },
    async set(key, value) {
      await rows(SQL.cursorWrite, [key, value]);
    },
    async take(key, items, limit) {
      if (typeof pool.connect !== "function") {
        const position = await cursor.get(key);
        const turned = rotate(items, position, limit);
        await cursor.set(key, turned.next);
        return turned.items;
      }
      const client = await pool.connect();
      try {
        await client.query("begin");
        const locked = await client.query(SQL.cursorLock, [key]);
        const position = locked.rows[0] ? Number(locked.rows[0].position) : 0;
        const turned = rotate(items, position, limit);
        await client.query(SQL.cursorWrite, [key, turned.next]);
        await client.query("commit");
        return turned.items;
      } catch (error) {
        try { await client.query("rollback"); } catch { /* already closed */ }
        throw error;
      } finally {
        client.release();
      }
    },
  };

  const sessions = {
    async create({ sid, csrf, expiresAt }) {
      await rows(SQL.insertSession, [sid, csrf, expiresAt]);
    },
    async get(sid) {
      const found = await rows(SQL.getSession, [sid]);
      if (!found[0]) return null;
      return { sid: found[0].session_hash, csrf: found[0].csrf, expiresAt: asIso(found[0].expires_at) };
    },
    async delete(sid) {
      await pool.query(SQL.deleteSession, [sid]);
    },
  };

  return {
    sql: SQL,
    cache,
    cursor,
    sessions,

    async listSteamIds() {
      const list = await rows(SQL.listSteamIds);
      return list
        .filter((row) => isId64(row.external_id))
        .map((row) => ({ illicitId: row.illicit_id, steamId64: String(row.external_id) }))
        .sort((a, b) => a.steamId64.localeCompare(b.steamId64));
    },

    async listBanSources() {
      return rows(SQL.listBanSources);
    },

    async recordExternalBan(ban) {
      if (!isId64(ban.steamId64)) throw new Error("refusing steam id that is not 17 digits");
      const raw = {
        category: ban.category,
        status: ban.status,
        duration_class: ban.durationClass || durationClass(ban),
        checker: true,
      };
      const encoded = JSON.stringify(raw);
      if (encoded.length > 4000) throw new Error("raw payload too large");
      const result = await rows(SQL.record, [
        ban.steamId64,
        ban.sourceKey,
        dbBanType(ban.category),
        String(ban.community || ban.sourceKey).slice(0, 80),
        null,
        dbSeverity(ban.category),
        ban.bannedAt || null,
        ban.expiresAt || null,
        Boolean(ban.permanent),
        null,
        String(ban.externalRef || "").slice(0, 180),
        encoded,
      ]);
      return result[0] ? result[0].id : null;
    },

    async markExternalBansRemoved(steamId64, sourceKey, seenBefore) {
      const result = await rows(SQL.markRemoved, [steamId64, sourceKey, seenBefore]);
      return result[0] ? Number(result[0].removed) : 0;
    },

    async computeTrust(illicitId) {
      if (!UUID.test(String(illicitId || ""))) throw new Error("compute_trust requires an account uuid");
      const result = await rows(SQL.compute, [illicitId]);
      if (!result[0] || result[0].score == null) return null;
      return Number(result[0].score);
    },

    async seedTrustWeights() {
      let allowed = false;
      try {
        const check = await rows(SQL.canInsertWeights);
        allowed = Boolean(check[0] && check[0].ok);
      } catch {
        return { seeded: false, reason: "not_allowed" };
      }
      if (!allowed) return { seeded: false, reason: "not_allowed" };
      let inserted = 0;
      for (const [key, value, note] of weightRows()) {
        const before = await pool.query(SQL.seedWeight, [key, value, note]);
        inserted += before.rowCount || 0;
      }
      return { seeded: true, inserted };
    },

    async reviewerIsAdmin(reviewerId) {
      if (!UUID.test(String(reviewerId || ""))) return false;
      const result = await rows(SQL.reviewerIsAdmin, [reviewerId]);
      return Boolean(result[0] && result[0].ok === true);
    },

    async reviewTrust({ illicitId, deskStatus, note, reviewerId }) {
      if (!UUID.test(String(reviewerId || ""))) return { applied: false, reason: "reviewer_required" };
      let allowed = false;
      try {
        const check = await rows(SQL.canReview);
        allowed = Boolean(check[0] && check[0].ok);
      } catch {
        return { applied: false, reason: "not_granted" };
      }
      if (!allowed) return { applied: false, reason: "not_granted" };
      const status = deskStatus === "confirmed"
        ? "confirmed"
        : deskStatus === "dismissed"
          ? "cleared"
          : "pending";
      const text = `${deskStatus === "disputed" ? "disputed: " : ""}${note || ""}`.slice(0, 2000);
      await rows(SQL.review, [illicitId, reviewerId, status, text, null, null]);
      return { applied: true, status };
    },

    async caseAccount(illicitId) {
      if (!UUID.test(String(illicitId || ""))) return null;
      const list = (await rows(SQL.casesForAccount, [illicitId])).map(mapCase);
      return accountFromCases(list);
    },

    async listCases() {
      return (await rows(SQL.listCases)).map(mapCase);
    },

    async getCase(id) {
      if (!UUID.test(String(id || ""))) return null;
      const found = await rows(SQL.getCase, [id]);
      return mapCase(found[0]);
    },

    async queueCase({ target, scored, dbScore, bans }) {
      const saved = await savePendingCase({
        illicitId: target.illicitId,
        steamId64: target.steamId64,
        score: scored.score,
        band: scored.band,
        dbScore,
        signals: signalsFrom(bans),
        breakdown: scored.lines || [],
      });
      return { created: saved.created };
    },

    async rememberCase({ target, scored }) {
      if (!UUID.test(String(target.illicitId || ""))) return;
      await rows(SQL.rememberPending, [target.illicitId, scored.band]);
    },

    async decideCase(id, { status, note }) {
      if (!["confirmed", "dismissed", "disputed"].includes(status)) throw new Error("bad desk status");
      if (!UUID.test(String(id || ""))) return null;
      const clean = String(note || "").replace(/\s+/g, " ").trim().slice(0, 500);
      const audit = JSON.stringify([{ at: new Date().toISOString(), action: status }]);
      const found = await rows(SQL.decideCase, [id, status, clean, audit]);
      return mapCase(found[0]);
    },

    savePendingCase,
  };
}

module.exports = { createAdapter, SQL, mapCase };
