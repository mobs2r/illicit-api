'use strict';

const { randomInt, randomUUID } = require('node:crypto');
const PRICE = 1000;
const PREFIX = 'codcity:pill:';
// Keep this server catalogue in ID lockstep with Cod.City's pill-catalog.mjs.
// The service deliberately owns only issuance/consumption metadata; gameplay
// parameters remain in the signed client build and apply only after swallow.
const PILLS = Object.freeze([
  ['mint-condition','Mint Condition','#9ce9c7','cod.city'],['quick-fix','Quick Fix','#b6d7ff','cod.city'],['overtime','Overtime','#ffd497','cod.city'],['pocket-reserve','Pocket Reserve','#e3c1ff','cod.city'],['board-certified','Board Certified','#e6bb96','cod.city'],['second-wind','Second Wind','#ffb8b8','cod.city'],
  ['alchemical-antithesis','Alchemical Antithesis','#83d9c5','classic'],['always-done-swiftly','Always Done Swiftly','#a7d7ff','classic'],['armamental-accomplishment','Armamental Accomplishment','#d5b9ff','classic'],['arms-grace','Arms Grace','#f6c7a7','classic'],['anywhere-but-here','Anywhere But Here!','#a5eee6','classic'],['arsenal-accelerator','Arsenal Accelerator','#ffd77f','classic'],['coagulant','Coagulant','#f4a9a9','classic'],['danger-closest','Danger Closest','#ffc498','classic'],['firing-on-all-cylinders','Firing On All Cylinders','#bde7a5','classic'],['in-plain-sight','In Plain Sight','#b7b9ff','classic'],['impatient','Impatient','#e1e1b1','classic'],['lucky-crit','Lucky Crit','#ffd99d','classic'],['now-you-see-me','Now You See Me','#ffadca','classic'],['stock-option','Stock Option','#c5d7ff','classic'],['sword-flay','Sword Flay','#e9b3ff','classic'],
  ['aftertaste','Aftertaste','#ffb7a0','mega'],['disorderly-combat','Disorderly Combat','#e7c2ff','mega'],['board-games','Board Games','#dab78d','mega'],['burned-out','Burned Out','#ff8e72','mega'],['cache-back','Cache Back','#8acfff','mega'],['crawl-space','Crawl Space','#b6f0b6','mega'],['crate-power','Crate Power','#f6cc81','mega'],['dead-of-nuclear-winter','Dead Of Nuclear Winter','#c9e8ff','mega'],['ephemeral-enhancement','Ephemeral Enhancement','#c4c2ff','mega'],['extra-pockets','Extra Pockets','#a7dbb0','mega'],['fatal-contraption','Fatal Contraption','#f0a9a1','mega'],['fear-in-headlights','Fear In Headlights','#a6d6ff','mega'],['flavor-hex','Flavor Hex','#c6a7f5','mega'],['head-drama','Head Drama','#f0b8e8','mega'],['im-feeling-lucky',"I'm Feeling Lucky",'#ffe19d','mega'],['idle-eyes','Idle Eyes','#bad8ff','mega'],['immolation-liquidation','Immolation Liquidation','#ffb17d','mega'],['killing-time','Killing Time','#b7d9f3','mega'],['kill-joy','Kill Joy','#ffb6a5','mega'],['licensed-contractor','Licensed Contractor','#d8c199','mega'],['mind-blown','Mind Blown','#f6a9ce','mega'],['near-death-experience','Near Death Experience','#c7efff','mega'],['on-the-house','On The House','#bde8bd','mega'],['perkaholic','Perkaholic','#f6d27b','mega'],['phoenix-up','Phoenix Up','#ffb0ba','mega'],['pop-shocks','Pop Shocks','#b9d9ff','mega'],['profit-sharing','Profit Sharing','#ace4c0','mega'],['power-vacuum','Power Vacuum','#d0bdff','mega'],['respin-cycle','Respin Cycle','#ffcf9b','mega'],['reign-drops','Reign Drops','#d3eaff','mega'],['round-robbin',"Round Robbin'",'#c5f0a5','mega'],['self-medication','Self Medication','#f2b2aa','mega'],['shopping-free','Shopping Free','#a4e3db','mega'],['slaughter-slide','Slaughter Slide','#ffb59c','mega'],['soda-fountain','Soda Fountain','#d6c4ff','mega'],['temporal-gift','Temporal Gift','#c2dcff','mega'],['undead-man-walking','Undead Man Walking','#b7e8ca','mega'],['wall-power','Wall Power','#f5c98a','mega'],['whos-keeping-score',"Who's Keeping Score?",'#f6db9d','mega'],
  ['accelerator','Accelerator','#9edaff','rare'],['power-keg','Power Keg','#ffe199','rare'],['shields-up','Shields Up','#b7d7ff','rare'],['dead-drop','Dead Drop','#b6e6cd','epic'],['exit-strategy','Exit Strategy','#c7e5ff','epic'],['free-fire','Free Fire','#ffcf9d','epic'],['nowhere-but-there','Nowhere But There','#cabfff','epic'],['modified-chaos','Modified Chaos','#efafc8','legendary'],['wall-to-wall-clearance','Wall To Wall Clearance','#c1efd1','legendary'],['hidden-power','Hidden Power','#efd084','ultra'],['time-out','Time Out','#b8e0ff','ultra'],['wonderbar','Wonderbar!','#f0bcff','ultra'],['holiday-cheer','Holiday Cheer','#ffb6b6','whimsical'],['indiegestion','Indiegestion','#d5e5a8','whimsical'],['newtonian-negation','Newtonian Negation','#b9dfff','whimsical'],['quacknarok','Quacknarok','#ffe98f','whimsical'],['elemental-exposure','Elemental Exposure','#b8efdd','arcade'],['tactical-diffusion','Tactical Diffusion','#c7c4ff','arcade']
].map(([id, name, color, rarity]) => Object.freeze({ id, name, color, rarity })));
const ids = new Set(PILLS.map(p => p.id));
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
function slots(value) {
  if (!Array.isArray(value) || value.length !== 5 || value.some(id => id !== null && !ids.has(id))) throw fail('Choose five pill slots.');
  const chosen = value.filter(Boolean);
  if (new Set(chosen).size !== chosen.length) throw fail('Each equipped pill must be different.');
  return value;
}

