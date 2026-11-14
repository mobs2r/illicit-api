-- Mushrum Cloud and Illicit ID sharing preferences.
-- Idempotent. Apply with:
--   psql -1 -v ON_ERROR_STOP=1 -f supabase/migrations/20261018160000_mushrum_cloud.sql
-- There is no BEGIN/COMMIT in this file. psql -1 supplies the transaction,
-- which is what makes SET LOCAL lock_timeout and statement_timeout apply.
-- The Mushrum service does not execute this file, and Omerta does not run it at boot.
--
-- Apply order, by timestamp:
--   20261018153000_core_account_roles.sql (#188) creates core.account_roles.
--   20261018160000_mushrum_cloud.sql (this file) is next.
--   20261018170000_trust_enable_reads.sql and
--   20261018171000_trust_cases.sql (#182) come after this file.
-- This file does not call core.has_role. That function treats the staff flag
-- as admin. The console asks mushrum.console_role, which is security definer
-- and owned by postgres, for an owner or admin row whose product is NULL or
-- mushrum. An omerta-only role does not open this console. mushrum_reader
-- cannot read core.account_roles: the only grant is postgres, and the policy
-- matches no rows for anyone else. There is no owner-id list. Apply fails
-- closed when core.account_roles is missing. A later missing table or a read
-- error denies the console and returns a fallback reason for the service log.
-- Only an active account counts.
-- This file does not read the staff flag and does not embed an owner id.
-- Accepting an appeal locks the open trust row and passes its stored
-- override_score and override_reason to core.review_trust by name. The live
-- 6-arg function writes p_override on every call, so a null argument would
-- clear a manual override. The stored values keep it on that function and on
-- #182's later function.
-- review_status values passed to operators are the live set
-- none, pending, cleared, confirmed. There is no mapping.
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
--                   has_active_global_ban boolean)
--     Not granted to mushrum_reader. Exact score stays inside the database.
--   core.cloud_lookup(p_steam_id64 text, p_default_share boolean, p_key_id text, p_subject_hash text)
--     returns table(outcome text, band text, score_bucket text, review_status text,
--                   has_active_global_ban boolean)
--     The trust columns are only those four. Unknown players and players who
--     are not shared both return outcome 'no_data' with null trust columns,
--     after the same projection read. Writes one core.audit row. Never creates accounts.
--   core.sharing_state(p_product text, p_product_account_id text, p_default_share boolean)
--     returns the caller's own preference plus the operator-visible projection.
--   core.set_sharing_pref(p_product text, p_product_account_id text, p_mushrum_cloud boolean)
--     Upserts core.sharing_prefs and appends core.sharing_pref_history.
--     Raises not_linked when find_account returns null. Never creates accounts.
--   core.appeal_trust_for_product(p_product text, p_product_account_id text, p_note text)
--     Resolves with find_account, then calls core.appeal_trust. Never creates accounts.
--   mushrum.operator_key_auth(p_key_id text)
--     returns the 32-byte Ed25519 public key, scopes, and status. No secret.
--   mushrum.consume_operator_quota(p_key_id text)
--     returns table(allowed boolean, used integer, quota_limit integer)

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('core.account_roles') IS NULL THEN
    RAISE EXCEPTION 'apply 20261018153000 first';
  END IF;
END $$;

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
  public_key bytea NOT NULL,
  scopes text[] NOT NULL,
  status text NOT NULL DEFAULT 'active',
  rate_limit_per_min integer NOT NULL DEFAULT 60,
  quota_limit integer NOT NULL DEFAULT 1000,
  quota_period text NOT NULL DEFAULT 'day',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  CONSTRAINT operator_keys_key_id_check CHECK (key_id ~ '^[A-Za-z0-9]{8,64}$'),
  CONSTRAINT operator_keys_public_key_check CHECK (octet_length(public_key) = 32),
  CONSTRAINT operator_keys_scopes_check CHECK (
    cardinality(scopes) >= 1
    AND scopes <@ ARRAY['id:read', 'trust:read']::text[]
  ),
  CONSTRAINT operator_keys_status_check CHECK (status IN ('active', 'revoked')),
  CONSTRAINT operator_keys_rate_check CHECK (rate_limit_per_min BETWEEN 1 AND 6000),
  CONSTRAINT operator_keys_quota_check CHECK (quota_limit >= 0),
  CONSTRAINT operator_keys_period_check CHECK (quota_period IN ('day', 'month'))
);

CREATE INDEX IF NOT EXISTS operator_keys_operator_idx
  ON mushrum.operator_keys (operator_id);

CREATE UNIQUE INDEX IF NOT EXISTS operator_keys_public_key_key
  ON mushrum.operator_keys (public_key);

CREATE TABLE IF NOT EXISTS mushrum.operator_nonces (
  nonce text PRIMARY KEY,
  key_id text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operator_nonces_nonce_check CHECK (char_length(nonce) BETWEEN 8 AND 128)
);

