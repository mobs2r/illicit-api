-- Widen legacy Steam-only account id columns so local, Google, and Discord accounts fit.
-- Old databases often used varchar(20) for 17-digit Steam IDs. New IDs can look like:
--   local:xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
--   google:<provider id>
--   discord:<provider id>
-- Run this before testing local sign-up or non-Steam OAuth on an older Supabase table.

DO $$
DECLARE
  column_ref record;
BEGIN
  FOR column_ref IN
    SELECT *
    FROM (VALUES
      ('players', 'steam_id'),
      ('auth_identities', 'provider_user_id'),
      ('auth_identities', 'account_id'),
      ('web_sessions', 'steam_id'),
      ('user_settings', 'steam_id'),
      ('user_inventory', 'steam_id'),
      ('user_loadout', 'steam_id'),
      ('daily_spins', 'steam_id'),
      ('clicker_stats', 'steam_id'),
      ('pool_matches', 'steam_id'),
      ('user_activity_log', 'steam_id'),
      ('trade_offers', 'from_user'),
      ('trade_offers', 'to_user'),
      ('auction_listings', 'seller_steam_id'),
      ('auction_listings', 'buyer_steam_id'),
      ('buy_orders', 'buyer_steam_id'),
      ('buy_orders', 'seller_steam_id'),
      ('transactions', 'steam_id'),
      ('pachinko_scores', 'steam_id'),
      ('player_emotes', 'steam_id'),
      ('active_effects', 'steam_id'),
      ('friends', 'steam_id'),
      ('friends', 'friend_steam_id'),
      ('user_daily_quests', 'steam_id'),
      ('user_achievements', 'steam_id'),
      ('lottery_tickets', 'steam_id'),
      ('weekly_leaderboard', 'steam_id'),
      ('tournament_participants', 'steam_id')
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
      EXECUTE 'ALTER TABLE ' || quote_ident(column_ref.table_name) ||
              ' ALTER COLUMN ' || quote_ident(column_ref.column_name) ||
              ' TYPE text USING ' || quote_ident(column_ref.column_name) || '::text';
    END IF;
  END LOOP;
END $$;
