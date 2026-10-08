'use strict';

// Cod.City cosmetics live in the normal omerta inventory (user_inventory) as
// `codcity:*` items, so trading, auctions, salvage and trade-ups all work on
// them. This module owns the catalog and the rules around it:
//
// - Weapons unlock with level and are never inventory items.
// - Weapon skins and cosmetics are inventory items, earned only from level-up
//   drops (CS:GO-style end-of-match drops) or bought from the daily shop.
// - Everyone starts as the Hooded Operative with stock weapons; nothing else
//   is unlocked by default.
//
// Everything here is pure so it can be tested without a database.

const ITEM_PREFIX = 'codcity:';
const COSMETIC_TYPE = 'codcity_cosmetic';
const SKIN_TYPE = 'codcity_skin';
const ITEM_TYPES = Object.freeze([COSMETIC_TYPE, SKIN_TYPE]);

const COSMETIC_SLOTS = Object.freeze(['character', 'head', 'face', 'body', 'back', 'feet']);
const SLOT_LABELS = Object.freeze({
  character: 'Character', head: 'Head', face: 'Face', body: 'Body', back: 'Back', feet: 'Feet'
});

// Rarities reuse omerta's own tiers so colors, trade-ups and salvage line up.
const RARITIES = Object.freeze(['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythical', 'Shiny']);
// Relative drop weights; they sum to 10,000 so each is also a basis-point chance.
const DROP_WEIGHTS = Object.freeze({
  Common: 5000, Uncommon: 2500, Rare: 1500, Epic: 650, Legendary: 250, Mythical: 80, Shiny: 20
});
const SHOP_PRICES = Object.freeze({
  Common: 60, Uncommon: 110, Rare: 180, Epic: 300, Legendary: 520, Mythical: 850
});

const COLLECTIONS = Object.freeze({
  legacy: { id: 'legacy', name: 'Legacy', description: 'The original Cod.City wardrobe: pinstripes, wingtips and walnut stocks.' },
  fever_dream: { id: 'fever_dream', name: 'Fever Dream', description: 'What the city sees after three days without sleep.' },
  black_budget: { id: 'black_budget', name: 'Black Budget', description: 'Requisitioned off the books. Officially, none of this exists.' }
});

// Base weapons: unlocked by level, never stored in the inventory.
const WEAPONS = Object.freeze([
  { id: 'stiletto', name: 'Stiletto', kind: 'Melee', level: 1 },
  { id: 'service_pistol', name: 'Service Pistol', kind: 'Pistol', level: 1 },
  { id: 'snub_38', name: 'Snub .38', kind: 'Pistol', level: 2 },
  { id: 'sawed_off', name: 'Sawed-Off', kind: 'Shotgun', level: 4 },
  { id: 'tommy_gun', name: 'Tommy Gun', kind: 'SMG', level: 6 },
  { id: 'whisper_smg', name: 'Whisper SMG', kind: 'SMG', level: 9 },
  { id: 'lupara', name: 'Lupara', kind: 'Shotgun', level: 12 },
  { id: 'marksman', name: 'Marksman Rifle', kind: 'Rifle', level: 16 },
  { id: 'hand_cannon', name: 'Hand Cannon', kind: 'Pistol', level: 20 }
].map(Object.freeze));
const WEAPON_BY_ID = new Map(WEAPONS.map(weapon => [weapon.id, weapon]));

const DEFAULT_CHARACTER = Object.freeze({
  id: `${ITEM_PREFIX}character:hooded_operative`,
  name: 'Hooded Operative',
  type: COSMETIC_TYPE,
  slot: 'character',
  rarity: 'Default',
  collection: 'black_budget',
  description: 'Standard-issue field agent. Hood up, badge off, no questions.',
  art: Object.freeze({ palette: ['#1d2229', '#3a4350', '#9fb3c8'], pattern: 'solid', glyph: '🕵️' }),
  default: true
});

