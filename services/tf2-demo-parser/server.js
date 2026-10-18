'use strict';

const crypto = require('crypto');
const http = require('http');
const { parseDemoStream, parseDemoUrl } = require('./parse');

const PORT = Math.max(1, Number(process.env.PORT) || 3000);
const SHARED_TOKEN = String(process.env.TF2_PARSER_SHARED_TOKEN || '').trim();
const MAX_BYTES = Math.min(200 * 1024 * 1024, Math.max(1024 * 1024, Number(process.env.MAX_TF2_DEMO_BYTES) || 80 * 1024 * 1024));
const PARSER_TIMEOUT_MS = Math.max(1000, Number(process.env.TF2_DEMO_PARSER_TIMEOUT_MS) || 180000);
let active = 0;

function json(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function authorized(req) {
  if (!SHARED_TOKEN || !String(req.headers.authorization || '').startsWith('Bearer ')) return false;
  const actual = crypto.createHash('sha256').update(String(req.headers.authorization).slice(7)).digest();
  const expected = crypto.createHash('sha256').update(SHARED_TOKEN).digest();
  return crypto.timingSafeEqual(actual, expected);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > limit) {
        reject(Object.assign(new Error('The TF2 demo exceeds the configured size limit.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      parts.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

async function jsonBody(req) {
  const raw = await readBody(req, 16 * 1024);
  try { return JSON.parse(raw.toString('utf8') || '{}'); } catch (_) {
    throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 });
  }
}

function publicSummary(summary) {
  const stats = summary.stats || {};
  return {
    sha256: summary.sha256,
    map: summary.map || '',
    durationSeconds: summary.durationSeconds || 0,
    scoreboardMerged: summary.scoreboardMerged === true,
    stats: {
      source: stats.source,
      map: stats.map,
      durationSeconds: stats.durationSeconds,
      name: stats.name,
      kills: stats.kills,
      deaths: stats.deaths,
      assists: stats.assists,
      damage: stats.damage,
      heals: stats.heals,
      ubers: stats.ubers,
      headshots: stats.headshots,
      backstabs: stats.backstabs,
      dominations: stats.dominations,
      revenges: stats.revenges,
      buildingsDestroyed: stats.buildingsDestroyed,
      caps: stats.caps,
      classes: stats.classes,
      weaponKills: stats.weaponKills,
      weaponDeaths: stats.weaponDeaths,
      deathTimeline: stats.deathTimeline,
      chat: stats.chat
    }
  };
}

function createServer(options = {}) {
  const parseUrl = options.parseDemoUrl || parseDemoUrl;
  const parseStream = options.parseDemoStream || parseDemoStream;
  const maxBytes = options.maxBytes || MAX_BYTES;
  const timeoutMs = options.timeoutMs || PARSER_TIMEOUT_MS;
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, parser: 'peen-fortress-parse' });
      if (!authorized(req)) return json(res, 401, { error: 'Invalid parser credentials.' });
      if (active >= 1) return json(res, 503, { error: 'The TF2 parser is busy.' });
      active += 1;
      try {
        if (req.method === 'POST' && url.pathname === '/parse') {
          const body = await jsonBody(req);
          const summary = await parseUrl(body.demoUrl, body.steamId, { maxBytes, source: 'demos_tf', timeoutMs });
          return json(res, 200, publicSummary(summary));
        }
        if (req.method === 'POST' && url.pathname === '/parse/upload') {
          const steamId = String(req.headers['x-steam-id'] || '');
          const summary = await parseStream(req, steamId, { maxBytes, source: 'upload', timeoutMs, uploadTimeoutMs: timeoutMs });
          return json(res, 200, publicSummary(summary));
        }
        return json(res, 404, { error: 'Not found' });
      } finally {
        active -= 1;
      }
    } catch (error) {
      const status = Number(error.statusCode) || 500;
      if (!res.headersSent) {
        json(res, status, { error: status >= 500 ? 'The TF2 parser failed.' : String(error.message || 'Request failed').slice(0, 180) });
      }
      req.destroy();
    }
  });
}

if (require.main === module) {
  if (!SHARED_TOKEN) {
    console.error('TF2_PARSER_SHARED_TOKEN is required.');
    process.exit(1);
  }
  createServer().listen(PORT, '0.0.0.0', () => {
    console.log(`TF2 demo parser listening on ${PORT}`);
  });
}

module.exports = { createServer, publicSummary };
