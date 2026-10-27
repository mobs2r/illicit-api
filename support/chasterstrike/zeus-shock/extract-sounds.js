'use strict';

// Pulls the wearer's own CS2 taser sounds out of pak01_dir.vpk with
// Source2Viewer-CLI (ValveResourceFormat). Writes WAVs under references/,
// which is gitignored. Does not commit Valve audio and does not read game
// memory.

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { CANDIDATES, EVENT_FILES, EXCLUDED, parseSoundEvents, roleForPath } = require('./sounds');

const ROOT = __dirname;

function argValue(argv, name) {
  const inline = argv.find((arg) => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = argv.indexOf(name);
  if (index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--')) return argv[index + 1];
  return '';
}

function printHelp() {
  console.log(`Extract CS2 Zeus victim sounds from the local install.

node extract-sounds.js
node extract-sounds.js --cs2 "C:/Program Files (x86)/Steam/steamapps/common/Counter-Strike Global Offensive"
node extract-sounds.js --vpk "D:/.../game/csgo/pak01_dir.vpk" --vrf Source2Viewer-CLI

Install Source2Viewer-CLI from ValveResourceFormat releases and put it on PATH,
or pass --vrf. The script decompiles sounds/weapons/taser and the weapon/player
sound-event scripts. Hit/electrocution clips are marked arming. Fire, charge,
empty, and generic player-death clips are stored only so the matcher can reject
them. references/ is gitignored.
`);
}

function readVdfPaths(file) {
  if (!file || !fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  const paths = [];
  const re = /"path"\s+"([^"]+)"/gi;
  let match;
  while ((match = re.exec(text))) paths.push(match[1].replace(/\\\\/g, '\\'));
  return paths;
}

function existing(file) {
  try {
    return file && fs.existsSync(file) ? file : '';
  } catch (_) {
    return '';
  }
}

function findVpk(argv) {
  const direct = argValue(argv, '--vpk') || process.env.CS2_VPK || '';
  if (existing(direct)) return direct;
  const hinted = argValue(argv, '--cs2') || process.env.CS2_DIR || '';
  const homes = [process.env.USERPROFILE, process.env.HOME, os.homedir()].filter(Boolean);
  const steamRoots = [
    process.env.STEAM_DIR,
    'C:/Program Files (x86)/Steam',
    'C:/Program Files/Steam',
    ...homes.flatMap((home) => [
      path.join(home, '.steam/steam'),
      path.join(home, '.local/share/Steam'),
      path.join(home, 'Library/Application Support/Steam')
    ])
  ].filter(Boolean);
  const libraries = new Set();
  if (hinted) libraries.add(hinted);
  for (const root of steamRoots) {
    libraries.add(root);
    for (const lib of readVdfPaths(path.join(root, 'steamapps/libraryfolders.vdf'))) libraries.add(lib);
    for (const lib of readVdfPaths(path.join(root, 'config/libraryfolders.vdf'))) libraries.add(lib);
  }
  const rel = path.join('steamapps', 'common', 'Counter-Strike Global Offensive', 'game', 'csgo', 'pak01_dir.vpk');
  for (const lib of libraries) {
    const candidates = [
      path.join(lib, rel),
      path.join(lib, 'game', 'csgo', 'pak01_dir.vpk'),
      path.join(lib, 'pak01_dir.vpk')
    ];
    for (const candidate of candidates) {
      if (existing(candidate)) return candidate;
    }
  }
  return '';
}

function which(bin) {
  if (!bin) return '';
  if (path.isAbsolute(bin) && existing(bin)) return bin;
  const command = process.platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(command, [bin], { encoding: 'utf8' });
  if (result.status !== 0) return '';
  const line = String(result.stdout || '').split(/\r?\n/).map((item) => item.trim()).find(Boolean);
  return line || '';
}

function findVrf(argv) {
  const hinted = argValue(argv, '--vrf') || process.env.VRF_CLI || '';
  const names = [hinted, 'Source2Viewer-CLI', 'source2viewer-cli', 'VRF.CLI', 'vrf'].filter(Boolean);
  for (const name of names) {
    const found = which(name);
    if (found) return found;
  }
  return '';
}

function run(bin, args) {
  const result = spawnSync(bin, args, { encoding: 'utf8' });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error ? result.error.message : ''
  };
}

function walk(dir, found = []) {
  if (!fs.existsSync(dir)) return found;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, found);
    else found.push(full);
  }
  return found;
}

function toWav(file, ffmpeg) {
  const lower = file.toLowerCase();
  if (lower.endsWith('.wav')) return file;
  if (!lower.endsWith('.mp3')) return '';
  if (!ffmpeg) return '';
  const wav = file.replace(/\.mp3$/i, '.wav');
  const result = run(ffmpeg, ['-y', '-i', file, wav]);
  return result.ok && existing(wav) ? wav : '';
}

