SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Counter-Strike: Source and Counter-Strike 1.6 Locked Launch.
-- Applied by Supabase, not by prepareAuthSchema. The API role is omerta_app:
-- it has no BYPASSRLS, so every new table has an explicit policy for that role.

CREATE SCHEMA IF NOT EXISTS chasterstrike;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    CREATE ROLE omerta_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

REVOKE ALL ON SCHEMA chasterstrike FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA chasterstrike TO omerta_app;

CREATE TABLE IF NOT EXISTS chasterstrike.locked_launch_servers (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  game_id text NOT NULL CHECK (game_id IN ('css', 'cs16')),
  label text NOT NULL DEFAULT '' CHECK (char_length(label) <= 80),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  verified boolean NOT NULL DEFAULT false,
  verified_by text,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((verified = true AND verified_at IS NOT NULL) OR (verified = false AND verified_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_ll_servers_account
  ON chasterstrike.locked_launch_servers(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS chasterstrike.locked_launch_rules (
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  game_id text NOT NULL CHECK (game_id IN ('css', 'cs16')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, game_id)
);

CREATE TABLE IF NOT EXISTS chasterstrike.locked_launch_optins (
  session_id text PRIMARY KEY REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE,
  server_id text NOT NULL REFERENCES chasterstrike.locked_launch_servers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_locked_launch_optins_server
  ON chasterstrike.locked_launch_optins(server_id);

CREATE TABLE IF NOT EXISTS chasterstrike.locked_launch_judgements (
  id text PRIMARY KEY,
  session_id text NOT NULL REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE,
  event_key text NOT NULL CHECK (char_length(event_key) <= 128),
  game_id text NOT NULL CHECK (game_id IN ('css', 'cs16')),
  steam_id text NOT NULL CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  kind text NOT NULL CHECK (kind IN ('penalty', 'relief', 'record')),
  seconds integer NOT NULL CHECK (seconds BETWEEN -86400 AND 86400),
  disposition text NOT NULL CHECK (disposition IN ('recorded', 'pending_apply', 'pending_approval', 'applying', 'applied', 'apply_failed', 'apply_unknown', 'rejected')),
  server_id text REFERENCES chasterstrike.locked_launch_servers(id) ON DELETE SET NULL,
  server_verified boolean NOT NULL DEFAULT false,
  keyholder_chaster_id text CHECK (keyholder_chaster_id IS NULL OR char_length(keyholder_chaster_id) BETWEEN 1 AND 160),
  label text NOT NULL DEFAULT '' CHECK (char_length(label) <= 80),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  action_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  UNIQUE (session_id, event_key),
  CHECK (
    (kind = 'penalty' AND seconds > 0)
    OR (kind = 'relief' AND seconds < 0)
    OR (kind = 'record' AND seconds = 0)
  )
);
CREATE INDEX IF NOT EXISTS idx_locked_launch_judgements_pending
  ON chasterstrike.locked_launch_judgements(session_id, created_at DESC)
  WHERE disposition = 'pending_approval';
CREATE INDEX IF NOT EXISTS idx_ll_judgements_server
  ON chasterstrike.locked_launch_judgements(server_id);
CREATE INDEX IF NOT EXISTS idx_ll_judgements_applying
  ON chasterstrike.locked_launch_judgements(decided_at)
  WHERE disposition = 'applying';

CREATE INDEX IF NOT EXISTS idx_locked_launch_sessions_bridge_token
  ON public.locked_launch_sessions(bridge_token_hash)
  WHERE bridge_token_hash IS NOT NULL;

ALTER TABLE public.locked_launch_sessions
  ADD COLUMN IF NOT EXISTS classic_rules jsonb,
  ADD COLUMN IF NOT EXISTS classic_keyholder_id text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'locked_launch_sessions_classic_rules_object'
  ) THEN
    ALTER TABLE public.locked_launch_sessions
      ADD CONSTRAINT locked_launch_sessions_classic_rules_object
      CHECK (classic_rules IS NULL OR pg_catalog.jsonb_typeof(classic_rules) = 'object');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'locked_launch_sessions_classic_keyholder_len'
  ) THEN
    ALTER TABLE public.locked_launch_sessions
      ADD CONSTRAINT locked_launch_sessions_classic_keyholder_len
      CHECK (classic_keyholder_id IS NULL OR char_length(classic_keyholder_id) BETWEEN 1 AND 160);
  END IF;
END $$;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'locked_launch_servers',
    'locked_launch_rules',
    'locked_launch_optins',
    'locked_launch_judgements'
  ]
  LOOP
    EXECUTE format('ALTER TABLE chasterstrike.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE chasterstrike.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON chasterstrike.%I FROM PUBLIC, anon, authenticated', table_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON chasterstrike.%I TO omerta_app', table_name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON chasterstrike.%I', table_name || '_app', table_name);
    EXECUTE format('DROP POLICY IF EXISTS omerta_app_all ON chasterstrike.%I', table_name);
    EXECUTE format(
      'CREATE POLICY omerta_app_all ON chasterstrike.%I FOR ALL TO omerta_app USING (true) WITH CHECK (true)',
      table_name
    );
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION chasterstrike.limit_locked_launch_servers()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('classic-cs-servers:' || NEW.account_id, 0));
  IF (
    SELECT COUNT(*) FROM chasterstrike.locked_launch_servers WHERE account_id = NEW.account_id
  ) >= 5 THEN
    RAISE EXCEPTION 'classic counter-strike server cap' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS locked_launch_servers_cap ON chasterstrike.locked_launch_servers;
CREATE TRIGGER locked_launch_servers_cap
  BEFORE INSERT ON chasterstrike.locked_launch_servers
  FOR EACH ROW
  EXECUTE FUNCTION chasterstrike.limit_locked_launch_servers();

REVOKE ALL ON FUNCTION chasterstrike.limit_locked_launch_servers() FROM PUBLIC, anon, authenticated;
