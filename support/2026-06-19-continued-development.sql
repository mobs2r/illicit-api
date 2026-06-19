-- Combined continued-development migration through 2026-06-19.
-- These statements are also included in support/start-up.sql.

BEGIN;

ALTER TABLE user_inventory
  ADD COLUMN IF NOT EXISTS wear_float numeric(6,5) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wear_class text NOT NULL DEFAULT 'vintage',
  ADD COLUMN IF NOT EXISTS instance_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS acquisition_float numeric(6,5),
  ADD COLUMN IF NOT EXISTS repair_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS item_quality text NOT NULL DEFAULT 'vintage',
  ADD COLUMN IF NOT EXISTS paint_index integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS paint_seed integer NOT NULL DEFAULT 0;

-- Rows that existed before tracked wear are Vintage and intentionally have no
-- displayed float. Built-in defaults and utility items never wear.
UPDATE user_inventory
SET wear_class = CASE
  WHEN item_id IN ('clash', 'defaultCue', 'defaultCueBall', 'greenFelt') THEN 'default'
  WHEN item_id = 'repairKit' THEN 'none'
  ELSE 'vintage'
END,
wear_float = 0
WHERE wear_class IS NULL OR source = 'legacy';

ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_paint_seed_check;
UPDATE user_inventory
SET item_quality = CASE
      WHEN wear_class = 'default' THEN 'default'
      WHEN wear_class = 'vintage' THEN 'vintage'
      WHEN item_quality NOT IN ('standard', 'genuine') THEN 'standard'
      ELSE item_quality
    END,
    acquisition_float = CASE WHEN wear_class = 'wear' THEN COALESCE(acquisition_float, wear_float) ELSE NULL END,
    paint_index = CASE WHEN paint_index = 0 THEN 1 + (abs(hashtext(item_id)::bigint) % 999) ELSE paint_index END,
    paint_seed = CASE WHEN paint_seed = 0 THEN abs(hashtext(instance_id::text)::bigint) % 10000 ELSE paint_seed END;

ALTER TABLE user_inventory
  DROP CONSTRAINT IF EXISTS user_inventory_wear_float_check;
ALTER TABLE user_inventory
  ADD CONSTRAINT user_inventory_wear_float_check
  CHECK (wear_float >= 0 AND wear_float <= 1);

ALTER TABLE user_inventory
  DROP CONSTRAINT IF EXISTS user_inventory_wear_class_check;
ALTER TABLE user_inventory
  ADD CONSTRAINT user_inventory_wear_class_check
  CHECK (wear_class IN ('default', 'vintage', 'wear', 'none'));

ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_acquisition_float_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_acquisition_float_check
  CHECK (acquisition_float IS NULL OR (acquisition_float >= 0 AND acquisition_float <= 1));
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_quality_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_quality_check
  CHECK (item_quality IN ('standard', 'genuine', 'vintage', 'default'));
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_repair_count_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_repair_count_check CHECK (repair_count >= 0);
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_paint_index_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_paint_index_check CHECK (paint_index >= 0 AND paint_index <= 9999);
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_paint_seed_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_paint_seed_check CHECK (paint_seed >= 0 AND paint_seed <= 9999);

DROP INDEX IF EXISTS ux_user_inventory_steam_item_status;
INSERT INTO user_inventory
  (steam_id, item_id, quantity, status, source, acquired_at, updated_at, wear_float,
   wear_class, acquisition_float, repair_count, item_quality, paint_index, paint_seed, instance_id)
SELECT ui.steam_id, ui.item_id, 1, ui.status, ui.source, ui.acquired_at, ui.updated_at,
       ui.wear_float, ui.wear_class, ui.acquisition_float, ui.repair_count,
       ui.item_quality, ui.paint_index, ui.paint_seed, gen_random_uuid()
FROM user_inventory ui
CROSS JOIN LATERAL generate_series(2, ui.quantity) copy_number
WHERE ui.quantity > 1;
UPDATE user_inventory SET quantity = 1 WHERE quantity > 1;
CREATE UNIQUE INDEX IF NOT EXISTS ux_user_inventory_instance_id ON user_inventory(instance_id);

ALTER TABLE auction_listings ADD COLUMN IF NOT EXISTS inventory_instance_id uuid;

