-- Core account roles. Idempotent. Apply with an owner role; Omerta does not run this at boot.
--
-- Expected existing objects (this file does not create them):
--   core.accounts(id uuid primary key, is_staff boolean)
--   core.product_accounts(illicit_id uuid, product text, product_account_id text)
-- has_role only reads product_accounts. It never inserts a mapping.

CREATE TABLE IF NOT EXISTS core.account_roles (
  illicit_id uuid NOT NULL REFERENCES core.accounts,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'moderator')),
  product text CHECK (product IS NULL OR (product <> '*' AND product ~ '^[a-z][a-z0-9_]{0,31}$')),
  granted_by uuid,
  granted_at timestamptz NOT NULL DEFAULT now()
);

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
  IF p_role NOT IN ('owner', 'admin', 'moderator') THEN
    RETURN false;
  END IF;

  -- Lookup only. A missing product account is not a role and is not created here.
  SELECT pa.illicit_id
    INTO illicit
  FROM core.product_accounts pa
  WHERE pa.product = p_product
    AND pa.product_account_id = p_account_id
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

  -- Existing staff flags are admins, never owners.
  IF p_role IN ('admin', 'moderator') AND EXISTS (
    SELECT 1
    FROM core.accounts a
    WHERE a.id = illicit
      AND a.is_staff IS TRUE
  ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION core.has_role(text, text, text) FROM PUBLIC;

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
  FOREACH target IN ARRAY ARRAY[
    'omerta_app', 'codcity_app', 'gknuckle_app', 'core_api',
    'mushrum_reader', 'trust_checker', 'trust_desk'
  ]
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION core.has_role(text, text, text) TO %I', target);
    END IF;
  END LOOP;
END;
$$;

-- mobs2r. Omerta account 76561199041513241, uid 1. Product mapping is not created here.
INSERT INTO core.account_roles (illicit_id, role, product, granted_by, granted_at)
VALUES ('b306bd00-43e4-46a2-a6b2-919b192f6145', 'owner', NULL, NULL, now())
ON CONFLICT (illicit_id, role, (COALESCE(product, '*'))) DO NOTHING;
