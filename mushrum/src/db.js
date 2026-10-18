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
  if (message.includes('not_linked')) return fail('not_linked', 409);
  if (message.includes('empty_note')) return fail('empty_note', 400);
  if (/bad_product|bad_account|bad_pref|bad_steam_id|bad_subject_hash|bad_key_id/.test(message)) {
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
