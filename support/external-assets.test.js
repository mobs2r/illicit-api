'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { assetUrl, loadJsonAssetSync, projectRef } = require('./external-assets');

const root = path.join(__dirname, '..');

test('external asset URLs stay empty until configured and reject unsafe values', () => {
  const fileConfig = {
    LIBRARY_MINECRAFT_IMAGE_URL: 'https://cdn.example/minecraft.jpg',
    LIBRARY_WEBFISHING_IMAGE_URL: '',
    WEBFISHING_BRIDGE_DLL_URL: 'https://cdn.example/IllicitWebfishingBridge.dll',
    WEBFISHING_CATALOG_URL: ''
  };
  assert.equal(assetUrl('LIBRARY_MINECRAFT_IMAGE_URL', {}, {}), '');
  assert.equal(assetUrl('LIBRARY_WEBFISHING_IMAGE_URL', {}, fileConfig), '');
  assert.equal(assetUrl('LIBRARY_MINECRAFT_IMAGE_URL', {}, fileConfig), 'https://cdn.example/minecraft.jpg');
  assert.equal(
    assetUrl('LIBRARY_MINECRAFT_IMAGE_URL', { LIBRARY_MINECRAFT_IMAGE_URL: 'https://cdn.example/from-env.jpg' }, fileConfig),
    'https://cdn.example/from-env.jpg'
  );
  for (const value of [
    'javascript:alert(1)',
    'file:///tmp/minecraft.jpg',
    'https://user:secret@cdn.example/minecraft.jpg',
    'not a url',
    ''
  ]) {
    assert.equal(assetUrl('LIBRARY_MINECRAFT_IMAGE_URL', { LIBRARY_MINECRAFT_IMAGE_URL: value }, {}), '');
  }
});

test('an unset catalog URL does not fetch and does not throw', () => {
  assert.equal(loadJsonAssetSync('WEBFISHING_CATALOG_URL', { env: {}, fileConfig: {} }), null);
});

test('supabase project refs are not accepted unless they look like a project id', () => {
  assert.equal(projectRef('OMERTA_SUPABASE_PROJECT_REF', {}, {}), '');
  assert.equal(projectRef('OMERTA_SUPABASE_PROJECT_REF', { OMERTA_SUPABASE_PROJECT_REF: 'https://db.example.supabase.co' }, {}), '');
  assert.equal(projectRef('ATLANTIS_SUPABASE_PROJECT_REF', { ATLANTIS_SUPABASE_PROJECT_REF: 'exampleprojectref' }, {}), 'exampleprojectref');
});

test('third-party library images, the bridge DLL, and the WEBFISHING catalog are not in the tree', () => {
  for (const relativePath of [
    'assets/library/minecraft.jpg',
    'assets/library/webfishing.jpg',
    'support/integrations/webfishing_lure/catalog.json',
    'support/integrations/webfishing_lure/gdweave/IllicitWebfishingBridge.dll'
  ]) {
    assert.equal(fs.existsSync(path.join(root, relativePath)), false, relativePath);
  }
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(server, /loadJsonAssetSync\('WEBFISHING_CATALOG_URL'\)/);
  assert.match(server, /LIBRARY_MINECRAFT_IMAGE_URL/);
  assert.match(server, /LIBRARY_WEBFISHING_IMAGE_URL/);
  assert.match(server, /WEBFISHING_BRIDGE_DLL_URL/);
  assert.doesNotMatch(server, /webfishing_lure\/catalog\.json/);
  assert.doesNotMatch(server, /assets', 'library', 'minecraft\.jpg'/);
  const committedConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'external-assets.json'), 'utf8'));
  for (const value of Object.values(committedConfig)) assert.equal(value, '');
});