CREATE TABLE IF NOT EXISTS promo_codes (
  code text PRIMARY KEY,
  active boolean NOT NULL DEFAULT true,
  reward_coins numeric(18, 2) NOT NULL DEFAULT 0,
  reward_item_id text,
  reward_quantity integer NOT NULL DEFAULT 0,
  reward_quality text NOT NULL DEFAULT 'genuine',
  per_account_limit integer NOT NULL DEFAULT 1,
  max_redemptions integer,
  starts_at timestamptz,
  ends_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS promo_code_redemptions (
  code text NOT NULL REFERENCES promo_codes(code) ON DELETE CASCADE,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  redemption_number integer NOT NULL DEFAULT 1,
  reward_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (code, steam_id, redemption_number)
);

INSERT INTO promo_codes (code, reward_coins, per_account_limit, metadata)
VALUES ('SKGAMEDEV', 5000, 1, '{"description":"SK Game Dev launch reward"}'::jsonb)
ON CONFLICT (code) DO UPDATE
SET reward_coins = EXCLUDED.reward_coins,
    per_account_limit = EXCLUDED.per_account_limit,
    active = true,
    updated_at = now();

-- Genuine item-code template (uncomment and choose a live Arcade item ID):
-- INSERT INTO promo_codes
--   (code, reward_item_id, reward_quantity, reward_quality, per_account_limit, metadata)
-- VALUES
--   ('EXAMPLEITEM', 'prismatic8', 1, 'genuine', 1, '{"description":"Genuine item reward"}'::jsonb)
-- ON CONFLICT (code) DO UPDATE SET
--   reward_item_id = EXCLUDED.reward_item_id,
--   reward_quantity = EXCLUDED.reward_quantity,
--   reward_quality = 'genuine',
--   per_account_limit = EXCLUDED.per_account_limit,
--   active = true,
--   updated_at = now();

CREATE INDEX IF NOT EXISTS idx_promo_redemptions_account
  ON promo_code_redemptions(steam_id, redeemed_at DESC);

ALTER TABLE locked_launch_configs
  ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true;

UPDATE locked_launch_configs
SET chaster_required = false
WHERE chaster_lock_id IS NULL
  AND updated_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';

ALTER TABLE locked_launch_sessions
  ADD COLUMN IF NOT EXISTS duration_seconds integer NOT NULL DEFAULT 1800,
  ADD COLUMN IF NOT EXISTS requested_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS chaster_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_sync_at timestamptz,
  ADD COLUMN IF NOT EXISTS remote_status text,
  ADD COLUMN IF NOT EXISTS sync_state text NOT NULL DEFAULT 'local',
  ADD COLUMN IF NOT EXISTS last_sync_error text,
  ADD COLUMN IF NOT EXISTS sync_failures integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bridge_token_hash text,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

UPDATE locked_launch_sessions
SET chaster_required = false
WHERE chaster_lock_id IS NULL
  AND created_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';

-- Preserve the old local target separately from Chaster's authoritative end.
UPDATE locked_launch_sessions
SET requested_ends_at = COALESCE(requested_ends_at, ends_at),
    chaster_ends_at = CASE
      WHEN chaster_lock_id IS NOT NULL THEN COALESCE(chaster_ends_at, ends_at)
      ELSE chaster_ends_at
    END,
    sync_state = CASE WHEN chaster_lock_id IS NOT NULL THEN 'pending' ELSE 'local' END
WHERE requested_ends_at IS NULL
   OR (chaster_lock_id IS NOT NULL AND chaster_ends_at IS NULL);

CREATE TABLE IF NOT EXISTS locked_launch_events (
  id bigserial PRIMARY KEY,
  session_id text NOT NULL REFERENCES locked_launch_sessions(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_locked_launch_sessions_account_id
  ON locked_launch_sessions(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_locked_launch_events_session_id
  ON locked_launch_events(session_id, created_at DESC);

-- Per-copy identity and provenance. This deliberately runs after the legacy
-- stack expansion so every Vintage instance receives its own stable values.
ALTER TABLE user_inventory
  ADD COLUMN IF NOT EXISTS acquisition_season text NOT NULL DEFAULT 'Pre-Alpha Artifact';
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_paint_seed_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_paint_seed_check
  CHECK (paint_seed >= 0 AND paint_seed <= 9999);
UPDATE user_inventory
SET paint_index = abs(hashtext(instance_id::text || ':paint')::bigint) % 10000,
    paint_seed = abs(hashtext(instance_id::text || ':seed')::bigint) % 10000,
    acquisition_season = 'Pre-Alpha Artifact'
WHERE item_quality = 'vintage';

ALTER TABLE promo_codes
  ADD COLUMN IF NOT EXISTS reward_items jsonb NOT NULL DEFAULT '[]'::jsonb;

WITH frozen_catalog AS (
  SELECT jsonb_agg(item_id ORDER BY ord) AS reward_items
  FROM unnest(string_to_array('gball,nineball,bitcoin,ethereum,solana,pearlBall,rubyBall,slimeBall,plasmaBall,matteWhiteBall,amberBall,sapphireBall,nebulaBall,solarBall,eclipseBall,chromeBall,freakyEyeBall,xeniumCoreBall,twilightPearlBall,pool1,pool2,pool3,pool4,pool5,pool6,pool7,redwoodCue,carbonCue,neonCue,goldCue,ivoryCueBall,chalkCueBall,midnightCueBall,emeraldFelt,burgundyFelt,midnightFelt,onyxFelt,zapTrail,smokeTrail,rainbowTrail,transTrail,nonbinaryTrail,lesbianTrail,biTrail,panTrail,aceTrail,aroTrail,genderfluidTrail,agenderTrail,intersexTrail,femboyTrail,beamTrail,stardustTrail,bubbleTrail,glitchTrail,demiboyTrail,demigirlTrail,polysexualTrail,bigenderTrail,mapleCue,practiceFelt,porcelainCueBall,chalkDustTrail,brassCue,lagoonFelt,mintCueBall,cometTrail,galaxyCue,stormFelt,moonCueBall,ionTrail,auroraCue,nebulaFelt,candyCueBall,emberTrail,sunburstCueBall,dragonFelt,dragonTrail,phantomCue,voidFelt,runeCueBall,voidTrail,prismaticCue,mirrorFelt,crystalCueBall,prismTrail,freakyCue,freakyFelt,freakyCueBall,freakyTrail,xeniumCue,xeniumFelt,xeniumCueBall,xeniumTrail,twilightCue,twilightFelt,twilightCueBall,twilightTrail,eightball,eyeball,prismatic8,voidball,freakyBall,xeniumBall,twilightBall,goldZapTrail,repairKit', ',')) WITH ORDINALITY AS snapshot(item_id, ord)
)
INSERT INTO promo_codes
  (code, reward_items, reward_quality, per_account_limit, max_redemptions, metadata)
SELECT 'V0-' || upper(substr(md5('crabcoin-season0-vintage-' || series.n), 1, 16)),
       frozen_catalog.reward_items, 'vintage', 1, 111,
       jsonb_build_object('campaign', 'Season 0 Catalog Vault', 'catalog_size', jsonb_array_length(frozen_catalog.reward_items), 'code_number', series.n)
FROM generate_series(1, 111) AS series(n)
CROSS JOIN frozen_catalog
ON CONFLICT (code) DO UPDATE SET
  reward_items = EXCLUDED.reward_items,
  reward_quality = 'vintage',
  per_account_limit = 1,
  max_redemptions = 111,
  active = true,
  metadata = EXCLUDED.metadata,
  updated_at = now();

CREATE TABLE IF NOT EXISTS arcade_seasons (
  id text PRIMARY KEY,
  name text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO arcade_seasons (id, name, starts_at, active)
VALUES ('season-0', 'Season 0', TIMESTAMPTZ '2026-06-18 00:00:00-06', true)
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, active = true;

CREATE TABLE IF NOT EXISTS season_arcade_stats (
  season_id text NOT NULL REFERENCES arcade_seasons(id) ON DELETE CASCADE,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  pachinko_drops bigint NOT NULL DEFAULT 0,
  pachinko_wagered numeric(20,3) NOT NULL DEFAULT 0,
  pachinko_winnings numeric(20,3) NOT NULL DEFAULT 0,
  roulette_bets bigint NOT NULL DEFAULT 0,
  roulette_wagered numeric(20,3) NOT NULL DEFAULT 0,
  roulette_winnings numeric(20,3) NOT NULL DEFAULT 0,
  mines_games bigint NOT NULL DEFAULT 0,
  mines_wagered numeric(20,3) NOT NULL DEFAULT 0,
  mines_winnings numeric(20,3) NOT NULL DEFAULT 0,
  crash_games bigint NOT NULL DEFAULT 0,
  crash_wagered numeric(20,3) NOT NULL DEFAULT 0,
  crash_winnings numeric(20,3) NOT NULL DEFAULT 0,
  pool_games bigint NOT NULL DEFAULT 0,
  pool_wins bigint NOT NULL DEFAULT 0,
  pool_wagered numeric(20,3) NOT NULL DEFAULT 0,
  pool_winnings numeric(20,3) NOT NULL DEFAULT 0,
  clicker_clicks bigint NOT NULL DEFAULT 0,
  clicker_claimed numeric(20,3) NOT NULL DEFAULT 0,
  trade_ups bigint NOT NULL DEFAULT 0,
  promo_redemptions bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season_id, steam_id)
);

CREATE TABLE IF NOT EXISTS pachinko_daily_activity (
  activity_date date PRIMARY KEY,
  drops bigint NOT NULL DEFAULT 0,
  wagered numeric(20,3) NOT NULL DEFAULT 0,
  winnings numeric(20,3) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The previous vendor implementation randomized initial wear. Only untouched
-- vendor copies have matching current/acquisition floats, so used items remain unchanged.
UPDATE user_inventory
SET wear_float = 0,
    acquisition_float = 0,
    updated_at = now()
WHERE source IN ('arcade_shop', 'shop_purchase')
  AND item_quality = 'standard'
  AND wear_class = 'wear'
  AND repair_count = 0
  AND wear_float = acquisition_float;

DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('players','balance'), ('transactions','amount'), ('auction_listings','price'),
    ('buy_orders','price'), ('clicker_stats','pending'), ('pool_matches','stake'),
    ('pool_matches','reward'), ('promo_codes','reward_coins'), ('lottery_draws','ticket_price'),
    ('lottery_draws','jackpot'), ('tournaments','prize_pool')
  ) AS columns_to_convert(table_name, column_name)
  LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = target.table_name AND c.column_name = target.column_name) THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE numeric(20,3) USING round(%I::numeric, 3)', target.table_name, target.column_name, target.column_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
