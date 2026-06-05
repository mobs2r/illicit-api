-- Adds profile-level 18+ connection fields and public-display toggles.
-- Safe to run more than once in Supabase SQL editor.

ALTER TABLE players
  ADD COLUMN IF NOT EXISTS chaster_username text,
  ADD COLUMN IF NOT EXISTS chaster_profile_url text,
  ADD COLUMN IF NOT EXISTS chaster_linked_at timestamptz,
  ADD COLUMN IF NOT EXISTS chaster_display_on_profile boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS e621_username text,
  ADD COLUMN IF NOT EXISTS e621_user_id text,
  ADD COLUMN IF NOT EXISTS e621_profile_url text,
  ADD COLUMN IF NOT EXISTS e621_linked_at timestamptz,
  ADD COLUMN IF NOT EXISTS e621_display_on_profile boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS lovense_username text,
  ADD COLUMN IF NOT EXISTS lovense_profile_url text,
  ADD COLUMN IF NOT EXISTS lovense_linked_at timestamptz,
  ADD COLUMN IF NOT EXISTS lovense_display_on_profile boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS pishock_username text,
  ADD COLUMN IF NOT EXISTS pishock_profile_url text,
  ADD COLUMN IF NOT EXISTS pishock_linked_at timestamptz,
  ADD COLUMN IF NOT EXISTS pishock_display_on_profile boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_players_adult_connection_visibility
  ON players(steam_id)
  WHERE chaster_display_on_profile = true
     OR e621_display_on_profile = true
     OR lovense_display_on_profile = true
     OR pishock_display_on_profile = true;
