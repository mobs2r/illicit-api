'use strict';

const fs = require('fs');
const createIntegrationDownloads = require('./integration-downloads');

const { renderStaticEmbedTemplate } = createIntegrationDownloads;

const indexHtml = fs.readFileSync('index.html', 'utf8');
const serverSource = fs.readFileSync('server.js', 'utf8');
const sharedFaviconUrl = 'https://asset.mmm.page/7b/048955273245e39145e1fcae42b213/104lgbc.png';
const sourceEmbedTargets = [
  { file: 'support/mmm-page-embed.html', id: 'mmm', frameId: 'omerta-mmm-frame', fragment: true },
  { file: 'support/neocities-embed.html', id: 'neocities', frameId: 'omerta-web-frame' },
  {
    file: 'support/tumblr-embed.html', id: 'tumblr', frameId: 'omerta-web-frame',
    appOrigin: 'https://ill.up.railway.app', eventPrefix: 'atlantis',
    expectedTitle: 'ATLANTIS_v1.0.0 | GUEST_LOGGED', canonical: 'https://mobs2r.tumblr.com/'
  },
  { file: 'support/github-pages-embed.html', id: 'github-pages', frameId: 'omerta-web-frame' },
  { file: 'support/cloudflare-pages-embed.html', id: 'cloudflare-pages', frameId: 'omerta-web-frame' },
  { file: 'support/hot-page-embed.html', id: 'hot-page', frameId: 'omerta-web-frame' },
  { file: 'support/static-host-embed.html', id: 'static', frameId: 'omerta-web-frame' }
].map(target => ({ ...target, source: fs.readFileSync(target.file, 'utf8') }));

const generatedEmbedTargets = createIntegrationDownloads(process.cwd())
  .filter(download => download.format === 'html' && download.embedId && download.directFile)
  .map(download => ({
    file: `generated:${download.downloadFileName}`,
    id: download.embedId,
    frameId: 'omerta-web-frame',
    source: renderStaticEmbedTemplate(fs.readFileSync(download.directFile, 'utf8'), download.embedId)
  }));

const embedTargets = [...sourceEmbedTargets, ...generatedEmbedTargets];

function assert(condition, message) {
  if (!condition) throw new Error(`web embed compatibility check failed: ${message}`);
}

