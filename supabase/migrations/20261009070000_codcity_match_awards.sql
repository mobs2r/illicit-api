-- Cod.City match awards: one row per match that has paid out XP and drops.
-- Match history is trimmed to the newest 200 per player, so the history table
-- alone cannot stop a resent old match from paying again. This ledger is never
-- trimmed (and survives "erase my data"), so every match pays at most once.
CREATE TABLE IF NOT EXISTS codcity_match_awards (
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  match_id text NOT NULL,
  awarded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, match_id)
);

-- Matches already in history were already paid.
INSERT INTO codcity_match_awards (account_id, match_id, awarded_at)
SELECT account_id, match_id, created_at FROM codcity_matches
ON CONFLICT (account_id, match_id) DO NOTHING;

ALTER TABLE codcity_match_awards ENABLE ROW LEVEL SECURITY;