function manifestEntry(role, sourceFile, outName) {
  return {
    name: outName.replace(/\.[^.]+$/, ''),
    role: role.role,
    arms: Boolean(role.arms),
    vpk: role.vpk || '',
    event: role.event || '',
    note: role.note || role.reason || '',
    file: outName
  };
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    printHelp();
    return 0;
  }
  const vpk = findVpk(argv);
  const vrf = findVrf(argv);
  const outDir = path.resolve(ROOT, argValue(argv, '--out') || 'references');
  console.log('CS2 taser extract');
  console.log(`vpk: ${vpk || '(not found)'}`);
  console.log(`vrf: ${vrf || '(not found)'}`);
  for (const item of EXCLUDED) console.log(`excluded: ${item.vpk} — ${item.reason}`);
  if (!vpk || !vrf) {
    console.error('Need the CS2 pak01_dir.vpk and Source2Viewer-CLI. Pass --vpk and --vrf, or set CS2_VPK and VRF_CLI.');
    console.error('Decompile the arming clip with:');
    console.error('  Source2Viewer-CLI -i "<pak01_dir.vpk>" -o references/raw -d -e vsnd_c -f "sounds/weapons/taser/"');
    return 2;
  }
  fs.mkdirSync(outDir, { recursive: true });
  const rawDir = path.join(outDir, 'raw');
  fs.rmSync(rawDir, { recursive: true, force: true });
  fs.mkdirSync(rawDir, { recursive: true });
  const list = run(vrf, ['-i', vpk, '-l', '-e', 'vsnd_c', '-f', 'sounds/weapons/taser/']);
  const listed = `${list.stdout}\n${list.stderr}`
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\\/g, '/'))
    .filter((line) => /sounds\/weapons\/taser\/.+\.vsnd_c$/i.test(line));
  if (listed.length) {
    console.log('VPK sounds/weapons/taser/:');
    for (const line of listed) console.log(`  ${line}  ${roleForPath(line).role}${roleForPath(line).arms ? ' arming' : ''}`);
  } else {
    console.log('VPK listing returned no taser paths; decompile will still try the known names.');
    if (list.stderr) console.log(list.stderr.trim());
  }
  const decompile = run(vrf, ['-i', vpk, '-o', rawDir, '-d', '-e', 'vsnd_c', '-f', 'sounds/weapons/taser/']);
  if (!decompile.ok) {
    console.error(decompile.stderr || decompile.error || `Source2Viewer-CLI exited ${decompile.status}`);
    return 1;
  }
  const eventDir = path.join(outDir, 'events');
  fs.mkdirSync(eventDir, { recursive: true });
  const parsedEvents = [];
  for (const eventFile of EVENT_FILES) {
    const one = run(vrf, ['-i', vpk, '-o', eventDir, '-d', '-f', eventFile]);
    if (!one.ok) {
      console.log(`sound events not decompiled (${eventFile}): ${one.stderr.trim() || one.status}`);
      continue;
    }
  }
  for (const file of walk(eventDir)) {
    if (!/\.(txt|vsndevts|kv3)$/i.test(file) && fs.readFileSync(file).subarray(0, 64).includes(0)) continue;
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
    if (!/taser|electrocute/i.test(text)) continue;
    parsedEvents.push(...parseSoundEvents(text));
  }
  if (parsedEvents.length) {
    console.log('Sound events that mention these clips:');
    for (const event of parsedEvents) {
      console.log(`  ${event.event} -> ${event.file || '(no file)'} role=${event.role} arms=${event.arms}`);
    }
  } else {
    console.log('No taser lines found in decompiled sound events. Arming stays on taser_hit only.');
  }
  const ffmpeg = which('ffmpeg');
  const produced = walk(rawDir);
  const manifest = [];
  const wanted = new Map();
  for (const candidate of CANDIDATES) wanted.set(candidate.vpk.toLowerCase(), { ...candidate });
  for (const line of listed) {
    const key = line.toLowerCase();
    if (!wanted.has(key)) wanted.set(key, { vpk: line, ...roleForPath(line), event: '', note: roleForPath(line).reason || '' });
  }
  for (const event of parsedEvents) {
    if (!event.file) continue;
    const compiled = event.file.toLowerCase().endsWith('.vsnd') ? `${event.file}.vsnd_c`.toLowerCase() : event.file.toLowerCase();
    const bare = compiled.replace(/\.vsnd_c$/i, '');
    for (const [key, value] of wanted) {
      const keyBare = key.replace(/\.vsnd_c$/i, '');
      if (key === compiled || keyBare === bare || key.endsWith(bare)) {
        if (event.role === 'hit' && value.role !== 'excluded' && value.role !== 'shoot' && value.role !== 'handling') {
          value.role = 'hit';
          value.arms = true;
          value.event = event.event;
        }
        if (event.role === 'shoot' || event.role === 'handling' || event.role === 'excluded') {
          value.role = event.role;
          value.arms = false;
          value.event = event.event;
        }
      }
    }
  }
  for (const [key, role] of wanted) {
    const base = path.basename(key).replace(/\.vsnd_c$/i, '');
    const match = produced.find((file) => path.basename(file).toLowerCase().startsWith(base.toLowerCase()));
    if (!match) {
      console.log(`missing: ${role.vpk}`);
      continue;
    }
    const wav = toWav(match, ffmpeg);
    if (!wav) {
      console.log(`could not turn ${match} into wav${ffmpeg ? '' : ' (ffmpeg missing)'}`);
      continue;
    }
    const outName = `${role.role}-${base}.wav`;
    fs.copyFileSync(wav, path.join(outDir, outName));
    manifest.push(manifestEntry(role, wav, outName));
    console.log(`${role.arms ? 'arming' : 'reject'}: ${outName}`);
  }
  const arming = manifest.filter((item) => item.arms);
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify({ generated: new Date().toISOString(), files: manifest }, null, 2)}\n`);
  if (!arming.length) {
    console.error('No victim-side hit clip was extracted. Audio will not shock.');
    return 1;
  }
  console.log(`Wrote ${manifest.length} clip(s) to ${outDir}. ${arming.length} can arm. Not committed.`);
  return 0;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = {
  findVpk,
  findVrf,
  main
};