for (const target of embedTargets) {
  const { source, file, id, fragment } = target;
  assert(Buffer.byteLength(source, 'utf8') < 6000, `${file} must stay below 6 KB`);
  assert(/<iframe\b/i.test(source), `${file} must contain an iframe`);
  const appOrigin = target.appOrigin || 'https://illicit.up.railway.app';
  const eventPrefix = target.eventPrefix || 'omerta';
  assert(source.includes(`src="${appOrigin}/?embed=${id}"`), `${file} must use its HTTPS Railway embed URL`);
  assert(/title="[^"]+"/i.test(source), `${file} must have an accessible iframe title`);
  assert(source.includes('clipboard-write'), `${file} must delegate clipboard writes to the app`);
  assert(source.includes('outer.searchParams.forEach'), `${file} must forward naked and valued query routes`);
  assert(source.includes(`type !== '${eventPrefix}:route'`), `${file} must mirror safe in-app route updates`);
  assert(source.includes(`type === '${eventPrefix}:title'`), `${file} must mirror the live scrolling browser title`);
  assert(source.includes('window.location.pathname'), `${file} must preserve static-host project paths`);
  if (fragment) {
    assert(!/<\/?(?:html|head|body)\b/i.test(source), 'mmm.page Code Embed must remain a fragment');
    assert(/width:\s*100vw/i.test(source) && /margin:[^;]*-50vw/i.test(source), 'mmm.page fragment must escape the canvas width');
    assert(source.includes("event.origin !== 'https://illicit.up.railway.app'"), 'mmm.page route messages must verify the Railway origin');
    assert(source.includes(sharedFaviconUrl), 'mmm.page fragment must install the shared OMERTA favicon in its parent document');
    assert(source.includes('data-omerta-favicon'), 'mmm.page fragment must avoid duplicating the shared favicon');
  } else {
    assert(/<!doctype html>/i.test(source) && /<html\b/i.test(source), `${file} must be a standalone document`);
    assert(source.includes(`const APP_ORIGIN = '${appOrigin}'`), `${file} must pin the trusted app origin`);
    assert(source.includes(`<link rel="canonical" href="${target.canonical || 'https://illicit.page/'}">`), `${file} must consolidate duplicate search indexing`);
    assert(source.includes(`<link rel="icon" type="image/png" href="${sharedFaviconUrl}">`), `${file} must use the shared OMERTA favicon`);
    assert(source.includes(`<link rel="apple-touch-icon" href="${sharedFaviconUrl}">`), `${file} must use the shared OMERTA touch icon`);
    assert(source.includes('#omerta-web-frame {'), `${file} must scope sizing to the OMERTA iframe`);
    assert(!/^[ \t]*iframe\s*\{/m.test(source), `${file} must not resize host-injected iframes`);
    assert(!/^[ \t]*noscript\s*\{/m.test(source), `${file} must not style host-injected fallbacks`);
  }
  const scripts = Array.from(source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi), match => match[1]);
  assert(scripts.length === 1, `${file} must contain exactly one route-sync script`);
  target.script = scripts[0];
  new Function(target.script);
}

function runEmbedRoute(target, outerHref) {
  const listeners = new Map();
  const historyUpdates = [];
  const frame = { src: `${target.appOrigin || 'https://illicit.up.railway.app'}/?embed=${target.id}` };
  const windowMock = {
    location: new URL(outerHref),
    history: {
      replaceState(_state, _title, path) {
        historyUpdates.push(path);
      },
    },
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
  };
  const documentMock = {
    title: 'OMERTA',
    getElementById(id) {
      return id === target.frameId ? frame : null;
    },
  };

  new Function('window', 'document', target.script)(windowMock, documentMock);
  return { documentMock, frame, historyUpdates, listeners };
}

for (const target of embedTargets) {
  for (const route of [
    ['https://relay.example/omerta/?art', 'art', ''],
    ['https://relay.example/omerta/?id=1', 'id', '1'],
    ['https://relay.example/omerta/?profile=mobs2', 'profile', 'mobs2'],
    ['https://relay.example/omerta/?arcade=typing', 'arcade', 'typing'],
    ['https://relay.example/omerta/?music', 'music', ''],
    ['https://relay.example/omerta/?shop', 'shop', ''],
    ['https://relay.example/omerta/?downloads', 'downloads', ''],
    ...(target.eventPrefix === 'atlantis' ? [] : [['https://relay.example/omerta/?billing', 'billing', '']])
  ]) {
    const [outerHref, key, value] = route;
    const forwarded = new URL(runEmbedRoute(target, outerHref).frame.src);
    assert(forwarded.origin === (target.appOrigin || 'https://illicit.up.railway.app'), `${target.file} must retain the Railway origin`);
    assert(forwarded.searchParams.get(key) === value, `${target.file} must forward ${outerHref}`);
    assert(forwarded.searchParams.get('embed') === target.id, `${target.file} must retain its embed mode`);
  }

  const hashRoute = new URL(runEmbedRoute(target, 'https://relay.example/omerta/?stats#weekly').frame.src);
  assert(hashRoute.searchParams.has('stats') && hashRoute.hash === '#weekly', `${target.file} must forward query and hash routes together`);

  const mirroredRoute = runEmbedRoute(target, 'https://relay.example/omerta/?art');
  const messageListener = mirroredRoute.listeners.get('message');
  assert(typeof messageListener === 'function', `${target.file} must listen for in-app route changes`);
  messageListener({ origin: 'https://example.invalid', data: { type: 'omerta:route', path: '/?shop' } });
  assert(mirroredRoute.historyUpdates.length === 0, `${target.file} must ignore foreign route messages`);
  messageListener({ origin: 'https://example.invalid', data: { type: 'omerta:title', title: 'Foreign title' } });
  assert(mirroredRoute.documentMock.title === 'OMERTA', `${target.file} must ignore foreign title messages`);
  const appOrigin = target.appOrigin || 'https://illicit.up.railway.app';
  const eventPrefix = target.eventPrefix || 'omerta';
  const expectedTitle = target.expectedTitle || 'OMERTA_v1.0.0 | GUEST_LOGGED';
  messageListener({ origin: appOrigin, data: { type: `${eventPrefix}:title`, title: expectedTitle } });
  assert(mirroredRoute.documentMock.title === expectedTitle, `${target.file} must mirror the trusted scrolling title`);
  messageListener({ origin: appOrigin, data: { type: `${eventPrefix}:route`, path: '/?shop' } });
  assert(mirroredRoute.historyUpdates.at(-1) === '/omerta/?shop', `${target.file} must preserve its project path while mirroring routes`);
}

assert(indexHtml.includes("launchParams.get('embed') === 'mmm'"), 'application must recognize mmm embed mode');
assert(indexHtml.includes(`<link rel="icon" type="image/png" href="${sharedFaviconUrl}">`), 'application must use the shared OMERTA favicon');
assert(indexHtml.includes('.page-view .omerta-page-shell'), 'legacy inline Code Embeds need a viewport escape rule');
assert(indexHtml.includes('html.omerta-embed-mode .directory-widget'), 'iframe mode must fill its viewport');
assert(indexHtml.includes("window.open(url, 'omerta_auth'"), 'embedded OAuth must use a popup instead of replacing mmm.page');
assert(indexHtml.includes("event.origin !== apiOrigin"), 'embedded OAuth messages must verify their origin');
assert(indexHtml.includes("type: 'omerta-auth-complete'"), 'OAuth popup must notify the embedded application');
assert(indexHtml.includes("type: 'omerta:route'"), 'application must notify the outer shell when its route changes');
assert(indexHtml.includes("type: 'omerta:title'"), 'application must publish every scrolling title frame to the outer shell');
assert(indexHtml.includes("art: 'furry'"), 'application must retain the public art route alias');
assert(indexHtml.includes("billing: 'billing'"), 'application must retain the embedded billing route alias');
assert(indexHtml.includes('id="billingView"'), 'application must keep billing inside the Omerta document');
assert(indexHtml.includes("url.searchParams.get('profile') || url.searchParams.get('id') || url.searchParams.get('user')"), 'application must retain public profile query aliases');
assert(indexHtml.includes("if (/^\\d{1,10}$/.test(value)) return fetchPublicProfileByUid(value)"), 'numeric profile links must resolve through public UIDs');
assert(serverSource.includes("https://*.mmm.page"), 'CSP must allow published mmm.page frames');
assert(serverSource.includes("https://illicit.page"), 'CSP must allow the custom mmm.page domain');
assert(serverSource.includes('EMBED_ALLOWED_ORIGINS'), 'CSP must accept exact optional web-relay origins');
assert(serverSource.includes('embedFrameAncestors'), 'CSP must isolate frame-only origins from credentialed CORS origins');
assert(serverSource.includes('configuredEmbedOrigins'), 'CSP must expose normalized frame origins for deployment diagnostics');
assert(serverSource.includes("'https://www.tumblr.com'"), 'CSP must allow Tumblr theme-editor previews');
assert(serverSource.includes("'https://mobs2r.tumblr.com'"), 'CSP must allow the published first-party Tumblr relay');
for (const broadHost of ['https://*.neocities.org', 'https://*.tumblr.com', 'https://*.github.io', 'https://*.pages.dev']) {
  assert(!serverSource.includes(broadHost), `CSP must not trust every tenant on ${broadHost}`);
}
assert(serverSource.includes('app.use(compression('), 'Railway must compress the large application document');

console.log(`web embed compatibility ok: ${embedTargets.length} layers`);