-- A draft of this file keyed nonces by (key_id, nonce). Replay is global.
DO $$
BEGIN
  IF to_regclass('mushrum.operator_nonces') IS NOT NULL
     AND EXISTS (
       SELECT 1
       FROM pg_index i
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
       WHERE i.indrelid = 'mushrum.operator_nonces'::regclass
         AND i.indisprimary
         AND a.attname = 'key_id'
     ) THEN
    ALTER TABLE mushrum.operator_nonces DROP CONSTRAINT operator_nonces_pkey;
    ALTER TABLE mushrum.operator_nonces ADD PRIMARY KEY (nonce);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS operator_nonces_seen_idx
  ON mushrum.operator_nonces (seen_at);

CREATE TABLE IF NOT EXISTS mushrum.operator_quota (
  key_id text NOT NULL REFERENCES mushrum.operator_keys (key_id),
  period_start date NOT NULL,
  used integer NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, period_start),
  CONSTRAINT operator_quota_used_check CHECK (used >= 0)
);

-- A player or an Omerta admin can open one. Upholding it forces mushrum_cloud false.
CREATE TABLE IF NOT EXISTS core.sharing_disputes (
  dispute_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  illicit_id uuid NOT NULL REFERENCES core.accounts (illicit_id) ON DELETE CASCADE,
  note text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  resolution text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid,
  CONSTRAINT sharing_disputes_status_check CHECK (status IN ('open', 'upheld', 'rejected')),
  CONSTRAINT sharing_disputes_note_check CHECK (char_length(note) BETWEEN 1 AND 2000),
  CONSTRAINT sharing_disputes_resolution_check CHECK (resolution IS NULL OR char_length(resolution) <= 2000)
);

CREATE INDEX IF NOT EXISTS sharing_disputes_open_idx
  ON core.sharing_disputes (created_at DESC)
  WHERE status = 'open';

CREATE OR REPLACE FUNCTION core.sharing_pref_history_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = core, pg_temp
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
  has_active_global_ban boolean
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
    COALESCE(core.is_globally_banned(p_illicit_id), false)
  FROM core.effective_trust(p_illicit_id) et
  UNION ALL
  SELECT
    NULL::text,
    NULL::text,
    'none',
    COALESCE(core.is_globally_banned(p_illicit_id), false)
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
  has_active_global_ban boolean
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
  SELECT t.band, t.score_bucket, t.review_status, t.has_active_global_ban
    INTO v_band, v_bucket, v_review, v_banned
  FROM core.cloud_public_trust(v_probe) t;

  IF v_share THEN
    outcome := 'data';
    band := v_band;
    score_bucket := v_bucket;
    review_status := v_review;
    has_active_global_ban := v_banned;
  ELSE
    outcome := 'no_data';
    band := NULL;
    score_bucket := NULL;
    review_status := NULL;
    has_active_global_ban := NULL;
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
  has_active_global_ban boolean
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
  v_probe uuid;
  v_band text;
  v_bucket text;
  v_review text;
  v_banned boolean;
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

  -- Same projection read for a shared player, an opt-out, and an unknown id.
  v_probe := COALESCE(v_id, '00000000-0000-0000-0000-000000000000'::uuid);
  SELECT t.band, t.score_bucket, t.review_status, t.has_active_global_ban
    INTO v_band, v_bucket, v_review, v_banned
  FROM core.cloud_public_trust(v_probe) t;

  IF v_share THEN
    outcome := 'data';
    band := v_band;
    score_bucket := v_bucket;
    review_status := v_review;
    has_active_global_ban := v_banned;
  ELSE
    outcome := 'no_data';
    band := NULL;
    score_bucket := NULL;
    review_status := NULL;
    has_active_global_ban := NULL;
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
  public_key bytea,
  scopes text[],
  status text,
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
         k.public_key,
         k.scopes,
         k.status,
         o.status,
         k.rate_limit_per_min,
         k.quota_limit,
         k.quota_period
  FROM mushrum.operator_keys k
  JOIN mushrum.operators o ON o.operator_id = k.operator_id
  WHERE k.key_id = p_key_id;
$$;