// [key, name, rarity, collection, palette, pattern, glyph, description]
const COSMETIC_ROWS = {
  character: [
    ['torpedo', 'Torpedo', 'Common', 'legacy', ['#2b2420', '#6b5644', '#d9c3a5'], 'solid', '🧔', 'Hired muscle. Cheap suit, expensive habits.'],
    ['made_man', 'Made Man', 'Uncommon', 'legacy', ['#1e1b1b', '#5a1f1f', '#e8d9c0'], 'pinstripe', '🤵', 'Sworn in, paid up, never talks.'],
    ['consigliere', 'The Consigliere', 'Rare', 'legacy', ['#20242c', '#5b6575', '#e0d6c2'], 'pinstripe', '🧐', 'Every family needs someone who reads the fine print.'],
    ['dame_vittoria', 'Dame Vittoria', 'Epic', 'legacy', ['#2a0f1a', '#8c1f3f', '#f2c6a0'], 'velvet', '💃', 'Runs the casino floor and half the docks.'],
    ['mk_mime', 'MK Mime', 'Rare', 'black_budget', ['#f4f4f4', '#151515', '#d0263b'], 'stripes', '🤡', 'Graduated from a program that does not exist. Says nothing, ever.'],
    ['ghost_of_29', "Ghost of '29", 'Epic', 'fever_dream', ['#c9f5ff', '#6fd3ff', '#ffffff'], 'ghost', '👻', 'Still waiting by the garage on Valentine’s Day.'],
    ['disco_don', 'Disco Don', 'Epic', 'fever_dream', ['#2b1036', '#e04fd1', '#ffe66b'], 'disco', '🪩', 'A mirrorball where his head used to be. Nobody asks.'],
    ['agent_static', 'Agent Static', 'Legendary', 'black_budget', ['#0e0f12', '#7c8796', '#e6f0ff'], 'static', '📺', 'His face is a dead channel. His file is blank.'],
    ['nonna_inferno', 'Nonna Inferno', 'Legendary', 'fever_dream', ['#2a0a00', '#ff5a1f', '#ffd166'], 'flames', '👵', 'You didn’t finish your plate.'],
    ['rat_king', 'The Rat King', 'Mythical', 'fever_dream', ['#2d2a26', '#7a6a58', '#ff4d6d'], 'collage', '🐀', 'Six rats in a trench coat. All of them informants.'],
    ['crabcoin_capo', 'Crabcoin Capo', 'Shiny', 'fever_dream', ['#3a0d0d', '#ff6b4a', '#ffd700'], 'gold', '🦀', 'Moves sideways. Pays in shells. Drop-only.']
  ],
  head: [
    ['bowler_hat', 'Bowler Hat', 'Common', 'legacy', ['#1c1c1c', '#3d3d3d', '#b8a27a'], 'solid', '🎩', 'Round, reliable, rarely bulletproof.'],
    ['flat_cap', 'Flat Cap', 'Common', 'legacy', ['#4b3b2a', '#7d6448', '#c9b18f'], 'tweed', '🧢', 'Newsboy chic for the numbers runner.'],
    ['pinstripe_fedora', 'Pinstripe Fedora', 'Rare', 'legacy', ['#23262d', '#4a4f5a', '#e8e1d0'], 'pinstripe', '🎩', 'The hat that made the hub famous.'],
    ['tinfoil_fedora', 'Tinfoil Fedora', 'Uncommon', 'black_budget', ['#9aa3ad', '#dfe6ee', '#ffffff'], 'foil', '🛸', 'Blocks satellites, radio, and most compliments.'],
    ['witness_fishbowl', 'Witness Protection Fishbowl', 'Rare', 'fever_dream', ['#bfefff', '#3aa7d9', '#ff9f1c'], 'water', '🐟', 'A cod in a bowl, on your head. He saw everything.'],
    ['spaghetti_crown', 'Spaghetti Crown', 'Rare', 'fever_dream', ['#f6d48b', '#c0392b', '#2e7d32'], 'noodle', '🍝', 'Al dente royalty.'],
    ['burning_fedora', 'Burning Fedora', 'Epic', 'fever_dream', ['#1a0a05', '#ff6a00', '#ffd23f'], 'flames', '🔥', 'Somebody torched the hat shop. It was you.'],
    ['halo_of_bullets', 'Halo of Bullets', 'Legendary', 'fever_dream', ['#2a2014', '#c9a227', '#fff3b0'], 'brass', '😇', 'Forty-five rounds orbiting like a saint’s crown.']
  ],
  face: [
    ['cuban_cigar', 'Cuban Cigar', 'Common', 'legacy', ['#5b3a1e', '#a0522d', '#ff7043'], 'solid', '🚬', 'Smuggled, rolled, and never lit indoors.'],
    ['aviator_shades', 'Aviator Shades', 'Uncommon', 'legacy', ['#2f2f2f', '#c7a35a', '#5aa9e6'], 'chrome', '🕶️', 'You can’t testify about what you didn’t see.'],
    ['redacted_bar', 'Redacted Bar', 'Uncommon', 'black_budget', ['#000000', '#1a1a1a', '#ff3b3b'], 'redacted', '⬛', '[CLASSIFIED]'],
    ['gold_grill', 'Solid Gold Grill', 'Rare', 'fever_dream', ['#4a3200', '#e0b000', '#fff6c2'], 'gold', '😁', 'Smile for the lineup.'],
    ['laser_monocle', 'Laser Monocle', 'Epic', 'fever_dream', ['#1b0b0b', '#ff1744', '#ffcdd2'], 'neon', '🧐', 'Reads contracts. Burns them too.'],
    ['third_eye_visor', 'Third Eye Visor', 'Mythical', 'black_budget', ['#0b0221', '#7c4dff', '#18ffff'], 'psychic', '👁️', 'Project Stargate’s only success story.']
  ],
  body: [
    ['ghillie_tux', 'Ghillie Tuxedo', 'Uncommon', 'black_budget', ['#1f2a14', '#4b5d2a', '#a3b86c'], 'camo', '🌿', 'Black tie, blends into hedges.'],
    ['double_breasted', 'Double-Breasted Suit', 'Rare', 'legacy', ['#1b2233', '#34405e', '#c9b37e'], 'pinstripe', '🧥', 'Twice the buttons, twice the respect.'],
    ['casino_carpet', 'Casino Carpet Suit', 'Rare', 'fever_dream', ['#4a0d2b', '#d4a017', '#1b7a5a'], 'carpet', '🎰', 'Tailored from the floor of the Golden Cod.'],
    ['ransom_note_suit', 'Ransom Note Suit', 'Epic', 'fever_dream', ['#f5f0e6', '#111111', '#e53935'], 'collage', '✂️', 'Every letter cut from a different magazine.'],
    ['midnight_trench', 'Midnight Trench Coat', 'Legendary', 'legacy', ['#0b1020', '#1f2b4d', '#8fa8ff'], 'velvet', '🧥', 'Long enough to hide a Tommy. Dark enough to hide you.'],
    ['lava_lamp_trench', 'Lava Lamp Trench', 'Legendary', 'fever_dream', ['#2b0033', '#ff2d95', '#ffb300'], 'lava', '🫠', 'Groovy, viscous, slightly radioactive.'],
    ['molten_gold_suit', 'Molten Gold Suit', 'Mythical', 'fever_dream', ['#4a2a00', '#ffb300', '#fff3c4'], 'gold', '🏆', 'Still dripping. Leaves a trail of 24 karat footprints.']
  ],
  back: [
    ['violin_case', 'Violin Case', 'Uncommon', 'legacy', ['#2b1a12', '#6d3f26', '#d6b38a'], 'solid', '🎻', 'There is no violin.'],
    ['neon_wings', 'Neon Wings', 'Rare', 'fever_dream', ['#06121f', '#00e5ff', '#ff4ecd'], 'neon', '🪽', 'Lit up like the Uptown strip.'],
    ['money_cape', 'Money Cape', 'Epic', 'fever_dream', ['#0f2a12', '#2e7d32', '#c8e6c9'], 'money', '💸', 'Sheds twenties when you run.'],
    ['violin_jetpack', 'Violin Case Jetpack', 'Legendary', 'fever_dream', ['#2b1a12', '#ff7043', '#ffd54f'], 'flames', '🚀', 'There is still no violin. There is, however, thrust.'],
    ['glowing_briefcase', 'Black Budget Briefcase', 'Mythical', 'black_budget', ['#0d0d0d', '#ffcc00', '#fff8e1'], 'glow', '💼', 'Don’t open it. Whatever you do, don’t open it.']
  ],
  feet: [
    ['wingtips', 'Wingtips', 'Common', 'legacy', ['#3b2416', '#7a4a2a', '#e0c9a6'], 'brogue', '👞', 'Polished to a mirror, for counting cards off the floor.'],
    ['spats', 'Spats', 'Uncommon', 'legacy', ['#121212', '#f0ece2', '#9e9e9e'], 'solid', '👞', 'Dapper ankles are a mob tradition.'],
    ['glass_slippers', 'Glass Slippers', 'Uncommon', 'fever_dream', ['#d8f3ff', '#9bdcff', '#ffffff'], 'glass', '👠', 'Leave by midnight or leave in cuffs.'],
    ['cement_shoes', 'Cement Shoes', 'Rare', 'legacy', ['#6b6b6b', '#9e9e9e', '#d6d6d6'], 'concrete', '🧱', 'A classic fitting. Pairs well with the river.'],
    ['crab_claw_boots', 'Crab Claw Boots', 'Epic', 'fever_dream', ['#5a0f0f', '#ff5a36', '#ffd2c2'], 'shell', '🦀', 'Pinch first, ask questions never.'],
    ['rocket_loafers', 'Rocket Loafers', 'Legendary', 'fever_dream', ['#1a1a2e', '#ff6b35', '#f7c548'], 'flames', '🔥', 'Zero to getaway in 0.4 seconds.']
  ]
};

