#!/usr/bin/env node
'use strict';

// Builds the Thunderstore package for ResupplyLocker WEBFISHING:
//   dist/ResupplyLocker-WEBFISHING-Thunderstore-<version>.zip
// The archive uploads directly to thunderstore.io (community: webfishing) and
// imports into r2modman / Gale as a local mod.
//
// Usage: node support/integrations/webfishing_lure/build-thunderstore.js [--offline]
// Online, dependency versions are bumped to the latest GDWeave and Lure releases
// on Thunderstore; --offline keeps the versions pinned in thunderstore/manifest.json.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const here = __dirname;
const root = path.resolve(here, '..', '..', '..');
const offline = process.argv.includes('--offline');

function storedZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const { name, data } of entries) {
    const fileName = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034B50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    locals.push(local, fileName, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014B50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(fileName.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, fileName);
    offset += local.length + fileName.length + data.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

async function latestVersion(dependency) {
  const [namespace, name] = dependency.split('-');
  const response = await fetch(`https://thunderstore.io/api/experimental/package/${namespace}/${name}/`);
  if (!response.ok) throw new Error(`Thunderstore lookup for ${namespace}-${name} failed (${response.status})`);
  const data = await response.json();
  return `${namespace}-${name}-${data.latest.version_number}`;
}

async function main() {
  const manifestPath = path.join(here, 'thunderstore', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const gdweaveManifest = JSON.parse(fs.readFileSync(path.join(here, 'gdweave', 'manifest.json'), 'utf8'));
  if (manifest.version_number !== gdweaveManifest.Metadata.Version) {
    throw new Error(`Version mismatch: Thunderstore ${manifest.version_number} vs GDWeave ${gdweaveManifest.Metadata.Version}`);
  }
  if (!offline) {
    manifest.dependencies = await Promise.all(manifest.dependencies.map(latestVersion));
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  const modFolder = 'GDWeave/mods/ResupplyLocker';
  const entries = [
    ['manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)],
    ['icon.png', path.join(here, 'thunderstore', 'icon.png')],
    ['README.md', path.join(here, 'thunderstore', 'README.md')],
    ['CHANGELOG.md', path.join(here, 'thunderstore', 'CHANGELOG.md')],
    [`${modFolder}/IllicitWebfishingBridge.dll`, path.join(here, 'gdweave', 'IllicitWebfishingBridge.dll')],
    [`${modFolder}/manifest.json`, path.join(here, 'gdweave', 'manifest.json')],
    [`${modFolder}/config.example.json`, path.join(here, 'gdweave', 'config.example.json')]
  ].map(([name, source]) => ({ name, data: Buffer.isBuffer(source) ? source : fs.readFileSync(source) }));

  const outDir = path.join(root, 'dist');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `ResupplyLocker-WEBFISHING-Thunderstore-${manifest.version_number}.zip`);
  fs.writeFileSync(outFile, storedZip(entries));
  console.log(`Wrote ${path.relative(root, outFile)}`);
  console.log(`Dependencies: ${manifest.dependencies.join(', ')}`);
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
