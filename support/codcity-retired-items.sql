-- Cod.City retired items: REVIEW BEFORE RUNNING. Not part of start-up.sql or
-- the boot migrations, so nothing here runs on deploy.
--
-- On 2026-10-08 the first Cod.City catalog (65 items: head/face/body/back/feet
-- cosmetics and skins on placeholder weapons) was replaced by the real Wii
-- models, gloves, capes and camos, with all-new item ids. Anything a player
-- bought or received from the first catalog is now unknown to the server: the
-- Cod.City locker lists it under 'Retired pieces' and it cannot be equipped.
--
-- Step 1 (read-only): see who is affected.
-- Step 2 (optional, writes): refund shop purchases at the price paid. It runs
-- inside a transaction that ends in ROLLBACK; change it to COMMIT only after
-- reviewing step 1 and the step 2 preview.

CREATE TEMP TABLE codcity_retired_items (item_id text PRIMARY KEY, rarity text NOT NULL, shop_price numeric NOT NULL);
INSERT INTO codcity_retired_items (item_id, rarity, shop_price) VALUES
  ('codcity:character:torpedo', 'Common', 60),
  ('codcity:character:made_man', 'Uncommon', 110),
  ('codcity:character:consigliere', 'Rare', 180),
  ('codcity:character:dame_vittoria', 'Epic', 300),
  ('codcity:character:mk_mime', 'Rare', 180),
  ('codcity:character:ghost_of_29', 'Epic', 300),
  ('codcity:character:disco_don', 'Epic', 300),
  ('codcity:character:agent_static', 'Legendary', 520),
  ('codcity:character:nonna_inferno', 'Legendary', 520),
  ('codcity:character:rat_king', 'Mythical', 850),
  ('codcity:character:crabcoin_capo', 'Shiny', 0),
  ('codcity:head:bowler_hat', 'Common', 60),
  ('codcity:head:flat_cap', 'Common', 60),
  ('codcity:head:pinstripe_fedora', 'Rare', 180),
  ('codcity:head:tinfoil_fedora', 'Uncommon', 110),
  ('codcity:head:witness_fishbowl', 'Rare', 180),
  ('codcity:head:spaghetti_crown', 'Rare', 180),
  ('codcity:head:burning_fedora', 'Epic', 300),
  ('codcity:head:halo_of_bullets', 'Legendary', 520),
  ('codcity:face:cuban_cigar', 'Common', 60),
  ('codcity:face:aviator_shades', 'Uncommon', 110),
  ('codcity:face:redacted_bar', 'Uncommon', 110),
  ('codcity:face:gold_grill', 'Rare', 180),
  ('codcity:face:laser_monocle', 'Epic', 300),
  ('codcity:face:third_eye_visor', 'Mythical', 850),
  ('codcity:body:ghillie_tux', 'Uncommon', 110),
  ('codcity:body:double_breasted', 'Rare', 180),
  ('codcity:body:casino_carpet', 'Rare', 180),
  ('codcity:body:ransom_note_suit', 'Epic', 300),
  ('codcity:body:midnight_trench', 'Legendary', 520),
  ('codcity:body:lava_lamp_trench', 'Legendary', 520),
  ('codcity:body:molten_gold_suit', 'Mythical', 850),
  ('codcity:back:violin_case', 'Uncommon', 110),
  ('codcity:back:neon_wings', 'Rare', 180),
  ('codcity:back:money_cape', 'Epic', 300),
  ('codcity:back:violin_jetpack', 'Legendary', 520),
  ('codcity:back:glowing_briefcase', 'Mythical', 850),
  ('codcity:feet:wingtips', 'Common', 60),
  ('codcity:feet:spats', 'Uncommon', 110),
  ('codcity:feet:glass_slippers', 'Uncommon', 110),
  ('codcity:feet:cement_shoes', 'Rare', 180),
  ('codcity:feet:crab_claw_boots', 'Epic', 300),
  ('codcity:feet:rocket_loafers', 'Legendary', 520),
  ('codcity:skin:stiletto:fade', 'Shiny', 0),
  ('codcity:skin:stiletto:doppler_static', 'Shiny', 0),
  ('codcity:skin:stiletto:switchblade_chrome', 'Rare', 180),
  ('codcity:skin:service_pistol:redacted', 'Uncommon', 110),
  ('codcity:skin:service_pistol:pearl_grip', 'Rare', 180),
  ('codcity:skin:service_pistol:black_budget', 'Epic', 300),
  ('codcity:skin:snub_38:nickel_plate', 'Common', 60),
  ('codcity:skin:snub_38:rose_quartz', 'Rare', 180),
  ('codcity:skin:sawed_off:barnwood', 'Common', 60),
  ('codcity:skin:sawed_off:disco_inferno', 'Legendary', 520),
  ('codcity:skin:tommy_gun:walnut', 'Uncommon', 110),
  ('codcity:skin:tommy_gun:ransom', 'Rare', 180),
  ('codcity:skin:tommy_gun:gilded', 'Epic', 300),
  ('codcity:skin:tommy_gun:ectoplasm', 'Legendary', 520),
  ('codcity:skin:whisper_smg:night_ops', 'Common', 60),
  ('codcity:skin:whisper_smg:glitch', 'Epic', 300),
  ('codcity:skin:lupara:olive_grove', 'Uncommon', 110),
  ('codcity:skin:lupara:nonnas_recipe', 'Rare', 180),
  ('codcity:skin:marksman:surveillance', 'Uncommon', 110),
  ('codcity:skin:marksman:casino_royale', 'Epic', 300),
  ('codcity:skin:hand_cannon:brass_knuckle', 'Rare', 180),
  ('codcity:skin:hand_cannon:crab_rave', 'Mythical', 850);

