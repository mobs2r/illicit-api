'use strict';

// Cod.City cosmetics live in the normal omerta inventory (user_inventory) as
// `codcity:*` items, so trading, auctions, salvage and trade-ups all work on
// them. This module owns the catalog and the rules around it:
//
// - Every item maps to something the Cod.City game can actually render: a
//   player model or glove set from the Wii discs, or a weapon camo from the
//   game's finish catalog. Nothing here is a concept item.
// - All base weapons are available immediately and are never inventory items.
// - Weapon camos and player models are inventory items, earned only from
//   level-up drops (CS:GO-style end-of-match drops) or bought from the daily
//   shop.
// - Everyone starts as the CIA operative with stock weapons; nothing else is
//   unlocked by default.
//
// Everything here is pure so it can be tested without a database.

const ITEM_PREFIX = 'codcity:';
const COSMETIC_TYPE = 'codcity_cosmetic';
const SKIN_TYPE = 'codcity_skin';
const ITEM_TYPES = Object.freeze([COSMETIC_TYPE, SKIN_TYPE]);

const COSMETIC_SLOTS = Object.freeze(['character', 'gloves', 'cape']);
const SLOT_LABELS = Object.freeze({ character: 'Player model', gloves: 'Gloves', cape: 'Cape' });

// Rarities reuse omerta's own tiers so colors, trade-ups and salvage line up.
const RARITIES = Object.freeze(['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythical', 'Shiny']);
// Relative drop weights; they sum to 10,000 so each is also a basis-point chance.
const DROP_WEIGHTS = Object.freeze({
  Common: 5000, Uncommon: 2500, Rare: 1500, Epic: 650, Legendary: 250, Mythical: 80, Shiny: 20
});
const SHOP_PRICES = Object.freeze({
  Common: 60, Uncommon: 110, Rare: 180, Epic: 300, Legendary: 520, Mythical: 850
});

// Collections name the disc an item comes from.
const COLLECTIONS = Object.freeze({
  black_ops: { id: 'black_ops', name: 'Black Ops', description: 'Camos and operators from the Black Ops Wii disc.' },
  reflex: { id: 'reflex', name: 'Modern Warfare: Reflex', description: 'Camos from the Modern Warfare: Reflex Wii disc.' },
  zombies: { id: 'zombies', name: 'Zombies', description: 'Pack-a-Punch finishes from the Zombies modes.' },
  city: { id: 'city', name: 'cod.city Originals', description: 'Finishes and capes made for cod.city, rendered in engine on the original models.' }
});

// Base weapons: all available at rank one, never stored in the inventory. Ids are the
// game's canonical armory keys (web/game/armory-catalog.mjs in Cod.City), so
// any variant of a weapon (_zm, _mp, upgraded, left hand) resolves to them.
const WEAPONS = Object.freeze([
  { id: 'm1911', name: 'M1911', kind: 'Pistol', level: 1 },
  { id: 'mp5k', name: 'MP5K', kind: 'SMG', level: 1 },
  { id: 'cz75', name: 'CZ75', kind: 'Pistol', level: 2 },
  { id: 'ak74u', name: 'AK74u', kind: 'SMG', level: 3 },
  { id: 'm14', name: 'M14', kind: 'Rifle', level: 4 },
  { id: 'olympia', name: 'Olympia', kind: 'Shotgun', level: 5 },
  { id: 'mpl', name: 'MPL', kind: 'SMG', level: 6 },
  { id: 'm16', name: 'M16', kind: 'Rifle', level: 7 },
  { id: 'stakeout', name: 'Stakeout', kind: 'Shotgun', level: 8 },
  { id: 'famas', name: 'FAMAS', kind: 'Rifle', level: 10 },
  { id: 'pm63', name: 'PM63', kind: 'SMG', level: 11 },
  { id: 'spas12', name: 'SPAS-12', kind: 'Shotgun', level: 12 },
  { id: 'ak47', name: 'AK-47', kind: 'Rifle', level: 14 },
  { id: 'galil', name: 'Galil', kind: 'Rifle', level: 16 },
  { id: 'aug', name: 'AUG', kind: 'Rifle', level: 18 },
  { id: 'hs10', name: 'HS10', kind: 'Shotgun', level: 20 },
  { id: 'g11', name: 'G11', kind: 'Rifle', level: 22 },
  { id: 'hk21', name: 'HK21', kind: 'LMG', level: 24 },
  { id: 'commando', name: 'Commando', kind: 'Rifle', level: 26 },
  { id: 'mp40', name: 'MP40', kind: 'SMG', level: 28 },
  { id: 'knife_ballistic', name: 'Ballistic Knife', kind: 'Special', level: 30 },
  { id: 'raygun', name: 'Ray Gun', kind: 'Wonder', level: 35 },
  { id: 'thundergun', name: 'Thunder Gun', kind: 'Wonder', level: 40 }
].map(weapon => Object.freeze({ ...weapon, level: 1 })));
const WEAPON_BY_ID = new Map(WEAPONS.map(weapon => [weapon.id, weapon]));