function createPillService({ pool, grant, reserve, treasury = async () => {}, choose = randomInt }) {
  async function transaction(accountId, action) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '8s'");
      // All operations lock the account before receipts/offers/inventory.
      const { rows } = await db.query('SELECT balance FROM players WHERE steam_id = $1 AND deleted_at IS NULL AND banned_at IS NULL FOR UPDATE', [accountId]);
      if (!rows.length) throw fail('Account unavailable.', 403);
      const result = await action(db, rows[0]);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
  async function stock(db, accountId) {
    return (await db.query(`SELECT item_id, SUM(quantity)::int AS quantity FROM user_inventory
      WHERE steam_id = $1 AND item_id = ANY($2::text[]) AND status = 'active' AND quantity > 0 GROUP BY item_id`, [accountId, PILLS.map(p => PREFIX + p.id)])).rows;
  }
  async function loadout(db, accountId) {
    return (await db.query('SELECT slots FROM codcity_pill_loadouts WHERE account_id = $1', [accountId])).rows[0]?.slots ?? [null, null, null, null, null];
  }
  async function state(accountId) {
    // One snapshot prevents a simultaneous swallow from displaying stale stock.
    return transaction(accountId, async (db, player) => {
      const quantities = new Map((await stock(db, accountId)).map(row => [row.item_id, row.quantity]));
      const popped = (await db.query('SELECT COUNT(*)::text AS total FROM codcity_pill_offers WHERE account_id = $1 AND consumed_at IS NOT NULL', [accountId])).rows[0];
      return { pills_popped: Number(popped.total), price: PRICE, balance: Number(player.balance), catalog: PILLS.map(p => ({ ...p, quantity: quantities.get(PREFIX + p.id) || 0, odds: 1 / PILLS.length })), slots: await loadout(db, accountId) };
    });
  }
  async function roll(accountId, requestId) {
    if (!uuid(requestId)) throw fail('A roll request ID is required.');
    return transaction(accountId, async (db, player) => {
      const old = (await db.query('SELECT receipt FROM codcity_pill_rolls WHERE account_id = $1 AND request_id = $2', [accountId, requestId])).rows[0];
      if (old) return old.receipt;
      try { reserve(player.balance, PRICE); } catch (error) { throw fail(error.message); }
      const pill = PILLS[choose(PILLS.length)];
      if (!pill) throw new Error('Invalid server pill roll');
      const instanceId = await grant(db, accountId, PREFIX + pill.id, requestId);
      if (!uuid(instanceId)) throw new Error('Pill grant did not create an inventory instance');
      const wallet = await db.query('UPDATE players SET balance = balance - $2 WHERE steam_id = $1 RETURNING balance', [accountId, PRICE]);
      const receipt = { request_id: requestId, pill: pill.id, instance_id: instanceId, price: PRICE, balance: Number(wallet.rows[0].balance) };
      await db.query(`INSERT INTO transactions (steam_id, amount, reason, reference_id, metadata) VALUES ($1, $2, 'codcity_pill_roll', $3, $4::jsonb)`, [accountId, -PRICE, requestId, JSON.stringify(receipt)]);
      await treasury(db, accountId, PRICE, requestId);
      await db.query('INSERT INTO codcity_pill_rolls (account_id, request_id, receipt) VALUES ($1, $2, $3::jsonb)', [accountId, requestId, JSON.stringify(receipt)]);
      return receipt;
    });
  }
  async function equip(accountId, value) {
    const selection = slots(value);
    return transaction(accountId, async db => {
      const owned = new Set((await stock(db, accountId)).map(row => row.item_id.slice(PREFIX.length)));
      const previous = new Set(await loadout(db, accountId));
      // A depleted, already-equipped type can stay selected (and restock later).
      // It never participates in a draw until there is actual owned stock.
      if (selection.some(id => id && !owned.has(id) && !previous.has(id))) throw fail('You can only equip pills in your collection.');
      await db.query(`INSERT INTO codcity_pill_loadouts (account_id, slots) VALUES ($1, $2::jsonb)
        ON CONFLICT (account_id) DO UPDATE SET slots = EXCLUDED.slots, updated_at = NOW()`, [accountId, JSON.stringify(selection)]);
      return { slots: selection };
    });
  }
  async function draw(accountId, matchId) {
    if (!uuid(matchId)) throw fail('A match ID is required.');
    return transaction(accountId, async db => {
      // An outstanding offer is stable across redraw/reconnect; no reroll spam.
      const existing = (await db.query(`SELECT id, pill_id FROM codcity_pill_offers WHERE account_id = $1 AND match_id = $2
        AND consumed_at IS NULL AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1`, [accountId, matchId])).rows[0];
      if (existing) return { offer_id: existing.id, pill: existing.pill_id, match_id: matchId };
      const recent = (await db.query(`SELECT 1 FROM codcity_pill_offers WHERE account_id = $1 AND created_at > NOW() - INTERVAL '30 seconds' LIMIT 1`, [accountId])).rows;
      if (recent.length) throw fail('The dispenser is refilling. Try again shortly.', 429);
      const owned = new Set((await stock(db, accountId)).map(row => row.item_id.slice(PREFIX.length)));
      const equipped = (await loadout(db, accountId)).filter(id => owned.has(id));
      if (!equipped.length) throw fail('Equip an owned pill in PiLLS before using the dispenser.', 409);
      const pill = equipped[choose(equipped.length)], id = randomUUID();
      await db.query(`INSERT INTO codcity_pill_offers (id, account_id, match_id, pill_id) VALUES ($1, $2, $3, $4)`, [id, accountId, matchId, pill]);
      return { offer_id: id, pill, match_id: matchId };
    });
  }
  async function swallow(accountId, offerId, matchId) {
    if (!uuid(offerId) || !uuid(matchId)) throw fail('Invalid dispenser offer.');
    return transaction(accountId, async db => {
      const offer = (await db.query('SELECT *, expires_at > NOW() AS valid FROM codcity_pill_offers WHERE id = $1 AND account_id = $2 AND match_id = $3 FOR UPDATE', [offerId, accountId, matchId])).rows[0];
      if (!offer) throw fail('This pill does not belong to this match.', 404);
      if (offer.consumed_at) return { offer_id: offer.id, pill: offer.pill_id, consumed: true };
      if (!offer.valid) throw fail('This dispenser offer expired. Collect another pill.', 409);
      const item = (await db.query(`SELECT id, instance_id FROM user_inventory WHERE steam_id = $1 AND item_id = $2
        AND status = 'active' AND quantity > 0 ORDER BY acquired_at, instance_id LIMIT 1 FOR UPDATE`, [accountId, PREFIX + offer.pill_id])).rows[0];
      if (!item) throw fail('You no longer own this pill.', 409);
      await db.query('UPDATE user_inventory SET quantity = quantity - 1, use_count = use_count + 1, last_used_at = NOW(), updated_at = NOW() WHERE id = $1', [item.id]);
      await db.query('UPDATE codcity_pill_offers SET consumed_at = NOW(), instance_id = $2 WHERE id = $1', [offerId, item.instance_id]);
      await db.query(`INSERT INTO inventory_events (steam_id, instance_id, item_id, event_type, event_data)
        VALUES ($1, $2, $3, 'consumed', $4::jsonb)`, [accountId, item.instance_id, PREFIX + offer.pill_id, JSON.stringify({ origin: 'codcity_pill_swallow', match_id: matchId, offer_id: offerId })]);
      return { offer_id: offerId, pill: offer.pill_id, consumed: true };
    });
  }
  return { state, roll, equip, draw, swallow };
}
module.exports = { PRICE, PREFIX, PILLS, slots, createPillService };
