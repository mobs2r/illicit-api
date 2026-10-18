-- Garry's Lock rules, opt-in, and consequences.
-- Apply this file with Supabase. Do not add it to API boot or support/start-up.sql.
-- The chasterstrike schema holds Chaster objects that will move to the locklink repo.
-- omerta_app has no BYPASSRLS. Policies below are created only when that role exists.
-- If the role is created after this migration, run this file again: every statement is idempotent.
-- Do not FORCE row level security. The current database owner must keep bypassing RLS until the role switch.
-- Supabase runs this file inside a transaction, which is what SET LOCAL applies to.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE SCHEMA IF NOT EXISTS chasterstrike;
REVOKE ALL ON SCHEMA chasterstrike FROM PUBLIC, anon, authenticated;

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
  updated_at timestamptz NOT NULL DEFAULT now()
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
  status text NOT NULL CHECK (status IN ('pending_approval', 'processing', 'applied', 'failed', 'skipped', 'rejected')),
  reason text CHECK (reason IS NULL OR char_length(reason) <= 180),
  steam_id text CHECK (steam_id IS NULL OR steam_id ~ '^7656119[0-9]{10}$'),
  decided_by text CHECK (decided_by IS NULL OR char_length(decided_by) <= 80),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, event_id, rule_id)
);

CREATE TABLE IF NOT EXISTS chasterstrike.garrys_lock_servers (
  server_key text PRIMARY KEY CHECK (server_key ~ '^[A-Za-z0-9_-]{8,64}$'),
  verified boolean NOT NULL DEFAULT false,
  hostname text CHECK (hostname IS NULL OR char_length(hostname) <= 80),
  last_seen timestamptz,
  verified_by text CHECK (verified_by IS NULL OR char_length(verified_by) <= 80),
  verified_at timestamptz
);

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

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'garrys_lock_consequences_event_fk') THEN
    ALTER TABLE chasterstrike.garrys_lock_consequences
      ADD CONSTRAINT garrys_lock_consequences_event_fk
      FOREIGN KEY (event_id) REFERENCES chasterstrike.garrys_lock_events(id) ON DELETE CASCADE;
  END IF;
END $$;

-- Public locked-launch sessions may be absent when Supabase applies this file.
DO $$
BEGIN
  IF to_regclass('public.locked_launch_sessions') IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'garrys_lock_participants_session_fk') THEN
    ALTER TABLE chasterstrike.garrys_lock_participants
      ADD CONSTRAINT garrys_lock_participants_session_fk
      FOREIGN KEY (session_id) REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'garrys_lock_rules_session_fk') THEN
    ALTER TABLE chasterstrike.garrys_lock_rules
      ADD CONSTRAINT garrys_lock_rules_session_fk
      FOREIGN KEY (session_id) REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'garrys_lock_events_session_fk') THEN
    ALTER TABLE chasterstrike.garrys_lock_events
      ADD CONSTRAINT garrys_lock_events_session_fk
      FOREIGN KEY (session_id) REFERENCES public.locked_launch_sessions(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'garrys_lock_consequences_session_fk') THEN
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

ALTER TABLE chasterstrike.garrys_lock_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_consequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike.garrys_lock_servers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE chasterstrike.garrys_lock_participants FROM PUBLIC;
REVOKE ALL ON TABLE chasterstrike.garrys_lock_rules FROM PUBLIC;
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

-- Grants and policies are skipped when omerta_app does not exist yet.
-- The table owner still bypasses row level security until that role is in use.
-- Re-run this migration after creating omerta_app so the policies land.
-- DROP POLICY IF EXISTS makes a second apply replace the policy instead of failing.
DO $$
DECLARE
  table_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    RETURN;
  END IF;
  EXECUTE 'GRANT USAGE ON SCHEMA chasterstrike TO omerta_app';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    chasterstrike.garrys_lock_participants,
    chasterstrike.garrys_lock_rules,
    chasterstrike.garrys_lock_events,
    chasterstrike.garrys_lock_consequences,
    chasterstrike.garrys_lock_servers
    TO omerta_app';
  EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA chasterstrike TO omerta_app';
  FOREACH table_name IN ARRAY ARRAY[
    'garrys_lock_participants',
    'garrys_lock_rules',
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
