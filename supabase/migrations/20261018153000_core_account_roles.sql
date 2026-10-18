-- Core account roles. Idempotent. Apply with the postgres owner; Omerta does not run this at boot.
-- Apply only inside one transaction. The current Supabase CLI does not wrap migrations in a transaction, so SET LOCAL would be a no-op.
--   psql -1 -v ON_ERROR_STOP=1 -f supabase/migrations/20261018153000_core_account_roles.sql
-- There is no separate BEGIN/COMMIT in this file.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Expected existing objects (this file does not create them):
--   core.accounts(illicit_id uuid primary key, created_at timestamptz, status text, is_staff boolean)
--   core.product_accounts(illicit_id uuid, product text, product_account_id text)
-- Live product_accounts.product is one of:
--   omerta, atlantis, codcity, gknuckle, cs2, vandambash, vandamebash.
-- mobs2r currently has only an omerta row (76561199041513241). has_role for any
-- other product returns false for that account until a mapping exists.
-- Callers that know the Steam ID, including GET /api/private/access-role/:steamid64,
-- resolve with product 'omerta'.
-- has_role only reads product_accounts. It never inserts a mapping.
--
-- trust_desk does not exist yet. The grant loop below skips missing roles.
-- Re-run the GRANT for trust_desk after that role is created:
--   GRANT EXECUTE ON FUNCTION core.has_role(text, text, text) TO trust_desk;

CREATE TABLE IF NOT EXISTS core.account_roles (
  illicit_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'moderator')),
  product text,
  granted_by uuid,
  granted_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE core.account_roles DROP CONSTRAINT IF EXISTS account_roles_illicit_id_fkey;
ALTER TABLE core.account_roles
  ADD CONSTRAINT account_roles_illicit_id_fkey
  FOREIGN KEY (illicit_id) REFERENCES core.accounts(illicit_id) ON DELETE CASCADE;

ALTER TABLE core.account_roles DROP CONSTRAINT IF EXISTS account_roles_product_check;
ALTER TABLE core.account_roles
  ADD CONSTRAINT account_roles_product_check
  CHECK (product IS NULL OR product IN (
    'omerta', 'atlantis', 'codcity', 'gknuckle', 'cs2', 'vandambash', 'vandamebash'
  ));

-- Null product means every product. COALESCE makes that a real unique key.
CREATE UNIQUE INDEX IF NOT EXISTS account_roles_identity_role_product_key
  ON core.account_roles (illicit_id, role, (COALESCE(product, '*')));

ALTER TABLE core.account_roles ENABLE ROW LEVEL SECURITY;

-- Non-owners match no rows and cannot write. The table owner bypasses RLS and
-- is the only writer. App roles call core.has_role instead of reading the table.
DROP POLICY IF EXISTS account_roles_owner_only ON core.account_roles;
CREATE POLICY account_roles_owner_only ON core.account_roles
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

REVOKE ALL ON TABLE core.account_roles FROM PUBLIC;

ALTER TABLE core.account_roles OWNER TO postgres;

-- Truncate, trigger, and references stay with the table owner. PUBLIC is not
-- a role, so it is revoked here; every other role is revoked in the DO block.
REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE core.account_roles FROM PUBLIC;

