'use strict';

const fs = require('fs');

const indexHtml = fs.readFileSync('index.html', 'utf8');
const serverSource = fs.readFileSync('server.js', 'utf8');
const embed = fs.readFileSync('support/mmm-page-embed.html', 'utf8');

function assert(condition, message) {
  if (!condition) throw new Error(`mmm.page compatibility check failed: ${message}`);
}

assert(Buffer.byteLength(embed, 'utf8') < 5000, 'Code Embed fragment must stay below 5 KB');
assert(!/<\/?(?:html|head|body)\b/i.test(embed), 'Code Embed must be a fragment, not a nested document');
assert(/<iframe\b/i.test(embed), 'Code Embed must contain an iframe');
assert(/src="https:\/\/illicit\.up\.railway\.app\/\?embed=mmm"/i.test(embed), 'iframe must use the HTTPS Railway embed URL');
assert(/title="[^"]+"/i.test(embed), 'iframe must have an accessible title');
assert(/width:\s*100vw/i.test(embed) && /margin:[^;]*-50vw/i.test(embed), 'Code Embed must escape mmm.page canvas width');
assert(embed.includes("outer.searchParams.forEach"), 'Code Embed must forward naked and valued query routes');
assert(embed.includes("event.origin !== 'https://illicit.up.railway.app'"), 'outer route messages must verify the Railway origin');
assert(embed.includes("type !== 'omerta:route'"), 'Code Embed must mirror safe in-app route updates');
const embedScripts = Array.from(embed.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi), match => match[1]);
assert(embedScripts.length === 1, 'Code Embed must contain exactly one route-sync script');
new Function(embedScripts[0]);

function runEmbedRoute(outerHref) {
  const listeners = new Map();
  const historyUpdates = [];
  const frame = { src: 'https://illicit.up.railway.app/?embed=mmm' };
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
      return id === 'omerta-mmm-frame' ? frame : null;
    },
  };

  new Function('window', 'document', embedScripts[0])(windowMock, documentMock);
  return { frame, historyUpdates, listeners };
}

for (const route of [
  ['https://illicit.page/?art', 'art', ''],
  ['https://illicit.page/?id=1', 'id', '1'],
  ['https://illicit.page/?profile=mobs2', 'profile', 'mobs2'],
  ['https://illicit.page/?arcade', 'arcade', ''],
  ['https://illicit.page/?music', 'music', ''],
  ['https://illicit.page/?shop', 'shop', ''],
  ['https://illicit.page/?downloads', 'downloads', ''],
]) {
  const [outerHref, key, value] = route;
  const forwarded = new URL(runEmbedRoute(outerHref).frame.src);
  assert(forwarded.origin === 'https://illicit.up.railway.app', `${outerHref} must retain the Railway origin`);
  assert(forwarded.searchParams.get(key) === value, `${outerHref} must forward its public route`);
  assert(forwarded.searchParams.get('embed') === 'mmm', `${outerHref} must retain embed mode`);
}

const hashRoute = new URL(runEmbedRoute('https://illicit.page/?stats#weekly').frame.src);
assert(hashRoute.searchParams.has('stats') && hashRoute.hash === '#weekly', 'query and hash routes must be forwarded together');

const mirroredRoute = runEmbedRoute('https://illicit.page/?art');
const messageListener = mirroredRoute.listeners.get('message');
assert(typeof messageListener === 'function', 'Code Embed must listen for in-app route changes');
messageListener({ origin: 'https://example.invalid', data: { type: 'omerta:route', path: '/?shop' } });
assert(mirroredRoute.historyUpdates.length === 0, 'route messages from foreign origins must be ignored');
messageListener({ origin: 'https://illicit.up.railway.app', data: { type: 'omerta:route', path: '/?shop' } });
assert(mirroredRoute.historyUpdates.at(-1) === '/?shop', 'safe in-app routes must update the published URL');

assert(indexHtml.includes("launchParams.get('embed') === 'mmm'"), 'application must recognize mmm embed mode');
assert(indexHtml.includes('.page-view .omerta-page-shell'), 'legacy inline Code Embeds need a viewport escape rule');
assert(indexHtml.includes('html.omerta-embed-mode .directory-widget'), 'iframe mode must fill its viewport');
assert(indexHtml.includes("window.open(url, 'omerta_auth'"), 'embedded OAuth must use a popup instead of replacing mmm.page');
assert(indexHtml.includes("event.origin !== apiOrigin"), 'embedded OAuth messages must verify their origin');
assert(indexHtml.includes("type: 'omerta-auth-complete'"), 'OAuth popup must notify the embedded application');
assert(indexHtml.includes("type: 'omerta:route'"), 'application must notify the outer shell when its route changes');
assert(indexHtml.includes("art: 'furry'"), 'application must retain the public art route alias');
assert(indexHtml.includes("url.searchParams.get('profile') || url.searchParams.get('id') || url.searchParams.get('user')"), 'application must retain public profile query aliases');
assert(indexHtml.includes("if (/^\\d{1,10}$/.test(value)) return fetchPublicProfileByUid(value)"), 'numeric profile links must resolve through public UIDs');
assert(serverSource.includes("https://*.mmm.page"), 'CSP must allow published mmm.page frames');
assert(serverSource.includes("https://illicit.page"), 'CSP must allow the custom mmm.page domain');
assert(serverSource.includes('app.use(compression('), 'Railway must compress the large application document');

console.log('mmm.page embed compatibility ok');
