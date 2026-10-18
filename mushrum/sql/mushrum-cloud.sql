-- Mushrum Cloud and Illicit ID sharing preferences.
-- Idempotent. Apply by hand in the Supabase SQL editor as postgres.
-- Do not apply this from the Mushrum service, and do not run it twice from a
-- migration tool that wraps it in its own transaction if you also commit here.
--
-- Existing functions this script calls (already deployed, search_path pinned):
--   core.effective_trust(uuid) -> table(score numeric, band text, review_status text, overridden boolean)
--   core.is_globally_banned(uuid) -> boolean
--   core.audit(text, uuid, text, uuid, jsonb) -> void
--   core.appeal_trust(uuid, text) -> void
--
-- New signatures:
--   core.find_account(p_product text, p_external_id text) returns uuid
--     Looks up external_ids (kind) or product_accounts. Never inserts.
--   core.cloud_public_trust(p_illicit_id uuid)
--     returns table(band text, score_bucket text, review_status text,
--                   has_active_global_ban boolean, last_updated timestamptz)
--     Not granted to mushrum_reader. Exact score stays inside the database.
--   core.cloud_lookup(p_steam_id64 text, p_default_share boolean, p_key_id text, p_subject_hash text)
--     returns table(outcome text, band text, score_bucket text, review_status text,
--                   has_active_global_ban boolean, last_updated timestamptz)
--     Unknown players and players who are not shared both return outcome 'no_data'
--     with null trust columns. Writes one core.audit row. Never creates accounts.
--   core.sharing_state(p_product text, p_product_account_id text, p_default_share boolean)
--     returns the caller's own preference plus the operator-visible projection.
--   core.set_sharing_pref(p_product text, p_product_account_id text, p_mushrum_cloud boolean)
--     Upserts core.sharing_prefs and appends core.sharing_pref_history.
--     Raises not_linked when find_account returns null. Never creates accounts.
--   core.appeal_trust_for_product(p_product text, p_product_account_id text, p_note text)
--     Resolves with find_account, then calls core.appeal_trust. Never creates accounts.
--   mushrum.operator_key_auth(p_key_id text)
--     returns key material for the service to compare. Hash only, never a secret.
--   mushrum.consume_operator_quota(p_key_id text)
--     returns table(allowed boolean, used integer, quota_limit integer)

BEGIN;

CREATE TABLE IF NOT EXISTS core.sharing_prefs (
  illicit_id uuid PRIMARY KEY REFERENCES core.accounts (illicit_id) ON DELETE CASCADE,
  mushrum_cloud boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  source_product text NOT NULL,
  CONSTRAINT sharing_prefs_source_product_check CHECK (
    source_product IN ('omerta', 'atlantis', 'codcity', 'gknuckle', 'cs2', 'vandambash', 'vandamebash')
  )
);

CREATE TABLE IF NOT EXISTS core.sharing_pref_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  illicit_id uuid NOT NULL,
  mushrum_cloud boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  source_product text NOT NULL,
  CONSTRAINT sharing_pref_history_source_product_check CHECK (
    source_product IN ('omerta', 'atlantis', 'codcity', 'gknuckle', 'cs2', 'vandambash', 'vandamebash')
  )
);

