'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { assetUrl, loadJsonAsset, projectRef, fetchAsset, createAssetCache, createCatalogRefresher } = require('./external-assets');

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

function assetOptions(overrides = {}) {
  return {
    env: {},
    fileConfig: {},
    cache: createAssetCache(),
    cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'external-assets-')),
    timeoutMs: 2000,
    ttlMs: 1000,
    maxBytes: 1024,
    now: () => 1_000,
    fetchImpl: async () => {
      throw new Error('fetch should not run');
    },
    ...overrides
  };
}

test('an unset catalog URL does not fetch and does not throw', async () => {
  let called = false;
  const parsed = await loadJsonAsset('WEBFISHING_CATALOG_URL', assetOptions({
    fetchImpl: async () => { called = true; return new Response('{}'); }
  }));
  assert.equal(parsed, null);
  assert.equal(called, false);
});

test('hosted asset fetches are async, cached, and deduplicated', async () => {
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const options = assetOptions({
    env: { WEBFISHING_BRIDGE_DLL_URL: 'https://cdn.example/bridge.dll' },
    ttlMs: 500,
    fetchImpl: async () => {
      calls += 1;
      await gate;
      return new Response(Buffer.from('dll-bytes'));
    }
  });
  const pending = Promise.all([
    fetchAsset('WEBFISHING_BRIDGE_DLL_URL', options),
    fetchAsset('WEBFISHING_BRIDGE_DLL_URL', options)
  ]);
  release();
  const [first, second] = await pending;
  assert.equal(calls, 1);
  assert.equal(first.toString(), 'dll-bytes');
  assert.equal(second, first);
  await fetchAsset('WEBFISHING_BRIDGE_DLL_URL', options);
  assert.equal(calls, 1);
  const diskOnly = { ...options, cache: createAssetCache() };
  const fromDisk = await fetchAsset('WEBFISHING_BRIDGE_DLL_URL', diskOnly);
  assert.equal(fromDisk.toString(), 'dll-bytes');
  assert.equal(calls, 1);
  const expired = await fetchAsset('WEBFISHING_BRIDGE_DLL_URL', { ...diskOnly, now: () => 10_000 });
  assert.equal(expired.toString(), 'dll-bytes');
  assert.equal(calls, 2);
});

test('hosted asset failures keep the timeout and do not return a body', async () => {
  await assert.rejects(
    fetchAsset('WEBFISHING_BRIDGE_DLL_URL', assetOptions({
      env: { WEBFISHING_BRIDGE_DLL_URL: 'https://cdn.example/bridge.dll' },
      timeoutMs: 20,
      fetchImpl: (url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      })
    })),
    error => error.code === 'EXTERNAL_ASSET_TIMEOUT'
  );
  await assert.rejects(
    fetchAsset('WEBFISHING_BRIDGE_DLL_URL', assetOptions({
      env: { WEBFISHING_BRIDGE_DLL_URL: 'https://cdn.example/missing.dll' },
      fetchImpl: async () => new Response('missing', { status: 404 })
    })),
    error => error.code === 'EXTERNAL_ASSET_UPSTREAM'
  );
  await assert.rejects(
    fetchAsset('WEBFISHING_BRIDGE_DLL_URL', assetOptions({
      env: { WEBFISHING_BRIDGE_DLL_URL: 'https://cdn.example/big.dll' },
      maxBytes: 4,
      fetchImpl: async () => new Response(Buffer.alloc(32))
    })),
    error => error.code === 'EXTERNAL_ASSET_TOO_LARGE'
  );
});

test('a bridge DLL pin is verified before caching and a mismatch is never served', async () => {
  const body = Buffer.from('dll-bytes');
  const digest = crypto.createHash('sha256').update(body).digest('hex');
  let calls = 0;
  const matching = assetOptions({
    env: {
      WEBFISHING_BRIDGE_DLL_URL: 'https://cdn.example/bridge.dll',
      WEBFISHING_BRIDGE_DLL_SHA256: digest.toUpperCase()
    },
    fetchImpl: async () => {
      calls += 1;
      return new Response(body);
    }
  });
  assert.equal((await fetchAsset('WEBFISHING_BRIDGE_DLL_URL', matching)).toString(), 'dll-bytes');
  await fetchAsset('WEBFISHING_BRIDGE_DLL_URL', matching);
  const fromDisk = await fetchAsset('WEBFISHING_BRIDGE_DLL_URL', { ...matching, cache: createAssetCache() });
  assert.equal(fromDisk.toString(), 'dll-bytes');
  assert.equal(calls, 1);

  let mismatchedCalls = 0;
  const mismatched = assetOptions({
    env: {
      WEBFISHING_BRIDGE_DLL_URL: 'https://cdn.example/other.dll',
      WEBFISHING_BRIDGE_DLL_SHA256: digest
    },
    fetchImpl: async () => {
      mismatchedCalls += 1;
      return new Response(Buffer.from('other-bytes'));
    }
  });
  await assert.rejects(
    fetchAsset('WEBFISHING_BRIDGE_DLL_URL', mismatched),
    error => error.code === 'EXTERNAL_ASSET_INTEGRITY'
  );
  await assert.rejects(
    fetchAsset('WEBFISHING_BRIDGE_DLL_URL', mismatched),
    error => error.code === 'EXTERNAL_ASSET_INTEGRITY'
  );
  assert.equal(mismatchedCalls, 2);
  await assert.rejects(
    fetchAsset('WEBFISHING_BRIDGE_DLL_URL', assetOptions({
      env: {
        WEBFISHING_BRIDGE_DLL_URL: 'https://cdn.example/bridge.dll',
        WEBFISHING_BRIDGE_DLL_SHA256: 'not-a-digest'
      },
      fetchImpl: async () => { throw new Error('malformed pin must not fetch'); }
    })),
    error => error.code === 'EXTERNAL_ASSET_INTEGRITY'
  );
});

