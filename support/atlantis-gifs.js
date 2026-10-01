'use strict';

const { createHmac, timingSafeEqual, randomBytes } = require('node:crypto');
// Only the server may authorize media returned by a G-rated GIPHY query.
// A signed, short-lived ticket works across replicas without storing searches.
const secret = process.env.ATLANTIS_SESSION_SECRET || randomBytes(32);
const hosts = new Set(['media.giphy.com', 'i.giphy.com', ...[0, 1, 2, 3, 4].map(n => `media${n}.giphy.com`)]);
function allowedUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && hosts.has(url.hostname);
  } catch { return false; }
}
function signature(url, expires) {
  return createHmac('sha256', secret).update(`atlantis-gif\n${expires}\n${url}`).digest('hex');
}
function authorize(gif, now = Date.now()) {
  if (!allowedUrl(gif?.url)) return null;
  const expires = now + 60 * 60 * 1000;
  return { ...gif, gifToken: `${expires}.${signature(gif.url, expires)}` };
}
function approved(url, token, now = Date.now()) {
  if (!allowedUrl(url) || typeof token !== 'string') return false;
  const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(token);
  if (!match || Number(match[1]) <= now || Number(match[1]) > now + 60 * 60 * 1000) return false;
  return timingSafeEqual(Buffer.from(match[2], 'hex'), Buffer.from(signature(url, match[1]), 'hex'));
}
module.exports = { authorize, approved };
