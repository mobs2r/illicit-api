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
const template = path.join(__dirname, 'extension-main.html');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-companion-'));
  fs.writeFileSync(path.join(dir, 'cli.js'), 'console.log("companion");\n');
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"fixture"}\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Setup\nCopy config.example.json to config.json.\n');
  fs.writeFileSync(path.join(dir, '.env.example'), 'PISHOCK_API_KEY=\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'config.json\n.env\n');
  fs.writeFileSync(path.join(dir, 'start.sh'), '#!/bin/sh\nexec node cli.js "$@"\n');
  fs.chmodSync(path.join(dir, 'start.sh'), 0o755);
  fs.writeFileSync(path.join(dir, 'start.bat'), '@echo off\r\nnode cli.js %*\r\n');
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

test('the offer points at the local per-OS zips when the env URL is unset', () => {
  const offer = companion.companionOffer({ env: {}, rootDir: root });
  assert.equal(offer.windowsUrl, '/chasterstrike/companion/download?os=windows');
  assert.equal(offer.linuxUrl, '/chasterstrike/companion/download?os=linux');
  assert.equal(offer.guideUrl, '/chasterstrike/companion/guide');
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
});

test('the companion zip leaves out config, env, logs, and reference audio', () => {
  const dir = fixture();
  const zip = companion.buildCompanionZip(dir);
  assert.deepEqual(companion.zipNames(zip.buffer), zip.names);
  assert.ok(zip.names.includes('zeus-shock/cli.js'));
  assert.ok(zip.names.includes('zeus-shock/README.md'));
  assert.ok(zip.names.includes('zeus-shock/.env.example'));
  assert.ok(zip.names.includes('zeus-shock/.gitignore'));
  assert.equal(zip.names.some(name => name.endsWith('/config.json') || name.endsWith('/.env')), false);
  assert.equal(zip.names.some(name => name.includes('/logs/') || name.includes('/references/') || name.endsWith('.wav')), false);
  assert.equal(zip.buffer.includes(Buffer.from('super-secret-api-key')), false);
  assert.equal(companion.buildCompanionZip(path.join(os.tmpdir(), 'missing-zeus-companion')), null);
});

test('windows and linux zips keep their launcher and drop secrets', () => {
  const windows = companion.buildCompanionZip(root, new Date(), 'windows');
  const linux = companion.buildCompanionZip(root, new Date(), 'linux');
  assert.ok(windows.names.includes('zeus-shock/start.bat'));
  assert.equal(windows.names.includes('zeus-shock/start.sh'), false);
  assert.ok(linux.names.includes('zeus-shock/start.sh'));
  assert.equal(linux.names.includes('zeus-shock/start.bat'), false);
  assert.equal(companion.zipModes(linux.buffer)['zeus-shock/start.sh'], 0o755);
  assert.match(linux.buffer.toString('utf8'), /#!\/bin\/sh/);
  assert.match(windows.buffer.toString('utf8'), /node cli\.js %\*/);
  for (const zip of [windows, linux]) {
    assert.equal(zip.names.some(name => /(^|\/)(config\.json|\.env)$/.test(name)), false);
    assert.equal(zip.names.some(name => name.includes('/logs/') || name.includes('/references/') || name.endsWith('.wav')), false);
  }
});

test('the download and guide routes serve the zip and the setup guide', async () => {
  const dir = fixture();
  const app = express();
  companion.registerCompanionRoutes(app, { rootDir: dir });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const linuxZip = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=linux`);
    assert.equal(linuxZip.status, 200);
    assert.match(linuxZip.headers.get('content-disposition'), /chaster-strike-zeus-shock-linux\.zip/);
    const linuxNames = companion.zipNames(Buffer.from(await linuxZip.arrayBuffer()));
    assert.ok(linuxNames.includes('zeus-shock/start.sh'));
    assert.equal(linuxNames.includes('zeus-shock/start.bat'), false);
    const windowsZip = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=windows`);
    const windowsBody = Buffer.from(await windowsZip.arrayBuffer());
    const windowsNames = companion.zipNames(windowsBody);
    assert.ok(windowsNames.includes('zeus-shock/start.bat'));
    assert.equal(windowsNames.some(name => name.endsWith('/config.json') || name.endsWith('/.env')), false);
    assert.equal(windowsBody.includes(Buffer.from('super-secret-api-key')), false);
    const rejected = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download?os=macos`);
    assert.equal(rejected.status, 400);
    const guide = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/guide`);
    assert.equal(guide.status, 200);
    const html = await guide.text();
    assert.match(html, /Setup guide/);
    assert.match(html, /config\.example\.json/);
    assert.equal(html.includes('super-secret-api-key'), false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('the download section uses the panel color so its labels stay readable', () => {
  const css = fs.readFileSync(path.join(__dirname, 'extension.css'), 'utf8');
  assert.match(css, /\.companion-download \{[^}]*background:\s*var\(--panel\)/);
  assert.match(css, /body\.companion-guide-page \{[^}]*background:\s*var\(--page\)/);
  assert.match(companion.guidePage('# Setup'), /companion-guide-page/);
});

test('an external URL does not print into the page unless it is http(s)', () => {
  const html = companion.companionSection({ downloadUrl: 'javascript:alert(1)', guideUrl: 'javascript:alert(2)' });
  assert.equal(html, '');
});
