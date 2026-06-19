-- Continued development migration for 2026-06-18.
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

UPDATE user_inventory
SET item_quality = CASE
      WHEN wear_class = 'default' THEN 'default'
      WHEN wear_class = 'vintage' THEN 'vintage'
      WHEN item_quality NOT IN ('standard', 'genuine') THEN 'standard'
      ELSE item_quality
    END,
    acquisition_float = CASE WHEN wear_class = 'wear' THEN COALESCE(acquisition_float, wear_float) ELSE NULL END,
    paint_index = CASE WHEN paint_index = 0 THEN 1 + (abs(hashtext(item_id)::bigint) % 999) ELSE paint_index END,
    paint_seed = CASE WHEN paint_seed = 0 THEN abs(hashtext(instance_id::text)::bigint) % 1000 ELSE paint_seed END;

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
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_paint_seed_check CHECK (paint_seed >= 0 AND paint_seed <= 999);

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

ALTER TABLE locked_launch_sessions
  ADD COLUMN IF NOT EXISTS duration_seconds integer NOT NULL DEFAULT 1800,
  ADD COLUMN IF NOT EXISTS ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_sync_at timestamptz,
  ADD COLUMN IF NOT EXISTS remote_status text,
  ADD COLUMN IF NOT EXISTS bridge_token_hash text,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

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

COMMIT;
