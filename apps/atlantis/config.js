'use strict';
function exactOrigin(value, allowLocal = false) {
  let url;
  try { url = new URL(value); } catch (_) { throw new Error('Expected an exact HTTPS origin'); }
  const local = allowLocal && url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.hostname.includes('*') || value !== url.origin) throw new Error('Expected an exact HTTPS origin without a path or trailing slash');
  return url.origin;
}
function embedOrigins(value = '') {
  return [...new Set(value.split(',').map(v => v.trim()).filter(Boolean).map(v => exactOrigin(v)))];
}
function releaseMode(env) {
  if (!env.ATLANTIS_PRIVATE_PASSWORD && env.ATLANTIS_PUBLIC_RELEASE !== 'true') throw new Error('Set a private password or explicitly enable ATLANTIS_PUBLIC_RELEASE=true');
}
module.exports = { exactOrigin, embedOrigins, releaseMode };
