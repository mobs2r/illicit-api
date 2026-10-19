-- Garry's Lock rules, opt-in, and consequences.
-- Apply this file with the database owner. Do not add it to API boot or support/start-up.sql.
-- Apply only inside one transaction. The current Supabase CLI does not wrap migrations in a transaction, so SET LOCAL would be a no-op.
--   psql -1 -v ON_ERROR_STOP=1 -f supabase/migrations/20261018052000_garrys_lock_rules.sql
-- There is no separate BEGIN/COMMIT in this file.
-- The chasterstrike schema holds Chaster objects that will move to the locklink repo.
-- omerta_app is created here when it is missing: NOLOGIN and no BYPASSRLS.
-- Row level security is forced. Re-running this file replaces the omerta_app policies.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE SCHEMA IF NOT EXISTS chasterstrike;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    CREATE ROLE omerta_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

REVOKE ALL ON SCHEMA chasterstrike FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA chasterstrike TO omerta_app;

CREATE TABLE IF NOT EXISTS chasterstrike.garrys_lock_participants (
  session_id text NOT NULL,
  steam_id text NOT NULL CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  opted_in boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, steam_id)
);

CREATE TABLE IF NOT EXISTS chasterstrike.garrys_lock_rules (
  session_id text PRIMARY KEY,
  rules jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(rules) = 'array'),
  snapshot jsonb,
  keyholder_chaster_id text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chasterstrike.garrys_lock_account_rules (
  account_id text NOT NULL,
  game_id text NOT NULL DEFAULT 'gmod' CHECK (game_id = 'gmod'),
  rules jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(rules) = 'array'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, game_id)
);

CREATE TABLE IF NOT EXISTS chasterstrike.garrys_lock_events (
  id bigserial PRIMARY KEY,
  session_id text NOT NULL,
  client_event_id text NOT NULL CHECK (client_event_id ~ '^[A-Za-z0-9_-]{8,80}$'),
  event_name text NOT NULL CHECK (char_length(event_name) BETWEEN 1 AND 60),
  steam_id text CHECK (steam_id IS NULL OR steam_id ~ '^7656119[0-9]{10}$'),
  gamemode text NOT NULL DEFAULT '' CHECK (char_length(gamemode) <= 32),
  variant text NOT NULL DEFAULT '' CHECK (char_length(variant) <= 32),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, client_event_id)
);

CREATE TABLE IF NOT EXISTS chasterstrike.garrys_lock_consequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL,
  event_id bigint,
  rule_id text NOT NULL CHECK (rule_id ~ '^[A-Za-z0-9_-]{1,40}$'),
  action text NOT NULL CHECK (action IN ('add_time', 'remove_time')),
  minutes integer NOT NULL CHECK (minutes > 0 AND minutes <= 1440),
  seconds integer NOT NULL CHECK (seconds > 0 AND seconds <= 86400),
  status text NOT NULL CHECK (status IN ('pending_approval', 'applying', 'applied', 'failed', 'apply_unknown', 'skipped', 'rejected')),
  reason text CHECK (reason IS NULL OR char_length(reason) <= 180),
  steam_id text CHECK (steam_id IS NULL OR steam_id ~ '^7656119[0-9]{10}$'),
  decided_by text CHECK (decided_by IS NULL OR char_length(decided_by) <= 80),
  decided_at timestamptz,
  keyholder_chaster_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, event_id, rule_id)
);

CREATE TABLE IF NOT EXISTS chasterstrike.garrys_lock_servers (
  server_key text PRIMARY KEY CHECK (server_key ~ '^[A-Za-z0-9_-]{8,64}$'),
  account_id text NOT NULL,
  secret_hash text NOT NULL UNIQUE CHECK (secret_hash ~ '^[a-f0-9]{64}$'),
  verified boolean NOT NULL DEFAULT false,
  hostname text CHECK (hostname IS NULL OR char_length(hostname) <= 80),
  last_seen timestamptz,
  verified_by text CHECK (verified_by IS NULL OR char_length(verified_by) <= 80),
  verified_at timestamptz,
  CHECK ((verified = true AND verified_at IS NOT NULL) OR (verified = false AND verified_at IS NULL))
);
CREATE INDEX IF NOT EXISTS garrys_lock_servers_account
  ON chasterstrike.garrys_lock_servers (account_id);

