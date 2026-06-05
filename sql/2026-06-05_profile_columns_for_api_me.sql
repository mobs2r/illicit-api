-- Ensures /api/me can return account settings and linked profile metadata.
-- Safe to run more than once.

ALTER TABLE players
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS login_username text,
  ADD COLUMN IF NOT EXISTS login_username_normalized text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS email_normalized text,
  ADD COLUMN IF NOT EXISTS password_hash text,
  ADD COLUMN IF NOT EXISTS password_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS chaster_username text,
  ADD COLUMN IF NOT EXISTS chaster_profile_url text,
  ADD COLUMN IF NOT EXISTS chaster_linked_at timestamptz,
  ADD COLUMN IF NOT EXISTS e621_username text,
  ADD COLUMN IF NOT EXISTS e621_user_id text,
  ADD COLUMN IF NOT EXISTS e621_profile_url text,
  ADD COLUMN IF NOT EXISTS e621_linked_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS ux_players_login_username_normalized
  ON players(login_username_normalized)
  WHERE login_username_normalized IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_players_email_normalized
  ON players(email_normalized)
  WHERE email_normalized IS NOT NULL;

UPDATE players
SET email_normalized = lower(email)
WHERE email IS NOT NULL
  AND email_normalized IS NULL;
