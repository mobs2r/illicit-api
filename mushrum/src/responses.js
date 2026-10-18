export const ADVISORY = 'Trust shown here is advisory. Use it for human review. It is not an automatic ban.';

const BANDS = new Set(['trusted', 'normal', 'watch', 'review']);
// Live review_status values. Anything else is dropped, not mapped.
const REVIEWS = new Set(['none', 'pending', 'cleared', 'confirmed']);
const BUCKETS = new Set(['0-19', '20-39', '40-59', '60-79', '80-100']);

function isoOrNull(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

// Operators and opted-out players share one body. The trust object is exactly
// these four fields. Extra columns from the database are dropped.
export function lookupBody(row) {
  if (!row || row.outcome !== 'data') {
    return { advisory: ADVISORY, result: 'no_data' };
  }
  return {
    advisory: ADVISORY,
    result: 'data',
    trust: {
      band: BANDS.has(row.band) ? row.band : null,
      scoreBucket: BUCKETS.has(row.score_bucket) ? row.score_bucket : null,
      reviewStatus: REVIEWS.has(row.review_status) ? row.review_status : null,
      hasActiveGlobalBan: row.has_active_global_ban === true
    }
  };
}

export function sharingBody(row) {
  const linked = row?.linked === true;
  const explicit = linked && row?.explicit === true;
  return {
    linked,
    sharing: {
      mushrumCloud: row?.effective_share === true,
      explicit,
      sourceProduct: explicit ? (row.source_product || null) : null,
      updatedAt: explicit ? isoOrNull(row.updated_at) : null,
      defaultShare: row?.default_share === true
    },
    operatorView: lookupBody(row),
    advisory: ADVISORY
  };
}
