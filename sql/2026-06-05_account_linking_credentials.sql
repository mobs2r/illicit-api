-- Account linking, local credentials, recovery email, and identity display controls.
-- This mirrors the server.js startup bootstrap so it can also be run manually in Supabase/Railway.

ALTER TABLE players
  ADD COLUMN IF NOT EXISTS login_username text,
  ADD COLUMN IF NOT EXISTS login_username_normalized text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS email_normalized text,
  ADD COLUMN IF NOT EXISTS password_hash text,
  ADD COLUMN IF NOT EXISTS password_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz;

ALTER TABLE auth_identities
  ADD COLUMN IF NOT EXISTS email_normalized text,
  ADD COLUMN IF NOT EXISTS display_on_profile boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS linked_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE web_sessions
  ADD COLUMN IF NOT EXISTS expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '30 days'),
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS ux_players_login_username_normalized
  ON players(login_username_normalized)
  WHERE login_username_normalized IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_players_email_normalized
  ON players(email_normalized)
  WHERE email_normalized IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_auth_identities_account_id
  ON auth_identities(account_id);

CREATE INDEX IF NOT EXISTS idx_auth_identities_email_normalized
  ON auth_identities(email_normalized)
  WHERE email_normalized IS NOT NULL;

UPDATE players
SET email_normalized = lower(email)
WHERE email IS NOT NULL AND email_normalized IS NULL;

UPDATE auth_identities
SET email_normalized = lower(email)
WHERE email IS NOT NULL AND email_normalized IS NULL;

UPDATE web_sessions
SET expires_at = created_at + INTERVAL '30 days'
WHERE expires_at IS NULL;