-- Step 1: affected players and pieces.
SELECT ui.source, ui.status, count(*) AS pieces, count(DISTINCT ui.steam_id) AS players
FROM user_inventory ui JOIN codcity_retired_items r USING (item_id)
GROUP BY ui.source, ui.status ORDER BY pieces DESC;

SELECT ui.steam_id, ui.item_id, r.rarity, ui.source, ui.status, ui.acquired_at
FROM user_inventory ui JOIN codcity_retired_items r USING (item_id)
ORDER BY ui.steam_id, ui.acquired_at;

-- Step 2 (optional): refund active shop purchases at the price recorded on the
-- purchase transaction (falling back to the first catalog's price), then set
-- the piece to quantity 0 so it leaves the inventory.
BEGIN;
CREATE TEMP TABLE codcity_retired_refunds ON COMMIT DROP AS
SELECT ui.id AS inventory_id, ui.steam_id, ui.item_id,
  COALESCE((SELECT -t.amount FROM transactions t
            WHERE t.steam_id = ui.steam_id AND t.reason = 'codcity_buy:' || ui.item_id
            ORDER BY t.created_at DESC LIMIT 1), r.shop_price) AS refund
FROM user_inventory ui JOIN codcity_retired_items r USING (item_id)
WHERE ui.source = 'codcity_shop' AND ui.status = 'active' AND ui.quantity > 0;

SELECT steam_id, count(*) AS pieces, sum(refund) AS coins FROM codcity_retired_refunds GROUP BY steam_id ORDER BY coins DESC;

UPDATE players p SET balance = p.balance + x.coins
FROM (SELECT steam_id, sum(refund) AS coins FROM codcity_retired_refunds GROUP BY steam_id) x
WHERE p.steam_id = x.steam_id;
INSERT INTO transactions (steam_id, amount, reason, reference_id, metadata)
SELECT steam_id, refund, 'codcity_retired_refund:' || item_id, item_id, jsonb_build_object('inventory_id', inventory_id)
FROM codcity_retired_refunds;
UPDATE user_inventory ui SET quantity = 0, updated_at = NOW()
FROM codcity_retired_refunds x WHERE ui.id = x.inventory_id;
DELETE FROM codcity_loadout l USING codcity_retired_items r WHERE l.item_id = r.item_id;
ROLLBACK; -- change to COMMIT after review
