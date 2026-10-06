-- WEBFISHING cloud progression saves: the non-economy half of a native save
-- (level, journal, quests, upgrades, equipped cosmetics) for the ResupplyLocker
-- cloud profile. Wallet and items stay in the economy tables.
CREATE TABLE IF NOT EXISTS webfishing_cloud_saves (
  account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0,
  progress jsonb NOT NULL DEFAULT '{}'::jsonb,
  source text NOT NULL DEFAULT 'cloud' CHECK (source IN ('cloud', 'native_import')),
  imported_at timestamptz,
  last_session_id uuid,
  game_build text,
  mod_version text,
  size_bytes integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE webfishing_cloud_saves ENABLE ROW LEVEL SECURITY;
