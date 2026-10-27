'use strict';

// CS2 sound paths the extractor looks for. This environment has no CS2 install,
// so the names below are the ones public CS2 `play` commands, Source2Viewer
// path listings, and the CS:GO taser sound script agree on. `extract-sounds.js`
// checks them against the local VPK and against a decompiled sound-event
// script when Source2Viewer-CLI is available. Nothing in this file is audio.

const ARMING_ROLE = 'hit';

const CANDIDATES = Object.freeze([
  {
    role: 'hit',
    arms: true,
    vpk: 'sounds/weapons/taser/taser_hit.vsnd_c',
    event: 'victim impact / electrocution (CS:GO weapons/taser/taser_hit.wav; CS2 mods play sounds/weapons/taser/taser_hit.vsnd)',
    note: 'Arming reference. The zap played on the body that was hit.'
  },
  {
    role: 'shoot',
    arms: false,
    vpk: 'sounds/weapons/taser/taser_shoot.vsnd_c',
    event: 'Weapon_Taser.Single (fire). CS:GO wave weapons/taser/taser_shoot.wav.',
    note: 'Extracted so a nearby shot can lose to the hit clip. Never arms.'
  },
  {
    role: 'handling',
    arms: false,
    vpk: 'sounds/weapons/taser/taser_charging.vsnd_c',
    event: 'charge loop. Confirmed by a CS2 play sounds\\weapons\\taser\\taser_charging.vsnd command.',
    note: 'Never arms.'
  },
  {
    role: 'handling',
    arms: false,
    vpk: 'sounds/weapons/taser/taser_empty.vsnd_c',
    event: 'dry click. Listed in CS2 sound-path guides as taser_empty.vsnd_c.',
    note: 'Never arms.'
  },
  {
    role: 'handling',
    arms: false,
    vpk: 'sounds/weapons/taser/taser_charge_ready.vsnd_c',
    event: 'charge ready. Listed in CS2 sound-path guides as taser_charge_ready.vsnd_c.',
    note: 'Never arms.'
  }
]);

const EXCLUDED = Object.freeze([
  {
    vpk: 'sounds/player/death3.vsnd_c',
    reason: 'Generic player death. It plays for every weapon, and your own death is centered, so matching it would shock on any death.'
  },
  {
    vpk: 'sounds/player/death_fem_02.vsnd_c',
    reason: 'Generic player death. Same problem as death3.'
  }
]);

const EVENT_FILES = Object.freeze([
  'soundevents/game_sounds_weapons.vsndevts_c',
  'soundevents/game_sounds_player.vsndevts_c'
]);

function basename(vpkPath) {
  return String(vpkPath || '').split(/[/\\]/).pop().toLowerCase();
}

function roleForPath(vpkPath) {
  const pathText = String(vpkPath || '').replace(/\\/g, '/').toLowerCase();
  const base = basename(pathText);
  if (/\/player\//.test(pathText) || /death|pain|falldamage|bodyshot/.test(base)) {
    return { role: 'excluded', arms: false, reason: 'generic player sound' };
  }
  if (!/taser/.test(pathText)) return { role: 'ignore', arms: false, reason: 'not a taser asset' };
  if (/shoot|fire|single|distant|muzzle/.test(base)) return { role: 'shoot', arms: false };
  if (/empty|charg|ready|draw|equip|fidget|inspect/.test(base)) return { role: 'handling', arms: false };
  if (/hit|impact|zap|electrocute|shock|victim|body/.test(base)) return { role: 'hit', arms: true };
  return { role: 'review', arms: false, reason: 'taser file with an unclassified name' };
}

function roleForEvent(eventName, filePath) {
  const event = String(eventName || '').toLowerCase();
  const fromPath = roleForPath(filePath);
  if (/death|pain|falldamage|bodyshot/.test(event) && !/taser/.test(event)) {
    return { role: 'excluded', arms: false, reason: 'generic player event' };
  }
  if (/single|shoot|fire|muzzle|distant/.test(event)) return { role: 'shoot', arms: false };
  if (/empty|charg|ready|draw|equip|fidget/.test(event)) return { role: 'handling', arms: false };
  if (/hit|impact|electrocute|zap|shock/.test(event) && fromPath.role !== 'excluded') {
    return { role: 'hit', arms: true };
  }
  return fromPath;
}

function parseSoundEvents(text) {
  const source = String(text || '');
  const found = [];
  const re = /([A-Za-z0-9_.]+)\s*=\s*\{/g;
  const marks = [];
  let match;
  while ((match = re.exec(source))) marks.push({ name: match[1], index: match.index });
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index;
    const end = i + 1 < marks.length ? marks[i + 1].index : source.length;
    const body = source.slice(start, end);
    const files = [];
    const fileRe = /sounds\/[A-Za-z0-9_./\\-]+\.vsnd(?:_c)?/gi;
    let fileMatch;
    while ((fileMatch = fileRe.exec(body))) files.push(fileMatch[0].replace(/\\/g, '/'));
    if (!files.length && !/taser|electrocute|zeus/i.test(marks[i].name) && !/taser|electrocute/i.test(body)) continue;
    const unique = [...new Set(files)];
    if (!unique.length) {
      found.push({ event: marks[i].name, file: '', role: 'review', arms: false, reason: 'event has no vsnd path' });
      continue;
    }
    for (const file of unique) {
      const role = roleForEvent(marks[i].name, file);
      found.push({ event: marks[i].name, file, ...role });
    }
  }
  return found;
}

module.exports = {
  ARMING_ROLE,
  CANDIDATES,
  EVENT_FILES,
  EXCLUDED,
  parseSoundEvents,
  roleForEvent,
  roleForPath
};
