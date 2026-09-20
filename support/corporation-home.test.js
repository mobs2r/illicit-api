const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
const builds = JSON.parse(fs.readFileSync(path.join(root, 'builds.json'), 'utf8'));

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
  assert.match(html, /class="world-sigil" aria-hidden="true">⚡︎<\/span><h3>Omerta Chat/);
  assert.match(html, /class="world-sigil" aria-hidden="true">🔱︎<\/span><h3>Atlantis Chat/);
  assert.match(html, /<p>One coin, many worlds\.\.\.<\/p>/);
  assert.match(html, /<p>Play, collect, connect\.\.\.<\/p>/);
  assert.doesNotMatch(html, /All-ages community|Experimental social arcade|A distinct, PG world/);
  assert.match(html, /data-build="omerta">Build #[a-f0-9]{7}/);
  assert.match(html, /data-build="atlantis">Build #[a-f0-9]{7}/);
  assert.match(builds.omerta, /^[a-f0-9]{12}$/);
  assert.match(builds.atlantis, /^[a-f0-9]{12}$/);
  assert.match(html, /<button class="theme-toggle" id="theme-toggle"/);
  assert.match(html, />Docs <span aria-hidden="true">↗<\/span>/);
  assert.doesNotMatch(html, /Source &amp; docs/);
  assert.equal((html.match(/class="product"/g) || []).length, 5);
});

test('world links remain separate and public developer URLs never contain credentials', () => {
  assert.match(html, /href="https:\/\/omerta\.chat\/"/);
  assert.match(html, /href="https:\/\/ill\.up\.railway\.app\/"/);
  assert.match(html, /https:\/\/illicit\.up\.railway\.app/);
  assert.match(html, /\/api\/integrations\/downloads/);
  assert.doesNotMatch(html, /api[_-]?secret\s*[:=]|Bearer [A-Za-z0-9]/i);
});

test('theme and corporate tool scripts parse and render remote build data safely', () => {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  assert.equal(scripts.length, 2);
  scripts.forEach((script, index) => new vm.Script(script, { filename: `index.html:inline:${index}` }));
  assert.match(scripts[0], /prefers-color-scheme: light/);
  assert.match(scripts[1], /preview\.textContent = url/);
  assert.match(scripts[1], /label\.textContent =/);
  assert.match(scripts[1], /localStorage\.setItem\('illicit-corporation-theme'/);
  assert.doesNotMatch(scripts[1], /innerHTML\s*=/);
});