// `game_id` is the id the Cod.City client uses for the asset: a player body
// from its customization catalog, or a model from PLAYER_MODELS.
const DEFAULT_CHARACTER = Object.freeze({
  id: `${ITEM_PREFIX}character:cia`,
  name: 'CIA Operative',
  type: COSMETIC_TYPE,
  slot: 'character',
  rarity: 'Default',
  collection: 'black_ops',
  game_id: 'c_usa_cia_mp_body_camo',
  description: 'The hooded CIA field operative everyone starts as, with their original gloves.',
  art: Object.freeze({ palette: ['#23282b', '#4a5348', '#b7c0a8'], pattern: 'solid', glyph: '🕵️' }),
  default: true
});

// [key, name, rarity, collection, game_id, palette, pattern, glyph, description]
const COSMETIC_ROWS = {
  character: [
    ['spetsnaz', 'Spetsnaz Operative', 'Rare', 'black_ops', 'c_rus_spet_mp_body_standard', ['#2a2d2a', '#55604f', '#c9c2a8'], 'camo', '🪖', 'The Spetsnaz multiplayer body, with its own tactical gloves.'],
    ['recon', 'Recon', 'Epic', 'black_ops', 'c_usa_cia_mp_body_camo', ['#1b2016', '#3d4a2c', '#0e0f0c'], 'camo', '🥷', 'The CIA camo body: black gloves, painted fatigues.'],
    ['infected', 'Infected', 'Legendary', 'zombies', 'zombie', ['#1d2414', '#5f7a3a', '#c8d99a'], 'ghost', '🧟', 'Play as one of the undead from the Zombies modes.']
  ],
  gloves: [
    ['spetsnaz_tactical', 'Spetsnaz Tactical Gloves', 'Uncommon', 'black_ops', 'c_rus_spet_mp_body_standard', ['#1e1f1c', '#45473f', '#8c8e80'], 'solid', '🧤', 'Spetsnaz hands on any model.'],
    ['recon_black', 'Recon Black Gloves', 'Rare', 'black_ops', 'c_usa_cia_mp_body_camo', ['#0b0b0b', '#262626', '#5a5a5a'], 'solid', '🧤', 'The black glove design both recon outfits share.']
  ],
  // Cloth capes (cod.city web/player-cape.mjs); game_id is the cape style.
  // Each one prints the player's emblem on its back.
  cape: [
    ['crimson', 'Family Crimson Cape', 'Uncommon', 'city', 'crimson', ['#2a0f1a', '#8c1f3f', '#f2c6a0'], 'velvet', '🧣', 'Deep red velvet with your emblem stitched on.'],
    ['midnight', 'Midnight Velvet Cape', 'Rare', 'city', 'midnight', ['#0b1020', '#1f2b4d', '#8fa8ff'], 'velvet', '🧣', 'Long enough to hide a rifle. Dark enough to hide you.'],
    ['neon', 'Neon Wings Cape', 'Rare', 'city', 'neon', ['#06121f', '#00e5ff', '#ff4ecd'], 'glow', '🪽', 'Lit up like the Uptown strip.'],
    ['money', 'Money Cape', 'Epic', 'city', 'money', ['#0f2a12', '#2e7d32', '#c8e6c9'], 'money', '💸', 'Stitched from banknotes. Sheds twenties when you run.'],
    ['gilded', 'Gilded Cape', 'Epic', 'city', 'gilded', ['#3d2b00', '#d4af37', '#fff3b0'], 'gold', '🧣', 'Cloth of gold, for the family that has everything.'],
    ['lava_lamp', 'Lava Lamp Cape', 'Legendary', 'city', 'lava-lamp', ['#2b0033', '#ff2d95', '#ffb300'], 'lava', '🫠', 'Groovy, viscous, slightly radioactive.'],
    ['ectoplasm', 'Ectoplasm Cape', 'Legendary', 'city', 'ectoplasm', ['#062b14', '#39ff14', '#c6ffb3'], 'ghost', '👻', 'Haunted by every round it ever saw.'],
    ['black_budget', 'Black Budget Cape', 'Mythical', 'city', 'black-budget', ['#0d0d0d', '#5c4a00', '#ffcc00'], 'glow', '💼', 'Requisitioned off the books. Officially, it does not exist.']
  ]
};

