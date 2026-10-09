-- Cod.City items reset. Run once in the Supabase SQL editor (or psql).
--
-- Removes every Cod.City item (user_inventory rows whose item_id starts with
-- 'codcity:') and the records that only exist because of them: level-up drops,
-- the Cod.City loadout, discovery counters, item history and Cod.City
-- trade-up contracts. Anything else that touched a Cod.City item is unwound
-- the way the app would do it:
--   * pending trades that include a Cod.City item are cancelled, and the
--     Omerta items locked in them go back to their owners;
--   * active auction listings of Cod.City items are cancelled;
--   * buy orders for Cod.City items are cancelled and escrowed coins refunded.
--
-- Kept: every Omerta Chat item, coin balances (apart from those refunds), the
-- transaction ledger, and Cod.City links, stats, matches, achievements, levels
-- and the match award ledger (so old matches cannot pay out again).
--
-- Safety: it is one transaction. Before committing it checks that the set of
-- non-Cod.City inventory rows (owner, instance, item, quantity) is exactly the
-- same as before, and that no Cod.City item is left; if either check fails it
-- raises an error and nothing is changed. It is not part of start-up.sql or
-- the boot migrations, so it never runs on deploy.

BEGIN;

-- What is about to go (read-only; shown in the editor's result panes).
SELECT 'cod.city items' AS what, count(*) AS rows, count(DISTINCT steam_id) AS players
FROM user_inventory WHERE item_id LIKE 'codcity:%'
UNION ALL SELECT 'cod.city drops', count(*), count(DISTINCT account_id) FROM codcity_drops
UNION ALL SELECT 'cod.city loadout slots', count(*), count(DISTINCT account_id) FROM codcity_loadout
UNION ALL SELECT 'pending trades with cod.city items', count(*), NULL FROM trade_offers t
  WHERE t.status = 'pending' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(t.from_items_json || t.to_items_json) e WHERE e->>'itemId' LIKE 'codcity:%')
UNION ALL SELECT 'active cod.city listings', count(*), NULL FROM auction_listings WHERE status = 'active' AND item_id LIKE 'codcity:%'
UNION ALL SELECT 'active cod.city buy orders', count(*), NULL FROM buy_orders WHERE status = 'active' AND item_id LIKE 'codcity:%';

-- Fingerprint of every Omerta (non-Cod.City) inventory row. Status is left
-- out on purpose: cancelled trades move Omerta items from trade_locked back to
-- active, which is the only change allowed to them.
CREATE TEMP TABLE codcity_reset_omerta_before ON COMMIT DROP AS
SELECT count(*) AS n, COALESCE(sum(quantity), 0) AS quantity,
       md5(COALESCE(string_agg(steam_id || '|' || COALESCE(instance_id::text, id::text) || '|' || item_id || '|' || quantity, ',' ORDER BY id), '')) AS fingerprint
FROM user_inventory WHERE item_id NOT LIKE 'codcity:%';

-- 1. Pending trades that include a Cod.City item: cancel them and return the
--    offered Omerta items to their owner.
CREATE TEMP TABLE codcity_reset_trades ON COMMIT DROP AS
SELECT t.id, t.from_user, t.from_items_json FROM trade_offers t
WHERE t.status = 'pending' AND EXISTS (
  SELECT 1 FROM jsonb_array_elements(t.from_items_json || t.to_items_json) e WHERE e->>'itemId' LIKE 'codcity:%');

UPDATE user_inventory ui SET status = 'active', updated_at = NOW()
FROM codcity_reset_trades t, jsonb_array_elements(t.from_items_json) e
WHERE ui.steam_id = t.from_user AND ui.status = 'trade_locked'
  AND ui.item_id NOT LIKE 'codcity:%'
  AND ui.instance_id::text = e->>'instanceId';

UPDATE trade_offers SET status = 'cancelled', updated_at = NOW()
WHERE id IN (SELECT id FROM codcity_reset_trades);

-- 2. Active listings of Cod.City items.
UPDATE auction_listings SET status = 'cancelled', updated_at = NOW()
WHERE status = 'active' AND item_id LIKE 'codcity:%';

-- 3. Buy orders for Cod.City items: refund escrow, then cancel.
CREATE TEMP TABLE codcity_reset_orders ON COMMIT DROP AS
SELECT id, buyer_steam_id, price, escrowed FROM buy_orders
WHERE status = 'active' AND item_id LIKE 'codcity:%';

UPDATE players p SET balance = p.balance + r.refund
FROM (SELECT buyer_steam_id, sum(price) AS refund FROM codcity_reset_orders WHERE escrowed GROUP BY buyer_steam_id) r
WHERE p.steam_id = r.buyer_steam_id;

INSERT INTO transactions (steam_id, amount, reason)
SELECT buyer_steam_id, price, 'buy_order_refund' FROM codcity_reset_orders WHERE escrowed;

UPDATE buy_orders SET status = 'cancelled', updated_at = NOW()
WHERE id IN (SELECT id FROM codcity_reset_orders);

-- 4. The Cod.City items and the records that only describe them.
DELETE FROM codcity_loadout;
DELETE FROM codcity_drops;
DELETE FROM inventory_trade_up_contracts WHERE output_snapshot->>'itemId' LIKE 'codcity:%';
DELETE FROM inventory_discoveries WHERE item_id LIKE 'codcity:%';
DELETE FROM inventory_events WHERE item_id LIKE 'codcity:%';
DELETE FROM user_inventory WHERE item_id LIKE 'codcity:%';

-- 5. Checks. Any failure aborts the whole transaction.
DO $$
DECLARE
  before_row record;
  after_row record;
  left_over bigint;
BEGIN
  SELECT * INTO before_row FROM codcity_reset_omerta_before;
  SELECT count(*) AS n, COALESCE(sum(quantity), 0) AS quantity,
         md5(COALESCE(string_agg(steam_id || '|' || COALESCE(instance_id::text, id::text) || '|' || item_id || '|' || quantity, ',' ORDER BY id), '')) AS fingerprint
    INTO after_row FROM user_inventory WHERE item_id NOT LIKE 'codcity:%';
  IF before_row.n <> after_row.n OR before_row.quantity <> after_row.quantity OR before_row.fingerprint <> after_row.fingerprint THEN
    RAISE EXCEPTION 'Omerta inventory changed (% rows / % qty before, % / % after); nothing was reset',
      before_row.n, before_row.quantity, after_row.n, after_row.quantity;
  END IF;
  SELECT count(*) INTO left_over FROM user_inventory WHERE item_id LIKE 'codcity:%';
  IF left_over > 0 THEN RAISE EXCEPTION '% Cod.City items remain; nothing was reset', left_over; END IF;
  RAISE NOTICE 'Cod.City items reset. Omerta inventory untouched: % rows.', after_row.n;
END $$;

COMMIT;
