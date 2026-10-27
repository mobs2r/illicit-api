#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const sourceRoot = path.resolve(process.argv[2] || '');
const outputPath = path.resolve(process.argv[3] || path.join(__dirname, 'catalog.local.json'));
const gameBuild = String(process.argv[4] || 'unknown').trim();

if (!sourceRoot || !fs.existsSync(sourceRoot)) {
  console.error('Usage: node build-catalog.js <recovered Resources directory> [output] [Steam build id]');
  process.exit(1);
}

function walk(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(fullPath));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.tres')) files.push(fullPath);
  }
  return files;
}

function parseScalar(raw) {
  const text = String(raw || '').trim();
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  if (text.startsWith('"') && text.endsWith('"')) {
    try { return JSON.parse(text); } catch { return text.slice(1, -1); }
  }
  return undefined;
}

function parseResource(filePath) {
  const data = {};
  const text = fs.readFileSync(filePath, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.+)$/.exec(line);
    if (!match) continue;
    const value = parseScalar(match[2]);
    if (value !== undefined) data[match[1]] = value;
  }
  const relativePath = path.relative(sourceRoot, filePath).replace(/\\/g, '/');
  const nativeId = path.basename(filePath, path.extname(filePath));
  const cosmetic = relativePath.startsWith('Cosmetic_') || relativePath.startsWith('Cosmetics/');
  const category = cosmetic ? 'cosmetic' : String(data.category || 'collectible').toLowerCase();
  const name = String(data.item_name || data.name || nativeId)
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase());
  return {
    native_id: nativeId,
    name,
    category,
    source_path: `res://Resources/${relativePath}`,
    sell_value: Number(data.sell_value) || 0,
    buy_price: cosmetic ? Math.max(0, Number(data.cost) || 0) : null,
    tier: Math.max(0, Number(data.tier) || 0),
    loot_weight: Number.isFinite(Number(data.loot_weight)) ? Number(data.loot_weight) : 1,
    average_size: Math.max(0.01, Number(data.average_size) || 1),
    generate_worth: data.generate_worth === true,
    can_be_sold: data.can_be_sold === true,
    stackable: data.stackable === true,
    max_stacks: Math.max(1, Number(data.max_stacks) || 1),
    unobtainable: data.unobtainable === true,
    trusted: true
  };
}

const items = walk(sourceRoot)
  .map(parseResource)
  .filter(item => item.native_id && !item.unobtainable)
  .sort((a, b) => a.native_id.localeCompare(b.native_id));

const duplicateIds = items.filter((item, index) => index > 0 && item.native_id === items[index - 1].native_id);
if (duplicateIds.length) {
  console.error(`Duplicate native ids: ${[...new Set(duplicateIds.map(item => item.native_id))].join(', ')}`);
  process.exit(1);
}

const catalog = {
  schema_version: 1,
  steam_app_id: '3146520',
  game_build: gameBuild,
  source: 'Recovered metadata from the locally installed WEBFISHING build',
  generated_at: new Date().toISOString(),
  item_count: items.length,
  items
};

fs.writeFileSync(outputPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
console.log(`Wrote ${items.length} trusted WEBFISHING definitions to ${outputPath}`);
console.log('Upload this file and set WEBFISHING_CATALOG_URL. Do not commit it.');
