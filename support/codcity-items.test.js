'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const items = require('./codcity-items');

const DAY = Date.UTC(2026, 9, 8, 15, 0, 0);

function sequence(...values) {
  let index = 0;
  return () => values[index++ % values.length];
}

test('catalog ids are unique, inventory-safe, and every skin points at a real weapon', () => {
  const ids = items.ITEMS.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of items.ITEMS) {
    assert.match(item.id, /^codcity:[a-z0-9_:]+$/);
    assert.ok(item.id.length <= 80, item.id);
    assert.ok(items.RARITIES.includes(item.rarity), `${item.id} rarity`);
    assert.ok(items.COLLECTIONS[item.collection], `${item.id} collection`);
    assert.equal(item.art.palette.length, 3);
    if (item.type === items.SKIN_TYPE) {
      assert.ok(items.WEAPONS.some(weapon => weapon.id === item.weapon), item.id);
      assert.equal(item.slot, `weapon:${item.weapon}`);
    } else {
      assert.ok(items.COSMETIC_SLOTS.includes(item.slot), item.id);
    }
  }
  // Every rarity can actually drop something.
  for (const rarity of items.RARITIES) assert.ok(items.ITEMS.some(item => item.rarity === rarity), rarity);
});

test('legacy cosmetics stay alongside the new collections, and the default model is not an item', () => {
  for (const id of ['codcity:head:pinstripe_fedora', 'codcity:feet:wingtips', 'codcity:body:midnight_trench', 'codcity:skin:tommy_gun:gilded']) {
    assert.equal(items.getItem(id)?.collection, 'legacy', id);
  }
  assert.ok(items.ITEMS.some(item => item.collection === 'fever_dream'));
  assert.ok(items.ITEMS.some(item => item.collection === 'black_budget'));
  assert.equal(items.DEFAULT_CHARACTER.name, 'Hooded Operative');
  assert.equal(items.ITEMS.includes(items.DEFAULT_CHARACTER), false);
  assert.equal(items.itemFitsSlot(items.DEFAULT_CHARACTER, 'character'), false);
});

test('drop odds add up to 100% and rolls follow the weights', () => {
  const odds = items.dropOdds();
  assert.equal(Math.round(odds.reduce((sum, row) => sum + row.percent, 0) * 100) / 100, 100);
  assert.equal(items.rollRarity(() => 0), 'Common');
  assert.equal(items.rollRarity(() => 0.4999), 'Common');
  assert.equal(items.rollRarity(() => 0.5), 'Uncommon');
  assert.equal(items.rollRarity(() => 0.9999), 'Shiny');
  assert.equal(items.rollRarity(() => 1), 'Shiny');
});

test('a drop picks an item of the rolled rarity, and skins get a float inside their range', () => {
  const shiny = items.rollDrop(sequence(0.9999, 0, 0.5));
  assert.equal(shiny.item.rarity, 'Shiny');
  const skin = items.ITEMS.find(item => item.id === 'codcity:skin:stiletto:fade');
  const float = items.rollFloat(skin, () => 0.999);
  assert.ok(float >= skin.float_range[0] && float <= skin.float_range[1]);
  assert.equal(items.exteriorForFloat(float), 'Minimal Wear');
  assert.equal(items.rollFloat(items.getItem('codcity:feet:wingtips')), null);
  assert.equal(items.exteriorForFloat(0.01), 'Factory New');
  assert.equal(items.exteriorForFloat(0.5), 'Battle Scarred');
  assert.equal(items.exteriorForFloat(null), null);

  // A large sample stays close to the published odds.
  const rng = items.seededRandom('drop-sample');
  const counts = {};
  for (let i = 0; i < 20000; i += 1) {
    const drop = items.rollDrop(rng);
    counts[drop.item.rarity] = (counts[drop.item.rarity] || 0) + 1;
    if (drop.item.float_range) assert.ok(drop.float >= drop.item.float_range[0] && drop.float <= drop.item.float_range[1]);
  }
  assert.ok(Math.abs(counts.Common / 20000 - 0.5) < 0.02);
  assert.ok(Math.abs(counts.Uncommon / 20000 - 0.25) < 0.02);
});

test('levels get pricier up to a 5,000 XP ceiling', () => {
  assert.equal(items.xpToNext(1), 1000);
  assert.equal(items.xpToNext(2), 1250);
  assert.equal(items.xpToNext(500), 5000);
  assert.deepEqual(items.levelForXp(0), { level: 1, into: 0, next: 1000 });
  assert.deepEqual(items.levelForXp(999), { level: 1, into: 999, next: 1000 });
  assert.deepEqual(items.levelForXp(1000), { level: 2, into: 0, next: 1250 });
  assert.deepEqual(items.levelForXp(2250), { level: 3, into: 0, next: 1500 });
});