// Weapon camos. `finish` is the id in Cod.City's shared finish catalog; ids
// confirmed in the game code are marked so with `confirmed`. The others use
// the camo's name stem, which is how the game names disc finishes.
// [key, name, rarity, collection, finish, palette, pattern, floatRange]
const CAMO_ROWS = [
  ['mint_condition', 'Mint Condition', 'Rare', 'city', 'city-mint-condition', ['#14372f', '#9ee9cb', '#fff5ef'], 'pearl'],
  ['bubblegum_blackout', 'Bubblegum Blackout', 'Epic', 'city', 'city-bubblegum-blackout', ['#191323', '#ff9bd0', '#efe8ff'], 'grid'],
  ['dusty', 'Dusty', 'Common', 'black_ops', 'dusty', ['#6e5f4b', '#a08c6e', '#cdbb9a'], 'camo'],
  ['olive', 'Olive', 'Common', 'black_ops', 'od', ['#3a3f22', '#5b6236', '#7d8550'], 'solid'],
  ['nevada', 'Nevada', 'Common', 'black_ops', 'nevada', ['#6b5a44', '#a38a68', '#d9c6a3'], 'camo'],
  ['sahara', 'Sahara', 'Common', 'black_ops', 'sahara', ['#8a6f45', '#c4a06a', '#e8d1a0'], 'camo'],
  ['woodland', 'Woodland', 'Common', 'black_ops', 'solid_camo_woodland', ['#24361c', '#3f5a2c', '#6a8448'], 'camo'],
  ['desert', 'Desert', 'Common', 'reflex', 'desert', ['#a08460', '#cdb48a', '#6e5a3e'], 'camo'],
  ['ice', 'Ice', 'Uncommon', 'black_ops', 'ice', ['#9fb6c6', '#d9e6ee', '#ffffff'], 'camo'],
  ['whiteout', 'Whiteout', 'Uncommon', 'black_ops', 'whiteout', ['#bfc4c8', '#e8eaec', '#8a9096'], 'camo'],
  ['yukon', 'Yukon', 'Uncommon', 'black_ops', 'yukon', ['#4d5a45', '#c9cfc6', '#7f8c75'], 'camo'],
  ['erdl', 'ERDL', 'Uncommon', 'black_ops', 'erdl', ['#2f3a22', '#5f6b3c', '#1a1a14'], 'camo'],
  ['digital', 'Digital', 'Uncommon', 'reflex', 'digital', ['#3f4a3a', '#6d7a62', '#9aa58c'], 'digital'],
  ['red', 'Red', 'Rare', 'black_ops', 'red', ['#4a0c0c', '#9c1c1c', '#d44040'], 'camo'],
  ['tiger', 'Tiger', 'Rare', 'black_ops', 'tiger', ['#6b5a2a', '#a8853a', '#141410'], 'tiger'],
  ['berlin', 'Berlin', 'Rare', 'black_ops', 'berlin', ['#4a4d52', '#7a7e85', '#2a2c30'], 'digital'],
  ['warsaw', 'Warsaw', 'Rare', 'black_ops', 'warsaw', ['#5a5f66', '#8d939b', '#2e3135'], 'digital'],
  ['siberia', 'Siberia', 'Rare', 'black_ops', 'siberia', ['#d7dbe0', '#9aa2ab', '#ffffff'], 'camo'],
  ['flora', 'Flora', 'Epic', 'black_ops', 'flora', ['#3e5a30', '#c9a94a', '#d86f8a'], 'camo'],
  ['blue_tiger', 'Blue Tiger', 'Epic', 'reflex', 'blue-tiger-pattern', ['#0e1e3a', '#2f5fb8', '#7fb2ff'], 'tiger'],
  ['red_tiger', 'Red Tiger', 'Epic', 'reflex', 'red-tiger-pattern', ['#2a0606', '#b8261f', '#ff7a5c'], 'tiger'],
  ['pack_a_punch', 'Pack-a-Punch', 'Legendary', 'zombies', 'pack-a-punch', ['#1a0d33', '#7c4dff', '#18ffff'], 'doppler', [0, 0.3]],
  ['gold', 'Gold', 'Mythical', 'black_ops', 'camo_gold', ['#4a3200', '#d4af37', '#fff3b0'], 'gold', [0, 0.3]],
  ['waw_pack_a_punch', 'Pack-a-Punch (World at War)', 'Shiny', 'zombies', 'waw-pack-a-punch', ['#2a0a00', '#ff6a00', '#ffd23f'], 'doppler', [0, 0.1]],
  // cod.city Originals: procedural finishes the game paints in the browser
  // (web/procedural-finishes.mjs) through the same paint-mask shader.
  ['night_ops', 'Night Ops', 'Common', 'city', 'city-night-ops', ['#0f141a', '#26313d', '#4fc3f7'], 'solid'],
  ['nickel_plate', 'Nickel Plate', 'Common', 'city', 'city-nickel-plate', ['#6f7378', '#c5cad0', '#ffffff'], 'chrome'],
  ['barnwood', 'Barnwood', 'Common', 'city', 'city-barnwood', ['#3e2a1b', '#7b5636', '#c9a77c'], 'wood'],
  ['redacted', 'Redacted', 'Uncommon', 'city', 'city-redacted', ['#1a1a1a', '#000000', '#ff3b3b'], 'redacted'],
  ['walnut', 'Walnut Stock', 'Uncommon', 'city', 'city-walnut', ['#2a170b', '#6d4527', '#9a6a40'], 'wood'],
  ['olive_grove', 'Olive Grove', 'Uncommon', 'city', 'city-olive-grove', ['#2f3a1c', '#6b7f3a', '#d9cf9c'], 'wood'],
  ['surveillance', 'Surveillance', 'Uncommon', 'city', 'city-surveillance', ['#1b1f24', '#3c4652', '#7cfc00'], 'grid'],
  ['chrome_switch', 'Chrome Switch', 'Rare', 'city', 'city-chrome-switch', ['#2b2b2b', '#cfd8dc', '#ffffff'], 'chrome'],
  ['pearl_grip', 'Pearl Grip', 'Rare', 'city', 'city-pearl-grip', ['#c8b99a', '#f3efe6', '#e8d6f5'], 'pearl'],
  ['rose_quartz', 'Rose Quartz', 'Rare', 'city', 'city-rose-quartz', ['#5a2235', '#f7a8c4', '#fff0f5'], 'crystal'],
  ['ransom', 'Ransom', 'Rare', 'city', 'city-ransom', ['#f5f0e6', '#111111', '#e53935'], 'collage'],
  ['nonnas_recipe', 'Nonna\u2019s Recipe', 'Rare', 'city', 'city-nonnas-recipe', ['#ffffff', '#c0392b', '#f6d48b'], 'checker'],
  ['brass_knuckle', 'Brass Knuckle', 'Rare', 'city', 'city-brass-knuckle', ['#3a2a10', '#b8862b', '#ffe08a'], 'brass'],
  ['black_budget', 'Black Budget', 'Epic', 'city', 'city-black-budget', ['#0d0d0d', '#5c4a00', '#ffcc00'], 'glow'],
  ['gilded', 'Gilded', 'Epic', 'city', 'city-gilded', ['#3d2b00', '#d4af37', '#fff3b0'], 'gold'],
  ['glitch', 'Glitch', 'Epic', 'city', 'city-glitch', ['#0a0a0a', '#00ffd5', '#ff00aa'], 'static'],
  ['casino_royale', 'Casino Royale', 'Epic', 'city', 'city-casino-royale', ['#0b3d2e', '#d4af37', '#b71c1c'], 'carpet'],
  ['disco_inferno', 'Disco Inferno', 'Legendary', 'city', 'city-disco-inferno', ['#2b1036', '#ff3d00', '#ffe66b'], 'disco'],
  ['ectoplasm', 'Ectoplasm', 'Legendary', 'city', 'city-ectoplasm', ['#062b14', '#39ff14', '#c6ffb3'], 'ghost'],
  ['crab_rave', 'Crab Rave', 'Mythical', 'city', 'city-crab-rave', ['#2b0a3d', '#ff5a36', '#00e5ff'], 'shell'],
  ['fade', 'Fade', 'Shiny', 'city', 'city-fade', ['#ff4fd8', '#ffd23f', '#3ad1ff'], 'fade', [0, 0.08]],
  ['doppler_static', 'Doppler Static', 'Shiny', 'city', 'city-doppler-static', ['#120a2a', '#7c4dff', '#00e5ff'], 'doppler', [0, 0.08]]
];
// Finish ids that appear verbatim in the Cod.City client code.
// cod.city's own `city-*` finishes are confirmed by construction.
const CONFIRMED_FINISHES = new Set(['solid_camo_woodland', 'camo_gold', 'red-tiger-pattern', 'blue-tiger-pattern', 'pack-a-punch', 'waw-pack-a-punch']);
const finishConfirmed = finish => CONFIRMED_FINISHES.has(finish) || finish.startsWith('city-');