// [weapon, key, name, rarity, collection, palette, pattern, description, floatRange]
const SKIN_ROWS = [
  ['stiletto', 'fade', 'Fade', 'Shiny', 'fever_dream', ['#ff4fd8', '#ffd23f', '#3ad1ff'], 'fade', 'A sunset folded into steel.', [0, 0.08]],
  ['stiletto', 'doppler_static', 'Doppler Static', 'Shiny', 'black_budget', ['#120a2a', '#7c4dff', '#00e5ff'], 'doppler', 'Picks up a frequency only the agency can hear.', [0, 0.08]],
  ['stiletto', 'switchblade_chrome', 'Chrome Switch', 'Rare', 'legacy', ['#2b2b2b', '#cfd8dc', '#ffffff'], 'chrome', 'Click. Gleam. Gone.'],
  ['service_pistol', 'redacted', 'Redacted', 'Uncommon', 'black_budget', ['#000000', '#262626', '#ff3b3b'], 'redacted', 'Serial number [REMOVED].'],
  ['service_pistol', 'pearl_grip', 'Pearl Grip', 'Rare', 'legacy', ['#2c2c2c', '#f3efe6', '#c8b99a'], 'pearl', 'Mother-of-pearl, father of many problems.'],
  ['service_pistol', 'black_budget', 'Black Budget', 'Epic', 'black_budget', ['#0d0d0d', '#ffcc00', '#5c4a00'], 'glow', 'Paid for by a line item nobody can read.'],
  ['snub_38', 'nickel_plate', 'Nickel Plate', 'Common', 'legacy', ['#6f7378', '#c5cad0', '#ffffff'], 'chrome', 'Fits in a garter, a glovebox, or a cake.'],
  ['snub_38', 'rose_quartz', 'Rose Quartz', 'Rare', 'fever_dream', ['#5a2235', '#f7a8c4', '#fff0f5'], 'crystal', 'Pretty enough to forgive.'],
  ['sawed_off', 'barnwood', 'Barnwood', 'Common', 'legacy', ['#3e2a1b', '#7b5636', '#c9a77c'], 'wood', 'Cut down in a barn, used in a bar.'],
  ['sawed_off', 'disco_inferno', 'Disco Inferno', 'Legendary', 'fever_dream', ['#2b1036', '#ff3d00', '#ffe66b'], 'disco', 'Burn, baby, burn.'],
  ['tommy_gun', 'walnut', 'Walnut Stock', 'Uncommon', 'legacy', ['#3a2414', '#6d4527', '#2b2b2b'], 'wood', 'Chicago typewriter, factory finish.'],
  ['tommy_gun', 'ransom', 'Ransom', 'Rare', 'fever_dream', ['#f5f0e6', '#111111', '#e53935'], 'collage', 'WE HAVE YOUR DRUM MAG.'],
  ['tommy_gun', 'gilded', 'Gilded', 'Epic', 'legacy', ['#3d2b00', '#d4af37', '#fff3b0'], 'gold', 'The Tommy that made the hub famous.'],
  ['tommy_gun', 'ectoplasm', 'Ectoplasm', 'Legendary', 'fever_dream', ['#062b14', '#39ff14', '#c6ffb3'], 'ghost', 'Haunted by every drum it ever emptied.'],
  ['whisper_smg', 'night_ops', 'Night Ops', 'Common', 'black_budget', ['#0f141a', '#26313d', '#4fc3f7'], 'solid', 'Matte black, matte everything.'],
  ['whisper_smg', 'glitch', 'Glitch', 'Epic', 'black_budget', ['#0a0a0a', '#00ffd5', '#ff00aa'], 'static', 'The surveillance footage never loads.'],
  ['lupara', 'olive_grove', 'Olive Grove', 'Uncommon', 'legacy', ['#2f3a1c', '#6b7f3a', '#d9cf9c'], 'wood', 'An heirloom from the old country.'],
  ['lupara', 'nonnas_recipe', 'Nonna’s Recipe', 'Rare', 'fever_dream', ['#f6d48b', '#c0392b', '#ffffff'], 'checker', 'Red sauce, red checks, red mist.'],
  ['marksman', 'surveillance', 'Surveillance', 'Uncommon', 'black_budget', ['#1b1f24', '#3c4652', '#7cfc00'], 'grid', 'Thermal-ready. Watching since 1961.'],
  ['marksman', 'casino_royale', 'Casino Royale', 'Epic', 'fever_dream', ['#0b3d2e', '#d4af37', '#b71c1c'], 'carpet', 'Felt green, chip gold, all in.'],
  ['hand_cannon', 'brass_knuckle', 'Brass Knuckle', 'Rare', 'legacy', ['#3a2a10', '#b8862b', '#ffe08a'], 'brass', 'Heavy enough to argue with.'],
  ['hand_cannon', 'crab_rave', 'Crab Rave', 'Mythical', 'fever_dream', ['#2b0a3d', '#ff5a36', '#00e5ff'], 'shell', 'Every shot drops a beat. And a crab.']
];

