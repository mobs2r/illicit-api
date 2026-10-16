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

test('every item is a real Cod.City asset: Wii player models, gloves and camos on armory weapons', () => {
  // Player models and gloves point at bodies the Cod.City client loads.
  assert.deepEqual(items.ITEMS.filter(item => item.type === items.COSMETIC_TYPE && item.slot !== 'cape').map(item => item.game_id).sort(),
    ['c_rus_spet_mp_body_standard', 'c_rus_spet_mp_body_standard', 'c_usa_cia_mp_body_camo', 'c_usa_cia_mp_body_camo', 'zombie']);
  // Capes and cod.city finishes are the styles the game builds in engine.
  assert.deepEqual(items.ITEMS.filter(item => item.slot === 'cape').map(item => item.game_id).sort(),
    ['black-budget', 'crimson', 'ectoplasm', 'gilded', 'lava-lamp', 'midnight', 'money', 'neon']);
  const city = items.CAMOS.filter(camo => camo.collection === 'city');
  assert.equal(city.length, 24);
  assert.ok(city.every(camo => camo.finish.startsWith('city-') && camo.confirmed));
  assert.equal(items.getItem('codcity:skin:m1911:gilded').finish, 'city-gilded');
  // Weapons are the game's canonical armory ids, and every camo exists for every weapon.
  assert.ok(items.WEAPONS.some(weapon => weapon.id === 'raygun'));
  assert.equal(items.ITEMS.filter(item => item.type === items.SKIN_TYPE).length, items.WEAPONS.length * items.CAMOS.length);
  for (const finish of ['camo_gold', 'solid_camo_woodland', 'red-tiger-pattern', 'blue-tiger-pattern', 'pack-a-punch']) {
    assert.ok(items.CAMOS.some(camo => camo.finish === finish && camo.confirmed), finish);
  }
  assert.equal(items.getItem('codcity:skin:ak47:tiger').name, 'AK-47 | Tiger');
  assert.equal(items.getItem('codcity:skin:raygun:pack_a_punch').finish, 'pack-a-punch');
  assert.equal(items.getItem('codcity:head:pinstripe_fedora'), null);
  assert.equal(items.DEFAULT_CHARACTER.name, 'CIA Operative');
  assert.equal(items.DEFAULT_CHARACTER.game_id, 'c_usa_cia_mp_body_camo');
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
  const skin = items.getItem('codcity:skin:m1911:waw_pack_a_punch');
  const float = items.rollFloat(skin, () => 0.999);
  assert.ok(float >= skin.float_range[0] && float <= skin.float_range[1]);
  assert.equal(items.exteriorForFloat(float), 'Minimal Wear');
  assert.equal(items.rollFloat(items.getItem('codcity:gloves:recon_black')), null);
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

test('all weapons are available from rank one and leveling grants cosmetics only', () => {
  assert.equal(items.weaponsUnlockedAt(1).length, items.WEAPONS.length);
  assert.deepEqual(items.weaponsUnlockedBetween(3, 6), []);
  assert.equal(items.progressPayload(0).next_unlock, null);
  assert.equal(items.progressPayload(10_000_000).next_unlock, null);
});

test('the daily shop has a featured piece, a model or gloves, and camos from both discs, never Shiny', () => {
  const today = items.shopRotation(DAY);
  assert.equal(today.day, '2026-10-08');
  assert.equal(today.refreshes_at, '2026-10-09T00:00:00.000Z');
  assert.equal(today.items.length, 6);
  assert.equal(new Set(today.items.map(entry => entry.item_id)).size, 6);
  const rows = today.items.map(entry => ({ ...entry, item: items.getItem(entry.item_id) }));
  assert.ok(['Legendary', 'Mythical'].includes(rows[0].item.rarity));
  assert.equal(rows[0].featured, true);
  assert.equal(rows[1].item.type, items.COSMETIC_TYPE);
  assert.ok(rows.slice(2).every(row => row.item.type === items.SKIN_TYPE));
  assert.ok(rows.slice(2).some(row => row.item.collection === 'black_ops'));
  assert.ok(rows.slice(2).some(row => row.item.collection === 'reflex'));
  assert.ok(rows.every(row => row.item.rarity !== 'Shiny' && row.price === items.SHOP_PRICES[row.item.rarity]));
  // Same day, same shop; the next day rotates.
  assert.deepEqual(items.shopRotation(DAY + 60 * 60 * 1000), today);
  assert.notDeepEqual(items.shopRotation(DAY + 24 * 60 * 60 * 1000).items, today.items);
  assert.equal(items.shopPrice(rows[1].item_id, DAY), rows[1].price);
  assert.equal(items.shopPrice('codcity:skin:m1911:waw_pack_a_punch', DAY), null);
});

test('loadout slots accept only matching items, fall back to defaults, and map to the game', () => {
  assert.equal(items.isLoadoutSlot('gloves'), true);
  assert.equal(items.isLoadoutSlot('weapon:ak47'), true);
  assert.equal(items.isLoadoutSlot('weapon:bazooka'), false);
  assert.equal(items.isLoadoutSlot('head'), false);
  assert.equal(items.itemFitsSlot(items.getItem('codcity:skin:ak47:gold'), 'weapon:ak47'), true);
  assert.equal(items.itemFitsSlot(items.getItem('codcity:skin:ak47:gold'), 'weapon:m16'), false);

  const empty = items.gameLoadout([], 1);
  assert.equal(empty.cosmetics.character.name, 'CIA Operative');
  assert.equal(empty.cosmetics.gloves, null);
  assert.equal(empty.weapons.filter(weapon => weapon.unlocked).length, items.WEAPONS.length);
  assert.deepEqual(empty.customization, { model: 'c_usa_cia_mp_body_camo', gloves: 'outfit', cape: { style: 'none', emblem: true }, weaponSkins: Object.fromEntries(items.WEAPONS.map(w => [w.id, 'standard'])) });

  const dressed = items.gameLoadout([
    { slot: 'character', item_id: 'codcity:character:recon', instance_id: 'a' },
    { slot: 'gloves', item_id: 'codcity:character:spetsnaz', instance_id: 'b' },
    { slot: 'cape', item_id: 'codcity:cape:money', instance_id: 'd' },
    { slot: 'weapon:ak47', item_id: 'codcity:skin:ak47:red_tiger', instance_id: 'c', wear_float: '0.031', paint_seed: 412 }
  ], 14);
  assert.equal(dressed.cosmetics.character.name, 'Recon');
  assert.equal(dressed.cosmetics.gloves, null);
  const ak = dressed.weapons.find(weapon => weapon.id === 'ak47');
  assert.equal(ak.unlocked, true);
  assert.equal(ak.skin.exterior, 'Factory New');
  assert.equal(ak.skin.seed, 412);
  assert.equal(dressed.customization.model, 'c_usa_cia_mp_body_camo');
  assert.equal(dressed.customization.weaponSkins.ak47, 'red-tiger-pattern');
  assert.deepEqual(dressed.customization.cape, { style: 'money', emblem: true });
});

test('drop and weapon notifications read like the rest of the feed', () => {
  const note = items.dropNotification({ level: 7, item_id: 'codcity:skin:ak47:tiger', float: 0.2 });
  assert.equal(note.title, 'Level 7 drop: AK-47 | Tiger');
  assert.equal(note.body, 'Rare · Field Tested · Black Ops');
  assert.equal(note.ref, 'drop:7');
  assert.equal(items.weaponNotification(items.WEAPONS[4]).title, 'Unlocked M14');
});

test('prestige rank reset never unequips owned customization', () => {
  const rows = [{ slot: 'character', item_id: 'codcity:character:recon', instance_id: 'a' }];
  assert.equal(items.gameLoadout(rows, 1).cosmetics.character.name, 'Recon');
  assert.equal(items.gameLoadout(rows, 4).cosmetics.character.name, 'Recon');
});

test('the public catalog lists odds, weapons and the shop without the default model', () => {
  const catalog = items.catalogPayload(DAY);
  assert.equal(catalog.items.length, items.ITEMS.length + 1);
  assert.equal(catalog.items.find(item => item.id === items.DEVELOPER_CAPE.id).developer_only, true);
  assert.equal(catalog.default_character.default, true);
  assert.equal(catalog.items.find(item => item.rarity === 'Shiny').drop_only, true);
  assert.equal(catalog.shop.day, '2026-10-08');
  assert.equal(catalog.weapons.length, items.WEAPONS.length);
});
