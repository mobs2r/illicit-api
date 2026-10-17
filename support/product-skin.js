'use strict';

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
    phrases: product.phrases || {}
  };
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
  html = html.replace(/<html\b([^>]*)\blang="[^"]*"/i, `<html$1lang="${product.htmlLang}"`);
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(product.title)}</title>`);
  html = html.replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escapeAttr(product.description)}">`);
  for (const [from, to] of Object.entries(product.shellPhrases || {})) html = html.split(from).join(to);
  html = html.split("const CANONICAL_API_BASE = 'https://illicit.up.railway.app'").join(`const CANONICAL_API_BASE = '${origin}'`);
  html = html.split('https://www.omerta.chat').join(String(product.wwwOrigin || '').replace(/\/$/, ''));
  html = html.split('https://omerta.chat').join(origin);
  html = html.split('https://ill.up.railway.app').join(origin);
  html = html.split('https://illicit.up.railway.app').join(origin);
  html = html.split('OMERTA').join(product.mark);
  html = html.split('Omerta').join(product.name);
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
    background_color: '#060607',
    theme_color: '#760000',
    id: `${String(product.canonicalOrigin).replace(/\/$/, '')}/`
  };
}

module.exports = { skinHtml, skinEmbed, publicWorld, manifestDocument, escapeHtml, escapeAttr };
