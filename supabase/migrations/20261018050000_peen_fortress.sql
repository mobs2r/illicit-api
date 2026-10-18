SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Peen Fortress tables live in the chasterstrike schema so they can move with
-- the lock code. The app role has no BYPASSRLS, so each table has an explicit
-- policy. anon and authenticated stay revoked and have no policy.
CREATE SCHEMA IF NOT EXISTS chasterstrike;
REVOKE ALL ON SCHEMA chasterstrike FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS chasterstrike.peen_fortress_rules (
  account_id text PRIMARY KEY REFERENCES public.players(steam_id) ON DELETE CASCADE,
  config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE chasterstrike.peen_fortress_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.peen_fortress_rules FORCE ROW LEVEL SECURITY;
REVOKE ALL ON chasterstrike.peen_fortress_rules FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS chasterstrike.peen_fortress_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  steam_id text NOT NULL CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  source text NOT NULL CHECK (source IN ('logs_tf', 'demos_tf', 'upload', 'bridge')),
  external_id text NOT NULL,
  map_name text,
  played_at timestamptz,
  demo_sha256 text,
  stats jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(stats) = 'object'),
  plan jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(plan) = 'object'),
  action_status text NOT NULL DEFAULT 'pending' CHECK (action_status IN ('pending', 'awaiting_parse', 'awaiting_approval', 'applying', 'applied', 'partial', 'failed', 'apply_failed', 'apply_unknown', 'skipped')),
  keyholder_chaster_id text,
  applied_actions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(applied_actions) = 'array'),
  action_error text,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  UNIQUE (account_id, source, external_id)
);
ALTER TABLE chasterstrike.peen_fortress_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.peen_fortress_matches FORCE ROW LEVEL SECURITY;
REVOKE ALL ON chasterstrike.peen_fortress_matches FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS peen_fortress_matches_session ON chasterstrike.peen_fortress_matches(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS peen_fortress_matches_account ON chasterstrike.peen_fortress_matches(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS chasterstrike.peen_fortress_cursors (
  steam_id text PRIMARY KEY CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  last_log_id bigint NOT NULL DEFAULT 0,
  last_demo_id bigint NOT NULL DEFAULT 0,
  last_polled_at timestamptz
);
ALTER TABLE chasterstrike.peen_fortress_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.peen_fortress_cursors FORCE ROW LEVEL SECURITY;
REVOKE ALL ON chasterstrike.peen_fortress_cursors FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS chasterstrike.peen_fortress_bridge_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_event_id bigint NOT NULL UNIQUE,
  session_id text NOT NULL REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE,
  ignored boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE chasterstrike.peen_fortress_bridge_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.peen_fortress_bridge_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON chasterstrike.peen_fortress_bridge_events FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS peen_fortress_bridge_events_session ON chasterstrike.peen_fortress_bridge_events(session_id);

CREATE TABLE IF NOT EXISTS chasterstrike.peen_fortress_session_rules (
  session_id text PRIMARY KEY REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE,
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  keyholder_chaster_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT peen_fortress_session_rules_keyholder_len CHECK (keyholder_chaster_id IS NULL OR char_length(keyholder_chaster_id) BETWEEN 1 AND 160)
);
ALTER TABLE chasterstrike.peen_fortress_session_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.peen_fortress_session_rules FORCE ROW LEVEL SECURITY;
REVOKE ALL ON chasterstrike.peen_fortress_session_rules FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS chasterstrike.peen_fortress_verified_sources (
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('logs_tf', 'demos_tf', 'bridge')),
  verified_by text NOT NULL,
  verified boolean NOT NULL DEFAULT true,
  verified_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, source)
);
ALTER TABLE chasterstrike.peen_fortress_verified_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.peen_fortress_verified_sources FORCE ROW LEVEL SECURITY;
REVOKE ALL ON chasterstrike.peen_fortress_verified_sources FROM PUBLIC, anon, authenticated;

-- The login role may already exist when the app-role migration has run.
-- Create a NOLOGIN placeholder otherwise so these policies have a target.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    CREATE ROLE omerta_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA chasterstrike TO omerta_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  chasterstrike.peen_fortress_rules,
  chasterstrike.peen_fortress_matches,
  chasterstrike.peen_fortress_cursors,
  chasterstrike.peen_fortress_bridge_events,
  chasterstrike.peen_fortress_session_rules,
  chasterstrike.peen_fortress_verified_sources
TO omerta_app;

DROP POLICY IF EXISTS omerta_app_all ON chasterstrike.peen_fortress_rules;
CREATE POLICY omerta_app_all ON chasterstrike.peen_fortress_rules
  FOR ALL TO omerta_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS omerta_app_all ON chasterstrike.peen_fortress_matches;
CREATE POLICY omerta_app_all ON chasterstrike.peen_fortress_matches
  FOR ALL TO omerta_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS omerta_app_all ON chasterstrike.peen_fortress_cursors;
CREATE POLICY omerta_app_all ON chasterstrike.peen_fortress_cursors
  FOR ALL TO omerta_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS omerta_app_all ON chasterstrike.peen_fortress_bridge_events;
CREATE POLICY omerta_app_all ON chasterstrike.peen_fortress_bridge_events
  FOR ALL TO omerta_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS omerta_app_all ON chasterstrike.peen_fortress_session_rules;
CREATE POLICY omerta_app_all ON chasterstrike.peen_fortress_session_rules
  FOR ALL TO omerta_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS omerta_app_all ON chasterstrike.peen_fortress_verified_sources;
CREATE POLICY omerta_app_all ON chasterstrike.peen_fortress_verified_sources
  FOR ALL TO omerta_app USING (true) WITH CHECK (true);
