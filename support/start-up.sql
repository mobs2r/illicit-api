-- OMERTA / CrabCoin database startup
--
-- Consolidates the base schema and former dated patches into one ordered,
-- idempotent script. It can initialize an empty PostgreSQL/Supabase database or
-- upgrade an existing deployment. A failure rolls back the entire startup.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SEQUENCE IF NOT EXISTS player_uid_seq;

-- Foundational tables for clean forks. Existing databases keep their data because
-- every definition is additive and all repair/backfill statements below are repeatable.
CREATE TABLE IF NOT EXISTS players (
  steam_id text PRIMARY KEY,
  uid bigint NOT NULL DEFAULT nextval('player_uid_seq'),
  username text,
  avatar text,
  balance numeric(20,3) NOT NULL DEFAULT 0,
  b1_count integer NOT NULL DEFAULT 0,
  b1_last_synced timestamptz,
  b1_sync_status text,
  sar_level integer NOT NULL DEFAULT 0,
  sar_level_synced_at timestamptz,
  sar_level_sync_status text,
  sar_level_source text,
  pool_elo integer NOT NULL DEFAULT 1000,
  gknuckle_bugz integer NOT NULL DEFAULT 0 CHECK (gknuckle_bugz BETWEEN 0 AND 999),
  chaotic_integrations jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_admin boolean NOT NULL DEFAULT false,
  is_bot boolean NOT NULL DEFAULT false,
  vanity_slug text,
  deleted_at timestamptz,
  banned_at timestamptz,
  ban_reason text,
  banned_by text REFERENCES players(steam_id) ON DELETE SET NULL,
  deletion_notice text,
  inactivity_tax_last_at timestamptz,
  inactivity_tax_total numeric(20,3) NOT NULL DEFAULT 0,
  inactivity_tax_days integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS transactions (
  id bigserial PRIMARY KEY,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  amount numeric(20,3) NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ALTER TABLE takes an ACCESS EXCLUSIVE lock on transactions even when every
-- column already exists, and start-up.sql runs as one transaction on every
-- deploy, so that lock blocked every coin write until the migration finished
-- (2026-10-27 06:28 CST: Pachinko payouts deadlocked against this script).
-- Only alter when a column is actually missing.
DO $$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'transactions'
        AND column_name IN ('metadata', 'balance_after', 'counterparty_id', 'reference_id')) < 4 THEN
    ALTER TABLE transactions
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS balance_after numeric(20,3),
      ADD COLUMN IF NOT EXISTS counterparty_id text,
      ADD COLUMN IF NOT EXISTS reference_id text;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION capture_transaction_receipt_balance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = omerta, public
AS $$
BEGIN
  IF NEW.balance_after IS NULL THEN
    NEW.balance_after := (SELECT balance FROM players WHERE steam_id = NEW.steam_id);
  END IF;
  RETURN NEW;
END;
$$;

-- Same reason: DROP/CREATE TRIGGER locks transactions for the rest of the
-- start-up transaction. CREATE OR REPLACE FUNCTION above already updates the
-- trigger body, so the trigger only needs creating when it is missing.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'transactions_capture_balance'
      AND tgrelid = to_regclass('transactions')
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER transactions_capture_balance
      BEFORE INSERT ON transactions
      FOR EACH ROW EXECUTE FUNCTION capture_transaction_receipt_balance();
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS items (
  id text PRIMARY KEY,
  name text NOT NULL,
  type text NOT NULL DEFAULT 'item',
  rarity text NOT NULL DEFAULT 'Common',
  price numeric(20,3) NOT NULL DEFAULT 0,
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  color_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_inventory (
  id bigserial PRIMARY KEY,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  item_id text NOT NULL,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  status text NOT NULL DEFAULT 'active',
  source text NOT NULL DEFAULT 'legacy',
  acquired_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  broken_at timestamptz,
  stackable boolean NOT NULL DEFAULT false
);

ALTER TABLE user_inventory ADD COLUMN IF NOT EXISTS stackable boolean NOT NULL DEFAULT false;

UPDATE user_inventory
SET stackable = true,
    source = COALESCE(NULLIF(source, ''), 'legacy'),
    updated_at = NOW()
WHERE item_id IN (
  'repairKit', 'nameColorChange', 'nameFontChange',
  'coinBooster2x', 'coinBooster3x', 'coinBooster5x', 'coinBooster10x',
  'coinBooster25x', 'coinBooster50x', 'coinBooster100x'
) OR lower(item_id) LIKE '%scratcher';

WITH stack_totals AS (
  SELECT steam_id, item_id, status,
         (array_agg(id ORDER BY acquired_at NULLS LAST, id::text))[1] AS keep_id,
         SUM(quantity)::integer AS total_quantity
  FROM user_inventory
  WHERE stackable = true
  GROUP BY steam_id, item_id, status
)
UPDATE user_inventory ui
SET quantity = totals.total_quantity, updated_at = NOW()
FROM stack_totals totals
WHERE ui.id = totals.keep_id;

WITH stack_rows AS (
  SELECT id, ROW_NUMBER() OVER (
    PARTITION BY steam_id, item_id, status
    ORDER BY acquired_at NULLS LAST, id::text
  ) AS row_number
  FROM user_inventory
  WHERE stackable = true
)
DELETE FROM user_inventory ui
USING stack_rows rows
WHERE ui.id = rows.id AND rows.row_number > 1;

CREATE UNIQUE INDEX IF NOT EXISTS ux_user_inventory_stack
  ON user_inventory(steam_id, item_id, status) WHERE stackable = true;

CREATE TABLE IF NOT EXISTS economy_treasury (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  balance numeric(20,3) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO economy_treasury (id, balance) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS economy_treasury_events (
  id bigserial PRIMARY KEY,
  amount numeric(20,3) NOT NULL,
  reason text NOT NULL,
  steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  reference_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coin_bonds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  principal numeric(20,3) NOT NULL CHECK (principal > 0),
  yield_rate numeric(8,6) NOT NULL CHECK (yield_rate >= 0),
  term_days integer NOT NULL CHECK (term_days > 0),
  matures_at timestamptz NOT NULL,
  claimed_at timestamptz,
  principal_paid numeric(20,3) NOT NULL DEFAULT 0,
  yield_paid numeric(20,3) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coin_gift_vouchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  claimed_by_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  code_hash text NOT NULL UNIQUE,
  amount numeric(20,3) NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','claimed','cancelled','expired')),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS commodity_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  side text NOT NULL CHECK (side IN ('buy','sell')),
  item_id text NOT NULL,
  unit_price numeric(20,3) NOT NULL CHECK (unit_price > 0),
  quantity_original integer NOT NULL CHECK (quantity_original > 0),
  quantity_remaining integer NOT NULL CHECK (quantity_remaining >= 0),
  escrow_coins numeric(20,3) NOT NULL DEFAULT 0 CHECK (escrow_coins >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','filled','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_coin_bonds_owner ON coin_bonds(steam_id, claimed_at, matures_at);
CREATE INDEX IF NOT EXISTS idx_coin_gifts_sender ON coin_gift_vouchers(sender_steam_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_coin_gifts_recipient ON coin_gift_vouchers(recipient_steam_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_commodity_orders_book ON commodity_orders(item_id, side, status, unit_price, created_at);
CREATE INDEX IF NOT EXISTS idx_transactions_receipts ON transactions(steam_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS user_settings (
  steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Privacy-minimized third-party age assurance. The application stores only a
-- pass/fail assertion and an HMAC reference to the vendor session. Identity
-- documents, selfies, dates of birth, and extracted identity data stay with
-- the selected verification vendor.
CREATE TABLE IF NOT EXISTS age_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  provider text NOT NULL,
  provider_session_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  age_threshold smallint NOT NULL DEFAULT 18,
  assurance_method text,
  verified_at timestamptz,
  expires_at timestamptz,
  last_event_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_session_hash),
  CHECK (status IN ('pending', 'approved', 'declined', 'review', 'expired', 'abandoned'))
);

CREATE INDEX IF NOT EXISTS age_verifications_account_status_idx
  ON age_verifications (account_id, status, expires_at DESC);
-- Age assurance is backend-only; browser Data API roles receive no access.
ALTER TABLE age_verifications ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE age_verifications FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE age_verifications FROM authenticated';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS daily_spins (
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  spin_type text NOT NULL DEFAULT 'day',
  last_spin timestamptz,
  spin_count integer NOT NULL DEFAULT 0,
  total_won numeric(20,3) NOT NULL DEFAULT 0,
  streak integer NOT NULL DEFAULT 0,
  PRIMARY KEY (steam_id, spin_type)
);

CREATE TABLE IF NOT EXISTS pachinko_scores (
  id bigserial PRIMARY KEY,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  score numeric(20,3) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shop_items (
  id text PRIMARY KEY,
  item_id text NOT NULL,
  name text NOT NULL,
  type text NOT NULL DEFAULT 'item',
  price numeric(20,3) NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS active_effects (
  id bigserial PRIMARY KEY,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  effect_type text NOT NULL,
  multiplier numeric(12,5) NOT NULL DEFAULT 1,
  remaining_uses integer,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE active_effects ALTER COLUMN remaining_uses DROP NOT NULL;
DELETE FROM active_effects a
USING active_effects b
WHERE a.steam_id = b.steam_id
  AND a.effect_type = b.effect_type
  AND a.id > b.id;
CREATE UNIQUE INDEX IF NOT EXISTS ux_active_effects_steam_type ON active_effects(steam_id, effect_type);

CREATE TABLE IF NOT EXISTS profile_identity_claims (
  inventory_instance_id uuid PRIMARY KEY,
  claim_type text NOT NULL CHECK (claim_type IN ('display_name', 'vanity_url')),
  claim_value text NOT NULL,
  normalized_value text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (claim_type, normalized_value)
);

CREATE TABLE IF NOT EXISTS friends (
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  friend_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (steam_id, friend_steam_id),
  CHECK (steam_id <> friend_steam_id)
);

CREATE TABLE IF NOT EXISTS trade_follows (
  follower_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  followed_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_steam_id, followed_steam_id),
  CHECK (follower_steam_id <> followed_steam_id)
);

CREATE TABLE IF NOT EXISTS trade_candidate_hides (
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  hidden_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (steam_id, hidden_steam_id),
  CHECK (steam_id <> hidden_steam_id)
);

CREATE TABLE IF NOT EXISTS player_emotes (
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  emote_name text NOT NULL,
  count integer NOT NULL DEFAULT 0,
  icon_url text,
  market_hash_name text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (steam_id, emote_name)
);

ALTER TABLE player_emotes
  ADD COLUMN IF NOT EXISTS icon_url text,
  ADD COLUMN IF NOT EXISTS market_hash_name text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS chat_messages (
  id bigserial PRIMARY KEY,
  steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  channel text NOT NULL DEFAULT 'general',
  recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  message_kind text NOT NULL DEFAULT 'message',
  body text NOT NULL,
  emotes jsonb NOT NULL DEFAULT '[]'::jsonb,
  gif_url text,
  link_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  moderation_status text NOT NULL DEFAULT 'visible',
  moderation_reason text,
  moderated_by text REFERENCES players(steam_id) ON DELETE SET NULL,
  moderated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  deleted_at timestamptz
);

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS message_kind text NOT NULL DEFAULT 'message',
  ADD COLUMN IF NOT EXISTS gif_url text,
  ADD COLUMN IF NOT EXISTS link_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'visible',
  ADD COLUMN IF NOT EXISTS moderation_reason text,
  ADD COLUMN IF NOT EXISTS moderated_by text REFERENCES players(steam_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS moderated_at timestamptz,
  ADD COLUMN IF NOT EXISTS edited_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE TABLE IF NOT EXISTS chat_dm_threads (
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  contact_account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL DEFAULT now(),
  last_opened_at timestamptz,
  last_message_at timestamptz,
  PRIMARY KEY (account_id, contact_account_id),
  CHECK (account_id <> contact_account_id)
);

CREATE TABLE IF NOT EXISTS chat_reactions (
  message_id bigint NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  emote_name text NOT NULL,
  emote_code text NOT NULL,
  icon_url text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, steam_id, emote_name)
);

CREATE TABLE IF NOT EXISTS chat_moderators (
  steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  granted_by text REFERENCES players(steam_id) ON DELETE SET NULL,
  can_moderate boolean NOT NULL DEFAULT true,
  can_ban boolean NOT NULL DEFAULT true,
  granted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chat_bans (
  steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  banned_by text REFERENCES players(steam_id) ON DELETE SET NULL,
  reason text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chat_blocked_terms (
  term text PRIMARY KEY,
  category text NOT NULL DEFAULT 'abuse',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_player_emotes_steam_updated
  ON player_emotes(steam_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_created
  ON chat_messages(created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_chat_messages_channel_created
  ON chat_messages(channel, created_at DESC)
  WHERE recipient_steam_id IS NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_chat_messages_dm_created
  ON chat_messages(steam_id, recipient_steam_id, created_at DESC)
  WHERE recipient_steam_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_chat_dm_threads_account_recent
  ON chat_dm_threads(account_id, last_opened_at DESC, last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_dm_threads_contact
  ON chat_dm_threads(contact_account_id);

CREATE INDEX IF NOT EXISTS idx_chat_reactions_message
  ON chat_reactions(message_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_bans_expires
  ON chat_bans(expires_at);

CREATE INDEX IF NOT EXISTS idx_chat_blocked_terms_enabled
  ON chat_blocked_terms(enabled);

CREATE TABLE IF NOT EXISTS b1_inventory_cache (
  steam_inventory_id text PRIMARY KEY,
  account_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  b1_count integer NOT NULL DEFAULT 0,
  emotes jsonb NOT NULL DEFAULT '{}'::jsonb,
  synced_at timestamptz,
  sync_status text NOT NULL DEFAULT 'pending',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_config (
  key text PRIMARY KEY,
  value text,
  description text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO app_config (key, value, description)
VALUES
  ('b1_classid', '2077366083', 'Steam Community :B1: class ID for app 753 context 6'),
  ('arcade_collection', 'Season 0 Collection', 'Current cosmetic catalog collection')
ON CONFLICT (key) DO UPDATE
SET value = EXCLUDED.value, description = EXCLUDED.description, updated_at = now();

CREATE TABLE IF NOT EXISTS "session" (
  sid varchar NOT NULL PRIMARY KEY,
  sess json NOT NULL,
  expire timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS user_loadout (
  steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  ball_item_id text NOT NULL DEFAULT 'clash',
  ball_instance_id uuid,
  trail_item_id text NOT NULL DEFAULT 'none',
  trail_instance_id uuid,
  cue_item_id text NOT NULL DEFAULT 'defaultCue',
  cue_instance_id uuid,
  cue_ball_item_id text NOT NULL DEFAULT 'defaultCueBall',
  cue_ball_instance_id uuid,
  felt_item_id text NOT NULL DEFAULT 'greenFelt',
  felt_instance_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE user_loadout
  ADD COLUMN IF NOT EXISTS ball_instance_id uuid,
  ADD COLUMN IF NOT EXISTS trail_instance_id uuid,
  ADD COLUMN IF NOT EXISTS cue_instance_id uuid,
  ADD COLUMN IF NOT EXISTS cue_ball_instance_id uuid,
  ADD COLUMN IF NOT EXISTS felt_instance_id uuid;

CREATE TABLE IF NOT EXISTS auction_listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  item_id text NOT NULL,
  price numeric(20,3) NOT NULL CHECK (price > 0),
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  sold_at timestamptz,
  buyer_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  inventory_instance_id uuid
);

CREATE TABLE IF NOT EXISTS buy_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  item_id text NOT NULL,
  price numeric(20,3) NOT NULL CHECK (price > 0),
  status text NOT NULL DEFAULT 'active',
  escrowed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  filled_at timestamptz,
  seller_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS clicker_stats (
  steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  clicks bigint NOT NULL DEFAULT 0,
  pending numeric(20,3) NOT NULL DEFAULT 0,
  prestige integer NOT NULL DEFAULT 0,
  mastery integer NOT NULL DEFAULT 0,
  upgrades jsonb NOT NULL DEFAULT '{}'::jsonb,
  total_earned numeric(20,3) NOT NULL DEFAULT 0,
  last_tick_at timestamptz NOT NULL DEFAULT now(),
  last_claim_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE clicker_stats
  ADD COLUMN IF NOT EXISTS upgrades jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS total_earned numeric(20,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_tick_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS inventory_trade_up_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  signer_username text NOT NULL,
  input_instance_ids uuid[] NOT NULL,
  input_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  output_instance_id uuid,
  output_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  accepted_terms_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS arcade_mines_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  bet numeric(20,3) NOT NULL CHECK (bet > 0),
  mine_count integer NOT NULL CHECK (mine_count BETWEEN 1 AND 24),
  mine_positions integer[] NOT NULL,
  revealed_positions integer[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','lost','cashed_out')),
  payout numeric(20,3) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_arcade_mines_player_active
  ON arcade_mines_sessions (steam_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS arcade_crash_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  bet numeric(20,3) NOT NULL CHECK (bet > 0),
  crash_point numeric(12,6) NOT NULL CHECK (crash_point >= 1),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','crashed','cashed_out')),
  cashout_multiplier numeric(12,6),
  payout numeric(20,3) NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_arcade_crash_player_active
  ON arcade_crash_sessions (steam_id, status, started_at DESC);

CREATE TABLE IF NOT EXISTS arcade_pool_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  mode text NOT NULL DEFAULT '8-ball',
  opponent text NOT NULL DEFAULT 'bot:normal',
  stake numeric(20,3) NOT NULL DEFAULT 0,
  reward numeric(20,3) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','won','lost','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_arcade_pool_player_active
  ON arcade_pool_sessions (steam_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS arcade_typing_results (
  id bigserial PRIMARY KEY,
  challenge_id uuid NOT NULL UNIQUE,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('time','sprint','quote')),
  difficulty text NOT NULL CHECK (difficulty IN ('normal','expert','master')),
  duration_ms integer NOT NULL CHECK (duration_ms BETWEEN 1000 AND 600000),
  chars_typed integer NOT NULL DEFAULT 0,
  correct_chars integer NOT NULL DEFAULT 0,
  errors integer NOT NULL DEFAULT 0,
  wpm numeric(8,2) NOT NULL DEFAULT 0,
  raw_wpm numeric(8,2) NOT NULL DEFAULT 0,
  accuracy numeric(6,2) NOT NULL DEFAULT 0,
  consistency numeric(6,2) NOT NULL DEFAULT 0,
  completed boolean NOT NULL DEFAULT false,
  ranked boolean NOT NULL DEFAULT false,
  input_device text NOT NULL DEFAULT 'desktop' CHECK (input_device IN ('desktop','mobile')),
  reward numeric(20,3) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE arcade_typing_results
  ADD COLUMN IF NOT EXISTS input_device text NOT NULL DEFAULT 'desktop';

CREATE INDEX IF NOT EXISTS idx_arcade_typing_player_time
  ON arcade_typing_results (steam_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_arcade_typing_ranked_wpm
  ON arcade_typing_results (wpm DESC, created_at ASC)
  WHERE ranked = true;

CREATE TABLE IF NOT EXISTS pool_matches (
  id bigserial PRIMARY KEY,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  opponent text,
  mode text NOT NULL DEFAULT '8-ball',
  won boolean NOT NULL DEFAULT false,
  stake numeric(20,3) NOT NULL DEFAULT 0,
  reward numeric(20,3) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_activity_log (
  id bigserial PRIMARY KEY,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  action text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS trade_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_user text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  to_user text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  from_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  to_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_user <> to_user)
);

CREATE TABLE IF NOT EXISTS daily_quests (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  quest_type text NOT NULL,
  target integer NOT NULL DEFAULT 1,
  reward_coins numeric(20,3) NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS user_daily_quests (
  id bigserial PRIMARY KEY,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  quest_id bigint NOT NULL REFERENCES daily_quests(id) ON DELETE CASCADE,
  quest_date date NOT NULL DEFAULT current_date,
  progress integer NOT NULL DEFAULT 0,
  completed boolean NOT NULL DEFAULT false,
  claimed boolean NOT NULL DEFAULT false,
  UNIQUE (steam_id, quest_id, quest_date)
);

CREATE TABLE IF NOT EXISTS achievements (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'General',
  achievement_type text,
  target integer NOT NULL DEFAULT 1,
  reward numeric(20,3) NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS user_achievements (
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  achievement_id bigint NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
  progress integer NOT NULL DEFAULT 0,
  completed boolean NOT NULL DEFAULT false,
  completed_at timestamptz,
  PRIMARY KEY (steam_id, achievement_id)
);

CREATE TABLE IF NOT EXISTS lottery_draws (
  id bigserial PRIMARY KEY,
  name text NOT NULL DEFAULT 'Lottery',
  ticket_price numeric(20,3) NOT NULL DEFAULT 10,
  jackpot numeric(20,3) NOT NULL DEFAULT 500,
  tickets_sold integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  draw_date timestamptz,
  winner_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  winning_numbers jsonb,
  payout_total numeric(20,3) NOT NULL DEFAULT 0,
  rollover_amount numeric(20,3) NOT NULL DEFAULT 0,
  rollover_applied boolean NOT NULL DEFAULT false,
  settled_at timestamptz
);

CREATE TABLE IF NOT EXISTS lottery_tickets (
  id bigserial PRIMARY KEY,
  draw_id text NOT NULL,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  numbers jsonb NOT NULL DEFAULT '[]'::jsonb,
  purchased_at timestamptz NOT NULL DEFAULT now(),
  matches smallint,
  prize_amount numeric(20,3) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS lottery_contributions (
  id bigserial PRIMARY KEY,
  draw_id text,
  steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  amount numeric(20,3) NOT NULL CHECK (amount > 0),
  source text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE lottery_tickets
  ADD COLUMN IF NOT EXISTS draw_id text,
  ADD COLUMN IF NOT EXISTS steam_id text REFERENCES players(steam_id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS numbers jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS purchased_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS matches smallint,
  ADD COLUMN IF NOT EXISTS prize_amount numeric(20,3) NOT NULL DEFAULT 0;

ALTER TABLE lottery_contributions
  ADD COLUMN IF NOT EXISTS draw_id text,
  ADD COLUMN IF NOT EXISTS steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS amount numeric(20,3) NOT NULL DEFAULT 0.100,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'economy_sink',
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE lottery_draws
  ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT 'Lottery',
  ADD COLUMN IF NOT EXISTS ticket_price numeric(20,3) NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS jackpot numeric(20,3) NOT NULL DEFAULT 500,
  ADD COLUMN IF NOT EXISTS tickets_sold integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS draw_date timestamptz,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS winner_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS winning_numbers jsonb,
  ADD COLUMN IF NOT EXISTS payout_total numeric(20,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rollover_amount numeric(20,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rollover_applied boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS settled_at timestamptz;

CREATE TABLE IF NOT EXISTS weekly_leaderboard (
  week_start date NOT NULL,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  rank integer NOT NULL,
  prize numeric(20,3) NOT NULL DEFAULT 0,
  balance_snapshot numeric(20,3) NOT NULL DEFAULT 0,
  PRIMARY KEY (week_start, steam_id)
);

-- Widen legacy Steam-only identifiers before creating new foreign keys. Child
-- columns come first so old varchar account keys can be upgraded safely.
DO $startup$
DECLARE
  column_ref record;
BEGIN
  FOR column_ref IN
    SELECT *
    FROM (VALUES
      ('auth_identities', 'provider_user_id'),
      ('auth_identities', 'account_id'),
      ('web_sessions', 'steam_id'),
      ('integration_access_tokens', 'account_id'),
      ('integration_access_tokens', 'provider_user_id'),
      ('webfishing_profiles', 'account_id'),
      ('webfishing_profiles', 'provider_user_id'),
      ('user_settings', 'steam_id'),
      ('user_inventory', 'steam_id'),
      ('user_loadout', 'steam_id'),
      ('daily_spins', 'steam_id'),
      ('clicker_stats', 'steam_id'),
      ('pool_matches', 'steam_id'),
      ('arcade_pool_sessions', 'steam_id'),
      ('arcade_typing_results', 'steam_id'),
      ('user_activity_log', 'steam_id'),
      ('trade_offers', 'from_user'),
      ('trade_offers', 'to_user'),
      ('auction_listings', 'seller_steam_id'),
      ('auction_listings', 'buyer_steam_id'),
      ('buy_orders', 'buyer_steam_id'),
      ('buy_orders', 'seller_steam_id'),
      ('transactions', 'steam_id'),
      ('promo_code_redemptions', 'steam_id'),
      ('pachinko_scores', 'steam_id'),
      ('player_emotes', 'steam_id'),
      ('chat_messages', 'steam_id'),
      ('active_effects', 'steam_id'),
      ('friends', 'steam_id'),
      ('friends', 'friend_steam_id'),
      ('user_daily_quests', 'steam_id'),
      ('user_achievements', 'steam_id'),
      ('lottery_tickets', 'steam_id'),
      ('lottery_contributions', 'steam_id'),
      ('weekly_leaderboard', 'steam_id'),
      ('locked_launch_configs', 'account_id'),
      ('locked_launch_sessions', 'account_id'),
      ('players', 'steam_id')
    ) AS refs(table_name, column_name)
  LOOP
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = column_ref.table_name
        AND column_name = column_ref.column_name
        AND data_type <> 'text'
    ) THEN
      EXECUTE format(
        'ALTER TABLE %I.%I ALTER COLUMN %I TYPE text USING %I::text',
        current_schema(),
        column_ref.table_name,
        column_ref.column_name,
        column_ref.column_name
      );
    END IF;
  END LOOP;
END
$startup$;

ALTER TABLE players
  ADD COLUMN IF NOT EXISTS uid bigint,
  ADD COLUMN IF NOT EXISTS is_bot boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS sar_level integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sar_level_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS sar_level_sync_status text,
  ADD COLUMN IF NOT EXISTS sar_level_source text,
  ADD COLUMN IF NOT EXISTS gknuckle_bugz integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS login_username text,
  ADD COLUMN IF NOT EXISTS login_username_normalized text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS email_normalized text,
  ADD COLUMN IF NOT EXISTS password_hash text,
  ADD COLUMN IF NOT EXISTS password_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS phone_e164 text,
  ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS totp_secret_cipher text,
  ADD COLUMN IF NOT EXISTS totp_enabled_at timestamptz,
  ADD COLUMN IF NOT EXISTS totp_last_counter bigint,
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS inactivity_tax_last_at timestamptz,
  ADD COLUMN IF NOT EXISTS inactivity_tax_total numeric(20,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS inactivity_tax_days integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS vanity_slug text,
  ADD COLUMN IF NOT EXISTS profile_bio text,
  ADD COLUMN IF NOT EXISTS profile_showcase_item text,
  ADD COLUMN IF NOT EXISTS chaotic_integrations jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS hide_from_leaderboard boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS banned_at timestamptz,
  ADD COLUMN IF NOT EXISTS ban_reason text,
  ADD COLUMN IF NOT EXISTS banned_by text REFERENCES players(steam_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deletion_notice text,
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

DO $startup$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'players_gknuckle_bugz_range'
      AND conrelid = 'players'::regclass
  ) THEN
    ALTER TABLE players ADD CONSTRAINT players_gknuckle_bugz_range
      CHECK (gknuckle_bugz BETWEEN 0 AND 999);
  END IF;
END
$startup$;

CREATE TABLE IF NOT EXISTS gknuckle_bugz_events (
  event_id text PRIMARY KEY CHECK (char_length(event_id) BETWEEN 8 AND 160),
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  steam_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('cash_in', 'save', 'mill')),
  amount integer NOT NULL DEFAULT 0,
  bugz_before integer NOT NULL CHECK (bugz_before BETWEEN 0 AND 999),
  bugz_after integer NOT NULL CHECK (bugz_after BETWEEN 0 AND 999),
  coins_awarded numeric(20,3) NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_gknuckle_bugz_events_account_created
  ON gknuckle_bugz_events(account_id, created_at DESC);

ALTER TABLE gknuckle_bugz_events ENABLE ROW LEVEL SECURITY;

WITH numbered AS (
  SELECT steam_id, ROW_NUMBER() OVER (ORDER BY created_at ASC NULLS LAST, steam_id ASC) AS next_uid
  FROM players
  WHERE uid IS NULL
)
UPDATE players p
SET uid = numbered.next_uid
FROM numbered
WHERE p.steam_id = numbered.steam_id;

SELECT setval('player_uid_seq', GREATEST(COALESCE((SELECT MAX(uid) FROM players), 0) + 1, 1), false);

ALTER TABLE players
  ALTER COLUMN uid SET DEFAULT nextval('player_uid_seq');

ALTER TABLE b1_inventory_cache
  ADD COLUMN IF NOT EXISTS account_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS b1_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS emotes jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS sync_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS auth_identities (
  provider text NOT NULL,
  provider_user_id text NOT NULL,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  username text,
  avatar text,
  email text,
  email_normalized text,
  display_on_profile boolean NOT NULL DEFAULT true,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  linked_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_user_id)
);

-- Twitch linking: widen only the legacy provider check, preserving existing providers.
-- No account rows, OAuth credentials, RLS policies, or grants are changed.
DO $twitch_provider_check$
DECLARE
  existing_check text;
  accepts_twitch boolean;
BEGIN
  SELECT pg_get_expr(conbin, conrelid)
    INTO existing_check
    FROM pg_constraint
    WHERE conrelid = 'auth_identities'::regclass
      AND conname = 'auth_identities_provider_check'
      AND contype = 'c';

  -- Fresh installations have no provider CHECK; runtime validates providers.
  IF existing_check IS NOT NULL THEN
    EXECUTE format(
      'SELECT (%s) FROM (VALUES (%L::text)) AS candidate(provider)',
      existing_check, 'twitch'
    ) INTO accepts_twitch;

    IF accepts_twitch IS DISTINCT FROM true THEN
      ALTER TABLE auth_identities DROP CONSTRAINT auth_identities_provider_check;
      EXECUTE format(
        'ALTER TABLE auth_identities ADD CONSTRAINT auth_identities_provider_check CHECK ((%s) OR provider = %L)',
        existing_check, 'twitch'
      );
    END IF;
  END IF;
END
$twitch_provider_check$;

-- X linking: preserve existing providers; fresh installs need no CHECK.
DO $x_provider_check$
DECLARE
  existing_check text;
  accepts_x boolean;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO existing_check
  FROM pg_constraint
  WHERE conrelid = 'auth_identities'::regclass
    AND conname = 'auth_identities_provider_check' AND contype = 'c';
  IF existing_check IS NOT NULL THEN
    EXECUTE format('SELECT (%s) FROM (VALUES (%L::text)) AS candidate(provider)', existing_check, 'x') INTO accepts_x;
    IF accepts_x IS DISTINCT FROM true THEN
      ALTER TABLE auth_identities DROP CONSTRAINT auth_identities_provider_check;
      EXECUTE format('ALTER TABLE auth_identities ADD CONSTRAINT auth_identities_provider_check CHECK ((%s) OR provider = %L)', existing_check, 'x');
    END IF;
  END IF;
END
$x_provider_check$;

-- DeviantArt and Fanvue linking. Widen a legacy provider check only.
-- Weasyl is intentionally absent: its OAuth routes were removed upstream.
DO $creator_oauth_provider_check$
DECLARE
  existing_check text;
  provider_name text;
  accepts boolean;
BEGIN
  FOREACH provider_name IN ARRAY ARRAY['deviantart', 'fanvue']
  LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO existing_check
    FROM pg_constraint
    WHERE conrelid = 'auth_identities'::regclass
      AND conname = 'auth_identities_provider_check' AND contype = 'c';
    IF existing_check IS NULL THEN
      EXIT;
    END IF;
    EXECUTE format(
      'SELECT (%s) FROM (VALUES (%L::text)) AS candidate(provider)',
      existing_check, provider_name
    ) INTO accepts;
    IF accepts IS DISTINCT FROM true THEN
      ALTER TABLE auth_identities DROP CONSTRAINT auth_identities_provider_check;
      EXECUTE format(
        'ALTER TABLE auth_identities ADD CONSTRAINT auth_identities_provider_check CHECK ((%s) OR provider = %L)',
        existing_check, provider_name
      );
    END IF;
  END LOOP;
END
$creator_oauth_provider_check$;

ALTER TABLE auth_identities
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS avatar text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS email_normalized text,
  ADD COLUMN IF NOT EXISTS display_on_profile boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS linked_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz NOT NULL DEFAULT now();

UPDATE auth_identities
SET display_on_profile = false
WHERE provider = 'google' AND display_on_profile = true;

CREATE TABLE IF NOT EXISTS account_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  code_hash text NOT NULL UNIQUE,
  code_cipher text,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);

ALTER TABLE account_recovery_codes
  ADD COLUMN IF NOT EXISTS code_cipher text;

CREATE TABLE IF NOT EXISTS account_recovery_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  method text NOT NULL CHECK (method IN ('email', 'sms', 'phone_verify')),
  secret_hash text NOT NULL,
  delivery_target text,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);

CREATE TABLE IF NOT EXISTS auth_totp_setups (
  account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  secret_cipher text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_two_factor_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  provider text NOT NULL,
  challenge_hash text NOT NULL UNIQUE,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_recovery_codes_account_unused
  ON account_recovery_codes(account_id, created_at DESC) WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_recovery_challenges_account_method
  ON account_recovery_challenges(account_id, method, created_at DESC);
CREATE INDEX IF NOT EXISTS auth_two_factor_challenges_account_idx
  ON auth_two_factor_challenges(account_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_players_phone_verified_unique
  ON players(phone_e164) WHERE phone_e164 IS NOT NULL AND phone_verified_at IS NOT NULL;

INSERT INTO b1_inventory_cache (steam_inventory_id, account_id, b1_count, synced_at, sync_status, updated_at)
SELECT DISTINCT ON (COALESCE(ai.provider_user_id, p.steam_id))
       COALESCE(ai.provider_user_id, p.steam_id) AS steam_inventory_id,
       p.steam_id AS account_id,
       COALESCE(p.b1_count, 0) AS b1_count,
       p.b1_last_synced AS synced_at,
       COALESCE(p.b1_sync_status, CASE WHEN p.b1_last_synced IS NULL THEN 'pending' ELSE 'cached' END) AS sync_status,
       now() AS updated_at
FROM players p
LEFT JOIN auth_identities ai
  ON ai.account_id = p.steam_id
 AND ai.provider = 'steam'
WHERE COALESCE(ai.provider_user_id, p.steam_id) IS NOT NULL
ORDER BY COALESCE(ai.provider_user_id, p.steam_id), p.b1_last_synced DESC NULLS LAST
ON CONFLICT (steam_inventory_id) DO UPDATE
SET account_id = COALESCE(EXCLUDED.account_id, b1_inventory_cache.account_id),
    b1_count = GREATEST(EXCLUDED.b1_count, b1_inventory_cache.b1_count),
    synced_at = COALESCE(EXCLUDED.synced_at, b1_inventory_cache.synced_at),
    sync_status = COALESCE(EXCLUDED.sync_status, b1_inventory_cache.sync_status),
    updated_at = now();

CREATE UNIQUE INDEX IF NOT EXISTS ux_auth_identities_provider_user
  ON auth_identities(provider, provider_user_id);

CREATE TABLE IF NOT EXISTS web_sessions (
  token text PRIMARY KEY,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '24 hours'),
  last_seen_at timestamptz,
  user_agent text,
  ip_address text,
  browser_name text,
  device_name text
);

ALTER TABLE web_sessions
  ADD COLUMN IF NOT EXISTS expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '24 hours'),
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
  ADD COLUMN IF NOT EXISTS user_agent text,
  ADD COLUMN IF NOT EXISTS ip_address text,
  ADD COLUMN IF NOT EXISTS browser_name text,
  ADD COLUMN IF NOT EXISTS device_name text;

CREATE TABLE IF NOT EXISTS integration_access_tokens (
  id text PRIMARY KEY,
  provider text NOT NULL,
  provider_user_id text NOT NULL,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  device_id text,
  display_name text,
  scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  token_expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '180 days'),
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE integration_access_tokens
  ADD COLUMN IF NOT EXISTS provider_user_id text,
  ADD COLUMN IF NOT EXISTS device_id text,
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
  ADD COLUMN IF NOT EXISTS token_expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '180 days'),
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DROP TABLE IF EXISTS integration_save_mirrors;

CREATE TABLE IF NOT EXISTS webfishing_profiles (
  account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  provider_user_id text NOT NULL,
  profile_slot text NOT NULL DEFAULT 'cloud',
  status text NOT NULL DEFAULT 'illicit_profile',
  avatar_loadout jsonb NOT NULL DEFAULT '{}'::jsonb,
  server_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  tutorial_skipped boolean NOT NULL DEFAULT true,
  local_save_deleted_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_synced_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE webfishing_profiles
  ADD COLUMN IF NOT EXISTS provider_user_id text,
  ADD COLUMN IF NOT EXISTS profile_slot text NOT NULL DEFAULT 'cloud',
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'illicit_profile',
  ADD COLUMN IF NOT EXISTS avatar_loadout jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS server_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS tutorial_skipped boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS local_save_deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE webfishing_profiles ALTER COLUMN profile_slot SET DEFAULT 'cloud';
UPDATE webfishing_profiles SET profile_slot = 'cloud' WHERE profile_slot IN ('slot_0', 'slot_4') AND status = 'illicit_profile';

CREATE TABLE IF NOT EXISTS webfishing_item_definitions (
  item_id text PRIMARY KEY,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'cosmetic',
  rarity text NOT NULL DEFAULT 'Common',
  tradable boolean NOT NULL DEFAULT true,
  marketable boolean NOT NULL DEFAULT true,
  repairable boolean NOT NULL DEFAULT true,
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE webfishing_item_definitions
  ADD COLUMN IF NOT EXISTS name text,
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'cosmetic',
  ADD COLUMN IF NOT EXISTS rarity text NOT NULL DEFAULT 'Common',
  ADD COLUMN IF NOT EXISTS tradable boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS marketable boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS repairable boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS webfishing_season_stats (
  season_id text NOT NULL DEFAULT 'season-0',
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  fish_caught bigint NOT NULL DEFAULT 0,
  fish_sold bigint NOT NULL DEFAULT 0,
  total_sales numeric(20,3) NOT NULL DEFAULT 0,
  shop_purchases bigint NOT NULL DEFAULT 0,
  shop_spent numeric(20,3) NOT NULL DEFAULT 0,
  quests_completed bigint NOT NULL DEFAULT 0,
  species_discovered integer NOT NULL DEFAULT 0,
  titles_unlocked integer NOT NULL DEFAULT 0,
  cosmetics_owned integer NOT NULL DEFAULT 0,
  compendium jsonb NOT NULL DEFAULT '{}'::jsonb,
  completed boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season_id, steam_id)
);

ALTER TABLE webfishing_season_stats
  ADD COLUMN IF NOT EXISTS fish_caught bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fish_sold bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_sales numeric(20,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shop_purchases bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shop_spent numeric(20,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS quests_completed bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS species_discovered integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS titles_unlocked integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cosmetics_owned integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS compendium jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS completed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS webfishing_game_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_id text NOT NULL REFERENCES integration_access_tokens(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  provider_user_id text NOT NULL,
  device_id text,
  instance_origin text NOT NULL,
  instance_key text NOT NULL,
  mod_version text,
  game_build text,
  status text NOT NULL DEFAULT 'active',
  event_sequence bigint NOT NULL DEFAULT 0,
  event_nonce_hash text NOT NULL,
  lobby_id text,
  lobby_owner_steam_id text,
  lobby_open boolean NOT NULL DEFAULT false,
  risk_score integer NOT NULL DEFAULT 0,
  risk_reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

ALTER TABLE webfishing_game_sessions
  ADD COLUMN IF NOT EXISTS instance_origin text,
  ADD COLUMN IF NOT EXISTS instance_key text,
  ADD COLUMN IF NOT EXISTS mod_version text,
  ADD COLUMN IF NOT EXISTS game_build text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS event_sequence bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS event_nonce_hash text,
  ADD COLUMN IF NOT EXISTS lobby_id text,
  ADD COLUMN IF NOT EXISTS lobby_owner_steam_id text,
  ADD COLUMN IF NOT EXISTS lobby_open boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS risk_score integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS risk_reason text,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS ended_at timestamptz;

CREATE TABLE IF NOT EXISTS webfishing_economy_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  session_id uuid NOT NULL REFERENCES webfishing_game_sessions(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  sequence bigint NOT NULL,
  event_type text NOT NULL,
  native_item_id text,
  item_id text,
  local_ref text,
  inventory_instance_id uuid,
  quantity integer NOT NULL DEFAULT 1,
  declared_amount numeric(20,3) NOT NULL DEFAULT 0,
  approved_amount numeric(20,3) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending',
  reason text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz,
  UNIQUE (session_id, sequence)
);

ALTER TABLE webfishing_economy_events
  ADD COLUMN IF NOT EXISTS local_ref text,
  ADD COLUMN IF NOT EXISTS inventory_instance_id uuid,
  ADD COLUMN IF NOT EXISTS consumed_at timestamptz;

CREATE TABLE IF NOT EXISTS oauth_tokens (
  provider text NOT NULL,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  access_token_cipher text,
  refresh_token_cipher text,
  expires_at timestamptz,
  scopes text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, account_id)
);

CREATE TABLE IF NOT EXISTS external_api_connections (
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  provider text NOT NULL,
  username text,
  base_url text,
  credential_cipher text,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  display_on_profile boolean NOT NULL DEFAULT true,
  sync_status text NOT NULL DEFAULT 'saved',
  last_verified_at timestamptz,
  last_sync_error text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, provider)
);

CREATE INDEX IF NOT EXISTS external_api_connections_provider_idx
  ON external_api_connections (provider, updated_at DESC);

CREATE TABLE IF NOT EXISTS user_presence (
  account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  game_provider text,
  game_id text,
  game_name text,
  game_url text,
  game_icon_url text,
  game_started_at timestamptz,
  game_earnings_enabled boolean NOT NULL DEFAULT false,
  game_updated_at timestamptz,
  music_provider text,
  music_media_id text,
  music_title text,
  music_artist text,
  music_album text,
  music_artwork_url text,
  music_external_url text,
  music_embed_url text,
  music_duration_ms integer,
  music_position_ms integer,
  music_is_playing boolean NOT NULL DEFAULT false,
  radio_station_uuid text,
  radio_station_name text,
  radio_stream_url text,
  radio_homepage_url text,
  radio_favicon_url text,
  music_updated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE user_presence
  ADD COLUMN IF NOT EXISTS game_icon_url text,
  ADD COLUMN IF NOT EXISTS game_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS game_earnings_enabled boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS user_presence_game_updated_idx ON user_presence (game_updated_at DESC);
CREATE INDEX IF NOT EXISTS user_presence_music_updated_idx ON user_presence (music_updated_at DESC);

CREATE TABLE IF NOT EXISTS locked_launch_configs (
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  game_id text NOT NULL,
  steam_app_id text NOT NULL,
  chaster_lock_id text,
  chaster_required boolean NOT NULL DEFAULT true,
  cs2_share_code_cipher text,
  pishock_zeus_enabled boolean NOT NULL DEFAULT false,
  lovense_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, game_id)
);

ALTER TABLE locked_launch_configs
  ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true;

UPDATE locked_launch_configs
SET chaster_required = false
WHERE chaster_lock_id IS NULL
  AND updated_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';

CREATE TABLE IF NOT EXISTS locked_launch_sessions (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  game_id text NOT NULL,
  steam_app_id text NOT NULL,
  status text NOT NULL DEFAULT 'created',
  chaster_lock_id text,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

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

CREATE TABLE IF NOT EXISTS chasterstrike_demo_logs (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  source_type text NOT NULL CHECK (source_type IN ('upload', 'share_code')),
  file_name text,
  demo_sha256 text NOT NULL,
  player_query text NOT NULL,
  player_steam_id text NOT NULL,
  player_name text NOT NULL,
  map_name text,
  preset text NOT NULL CHECK (preset IN ('merciful', 'balanced', 'strict')),
  stats jsonb NOT NULL DEFAULT '{}'::jsonb,
  planned_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
  chaster_lock_id text,
  action_status text NOT NULL DEFAULT 'pending' CHECK (action_status IN ('pending', 'processing', 'applied', 'partial', 'failed', 'skipped')),
  applied_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
  action_error text,
  analyzed_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  UNIQUE (account_id, demo_sha256, player_steam_id)
);

CREATE INDEX IF NOT EXISTS idx_chasterstrike_demo_logs_account_time
  ON chasterstrike_demo_logs(account_id, analyzed_at DESC);

CREATE TABLE IF NOT EXISTS chasterstrike_share_codes (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  steam_id text NOT NULL,
  share_code_hash text NOT NULL,
  share_code_cipher text NOT NULL,
  share_code_hint text NOT NULL,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'steam_history')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'analyzing', 'analyzed', 'expired', 'failed')),
  analysis_id text REFERENCES chasterstrike_demo_logs(id) ON DELETE SET NULL,
  discovered_at timestamptz NOT NULL DEFAULT now(),
  analyzed_at timestamptz,
  last_attempt_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, share_code_hash)
);

CREATE INDEX IF NOT EXISTS idx_chasterstrike_share_codes_account_status
  ON chasterstrike_share_codes(account_id, status, discovered_at DESC);

CREATE TABLE IF NOT EXISTS chasterstrike_steam_connections (
  account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  steam_id text NOT NULL,
  game_auth_code_cipher text NOT NULL,
  current_share_code_cipher text NOT NULL,
  current_share_code_hash text NOT NULL,
  current_share_code_hint text NOT NULL,
  connection_status text NOT NULL DEFAULT 'ready' CHECK (connection_status IN ('ready', 'needs_attention', 'rate_limited')),
  last_sync_at timestamptz,
  next_sync_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chasterstrike_lock_profiles (
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  lock_id text NOT NULL,
  connected_role text NOT NULL DEFAULT 'wearer' CHECK (connected_role IN ('wearer', 'keyholder', 'visitor')),
  lock_title text,
  lock_status text,
  wearer_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
  keyholder_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, lock_id)
);

CREATE INDEX IF NOT EXISTS idx_chasterstrike_lock_profiles_account_sync
  ON chasterstrike_lock_profiles(account_id, synced_at DESC);

ALTER TABLE user_inventory
  ADD COLUMN IF NOT EXISTS wear_float numeric(6,5) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wear_class text NOT NULL DEFAULT 'vintage',
  ADD COLUMN IF NOT EXISTS instance_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS acquisition_float numeric(6,5),
  ADD COLUMN IF NOT EXISTS repair_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS item_quality text NOT NULL DEFAULT 'vintage',
  ADD COLUMN IF NOT EXISTS paint_index integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS paint_seed integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS broken_at timestamptz;

-- Existing inventory predates float tracking and must remain collectible, not
-- silently become Factory New. New grants explicitly opt into tracked wear.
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
      WHEN item_quality IN ('haunted_standard', 'haunted_genuine', 'haunted_vintage') THEN item_quality
      WHEN wear_class = 'vintage' THEN 'vintage'
      WHEN item_quality NOT IN ('standard', 'genuine', 'vintage') THEN 'standard'
      ELSE item_quality
    END,
    acquisition_float = CASE WHEN wear_class = 'wear' THEN COALESCE(acquisition_float, wear_float) ELSE NULL END,
    broken_at = CASE
      WHEN wear_class = 'wear' AND wear_float >= 1 AND item_quality IN ('standard', 'haunted_standard')
        THEN COALESCE(broken_at, updated_at, now())
      ELSE NULL
    END,
    paint_index = CASE WHEN paint_index = 0 THEN 1 + (abs(hashtext(item_id)::bigint) % 999) ELSE paint_index END,
    paint_seed = CASE WHEN paint_seed = 0 THEN abs(hashtext(instance_id::text)::bigint) % 10000 ELSE paint_seed END;

-- Legacy loadouts only identified a catalog item. Bind each non-default slot
-- after inventory instance IDs exist so identical copies remain independent.
UPDATE user_loadout ul SET ball_instance_id = (
  SELECT ui.instance_id FROM user_inventory ui
  WHERE ui.steam_id = ul.steam_id AND ui.item_id = ul.ball_item_id
    AND ui.status = 'active' AND ui.quantity > 0
  ORDER BY ui.updated_at DESC, ui.instance_id LIMIT 1
)
WHERE ul.ball_instance_id IS NULL AND ul.ball_item_id <> 'clash';

UPDATE user_loadout ul SET trail_instance_id = (
  SELECT ui.instance_id FROM user_inventory ui
  WHERE ui.steam_id = ul.steam_id AND ui.item_id = ul.trail_item_id
    AND ui.status = 'active' AND ui.quantity > 0
  ORDER BY ui.updated_at DESC, ui.instance_id LIMIT 1
)
WHERE ul.trail_instance_id IS NULL AND ul.trail_item_id <> 'none';

UPDATE user_loadout ul SET cue_instance_id = (
  SELECT ui.instance_id FROM user_inventory ui
  WHERE ui.steam_id = ul.steam_id AND ui.item_id = ul.cue_item_id
    AND ui.status = 'active' AND ui.quantity > 0
  ORDER BY ui.updated_at DESC, ui.instance_id LIMIT 1
)
WHERE ul.cue_instance_id IS NULL AND ul.cue_item_id <> 'defaultCue';

UPDATE user_loadout ul SET cue_ball_instance_id = (
  SELECT ui.instance_id FROM user_inventory ui
  WHERE ui.steam_id = ul.steam_id AND ui.item_id = ul.cue_ball_item_id
    AND ui.status = 'active' AND ui.quantity > 0
  ORDER BY ui.updated_at DESC, ui.instance_id LIMIT 1
)
WHERE ul.cue_ball_instance_id IS NULL AND ul.cue_ball_item_id <> 'defaultCueBall';

UPDATE user_loadout ul SET felt_instance_id = (
  SELECT ui.instance_id FROM user_inventory ui
  WHERE ui.steam_id = ul.steam_id AND ui.item_id = ul.felt_item_id
    AND ui.status = 'active' AND ui.quantity > 0
  ORDER BY ui.updated_at DESC, ui.instance_id LIMIT 1
)
WHERE ul.felt_instance_id IS NULL AND ul.felt_item_id <> 'greenFelt';

-- Non-repairable WEBFISHING overlays must never acquire site-side durability.
UPDATE user_inventory
SET wear_class = 'none',
    wear_float = 0,
    acquisition_float = NULL,
    broken_at = NULL
WHERE item_id IN (
  'webfishing:tool:simple_fishing_rod',
  'webfishing:bait:quality_worms',
  'webfishing:collectible:tide_title'
);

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
  CHECK (item_quality IN ('standard', 'genuine', 'vintage', 'default', 'haunted_standard', 'haunted_genuine', 'haunted_vintage'));
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_repair_count_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_repair_count_check CHECK (repair_count >= 0);
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_paint_index_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_paint_index_check CHECK (paint_index >= 0 AND paint_index <= 9999);
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_paint_seed_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_paint_seed_check CHECK (paint_seed >= 0 AND paint_seed <= 9999);

UPDATE user_inventory
SET stackable = true,
    wear_class = 'none', wear_float = 0, acquisition_float = NULL, broken_at = NULL,
    item_quality = 'standard', repair_count = 0, paint_index = 0, paint_seed = 0,
    updated_at = NOW()
WHERE item_id IN (
  'repairKit', 'nameColorChange', 'nameFontChange',
  'coinBooster2x', 'coinBooster3x', 'coinBooster5x', 'coinBooster10x',
  'coinBooster25x', 'coinBooster50x', 'coinBooster100x'
) OR lower(item_id) LIKE '%scratcher';

DROP INDEX IF EXISTS ux_user_inventory_steam_item_status;
INSERT INTO user_inventory
  (steam_id, item_id, quantity, status, source, acquired_at, updated_at, wear_float,
   wear_class, acquisition_float, repair_count, item_quality, paint_index, paint_seed, instance_id, broken_at)
SELECT ui.steam_id, ui.item_id, 1, ui.status, ui.source, ui.acquired_at, ui.updated_at,
       ui.wear_float, ui.wear_class, ui.acquisition_float, ui.repair_count,
       ui.item_quality, ui.paint_index, ui.paint_seed, gen_random_uuid(), ui.broken_at
FROM user_inventory ui
CROSS JOIN LATERAL generate_series(2, ui.quantity) copy_number
WHERE ui.quantity > 1 AND ui.stackable = false;
UPDATE user_inventory SET quantity = 1 WHERE quantity > 1 AND stackable = false;
CREATE UNIQUE INDEX IF NOT EXISTS ux_user_inventory_instance_id ON user_inventory(instance_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_user_inventory_stack
  ON user_inventory(steam_id, item_id, status) WHERE stackable = true;

ALTER TABLE auction_listings
  ADD COLUMN IF NOT EXISTS inventory_instance_id uuid;

CREATE TABLE IF NOT EXISTS promo_codes (
  code text PRIMARY KEY,
  code_hash text,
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

ALTER TABLE promo_codes
  ADD COLUMN IF NOT EXISTS code_hash text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_promo_codes_code_hash
  ON promo_codes(code_hash)
  WHERE code_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS promo_code_redemptions (
  code text NOT NULL REFERENCES promo_codes(code) ON DELETE CASCADE,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  redemption_number integer NOT NULL DEFAULT 1,
  reward_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (code, steam_id, redemption_number)
);

-- Promo codes are intentionally not seeded here. Add real codes privately in
-- Supabase so source access does not reveal active coupons.

CREATE INDEX IF NOT EXISTS idx_promo_redemptions_account
  ON promo_code_redemptions(steam_id, redeemed_at DESC);

-- Remove legacy one-session-per-account constraints. Those constraints block a
-- user from signing in again while an older session row still exists.
DO $startup$
DECLARE
  constraint_ref record;
  index_ref record;
BEGIN
  FOR constraint_ref IN
    SELECT n.nspname AS schema_name, c.relname AS table_name, con.conname AS constraint_name
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'web_sessions'
      AND con.contype = 'u'
      AND (
        SELECT array_agg(a.attname::text ORDER BY a.attname::text)
        FROM unnest(con.conkey) AS k(attnum)
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
      ) = ARRAY['steam_id']
  LOOP
    EXECUTE format(
      'ALTER TABLE %I.%I DROP CONSTRAINT %I',
      constraint_ref.schema_name,
      constraint_ref.table_name,
      constraint_ref.constraint_name
    );
  END LOOP;

  FOR index_ref IN
    SELECT idx.indexrelid::regclass AS index_name
    FROM pg_index idx
    JOIN pg_class tbl ON tbl.oid = idx.indrelid
    JOIN pg_namespace n ON n.oid = tbl.relnamespace
    WHERE n.nspname = current_schema()
      AND tbl.relname = 'web_sessions'
      AND idx.indisunique
      AND NOT idx.indisprimary
      AND (
        SELECT array_agg(a.attname::text ORDER BY a.attname::text)
        FROM unnest(idx.indkey) AS k(attnum)
        JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attnum = k.attnum
        WHERE k.attnum <> 0
      ) = ARRAY['steam_id']
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS %s', index_ref.index_name);
  END LOOP;
END
$startup$;

CREATE UNIQUE INDEX IF NOT EXISTS ux_players_login_username_normalized
  ON players(login_username_normalized)
  WHERE login_username_normalized IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_players_email_normalized
  ON players(email_normalized)
  WHERE email_normalized IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_players_uid
  ON players(uid)
  WHERE uid IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_players_vanity_slug
  ON players(vanity_slug)
  WHERE vanity_slug IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_players_uid_public
  ON players(uid)
  WHERE hide_from_leaderboard = false;

CREATE INDEX IF NOT EXISTS idx_players_uid_active_public
  ON players(uid)
  WHERE hide_from_leaderboard = false AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_b1_inventory_cache_synced
  ON b1_inventory_cache(synced_at NULLS FIRST);

CREATE INDEX IF NOT EXISTS idx_players_username_lower_public
  ON players(lower(username))
  WHERE username IS NOT NULL AND hide_from_leaderboard = false;

CREATE INDEX IF NOT EXISTS idx_players_adult_connection_visibility
  ON players(steam_id)
  WHERE chaster_display_on_profile = true
     OR e621_display_on_profile = true
     OR lovense_display_on_profile = true
     OR pishock_display_on_profile = true;

CREATE INDEX IF NOT EXISTS idx_auth_identities_account_id
  ON auth_identities(account_id);

CREATE INDEX IF NOT EXISTS idx_auth_identities_email_normalized
  ON auth_identities(email_normalized)
  WHERE email_normalized IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_auth_identities_account_display_public
  ON auth_identities(account_id, display_on_profile, provider)
  WHERE display_on_profile = true;

CREATE INDEX IF NOT EXISTS idx_web_sessions_steam_id
  ON web_sessions(steam_id);

CREATE INDEX IF NOT EXISTS idx_oauth_tokens_account_id
  ON oauth_tokens(account_id);

CREATE INDEX IF NOT EXISTS idx_integration_access_tokens_account
  ON integration_access_tokens(account_id, provider, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_integration_access_tokens_provider_user
  ON integration_access_tokens(provider, provider_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_webfishing_profiles_provider_user
  ON webfishing_profiles(provider_user_id, last_synced_at DESC);

CREATE INDEX IF NOT EXISTS idx_webfishing_item_definitions_category
  ON webfishing_item_definitions(category, rarity, item_id);

CREATE INDEX IF NOT EXISTS idx_webfishing_season_stats_seen
  ON webfishing_season_stats(last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_webfishing_sessions_account_active
  ON webfishing_game_sessions(account_id, status, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_webfishing_sessions_instance_lobby
  ON webfishing_game_sessions(instance_key, lobby_open, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_webfishing_events_account_created
  ON webfishing_economy_events(account_id, created_at DESC);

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

CREATE INDEX IF NOT EXISTS idx_locked_launch_sessions_account_id
  ON locked_launch_sessions(account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_locked_launch_events_session_id
  ON locked_launch_events(session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_steam_created
  ON transactions(steam_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_inventory_steam_status
  ON user_inventory(steam_id, status);

CREATE INDEX IF NOT EXISTS idx_user_inventory_broken_expiry
  ON user_inventory(broken_at)
  WHERE status = 'active' AND wear_class = 'wear' AND wear_float >= 1;

CREATE INDEX IF NOT EXISTS idx_auction_listings_status_price
  ON auction_listings(status, price, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_buy_orders_status_price
  ON buy_orders(status, price, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trade_offers_users_status
  ON trade_offers(from_user, to_user, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pachinko_scores_steam_id
  ON pachinko_scores(steam_id);

CREATE INDEX IF NOT EXISTS idx_pool_matches_steam_id
  ON pool_matches(steam_id, created_at DESC);

INSERT INTO lottery_draws (name, ticket_price, jackpot, draw_date, status)
SELECT 'Community Lottery', 10, 500, NOW() + INTERVAL '7 days', 'active'
WHERE NOT EXISTS (
  SELECT 1 FROM lottery_draws WHERE status = 'active'
);

CREATE INDEX IF NOT EXISTS idx_lottery_draws_active
  ON lottery_draws(status, draw_date);

CREATE INDEX IF NOT EXISTS idx_lottery_tickets_draw
  ON lottery_tickets(draw_id, purchased_at DESC);

CREATE INDEX IF NOT EXISTS idx_lottery_contributions_draw
  ON lottery_contributions(draw_id, created_at DESC);

UPDATE players
SET email_normalized = lower(email)
WHERE email IS NOT NULL
  AND email_normalized IS NULL;

UPDATE auth_identities
SET email_normalized = lower(email)
WHERE email IS NOT NULL
  AND email_normalized IS NULL;

UPDATE web_sessions
SET expires_at = created_at + INTERVAL '24 hours'
WHERE expires_at IS NULL;

ALTER TABLE web_sessions
  ALTER COLUMN expires_at SET DEFAULT (now() + INTERVAL '24 hours'),
  ALTER COLUMN expires_at SET NOT NULL;

-- Ensure every legacy 17-digit Steam player has a matching identity without
-- changing balances, inventory, transactions, or account settings.
INSERT INTO auth_identities (
  provider,
  provider_user_id,
  account_id,
  username,
  avatar,
  email,
  email_normalized,
  display_on_profile,
  linked_at,
  last_login_at
)
SELECT
  'steam',
  p.steam_id,
  p.steam_id,
  COALESCE(NULLIF(p.username, ''), 'Steam User'),
  p.avatar,
  p.email,
  p.email_normalized,
  true,
  COALESCE(p.created_at, now()),
  COALESCE(p.last_login_at, now())
FROM players p
WHERE p.steam_id ~ '^[0-9]{17}$'
ON CONFLICT (provider, provider_user_id) DO NOTHING;

UPDATE auth_identities ai
SET account_id = ai.provider_user_id,
    last_login_at = now()
WHERE ai.provider = 'steam'
  AND ai.provider_user_id ~ '^[0-9]{17}$'
  AND NOT EXISTS (
    SELECT 1 FROM players p WHERE p.steam_id = ai.account_id
  )
  AND EXISTS (
    SELECT 1 FROM players p WHERE p.steam_id = ai.provider_user_id
  );

UPDATE players p
SET username = COALESCE(NULLIF(p.username, ''), NULLIF(ai.username, ''), 'Steam User')
FROM auth_identities ai
WHERE ai.provider = 'steam'
  AND ai.provider_user_id = p.steam_id
  AND p.steam_id ~ '^[0-9]{17}$'
  AND (p.username IS NULL OR p.username = '');

DELETE FROM web_sessions
WHERE COALESCE(expires_at, created_at + INTERVAL '30 days') < now();

-- 2026-06-18 continued development: per-instance identity, frozen Vintage
-- catalog promos, Season 0 stats, shared Pachinko activity, and milli-coins.
ALTER TABLE user_inventory
  ADD COLUMN IF NOT EXISTS acquisition_season text NOT NULL DEFAULT 'Pre-Alpha Artifact';
DO $inventory_migration$
DECLARE
  dependency record;
BEGIN
  FOR dependency IN
    SELECT c.conrelid::regclass AS table_name,
           c.conname AS constraint_name,
           child_column.attname AS column_name
    FROM pg_constraint c
    JOIN pg_attribute child_column
      ON child_column.attrelid = c.conrelid
     AND child_column.attnum = c.conkey[1]
    JOIN pg_attribute parent_column
      ON parent_column.attrelid = c.confrelid
     AND parent_column.attnum = c.confkey[1]
    WHERE c.contype = 'f'
      AND c.confrelid = 'items'::regclass
      AND cardinality(c.conkey) = 1
      AND cardinality(c.confkey) = 1
      AND parent_column.attname = 'id'
  LOOP
    EXECUTE format(
      'ALTER TABLE %s DROP CONSTRAINT %I',
      dependency.table_name,
      dependency.constraint_name
    );
    EXECUTE format(
      'ALTER TABLE %s ALTER COLUMN %I TYPE text USING %I::text',
      dependency.table_name,
      dependency.column_name,
      dependency.column_name
    );
  END LOOP;
END
$inventory_migration$;

ALTER TABLE user_inventory ALTER COLUMN item_id TYPE text USING item_id::text;
ALTER TABLE shop_items ALTER COLUMN item_id TYPE text USING item_id::text;
ALTER TABLE items ALTER COLUMN id DROP DEFAULT;
ALTER TABLE items ALTER COLUMN id TYPE text USING id::text;
ALTER TABLE items
  ADD COLUMN IF NOT EXISTS domain text NOT NULL DEFAULT 'Arcade',
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'Collectible',
  ADD COLUMN IF NOT EXISTS stack_policy text NOT NULL DEFAULT 'instance',
  ADD COLUMN IF NOT EXISTS collection_key text,
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS progression jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE items DROP CONSTRAINT IF EXISTS items_stack_policy_check;
ALTER TABLE items ADD CONSTRAINT items_stack_policy_check CHECK (stack_policy IN ('instance', 'stack', 'material'));
UPDATE items
SET domain = CASE
      WHEN id::text LIKE 'webfishing:%' OR type LIKE 'webfishing_%' THEN 'WEBFISHING'
      WHEN type IN ('cue', 'cue_ball', 'felt') THEN 'Pool'
      WHEN type = 'idler_utility' THEN 'Idler'
      ELSE COALESCE(NULLIF(domain, ''), 'Arcade')
    END,
    category = CASE
      WHEN type IN ('utility', 'idler_utility', 'scratcher', 'lottery_ticket', 'webfishing_bait') THEN 'Utility'
      WHEN type IN ('cue', 'webfishing_tool') THEN 'Equipment'
      WHEN type IN ('ball', 'cue_ball', 'trail', 'felt', 'webfishing_cosmetic') THEN 'Style'
      ELSE COALESCE(NULLIF(category, ''), 'Collectible')
    END,
    collection_key = COALESCE(NULLIF(collection_key, ''),
      CASE
        WHEN id::text LIKE 'webfishing:%' OR type LIKE 'webfishing_%' THEN 'webfishing'
        WHEN type IN ('cue', 'cue_ball', 'felt') THEN 'pool'
        WHEN type = 'idler_utility' THEN 'idler'
        ELSE 'arcade'
      END);
UPDATE items
SET stack_policy = 'stack', category = 'Utility'
WHERE id IN (
  'repairKit', 'nameColorChange', 'nameFontChange',
  'coinBooster2x', 'coinBooster3x', 'coinBooster5x', 'coinBooster10x',
  'coinBooster25x', 'coinBooster50x', 'coinBooster100x'
) OR lower(id) LIKE '%scratcher';
ALTER TABLE user_inventory
  ADD COLUMN IF NOT EXISTS favorite boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS protected boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS nickname text,
  ADD COLUMN IF NOT EXISTS binding text NOT NULL DEFAULT 'unbound',
  ADD COLUMN IF NOT EXISTS mastery_xp bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS mastery_level integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS use_count bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS traits jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_used_at timestamptz;
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_binding_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_binding_check CHECK (binding IN ('unbound', 'account', 'game'));
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_mastery_level_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_mastery_level_check CHECK (mastery_level BETWEEN 1 AND 100);
UPDATE user_inventory
SET favorite = false, protected = false, nickname = NULL, binding = 'unbound',
    mastery_xp = 0, mastery_level = 1, use_count = 0, traits = '{}'::jsonb,
    last_used_at = NULL, acquisition_season = 'Season 0'
WHERE stackable = true;
UPDATE user_inventory
SET provenance = jsonb_build_object(
      'origin', COALESCE(NULLIF(source, ''), 'legacy'),
      'firstOwner', steam_id,
      'backfilled', true
    )
WHERE provenance IS NULL OR provenance = '{}'::jsonb;

CREATE TABLE IF NOT EXISTS inventory_materials (
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  material_id text NOT NULL,
  quantity bigint NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (steam_id, material_id)
);
CREATE TABLE IF NOT EXISTS inventory_discoveries (
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  item_id text NOT NULL,
  first_acquired_at timestamptz NOT NULL DEFAULT now(),
  last_acquired_at timestamptz NOT NULL DEFAULT now(),
  acquisition_count bigint NOT NULL DEFAULT 1,
  crafted_count bigint NOT NULL DEFAULT 0,
  salvaged_count bigint NOT NULL DEFAULT 0,
  mastery_peak integer NOT NULL DEFAULT 1,
  PRIMARY KEY (steam_id, item_id)
);
CREATE TABLE IF NOT EXISTS inventory_events (
  id bigserial PRIMARY KEY,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  instance_id uuid,
  item_id text,
  event_type text NOT NULL,
  event_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inventory_workshop_progress (
  steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  xp bigint NOT NULL DEFAULT 0 CHECK (xp >= 0),
  level integer NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 100),
  total_salvaged bigint NOT NULL DEFAULT 0 CHECK (total_salvaged >= 0),
  total_crafted bigint NOT NULL DEFAULT 0 CHECK (total_crafted >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_inventory_materials_player ON inventory_materials(steam_id, material_id);
CREATE INDEX IF NOT EXISTS idx_inventory_discoveries_player ON inventory_discoveries(steam_id, last_acquired_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_events_player_time ON inventory_events(steam_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_inventory_player_preferences ON user_inventory(steam_id, favorite DESC, protected DESC, updated_at DESC);
INSERT INTO inventory_discoveries
  (steam_id, item_id, first_acquired_at, last_acquired_at, acquisition_count, mastery_peak)
SELECT steam_id, item_id, MIN(acquired_at), MAX(acquired_at), COUNT(*)::bigint, MAX(mastery_level)
FROM user_inventory
GROUP BY steam_id, item_id
ON CONFLICT (steam_id, item_id) DO UPDATE
SET first_acquired_at = LEAST(inventory_discoveries.first_acquired_at, EXCLUDED.first_acquired_at),
    last_acquired_at = GREATEST(inventory_discoveries.last_acquired_at, EXCLUDED.last_acquired_at),
    acquisition_count = GREATEST(inventory_discoveries.acquisition_count, EXCLUDED.acquisition_count),
    mastery_peak = GREATEST(inventory_discoveries.mastery_peak, EXCLUDED.mastery_peak);
ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_paint_seed_check;
ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_paint_seed_check
  CHECK (paint_seed >= 0 AND paint_seed <= 9999);
UPDATE user_inventory
SET paint_index = abs(hashtext(instance_id::text || ':paint')::bigint) % 10000,
    paint_seed = abs(hashtext(instance_id::text || ':seed')::bigint) % 10000,
    acquisition_season = 'Pre-Alpha Artifact'
WHERE item_quality = 'vintage';

ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS reward_items jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS arcade_seasons (
  id text PRIMARY KEY, name text NOT NULL, starts_at timestamptz NOT NULL,
  ends_at timestamptz, active boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO arcade_seasons (id, name, starts_at, active)
VALUES ('season-0', 'Season 0', TIMESTAMPTZ '2026-06-18 00:00:00-06', true)
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, active = true;

CREATE TABLE IF NOT EXISTS season_arcade_stats (
  season_id text NOT NULL REFERENCES arcade_seasons(id) ON DELETE CASCADE,
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  pachinko_drops bigint NOT NULL DEFAULT 0, pachinko_wagered numeric(20,3) NOT NULL DEFAULT 0,
  pachinko_winnings numeric(20,3) NOT NULL DEFAULT 0, roulette_bets bigint NOT NULL DEFAULT 0,
  roulette_wagered numeric(20,3) NOT NULL DEFAULT 0, roulette_winnings numeric(20,3) NOT NULL DEFAULT 0,
  mines_games bigint NOT NULL DEFAULT 0, mines_wagered numeric(20,3) NOT NULL DEFAULT 0,
  mines_winnings numeric(20,3) NOT NULL DEFAULT 0, crash_games bigint NOT NULL DEFAULT 0,
  crash_wagered numeric(20,3) NOT NULL DEFAULT 0, crash_winnings numeric(20,3) NOT NULL DEFAULT 0,
  pool_games bigint NOT NULL DEFAULT 0, pool_wins bigint NOT NULL DEFAULT 0,
  pool_wagered numeric(20,3) NOT NULL DEFAULT 0, pool_winnings numeric(20,3) NOT NULL DEFAULT 0,
  clicker_clicks bigint NOT NULL DEFAULT 0, clicker_claimed numeric(20,3) NOT NULL DEFAULT 0,
  trade_ups bigint NOT NULL DEFAULT 0, promo_redemptions bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (season_id, steam_id)
);
CREATE TABLE IF NOT EXISTS pachinko_daily_activity (
  activity_date date PRIMARY KEY, drops bigint NOT NULL DEFAULT 0,
  wagered numeric(20,3) NOT NULL DEFAULT 0, winnings numeric(20,3) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One-time correction for untouched copies from the randomized-wear vendor
-- flow that this statement was written to retire (c028cb5, 2026-06-19).
-- fdad8ab (2026-08-23 12:49:42-06) made the shop mint random wear again
-- (Math.round(Math.random() * 3500) / 10000, acquisition_float = wear_float).
-- The cutoff is that commit. Rows acquired later keep their roll. Re-running
-- migrate must not zero them. Rows with no acquired_at are from before that mint.
UPDATE user_inventory
SET wear_float = 0,
    acquisition_float = 0,
    updated_at = now()
WHERE source IN ('arcade_shop', 'shop_purchase')
  AND item_quality = 'standard'
  AND wear_class = 'wear'
  AND repair_count = 0
  AND wear_float = acquisition_float
  AND (acquired_at IS NULL OR acquired_at < TIMESTAMPTZ '2026-08-23 12:49:42-06');

DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('players','balance'), ('transactions','amount'), ('auction_listings','price'),
    ('buy_orders','price'), ('clicker_stats','pending'), ('pool_matches','stake'),
    ('pool_matches','reward'), ('promo_codes','reward_coins'), ('lottery_draws','ticket_price'),
    ('lottery_draws','jackpot')
  ) AS columns_to_convert(table_name, column_name)
  LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = current_schema() AND c.table_name = target.table_name AND c.column_name = target.column_name) THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE numeric(20,3) USING round(%I::numeric, 3)', target.table_name, target.column_name, target.column_name);
    END IF;
  END LOOP;
END $$;

-- Harden optional database helpers that may already exist on an upgraded
-- Supabase project. The RLS event-trigger helper remains usable internally,
-- but browser-facing roles cannot invoke its SECURITY DEFINER function.
DO $security_advisor$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT p.proname,
           format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS signature
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = current_schema()
      AND p.proname IN ('set_updated_at', 'rls_auto_enable')
      AND p.prokind = 'f'
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog', target.signature);

    IF target.proname = 'rls_auto_enable' THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', target.signature);

      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon', target.signature);
      END IF;

      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM authenticated', target.signature);
      END IF;
    END IF;
  END LOOP;
END
$security_advisor$;

-- Strike contracts are backend-only; browser roles receive no policies.
ALTER TABLE coin_bonds ADD COLUMN IF NOT EXISTS broken_at timestamptz;
ALTER TABLE coin_bonds ADD COLUMN IF NOT EXISTS haircut_paid numeric(20,3) NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_coin_bonds_outstanding ON coin_bonds(steam_id) WHERE claimed_at IS NULL;

CREATE TABLE IF NOT EXISTS chasterstrike_contracts (
  account_id text PRIMARY KEY,
  contract jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(contract) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE chasterstrike_contracts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON chasterstrike_contracts FROM PUBLIC, anon, authenticated;
ALTER TABLE chasterstrike_demo_logs ADD COLUMN IF NOT EXISTS relief_reserved_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_chasterstrike_relief_reservations
  ON chasterstrike_demo_logs(account_id, relief_reserved_at) WHERE relief_reserved_at IS NOT NULL;

-- Art rewards: curator-verified stable OAuth identity, one payout per artwork.
CREATE TABLE IF NOT EXISTS art_artist_bindings (
  artist text PRIMARY KEY,
  provider text NOT NULL,
  provider_user_id text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider, provider_user_id)
);
CREATE TABLE IF NOT EXISTS art_contribution_rewards (
  artwork_id text PRIMARY KEY,
  artist text NOT NULL REFERENCES art_artist_bindings(artist),
  account_id text NOT NULL,
  amount numeric(20,3) NOT NULL CHECK (amount = 50000),
  awarded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE art_artist_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE art_contribution_rewards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON art_artist_bindings, art_contribution_rewards FROM anon, authenticated;
CREATE INDEX IF NOT EXISTS idx_art_rewards_account ON art_contribution_rewards(account_id);
CREATE INDEX IF NOT EXISTS idx_auction_price_history ON auction_listings(item_id, sold_at) WHERE status = 'sold';
CREATE INDEX IF NOT EXISTS idx_buy_order_price_history ON buy_orders(item_id, filled_at) WHERE status = 'filled';

-- Omerta only. Subscription evidence never comes from an authenticated browser.
CREATE TABLE IF NOT EXISTS kick_emote_entitlements (
  provider text NOT NULL DEFAULT 'kick' CHECK (provider = 'kick'),
  provider_user_id text NOT NULL,
  channel_slug text NOT NULL CHECK (channel_slug ~ '^[a-z0-9_-]{1,25}$'),
  broadcaster_user_id text NOT NULL CHECK (broadcaster_user_id ~ '^[1-9][0-9]{0,18}$'),
  observed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  source text NOT NULL CHECK (source IN ('chat.message.sent', 'channel.subscription.new', 'channel.subscription.renewal', 'channel.subscription.gifts')),
  tenure_months integer CHECK (tenure_months BETWEEN 0 AND 1200),
  PRIMARY KEY (provider_user_id, channel_slug),
  FOREIGN KEY (provider, provider_user_id) REFERENCES auth_identities(provider, provider_user_id) ON DELETE CASCADE
);
ALTER TABLE kick_emote_entitlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON kick_emote_entitlements FROM PUBLIC, anon, authenticated;
-- The existing server uses its private Postgres connection, never browser Supabase access.
COMMENT ON TABLE kick_emote_entitlements IS 'Server-verified Kick subscriptions for linked Omerta identities; chat badge observations expire after 15 minutes.';

CREATE TABLE IF NOT EXISTS account_recovery_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  email text NOT NULL,
  email_normalized text NOT NULL,
  verified_at timestamptz,
  verification_hash text,
  expires_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, email_normalized)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_recovery_emails_verified
  ON account_recovery_emails(email_normalized) WHERE verified_at IS NOT NULL;
ALTER TABLE account_recovery_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON account_recovery_emails FROM anon, authenticated;

-- Private, short-lived provider proofs for Cod.City's on-domain ID setup.
CREATE TABLE IF NOT EXISTS codcity_identity_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_hash text UNIQUE,
  session_hash text UNIQUE,
  client_state_hash text NOT NULL,
  identity_cipher text,
  account_id text REFERENCES players(steam_id) ON DELETE CASCADE,
  password_verified_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_codcity_identity_intents_expiry ON codcity_identity_intents(expires_at);
CREATE INDEX IF NOT EXISTS idx_codcity_identity_intents_account ON codcity_identity_intents(account_id);
ALTER TABLE codcity_identity_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON codcity_identity_intents FROM anon, authenticated;

COMMIT;

-- Chaster-Strike partner-extension session mirror. Main/configuration tokens
-- and developer credentials are never persisted; webhook request IDs provide
-- idempotency without retaining full Chaster event payloads.
BEGIN;
CREATE TABLE IF NOT EXISTS chasterstrike_extension_sessions (
  session_id text PRIMARY KEY,
  extension_slug text NOT NULL,
  lock_id text,
  chaster_user_id text,
  account_id text REFERENCES players(steam_id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_event text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_chasterstrike_extension_sessions_lock
  ON chasterstrike_extension_sessions(lock_id, updated_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_chasterstrike_extension_sessions_user
  ON chasterstrike_extension_sessions(chaster_user_id, updated_at DESC)
  WHERE deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS chasterstrike_extension_webhook_events (
  request_id text PRIMARY KEY,
  event_type text NOT NULL,
  session_id text NOT NULL,
  sent_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chasterstrike_extension_webhook_received
  ON chasterstrike_extension_webhook_events(received_at DESC);
ALTER TABLE chasterstrike_extension_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chasterstrike_extension_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON chasterstrike_extension_sessions, chasterstrike_extension_webhook_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON chasterstrike_extension_sessions, chasterstrike_extension_webhook_events TO service_role;
COMMIT;

-- Server-only, replay-safe Crypto Ball donation receipts. Browser roles have
-- no policies or grants; the API verifies the public-chain transaction first.
BEGIN;
CREATE TABLE IF NOT EXISTS crypto_donation_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  chain text NOT NULL CHECK (chain IN ('btc', 'eth', 'sol')),
  recipient_address text NOT NULL,
  intended_usd numeric(20,2) NOT NULL CHECK (intended_usd >= 2),
  quoted_price_usd numeric(30,8) NOT NULL CHECK (quoted_price_usd > 0),
  expected_atomic numeric(78,0) NOT NULL CHECK (expected_atomic > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX IF NOT EXISTS crypto_donation_intents_account_created_idx ON crypto_donation_intents (account_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS crypto_donation_intents_active_amount_idx ON crypto_donation_intents (chain, expected_atomic) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS crypto_donations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL UNIQUE REFERENCES crypto_donation_intents(id) ON DELETE RESTRICT,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE RESTRICT,
  chain text NOT NULL CHECK (chain IN ('btc', 'eth', 'sol')),
  transaction_id text NOT NULL,
  recipient_address text NOT NULL,
  sender_address text,
  amount_atomic numeric(78,0) NOT NULL CHECK (amount_atomic > 0),
  amount_native numeric(40,18) NOT NULL CHECK (amount_native > 0),
  price_usd numeric(30,8) NOT NULL CHECK (price_usd > 0),
  usd_value numeric(20,6) NOT NULL CHECK (usd_value >= 2),
  confirmations integer NOT NULL DEFAULT 0 CHECK (confirmations >= 0),
  reward_item_id text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chain, transaction_id)
);
CREATE INDEX IF NOT EXISTS crypto_donations_account_verified_idx ON crypto_donations (account_id, verified_at DESC);
ALTER TABLE crypto_donation_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE crypto_donations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crypto_donation_intents, crypto_donations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON crypto_donation_intents, crypto_donations TO service_role;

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

-- Riff Rush: community beat maps and ranked runs. Audio never reaches the
-- server; charts reference the player's own file by SHA-256.
CREATE TABLE IF NOT EXISTS rhythm_charts (
  id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{16}$'),
  owner_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  artist text NOT NULL CHECK (char_length(artist) BETWEEN 1 AND 80),
  charter text NOT NULL DEFAULT '' CHECK (char_length(charter) <= 40),
  audio_sha256 text NOT NULL DEFAULT '' CHECK (audio_sha256 = '' OR audio_sha256 ~ '^[a-f0-9]{64}$'),
  audio_name text NOT NULL DEFAULT '',
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms BETWEEN 0 AND 1200000),
  bpm numeric(7,3) NOT NULL DEFAULT 120,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  chart jsonb NOT NULL,
  published boolean NOT NULL DEFAULT false,
  hidden boolean NOT NULL DEFAULT false,
  plays integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rhythm_charts_public_idx ON rhythm_charts (plays DESC, updated_at DESC) WHERE published AND NOT hidden;
CREATE INDEX IF NOT EXISTS rhythm_charts_owner_idx ON rhythm_charts (owner_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS rhythm_scores (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id uuid NOT NULL UNIQUE,
  chart_id text NOT NULL CONSTRAINT rhythm_scores_chart_id_check CHECK (chart_id = 'demo' OR chart_id ~ '^bi-[a-z0-9-]{3,40}$' OR chart_id ~ '^[a-f0-9]{16}$'),
  steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  difficulty text NOT NULL CHECK (difficulty IN ('expert', 'hard', 'medium', 'easy')),
  score integer NOT NULL CHECK (score >= 0),
  accuracy numeric(5,4) NOT NULL CHECK (accuracy BETWEEN 0 AND 1),
  hits integer NOT NULL CHECK (hits >= 0),
  total integer NOT NULL CHECK (total >= hits),
  max_streak integer NOT NULL CHECK (max_streak >= 0),
  stars smallint NOT NULL CHECK (stars BETWEEN 0 AND 5),
  full_combo boolean NOT NULL DEFAULT false,
  completed boolean NOT NULL DEFAULT true,
  input_device text NOT NULL DEFAULT 'keyboard' CHECK (input_device IN ('guitar', 'keyboard', 'touch')),
  reward numeric(20,3) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Built-in songs (bi-*) rank too. The inline CHECK above was auto-named
-- rhythm_scores_chart_id_check on older installs, so replace it by that name.
ALTER TABLE rhythm_scores DROP CONSTRAINT IF EXISTS rhythm_scores_chart_id_check;
ALTER TABLE rhythm_scores ADD CONSTRAINT rhythm_scores_chart_id_check
  CHECK (chart_id = 'demo' OR chart_id ~ '^bi-[a-z0-9-]{3,40}$' OR chart_id ~ '^[a-f0-9]{16}$');
CREATE INDEX IF NOT EXISTS rhythm_scores_board_idx ON rhythm_scores (chart_id, difficulty, score DESC);
CREATE INDEX IF NOT EXISTS rhythm_scores_player_day_idx ON rhythm_scores (steam_id, created_at DESC);
ALTER TABLE rhythm_charts ENABLE ROW LEVEL SECURITY;
ALTER TABLE rhythm_scores ENABLE ROW LEVEL SECURITY;
-- The server owns account authorization; direct Data API access is denied.
REVOKE ALL ON rhythm_charts, rhythm_scores FROM PUBLIC, anon, authenticated;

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

-- gKnuckle WiSHES: players spend COiNS on gk.style to wish for a vending
-- machine item or a computer perk; the game server hands it over on their
-- next run. Coins move once per request_id, and a pending wish can be
-- cancelled for a refund.
CREATE TABLE IF NOT EXISTS gknuckle_wishes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id text NOT NULL UNIQUE CHECK (char_length(request_id) BETWEEN 8 AND 160),
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  steam_id text NOT NULL,
  wish_id text NOT NULL CHECK (wish_id ~ '^[a-z0-9_-]{1,40}$'),
  kind text NOT NULL CHECK (kind IN ('item', 'perk', 'boost', 'curse')),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  cost numeric(20,3) NOT NULL CHECK (cost > 0 AND cost <= 100000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'redeemed', 'cancelled')),
  run_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_gknuckle_wishes_account_status
  ON gknuckle_wishes(account_id, status, created_at DESC);

ALTER TABLE gknuckle_wishes ENABLE ROW LEVEL SECURITY;

-- WiSHES odds votes: every player can spend COiNS to push an item's (or a
-- perk's) odds up or down for everyone. The portal turns the recent net
-- coins into a %; this table is the ledger.
CREATE TABLE IF NOT EXISTS gknuckle_odds_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id text NOT NULL UNIQUE CHECK (char_length(request_id) BETWEEN 8 AND 160),
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  steam_id text NOT NULL,
  pool text NOT NULL CHECK (pool ~ '^[a-z0-9_-]{1,24}$'),
  entry_id text NOT NULL CHECK (entry_id ~ '^[a-z0-9_-]{1,40}$'),
  direction smallint NOT NULL CHECK (direction IN (-1, 1)),
  coins numeric(20,3) NOT NULL CHECK (coins > 0 AND coins <= 100000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gknuckle_odds_votes_recent ON gknuckle_odds_votes(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gknuckle_odds_votes_account ON gknuckle_odds_votes(account_id, created_at DESC);
ALTER TABLE gknuckle_odds_votes ENABLE ROW LEVEL SECURITY;

-- LockLink desktop grants and Valve GSI attribution.
ALTER TABLE chasterstrike_demo_logs DROP CONSTRAINT IF EXISTS chasterstrike_demo_logs_source_type_check;
ALTER TABLE chasterstrike_demo_logs ADD CONSTRAINT chasterstrike_demo_logs_source_type_check
  CHECK (source_type IN ('upload', 'share_code', 'gsi'));

CREATE TABLE IF NOT EXISTS locklink_oauth_states (
  state_hash text PRIMARY KEY,
  return_to text NOT NULL,
  desktop_state text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS locklink_device_grants (
  grant_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES chasterstrike_extension_sessions(session_id) ON DELETE CASCADE,
  lock_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS locklink_devices (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES chasterstrike_extension_sessions(session_id) ON DELETE CASCADE,
  lock_id text NOT NULL,
  device_name text NOT NULL,
  detected_steam_ids text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS locklink_states_expiry ON locklink_oauth_states(expires_at);
CREATE INDEX IF NOT EXISTS locklink_grants_expiry ON locklink_device_grants(expires_at);
CREATE INDEX IF NOT EXISTS locklink_devices_account ON locklink_devices(account_id, created_at DESC);
ALTER TABLE locklink_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE locklink_oauth_states FORCE ROW LEVEL SECURITY;
ALTER TABLE locklink_device_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE locklink_device_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE locklink_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE locklink_devices FORCE ROW LEVEL SECURITY;
REVOKE ALL ON locklink_oauth_states, locklink_device_grants, locklink_devices FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    CREATE ROLE omerta_app NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON locklink_oauth_states, locklink_device_grants, locklink_devices TO omerta_app;
DROP POLICY IF EXISTS locklink_oauth_states_app ON locklink_oauth_states;
CREATE POLICY locklink_oauth_states_app ON locklink_oauth_states FOR ALL TO omerta_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS locklink_device_grants_app ON locklink_device_grants;
CREATE POLICY locklink_device_grants_app ON locklink_device_grants FOR ALL TO omerta_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS locklink_devices_app ON locklink_devices;
CREATE POLICY locklink_devices_app ON locklink_devices FOR ALL TO omerta_app USING (true) WITH CHECK (true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON locklink_oauth_states, locklink_device_grants, locklink_devices TO service_role;
  END IF;
END
$$;

COMMIT;
