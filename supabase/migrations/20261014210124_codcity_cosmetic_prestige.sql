-- Additive: retain lifetime XP, old drops and every inventory instance.
ALTER TABLE codcity_progress ADD COLUMN IF NOT EXISTS prestige integer NOT NULL DEFAULT 0 CHECK (prestige >= 0);
ALTER TABLE codcity_progress ADD COLUMN IF NOT EXISTS prestige_xp bigint NOT NULL DEFAULT 0 CHECK (prestige_xp >= 0);
CREATE TABLE IF NOT EXISTS codcity_prestige_awards (
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  prestige integer NOT NULL CHECK (prestige > 0),
  item_id text NOT NULL,
  instance_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, prestige)
);
ALTER TABLE codcity_prestige_awards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON codcity_prestige_awards FROM anon, authenticated;
