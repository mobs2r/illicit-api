-- Ownership is in user_inventory, never a second pill backpack.
CREATE TABLE IF NOT EXISTS codcity_pill_loadouts (
 account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
 slots jsonb NOT NULL DEFAULT '[null,null,null,null,null]'::jsonb CHECK (jsonb_typeof(slots) = 'array' AND jsonb_array_length(slots) = 5),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS codcity_pill_rolls (
 account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
 request_id uuid NOT NULL, receipt jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (account_id, request_id)
);
CREATE TABLE IF NOT EXISTS codcity_pill_offers (
 id uuid PRIMARY KEY, account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
 match_id uuid NOT NULL,
 pill_id text NOT NULL CHECK (pill_id IN ('mint-condition','quick-fix','overtime','pocket-reserve','board-certified','second-wind')),
 instance_id uuid, created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT now() + interval '4 hours', consumed_at timestamptz
);
CREATE INDEX IF NOT EXISTS codcity_pill_offers_account_time ON codcity_pill_offers(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS codcity_pill_offers_match ON codcity_pill_offers(account_id, match_id, created_at DESC) WHERE consumed_at IS NULL;
ALTER TABLE codcity_pill_loadouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE codcity_pill_rolls ENABLE ROW LEVEL SECURITY;
ALTER TABLE codcity_pill_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON codcity_pill_loadouts, codcity_pill_rolls, codcity_pill_offers FROM PUBLIC, anon, authenticated;
