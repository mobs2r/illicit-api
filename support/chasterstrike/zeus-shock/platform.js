'use strict';

// Native CS2 locations for Windows and Linux. A Proton prefix is not searched:
// CS2 on Linux and Steam Deck uses the native depot, and a Windows build under
// Proton should set cs2Dir explicitly.

const path = require('path');

const GAME_TAIL = ['steamapps', 'common', 'Counter-Strike Global Offensive'];
const GSI_CFG = 'gamestate_integration_chasterstrike.cfg';

function pathFor(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function readLibraryPaths(text) {
  const paths = [];
  const re = /"path"\s+"([^"]+)"/gi;
  let match;
  while ((match = re.exec(String(text || '')))) paths.push(match[1].replace(/\\\\/g, '\\'));
  return paths;
}

function steamRoots({ platform, env = {}, home = '' } = {}) {
  const roots = [];
  const add = (value) => { if (value) roots.push(value); };
  add(env.STEAM_DIR);
  if (platform === 'win32') {
    add('C:/Program Files (x86)/Steam');
    add('C:/Program Files/Steam');
    return roots;
  }
  if (platform === 'linux') {
    const join = path.posix.join;
    add(home && join(home, '.steam/steam'));
    add(home && join(home, '.steam/root'));
    add(home && join(home, '.local/share/Steam'));
    add(home && join(home, '.var/app/com.valvesoftware.Steam/.local/share/Steam'));
    return roots;
  }
  return roots;
}

function blankInstall(platformName) {
  return {
    platform: platformName,
    cs2Dir: '',
    consoleLogPath: '',
    gsiCfgDir: '',
    gsiCfgPath: '',
    vpkPath: '',
    found: false
  };
}

function fromCs2Dir(platform, cs2Dir, existsSync) {
  const p = pathFor(platform);
  const game = p.join(cs2Dir, 'game', 'csgo');
  const vpkPath = p.join(game, 'pak01_dir.vpk');
  const platformName = platform === 'win32' ? 'windows' : 'linux';
  let found = false;
  try { found = Boolean(existsSync(cs2Dir) || existsSync(vpkPath)); } catch { found = false; }
  return {
    platform: platformName,
    cs2Dir,
    consoleLogPath: p.join(game, 'console.log'),
    gsiCfgDir: p.join(game, 'cfg'),
    gsiCfgPath: p.join(game, 'cfg', GSI_CFG),
    vpkPath,
    found
  };
}

function resolveInstall({
  platform = 'linux',
  env = {},
  home = '',
  cs2Dir = '',
  existsSync = () => false,
  readFileSync = () => ''
} = {}) {
  if (platform !== 'win32' && platform !== 'linux') return blankInstall('');
  const explicit = String(cs2Dir || env.CHASTERSTRIKE_CS2_DIR || env.CS2_DIR || '').trim();
  if (explicit) return fromCs2Dir(platform, explicit, existsSync);
  const p = pathFor(platform);
  const seen = new Set();
  const candidates = [];
  const addRoot = (root) => {
    if (!root || seen.has(root)) return;
    seen.add(root);
    candidates.push(p.join(root, ...GAME_TAIL));
    for (const file of [p.join(root, 'steamapps', 'libraryfolders.vdf'), p.join(root, 'config', 'libraryfolders.vdf')]) {
      let text = '';
      try { if (existsSync(file)) text = readFileSync(file, 'utf8'); } catch { text = ''; }
      for (const lib of readLibraryPaths(text)) addRoot(lib);
    }
  };
  for (const root of steamRoots({ platform, env, home })) addRoot(root);
  for (const dir of candidates) {
    const vpk = p.join(dir, 'game', 'csgo', 'pak01_dir.vpk');
    let found = false;
    try { found = Boolean(existsSync(dir) || existsSync(vpk)); } catch { found = false; }
    if (found) return fromCs2Dir(platform, dir, existsSync);
  }
  return blankInstall(platform === 'win32' ? 'windows' : 'linux');
}

module.exports = {
  GSI_CFG,
  readLibraryPaths,
  resolveInstall,
  steamRoots
};
