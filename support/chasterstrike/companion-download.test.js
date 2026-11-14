'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const test = require('node:test');
const express = require('express');
const companion = require('./companion-download');

const root = path.join(__dirname, 'zeus-shock');
const template = path.join(__dirname, 'extension-config.html');
const mainPage = path.join(__dirname, 'extension-main.html');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-companion-'));
  fs.writeFileSync(path.join(dir, 'cli.js'), 'console.log("companion");\n');
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"fixture"}\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Setup\nCopy config.example.json to config.json.\n');
  fs.writeFileSync(path.join(dir, '.env.example'), 'PISHOCK_API_KEY=\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'config.json\n.env\n');
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist', 'Chaster-Strike.exe'), 'windows-portable-exe');
  fs.writeFileSync(path.join(dir, 'dist', 'Chaster-Strike.AppImage'), 'linux-appimage');
  fs.writeFileSync(path.join(dir, 'config.json'), '{"apiKey":"super-secret-api-key"}\n');
  fs.writeFileSync(path.join(dir, '.env'), 'PISHOCK_API_KEY=super-secret-api-key\n');
  fs.mkdirSync(path.join(dir, 'logs'));
  fs.writeFileSync(path.join(dir, 'logs', 'shock.log'), 'super-secret-api-key\n');
  fs.mkdirSync(path.join(dir, 'references'));
  fs.writeFileSync(path.join(dir, 'references', 'taser_hit.wav'), 'super-secret-api-key');
  return dir;
}

test('external download URL is used only when it is http(s)', () => {
  assert.equal(companion.externalDownloadUrl({ CHASTERSTRIKE_COMPANION_DOWNLOAD_URL: 'https://files.example/zeus.zip' }), 'https://files.example/zeus.zip');
  assert.equal(companion.externalDownloadUrl({ CHASTERSTRIKE_COMPANION_DOWNLOAD_URL: 'javascript:alert(1)' }), '');
  assert.equal(companion.externalDownloadUrl({ CHASTERSTRIKE_COMPANION_DOWNLOAD_URL: 'file:///tmp/zeus.zip' }), '');
  assert.equal(companion.externalDownloadUrl({}), '');
});

test('the offer hides the download when neither an env URL nor the companion folder exists', () => {
  const missing = path.join(os.tmpdir(), 'missing-zeus-companion');
  assert.equal(companion.companionOffer({ env: {}, rootDir: missing }), null);
  assert.equal(companion.companionSection(null), '');
  const external = companion.companionOffer({ env: { CHASTERSTRIKE_COMPANION_DOWNLOAD_URL: 'https://files.example/zeus.zip' }, rootDir: missing });
  assert.equal(external.windowsUrl, 'https://files.example/zeus.zip');
  assert.equal(external.linuxUrl, 'https://files.example/zeus.zip');
  assert.equal(external.guideUrl, '');
});

test('per-OS download URLs override the shared URL and the local zip', () => {
  const offer = companion.companionOffer({
    env: {
      CHASTERSTRIKE_COMPANION_DOWNLOAD_URL: 'https://files.example/shared.zip',
      CHASTERSTRIKE_COMPANION_DOWNLOAD_URL_WINDOWS: 'https://files.example/win.zip',
      CHASTERSTRIKE_COMPANION_DOWNLOAD_URL_LINUX: 'not a url'
    },
    rootDir: root
  });
  assert.equal(offer.windowsUrl, 'https://files.example/win.zip');
  assert.equal(offer.linuxUrl, 'https://files.example/shared.zip');
});

test('the offer points at the local single-file routes when the artifacts exist', () => {
  const dir = fixture();
  const offer = companion.companionOffer({ env: {}, rootDir: dir });
  assert.equal(offer.windowsUrl, '/chasterstrike/companion/download?os=windows');
  assert.equal(offer.linuxUrl, '/chasterstrike/companion/download?os=linux');
  assert.equal(offer.guideUrl, '/chasterstrike/companion/guide');
  assert.equal(companion.companionOffer({ env: {}, rootDir: root }), null);
});

