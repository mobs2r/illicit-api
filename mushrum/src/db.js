import pg from 'pg';

function sslFor(url) {
  if (!url || /localhost|127\.0\.0\.1/.test(url)) return undefined;
  return { rejectUnauthorized: false };
}

export function createPool(connectionString) {
  if (!connectionString) return null;
  return new pg.Pool({
    connectionString,
    max: 5,
    statement_timeout: 8000,
    query_timeout: 8000,
    ssl: sslFor(connectionString)
  });
}

function fail(code, statusCode) {
  return Object.assign(new Error(code), { code, statusCode });
}

function mapError(err) {
  const message = String(err?.message || '');
  if (message.includes('not_admin')) return fail('forbidden', 403);
  if (message.includes('not_linked')) return fail('not_linked', 409);
  if (message.includes('not_found')) return fail('not_found', 404);
  if (message.includes('empty_note')) return fail('empty_note', 400);
  if (message.includes('dispute_open')) return fail('dispute_open', 409);
  if (message.includes('slug_taken')) return fail('slug_taken', 409);
  if (message.includes('conflict')) return fail('conflict', 409);
  if (/bad_product|bad_account|bad_pref|bad_steam_id|bad_subject_hash|bad_key_id|bad_request/.test(message)) {
    return fail('bad_request', 400);
  }
  return err;
}

async function query(pool, text, values) {
  try {
    return await pool.query(text, values);
  } catch (err) {
    throw mapError(err);
  }
}

function scopesOf(value) {
  if (Array.isArray(value)) return value.map(item => String(item));
  if (typeof value === 'string') {
    return value.replace(/^\{|\}$/g, '').split(',').map(item => item.trim()).filter(Boolean);
  }
  return [];
}

