'use strict';

const { iconSet } = require('./product-icons');
const vandambashRu = require('./vandambash-ru');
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

const B1_ICON_URL = 'https://images.guns.lol/721920c5c16b94fbe460e95f201414f587469750/l0aryR.png';
const ZAP_BOLT_PATH = 'M25 8 14 26h8l-3 14 15-21h-8l4-11Z';

function applyMarks(html, product) {
  const marks = iconSet(product.iconSet || product.id);
  if (!marks) return html;
  if (marks.b1) {
    html = html.split(B1_ICON_URL).join(`data:image/svg+xml,${encodeURIComponent(marks.b1)}`);
  }
  if (marks.zap) {
    html = html.replace(/<span class="zap-logo"( aria-hidden="true")?>[\s\S]*?<\/span>/g, (match, hidden) => `<span class="zap-logo"${hidden || ''}>${marks.zap}</span>`);
    html = html.split(`'<span class="inventory-preview-zap" aria-hidden="true">&#9889;</span>'`).join(`'<span class="inventory-preview-zap" aria-hidden="true">${marks.zap}</span>'`);
  }
  if (marks.zapPath) html = html.split(ZAP_BOLT_PATH).join(marks.zapPath);
  const css = '<style id="product-marks">.zap-logo,.inventory-preview-zap{filter:none!important}.zap-logo svg,.inventory-preview-zap svg{width:1em;height:1em;display:block}</style>';
  return html.replace(/<\/body>/i, `${css}</body>`);
}

function scrubFounderName(value) {
  return String(value || '')
    .replace(/\blatestAlyx\b/g, 'latestGuideReply')
    .replace(/\bAlyx\b/g, 'the operator')
    .replace(/\bLepine\b/gi, '')
    .replace(/'alyx'/g, "'guide'");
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
  if (retired(product, 'guide') || retired(product, 'alyx')) {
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
  if (retired(product, 'legal')) {
    html = cutUntil(html, '<div id="infoView"', '<div id="settingsView"');
    html = html.replace(/<button\b[^>]*\bid="tabInfo"[^>]*>[\s\S]*?<\/button>/, '');
    for (const key of ['faq', 'legal', 'support', 'about', 'privacy', 'terms', 'info']) {
      html = html.split(`${key}: 'info'`).join(`${key}: 'navigation'`);
    }
    html = html.split("document.getElementById('infoView').style.display = 'none'").join("document.getElementById('infoView')?.style?.setProperty('display','none')");
    html = html.split("      { id: 'info', label: 'Legal + Info', icon: '📋', description: 'About, integrations, and policies', keywords: 'legal privacy terms information policies services dependencies directory' }\n").join('');
    html = html.replace(/\n        \{\n          id: '(?:active-integrations|all-integrations|expand-navigation|collapse-navigation)',[\s\S]*?\n        \},/g, '');
    html = html.replace(/<button id="billingAboutBtn" type="button">About Resupply Locker ↗<\/button>/, '');
  }
  const retiredTabs = [];
  if (retired(product, 'art')) retiredTabs.push('furry', 'art');
  if (retired(product, 'donations')) retiredTabs.push('donations', 'donate');
  if (retired(product, 'legal')) retiredTabs.push('info', 'faq', 'legal', 'support', 'about', 'privacy', 'terms');
  if (retired(product, 'art') || retired(product, 'donations')) {
    html = html.split("document.getElementById('furryView').style.display = 'none'").join("document.getElementById('furryView')?.style?.setProperty('display','none')");
    html = html.split("document.getElementById('donationsView').style.display = 'none'").join("document.getElementById('donationsView')?.style?.setProperty('display','none')");
  }
  if (retiredTabs.length) {
    const test = retiredTabs.map(name => `tabName === '${name}'`).join(' || ');
    html = html.replace(
      'function switchTab(tabName, options = {}) {',
      `function switchTab(tabName, options = {}) { if (${test}) tabName = 'navigation';`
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
  html = applyMarks(html, product);
  html = scrubFounderName(html);
  html = applyVandambashServices(html, product);
  return html.replace(/<head>/i, `<head>\n${headInjection(product)}\n`);
}

function applyVandambashServices(html, product) {
  if (product.id !== 'vandambash') return html;
  const services = vandambashRu.clientConfig(process.env, product);
  html = html.replace(
    "vk: { name: 'VK', domain: 'vk.com', className: 'vk' }",
    "vk: { name: 'VK ID (ВК, OK и Mail.ru)', domain: 'vk.com', className: 'vk' }"
  );
  if (services.vkVideo || services.rutube) {
    html = html.replace(
      'if (media.youtube && /^[A-Za-z0-9_-]{11}$/.test(media.youtube)) {',
      'const russianClip = media.vkEmbed || media.rutubeEmbed || ""; if (/^https:\\/\\/(?:vk\\.com|rutube\\.ru)\\//.test(russianClip)) { const frame = document.createElement("iframe"); frame.src = russianClip; frame.title = `${game.name} trailer`; frame.allowFullscreen = true; frame.allow = "autoplay; encrypted-media; picture-in-picture"; stage.appendChild(frame); } else if (media.youtube && /^[A-Za-z0-9_-]{11}$/.test(media.youtube)) {'
    );
    const extraFrames = vandambashRu.frameSources(process.env, product).join(' ');
    html = html.replace(
      'frame-src \'self\' https://cod.city https://www.cod.city https://open.spotify.com https://w.soundcloud.com https://music.yandex.ru https://music.yandex.com https://www.youtube-nocookie.com',
      `frame-src 'self' https://cod.city https://www.cod.city https://open.spotify.com https://w.soundcloud.com https://music.yandex.ru https://music.yandex.com https://www.youtube-nocookie.com ${extraFrames}`
    );
  }
  if (services.metricaCounterId) {
    html = html.replace(
      "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com",
      "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://mc.yandex.ru"
    );
  }
  const boot = `<script>window.VANDAMBASH_SERVICES=${JSON.stringify(services).replace(/</g, '\\u003c')};</script><script src="/vandambash-services.js" defer></script>`;
  return html.replace(/<\/body>/i, `${boot}</body>`);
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
    id: `${String(product.canonicalOrigin).replace(/\/$/, '')}/`
  };
}

function faviconDocument(product) {
  return iconSet(product.iconSet || product.id)?.favicon || '';
}

module.exports = { skinHtml, skinEmbed, publicWorld, manifestDocument, faviconDocument, escapeHtml, escapeAttr, retired, scrubFounderName };