function freezeItem(item) {
  item.art = Object.freeze(item.art);
  if (item.float_range) item.float_range = Object.freeze(item.float_range);
  return Object.freeze(item);
}

const COSMETICS = Object.freeze(Object.entries(COSMETIC_ROWS).flatMap(([slot, rows]) => rows.map(
  ([key, name, rarity, collection, gameId, palette, pattern, glyph, description]) => freezeItem({
    id: `${ITEM_PREFIX}${slot}:${key}`,
    name,
    type: COSMETIC_TYPE,
    slot,
    rarity,
    collection,
    game_id: gameId,
    description,
    art: { palette, pattern, glyph }
  })
)));

const CAMOS = Object.freeze(CAMO_ROWS.map(([key, name, rarity, collection, finish, palette, pattern, floatRange]) => Object.freeze({
  key, name, rarity, collection, finish, palette, pattern, float_range: floatRange || [0, 0.8], confirmed: finishConfirmed(finish)
})));

// Every camo exists for every weapon, CS:GO style: "AK-47 | Tiger".
const SKINS = Object.freeze(WEAPONS.flatMap(weapon => CAMOS.map(camo => freezeItem({
  id: `${ITEM_PREFIX}skin:${weapon.id}:${camo.key}`,
  name: `${weapon.name} | ${camo.name}`,
  skin_name: camo.name,
  type: SKIN_TYPE,
  slot: `weapon:${weapon.id}`,
  weapon: weapon.id,
  weapon_kind: weapon.kind,
  rarity: camo.rarity,
  collection: camo.collection,
  finish: camo.finish,
  description: camo.collection === 'city' ? `${camo.name}, a cod.city finish painted in engine on the ${weapon.name}.` : `${COLLECTIONS[camo.collection].name} ${camo.name} camo for the ${weapon.name}.`,
  float_range: [...camo.float_range],
  art: { palette: camo.palette, pattern: camo.pattern, glyph: '' }
}))));