export function createDb({ reader, writer } = {}) {
  function readerPool() {
    if (!reader) throw fail('database_unconfigured', 503);
    return reader;
  }
  function writerPool() {
    if (!writer) throw fail('database_unconfigured', 503);
    return writer;
  }

  return {
    async operatorKey(keyId) {
      const { rows } = await query(
        readerPool(),
        'select * from mushrum.operator_key_auth($1::text)',
        [keyId]
      );
      const row = rows[0];
      if (!row) return null;
      return { ...row, scopes: scopesOf(row.scopes) };
    },
    async consumeQuota(keyId) {
      const { rows } = await query(
        readerPool(),
        'select allowed, used, quota_limit from mushrum.consume_operator_quota($1::text)',
        [keyId]
      );
      return rows[0] || { allowed: false, used: 0, quota_limit: 0 };
    },
    async cloudLookup({ steamId64, defaultShare, keyId, subjectHash }) {
      const { rows } = await query(
        readerPool(),
        'select outcome, band, score_bucket, review_status, has_active_global_ban, last_updated from core.cloud_lookup($1::text, $2::boolean, $3::text, $4::text)',
        [steamId64, defaultShare === true, keyId, subjectHash]
      );
      return rows[0] || { outcome: 'no_data' };
    },
    async sharingState({ product, productAccountId, defaultShare }) {
      const { rows } = await query(
        readerPool(),
        `select linked, explicit, effective_share, default_share, source_product, updated_at,
                outcome, band, score_bucket, review_status, has_active_global_ban, last_updated
         from core.sharing_state($1::text, $2::text, $3::boolean)`,
        [product, productAccountId, defaultShare === true]
      );
      return rows[0] || { linked: false, explicit: false, effective_share: false, default_share: defaultShare === true, outcome: 'no_data' };
    },
    async setSharing({ product, productAccountId, mushrumCloud }) {
      await query(
        readerPool(),
        'select core.set_sharing_pref($1::text, $2::text, $3::boolean)',
        [product, productAccountId, mushrumCloud === true]
      );
    },
    async appeal({ product, productAccountId, note }) {
      await query(
        readerPool(),
        'select core.appeal_trust_for_product($1::text, $2::text, $3::text)',
        [product, productAccountId, note]
      );
    },
    async consoleAdmin(accountId) {
      const { rows } = await query(
        readerPool(),
        'select allowed, illicit_id from core.mushrum_console_admin($1::text)',
        [accountId]
      );
      return rows[0] || { allowed: false, illicit_id: null };
    },
    async openAdminSession(accountId) {
      const { rows } = await query(
        readerPool(),
        'select core.admin_open_session($1::text) as illicit_id',
        [accountId]
      );
      return rows[0] || null;
    },
    async listOperators(accountId) {
      const { rows } = await query(
        readerPool(),
        `select operator_id, slug, status, created_at, key_id, revoked_at, scopes,
                rate_limit_per_min, quota_limit, quota_period
         from mushrum.admin_list_operators($1::text)`,
        [accountId]
      );
      return rows.map(row => ({ ...row, scopes: scopesOf(row.scopes) }));
    },
    async createOperator({ accountId, slug }) {
      const { rows } = await query(
        readerPool(),
        'select mushrum.admin_create_operator($1::text, $2::text) as operator_id',
        [accountId, slug]
      );
      return rows[0]?.operator_id || null;
    },
    async setOperatorStatus({ accountId, operatorId, status }) {
      await query(
        readerPool(),
        'select mushrum.admin_set_operator_status($1::text, $2::uuid, $3::text)',
        [accountId, operatorId, status]
      );
    },
    async issueKey({ accountId, operatorId, keyId, keyHash, rateLimitPerMin, quotaLimit, quotaPeriod }) {
      await query(
        readerPool(),
        'select mushrum.admin_issue_key($1::text, $2::uuid, $3::text, $4::bytea, $5::integer, $6::integer, $7::text)',
        [accountId, operatorId, keyId, keyHash, rateLimitPerMin, quotaLimit, quotaPeriod]
      );
    },
    async revokeKey({ accountId, keyId }) {
      await query(
        readerPool(),
        'select mushrum.admin_revoke_key($1::text, $2::text)',
        [accountId, keyId]
      );
    },
    async rotateKey({ accountId, keyId, newKeyId, newHash }) {
      await query(
        readerPool(),
        'select mushrum.admin_rotate_key($1::text, $2::text, $3::text, $4::bytea)',
        [accountId, keyId, newKeyId, newHash]
      );
    },
    async setQuota({ accountId, keyId, rateLimitPerMin, quotaLimit, quotaPeriod }) {
      await query(
        readerPool(),
        'select mushrum.admin_set_quota($1::text, $2::text, $3::integer, $4::integer, $5::text)',
        [accountId, keyId, rateLimitPerMin, quotaLimit, quotaPeriod]
      );
    },
    async lookupAudit(accountId) {
      const { rows } = await query(
        readerPool(),
        'select id, at, action, target_id, detail from core.admin_lookup_audit($1::text, $2::integer)',
        [accountId, 50]
      );
      return rows;
    },
    async listAppeals(accountId) {
      const { rows } = await query(
        readerPool(),
        'select illicit_id, appeal_at, appeal_note, review_status, band, score_bucket from core.admin_list_appeals($1::text)',
        [accountId]
      );
      return rows;
    },
    async resolveAppeal({ accountId, illicitId, decision, note }) {
      await query(
        readerPool(),
        'select core.admin_resolve_appeal($1::text, $2::uuid, $3::text, $4::text)',
        [accountId, illicitId, decision, note || '']
      );
    },
    async listDisputes(accountId) {
      const { rows } = await query(
        readerPool(),
        'select dispute_id, illicit_id, note, status, created_at from core.admin_list_disputes($1::text)',
        [accountId]
      );
      return rows;
    },
    async openDispute({ product, productAccountId, note }) {
      const { rows } = await query(
        readerPool(),
        'select core.open_sharing_dispute($1::text, $2::text, $3::text) as dispute_id',
        [product, productAccountId, note]
      );
      return rows[0]?.dispute_id || null;
    },
    async adminOpenDispute({ accountId, illicitId, note }) {
      const { rows } = await query(
        readerPool(),
        'select core.admin_open_dispute($1::text, $2::uuid, $3::text) as dispute_id',
        [accountId, illicitId, note]
      );
      return rows[0]?.dispute_id || null;
    },
    async resolveDispute({ accountId, disputeId, decision, note }) {
      await query(
        readerPool(),
        'select core.admin_resolve_dispute($1::text, $2::uuid, $3::text, $4::text)',
        [accountId, disputeId, decision, note || '']
      );
    },
    async trustCounts() {
      const { rows } = await query(
        readerPool(),
        `select p.product,
                s.day,
                coalesce(s.flagged_accounts, 0)::bigint as flagged_accounts,
                coalesce(s.pending_review, 0)::bigint as pending_review,
                coalesce(s.cleared, 0)::bigint as cleared,
                coalesce(s.confirmed, 0)::bigint as confirmed
         from mushrum.products p
         left join lateral (
           select day, flagged_accounts, pending_review, cleared, confirmed
           from mushrum.daily_trust_stats d
           where d.product = p.product
           order by d.day desc
           limit 1
         ) s on true
         order by p.product`
      );
      return rows;
    },
    async rollupDay(day) {
      await query(writerPool(), 'select mushrum.rollup_day($1::date)', [day]);
    },
    async close() {
      await Promise.all([reader?.end?.(), writer && writer !== reader ? writer.end?.() : null]);
    }
  };
}