CREATE OR REPLACE FUNCTION core.has_role(p_product text, p_account_id text, p_role text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, pg_temp
AS $$
DECLARE
  illicit uuid;
BEGIN
  IF p_account_id IS NULL OR btrim(p_account_id) = '' THEN
    RETURN false;
  END IF;
  -- NULL NOT IN (...) is NULL, so a missing role must be rejected on its own.
  IF p_role IS NULL OR p_role NOT IN ('owner', 'admin', 'moderator') THEN
    RETURN false;
  END IF;

  -- Lookup only. A missing product account is not a role and is not created here.
  -- The primary key is (product, product_account_id); linked_at keeps one row
  -- if that key ever changes.
  SELECT pa.illicit_id
    INTO illicit
  FROM core.product_accounts pa
  WHERE pa.product = p_product
    AND pa.product_account_id = p_account_id
  ORDER BY pa.linked_at
  LIMIT 1;

  IF illicit IS NULL THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM core.account_roles ar
    WHERE ar.illicit_id = illicit
      AND (ar.product IS NULL OR ar.product = p_product)
      AND (
        ar.role = 'owner'
        OR ar.role = p_role
        OR (p_role = 'moderator' AND ar.role = 'admin')
      )
  ) THEN
    RETURN true;
  END IF;

  -- Existing staff flags are admins, never owners. The accounts key is illicit_id.
  IF p_role IN ('admin', 'moderator') AND EXISTS (
    SELECT 1
    FROM core.accounts a
    WHERE a.illicit_id = illicit
      AND a.is_staff IS TRUE
  ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION core.has_role(text, text, text) FROM PUBLIC;

ALTER FUNCTION core.has_role(text, text, text) OWNER TO postgres;

DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target) THEN
      EXECUTE format('REVOKE ALL ON TABLE core.account_roles FROM %I', target);
      EXECUTE format('REVOKE ALL ON FUNCTION core.has_role(text, text, text) FROM %I', target);
    END IF;
  END LOOP;
  -- trust_desk is absent on iLL001 today; this loop skips it until the role exists.
  -- Re-grant EXECUTE to trust_desk once that role is created.
  FOREACH target IN ARRAY ARRAY[
    'omerta_app', 'codcity_app', 'gknuckle_app', 'core_api',
    'mushrum_reader', 'trust_checker', 'trust_desk'
  ]
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION core.has_role(text, text, text) TO %I', target);
    END IF;
  END LOOP;

  -- core.resolve_account(text, text) and
  -- core.link_external_id(uuid, text, text, text) are SECURITY DEFINER, owned
  -- by postgres, and insert with ON CONFLICT DO NOTHING. core_api needs no
  -- direct write on the identity tables. INSERT on product_accounts or
  -- external_ids could point a Steam ID at the owner's illicit_id, and INSERT
  -- on accounts could set is_staff. Either missing function aborts before the
  -- revoke, so core_api is not left without a write path.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'core_api') THEN
    IF to_regprocedure('core.resolve_account(text, text)') IS NULL THEN
      RAISE EXCEPTION 'core.resolve_account(text, text) is missing; refusing to revoke core_api writes';
    END IF;
    IF to_regprocedure('core.link_external_id(uuid, text, text, text)') IS NULL THEN
      RAISE EXCEPTION 'core.link_external_id(uuid, text, text, text) is missing; refusing to revoke core_api writes';
    END IF;
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE core.accounts, core.product_accounts, core.external_ids FROM core_api';
    EXECUTE 'GRANT SELECT ON TABLE core.accounts, core.product_accounts, core.external_ids TO core_api';
    EXECUTE 'GRANT UPDATE (status) ON TABLE core.accounts TO core_api';
    EXECUTE 'GRANT EXECUTE ON FUNCTION core.resolve_account(text, text) TO core_api';
    EXECUTE 'GRANT EXECUTE ON FUNCTION core.link_external_id(uuid, text, text, text) TO core_api';
  END IF;

  FOR target IN
    SELECT rolname
    FROM pg_roles
    WHERE rolname <> 'postgres'
      AND left(rolname, 3) <> 'pg_'
  LOOP
    EXECUTE format(
      'REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE core.account_roles FROM %I',
      target
    );
  END LOOP;
END;
$$;

-- mobs2r. Omerta account 76561199041513241, uid 1. Product NULL means owner of
-- every product. The live mapping is only omerta/76561199041513241 and is not
-- created here.
INSERT INTO core.account_roles (illicit_id, role, product, granted_by, granted_at)
VALUES ('b306bd00-43e4-46a2-a6b2-919b192f6145', 'owner', NULL, NULL, now())
ON CONFLICT (illicit_id, role, (COALESCE(product, '*'))) DO NOTHING;
