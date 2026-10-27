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