test('catalog refresh retries with backoff and reports a final failure', async () => {
  const delays = [];
  let calls = 0;
  const refresher = createCatalogRefresher({
    retryDelaysMs: [0, 5, 10],
    delayImpl: async ms => { delays.push(ms); },
    load: async () => {
      calls += 1;
      if (calls < 3) throw new Error('down');
      return { items: [{ id: 'rod' }] };
    },
    onSuccess: async () => {},
    onFailure: async () => { throw new Error('should have succeeded'); }
  });
  assert.deepEqual(await refresher.refresh(), { items: [{ id: 'rod' }] });
  assert.deepEqual(delays, [5, 10]);
  assert.equal(calls, 3);

  let failures = 0;
  const failing = createCatalogRefresher({
    retryDelaysMs: [0, 1],
    delayImpl: async () => {},
    load: async () => { throw new Error('still down'); },
    onSuccess: async () => { throw new Error('should have failed'); },
    onFailure: async () => { failures += 1; }
  });
  assert.equal(await failing.refresh(), null);
  assert.equal(failures, 1);

  let started = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const shared = createCatalogRefresher({
    retryDelaysMs: [0],
    load: async () => {
      started += 1;
      await gate;
      return 'ok';
    },
    onSuccess: async () => {},
    onFailure: async () => {}
  });
  const pending = Promise.all([shared.refresh(), shared.refresh()]);
  release();
  const [first, second] = await pending;
  assert.equal(started, 1);
  assert.equal(first, 'ok');
  assert.equal(second, 'ok');
});

test('a cached asset can be forced to refetch', async () => {
  let calls = 0;
  const options = assetOptions({
    env: { WEBFISHING_CATALOG_URL: 'https://cdn.example/catalog.json' },
    fetchImpl: async () => {
      calls += 1;
      return new Response(Buffer.from('{"items":[]}'));
    }
  });
  await fetchAsset('WEBFISHING_CATALOG_URL', options);
  await fetchAsset('WEBFISHING_CATALOG_URL', options);
  await fetchAsset('WEBFISHING_CATALOG_URL', { ...options, bypassCache: true });
  assert.equal(calls, 2);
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
  assert.match(server, /loadJsonAsset\('WEBFISHING_CATALOG_URL'/);
  assert.match(server, /await fetchAsset\(remote\.key/);
  assert.match(server, /EXTERNAL_ASSET_TIMEOUT/);
  assert.match(server, /EXTERNAL_ASSET_INTEGRITY/);
  assert.match(server, /createCatalogRefresher/);
  assert.match(server, /Keeping the last good catalog/);
  assert.match(server, /bypassCache: true/);
  assert.doesNotMatch(server, /spawnSync|fetchAssetSync/);
  assert.match(server, /LIBRARY_MINECRAFT_IMAGE_URL/);
  assert.match(server, /LIBRARY_WEBFISHING_IMAGE_URL/);
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  const downloads = fs.readFileSync(path.join(root, 'support/integration-downloads.js'), 'utf8');
  for (const key of ['LIBRARY_MINECRAFT_IMAGE_URL', 'LIBRARY_WEBFISHING_IMAGE_URL', 'WEBFISHING_BRIDGE_DLL_URL', 'WEBFISHING_BRIDGE_DLL_SHA256', 'WEBFISHING_CATALOG_URL']) {
    assert.match(envExample, new RegExp(`${key}=`));
    assert.match(readme, new RegExp(key));
  }
  const terms = /18\+|NSFW|adult-session|Chaster|Lovense|PiShock|e621|keyholder|wearer|Locked Launch|chasterstrike/i;
  assert.doesNotMatch(readme, terms);
  const restricted = fs.readFileSync(path.join(root, 'READEM.md'), 'utf8');
  for (const marker of ['/api/me/adult-session', 'CHASTER_CLIENT_ID', 'DIDIT_AGE_API_KEY', 'Apply Consequence']) {
    assert.ok(restricted.includes(marker), marker);
  }
  assert.match(downloads, /WEBFISHING_BRIDGE_DLL_URL/);
  assert.doesNotMatch(server, /webfishing_lure\/catalog\.json/);
  assert.doesNotMatch(server, /assets', 'library', 'minecraft\.jpg'/);
  const committedConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'external-assets.json'), 'utf8'));
  for (const value of Object.values(committedConfig)) assert.equal(value, '');
});
