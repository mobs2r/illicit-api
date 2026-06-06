-- OAuth token storage for Railway-side provider integrations and Locked Launch sessions.
-- Tokens are encrypted by the Node server before being written here.

CREATE TABLE IF NOT EXISTS oauth_tokens (
  provider text NOT NULL,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  access_token_cipher text,
  refresh_token_cipher text,
  expires_at timestamptz,
  scopes text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, account_id)
);

CREATE INDEX IF NOT EXISTS idx_oauth_tokens_account_id
  ON oauth_tokens(account_id);

CREATE TABLE IF NOT EXISTS locked_launch_configs (
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  game_id text NOT NULL,
  steam_app_id text NOT NULL,
  chaster_lock_id text,
  cs2_share_code_cipher text,
  pishock_zeus_enabled boolean NOT NULL DEFAULT false,
  lovense_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, game_id)
);

CREATE TABLE IF NOT EXISTS locked_launch_sessions (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  game_id text NOT NULL,
  steam_app_id text NOT NULL,
  status text NOT NULL DEFAULT 'created',
  chaster_lock_id text,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_locked_launch_sessions_account_id
  ON locked_launch_sessions(account_id, created_at DESC);