test('the extension page renders both download buttons and omits the section when unavailable', () => {
  const shown = companion.renderExtensionPage({
    windowsUrl: '/chasterstrike/companion/download?os=windows',
    linuxUrl: '/chasterstrike/companion/download?os=linux',
    guideUrl: '/chasterstrike/companion/guide'
  }, template);
  const section = shown.slice(shown.indexOf('id="companionDownload"'), shown.indexOf('</section>', shown.indexOf('id="companionDownload"')));
  assert.match(section, /Companion App/);
  assert.match(section, /companion-ghost/);
  assert.match(section, /The official companion app will allow you to add actions to the lock live, rather than relying on the demo resolver\. It runs on your PC, rather than sending your demo files back to our server for resolving, making it slightly better for discreet users as well\. Furthermore, live access to in-game actions allows for even more fun integrations\. For example: shock connections for live shocks when dying to the Zeus-x27\./);
  assert.equal(section.includes('18+'), false);
  assert.match(section, /Download for Windows/);
  assert.match(section, /Download for Linux/);
  assert.match(section, /href="\/chasterstrike\/companion\/download\?os=windows"/);
  assert.match(section, /href="\/chasterstrike\/companion\/download\?os=linux"/);
  assert.match(section, /href="\/chasterstrike\/companion\/guide"/);
  const hidden = companion.renderExtensionPage(null, template);
  assert.equal(hidden.includes('id="companionDownload"'), false);
  assert.equal(hidden.includes('Download for Windows'), false);
  assert.equal(fs.readFileSync(template, 'utf8').includes(companion.MARKER), true);
  assert.equal(fs.readFileSync(mainPage, 'utf8').includes(companion.MARKER), false);
  assert.equal(fs.readFileSync(mainPage, 'utf8').includes('Companion App'), false);
});

