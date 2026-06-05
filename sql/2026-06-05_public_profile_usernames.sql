-- Supports public profile lookup by username and server-side profile settings.
-- Safe to run more than once in Supabase SQL editor.

ALTER TABLE players
  ADD COLUMN IF NOT EXISTS login_username text,
  ADD COLUMN IF NOT EXISTS login_username_normalized text,
  ADD COLUMN IF NOT EXISTS profile_bio text,
  ADD COLUMN IF NOT EXISTS profile_showcase_item text,
  ADD COLUMN IF NOT EXISTS hide_from_leaderboard boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS ux_players_login_username_normalized
  ON players(login_username_normalized)
  WHERE login_username_normalized IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_players_username_lower_public
  ON players(lower(username))
  WHERE username IS NOT NULL AND hide_from_leaderboard = false;

CREATE TABLE IF NOT EXISTS auth_identities (
  provider text NOT NULL,
  provider_user_id text NOT NULL,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  username text,
  avatar text,
  email text,
  email_normalized text,
  display_on_profile boolean NOT NULL DEFAULT true,
  linked_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  PRIMARY KEY (provider, provider_user_id)
);

CREATE INDEX IF NOT EXISTS idx_auth_identities_account_display_public
  ON auth_identities(account_id, display_on_profile, provider)
  WHERE display_on_profile = true;
