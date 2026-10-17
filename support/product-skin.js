'use strict';

const { iconSet } = require('./product-icons');
const WELCOME_KEY = 'Welcome to Omerta Chat!';
const WELCOME_HOLD = '___PRODUCT_WELCOME_KEY___';

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, '&quot;');
}

function publicWorld(product) {
  const origin = String(product.canonicalOrigin || '').replace(/\/$/, '');
  return {
    id: product.id,
    name: product.name,
    mark: product.mark,
    domain: product.domain,
    publicOrigin: `${origin}/`,
    canonicalOrigin: origin,
    htmlLang: product.htmlLang,
    defaultLocale: product.defaultLocale,
    locales: [...product.locales],
    languageStorageKey: product.languageStorageKey,
    signInProviders: [...product.signInProviders],
    phrases: product.phrases || {},
    retiredSurfaces: [...(product.retiredSurfaces || [])]
  };
}

function retired(product, surface) {
  return Array.isArray(product.retiredSurfaces) && product.retiredSurfaces.includes(surface);
}

function cutUntil(html, startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  const end = start < 0 ? -1 : html.indexOf(endMarker, start);
  if (start < 0 || end < 0) return html;
  return html.slice(0, start) + html.slice(end);
}

function replaceTabIcon(html, id, svg) {
  if (!svg) return html;
  return html.replace(new RegExp(`(<button\\b[^>]*\\bid="${id}"[^>]*>)[\\s\\S]*?(</button>)`), `$1${svg}$2`);
}

function applyPalette(html, palette) {
  if (!palette) return html;
  const pairs = [
    ['#7A2318', palette.structure],
    ['#7a2318', palette.structure],
    ['#C9402E', palette.accent],
    ['#c9402e', palette.accent],
    ['#0B0908', palette.background],
    ['#0b0908', palette.background],
    ['#201D1A', palette.panel],
    ['#201d1a', palette.panel],
    ['#131110', palette.widget],
    ['#171514', palette.titlebar],
    ['#f08372', palette.homeAccent],
    ['#F08372', palette.homeAccent],
    ['#a51f24', palette.mark],
    ['#A51F24', palette.mark],
    ['#760000', palette.theme]
  ];
  for (const [from, to] of pairs) {
    if (to) html = html.split(from).join(to);
  }
  if (palette.accentRgb) html = html.split('201, 64, 46').join(palette.accentRgb);
  return html;
}

function applyIcons(html, product) {
  const icons = iconSet(product.iconSet || product.id);
  if (!icons) return html;
  for (const [id, svg] of Object.entries(icons.nav || {})) html = replaceTabIcon(html, id, svg);
  const rules = Object.entries(icons.games || {}).map(([route, svg]) => {
    const url = `data:image/svg+xml,${encodeURIComponent(svg.replace(' class="product-nav-icon"', ''))}`;
    return `.omerta-home-visual[data-home-preview="${route}"]{background:${url} center / 58% no-repeat, radial-gradient(circle at 50% 80%, color-mix(in srgb, var(--home-accent) 28%, transparent), transparent 70%)} .omerta-home-visual[data-home-preview="${route}"] .home-scene{visibility:hidden}`;
  }).join('');
  return html.replace('</head>', `<style id="product-game-icons">${rules} .tab .product-nav-icon{width:22px;height:22px;display:block}</style></head>`);
}

function retireSurfaces(html, product) {
  if (retired(product, 'art')) {
    html = cutUntil(html, '<div id="furryView"', '<div id="profilesView"');
    html = html.replace(/<button\b[^>]*\bid="tabFurry"[^>]*>[\s\S]*?<\/button>/, '');
    html = html.split("art: 'furry'").join("art: 'navigation'");
    html = html.split("furry: 'furry'").join("furry: 'navigation'");
  }
  if (retired(product, 'donations')) {
    html = cutUntil(html, '<div id="donationsView"', '<div id="billingView"');
    html = html.replace(/<button\b[^>]*\bid="tabDonations"[^>]*>[\s\S]*?<\/button>/, '');
    html = html.split("donate: 'donations'").join("donate: 'navigation'");
    html = html.split("donations: 'donations'").join("donations: 'navigation'");
  }
  if (retired(product, 'alyx')) {
    html = html.replace(/<button type="button" class="assistant-launch-btn"[\s\S]*?<\/button>/, '');
    html = html.replace(/<aside class="omerta-assistant"[\s\S]*?<\/aside>/, '');
    html = html.replace(/<div class="setting-item">\s*<span class="setting-label">Alyx Guide<\/span>[\s\S]*?<\/div>\s*/, '');
  }
  if (retired(product, 'art')) {
    html = html.split("      { id: 'furry', label: 'Art', icon: '🦊', description: 'Browse the community art gallery', keywords: 'art gallery community images' },\n").join('');
  }
  if (retired(product, 'donations')) {
    html = html.split("      { id: 'donations', label: 'Donations', icon: '$', description: 'Support the service and view supporters', keywords: 'donate tips support leaderboard' },\n").join('');
  }
  if (retired(product, 'art') || retired(product, 'donations')) {
    html = html.split("document.getElementById('furryView').style.display = 'none'").join("document.getElementById('furryView')?.style?.setProperty('display','none')");
    html = html.split("document.getElementById('donationsView').style.display = 'none'").join("document.getElementById('donationsView')?.style?.setProperty('display','none')");
    html = html.replace(
      'function switchTab(tabName, options = {}) {',
      "function switchTab(tabName, options = {}) { if (tabName === 'furry' || tabName === 'art' || tabName === 'donations' || tabName === 'donate') tabName = 'navigation';"
    );
  }
  return html;
}