test('the download route serves one portable file per OS and never the local config', async () => {
  const dir = fixture();
  const app = express();
  companion.registerCompanionRoutes(app, {
    rootDir: dir,
    env: { CHASTERSTRIKE_COMPANION_DOWNLOAD_URL_WINDOWS: 'https://files.example/Chaster-Strike.exe' }
  });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const linuxFile = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=linux`, { redirect: 'manual' });
    assert.equal(linuxFile.status, 200);
    assert.match(linuxFile.headers.get('content-disposition'), /Chaster-Strike\.AppImage/);
    assert.equal(await linuxFile.text(), 'linux-appimage');
    const windowsFile = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=windows`, { redirect: 'manual' });
    assert.equal(windowsFile.status, 302);
    assert.equal(windowsFile.headers.get('location'), 'https://files.example/Chaster-Strike.exe');
    const rejected = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=macos`);
    assert.equal(rejected.status, 400);
    const missing = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download`);
    assert.equal(missing.status, 400);
    const guide = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/guide`);
    assert.equal(guide.status, 200);
    const html = await guide.text();
    assert.match(html, /Setup guide/);
    assert.equal(html.includes('super-secret-api-key'), false);
    assert.equal(companion.artifactPath(dir, 'windows').endsWith(`${path.sep}dist${path.sep}Chaster-Strike.exe`), true);
    assert.equal(fs.readFileSync(path.join(dir, 'config.json'), 'utf8').includes('super-secret-api-key'), true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('the download section uses the panel color so its labels stay readable', () => {
  const css = fs.readFileSync(path.join(__dirname, 'extension.css'), 'utf8');
  assert.match(css, /\.config-extension \.companion-download \{[^}]*border-radius:\s*12px/);
  assert.match(css, /body\.companion-guide-page \{[^}]*background:\s*var\(--page\)/);
  assert.match(companion.guidePage('# Setup'), /companion-guide-page/);
});

test('an external URL does not print into the page unless it is http(s)', () => {
  const html = companion.companionSection({ downloadUrl: 'javascript:alert(1)', guideUrl: 'javascript:alert(2)' });
  assert.equal(html, '');
});

const TOKEN = 'github_pat_companionReadToken';
const SIGNED = 'https://objects.githubusercontent.com/release/signed?jwt=signed-secret-value';
const EXE = 'windows-from-github';
const APPIMAGE = 'linux-from-github';

function githubRelease() {
  return {
    tag_name: 'companion-v0.1.0',
    assets: [
      { id: 11, name: 'Chaster-Strike.exe', size: Buffer.byteLength(EXE), updated_at: '2026-10-27T12:00:00Z' },
      { id: 12, name: 'Chaster-Strike.AppImage', size: Buffer.byteLength(APPIMAGE), updated_at: '2026-10-27T12:00:01Z' }
    ]
  };
}

function githubMock({ failAsset = false } = {}) {
  const calls = [];
  const logs = [];
  const fetchImpl = async (url, options = {}) => {
    const headers = { ...(options.headers || {}) };
    calls.push({ url: String(url), headers, redirect: options.redirect });
    if (String(url).includes('/releases/assets/')) {
      if (failAsset) throw new Error(`asset failed ${TOKEN} ${SIGNED}`);
      assert.equal(headers.Authorization, `Bearer ${TOKEN}`);
      assert.equal(headers.Accept, 'application/octet-stream');
      assert.equal(options.redirect, 'manual');
      return new Response(null, { status: 302, headers: { location: SIGNED } });
    }
    if (String(url) === SIGNED) {
      assert.equal(headers.Authorization, undefined);
      const asset = [...calls].reverse().find(call => call.url.includes('/releases/assets/'));
      const body = asset.url.endsWith('/11') ? EXE : APPIMAGE;
      return new Response(body, { status: 200, headers: { 'content-length': String(Buffer.byteLength(body)) } });
    }
    if (String(url).includes('/releases/latest') || String(url).includes('/releases/tags/')) {
      assert.equal(headers.Authorization, `Bearer ${TOKEN}`);
      assert.equal(headers.Accept, 'application/vnd.github+json');
      return Response.json(githubRelease());
    }
    throw new Error(`unexpected ${url}`);
  };
  return { calls, logs, fetchImpl, log: message => logs.push(message) };
}

async function withServer(options, run) {
  const app = express();
  companion.registerCompanionRoutes(app, options);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run(server.address().port);
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('a configured GitHub token streams the private release without exposing the token', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-proxy-'));
  const cacheDir = path.join(dir, 'cache');
  const mock = githubMock();
  const cache = { metadata: new Map(), inflight: new Map() };
  const env = {
    CHASTERSTRIKE_COMPANION_GITHUB_TOKEN: TOKEN,
    CHASTERSTRIKE_COMPANION_CACHE_DIR: cacheDir
  };
  const offer = companion.companionOffer({ env, rootDir: dir });
  assert.equal(offer.windowsUrl, '/chasterstrike/companion/download?os=windows');
  assert.equal(offer.linuxUrl, '/chasterstrike/companion/download?os=linux');
  assert.equal(JSON.stringify(offer).includes(TOKEN), false);
  await withServer({
    rootDir: dir,
    env,
    fetchImpl: mock.fetchImpl,
    now: () => 1_700_000_000_000,
    log: mock.log,
    cache
  }, async port => {
    const first = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=windows`, { redirect: 'manual' });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'application/octet-stream');
    assert.match(first.headers.get('content-disposition'), /attachment; filename="Chaster-Strike\.exe"/);
    assert.equal(first.headers.get('content-length'), String(Buffer.byteLength(EXE)));
    assert.equal(first.headers.get('location'), null);
    const body = await first.text();
    assert.equal(body, EXE);
    assert.equal(body.includes(TOKEN), false);
    assert.equal(body.includes('signed-secret-value'), false);
    const callsAfterFirst = mock.calls.length;
    assert.equal(callsAfterFirst, 3);
    const second = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=windows`, { redirect: 'manual' });
    assert.equal(await second.text(), EXE);
    assert.equal(mock.calls.length, callsAfterFirst);
    const linux = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=linux`, { redirect: 'manual' });
    assert.equal(await linux.text(), APPIMAGE);
    assert.match(linux.headers.get('content-disposition'), /Chaster-Strike\.AppImage/);
    assert.equal(mock.calls.some(call => call.url === SIGNED && call.headers.Authorization === undefined), true);
    assert.equal(mock.logs.join('\n').includes(TOKEN), false);
    assert.equal(mock.logs.join('\n').includes('signed-secret-value'), false);
    assert.equal([...first.headers].join('\n').includes(TOKEN), false);
    assert.equal([...first.headers].join('\n').includes('signed-secret-value'), false);
  });
});

