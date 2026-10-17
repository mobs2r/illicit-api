"use strict";

const { weightRows, dbBanType, dbSeverity, durationClass } = require("../scoring/trust");
const { isId64 } = require("../ids/steam");

// Signatures observed on the deployed core schema. trust_checker may EXECUTE
// only the first three. review_trust exists for a human desk but is not granted
// to this role; it is attempted only after has_function_privilege says so.
//
// core.record_external_ban(
//   p_steam_id64 text,
//   p_source_key text,
//   p_ban_type text,          -- vac | game | community | economy | sourcebans | other
//   p_community text,
//   p_reason text,            -- always null; other communities' writeups are not stored
//   p_severity smallint,      -- 1..5
//   p_banned_at timestamptz,
//   p_expires_at timestamptz,
//   p_is_permanent boolean,
//   p_link text,              -- always null
//   p_external_ref text,
//   p_raw jsonb               -- category, status, duration class; no free text
// ) returns bigint
//
// core.mark_external_bans_removed(
//   p_steam_id64 text,
//   p_source_key text,
//   p_seen_before timestamptz
// ) returns integer
//
// core.compute_trust(p_illicit_id uuid) returns numeric
//
// core.review_trust(
//   p_illicit_id uuid,
//   p_reviewer uuid,
//   p_status text,            -- cleared | confirmed | pending | none
//   p_note text,
//   p_override numeric,
//   p_override_reason text
// ) returns void
//
// Reads the role is expected to have (RLS policy required; see sql/enable-reads.sql):
//   select illicit_id, external_id from core.external_ids where kind = 'steam'
//   select source_key, kind, display_name, base_url, reliability, enabled from core.ban_sources
//
// core.compute_trust does not read checker_* weights. Those rows are inserted
// only when the login can INSERT into core.trust_weights, and they do not
// overwrite the live keys (base, severity_points, band_trusted, ...).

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
  canReview: `select has_function_privilege(current_user, 'core.review_trust(uuid,uuid,text,text,numeric,text)', 'EXECUTE') as ok`,
  review: `select core.review_trust($1::uuid, $2::uuid, $3::text, $4::text, $5::numeric, $6::text)`,
};

function createAdapter(pool) {
  async function rows(sql, params) {
    const result = await pool.query(sql, params);
    return result.rows || [];
  }

  return {
    sql: SQL,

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
      if (!/^[0-9a-f-]{36}$/i.test(String(illicitId || ""))) {
        throw new Error("compute_trust requires an account uuid");
      }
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

    async reviewTrust({ illicitId, deskStatus, note }) {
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
      await rows(SQL.review, [illicitId, null, status, text, null, null]);
      return { applied: true, status };
    },
  };
}

module.exports = { createAdapter, SQL };