-- Leading session_id columns (primary keys and these indexes) cover the session foreign keys.
-- rule_id and event_id are not leading columns, so cascade and rule lookups need their own indexes.
CREATE INDEX IF NOT EXISTS garrys_lock_events_session
  ON chasterstrike.garrys_lock_events (session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS garrys_lock_consequences_session_recent
  ON chasterstrike.garrys_lock_consequences (session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS garrys_lock_consequences_rule_id
  ON chasterstrike.garrys_lock_consequences (rule_id);
CREATE INDEX IF NOT EXISTS garrys_lock_consequences_event_id
  ON chasterstrike.garrys_lock_consequences (event_id);
CREATE INDEX IF NOT EXISTS garrys_lock_consequences_rule_recent
  ON chasterstrike.garrys_lock_consequences (session_id, rule_id, created_at DESC);
CREATE INDEX IF NOT EXISTS garrys_lock_consequences_applying
  ON chasterstrike.garrys_lock_consequences(updated_at) WHERE status='applying';

ALTER TABLE chasterstrike.garrys_lock_consequences
  ADD COLUMN IF NOT EXISTS keyholder_chaster_id text;

ALTER TABLE chasterstrike.garrys_lock_rules
  ADD COLUMN IF NOT EXISTS snapshot jsonb;

ALTER TABLE chasterstrike.garrys_lock_rules
  ADD COLUMN IF NOT EXISTS keyholder_chaster_id text;

CREATE INDEX IF NOT EXISTS garrys_lock_rules_keyholder
  ON chasterstrike.garrys_lock_rules (keyholder_chaster_id)
  WHERE keyholder_chaster_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.conname = 'garrys_lock_rules_snapshot_check' AND n.nspname = 'chasterstrike'
  ) THEN
    ALTER TABLE chasterstrike.garrys_lock_rules
      ADD CONSTRAINT garrys_lock_rules_snapshot_check
      CHECK (snapshot IS NULL OR jsonb_typeof(snapshot) = 'array');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.conname = 'garrys_lock_rules_keyholder_chaster_id_check' AND n.nspname = 'chasterstrike'
  ) THEN
    ALTER TABLE chasterstrike.garrys_lock_rules
      ADD CONSTRAINT garrys_lock_rules_keyholder_chaster_id_check
      CHECK (keyholder_chaster_id IS NULL OR char_length(keyholder_chaster_id) BETWEEN 1 AND 160);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.conname = 'garrys_lock_consequences_event_fk' AND n.nspname = 'chasterstrike'
  ) THEN
    ALTER TABLE chasterstrike.garrys_lock_consequences
      ADD CONSTRAINT garrys_lock_consequences_event_fk
      FOREIGN KEY (event_id) REFERENCES chasterstrike.garrys_lock_events(id) ON DELETE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.locked_launch_sessions') IS NULL THEN
    RAISE EXCEPTION 'public.locked_launch_sessions is required before Garry''s Lock foreign keys';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.conname = 'garrys_lock_participants_session_fk' AND n.nspname = 'chasterstrike'
  ) THEN
    ALTER TABLE chasterstrike.garrys_lock_participants
      ADD CONSTRAINT garrys_lock_participants_session_fk
      FOREIGN KEY (session_id) REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.conname = 'garrys_lock_rules_session_fk' AND n.nspname = 'chasterstrike'
  ) THEN
    ALTER TABLE chasterstrike.garrys_lock_rules
      ADD CONSTRAINT garrys_lock_rules_session_fk
      FOREIGN KEY (session_id) REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.conname = 'garrys_lock_events_session_fk' AND n.nspname = 'chasterstrike'
  ) THEN
    ALTER TABLE chasterstrike.garrys_lock_events
      ADD CONSTRAINT garrys_lock_events_session_fk
      FOREIGN KEY (session_id) REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.conname = 'garrys_lock_consequences_session_fk' AND n.nspname = 'chasterstrike'
  ) THEN
    ALTER TABLE chasterstrike.garrys_lock_consequences
      ADD CONSTRAINT garrys_lock_consequences_session_fk
      FOREIGN KEY (session_id) REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'locked_launch_sessions' AND column_name = 'bridge_token_hash'
  ) THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_locked_launch_sessions_bridge_token ON public.locked_launch_sessions(bridge_token_hash) WHERE bridge_token_hash IS NOT NULL';
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.players') IS NULL THEN
    RAISE EXCEPTION 'public.players is required before Garry''s Lock server owner foreign keys';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.conname = 'garrys_lock_servers_account_fk' AND n.nspname = 'chasterstrike'
  ) THEN
    ALTER TABLE chasterstrike.garrys_lock_servers
      ADD CONSTRAINT garrys_lock_servers_account_fk
      FOREIGN KEY (account_id) REFERENCES public.players(steam_id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.conname = 'garrys_lock_consequences_keyholder_chaster_id_check' AND n.nspname = 'chasterstrike'
  ) THEN
    ALTER TABLE chasterstrike.garrys_lock_consequences
      ADD CONSTRAINT garrys_lock_consequences_keyholder_chaster_id_check
      CHECK (keyholder_chaster_id IS NULL OR char_length(keyholder_chaster_id) BETWEEN 1 AND 160);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.conname = 'garrys_lock_account_rules_account_fk' AND n.nspname = 'chasterstrike'
  ) THEN
    ALTER TABLE chasterstrike.garrys_lock_account_rules
      ADD CONSTRAINT garrys_lock_account_rules_account_fk
      FOREIGN KEY (account_id) REFERENCES public.players(steam_id) ON DELETE CASCADE;
  END IF;