test('an explicit download URL wins over the GitHub release and the local file', async () => {
  const dir = fixture();
  const mock = githubMock();
  await withServer({
    rootDir: dir,
    env: {
      CHASTERSTRIKE_COMPANION_GITHUB_TOKEN: TOKEN,
      CHASTERSTRIKE_COMPANION_DOWNLOAD_URL_WINDOWS: 'https://files.example/Chaster-Strike.exe',
      CHASTERSTRIKE_COMPANION_CACHE_DIR: path.join(dir, 'cache')
    },
    fetchImpl: mock.fetchImpl,
    log: mock.log,
    cache: { metadata: new Map(), inflight: new Map() }
  }, async port => {
    const windowsFile = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=windows`, { redirect: 'manual' });
    assert.equal(windowsFile.status, 302);
    assert.equal(windowsFile.headers.get('location'), 'https://files.example/Chaster-Strike.exe');
    assert.equal(mock.calls.length, 0);
    const linuxFile = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=linux`, { redirect: 'manual' });
    assert.equal(linuxFile.status, 200);
    assert.equal(await linuxFile.text(), APPIMAGE);
  });
});

test('GitHub failure falls back to a local file, and nothing configured returns 503', async () => {
  const dir = fixture();
  const failing = githubMock({ failAsset: true });
  const cacheDir = path.join(dir, 'cache');
  await withServer({
    rootDir: dir,
    env: { CHASTERSTRIKE_COMPANION_GITHUB_TOKEN: TOKEN, CHASTERSTRIKE_COMPANION_CACHE_DIR: cacheDir },
    fetchImpl: failing.fetchImpl,
    log: failing.log,
    cache: { metadata: new Map(), inflight: new Map() }
  }, async port => {
    const linuxFile = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=linux`);
    assert.equal(linuxFile.status, 200);
    assert.equal(await linuxFile.text(), 'linux-appimage');
    assert.equal(failing.logs.join('\n').includes(TOKEN), false);
    assert.equal(failing.logs.join('\n').includes('signed-secret-value'), false);
    assert.match(failing.logs.join('\n'), /\[redacted\]/);
  });
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-none-'));
  await withServer({ rootDir: empty, env: {}, fetchImpl: () => { throw new Error('should not fetch'); } }, async port => {
    const missing = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=windows`);
    assert.equal(missing.status, 503);
    const html = await missing.text();
    assert.match(html, /Companion download is not available yet/);
    assert.equal(missing.headers.get('content-type').includes('text/html'), true);
    const rejected = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=macos`);
    assert.equal(rejected.status, 400);
  });
});

test('download requests are rate limited per IP before GitHub is contacted', async () => {
  const seen = [];
  await withServer({
    rootDir: fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-rate-')),
    env: { CHASTERSTRIKE_COMPANION_GITHUB_TOKEN: TOKEN },
    fetchImpl: () => { throw new Error('should not fetch'); },
    rateLimit: key => {
      seen.push(key);
      return !String(key).includes('chasterstrike-companion-file:');
    }
  }, async port => {
    const limited = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=linux`);
    assert.equal(limited.status, 429);
    assert.equal(seen.some(key => key.startsWith('chasterstrike-companion-file:')), true);
  });
});

test('the disk cache drops the oldest files once it passes the byte cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-cache-'));
  fs.writeFileSync(path.join(dir, 'old.bin'), '12345');
  const older = Date.now() - 10_000;
  fs.utimesSync(path.join(dir, 'old.bin'), older / 1000, older / 1000);
  fs.writeFileSync(path.join(dir, 'new.bin'), 'abcde');
  companion.pruneCacheDir(dir, 6);
  assert.equal(fs.existsSync(path.join(dir, 'old.bin')), false);
  assert.equal(fs.readFileSync(path.join(dir, 'new.bin'), 'utf8'), 'abcde');
});