function freezeItem(item) {
  item.art = Object.freeze(item.art);
  if (item.float_range) item.float_range = Object.freeze(item.float_range);
  return Object.freeze(item);
}

const COSMETICS = Object.freeze(Object.entries(COSMETIC_ROWS).flatMap(([slot, rows]) => rows.map(
  ([key, name, rarity, collection, palette, pattern, glyph, description]) => freezeItem({
    id: `${ITEM_PREFIX}${slot}:${key}`,
    name,
    type: COSMETIC_TYPE,
    slot,
    rarity,
    collection,
    description,
    art: { palette, pattern, glyph }
  })
)));

const SKINS = Object.freeze(SKIN_ROWS.map(([weapon, key, name, rarity, collection, palette, pattern, description, floatRange]) => freezeItem({
  id: `${ITEM_PREFIX}skin:${weapon}:${key}`,
  name: `${WEAPON_BY_ID.get(weapon).name} | ${name}`,
  skin_name: name,
  type: SKIN_TYPE,
  slot: `weapon:${weapon}`,
  weapon,
  rarity,
  collection,
  description,
  float_range: floatRange || [0, 0.8],
  art: { palette, pattern, glyph: weapon === 'stiletto' ? '🔪' : '🔫' }
})));

const ITEMS = Object.freeze([...COSMETICS, ...SKINS]);
const ITEM_BY_ID = new Map([...ITEMS, DEFAULT_CHARACTER].map(item => [item.id, item]));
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

