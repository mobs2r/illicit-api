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

-- Zombies, co-op, and no-winner matches report result 'completed'.
ALTER TABLE public.codcity_matches DROP CONSTRAINT IF EXISTS codcity_matches_result_check;
ALTER TABLE public.codcity_matches
  ADD CONSTRAINT codcity_matches_result_check
  CHECK (result IN ('win', 'loss', 'draw', 'abandoned', 'completed'));

-- One row per ban event. A null duration is permanent. Idempotent on event_id.
-- scope 'all' covers every Cod.City server. It is not a core.global_bans row.
-- duration_seconds null is permanent. Anything else is at most 365 days.
CREATE TABLE IF NOT EXISTS public.codcity_bans (
  event_id uuid PRIMARY KEY,
  actor_account_id text REFERENCES public.players(steam_id) ON DELETE SET NULL,
  actor_illicit_id uuid,
  target_account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  server text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('server', 'all')),
  reason_id text NOT NULL CHECK (reason_id ~ '^[a-z_]{1,40}$'),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 160),
  duration_seconds integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz
);

ALTER TABLE public.codcity_bans
  ADD COLUMN IF NOT EXISTS actor_illicit_id uuid;

ALTER TABLE public.codcity_bans DROP CONSTRAINT IF EXISTS codcity_bans_duration_seconds_check;
ALTER TABLE public.codcity_bans
  ADD CONSTRAINT codcity_bans_duration_seconds_check
  CHECK (duration_seconds IS NULL OR (duration_seconds >= 1 AND duration_seconds <= 31536000));

CREATE INDEX IF NOT EXISTS codcity_bans_target_active
  ON public.codcity_bans (target_account_id, scope, server, expires_at);

-- Idempotency for POST /audit. core.audit_log has no event_id key.
-- Account ids are not foreign keys so a deleted account does not erase the event.
CREATE TABLE IF NOT EXISTS public.codcity_audit_events (
  event_id uuid PRIMARY KEY,
  actor_account_id text,
  target_account_id text,
  action text NOT NULL,
  target text NOT NULL,
  server text NOT NULL,
  result text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.codcity_audit_events DROP CONSTRAINT IF EXISTS codcity_audit_events_action_check;
ALTER TABLE public.codcity_audit_events
  ADD CONSTRAINT codcity_audit_events_action_check
  CHECK (char_length(action) BETWEEN 1 AND 200);

ALTER TABLE public.codcity_audit_events DROP CONSTRAINT IF EXISTS codcity_audit_events_action_value_check;
ALTER TABLE public.codcity_audit_events
  ADD CONSTRAINT codcity_audit_events_action_value_check
  CHECK (action IN ('players', 'kick', 'ban', 'end', 'announce'));

ALTER TABLE public.codcity_audit_events DROP CONSTRAINT IF EXISTS codcity_audit_events_target_check;
ALTER TABLE public.codcity_audit_events
  ADD CONSTRAINT codcity_audit_events_target_check
  CHECK (char_length(target) <= 200);

ALTER TABLE public.codcity_audit_events DROP CONSTRAINT IF EXISTS codcity_audit_events_server_check;
ALTER TABLE public.codcity_audit_events
  ADD CONSTRAINT codcity_audit_events_server_check
  CHECK (char_length(server) <= 32);

ALTER TABLE public.codcity_audit_events DROP CONSTRAINT IF EXISTS codcity_audit_events_result_check;
ALTER TABLE public.codcity_audit_events
  ADD CONSTRAINT codcity_audit_events_result_check
  CHECK (char_length(result) BETWEEN 1 AND 100);

ALTER TABLE public.codcity_audit_events DROP CONSTRAINT IF EXISTS codcity_audit_events_result_value_check;
ALTER TABLE public.codcity_audit_events
  ADD CONSTRAINT codcity_audit_events_result_value_check
  CHECK (result IN ('ok', 'refused', 'denied'));

ALTER TABLE public.codcity_match_report_nonces OWNER TO postgres;
ALTER TABLE public.codcity_bans OWNER TO postgres;
ALTER TABLE public.codcity_audit_events OWNER TO postgres;

ALTER TABLE public.codcity_match_report_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.codcity_match_report_nonces FORCE ROW LEVEL SECURITY;
ALTER TABLE public.codcity_bans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.codcity_bans FORCE ROW LEVEL SECURITY;
ALTER TABLE public.codcity_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.codcity_audit_events FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.codcity_match_report_nonces FROM PUBLIC;
REVOKE ALL ON TABLE public.codcity_bans FROM PUBLIC;
REVOKE ALL ON TABLE public.codcity_audit_events FROM PUBLIC;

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

DROP POLICY IF EXISTS codcity_audit_events_app ON public.codcity_audit_events;
CREATE POLICY codcity_audit_events_app ON public.codcity_audit_events
  FOR ALL
  TO omerta_app
  USING (true)
  WITH CHECK (true);

REVOKE ALL ON TABLE public.codcity_match_report_nonces FROM PUBLIC, omerta_app;
REVOKE ALL ON TABLE public.codcity_bans FROM PUBLIC, omerta_app;
REVOKE ALL ON TABLE public.codcity_audit_events FROM PUBLIC, omerta_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.codcity_match_report_nonces TO omerta_app;
GRANT SELECT, INSERT, DELETE ON TABLE public.codcity_bans TO omerta_app;
GRANT SELECT, INSERT ON TABLE public.codcity_audit_events TO omerta_app;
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
      EXECUTE format('REVOKE ALL ON TABLE public.codcity_audit_events FROM %I', target);
      EXECUTE format('REVOKE ALL ON FUNCTION public.codcity_purge_match_report_nonces() FROM %I', target);
    END IF;
  END LOOP;
END
$$;
