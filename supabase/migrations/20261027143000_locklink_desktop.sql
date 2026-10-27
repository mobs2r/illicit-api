-- LockLink desktop grants and Valve GSI attribution. Idempotent. Apply with the postgres owner.
-- There is no separate BEGIN/COMMIT because the migration runner wraps this file.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- LockLink telemetry is a third Chaster-Strike source beside uploads and share codes.
ALTER TABLE chasterstrike_demo_logs DROP CONSTRAINT IF EXISTS chasterstrike_demo_logs_source_type_check;
ALTER TABLE chasterstrike_demo_logs ADD CONSTRAINT chasterstrike_demo_logs_source_type_check
  CHECK (source_type IN ('upload', 'share_code', 'gsi'));

-- Raw OAuth states, grants, and device credentials never enter the database.
-- Only keyed hashes are retained, and grants expire after the desktop claims them.
CREATE TABLE IF NOT EXISTS locklink_oauth_states (
  state_hash text PRIMARY KEY,
  return_to text NOT NULL,
  desktop_state text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS locklink_device_grants (
  grant_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES chasterstrike_extension_sessions(session_id) ON DELETE CASCADE,
  lock_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS locklink_devices (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES chasterstrike_extension_sessions(session_id) ON DELETE CASCADE,
  lock_id text NOT NULL,
  device_name text NOT NULL,
  detected_steam_ids text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS locklink_states_expiry ON locklink_oauth_states(expires_at);
CREATE INDEX IF NOT EXISTS locklink_grants_expiry ON locklink_device_grants(expires_at);
CREATE INDEX IF NOT EXISTS locklink_devices_account ON locklink_devices(account_id, created_at DESC);

ALTER TABLE locklink_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE locklink_oauth_states FORCE ROW LEVEL SECURITY;
ALTER TABLE locklink_device_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE locklink_device_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE locklink_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE locklink_devices FORCE ROW LEVEL SECURITY;

REVOKE ALL ON locklink_oauth_states, locklink_device_grants, locklink_devices FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    CREATE ROLE omerta_app NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  locklink_oauth_states,
  locklink_device_grants,
  locklink_devices
TO omerta_app;

DROP POLICY IF EXISTS locklink_oauth_states_app ON locklink_oauth_states;
CREATE POLICY locklink_oauth_states_app ON locklink_oauth_states
  FOR ALL TO omerta_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS locklink_device_grants_app ON locklink_device_grants;
CREATE POLICY locklink_device_grants_app ON locklink_device_grants
  FOR ALL TO omerta_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS locklink_devices_app ON locklink_devices;
CREATE POLICY locklink_devices_app ON locklink_devices
  FOR ALL TO omerta_app USING (true) WITH CHECK (true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      locklink_oauth_states,
      locklink_device_grants,
      locklink_devices
    TO service_role;
  END IF;
END
$$;
