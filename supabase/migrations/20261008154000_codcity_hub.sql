-- Cod.City hub: account links made through omerta.chat launch tickets, the
-- stats/cosmetics/achievements Cod.City syncs back, match history, and a small
-- per-player notification feed. Cod.City only ever sees `link_id`, never the
-- omerta account id, and a fresh link_id is issued after an unlink.
CREATE TABLE IF NOT EXISTS codcity_links (
  account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  link_id uuid NOT NULL UNIQUE,
  codcity_player_id text,
  privacy jsonb NOT NULL DEFAULT '{}'::jsonb,
  linked_at timestamptz,
  last_launch_at timestamptz,
  last_seen_at timestamptz,
  unlinked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS codcity_launch_tickets (
  token_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS codcity_profiles (
  account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  stats jsonb NOT NULL DEFAULT '{}'::jsonb,
  cosmetics jsonb NOT NULL DEFAULT '[]'::jsonb,
  achievements jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS codcity_matches (
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  match_id text NOT NULL,
  mode text NOT NULL DEFAULT 'Match',
  map text NOT NULL DEFAULT '',
  result text NOT NULL CHECK (result IN ('win', 'loss', 'draw', 'abandoned')),
  placement integer,
  score bigint NOT NULL DEFAULT 0,
  kills integer NOT NULL DEFAULT 0,
  deaths integer NOT NULL DEFAULT 0,
  assists integer NOT NULL DEFAULT 0,
  xp bigint NOT NULL DEFAULT 0,
  duration_seconds integer NOT NULL DEFAULT 0,
  played_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, match_id)
);

CREATE TABLE IF NOT EXISTS codcity_notifications (
  id bigserial PRIMARY KEY,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('match', 'unlock', 'status')),
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  ref text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, kind, ref)
);

CREATE INDEX IF NOT EXISTS idx_codcity_matches_account_played
  ON codcity_matches(account_id, played_at DESC);
CREATE INDEX IF NOT EXISTS idx_codcity_notifications_account_created
  ON codcity_notifications(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_codcity_launch_tickets_expires
  ON codcity_launch_tickets(expires_at);

ALTER TABLE codcity_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE codcity_launch_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE codcity_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE codcity_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE codcity_notifications ENABLE ROW LEVEL SECURITY;
