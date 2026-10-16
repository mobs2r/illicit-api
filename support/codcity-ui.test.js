'use strict';
// Cod.City front-end helpers from index.html, run in isolation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const slice = (from, to) => {
  const start = html.indexOf(from);
  const end = html.indexOf(to, start);
  assert.ok(start > 0 && end > start, `${from} not found`);
  return html.slice(start, end);
};

test('Cod.City is a searchable library tile, not a banner above the grid', () => {
  assert.doesNotMatch(html, /<section id="codcityHub"/);
  const render = slice('    function renderGameLibraryTiles()', '    renderGameLibraryTiles();');
  assert.match(render, /catalog = \['codcity'/);
  assert.match(render, /data-game-tile="codcity"/);
  assert.match(render, /libraryGames\[id\]\.tags/);
  assert.match(render, /renderCodcityHubCard\(codcityLibraryData/);
});

test('3D loadout carries the selected canonical weapon and all equipped cosmetics without inventory writes', () => {
  const context = vm.createContext({ URLSearchParams, escapeHtml: value => String(value), codcityCatalog:null, codcityPickerSlot:null, codcityPreviewWeapon:'g11', codcityPreviewOrigin:'https://www.cod.city', codcityOwnedForSlot:()=>[], codcityArtSvg:()=>'', codcityItemFromId:()=>({}), codcityRarityColor:()=>'', codcityStatLabel:x=>x, codcityPickerHtml:()=>'' });
  vm.runInContext(slice('    function codcityLoadoutTabHtml(', '    function codcityLockerTabHtml('), context);
  const locker = {loadout:{cosmetics:{character:{name:'CIA',game_id:'c_usa_cia_mp_body_camo'},gloves:{game_id:'c_rus_spet_mp_body_standard'},cape:{game_id:'crimson'}},weapons:[{id:'m1911',name:'M1911',unlocked:true},{id:'g11',name:'G11',unlocked:true,skin:{name:'G11 | Gold',finish:'camo_gold'}}]}};
  const before = JSON.stringify(locker);
  const params = html => new URLSearchParams(html.match(/backpack-preview\.html#([^"]+)/)[1]);
  const p = params(context.codcityLoadoutTabHtml(locker));
  assert.equal(p.get('weapon'),'g11'); assert.equal(p.get('finish'),'camo_gold');
  assert.equal(p.get('gloves'),'c_rus_spet_mp_body_standard'); assert.equal(p.get('cape'),'crimson');
  context.codcityPickerSlot = 'gloves';
  assert.equal(params(context.codcityLoadoutTabHtml(locker)).get('weapon'),'g11');
  context.codcityPreviewWeapon = 'm1911';
  assert.equal(params(context.codcityLoadoutTabHtml(locker)).get('finish'),'standard');
  locker.loadout.cosmetics = {};
  assert.equal(params(context.codcityLoadoutTabHtml(locker)).get('model'),'c_usa_cia_mp_body_camo');
  locker.loadout.cosmetics = JSON.parse(before).loadout.cosmetics;
  assert.equal(JSON.stringify(locker),before);
  assert.match(html, /codcityPreviewWeapon = slot\.slice\(7\)/);
});

test('compact Cod.City tile preserves authenticated launch, inventory, service failure and sign-in actions', () => {
  const hub = { innerHTML: '' };
  const context = vm.createContext({ document: { getElementById: () => hub }, escapeHtml: value => String(value) });
  vm.runInContext(slice('    let codcityLibraryData', '    // ---- Cod.City inventory'), context);
  context.renderCodcityHubCard({ service: { launch_available: true }, locker: { unseen_drops: 2 } });
  assert.match(hub.innerHTML, /data-codcity-launch/);
  assert.match(hub.innerHTML, /data-codcity-open="backpack"/);
  assert.match(hub.innerHTML, /2 new/);
  assert.doesNotMatch(hub.innerHTML, /Recent activity|codcity-hub-card/);
  context.renderCodcityHubCard({ signedOut: true });
  assert.match(hub.innerHTML, /data-codcity-signin/); assert.doesNotMatch(hub.innerHTML, /data-codcity-launch/);
  context.renderCodcityHubCard({ service: { state: 'unconfigured' } });
  assert.match(hub.innerHTML, /data-codcity-launch disabled/);
  context.renderCodcityHubCard({ error: 'offline' });
  assert.match(hub.innerHTML, /data-codcity-refresh/); assert.doesNotMatch(hub.innerHTML, /data-codcity-launch/);
});

test('re-rendering puts focus back on the same control, or on the slot an equip came from', () => {
  const context = vm.createContext({});
  vm.runInContext(slice('    const CODCITY_FOCUS_ATTRS', '    function renderCodcityBackpack('), context);
  const el = (attrs) => ({
    attrs, dataset: Object.fromEntries(Object.entries(attrs).filter(([k]) => k.startsWith('data-codcity-')).map(([k, v]) => [k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase()), v])),
    hasAttribute: (name) => name in attrs, getAttribute: (name) => attrs[name], focused: false, focus() { this.focused = true; }
  });
  const panelOf = (els) => ({ contains: (e) => els.includes(e), querySelectorAll: (sel) => els.filter((e) => e.hasAttribute(sel.slice(1, -1))) });
  const tab = el({ 'data-codcity-tab': 'shop' });
  context.document = { activeElement: tab };
  const key = context.codcityFocusKey(panelOf([tab]));
  const fresh = [el({ 'data-codcity-tab': 'loadout' }), el({ 'data-codcity-tab': 'shop' })];
  context.codcityRestoreFocus(panelOf(fresh), key);
  assert.equal(fresh[1].focused, true);

  const choice = el({ 'data-codcity-equip': 'gloves', 'data-codcity-instance': 'abc' });
  context.document = { activeElement: choice };
  const equipKey = context.codcityFocusKey(panelOf([choice]));
  const slots = [el({ 'data-codcity-pick': 'character' }), el({ 'data-codcity-pick': 'gloves' }), el({ 'data-codcity-instance': 'other' })];
  context.codcityRestoreFocus(panelOf(slots), equipKey);
  assert.deepEqual(slots.map((s) => s.focused), [false, true, false], 'focus returns to the gloves slot, not another item');
  assert.doesNotThrow(() => context.codcityRestoreFocus(panelOf([]), { attr:'data-codcity-pick', value:'', slot:'' }), 'closing a picker may remove the previously focused control');

  context.document = { activeElement: el({ id: 'outside' }) };
  assert.equal(context.codcityFocusKey(panelOf([])), null);
});

test('the shop countdown reads hours and minutes and says soon once due', () => {
  const context = vm.createContext({ Date });
  vm.runInContext(slice('    function codcityCountdown(', '    function codcityShopTabHtml('), context);
  assert.equal(context.codcityCountdown(new Date(Date.now() + (2 * 60 + 5) * 60000 + 30000).toISOString()), '2h 5m');
  assert.equal(context.codcityCountdown(new Date(Date.now() + 9 * 60000 + 30000).toISOString()), '9m');
  assert.equal(context.codcityCountdown(new Date(Date.now() - 1000).toISOString()), 'soon');
  assert.equal(context.codcityCountdown('not a date'), 'soon');
  assert.match(html, /data-codcity-countdown="\$\{escapeHtml\(shop\.refreshes_at/);
});

test('a locked weapon picker explains when the chosen skin applies', () => {
  const context = vm.createContext({});
  vm.runInContext(`${slice('    function codcityOwnedForSlot(', '    function codcityLoadoutTabHtml(')}
    var escapeHtml = s => String(s); var codcityArtSvg = () => ''; var codcityItemFromId = id => ({ id }); var codcityItemMeta = () => ''; var codcityRarityColor = () => '#fff'; var codcityCatalog = null;`, context);
  const locker = { items: [], loadout: { weapons: [{ id: 'ak47', name: 'AK-47', unlocked: false, unlock_level: 12 }, { id: 'm1911', name: 'M1911', unlocked: true, unlock_level: 1 }] } };
  assert.match(context.codcityPickerHtml(locker, 'weapon:ak47', 'AK-47 skin'), /unlocks at level 12/);
  assert.doesNotMatch(context.codcityPickerHtml(locker, 'weapon:m1911', 'M1911 skin'), /unlocks at level/);
});

test('the drop reveal traps Tab, closes on Escape and on the backdrop after the reveal', () => {
  const reveal = slice('    function codcityRevealDrops(', '    document.addEventListener(\'click\', event => {');
  assert.match(reveal, /event\.key !== 'Tab'/);
  assert.match(reveal, /event\.target === overlay && !overlay\.querySelector\('\.codcity-reveal-result\[hidden\]'\)/);
});

test('match history shows the XP that counted toward levels', () => {
  const context = vm.createContext({ codcityCatalog: { levels: { xp_per_match_cap: 2500 } } });
  vm.runInContext(slice('    function codcityCountedXp(', '    function codcityMatchesHtml('), context);
  assert.equal(context.codcityCountedXp({ result: 'win', xp: 9999 }), 2500);
  assert.equal(context.codcityCountedXp({ result: 'abandoned', xp: 800 }), 0);
  assert.equal(context.codcityCountedXp({ result: 'loss', xp: 1350 }), 1350);
});

test('locker search matches names, finishes and wear, and new pieces are only badged after a first visit', () => {
  const context = vm.createContext({ Date });
  vm.runInContext(slice('    function codcityIsNew(', '    let codcityPickerSlot'), context);
  const skin = { name: 'AK-47 | Tiger', base_name: 'AK-47 | Tiger', rarity: 'Epic', exterior: 'Field Tested', weapon: 'ak47', acquired_at: '2026-10-09T05:00:00Z' };
  assert.equal(context.codcityLockerMatches(skin, 'tiger'), true);
  assert.equal(context.codcityLockerMatches(skin, 'field'), true);
  assert.equal(context.codcityLockerMatches(skin, 'ak47'), true);
  assert.equal(context.codcityLockerMatches(skin, 'gold'), false);
  assert.equal(context.codcityLockerMatches(skin, '  '), true);
  const before = Date.parse('2026-10-09T04:00:00Z'), after = Date.parse('2026-10-09T06:00:00Z');
  assert.equal(context.codcityIsNew(skin, before), true);
  assert.equal(context.codcityIsNew(skin, after), false);
  assert.equal(context.codcityIsNew(skin, 0), false, 'no badges before the first visit');
});

test('several waiting drops can be revealed at once and are all marked seen', () => {
  const reveal = slice('    function codcityRevealDrops(', '    document.addEventListener(\'click\', event => {');
  assert.match(reveal, /data-reveal-all/);
  assert.match(reveal, /queue\.length - index > 1/, 'only offered when more than one drop is left');
  assert.match(reveal, /codcityMarkDropsSeen\(rest\.map\(drop => drop\.id\)\)/);
  assert.match(reveal, /finished = true; revealAll\(\)/, 'a running reel cannot land after Reveal all');
});

test('shop cards offer Equip for pieces already owned', () => {
  const context = vm.createContext({ escapeHtml: (v) => String(v) });
  vm.runInContext(slice('    function codcityShopEquipButton(', '    function codcityShopTabHtml('), context);
  const locker = { items: [{ item_id: 'codcity:gloves:a', slot: 'gloves', instance_id: 'i1', equipped_slot: null }, { item_id: 'codcity:cape:b', slot: 'cape', instance_id: 'i2', equipped_slot: 'cape' }] };
  assert.match(context.codcityShopEquipButton(locker, 'codcity:gloves:a'), /data-codcity-equip="gloves" data-codcity-instance="i1"/);
  assert.match(context.codcityShopEquipButton(locker, 'codcity:cape:b'), /disabled>Equipped/);
  assert.equal(context.codcityShopEquipButton(locker, 'codcity:character:x'), '');
});

test('closing the reveal early never marks the drop seen, and retired drops land on a blank card', () => {
  const reveal = slice('    function codcityRevealDrops(', '    document.addEventListener(\'click\', event => {');
  assert.match(reveal, /clearTimeout\(landTimer\);\s*overlay\.remove\(\)/);
  assert.match(reveal, /if \(finished \|\| !overlay\.isConnected\) return;/);
  assert.match(reveal, /drop\.item \|\| \{ name: 'Retired piece'/);
});
