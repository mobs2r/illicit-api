SET LOCAL lock_timeout = '3s';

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

GRANT USAGE ON SCHEMA chasterstrike TO omerta_app;

CREATE TABLE IF NOT EXISTS chasterstrike.locked_launch_servers (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  game_id text NOT NULL CHECK (game_id IN ('css', 'cs16')),
  label text NOT NULL DEFAULT '',
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  verified boolean NOT NULL DEFAULT false,
  verified_by text,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_locked_launch_servers_account
  ON chasterstrike.locked_launch_servers(account_id);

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
  event_key text NOT NULL,
  game_id text NOT NULL CHECK (game_id IN ('css', 'cs16')),
  steam_id text NOT NULL CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  kind text NOT NULL CHECK (kind IN ('penalty', 'relief', 'record')),
  seconds integer NOT NULL,
  disposition text NOT NULL CHECK (disposition IN ('recorded', 'pending_apply', 'pending_approval', 'applied', 'apply_failed', 'rejected')),
  server_id text REFERENCES chasterstrike.locked_launch_servers(id) ON DELETE SET NULL,
  server_verified boolean NOT NULL DEFAULT false,
  label text NOT NULL DEFAULT '',
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  action_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  UNIQUE (session_id, event_key)
);
CREATE INDEX IF NOT EXISTS idx_locked_launch_judgements_pending
  ON chasterstrike.locked_launch_judgements(session_id, created_at DESC)
  WHERE disposition = 'pending_approval';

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
    EXECUTE format(
      'CREATE POLICY %I ON chasterstrike.%I FOR ALL TO omerta_app USING (true) WITH CHECK (true)',
      table_name || '_app',
      table_name
    );
  END LOOP;
END $$;
