-- Active Illicit id for a product account. Idempotent. Apply with the postgres owner.
-- Omerta does not run this file at boot.
-- Apply only inside one transaction. The current Supabase CLI does not wrap migrations in a transaction, so SET LOCAL would be a no-op.
--   psql -1 -v ON_ERROR_STOP=1 -f supabase/migrations/20261018200500_core_active_illicit_id.sql
-- There is no separate BEGIN/COMMIT in this file.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Expected existing objects (this file does not create them):
--   core.accounts(illicit_id uuid primary key, status text, ...)
--   core.product_accounts(illicit_id uuid, product text, product_account_id text, linked_at timestamptz)
-- Live core.accounts.status is active, suspended, or deleted.
-- omerta_app cannot read core.accounts. This function is the read path.
-- The product is pinned to omerta. gknuckle and every other product return null.

CREATE OR REPLACE FUNCTION core.active_illicit_id(p_product text, p_account_id text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pa.illicit_id
  FROM core.product_accounts pa
  JOIN core.accounts a ON a.illicit_id = pa.illicit_id
  WHERE p_product = 'omerta'
    AND pa.product = 'omerta'
    AND pa.product_account_id = p_account_id
    AND a.status = 'active'
  ORDER BY pa.linked_at
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION core.active_illicit_id(text, text) FROM PUBLIC;

ALTER FUNCTION core.active_illicit_id(text, text) OWNER TO postgres;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    CREATE ROLE omerta_app NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

GRANT EXECUTE ON FUNCTION core.active_illicit_id(text, text) TO omerta_app;

DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION core.active_illicit_id(text, text) FROM %I', target);
    END IF;
  END LOOP;
END
$$;