-- Records a nonce after the service has verified the signature. A second use
-- of the same nonce returns false for every key. Rows older than 300
-- seconds are deleted first so the unique key works on every replica.
CREATE OR REPLACE FUNCTION mushrum.consume_operator_nonce(p_key_id text, p_nonce text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, pg_temp
AS $$
BEGIN
  IF p_key_id !~ '^[A-Za-z0-9]{8,64}$' OR p_nonce !~ '^[A-Za-z0-9_-]{8,128}$' THEN
    RETURN false;
  END IF;
  DELETE FROM mushrum.operator_nonces
   WHERE seen_at < now() - interval '300 seconds';
  INSERT INTO mushrum.operator_nonces (key_id, nonce)
  VALUES (p_key_id, p_nonce);
  UPDATE mushrum.operator_keys
     SET last_used_at = now()
   WHERE key_id = p_key_id;
  RETURN true;
EXCEPTION WHEN unique_violation THEN
  RETURN false;
END;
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
    AND k.status = 'active'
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

-- A draft of this file took an owner-id argument. CREATE OR REPLACE cannot
-- change an argument list, so drop those overloads before creating the new ones.
DROP FUNCTION IF EXISTS mushrum.admin_issue_key(text, uuid[], uuid, text, bytea, text[], integer, integer, text);
DROP FUNCTION IF EXISTS mushrum.admin_rotate_key(text, uuid[], text, text, bytea);
DROP FUNCTION IF EXISTS mushrum.admin_set_quota(text, uuid[], text, integer, integer, text);
DROP FUNCTION IF EXISTS mushrum.admin_revoke_key(text, uuid[], text);
DROP FUNCTION IF EXISTS mushrum.admin_set_operator_status(text, uuid[], uuid, text);
DROP FUNCTION IF EXISTS mushrum.admin_create_operator(text, uuid[], text);
DROP FUNCTION IF EXISTS mushrum.admin_list_operators(text, uuid[]);
DROP FUNCTION IF EXISTS mushrum.issue_console_ticket(text, uuid[], text, timestamptz);
DROP FUNCTION IF EXISTS mushrum.consume_console_ticket(text, text, uuid[]);
DROP FUNCTION IF EXISTS core.admin_resolve_appeal(text, uuid[], uuid, text, text);
DROP FUNCTION IF EXISTS core.admin_resolve_dispute(text, uuid[], uuid, text, text);
DROP FUNCTION IF EXISTS core.admin_open_dispute(text, uuid[], uuid, text);
DROP FUNCTION IF EXISTS core.admin_list_disputes(text, uuid[]);
DROP FUNCTION IF EXISTS core.admin_list_appeals(text, uuid[]);
DROP FUNCTION IF EXISTS core.admin_lookup_audit(text, uuid[], integer);
DROP FUNCTION IF EXISTS core.admin_open_session(text, uuid[]);
DROP FUNCTION IF EXISTS core.mushrum_require_admin(text, uuid[]);
DROP FUNCTION IF EXISTS core.mushrum_console_admin(text, uuid[]);

-- Role read for the console. The session role is mushrum_reader. That role
-- has no privilege on core.account_roles, and the table policy matches no
-- rows, so a direct read returns nothing and would deny the owner. This
-- function runs as its owner. Only an active account counts. No row returns
-- null. The caller fails closed on null and on any error.
CREATE OR REPLACE FUNCTION mushrum.console_role(p_illicit_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role text;
BEGIN
  IF p_illicit_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT ar.role
    INTO v_role
  FROM core.account_roles ar
  JOIN core.accounts a ON a.illicit_id = ar.illicit_id
  WHERE ar.illicit_id = p_illicit_id
    AND a.status = 'active'
    AND ar.role IN ('owner', 'admin')
    AND (ar.product IS NULL OR ar.product = 'mushrum')
  ORDER BY CASE WHEN ar.role = 'owner' THEN 0 ELSE 1 END
  LIMIT 1;
  IF NOT FOUND OR v_role IS NULL OR v_role NOT IN ('owner', 'admin') THEN
    RETURN NULL;
  END IF;
  RETURN v_role;
END;
$$;

-- Console gate. Calls mushrum.console_role. Does not read core.account_roles
-- itself, and does not call has_role, because that function treats the staff
-- flag as admin. A missing table or a read error denies and sets fallback for
-- the service log. A normal false is a denial and leaves fallback null.
-- The illicit_id returned here is the reviewer id passed to review_trust.
CREATE OR REPLACE FUNCTION core.mushrum_console_admin(p_account_id text)
RETURNS TABLE (allowed boolean, illicit_id uuid, fallback text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_role text;
BEGIN
  allowed := false;
  illicit_id := NULL;
  fallback := NULL;
  IF p_account_id IS NULL OR length(p_account_id) < 1 OR length(p_account_id) > 180 THEN
    RETURN NEXT;
    RETURN;
  END IF;

  v_id := core.find_account('omerta', p_account_id);

  IF to_regclass('core.account_roles') IS NULL THEN
    fallback := 'roles_missing';
    allowed := false;
  ELSE
    BEGIN
      v_role := mushrum.console_role(v_id);
      allowed := COALESCE(v_role IN ('owner', 'admin'), false);
    EXCEPTION WHEN OTHERS THEN
      fallback := 'roles_error';
      allowed := false;
    END;
  END IF;

  IF allowed THEN
    illicit_id := v_id;
  END IF;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION core.mushrum_require_admin(p_account_id text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_ok boolean;
BEGIN
  SELECT a.allowed, a.illicit_id INTO v_ok, v_id
  FROM core.mushrum_console_admin(p_account_id) a;
  IF NOT COALESCE(v_ok, false) OR v_id IS NULL THEN
    RAISE EXCEPTION 'not_admin';
  END IF;
  RETURN v_id;
END;
$$;

-- Records that an Omerta admin opened a console session. Does not store the account id string.
CREATE OR REPLACE FUNCTION core.admin_open_session(p_account_id text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_admin uuid;
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  PERFORM core.audit('mushrum', v_admin, 'admin_session', v_admin, '{}'::jsonb);
  RETURN v_admin;
END;
$$;

CREATE OR REPLACE FUNCTION mushrum.admin_list_operators(p_account_id text)
RETURNS TABLE (
  operator_id uuid,
  slug text,
  status text,
  created_at timestamptz,
  key_id text,
  key_status text,
  scopes text[],
  rate_limit_per_min integer,
  quota_limit integer,
  quota_period text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = mushrum, core, pg_temp
AS $$
BEGIN
  PERFORM core.mushrum_require_admin(p_account_id);
  RETURN QUERY
  SELECT o.operator_id, o.slug, o.status, o.created_at,
         k.key_id, k.status, k.scopes, k.rate_limit_per_min, k.quota_limit, k.quota_period
  FROM mushrum.operators o
  LEFT JOIN mushrum.operator_keys k ON k.operator_id = o.operator_id
  ORDER BY o.slug, k.created_at;
END;
$$;

CREATE OR REPLACE FUNCTION mushrum.admin_create_operator(p_account_id text, p_slug text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, core, pg_temp
AS $$
DECLARE
  v_admin uuid;
  v_id uuid;
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  IF p_slug !~ '^[a-z0-9][a-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  BEGIN
    INSERT INTO mushrum.operators (slug) VALUES (p_slug) RETURNING operators.operator_id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'slug_taken';
  END;
  PERFORM core.audit('mushrum', v_admin, 'operator_create', NULL, jsonb_build_object('operator_id', v_id, 'slug', p_slug));
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION mushrum.admin_set_operator_status(p_account_id text, p_operator_id uuid, p_status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, core, pg_temp
AS $$
DECLARE
  v_admin uuid;
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  IF p_status NOT IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  UPDATE mushrum.operators SET status = p_status WHERE operator_id = p_operator_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  PERFORM core.audit('mushrum', v_admin, 'operator_status', NULL, jsonb_build_object('operator_id', p_operator_id, 'status', p_status));
END;
$$;

CREATE OR REPLACE FUNCTION mushrum.admin_issue_key(
  p_account_id text,
  p_operator_id uuid,
  p_key_id text,
  p_public_key bytea,
  p_scopes text[],
  p_rate integer,
  p_quota integer,
  p_period text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, core, pg_temp
AS $$
DECLARE
  v_admin uuid;
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  IF p_key_id !~ '^[A-Za-z0-9]{8,64}$' OR octet_length(p_public_key) <> 32 THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  IF p_scopes IS NULL OR cardinality(p_scopes) < 1 OR EXISTS (
    SELECT 1 FROM unnest(p_scopes) AS scope WHERE scope NOT IN ('id:read', 'trust:read')
  ) THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  IF p_rate IS NULL OR p_rate < 1 OR p_rate > 6000 OR p_quota IS NULL OR p_quota < 0 OR p_quota > 1000000 THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  IF p_period NOT IN ('day', 'month') THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM mushrum.operators WHERE operator_id = p_operator_id) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF EXISTS (
    SELECT 1 FROM mushrum.operator_keys k
    WHERE k.public_key = p_public_key
      AND k.key_id <> p_key_id
  ) THEN
    RAISE EXCEPTION 'conflict';
  END IF;
  BEGIN
    INSERT INTO mushrum.operator_keys (
      key_id, operator_id, public_key, scopes, status, rate_limit_per_min, quota_limit, quota_period
    ) VALUES (
      p_key_id, p_operator_id, p_public_key, p_scopes, 'active', p_rate, p_quota, p_period
    );
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'conflict';
  END;
  PERFORM core.audit(
    'mushrum', v_admin, 'key_issue', NULL,
    jsonb_build_object('operator_id', p_operator_id, 'key_id', p_key_id, 'scopes', p_scopes, 'rate_limit_per_min', p_rate, 'quota_limit', p_quota, 'quota_period', p_period)
  );
END;
$$;

CREATE OR REPLACE FUNCTION mushrum.admin_revoke_key(p_account_id text, p_key_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, core, pg_temp
AS $$
DECLARE
  v_admin uuid;
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  UPDATE mushrum.operator_keys
     SET status = 'revoked'
   WHERE key_id = p_key_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  PERFORM core.audit('mushrum', v_admin, 'key_revoke', NULL, jsonb_build_object('key_id', p_key_id));
END;
$$;

CREATE OR REPLACE FUNCTION mushrum.admin_rotate_key(
  p_account_id text,
  p_key_id text,
  p_new_key_id text,
  p_new_public_key bytea
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, core, pg_temp
AS $$
DECLARE
  v_admin uuid;
  v_operator uuid;
  v_scopes text[];
  v_rate integer;
  v_quota integer;
  v_period text;
  v_start date;
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  IF p_new_key_id !~ '^[A-Za-z0-9]{8,64}$' OR octet_length(p_new_public_key) <> 32 OR p_new_key_id = p_key_id THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  SELECT k.operator_id, k.scopes, k.rate_limit_per_min, k.quota_limit, k.quota_period
    INTO v_operator, v_scopes, v_rate, v_quota, v_period
  FROM mushrum.operator_keys k
  WHERE k.key_id = p_key_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF EXISTS (
    SELECT 1 FROM mushrum.operator_keys k
    WHERE k.public_key = p_new_public_key
      AND k.key_id <> p_new_key_id
  ) THEN
    RAISE EXCEPTION 'conflict';
  END IF;
  UPDATE mushrum.operator_keys SET status = 'revoked' WHERE key_id = p_key_id;
  BEGIN
    INSERT INTO mushrum.operator_keys (
      key_id, operator_id, public_key, scopes, status, rate_limit_per_min, quota_limit, quota_period
    ) VALUES (
      p_new_key_id, v_operator, p_new_public_key, v_scopes, 'active', v_rate, v_quota, v_period
    );
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'conflict';
  END;
  v_start := CASE WHEN v_period = 'month' THEN date_trunc('month', now())::date ELSE current_date END;
  INSERT INTO mushrum.operator_quota (key_id, period_start, used)
  SELECT p_new_key_id, q.period_start, q.used
  FROM mushrum.operator_quota q
  WHERE q.key_id = p_key_id AND q.period_start = v_start
  ON CONFLICT (key_id, period_start) DO NOTHING;
  PERFORM core.audit(
    'mushrum', v_admin, 'key_rotate', NULL,
    jsonb_build_object('key_id', p_key_id, 'new_key_id', p_new_key_id)
  );
END;
$$;

CREATE OR REPLACE FUNCTION mushrum.admin_set_quota(
  p_account_id text,
  p_key_id text,
  p_rate integer,
  p_quota integer,
  p_period text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, core, pg_temp
AS $$
DECLARE
  v_admin uuid;
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  IF p_rate IS NULL OR p_rate < 1 OR p_rate > 6000 OR p_quota IS NULL OR p_quota < 0 OR p_quota > 1000000 THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  IF p_period NOT IN ('day', 'month') THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  UPDATE mushrum.operator_keys
     SET rate_limit_per_min = p_rate,
         quota_limit = p_quota,
         quota_period = p_period
   WHERE key_id = p_key_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  PERFORM core.audit(
    'mushrum', v_admin, 'quota_set', NULL,
    jsonb_build_object('key_id', p_key_id, 'rate_limit_per_min', p_rate, 'quota_limit', p_quota, 'quota_period', p_period)
  );
END;
$$;

CREATE OR REPLACE FUNCTION core.admin_lookup_audit(p_account_id text, p_limit integer)
RETURNS TABLE (
  id bigint,
  at timestamptz,
  action text,
  target_id uuid,
  detail jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
BEGIN
  PERFORM core.mushrum_require_admin(p_account_id);
  RETURN QUERY
  SELECT l.id, l.at, l.action, l.target_id, l.detail
  FROM core.audit_log l
  WHERE l.product = 'mushrum'
    AND l.action = 'cloud_lookup'
  ORDER BY l.id DESC
  LIMIT v_limit;
END;
$$;

CREATE OR REPLACE FUNCTION core.admin_list_appeals(p_account_id text)
RETURNS TABLE (
  illicit_id uuid,
  appeal_at timestamptz,
  appeal_note text,
  review_status text,
  band text,
  score_bucket text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
BEGIN
  PERFORM core.mushrum_require_admin(p_account_id);
  RETURN QUERY
  SELECT t.illicit_id, t.appeal_at, t.appeal_note, t.review_status, pub.band, pub.score_bucket
  FROM core.trust_scores t
  LEFT JOIN LATERAL (SELECT c.band, c.score_bucket FROM core.cloud_public_trust(t.illicit_id) c) pub ON true
  WHERE t.appeal_status = 'open'
  ORDER BY t.appeal_at DESC NULLS LAST
  LIMIT 100;
END;
$$;

CREATE OR REPLACE FUNCTION core.admin_resolve_appeal(
  p_account_id text,
  p_illicit_id uuid,
  p_decision text,
  p_note text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_admin uuid;
  v_note text := left(btrim(COALESCE(p_note, '')), 2000);
  v_override numeric;
  v_override_reason text;
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  IF p_decision NOT IN ('accepted', 'rejected') THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  -- One lock reads the open appeal and the stored override. The live 6-arg
  -- review_trust assigns override_score from p_override on every call, so a
  -- null argument would wipe a manual override. Passing the stored values
  -- keeps them on that function and on the later 7-arg function.
  SELECT t.override_score, t.override_reason
    INTO v_override, v_override_reason
  FROM core.trust_scores t
  WHERE t.illicit_id = p_illicit_id
    AND t.appeal_status = 'open'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_decision = 'accepted' THEN
    -- v_admin is the console admin's illicit_id, not the player's and not a SteamID.
    PERFORM core.review_trust(
      p_illicit_id => p_illicit_id,
      p_reviewer => v_admin,
      p_status => 'cleared',
      p_note => NULLIF(v_note, ''),
      p_override => v_override,
      p_override_reason => v_override_reason
    );
  END IF;
  UPDATE core.trust_scores
     SET appeal_status = p_decision
   WHERE illicit_id = p_illicit_id
     AND appeal_status = 'open';
  PERFORM core.audit('mushrum', v_admin, 'appeal_resolve', p_illicit_id, jsonb_build_object('decision', p_decision));
END;
$$;

CREATE OR REPLACE FUNCTION core.open_sharing_dispute(
  p_product text,
  p_product_account_id text,
  p_note text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_note text := left(btrim(COALESCE(p_note, '')), 2000);
  v_dispute uuid;
BEGIN
  IF p_product NOT IN ('omerta', 'atlantis', 'codcity', 'gknuckle', 'cs2', 'vandambash', 'vandamebash') THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  IF length(v_note) < 1 THEN
    RAISE EXCEPTION 'empty_note';
  END IF;
  v_id := core.find_account(p_product, p_product_account_id);
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'not_linked';
  END IF;
  IF EXISTS (SELECT 1 FROM core.sharing_disputes d WHERE d.illicit_id = v_id AND d.status = 'open') THEN
    RAISE EXCEPTION 'dispute_open';
  END IF;
  INSERT INTO core.sharing_disputes (illicit_id, note)
  VALUES (v_id, v_note)
  RETURNING dispute_id INTO v_dispute;
  PERFORM core.audit('mushrum', v_id, 'sharing_dispute', v_id, jsonb_build_object('dispute_id', v_dispute, 'source_product', p_product));
  RETURN v_dispute;
END;
$$;

CREATE OR REPLACE FUNCTION core.admin_list_disputes(p_account_id text)
RETURNS TABLE (
  dispute_id uuid,
  illicit_id uuid,
  note text,
  status text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
BEGIN
  PERFORM core.mushrum_require_admin(p_account_id);
  RETURN QUERY
  SELECT d.dispute_id, d.illicit_id, d.note, d.status, d.created_at
  FROM core.sharing_disputes d
  WHERE d.status = 'open'
  ORDER BY d.created_at DESC
  LIMIT 100;
END;
$$;

CREATE OR REPLACE FUNCTION core.admin_open_dispute(p_account_id text, p_illicit_id uuid, p_note text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_admin uuid;
  v_note text := left(btrim(COALESCE(p_note, '')), 2000);
  v_dispute uuid;
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  IF length(v_note) < 1 THEN
    RAISE EXCEPTION 'empty_note';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.accounts a WHERE a.illicit_id = p_illicit_id) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF EXISTS (SELECT 1 FROM core.sharing_disputes d WHERE d.illicit_id = p_illicit_id AND d.status = 'open') THEN
    RAISE EXCEPTION 'dispute_open';
  END IF;
  INSERT INTO core.sharing_disputes (illicit_id, note)
  VALUES (p_illicit_id, v_note)
  RETURNING dispute_id INTO v_dispute;
  PERFORM core.audit('mushrum', v_admin, 'sharing_dispute', p_illicit_id, jsonb_build_object('dispute_id', v_dispute, 'opened_by', 'admin'));
  RETURN v_dispute;
END;
$$;

CREATE OR REPLACE FUNCTION core.admin_resolve_dispute(
  p_account_id text,
  p_dispute_id uuid,
  p_decision text,
  p_note text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  v_admin uuid;
  v_illicit uuid;
  v_note text := left(btrim(COALESCE(p_note, '')), 2000);
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  IF p_decision NOT IN ('upheld', 'rejected') THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  SELECT d.illicit_id INTO v_illicit
  FROM core.sharing_disputes d
  WHERE d.dispute_id = p_dispute_id AND d.status = 'open'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_decision = 'upheld' THEN
    INSERT INTO core.sharing_prefs (illicit_id, mushrum_cloud, updated_at, source_product)
    VALUES (v_illicit, false, now(), 'omerta')
    ON CONFLICT (illicit_id) DO UPDATE
      SET mushrum_cloud = false,
          updated_at = now(),
          source_product = 'omerta';
    INSERT INTO core.sharing_pref_history (illicit_id, mushrum_cloud, updated_at, source_product)
    VALUES (v_illicit, false, now(), 'omerta');
  END IF;
  UPDATE core.sharing_disputes
     SET status = p_decision,
         resolution = NULLIF(v_note, ''),
         resolved_at = now(),
         resolved_by = v_admin
   WHERE dispute_id = p_dispute_id
     AND status = 'open';
  PERFORM core.audit(
    'mushrum', v_admin, 'dispute_resolve', v_illicit,
    jsonb_build_object('dispute_id', p_dispute_id, 'decision', p_decision)
  );
END;
$$;

CREATE TABLE IF NOT EXISTS mushrum.console_tickets (
  jti text PRIMARY KEY,
  account_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  CONSTRAINT console_tickets_jti_check CHECK (jti ~ '^[a-f0-9]{32}$'),
  CONSTRAINT console_tickets_account_check CHECK (char_length(account_id) BETWEEN 1 AND 180)
);

CREATE INDEX IF NOT EXISTS console_tickets_expires_idx
  ON mushrum.console_tickets (expires_at);

-- Stores a single-use console ticket. Rejects a lifetime longer than 60 seconds.
CREATE OR REPLACE FUNCTION mushrum.issue_console_ticket(
  p_account_id text,
  p_jti text,
  p_expires_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, core, pg_temp
AS $$
BEGIN
  PERFORM core.mushrum_require_admin(p_account_id);
  IF p_jti !~ '^[a-f0-9]{32}$' THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  IF p_expires_at IS NULL OR p_expires_at > now() + interval '60 seconds' THEN
    RAISE EXCEPTION 'bad_request';
  END IF;
  INSERT INTO mushrum.console_tickets (jti, account_id, expires_at)
  VALUES (p_jti, p_account_id, p_expires_at);
END;
$$;

-- Marks the ticket used. A second call, a different account, or an expired row returns false.
CREATE OR REPLACE FUNCTION mushrum.consume_console_ticket(
  p_jti text,
  p_account_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, core, pg_temp
AS $$
DECLARE
  v_admin uuid;
  v_hit text;
BEGIN
  v_admin := core.mushrum_require_admin(p_account_id);
  UPDATE mushrum.console_tickets
     SET used_at = now()
   WHERE jti = p_jti
     AND account_id = p_account_id
     AND used_at IS NULL
     AND expires_at > now()
  RETURNING jti INTO v_hit;
  RETURN v_hit IS NOT NULL AND v_admin IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION mushrum.purge_expired()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mushrum, pg_temp
AS $$
BEGIN
  DELETE FROM mushrum.operator_nonces
   WHERE seen_at < now() - interval '300 seconds';
  DELETE FROM mushrum.console_tickets
   WHERE expires_at < now() - interval '1 day';
END;
$$;

-- Least privilege. mushrum_reader is the Cloud API, consent, and console role.
-- It can execute functions and cannot read core tables or public keys directly.
GRANT USAGE ON SCHEMA core TO mushrum_reader;

REVOKE ALL ON FUNCTION core.find_account(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.cloud_public_trust(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.cloud_lookup(text, boolean, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.sharing_state(text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.set_sharing_pref(text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.appeal_trust_for_product(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.sharing_pref_history_immutable() FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.operator_key_auth(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.consume_operator_nonce(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.consume_operator_quota(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.purge_expired() FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.console_role(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.console_role(uuid) FROM mushrum_reader;
REVOKE ALL ON FUNCTION mushrum.purge_expired() FROM mushrum_reader;
REVOKE ALL ON FUNCTION core.mushrum_console_admin(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.mushrum_require_admin(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.admin_open_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.admin_list_operators(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.admin_create_operator(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.admin_set_operator_status(text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.admin_issue_key(text, uuid, text, bytea, text[], integer, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.admin_revoke_key(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.admin_rotate_key(text, text, text, bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.admin_set_quota(text, text, integer, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.admin_lookup_audit(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.admin_list_appeals(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.admin_resolve_appeal(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.open_sharing_dispute(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.admin_list_disputes(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.admin_open_dispute(text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.admin_resolve_dispute(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.issue_console_ticket(text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION mushrum.consume_console_ticket(text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION core.find_account(text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.cloud_lookup(text, boolean, text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.sharing_state(text, text, boolean) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.set_sharing_pref(text, text, boolean) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.appeal_trust_for_product(text, text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.operator_key_auth(text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.consume_operator_nonce(text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.consume_operator_quota(text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.purge_expired() TO mushrum_ingest;
GRANT EXECUTE ON FUNCTION core.mushrum_console_admin(text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.admin_open_session(text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.admin_list_operators(text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.admin_create_operator(text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.admin_set_operator_status(text, uuid, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.admin_issue_key(text, uuid, text, bytea, text[], integer, integer, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.admin_revoke_key(text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.admin_rotate_key(text, text, text, bytea) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.admin_set_quota(text, text, integer, integer, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.admin_lookup_audit(text, integer) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.admin_list_appeals(text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.admin_resolve_appeal(text, uuid, text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.open_sharing_dispute(text, text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.admin_list_disputes(text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.admin_open_dispute(text, uuid, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION core.admin_resolve_dispute(text, uuid, text, text) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.issue_console_ticket(text, text, timestamptz) TO mushrum_reader;
GRANT EXECUTE ON FUNCTION mushrum.consume_console_ticket(text, text) TO mushrum_reader;

-- cloud_public_trust stays owner-only. It is called by the definer functions.
-- mushrum_require_admin stays owner-only. Console functions call it themselves.
-- The resolve_account function is intentionally not granted: it creates core.accounts rows.

DO $$
DECLARE
  fn regprocedure;
  role_name text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'core.find_account(text,text)',
    'core.cloud_public_trust(uuid)',
    'core.cloud_lookup(text,boolean,text,text)',
    'core.sharing_state(text,text,boolean)',
    'core.set_sharing_pref(text,text,boolean)',
    'core.appeal_trust_for_product(text,text,text)',
    'core.sharing_pref_history_immutable()',
    'core.open_sharing_dispute(text,text,text)',
    'mushrum.operator_key_auth(text)',
    'mushrum.consume_operator_nonce(text,text)',
    'mushrum.consume_operator_quota(text)',
    'mushrum.purge_expired()',
    'mushrum.console_role(uuid)',
    'core.mushrum_console_admin(text)',
    'core.mushrum_require_admin(text)',
    'core.admin_open_session(text)',
    'mushrum.admin_list_operators(text)',
    'mushrum.admin_create_operator(text,text)',
    'mushrum.admin_set_operator_status(text,uuid,text)',
    'mushrum.admin_issue_key(text,uuid,text,bytea,text[],integer,integer,text)',
    'mushrum.admin_revoke_key(text,text)',
    'mushrum.admin_rotate_key(text,text,text,bytea)',
    'mushrum.admin_set_quota(text,text,integer,integer,text)',
    'core.admin_lookup_audit(text,integer)',
    'core.admin_list_appeals(text)',
    'core.admin_resolve_appeal(text,uuid,text,text)',
    'core.admin_list_disputes(text)',
    'core.admin_open_dispute(text,uuid,text)',
    'core.admin_resolve_dispute(text,uuid,text,text)',
    'mushrum.issue_console_ticket(text,text,timestamptz)',
    'mushrum.consume_console_ticket(text,text)'
  ]::regprocedure[]
  LOOP
    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn, role_name);
      END IF;
    END LOOP;
  END LOOP;
END $$;

DO $$
DECLARE
  t text;
  r text;
  rels text[] := ARRAY[
    'core.sharing_prefs',
    'core.sharing_pref_history',
    'core.sharing_disputes',
    'mushrum.operators',
    'mushrum.operator_keys',
    'mushrum.operator_quota',
    'mushrum.operator_nonces',
    'mushrum.console_tickets'
  ];
  roles text[] := ARRAY['anon', 'authenticated', 'service_role', 'mushrum_reader', 'mushrum_ingest'];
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

-- Pin owners to postgres. #182 compares appeal_trust_for_product's owner
-- with core.appeal_trust's owner, and both need to be postgres.
DO $$
DECLARE
  fn regprocedure;
  rel text;
BEGIN
  IF to_regprocedure('core.appeal_trust(uuid,text)') IS NOT NULL THEN
    EXECUTE 'ALTER FUNCTION core.appeal_trust(uuid, text) OWNER TO postgres';
  END IF;
  FOR fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'core' AND p.proname IN (
      'find_account', 'cloud_public_trust', 'cloud_lookup', 'sharing_state',
      'set_sharing_pref', 'appeal_trust_for_product', 'sharing_pref_history_immutable',
      'mushrum_console_admin', 'mushrum_require_admin', 'admin_open_session',
      'admin_lookup_audit', 'admin_list_appeals', 'admin_resolve_appeal',
      'open_sharing_dispute', 'admin_list_disputes', 'admin_open_dispute',
      'admin_resolve_dispute'
    )) OR (n.nspname = 'mushrum' AND p.proname IN (
      'operator_key_auth', 'consume_operator_nonce', 'consume_operator_quota',
      'console_role', 'purge_expired', 'admin_list_operators', 'admin_create_operator',
      'admin_set_operator_status', 'admin_issue_key', 'admin_revoke_key',
      'admin_rotate_key', 'admin_set_quota', 'issue_console_ticket',
      'consume_console_ticket'
    ))
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
  END LOOP;
  FOREACH rel IN ARRAY ARRAY[
    'core.sharing_prefs', 'core.sharing_pref_history', 'core.sharing_disputes',
    'mushrum.operators', 'mushrum.operator_keys', 'mushrum.operator_nonces',
    'mushrum.operator_quota', 'mushrum.console_tickets'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO postgres', rel);
  END LOOP;
END $$;

DO $$
DECLARE
  v_owner name;
  v_definer boolean;
  v_fn regprocedure := 'core.admin_resolve_appeal(text,uuid,text,text)'::regprocedure;
BEGIN
  SELECT r.rolname, p.prosecdef
    INTO v_owner, v_definer
  FROM pg_proc p
  JOIN pg_roles r ON r.oid = p.proowner
  WHERE p.oid = v_fn;
  IF v_definer IS NOT TRUE OR v_owner IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'core.admin_resolve_appeal must be security definer and owned by postgres';
  END IF;
  IF has_function_privilege('public', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'core.admin_resolve_appeal must not be executable by PUBLIC';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND has_function_privilege('anon', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'core.admin_resolve_appeal must not be executable by anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
     AND has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'core.admin_resolve_appeal must not be executable by authenticated';
  END IF;
END $$;

COMMENT ON FUNCTION core.find_account(text, text) IS
  'Non-creating Illicit ID lookup by product account id or steam external id. Never inserts into core.accounts.';
COMMENT ON FUNCTION core.cloud_lookup(text, boolean, text, text) IS
  'Mushrum Cloud advisory lookup. Unknown and not-shared players both return no_data. Does not create accounts.';
COMMENT ON TABLE core.sharing_prefs IS
  'Explicit Mushrum Cloud sharing choice. A missing row means the service default (MUSHRUM_CLOUD_DEFAULT_SHARE), which ships opt-in.';
