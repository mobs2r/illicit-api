const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));

test('main presents the corporation, not an Omerta login page', () => {
  assert.match(html, /<title>Illicit Corporation/);
  assert.match(html, /One foundation\.<em>Many worlds\.<\/em>/);
  assert.match(html, /id="platform"/);
  assert.match(html, /id="developers"/);
  assert.doesNotMatch(html, /id="login-modal"|id="adult-mode"|Chaster mode/);
  assert.equal(manifest.name, 'Illicit Corporation');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
});

test('corporation homepage uses the requested product and world branding', () => {
  assert.match(html, /<h3>Faked ID<\/h3>/);
  assert.doesNotMatch(html, /<h3>Illicit ID<\/h3>|LockLink|Explore the platform|Build with Illicit/);
  assert.match(html, /href="#platform">Explore /);
  assert.match(html, /href="\?developers#developers">Build /);
  assert.match(html, /class="world-sigil" aria-hidden="true">⚡️<\/span><h3>Omerta Chat/);
  assert.match(html, /class="world-sigil" aria-hidden="true">🔱<\/span><h3>Atlantis Chat/);
  assert.equal((html.match(/class="product"/g) || []).length, 5);
});

test('world links remain separate and public developer URLs never contain credentials', () => {
  assert.match(html, /href="https:\/\/omerta\.chat\/"/);
  assert.match(html, /href="https:\/\/ill\.up\.railway\.app\/"/);
  assert.match(html, /https:\/\/illicit\.up\.railway\.app/);
  assert.match(html, /\/api\/integrations\/downloads/);
  assert.doesNotMatch(html, /api[_-]?secret\s*[:=]|Bearer [A-Za-z0-9]/i);
});

test('inline corporate tool parses and uses safe text rendering for the selected URL', () => {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  assert.equal(scripts.length, 1);
  new vm.Script(scripts[0], { filename: 'index.html:inline' });
  assert.match(scripts[0], /preview\.textContent = url/);
  assert.doesNotMatch(scripts[0], /innerHTML\s*=/);
});
