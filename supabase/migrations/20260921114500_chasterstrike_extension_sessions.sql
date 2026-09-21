CREATE TABLE IF NOT EXISTS chasterstrike_extension_sessions (
  session_id text PRIMARY KEY,
  extension_slug text NOT NULL,
  lock_id text,
  chaster_user_id text,
  account_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_event text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_chasterstrike_extension_sessions_lock
  ON chasterstrike_extension_sessions(lock_id, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_chasterstrike_extension_sessions_user
  ON chasterstrike_extension_sessions(chaster_user_id, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS chasterstrike_extension_webhook_events (
  request_id text PRIMARY KEY,
  event_type text NOT NULL,
  session_id text NOT NULL,
  sent_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chasterstrike_extension_webhook_received
  ON chasterstrike_extension_webhook_events(received_at DESC);

ALTER TABLE chasterstrike_extension_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike_extension_webhook_events ENABLE ROW LEVEL SECURITY;
