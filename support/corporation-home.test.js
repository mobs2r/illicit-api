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
  assert.doesNotMatch(html, /Independent digital infrastructure|class="eyebrow"/);
  assert.match(html, /id="platform"/);
  assert.match(html, /id="worlds"/);
  assert.doesNotMatch(html, /id="developers"|id="principles"|Developer desk|How we build|world-select|copy-curl/);
  assert.doesNotMatch(html, /id="login-modal"|id="adult-mode"|Chaster mode/);
  assert.equal(manifest.name, 'Illicit Corporation');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
});

test('corporation homepage uses the requested product and world branding', () => {
  assert.match(html, /<h3>Faked ID<\/h3>/);
  assert.doesNotMatch(html, /<h3>Illicit ID<\/h3>|LockLink|Explore the platform|Build with Illicit/);
  assert.match(html, /href="#platform">Explore /);
  assert.match(html, /href="https:\/\/github\.com\/mobs2r\/illicit-corporation-site"[^>]*>Build /);
  assert.match(html, /class="world-sigil" aria-hidden="true"><svg class="world-zap"[^>]*><path d="[^"]+"\/><\/svg><\/span><h3>Omerta Chat/);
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
  const productGrid = html.match(/<div class="product-grid">([\s\S]*?)<\/div>\s*<\/section>/)?.[1] || '';
  assert.deepEqual([...productGrid.matchAll(/<h3>([^<]+)<\/h3>/g)].map(match => match[1]),
    ['Illicit API', 'Illicit AC', 'Resupply Locker', 'Faked ID', 'Faked CC', 'Mushroom']);
  assert.doesNotMatch(productGrid, /product-build|data-build="platform"|Build #/);
  assert.match(productGrid, /Illicit API<\/h3><p>A shared server API for accounts and integrations, with actions that can be traced and reviewed\./);
  assert.match(productGrid, /Illicit AC<\/h3><p>Anti-cheat signals for connected games\. It does not determine payment eligibility\./);
  assert.match(productGrid, /Resupply Locker<\/h3><p>Installable packages and server adapters that connect games to the Illicit platform\./);
  assert.match(productGrid, /Faked ID<\/h3><p>Links identities across participating products without merging their separate accounts\./);
  assert.match(productGrid, /Faked CC<\/h3><p>In development: connects real-money payments to product access, separate from in-game coins\./);
  assert.match(productGrid, /Mushroom<\/h3><p>Processes analytics from Omerta, Atlantis, and Vandam\(e\)bash to train Illicit API\. Third-party forks can opt in\./);
  assert.match(builds.platform, /^[a-f0-9]{40}$/);
  assert.doesNotMatch(productGrid, /product-tag|Game economy|CrabCoin/);
  assert.doesNotMatch(productGrid, /Omerta Chat|Atlantis Chat|Games Library|<h3>Arcade<\/h3>/);
  assert.doesNotMatch(html, /hero-meta|site-nav|section-head|Platform map|Connected worlds|Identity first|Separate worlds|Practical integrations/);
});

test('hero swaps one inline word cleanly without moving text', () => {
  assert.match(html, /<p class="hero-intro">Illicit builds the connective tissue behind <span class="hero-word-window" aria-hidden="true">/);
  assert.match(html, /<span class="hero-word" id="hero-word">gaming\.<\/span>/);
  assert.match(html, /const heroWords = \['gaming\.', 'fitness\.', 'identity\.', 'crypto\.', 'fiat\.', 'blogging\.', 'streaming\.', 'dating\.', 'development\.', 'collecting\.', 'commerce\.', 'analytics\.', 'community\.'\]/);
  assert.match(html, /heroWord\.textContent = heroWords\[wordIndex\]/);
  assert.match(html, /wordMotion\?\.matches\) return/);
  assert.match(html, /\.hero-word-window \{ display:inline-block; width:12ch; vertical-align:baseline; white-space:nowrap; \}/);
  assert.doesNotMatch(html, /hero-word-track|hero-word-rise|translateY\(-20\.15em\)/);
  assert.match(html, /<section class="hero" id="home"><canvas class="hero-canvas" id="hero-canvas" aria-hidden="true"><\/canvas>/);
  assert.match(html, /const initHeroMotion = \(\) =>/);
  assert.match(html, /new IntersectionObserver\(/);
  assert.match(html, /reducedMotion\?\.matches/);
  assert.doesNotMatch(html, /hero-grid-drift|hero-ambient-float|54px 54px/);
  assert.doesNotMatch(html, /hero-topic-window|hero-topic-track|hero-word-window:hover|animation-play-state:paused/);
  assert.match(html, /<span class="sr-only">gaming, fitness, identity, crypto, fiat, blogging, streaming, dating, development, collecting, commerce, analytics, and community\.<\/span>/);
  assert.match(html, /prefers-reduced-motion:reduce[^\n]*\.brand-mark::before,\.brand-mark::after \{ animation:none;/);
  assert.doesNotMatch(html, /Illicit Corporation builds the connective tissue behind/);
});

test('world links remain separate and the public page contains no credentials or adult services', () => {
  assert.match(html, /href="https:\/\/omerta\.chat\/"/);
  assert.match(html, /href="https:\/\/ill\.up\.railway\.app\/"/);
  assert.doesNotMatch(html, /Chaster|Lovense|e621|LockLink|NSFW|\/api\/integrations\/downloads/i);
  assert.doesNotMatch(html, /api[_-]?secret\s*[:=]|Bearer [A-Za-z0-9]/i);
});

test('light theme carries Omerta green and Atlantis gold across the shared marks', () => {
  assert.equal((html.match(/class="brand-mark"/g) || []).length, 1);
  assert.match(html, /:root\[data-theme="light"\] \.brand-mark::before \{ background:var\(--green\)/);
  assert.match(html, /:root\[data-theme="light"\] \.brand-mark::after \{ background:var\(--gold\)/);
  assert.match(html, /:root\[data-theme="light"\] \.omerta \.world-sigil \{ color:var\(--green\)/);
  assert.match(html, /:root\[data-theme="light"\] \.atlantis \.world-sigil \{ color:var\(--gold\)/);
});

test('footer keeps only the corporation wordmark and navigation', () => {
  assert.match(html, /<div class="footer-identity">\s*<a class="brand" href="\.\/"><span class="brand-copy">ILLICIT<small>CORPORATION<\/small><\/span><\/a>/);
  assert.doesNotMatch(html, /footer-brands|footer-brand-divider|footer-llc-mark|llc-red|Illicit LLC/);
  assert.doesNotMatch(html, /footer-contact|footer-email|footer-social|contact-dialog|contact-form|310 Wall Street|mobs2r@waifu\.club/);
  assert.match(html, /<nav class="footer-links" aria-label="Footer navigation">/);
  assert.doesNotMatch(html, /This page is the platform entry point/);
  assert.match(html, /@keyframes brand-orbit/);
  assert.match(html, /prefers-reduced-motion:reduce[^\n]*\.brand-mark::before,\.brand-mark::after \{ animation:none;/);
});

test('theme and build scripts parse and render remote build data safely', () => {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  assert.equal(scripts.length, 2);
  scripts.forEach((script, index) => new vm.Script(script, { filename: `index.html:inline:${index}` }));
  assert.match(scripts[0], /prefers-color-scheme: light/);
  assert.match(scripts[1], /label\.textContent =/);
  assert.match(scripts[1], /\['omerta', 'atlantis'\]/);
  assert.doesNotMatch(scripts[1], /Corporate catalog build/);
  assert.doesNotMatch(scripts[1], /contactDialog|mailto:/);
  assert.match(scripts[1], /localStorage\.setItem\('illicit-corporation-theme'/);
  assert.match(scripts[1], /requestAnimationFrame\(tick\)/);
  assert.match(scripts[1], /visibilitychange/);
  assert.doesNotMatch(scripts[1], /innerHTML\s*=/);
});