const ITEMS = Object.freeze([...COSMETICS, ...SKINS]);
// Not part of drop/shop/trade-up pools. Available only through the server-owned
// developer locker; no marketable inventory instance is minted.
const DEVELOPER_CAPE = freezeItem({ id: 'codcity:cape:developer_spectrum', name: 'Developer Spectrum Cape',
  type: COSMETIC_TYPE, slot: 'cape', rarity: 'Shiny', collection: 'city', game_id: 'developer-spectrum',
  description: 'An exclusive developer cape with a slow rainbow color shift.',
  developer_only: true, tradable: false, marketable: false,
  art: { palette: ['#ff477e', '#5ce1e6', '#b56cff'], pattern: 'doppler', glyph: '🌈' } });
const DEVELOPER_ITEMS = Object.freeze([...ITEMS, DEVELOPER_CAPE]);
const ITEM_BY_ID = new Map([...DEVELOPER_ITEMS, DEFAULT_CHARACTER].map(item => [item.id, item]));
// Shiny chase items never appear in the shop; they only drop.
const DROP_ONLY_RARITIES = new Set(['Shiny']);

function getItem(itemId) {
  return ITEM_BY_ID.get(String(itemId || '')) || null;
}

function isCodcityItemId(itemId) {
  return String(itemId || '').startsWith(ITEM_PREFIX);
}

function isLoadoutSlot(slot) {
  const value = String(slot || '');
  return COSMETIC_SLOTS.includes(value) || (value.startsWith('weapon:') && WEAPON_BY_ID.has(value.slice(7)));
}

function itemFitsSlot(item, slot) {
  return Boolean(item && !item.default && item.slot === slot);
}

// ---- Levels -----------------------------------------------------------------
// Each level costs a little more than the last, flattening out at 5,000 XP.
const XP_PER_MATCH_CAP = 2500;
const MAX_LEVELS_PER_MATCH = 3;

