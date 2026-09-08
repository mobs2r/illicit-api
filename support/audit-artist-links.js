'use strict';
// Read-only live audit. A successful HTTP response is not proof of ownership.
// Login walls and bot protection are inconclusive, never reported as verified.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const catalog = require('./art-catalog.json');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const match = html.match(/const ARTIST_SOCIALS = (\{[^\n]+\});/);
const socials = vm.runInNewContext('(' + match[1] + ')');
const flags = JSON.parse(html.match(/const ARTIST_LINK_FLAGS = (\{[^\n]+\});/)[1]);
const links = new Map();
for (const work of catalog) {
  for (const link of [{ url: work.artistUrl }, ...(socials[work.artist] || [])]) {
    if (link.url) links.set(link.url, { artist: work.artist, url: link.url, suppressed: flags[link.url]?.unavailable === true, adult: link.adult === true || flags[link.url]?.adult === true });
  }
}
async function check(link) {
  const url = new URL(link.url);
  let target = url.href;
  if (url.hostname === 'bsky.app') target = 'https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=' + encodeURIComponent(url.pathname.split('/')[2]);
  try {
    const response = await fetch(target, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; IllicitArtistLinkAudit/1.0)' } });
    const body = await response.text();
    const protectedSite = /(^|\.)(x.com|twitter.com|instagram.com|twitch.tv|tiktok.com)$/.test(url.hostname);
    const challenge = /Just a moment|verify you are human|captcha|Access Denied|automated requests/i.test(body);
    let status = response.ok && !challenge && !protectedSite ? 'reachable' : 'unverified';
    if (response.status === 404 || response.status === 410) status = 'unavailable';
    let identity = null;
    if (url.hostname === 'bsky.app') {
      const data = JSON.parse(body);
      status = response.ok && data.did ? 'profile-resolved' : 'unavailable';
      identity = data.did ? { handle: data.handle, displayName: data.displayName, description: data.description } : data;
    }
    return { ...link, status, httpStatus: response.status, finalUrl: response.url, identity };
  } catch (error) { return { ...link, status: 'unverified', error: error.name }; }
}
(async () => {
  const pending = [...links.values()];
  const results = [];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (pending.length) results.push(await check(pending.shift()));
  }));
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), artists: new Set(catalog.map(row => row.artist)).size, links: results.sort((a, b) => a.artist.localeCompare(b.artist) || a.url.localeCompare(b.url)) }, null, 2));
})();