END $$;

ALTER TABLE chasterstrike.garrys_lock_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_account_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_consequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_servers ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_participants FORCE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_rules FORCE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_account_rules FORCE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_events FORCE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_consequences FORCE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_servers FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE chasterstrike.garrys_lock_participants FROM PUBLIC;
REVOKE ALL ON TABLE chasterstrike.garrys_lock_rules FROM PUBLIC;
REVOKE ALL ON TABLE chasterstrike.garrys_lock_account_rules FROM PUBLIC;
REVOKE ALL ON TABLE chasterstrike.garrys_lock_events FROM PUBLIC;
REVOKE ALL ON TABLE chasterstrike.garrys_lock_consequences FROM PUBLIC;
REVOKE ALL ON TABLE chasterstrike.garrys_lock_servers FROM PUBLIC;

DO $$
DECLARE
  role_name text;
  table_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      FOREACH table_name IN ARRAY ARRAY[
        'garrys_lock_participants',
        'garrys_lock_rules',
        'garrys_lock_account_rules',
        'garrys_lock_events',
        'garrys_lock_consequences',
        'garrys_lock_servers'
      ]
      LOOP
        EXECUTE format('REVOKE ALL ON TABLE chasterstrike.%I FROM %I', table_name, role_name);
      END LOOP;
    END IF;
  END LOOP;
END $$;

-- DROP POLICY IF EXISTS makes a second apply replace the policy instead of failing.
-- Only the events id sequence is granted. The other tables use gen_random_uuid().
DO $$
DECLARE
  table_name text;
BEGIN
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    chasterstrike.garrys_lock_participants,
    chasterstrike.garrys_lock_rules,
    chasterstrike.garrys_lock_account_rules,
    chasterstrike.garrys_lock_events,
    chasterstrike.garrys_lock_consequences,
    chasterstrike.garrys_lock_servers
    TO omerta_app';
  EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE chasterstrike.garrys_lock_events_id_seq TO omerta_app';
  FOREACH table_name IN ARRAY ARRAY[
    'garrys_lock_participants',
    'garrys_lock_rules',
    'garrys_lock_account_rules',
    'garrys_lock_events',
    'garrys_lock_consequences',
    'garrys_lock_servers'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS omerta_app_all ON chasterstrike.%I', table_name);
    EXECUTE format(
      'CREATE POLICY omerta_app_all ON chasterstrike.%I FOR ALL TO omerta_app USING (true) WITH CHECK (true)',
      table_name
    );
  END LOOP;
END $$;