function headInjection(product) {
  const origin = String(product.canonicalOrigin || '').replace(/\/$/, '');
  const world = JSON.stringify(publicWorld(product)).replace(/</g, '\\u003c');
  const alternates = product.locales.length > 1
    ? product.locales.map(locale => `<link rel="alternate" hreflang="${escapeAttr(locale)}" href="${origin}/${locale === product.defaultLocale ? '' : `?lang=${encodeURIComponent(locale)}`}">`).join('\n')
      + `\n<link rel="alternate" hreflang="x-default" href="${origin}/">`
    : '';
  return [
    `<link rel="canonical" href="${origin}/">`,
    alternates,
    `<meta property="og:site_name" content="${escapeAttr(product.name)}">`,
    `<meta property="og:title" content="${escapeAttr(product.title)}">`,
    `<meta property="og:description" content="${escapeAttr(product.description)}">`,
    `<meta property="og:url" content="${origin}/">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:locale" content="${escapeAttr(product.ogLocale)}">`,
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${escapeAttr(product.title)}">`,
    `<meta name="twitter:description" content="${escapeAttr(product.description)}">`,
    `<script>window.PRODUCT_WORLD=${world};window.${product.mark}_PHP_TITLE_CONFIG={domain:${JSON.stringify(product.domain)},version:"1.0.0"};</script>`
  ].filter(Boolean).join('\n');
}

function skinHtml(source, product) {
  const origin = String(product.canonicalOrigin || '').replace(/\/$/, '');
  let html = String(source || '');
  html = html.split(WELCOME_KEY).join(WELCOME_HOLD);
  html = html.replace(/<html\b([^>]*)\blang="[^"]*"/i, `<html$1lang="${product.htmlLang}"`);
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(product.title)}</title>`);
  html = html.replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escapeAttr(product.description)}">`);
  html = html.replace(/<link rel="icon"[^>]*>/, '<link rel="icon" type="image/svg+xml" href="/favicon.svg">');
  html = html.replace(/<link rel="apple-touch-icon"[^>]*>/, '<link rel="apple-touch-icon" href="/favicon.svg">');
  if (product.palette?.theme) {
    html = html.replace(/<meta name="theme-color" content="[^"]*">/, `<meta name="theme-color" content="${escapeAttr(product.palette.theme)}">`);
  }
  for (const [from, to] of Object.entries(product.shellPhrases || {})) html = html.split(from).join(to);
  html = html.split("const CANONICAL_API_BASE = 'https://illicit.up.railway.app'").join(`const CANONICAL_API_BASE = '${origin}'`);
  html = html.split('https://www.omerta.chat').join(String(product.wwwOrigin || '').replace(/\/$/, ''));
  html = html.split('https://omerta.chat').join(origin);
  html = html.split('https://ill.up.railway.app').join(origin);
  html = html.split('https://illicit.up.railway.app').join(origin);
  html = html.split('OMERTA').join(product.mark);
  html = html.split('Omerta').join(product.name);
  html = html.split(WELCOME_HOLD).join(WELCOME_KEY);
  html = retireSurfaces(html, product);
  html = applyPalette(html, product.palette);
  html = applyIcons(html, product);
  return html.replace(/<head>/i, `<head>\n${headInjection(product)}\n`);
}

function skinEmbed(source, product) {
  const origin = String(product.canonicalOrigin || '').replace(/\/$/, '');
  const www = String(product.wwwOrigin || origin).replace(/\/$/, '');
  let html = String(source || '');
  html = html.replace(/<html\b([^>]*)\blang="[^"]*"/i, `<html$1lang="${product.htmlLang}"`);
  html = html.replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escapeAttr(product.embed.description)}">`);
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(product.embed.title)}</title>`);
  html = html.replace(/aria-label="[^"]*"/, `aria-label="${escapeAttr(product.embed.sectionLabel || product.embed.iframeTitle)}"`);
  html = html.replace(/title="[^"]*"/, `title="${escapeAttr(product.embed.iframeTitle)}"`);
  html = html.replace(/>Open OMERTA</g, `>${escapeHtml(product.embed.openLabel)}<`);
  html = html.replace(/>Open Atlantis Chat</g, `>${escapeHtml(product.embed.openLabel)}<`);
  html = html.split('https://www.omerta.chat').join(www);
  html = html.split('https://omerta.chat').join(origin);
  html = html.split('https://illicit.up.railway.app').join(origin);
  html = html.split('https://ill.up.railway.app').join(origin);
  html = html.split('https://illicit.page/').join(`${origin}/`);
  html = html.split('https://mobs2r.tumblr.com/').join(`${origin}/`);
  html = html.split("'atlantis:title'").join("'omerta:title'");
  html = html.split("'atlantis:route'").join("'omerta:route'");
  html = html.split('OMERTA').join(product.mark);
  html = html.split('Omerta').join(product.name);
  html = html.split('Atlantis Chat').join(product.name);
  return html;
}

function manifestDocument(product) {
  return {
    name: product.manifestName || product.title,
    short_name: product.name,
    description: product.description,
    lang: product.htmlLang,
    start_url: '/?tab=profiles',
    scope: '/',
    display: 'standalone',
    background_color: product.palette?.background || '#060607',
    theme_color: product.palette?.theme || '#760000',
    icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
    id: `${String(product.canonicalOrigin).replace(/\/$/, '')}/`
  };
}

function faviconDocument(product) {
  return iconSet(product.iconSet || product.id)?.favicon || '';
}

module.exports = { skinHtml, skinEmbed, publicWorld, manifestDocument, faviconDocument, escapeHtml, escapeAttr, retired };