function xpToNext(level) {
  return Math.min(5000, 1000 + 250 * (Math.max(1, Math.floor(level)) - 1));
}

function levelForXp(totalXp) {
  let remaining = Math.max(0, Math.floor(Number(totalXp) || 0));
  let level = 1;
  while (remaining >= xpToNext(level) && level < 10000) {
    remaining -= xpToNext(level);
    level += 1;
  }
  return { level, into: remaining, next: xpToNext(level) };
}

// The XP a match is worth toward levels. Abandoned matches earn nothing, and
// one match can never be worth more than XP_PER_MATCH_CAP.
function progressXpForMatch(match) {
  if (!match || match.result === 'abandoned') return 0;
  return Math.min(XP_PER_MATCH_CAP, Math.max(0, Math.floor(Number(match.xp) || 0)));
}

function progressPayload(totalXp, state = {}) {
  const lifetime = Math.max(0, Math.floor(Number(totalXp) || 0));
  const xp = Math.max(0, lifetime - (Number(state.prestige_xp) || 0));
  const raw = levelForXp(xp), level = Math.min(40, raw.level), into = level === 40 ? 0 : raw.into, next = level === 40 ? 0 : raw.next;
  return {
    level,
    xp,
    xp_into_level: into,
    xp_for_next: next,
    lifetime_xp: lifetime,
    prestige: Math.max(0, Math.floor(Number(state.prestige) || 0)),
    prestige_available: level === 40,
    next_unlock: null,
    progression: 'cosmetics-only',
    drops_per_level: 1
  };
}

// Applies a match's XP. Returns the new totals plus the levels newly reached,
// capped so a single huge report cannot mint a pile of drops at once.
function applyMatchXp(previousXp, match) {
  const before = Math.max(0, Math.floor(Number(previousXp) || 0));
  const gained = progressXpForMatch(match);
  const fromLevel = levelForXp(before).level;
  if (fromLevel >= 40) return { xp: before, gained: 0, fromLevel: 40, toLevel: 40, levels: [] };
  let xp = before + gained;
  let toLevel = levelForXp(xp).level;
  if (toLevel - fromLevel > MAX_LEVELS_PER_MATCH || toLevel >= 40) {
    toLevel = Math.min(40, fromLevel + MAX_LEVELS_PER_MATCH);
    // Park the player at the start of the capped level.
    let floor = 0;
    for (let level = 1; level < toLevel; level += 1) floor += xpToNext(level);
    xp = floor;
  }
  const levels = [];
  for (let level = fromLevel + 1; level <= toLevel; level += 1) levels.push(level);
  return { xp, gained: xp - before, fromLevel, toLevel, levels };
}

function weaponsUnlockedAt(level) {
  return [...WEAPONS];
}

function weaponsUnlockedBetween(fromLevel, toLevel) {
  return [];
}

// ---- Drops ------------------------------------------------------------------
function dropOdds() {
  const total = Object.values(DROP_WEIGHTS).reduce((sum, weight) => sum + weight, 0);
  return RARITIES.map(rarity => ({
    rarity,
    percent: Math.round(DROP_WEIGHTS[rarity] / total * 10000) / 100,
    items: ITEMS.filter(item => item.rarity === rarity).length
  }));
}

function rollRarity(rng = Math.random) {
  const total = Object.values(DROP_WEIGHTS).reduce((sum, weight) => sum + weight, 0);
  let roll = Math.max(0, Math.min(0.999999999, Number(rng()) || 0)) * total;
  for (const rarity of RARITIES) {
    roll -= DROP_WEIGHTS[rarity];
    if (roll < 0) return rarity;
  }
  return RARITIES[0];
}

function rollFloat(item, rng = Math.random) {
  if (!item?.float_range) return null;
  const [min, max] = item.float_range;
  return Math.round((min + Math.max(0, Math.min(0.999999, Number(rng()) || 0)) * (max - min)) * 100000) / 100000;
}

// One CS:GO-style drop: pick a rarity by weight, then any item of that rarity.
function rollDrop(rng = Math.random) {
  const rarity = rollRarity(rng);
  const pool = ITEMS.filter(item => item.rarity === rarity);
  const item = pool[Math.min(pool.length - 1, Math.floor(Math.max(0, Number(rng()) || 0) * pool.length))];
  return { item, float: rollFloat(item, rng) };
}