test('match XP is capped, abandoned matches earn nothing, and every level reached is listed', () => {
  assert.equal(items.progressXpForMatch({ result: 'abandoned', xp: 4000 }), 0);
  assert.equal(items.progressXpForMatch({ result: 'win', xp: 999999 }), items.XP_PER_MATCH_CAP);
  const first = items.applyMatchXp(0, { result: 'win', xp: 1200 });
  assert.deepEqual(first, { xp: 1200, gained: 1200, fromLevel: 1, toLevel: 2, levels: [2] });
  const big = items.applyMatchXp(0, { result: 'win', xp: 999999 });
  assert.equal(big.xp, 2500);
  assert.deepEqual(big.levels, [2, 3]);
  assert.deepEqual(items.applyMatchXp(1200, { result: 'loss', xp: 10 }).levels, []);
});

test('weapons unlock by level and the next unlock is reported', () => {
  assert.deepEqual(items.weaponsUnlockedAt(1).map(weapon => weapon.id), ['stiletto', 'service_pistol']);
  assert.deepEqual(items.weaponsUnlockedBetween(3, 6).map(weapon => weapon.id), ['sawed_off', 'tommy_gun']);
  assert.equal(items.progressPayload(0).next_unlock.weapon, 'snub_38');
  assert.equal(items.progressPayload(10_000_000).next_unlock, null);
});

test('the daily shop mixes one featured, two Legacy and three new pieces, never Shiny', () => {
  const today = items.shopRotation(DAY);
  assert.equal(today.day, '2026-10-08');
  assert.equal(today.refreshes_at, '2026-10-09T00:00:00.000Z');
  assert.equal(today.items.length, 6);
  assert.equal(new Set(today.items.map(entry => entry.item_id)).size, 6);
  const rows = today.items.map(entry => ({ ...entry, item: items.getItem(entry.item_id) }));
  assert.ok(['Legendary', 'Mythical'].includes(rows[0].item.rarity));
  assert.equal(rows[0].featured, true);
  assert.deepEqual(rows.slice(1, 3).map(row => row.item.collection), ['legacy', 'legacy']);
  assert.ok(rows.slice(3).every(row => row.item.collection !== 'legacy'));
  assert.ok(rows.every(row => row.item.rarity !== 'Shiny' && row.price === items.SHOP_PRICES[row.item.rarity]));
  // Same day, same shop; the next day rotates.
  assert.deepEqual(items.shopRotation(DAY + 60 * 60 * 1000), today);
  assert.notDeepEqual(items.shopRotation(DAY + 24 * 60 * 60 * 1000).items, today.items);
  assert.equal(items.shopPrice(rows[1].item_id, DAY), rows[1].price);
  assert.equal(items.shopPrice('codcity:skin:stiletto:fade', DAY), null);
});

test('loadout slots accept only matching items and fall back to defaults', () => {
  assert.equal(items.isLoadoutSlot('head'), true);
  assert.equal(items.isLoadoutSlot('weapon:tommy_gun'), true);
  assert.equal(items.isLoadoutSlot('weapon:bazooka'), false);
  assert.equal(items.isLoadoutSlot('ball'), false);
  assert.equal(items.itemFitsSlot(items.getItem('codcity:skin:tommy_gun:gilded'), 'weapon:tommy_gun'), true);
  assert.equal(items.itemFitsSlot(items.getItem('codcity:skin:tommy_gun:gilded'), 'weapon:lupara'), false);

  const empty = items.gameLoadout([], 1);
  assert.equal(empty.cosmetics.character.name, 'Hooded Operative');
  assert.equal(empty.cosmetics.head, null);
  assert.deepEqual(empty.weapons.filter(weapon => weapon.unlocked).map(weapon => weapon.id), ['stiletto', 'service_pistol']);

  const dressed = items.gameLoadout([
    { slot: 'head', item_id: 'codcity:head:burning_fedora', instance_id: 'a' },
    { slot: 'feet', item_id: 'codcity:head:bowler_hat', instance_id: 'b' },
    { slot: 'weapon:tommy_gun', item_id: 'codcity:skin:tommy_gun:gilded', instance_id: 'c', wear_float: '0.031', paint_seed: 412 }
  ], 6);
  assert.equal(dressed.cosmetics.head.name, 'Burning Fedora');
  assert.equal(dressed.cosmetics.feet, null);
  const tommy = dressed.weapons.find(weapon => weapon.id === 'tommy_gun');
  assert.equal(tommy.unlocked, true);
  assert.equal(tommy.skin.exterior, 'Factory New');
  assert.equal(tommy.skin.seed, 412);
});

test('drop and weapon notifications read like the rest of the feed', () => {
  const note = items.dropNotification({ level: 7, item_id: 'codcity:skin:tommy_gun:gilded', float: 0.2 });
  assert.equal(note.title, 'Level 7 drop: Tommy Gun | Gilded');
  assert.equal(note.body, 'Epic · Field Tested · Legacy');
  assert.equal(note.ref, 'drop:7');
  assert.equal(items.weaponNotification(items.WEAPONS[4]).title, 'Unlocked Tommy Gun');
});

test('the public catalog lists odds, weapons and the shop without the default model', () => {
  const catalog = items.catalogPayload(DAY);
  assert.equal(catalog.items.length, items.ITEMS.length);
  assert.equal(catalog.default_character.default, true);
  assert.equal(catalog.items.find(item => item.rarity === 'Shiny').drop_only, true);
  assert.equal(catalog.shop.day, '2026-10-08');
  assert.equal(catalog.weapons.length, items.WEAPONS.length);
});
