'use strict';

const https = require('node:https');
const { assertPublicHttpsResolved } = require('./bot-ssrf');

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;
const SENSITIVE = new Set(['authorization', 'x-api-key', 'x-goog-api-key', 'x-omerta-signature', 'x-omerta-delivery']);

function fail(status, message, code) {
  return Object.assign(new Error(message), { statusCode: status, code });
}

function pinnedLookup(address, family) {
  return (hostname, options, callback) => {
    const cb = typeof options === 'function' ? options : callback;
    const all = typeof options === 'object' && options?.all === true;
    const resolved = { address, family: family === 6 ? 6 : 4 };
    if (all) cb(null, [resolved]);
    else cb(null, resolved.address, resolved.family);
  };
}

function hostHeader(url) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  return url.port ? `${hostname}:${url.port}` : hostname;
}

function requestOnce({ url, method, headers, body, requestImpl, timeoutMs, signal, maxBytes, onRequestSent }) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const address = url.address;
  const family = url.family === 6 ? 6 : 4;
  return new Promise((resolve, reject) => {
    let settled = false;
    let sentPromise = null;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };
    const impl = requestImpl || https.request;
    let req;
    try {
      req = impl({
        protocol: 'https:',
        host: address,
        hostname: address,
        port: Number(url.port || 443),
        servername: hostname,
        method,
        path: `${url.pathname || '/'}${url.search || ''}`,
        headers: { ...headers, host: hostHeader(url) },
        lookup: pinnedLookup(address, family),
        timeout: timeoutMs,
        rejectUnauthorized: true
      }, res => {
        const chunks = [];
        let size = 0;
        res.on('data', chunk => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buf.length;
          if (size > maxBytes) {
            const error = fail(502, 'Response is too large.', 'BODY_CAP');
            res.destroy?.(error);
            req.destroy?.(error);
            finish(error);
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          const done = () => finish(null, {
            status: Number(res.statusCode || 0),
            headers: res.headers || {},
            body: Buffer.concat(chunks),
            address,
            family
          });
          if (sentPromise) Promise.resolve(sentPromise).then(done, error => finish(error));
          else done();
        });
        res.on('error', error => finish(error.code === 'BODY_CAP' ? error : fail(502, 'The response failed.', 'BODY')));
      });
    } catch (error) {
      finish(fail(502, 'The host could not be reached.', 'CONNECT'));
      return;
    }
    const abort = () => {
      const error = fail(504, 'The request timed out.', 'TIMEOUT');
      req.destroy?.(error);
      finish(error);
    };
    if (signal) {
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener('abort', abort, { once: true });
    }
    req.on?.('timeout', abort);
    req.on?.('error', () => finish(fail(502, 'The host could not be reached.', 'CONNECT')));
    req.on?.('finish', () => {
      if (sentPromise || typeof onRequestSent !== 'function') return;
      sentPromise = Promise.resolve().then(() => onRequestSent());
    });
    if (body) req.write?.(body);
    req.end?.();
  });
}

function header(headers, name) {
  if (!headers) return '';
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return Array.isArray(value) ? value[0] : value;
  }
  return '';
}

function withoutSecrets(headers) {
  const next = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (SENSITIVE.has(key.toLowerCase())) continue;
    next[key] = value;
  }
  return next;
}

async function pinnedFetch({
  url,
  method = 'GET',
  headers = {},
  body = null,
  lookup,
  requestImpl,
  signal,
  timeoutMs = TIMEOUT_MS,
  maxBytes = MAX_BYTES,
  maxRedirects = MAX_REDIRECTS,
  onRequestSent
} = {}) {
  let current = String(url || '');
  let currentMethod = method;
  let currentHeaders = { ...headers };
  let currentBody = body;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  timer.unref?.();
  const linked = AbortSignal.any?.([timeout.signal, signal].filter(Boolean)) || signal || timeout.signal;
  try {
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const target = await assertPublicHttpsResolved(current, lookup);
    const response = await requestOnce({
      url: target,
      method: currentMethod,
      headers: currentHeaders,
      body: currentBody,
      requestImpl,
      timeoutMs,
      signal: linked,
      maxBytes,
      onRequestSent
    });
    const location = header(response.headers, 'location');
    const redirect = response.status >= 300 && response.status < 400;
    if (!redirect) return { ...response, url: target };
    if (!location || hop === maxRedirects) throw fail(502, 'The redirect was refused.', 'REDIRECT');
    const next = new URL(location, target);
    const sameHost = next.hostname === target.hostname;
    current = next.toString();
    if (!sameHost) {
      currentHeaders = withoutSecrets(currentHeaders);
      currentBody = null;
      if (currentMethod !== 'GET' && currentMethod !== 'HEAD') currentMethod = 'GET';
    }
  }
  throw fail(502, 'The redirect was refused.', 'REDIRECT');
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { pinnedFetch, pinnedLookup, MAX_BYTES, TIMEOUT_MS, MAX_REDIRECTS };