CREATE INDEX IF NOT EXISTS sharing_pref_history_illicit_idx
  ON core.sharing_pref_history (illicit_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS mushrum.operators (
  operator_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operators_slug_key UNIQUE (slug),
  CONSTRAINT operators_slug_check CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  CONSTRAINT operators_status_check CHECK (status IN ('active', 'suspended'))
);

CREATE TABLE IF NOT EXISTS mushrum.operator_keys (
  key_id text PRIMARY KEY,
  operator_id uuid NOT NULL REFERENCES mushrum.operators (operator_id),
  key_hash bytea NOT NULL,
  scopes text[] NOT NULL DEFAULT ARRAY['cloud.lookup']::text[],
  revoked_at timestamptz,
  rate_limit_per_min integer NOT NULL DEFAULT 60,
  quota_limit integer NOT NULL DEFAULT 1000,
  quota_period text NOT NULL DEFAULT 'day',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operator_keys_key_id_check CHECK (key_id ~ '^[A-Za-z0-9]{8,64}$'),
  CONSTRAINT operator_keys_hash_check CHECK (octet_length(key_hash) = 32),
  CONSTRAINT operator_keys_rate_check CHECK (rate_limit_per_min BETWEEN 1 AND 6000),
  CONSTRAINT operator_keys_quota_check CHECK (quota_limit >= 0),
  CONSTRAINT operator_keys_period_check CHECK (quota_period IN ('day', 'month'))
);

CREATE INDEX IF NOT EXISTS operator_keys_operator_idx
  ON mushrum.operator_keys (operator_id);

CREATE TABLE IF NOT EXISTS mushrum.operator_quota (
  key_id text NOT NULL REFERENCES mushrum.operator_keys (key_id),
  period_start date NOT NULL,
  used integer NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, period_start),
  CONSTRAINT operator_quota_used_check CHECK (used >= 0)
);

CREATE OR REPLACE FUNCTION core.sharing_pref_history_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'core.sharing_pref_history is append-only';
END;
$$;

DROP TRIGGER IF EXISTS sharing_pref_history_immutable ON core.sharing_pref_history;
CREATE TRIGGER sharing_pref_history_immutable
  BEFORE UPDATE OR DELETE ON core.sharing_pref_history
  FOR EACH ROW EXECUTE FUNCTION core.sharing_pref_history_immutable();

