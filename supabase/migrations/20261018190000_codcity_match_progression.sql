-- Cod.City match reports. Idempotent. Apply with the postgres owner.
-- Omerta does not run this file at boot.
-- Apply only inside one transaction. The current Supabase CLI does not wrap migrations in a transaction, so SET LOCAL would be a no-op.
--   psql -1 -v ON_ERROR_STOP=1 -f supabase/migrations/20261018190000_codcity_match_progression.sql
-- There is no separate BEGIN/COMMIT in this file.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- public.codcity_match_awards already exists (20261009070000: account_id, match_id, awarded_at).
-- Do not recreate it. xp is what Omerta awarded; training stays false until a training award exists.
ALTER TABLE public.codcity_match_awards
  ADD COLUMN IF NOT EXISTS xp integer NOT NULL DEFAULT 0;

ALTER TABLE public.codcity_match_awards
  ADD COLUMN IF NOT EXISTS training boolean NOT NULL DEFAULT false;

ALTER TABLE public.codcity_match_awards
  ADD COLUMN IF NOT EXISTS kills integer NOT NULL DEFAULT 0;

ALTER TABLE public.codcity_match_awards
  ADD COLUMN IF NOT EXISTS deaths integer NOT NULL DEFAULT 0;

ALTER TABLE public.codcity_match_awards
  ADD COLUMN IF NOT EXISTS headshots integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS codcity_match_awards_account_awarded
  ON public.codcity_match_awards (account_id, awarded_at);

-- One row per signed report nonce. expires_at is the signed timestamp plus 120 seconds.
-- The award transaction inserts it with ON CONFLICT DO NOTHING; zero rows means replay.
CREATE TABLE IF NOT EXISTS public.codcity_match_report_nonces (
  key_id text NOT NULL,
  nonce text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (key_id, nonce)
);

CREATE INDEX IF NOT EXISTS codcity_match_report_nonces_expires
  ON public.codcity_match_report_nonces (expires_at);

-- A Cod.City ban that is not an Omerta players.banned_at or core.global_bans row.
CREATE TABLE IF NOT EXISTS public.codcity_bans (
  account_id text PRIMARY KEY REFERENCES public.players(steam_id) ON DELETE CASCADE,
  banned_at timestamptz NOT NULL DEFAULT now(),
  banned_by text,
  reason text NOT NULL DEFAULT '',
  lifted_at timestamptz
);

ALTER TABLE public.codcity_match_report_nonces OWNER TO postgres;
ALTER TABLE public.codcity_bans OWNER TO postgres;

ALTER TABLE public.codcity_match_report_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.codcity_match_report_nonces FORCE ROW LEVEL SECURITY;
ALTER TABLE public.codcity_bans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.codcity_bans FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.codcity_match_report_nonces FROM PUBLIC;
REVOKE ALL ON TABLE public.codcity_bans FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    CREATE ROLE omerta_app NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

DROP POLICY IF EXISTS codcity_match_report_nonces_app ON public.codcity_match_report_nonces;
CREATE POLICY codcity_match_report_nonces_app ON public.codcity_match_report_nonces
  FOR ALL
  TO omerta_app
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS codcity_bans_app ON public.codcity_bans;
CREATE POLICY codcity_bans_app ON public.codcity_bans
  FOR ALL
  TO omerta_app
  USING (true)
  WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.codcity_match_report_nonces TO omerta_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.codcity_bans TO omerta_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.codcity_match_awards TO omerta_app;

CREATE OR REPLACE FUNCTION public.codcity_purge_match_report_nonces()
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH removed AS (
    DELETE FROM public.codcity_match_report_nonces
    WHERE expires_at < now()
    RETURNING 1
  )
  SELECT count(*)::bigint FROM removed;
$$;

REVOKE ALL ON FUNCTION public.codcity_purge_match_report_nonces() FROM PUBLIC;

ALTER FUNCTION public.codcity_purge_match_report_nonces() OWNER TO postgres;

GRANT EXECUTE ON FUNCTION public.codcity_purge_match_report_nonces() TO omerta_app;

DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.codcity_match_report_nonces FROM %I', target);
      EXECUTE format('REVOKE ALL ON TABLE public.codcity_bans FROM %I', target);
      EXECUTE format('REVOKE ALL ON FUNCTION public.codcity_purge_match_report_nonces() FROM %I', target);
    END IF;
  END LOOP;
END
$$;