// Prestige never awards a cape or gloves instead of the promised skin/model.
function rollPrestigeDrop(rng = Math.random) {
  const pool = ITEMS.filter(item => RARITIES.indexOf(item.rarity) >= RARITIES.indexOf('Rare') && (item.type === SKIN_TYPE || item.slot === 'character'));
  const roll = Math.max(0, Math.min(.999999999, Number(rng()) || 0));
  const item = pool[Math.floor(roll * pool.length)];
  return { item, float: rollFloat(item, rng) };
}

function exteriorForFloat(value) {
  if (value === null || value === undefined) return null;
  const float = Number(value);
  if (!Number.isFinite(float)) return null;
  if (float < 0.07) return 'Factory New';
  if (float < 0.15) return 'Minimal Wear';
  if (float < 0.38) return 'Field Tested';
  if (float < 0.45) return 'Well Worn';
  return 'Battle Scarred';
}

// ---- Shop -------------------------------------------------------------------
// A daily rotation: one featured Legendary or Mythical piece, one player model
// or glove set, and four weapon camos from at least two different discs.
function seededRandom(seedText) {
  let hash = 2166136261;
  for (const char of String(seedText)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  let state = hash >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shopDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function pick(list, rng, taken) {
  const open = list.filter(item => !taken.has(item.id));
  if (!open.length) return null;
  const item = open[Math.floor(rng() * open.length)];
  taken.add(item.id);
  return item;
}

function shopRotation(now = Date.now()) {
  const day = shopDay(now);
  const rng = seededRandom(`codcity-shop:${day}`);
  const buyable = ITEMS.filter(item => !DROP_ONLY_RARITIES.has(item.rarity));
  const taken = new Set();
  const top = item => ['Legendary', 'Mythical'].includes(item.rarity);
  const featured = pick(buyable.filter(top), rng, taken);
  const wearable = pick(buyable.filter(item => item.type === COSMETIC_TYPE && !top(item)), rng, taken);
  const skins = buyable.filter(item => item.type === SKIN_TYPE && !top(item));
  // Two camos from Black Ops and one from Reflex, so the shop is never one disc.
  const camos = [
    pick(skins.filter(item => item.collection === 'black_ops'), rng, taken),
    pick(skins.filter(item => item.collection === 'black_ops'), rng, taken),
    pick(skins.filter(item => item.collection === 'reflex'), rng, taken),
    pick(skins, rng, taken)
  ];
  const end = new Date(`${day}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000;
  return {
    day,
    refreshes_at: new Date(end).toISOString(),
    items: [featured, wearable, ...camos].filter(Boolean).map((item, index) => ({
      item_id: item.id,
      price: SHOP_PRICES[item.rarity],
      featured: index === 0
    }))
  };
}

function shopPrice(itemId, now = Date.now()) {
  const entry = shopRotation(now).items.find(item => item.item_id === itemId);
  return entry ? entry.price : null;
}

// ---- Payloads ---------------------------------------------------------------
function publicItem(item) {
  if (!item) return null;
  const payload = {
    id: item.id,
    name: item.name,
    type: item.type,
    slot: item.slot,
    rarity: item.rarity,
    collection: item.collection,
    description: item.description,
    art: item.art
  };
  if (item.game_id) payload.game_id = item.game_id;
  if (item.weapon) {
    payload.weapon = item.weapon;
    payload.weapon_kind = item.weapon_kind;
    payload.skin_name = item.skin_name;
    payload.finish = item.finish;
    payload.float_range = item.float_range;
  }
  if (item.default) payload.default = true;
  if (item.developer_only) Object.assign(payload, { developer_only: true, tradable: false, marketable: false });
  if (DROP_ONLY_RARITIES.has(item.rarity) && !item.developer_only) payload.drop_only = true;
  return payload;
}

function catalogPayload(now = Date.now()) {
  return {
    slots: COSMETIC_SLOTS.map(id => ({ id, name: SLOT_LABELS[id] })),
    weapons: WEAPONS,
    collections: Object.values(COLLECTIONS),
    camos: CAMOS.map(camo => ({ id: camo.key, name: camo.name, rarity: camo.rarity, collection: camo.collection, finish: camo.finish })),
    default_character: publicItem(DEFAULT_CHARACTER),
    items: DEVELOPER_ITEMS.map(publicItem),
    drop_odds: dropOdds(),
    shop: shopRotation(now),
    levels: { xp_per_match_cap: XP_PER_MATCH_CAP, max_levels_per_match: MAX_LEVELS_PER_MATCH, max_xp_per_level: 5000 }
  };
}

// The equipped look Cod.City renders. `rows` are the player's loadout rows
// already joined to inventory (missing or traded-away items are left out),
// so anything not equipped falls back to the default.
function gameLoadout(rows, level) {
  const bySlot = new Map((Array.isArray(rows) ? rows : [])
    .map(row => [row.slot, row])
    .filter(([slot, row]) => itemFitsSlot(getItem(row.item_id), slot)));
  const equippedItem = slot => {
    const row = bySlot.get(slot);
    if (!row) return null;
    const item = getItem(row.item_id);
    const float = row.wear_float === null || row.wear_float === undefined || item.type !== SKIN_TYPE ? null : Number(row.wear_float);
    return {
      item_id: item.id,
      instance_id: row.instance_id,
      name: row.nickname || item.name,
      rarity: item.rarity,
      art: item.art,
      ...(item.game_id ? { game_id: item.game_id } : {}),
      ...(item.type === SKIN_TYPE ? { finish: item.finish, float, exterior: exteriorForFloat(float), seed: Number(row.paint_seed) || 0 } : {})
    };
  };
  const cosmetics = {};
  for (const slot of COSMETIC_SLOTS) cosmetics[slot] = equippedItem(slot);
  if (!cosmetics.character) {
    cosmetics.character = { item_id: DEFAULT_CHARACTER.id, instance_id: null, name: DEFAULT_CHARACTER.name, rarity: DEFAULT_CHARACTER.rarity, art: DEFAULT_CHARACTER.art, game_id: DEFAULT_CHARACTER.game_id, default: true };
  }
  const weapons = WEAPONS.map(weapon => ({
      id: weapon.id,
      name: weapon.name,
      kind: weapon.kind,
      unlock_level: weapon.level,
      unlocked: true,
      skin: equippedItem(`weapon:${weapon.id}`)
  }));
  return {
    cosmetics,
    weapons,
    // The same look in the Cod.City client's own customization shape, ready to
    // merge into normalizeCustomization(): model, gloves and weaponSkins keyed
    // by canonical armory id ('standard' where nothing is equipped).
    customization: {
      model: cosmetics.character.game_id,
      gloves: cosmetics.gloves?.game_id || 'outfit',
      cape: { style: cosmetics.cape?.game_id || 'none', emblem: true },
      weaponSkins: Object.fromEntries(weapons.filter(weapon => weapon.unlocked).map(weapon => [weapon.id, weapon.skin?.finish || 'standard']))
    }
  };
}

function dropNotification(drop) {
  const item = getItem(drop.item_id);
  const exterior = exteriorForFloat(drop.float);
  return {
    kind: 'unlock',
    title: `Level ${drop.level} drop: ${item?.name || 'Cod.City item'}`,
    body: [item?.rarity, item?.type === SKIN_TYPE ? exterior : SLOT_LABELS[item?.slot], COLLECTIONS[item?.collection]?.name].filter(Boolean).join(' · '),
    ref: `drop:${drop.level}`
  };
}

function weaponNotification(weapon) {
  return {
    kind: 'unlock',
    title: `Unlocked ${weapon.name}`,
    body: `Reached level ${weapon.level}. Equip a skin for it in Loadout.`,
    ref: `weapon:${weapon.id}`
  };
}

module.exports = {
  ITEM_PREFIX,
  ITEM_TYPES,
  COSMETIC_TYPE,
  SKIN_TYPE,
  COSMETIC_SLOTS,
  SLOT_LABELS,
  RARITIES,
  DROP_WEIGHTS,
  SHOP_PRICES,
  COLLECTIONS,
  WEAPONS,
  CAMOS,
  DEFAULT_CHARACTER,
  ITEMS,
  DEVELOPER_CAPE,
  DEVELOPER_ITEMS,
  XP_PER_MATCH_CAP,
  MAX_LEVELS_PER_MATCH,
  getItem,
  isCodcityItemId,
  isLoadoutSlot,
  itemFitsSlot,
  xpToNext,
  levelForXp,
  progressXpForMatch,
  progressPayload,
  applyMatchXp,
  weaponsUnlockedAt,
  weaponsUnlockedBetween,
  dropOdds,
  rollRarity,
  rollFloat,
  rollDrop,
  rollPrestigeDrop,
  exteriorForFloat,
  seededRandom,
  shopRotation,
  shopPrice,
  publicItem,
  catalogPayload,
  gameLoadout,
  dropNotification,
  weaponNotification
};