function progressPayload(totalXp) {
  const xp = Math.max(0, Math.floor(Number(totalXp) || 0));
  const { level, into, next } = levelForXp(xp);
  const nextWeapon = WEAPONS.find(weapon => weapon.level > level) || null;
  return {
    level,
    xp,
    xp_into_level: into,
    xp_for_next: next,
    next_unlock: nextWeapon ? { weapon: nextWeapon.id, name: nextWeapon.name, level: nextWeapon.level } : null
  };
}

// Applies a match's XP. Returns the new totals plus the levels newly reached,
// capped so a single huge report cannot mint a pile of drops at once.
function applyMatchXp(previousXp, match) {
  const before = Math.max(0, Math.floor(Number(previousXp) || 0));
  const gained = progressXpForMatch(match);
  const fromLevel = levelForXp(before).level;
  let xp = before + gained;
  let toLevel = levelForXp(xp).level;
  if (toLevel - fromLevel > MAX_LEVELS_PER_MATCH) {
    toLevel = fromLevel + MAX_LEVELS_PER_MATCH;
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
  return WEAPONS.filter(weapon => weapon.level <= level);
}

function weaponsUnlockedBetween(fromLevel, toLevel) {
  return WEAPONS.filter(weapon => weapon.level > fromLevel && weapon.level <= toLevel);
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
// A daily rotation that mixes Legacy with the new collections: one featured
// high-tier piece, two Legacy pieces, and three from the new collections.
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
  const featured = pick(buyable.filter(item => ['Legendary', 'Mythical'].includes(item.rarity)), rng, taken);
  const legacy = [pick(buyable.filter(item => item.collection === 'legacy' && !['Legendary', 'Mythical'].includes(item.rarity)), rng, taken),
    pick(buyable.filter(item => item.collection === 'legacy' && !['Legendary', 'Mythical'].includes(item.rarity)), rng, taken)];
  const fresh = [0, 1, 2].map(() => pick(buyable.filter(item => item.collection !== 'legacy' && !['Legendary', 'Mythical'].includes(item.rarity)), rng, taken));
  const end = new Date(`${day}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000;
  return {
    day,
    refreshes_at: new Date(end).toISOString(),
    items: [featured, ...legacy, ...fresh].filter(Boolean).map((item, index) => ({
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
  if (item.weapon) {
    payload.weapon = item.weapon;
    payload.skin_name = item.skin_name;
    payload.float_range = item.float_range;
  }
  if (item.default) payload.default = true;
  if (DROP_ONLY_RARITIES.has(item.rarity)) payload.drop_only = true;
  return payload;
}

function catalogPayload(now = Date.now()) {
  return {
    slots: COSMETIC_SLOTS.map(id => ({ id, name: SLOT_LABELS[id] })),
    weapons: WEAPONS,
    collections: Object.values(COLLECTIONS),
    default_character: publicItem(DEFAULT_CHARACTER),
    items: ITEMS.map(publicItem),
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
      ...(item.type === SKIN_TYPE ? { float, exterior: exteriorForFloat(float), seed: Number(row.paint_seed) || 0 } : {})
    };
  };
  const cosmetics = {};
  for (const slot of COSMETIC_SLOTS) cosmetics[slot] = equippedItem(slot);
  if (!cosmetics.character) {
    cosmetics.character = { item_id: DEFAULT_CHARACTER.id, instance_id: null, name: DEFAULT_CHARACTER.name, rarity: DEFAULT_CHARACTER.rarity, art: DEFAULT_CHARACTER.art, default: true };
  }
  return {
    cosmetics,
    weapons: WEAPONS.map(weapon => ({
      id: weapon.id,
      name: weapon.name,
      kind: weapon.kind,
      unlock_level: weapon.level,
      unlocked: weapon.level <= level,
      skin: equippedItem(`weapon:${weapon.id}`)
    }))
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
  DEFAULT_CHARACTER,
  ITEMS,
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
