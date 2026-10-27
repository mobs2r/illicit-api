const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const mmmEmbed = fs.readFileSync(path.join(root, 'support', 'mmm-corporation-embed.html'), 'utf8');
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
  const descriptions = [...productGrid.matchAll(/<h3>([^<]+)<\/h3><p>([^<]+)<\/p>/g)];
  assert.deepEqual(descriptions.map(([, name, copy]) => [name, copy]), [
    ['Illicit API', 'Illicit API is the framework powering Omerta Chat, Atlantis Chat, &amp; Вандам(e)баш!'],
    ['Illicit AC', 'Illicit Anti-Cheat is a non-invasive security suite aiming to enable fair play across Illicit API.'],
    ['Resupply Locker', 'Resupply Locker is a game modification suite aiming to enable third-party games on Illicit API.'],
    ['Faked ID', 'Your Faked ID will enable you to link identity across participating products, building trust factor.'],
    ['Faked CC', 'Your Faked CreditCard will enable you to spend across participating products with ease &amp; maximum privacy.'],
    ['Mushroom', 'Mushroom is the analytics platform enabling Illicit API, with data from Omerta Chat, Atlantis Chat, &amp; Вандам(e)баш!']
  ]);
  assert.match(builds.platform, /^[a-f0-9]{40}$/);
  assert.doesNotMatch(productGrid, /product-tag|Game economy|CrabCoin/);
  assert.doesNotMatch(productGrid, /<h3>Omerta Chat<\/h3>|<h3>Atlantis Chat<\/h3>|Games Library|<h3>Arcade<\/h3>/);
  assert.doesNotMatch(html, /hero-meta|site-nav|section-head|Platform map|Connected worlds|Identity first|Separate worlds|Practical integrations/);
});

test('Questrial is used site-wide while the existing logo keeps its own face', () => {
  assert.match(html, /fonts\.googleapis\.com\/css2\?family=Questrial&amp;display=swap|fonts\.googleapis\.com\/css2\?family=Questrial&display=swap/);
  assert.match(html, /body \{[^\n]*font:15px\/1\.55 "Questrial",system-ui/);
  assert.match(html, /\.brand \{[^\n]*font-family:system-ui,-apple-system,"Segoe UI",sans-serif/);
  assert.match(html, /\.product-grid \{[^\n]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(html, /\.product p \{[^\n]*font-size:11px/);
});

test('light mode paints the entire page and the mmm embed does not expose a dark sizing gap', () => {
  assert.match(html, /html \{[^\n]*background:var\(--bg\)/);
  assert.match(html, /body \{[^\n]*min-height:100dvh; background:var\(--bg\)/);
  assert.match(mmmEmbed, /height:clamp\(520px,90vh,900px\)/);
  assert.doesNotMatch(mmmEmbed, /min-height:520px|background:#101318/);
  assert.match(mmmEmbed, /height:100%;border:0;background:transparent/);
});

test('hero slides each inline word upward and settles on crisp text', () => {
  assert.match(html, /<p class="hero-intro">Illicit builds the connective tissue behind <span class="hero-word-window" aria-hidden="true">/);
  assert.match(html, /<span class="hero-word-track" id="hero-word-track"><span class="hero-word" id="hero-word">accounts\.<\/span><span class="hero-word" id="hero-word-next"><\/span><\/span>/);
  const wordSource = html.match(/const heroWords = \[([^\]]+)\]/)?.[1];
  assert.ok(wordSource);
  const words = [...wordSource.matchAll(/'([^']+)'/g)].map(match => match[1]);
  assert.ok(words.length >= 30);
  assert.deepEqual(words, [...words].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
  assert.ok(words.every(word => word.endsWith('.') && word.length <= 12));
  const spokenWords = words.map(word => word.slice(0, -1));
  const spokenList = `${spokenWords.slice(0, -1).join(', ')}, and ${spokenWords.at(-1)}.`;
  assert.ok(html.includes(`<span class="sr-only">${spokenList}</span>`));
  assert.match(html, /nextHeroWord\.textContent = heroWords\[wordIndex\]/);
  assert.match(html, /wordTrack\.classList\.add\('is-sliding'\)/);
  assert.match(html, /event\.propertyName === 'margin-top'\) finishWordSlide\(\)/);
  assert.match(html, /wordFinishTimer = window\.setTimeout\(finishWordSlide, 320\)/);
  assert.match(html, /wordMotion\?\.matches\) return/);
  assert.match(html, /\.hero-word-window \{ display:inline-block; width:12ch; height:1\.55em; overflow:hidden; vertical-align:bottom; white-space:nowrap; \}/);
  assert.match(html, /\.hero-word-track\.is-sliding \{ margin-top:-1\.55em; \}/);
  assert.doesNotMatch(html, /hero-word-rise|translateY\(-20\.15em\)/);
  assert.match(html, /<section class="hero" id="home"><canvas class="hero-canvas" id="hero-canvas" aria-hidden="true"><\/canvas>/);
  assert.match(html, /const initHeroMotion = \(\) =>/);
  assert.match(html, /new IntersectionObserver\(/);
  assert.match(html, /reducedMotion\?\.matches/);
  assert.doesNotMatch(html, /hero-grid-drift|hero-ambient-float|54px 54px/);
  assert.doesNotMatch(html, /hero-topic-window|hero-topic-track|hero-word-window:hover|animation-play-state:paused/);
  assert.match(html, /prefers-reduced-motion:reduce[^\n]*\.brand-mark::before,\.brand-mark::after \{ animation:none;/);
  assert.match(html, /prefers-reduced-motion:reduce[^\n]*\.hero-word-track \{ transition:none;/);
  assert.doesNotMatch(html, /Illicit Corporation builds the connective tissue behind/);
});

test('world links remain separate and the public page contains no credentials or adult services', () => {
  assert.match(html, /href="https:\/\/omerta\.chat\/"/);
  assert.equal((html.match(/href="https:\/\/mobs2r\.tumblr\.com\/"/g) || []).length, 2);
  assert.doesNotMatch(html, /href="https:\/\/ill\.up\.railway\.app\/"/);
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
  assert.doesNotMatch(html, /footer-contact|footer-email|footer-social|contact-dialog|contact-form|123 Example Street|contact@example\.com/);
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
