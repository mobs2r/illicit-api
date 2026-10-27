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
  assert.equal(external.downloadUrl, 'https://files.example/zeus.zip');
  assert.equal(external.guideUrl, '');
});

test('the offer points at the local zip when the env URL is unset', () => {
  const offer = companion.companionOffer({ env: {}, rootDir: root });
  assert.equal(offer.downloadUrl, '/chasterstrike/companion/download');
  assert.equal(offer.guideUrl, '/chasterstrike/companion/guide');
});

test('the extension page renders the download section and omits it when unavailable', () => {
  const shown = companion.renderExtensionPage({
    downloadUrl: '/chasterstrike/companion/download',
    guideUrl: '/chasterstrike/companion/guide'
  }, template);
  assert.match(shown, /id="companionDownload"/);
  assert.match(shown, /Shocks your PiShock when you die to a Zeus in CS2\. 18\+\. Starts in test mode\. Needs your own PiShock credentials\. Windows\./);
  assert.match(shown, /href="\/chasterstrike\/companion\/download"/);
  assert.match(shown, /href="\/chasterstrike\/companion\/guide"/);
  assert.match(shown, /class="button"/);
  const hidden = companion.renderExtensionPage(null, template);
  assert.equal(hidden.includes('id="companionDownload"'), false);
  assert.equal(hidden.includes('Download companion'), false);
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

test('the shipped companion zip does not contain wearer secrets', () => {
  const zip = companion.buildCompanionZip(root);
  assert.ok(zip.names.includes('zeus-shock/cli.js'));
  assert.ok(zip.names.includes('zeus-shock/config.example.json'));
  assert.equal(zip.names.some(name => /(^|\/)(config\.json|\.env)$/.test(name)), false);
  assert.equal(zip.names.some(name => name.includes('/logs/') || name.includes('/references/') || name.endsWith('.wav')), false);
});

test('the download and guide routes serve the zip and the setup guide', async () => {
  const dir = fixture();
  const app = express();
  companion.registerCompanionRoutes(app, { rootDir: dir });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const zip = await fetch(`http://127.0.0.1:${port}/chasterstrike/companion/download`);
    assert.equal(zip.status, 200);
    assert.match(zip.headers.get('content-type'), /application\/zip/);
    assert.match(zip.headers.get('content-disposition'), /chaster-strike-zeus-shock\.zip/);
    const names = companion.zipNames(Buffer.from(await zip.arrayBuffer()));
    assert.ok(names.includes('zeus-shock/cli.js'));
    assert.equal(names.some(name => name.endsWith('/config.json') || name.endsWith('/.env')), false);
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
