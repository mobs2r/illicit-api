-- Cod.City inventory: levels earned from reported matches, one CS:GO-style
-- drop per level, and the equipped Cod.City look. The cosmetics themselves
-- are ordinary `codcity:*` rows in user_inventory, so they trade, auction and
-- salvage like every other omerta item. Base weapons unlock by level and are
-- never stored as items.
CREATE TABLE IF NOT EXISTS codcity_progress (
  account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  xp bigint NOT NULL DEFAULT 0 CHECK (xp >= 0),
  level integer NOT NULL DEFAULT 1 CHECK (level >= 1),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One drop per level reached; the unique key makes a replayed match unable to
-- grant the same level's drop twice.
CREATE TABLE IF NOT EXISTS codcity_drops (
  id bigserial PRIMARY KEY,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  level integer NOT NULL,
  item_id text NOT NULL,
  instance_id uuid,
  rarity text NOT NULL,
  wear_float numeric(8,5),
  match_id text,
  seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, level)
);

-- slot is a cosmetic slot (character, head, face, body, back, feet) or
-- `weapon:<id>` for a weapon skin. No row means the default.
CREATE TABLE IF NOT EXISTS codcity_loadout (
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  slot text NOT NULL,
  item_id text NOT NULL,
  instance_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, slot)
);

CREATE INDEX IF NOT EXISTS idx_codcity_drops_account_created
  ON codcity_drops(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_codcity_loadout_instance
  ON codcity_loadout(instance_id);

-- Cosmetics used to be a list Cod.City synced; they are real inventory now.
ALTER TABLE codcity_profiles DROP COLUMN IF EXISTS cosmetics;

ALTER TABLE codcity_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE codcity_drops ENABLE ROW LEVEL SECURITY;
ALTER TABLE codcity_loadout ENABLE ROW LEVEL SECURITY;