-- Non-creating lookup. The resolve_account function inserts a core.accounts row; this does not.
CREATE OR REPLACE FUNCTION core.find_account(p_product text, p_external_id text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
  WITH hits AS (
    SELECT e.illicit_id
    FROM core.external_ids e
    WHERE e.kind = p_product
      AND e.external_id = p_external_id
    UNION
    SELECT pa.illicit_id
    FROM core.product_accounts pa
    WHERE pa.product = p_product
      AND pa.product_account_id = p_external_id
  )
  SELECT CASE WHEN count(*) = 1 THEN (array_agg(illicit_id))[1] ELSE NULL::uuid END
  FROM hits;
$$;

CREATE OR REPLACE FUNCTION core.cloud_public_trust(p_illicit_id uuid)
RETURNS TABLE (
  band text,
  score_bucket text,
  review_status text,
  has_active_global_ban boolean,
  last_updated timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
  SELECT
    et.band,
    CASE
      WHEN et.score IS NULL THEN NULL
      WHEN et.score >= 80 THEN '80-100'
      WHEN et.score >= 60 THEN '60-79'
      WHEN et.score >= 40 THEN '40-59'
      WHEN et.score >= 20 THEN '20-39'
      ELSE '0-19'
    END,
    COALESCE(et.review_status, 'none'),
    COALESCE(core.is_globally_banned(p_illicit_id), false),
    (
      SELECT GREATEST(t.computed_at, COALESCE(t.reviewed_at, t.computed_at))
      FROM core.trust_scores t
      WHERE t.illicit_id = p_illicit_id
    )
  FROM core.effective_trust(p_illicit_id) et
  UNION ALL
  SELECT
    NULL::text,
    NULL::text,
    'none',
    COALESCE(core.is_globally_banned(p_illicit_id), false),
    NULL::timestamptz
  WHERE NOT EXISTS (SELECT 1 FROM core.effective_trust(p_illicit_id) empty_trust);
$$;

CREATE OR REPLACE FUNCTION core.cloud_lookup(
  p_steam_id64 text,
  p_default_share boolean,
  p_key_id text,
  p_subject_hash text
)
RETURNS TABLE (
  outcome text,
  band text,
  score_bucket text,
  review_status text,
  has_active_global_ban boolean,
  last_updated timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_probe uuid;
  v_status text;
  v_stored boolean;
  v_has_pref boolean := false;
  v_share boolean := false;
  v_default boolean := COALESCE(p_default_share, false);
  v_band text;
  v_bucket text;
  v_review text;
  v_banned boolean;
  v_updated timestamptz;
BEGIN
  IF p_steam_id64 !~ '^[0-9]{17}$' THEN
    RAISE EXCEPTION 'bad_steam_id';
  END IF;
  IF p_subject_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'bad_subject_hash';
  END IF;
  IF p_key_id !~ '^[A-Za-z0-9]{8,64}$' THEN
    RAISE EXCEPTION 'bad_key_id';
  END IF;

  -- find_account never inserts. Do not call resolve_account here.
  v_id := core.find_account('steam', p_steam_id64);
  v_probe := COALESCE(v_id, '00000000-0000-0000-0000-000000000000'::uuid);

  SELECT a.status INTO v_status
  FROM core.accounts a
  WHERE a.illicit_id = v_probe;

  SELECT sp.mushrum_cloud INTO v_stored
  FROM core.sharing_prefs sp
  WHERE sp.illicit_id = v_probe;
  v_has_pref := FOUND;

  IF v_id IS NOT NULL AND v_status = 'active' THEN
    v_share := CASE WHEN v_has_pref THEN COALESCE(v_stored, false) ELSE v_default END;
  END IF;

  -- Always read the public projection so a shared player and an unshared
  -- player exercise the same functions. Unshared output stays no_data.
  SELECT t.band, t.score_bucket, t.review_status, t.has_active_global_ban, t.last_updated
    INTO v_band, v_bucket, v_review, v_banned, v_updated
  FROM core.cloud_public_trust(v_probe) t;

  IF v_share THEN
    outcome := 'data';
    band := v_band;
    score_bucket := v_bucket;
    review_status := v_review;
    has_active_global_ban := v_banned;
    last_updated := v_updated;
  ELSE
    outcome := 'no_data';
    band := NULL;
    score_bucket := NULL;
    review_status := NULL;
    has_active_global_ban := NULL;
    last_updated := NULL;
  END IF;

  -- Same audit shape for unknown and not-shared. The steam id is not stored.
  PERFORM core.audit(
    'mushrum',
    NULL,
    'cloud_lookup',
    CASE WHEN outcome = 'data' THEN v_id ELSE NULL END,
    jsonb_build_object(
      'key_id', p_key_id,
      'outcome', outcome,
      'subject', p_subject_hash
    )
  );

  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION core.sharing_state(
  p_product text,
  p_product_account_id text,
  p_default_share boolean
)
RETURNS TABLE (
  linked boolean,
  explicit boolean,
  effective_share boolean,
  default_share boolean,
  source_product text,
  updated_at timestamptz,
  outcome text,
  band text,
  score_bucket text,
  review_status text,
  has_active_global_ban boolean,
  last_updated timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_status text;
  v_stored boolean;
  v_explicit boolean := false;
  v_share boolean := false;
  v_default boolean := COALESCE(p_default_share, false);
BEGIN
  IF p_product NOT IN ('omerta', 'atlantis', 'codcity', 'gknuckle', 'cs2', 'vandambash', 'vandamebash') THEN
    RAISE EXCEPTION 'bad_product';
  END IF;
  IF p_product_account_id IS NULL OR length(p_product_account_id) < 1 OR length(p_product_account_id) > 180 THEN
    RAISE EXCEPTION 'bad_account';
  END IF;

  v_id := core.find_account(p_product, p_product_account_id);
  default_share := v_default;
  linked := v_id IS NOT NULL;

  IF v_id IS NOT NULL THEN
    SELECT a.status INTO v_status FROM core.accounts a WHERE a.illicit_id = v_id;
    SELECT sp.mushrum_cloud, sp.source_product, sp.updated_at
      INTO v_stored, source_product, updated_at
    FROM core.sharing_prefs sp
    WHERE sp.illicit_id = v_id;
    v_explicit := FOUND;
    IF v_status = 'active' THEN
      v_share := CASE WHEN v_explicit THEN v_stored ELSE v_default END;
    END IF;
  END IF;

  explicit := v_explicit;
  effective_share := v_share;

  IF v_share THEN
    SELECT 'data', t.band, t.score_bucket, t.review_status, t.has_active_global_ban, t.last_updated
      INTO outcome, band, score_bucket, review_status, has_active_global_ban, last_updated
    FROM core.cloud_public_trust(v_id) t;
  ELSE
    outcome := 'no_data';
    band := NULL;
    score_bucket := NULL;
    review_status := NULL;
    has_active_global_ban := NULL;
    last_updated := NULL;
    IF NOT v_explicit THEN
      source_product := NULL;
      updated_at := NULL;
    END IF;
  END IF;

  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION core.set_sharing_pref(
  p_product text,
  p_product_account_id text,
  p_mushrum_cloud boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_product NOT IN ('omerta', 'atlantis', 'codcity', 'gknuckle', 'cs2', 'vandambash', 'vandamebash') THEN
    RAISE EXCEPTION 'bad_product';
  END IF;
  IF p_mushrum_cloud IS NULL THEN
    RAISE EXCEPTION 'bad_pref';
  END IF;
  IF p_product_account_id IS NULL OR length(p_product_account_id) < 1 OR length(p_product_account_id) > 180 THEN
    RAISE EXCEPTION 'bad_account';
  END IF;

  v_id := core.find_account(p_product, p_product_account_id);
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'not_linked';
  END IF;

  INSERT INTO core.sharing_prefs (illicit_id, mushrum_cloud, updated_at, source_product)
  VALUES (v_id, p_mushrum_cloud, now(), p_product)
  ON CONFLICT (illicit_id) DO UPDATE
    SET mushrum_cloud = EXCLUDED.mushrum_cloud,
        updated_at = now(),
        source_product = EXCLUDED.source_product;

  INSERT INTO core.sharing_pref_history (illicit_id, mushrum_cloud, updated_at, source_product)
  VALUES (v_id, p_mushrum_cloud, now(), p_product);

  PERFORM core.audit(
    'mushrum',
    NULL,
    'sharing_pref',
    v_id,
    jsonb_build_object('source_product', p_product, 'mushrum_cloud', p_mushrum_cloud)
  );
END;
$$;

CREATE OR REPLACE FUNCTION core.appeal_trust_for_product(
  p_product text,
  p_product_account_id text,
  p_note text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_note text := left(btrim(COALESCE(p_note, '')), 2000);
BEGIN
  IF p_product NOT IN ('omerta', 'atlantis', 'codcity', 'gknuckle', 'cs2', 'vandambash', 'vandamebash') THEN
    RAISE EXCEPTION 'bad_product';
  END IF;
  IF length(v_note) < 1 THEN
    RAISE EXCEPTION 'empty_note';
  END IF;
  v_id := core.find_account(p_product, p_product_account_id);
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'not_linked';
  END IF;
  PERFORM core.appeal_trust(v_id, v_note);
  PERFORM core.audit(
    'mushrum',
    NULL,
    'trust_appeal',
    v_id,
    jsonb_build_object('source_product', p_product)
  );
END;
$$;

CREATE OR REPLACE FUNCTION mushrum.operator_key_auth(p_key_id text)
RETURNS TABLE (
  key_id text,
  operator_id uuid,
  key_hash bytea,
  scopes text[],
  revoked boolean,
  operator_status text,
  rate_limit_per_min integer,
  quota_limit integer,
  quota_period text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = mushrum, pg_temp
AS $$
  SELECT k.key_id,
         k.operator_id,
         k.key_hash,
         k.scopes,
         k.revoked_at IS NOT NULL,
         o.status,
         k.rate_limit_per_min,
         k.quota_limit,
         k.quota_period
  FROM mushrum.operator_keys k
  JOIN mushrum.operators o ON o.operator_id = k.operator_id
  WHERE k.key_id = p_key_id;
$$;

CREATE OR REPLACE FUNCTION mushrum.consume_operator_quota(p_key_id text)
RETURNS TABLE (
  allowed boolean,
  used integer,
  quota_limit integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, pg_temp
AS $$
DECLARE
  v_limit integer;
  v_period text;
  v_start date;
  v_used integer;
BEGIN
  SELECT k.quota_limit, k.quota_period
    INTO v_limit, v_period
  FROM mushrum.operator_keys k
  JOIN mushrum.operators o ON o.operator_id = k.operator_id
  WHERE k.key_id = p_key_id
    AND k.revoked_at IS NULL
    AND o.status = 'active'
  FOR UPDATE OF k;

  IF NOT FOUND THEN
    allowed := false;
    used := 0;
    quota_limit := 0;
    RETURN NEXT;
    RETURN;
  END IF;

  v_start := CASE
    WHEN v_period = 'month' THEN date_trunc('month', now())::date
    ELSE current_date
  END;

  INSERT INTO mushrum.operator_quota (key_id, period_start, used)
  VALUES (p_key_id, v_start, 0)
  ON CONFLICT (key_id, period_start) DO NOTHING;

  SELECT q.used INTO v_used
  FROM mushrum.operator_quota q
  WHERE q.key_id = p_key_id AND q.period_start = v_start
  FOR UPDATE;

  IF v_used >= v_limit THEN
    allowed := false;
    used := v_used;
    quota_limit := v_limit;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE mushrum.operator_quota AS q
     SET used = q.used + 1
   WHERE q.key_id = p_key_id AND q.period_start = v_start
  RETURNING q.used INTO v_used;

  allowed := true;
  used := v_used;
  quota_limit := v_limit;
  RETURN NEXT;
END;
$$;

-- Least privilege. mushrum_reader is the Cloud API and consent role.
-- It can execute functions and cannot read core tables or key hashes directly.
GRANT USAGE ON SCHEMA core TO mushrum_reader;

REVOKE ALL ON FUNCTION core.find_account(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.cloud_public_trust(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.cloud_lookup(text, boolean, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.sharing_state(text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.set_sharing_pref(text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.appeal_trust_for_product(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.sharing_pref_history_immutable() FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.operator_key_auth(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.consume_operator_quota(text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION core.find_account(text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.cloud_lookup(text, boolean, text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.sharing_state(text, text, boolean) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.set_sharing_pref(text, text, boolean) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.appeal_trust_for_product(text, text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.operator_key_auth(text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.consume_operator_quota(text) TO mushrum_reader;

-- cloud_public_trust stays owner-only. It is called by the definer functions.
-- The resolve_account function is intentionally not granted: it creates core.accounts rows.

DO $$
DECLARE
  t text;
  r text;
  rels text[] := ARRAY[
    'core.sharing_prefs',
    'core.sharing_pref_history',
    'mushrum.operators',
    'mushrum.operator_keys',
    'mushrum.operator_quota'
  ];
  roles text[] := ARRAY['anon', 'authenticated', 'mushrum_reader', 'mushrum_ingest'];
BEGIN
  FOREACH t IN ARRAY rels LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC', t);
    FOREACH r IN ARRAY roles LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', t, r);
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION core.find_account(text, text) IS
  'Non-creating Illicit ID lookup by product account id or steam external id. Never inserts into core.accounts.';
COMMENT ON FUNCTION core.cloud_lookup(text, boolean, text, text) IS
  'Mushrum Cloud advisory lookup. Unknown and not-shared players both return no_data. Does not create accounts.';
COMMENT ON TABLE core.sharing_prefs IS
  'Explicit Mushrum Cloud sharing choice. A missing row means the service default (MUSHRUM_CLOUD_DEFAULT_SHARE), which ships opt-in.';

COMMIT;

-- Operator key provisioning (run separately, after the transaction above).
-- Store only the sha256 of the secret. The operator receives mc_<key_id>.<secret> once.
--
-- insert into mushrum.operators (slug) values ('example-host');
-- insert into mushrum.operator_keys (key_id, operator_id, key_hash, scopes, rate_limit_per_min, quota_limit, quota_period)
-- select 'REPLACE_KEY_ID', operator_id, decode('REPLACE_SHA256_HEX', 'hex'), ARRAY['cloud.lookup'], 60, 1000, 'day'
-- from mushrum.operators where slug = 'example-host';
