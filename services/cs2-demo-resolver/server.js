'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { DEFAULT_DEMO_BYTES, compressedByteCap, demoByteCap, fetchValveReplay, normalizeShareCode, timingSafeTokenMatches } = require('./resolver');
const { SteamGcResolver } = require('./steam-gc');
const { SteamMessenger } = require('./messenger');
const { SteamCommands } = require('./commands');
const { SteamFeedback } = require('./feedback');

const PORT = Math.max(1, Number(process.env.PORT) || 3000);
const SHARED_TOKEN = String(process.env.RESOLVER_SHARED_TOKEN || '').trim();
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
const DEMO_TTL_MS = Math.max(60_000, Number(process.env.DEMO_TTL_SECONDS || 600) * 1000);
const DATA_DIRECTORY = path.resolve(process.env.DEMO_DATA_DIRECTORY || path.join(os.tmpdir(), 'illicit-cs2-resolver'));
const MAX_DECOMPRESSED_BYTES = demoByteCap(process.env.MAX_DECOMPRESSED_DEMO_BYTES || process.env.MAX_CS2_DEMO_BYTES, DEFAULT_DEMO_BYTES);
const MAX_COMPRESSED_BYTES = compressedByteCap(process.env.MAX_COMPRESSED_DEMO_BYTES, MAX_DECOMPRESSED_BYTES);
const configuredCompressed = Number(process.env.MAX_COMPRESSED_DEMO_BYTES);
if (Number.isFinite(configuredCompressed) && configuredCompressed > 0 && configuredCompressed < MAX_COMPRESSED_BYTES) {
  console.warn(`MAX_COMPRESSED_DEMO_BYTES=${configuredCompressed} is below the ${MAX_COMPRESSED_BYTES}-byte decompressed demo cap; using ${MAX_COMPRESSED_BYTES} so current CS2 replays are not rejected.`);
}
const MAX_PUBLISHED_DEMOS = Math.max(1, Math.min(4, Number(process.env.MAX_PUBLISHED_DEMOS) || 2));
const published = new Map();
let activeResolveRequests = 0;

const gc = new SteamGcResolver({
  refreshToken: process.env.STEAM_REFRESH_TOKEN,
  refreshTokenFile: process.env.STEAM_REFRESH_TOKEN_FILE,
  accountName: process.env.STEAM_ACCOUNT_NAME,
  password: process.env.STEAM_PASSWORD,
  sharedSecret: process.env.STEAM_SHARED_SECRET,
  requestTimeoutMs: process.env.STEAM_GC_TIMEOUT_MS
});
const messenger = new SteamMessenger(gc);
const feedback = new SteamFeedback(gc,messenger);
const commands = new SteamCommands(gc,Date.now,feedback);

function json(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length, 'Cache-Control': 'no-store' });
  res.end(payload);
}

async function jsonBody(req) {
  const parts = [];
  let total = 0;
  for await (const part of req) {
    total += part.length;
    if (total > 16 * 1024) throw Object.assign(new Error('Request body is too large.'), { statusCode: 413 });
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch (_) {
    throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 });
  }
}

function publicOrigin(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  if (process.env.NODE_ENV === 'production') throw Object.assign(new Error('PUBLIC_BASE_URL is required in production.'), { statusCode: 503 });
  return `http://${req.headers.host || `127.0.0.1:${PORT}`}`;
}

async function resolveRequest(req, res) {
  if (!timingSafeTokenMatches(req.headers.authorization, SHARED_TOKEN)) return json(res, 401, { error: 'Invalid resolver credentials.' });
  if (activeResolveRequests >= 1 || published.size >= MAX_PUBLISHED_DEMOS) {
    throw Object.assign(new Error('Resolver download capacity is temporarily full.'), { statusCode: 503 });
  }
  activeResolveRequests += 1;
  try {
    const body = await jsonBody(req);
    const shareCode = normalizeShareCode(body.shareCode);
    const replay = await gc.resolve(shareCode);
    const startedAt = Date.now();
    const directory = await fs.promises.mkdtemp(path.join(DATA_DIRECTORY, 'demo-'));
    const demoPath = path.join(directory, 'match.dem');
    try {
      await fetchValveReplay(replay.replayUrl, {
        outputPath: demoPath,
        compressedLimit: MAX_COMPRESSED_BYTES,
        decompressedLimit: MAX_DECOMPRESSED_BYTES
      });
    } catch (error) {
      await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const stat = await fs.promises.stat(demoPath);
    if (stat.size > MAX_DECOMPRESSED_BYTES) {
      await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => {});
      throw Object.assign(new Error('Decompressed CS2 demo exceeds the configured size limit.'), { statusCode: 413 });
    }
    console.log(`Replay ready: ${stat.size} bytes in ${Date.now() - startedAt}ms.`);
    published.set(token, { demoPath, directory, expiresAt: Date.now() + DEMO_TTL_MS });
    return json(res, 200, {
      demoUrl: `${publicOrigin(req)}/demo/${token}.dem`,
      matchId: replay.matchId || null,
      matchTime: replay.matchTime || null,
      expiresAt: new Date(Date.now() + DEMO_TTL_MS).toISOString()
    });
  } finally {
    activeResolveRequests -= 1;
  }
}

async function serveDemo(req, res, token) {
  const item = published.get(token);
  if (!item || item.expiresAt <= Date.now()) return json(res, 404, { error: 'Demo link expired.' });
  const stat = await fs.promises.stat(item.demoPath).catch(() => null);
  if (!stat) return json(res, 404, { error: 'Demo is no longer available.' });
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': stat.size,
    'Content-Disposition': 'attachment; filename="match.dem"',
    'Cache-Control': 'private, no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff'
  });
  const stream = fs.createReadStream(item.demoPath);
  stream.on('error', () => res.destroy());
  res.once('finish', () => {
    published.delete(token);
    fs.promises.rm(item.directory, { recursive: true, force: true }).catch(() => {});
  });
  stream.pipe(res);
}

async function cleanup() {
  const now = Date.now();
  for (const [token, item] of published) {
    if (item.expiresAt > now) continue;
    published.delete(token);
    await fs.promises.rm(item.directory, { recursive: true, force: true }).catch(() => {});
  }
}

async function cleanupOrphanedDirectories() {
  const names = await fs.promises.readdir(DATA_DIRECTORY).catch(() => []);
  const now = Date.now();
  for (const name of names) {
    if (!/^demo-[A-Za-z0-9_-]+$/.test(name)) continue;
    const directory = path.join(DATA_DIRECTORY, name);
    const stat = await fs.promises.stat(directory).catch(() => null);
    if (stat?.isDirectory() && now - stat.mtimeMs > DEMO_TTL_MS) {
      await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }
}

fs.mkdirSync(DATA_DIRECTORY, { recursive: true });
cleanupOrphanedDirectories().catch(error => console.warn('Resolver startup cleanup failed:', error.message));
if (process.env.NODE_ENV === 'production' && !SHARED_TOKEN) throw new Error('RESOLVER_SHARED_TOKEN is required in production.');
const server = http.createServer((req, res) => {
  Promise.resolve().then(async () => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && url.pathname === '/health') {
      return json(res, gc.configured() && gc.ready ? 200 : 503, {
        status: gc.ready ? 'ready' : 'starting', configured: gc.configured(), steamGcReady: gc.ready,
        steamOnline: gc.steamOnline, playingBlocked: gc.playingBlocked === true,
        loginRetryScheduled: Boolean(gc.retryTimer), loginRetries: gc.retryAttempts,
        ...commands.health(),
        lastError: gc.lastError ? String(gc.lastError).slice(0, 160) : null
      });
    }
    if (req.method === 'POST' && (url.pathname === '/resolve' || url.pathname === '/')) return resolveRequest(req, res);
    if (req.method === 'POST' && ['/messages', '/messages/status', '/messages/health', '/messages/friend', '/commands/poll', '/commands/reply'].includes(url.pathname)) {
      if (!timingSafeTokenMatches(req.headers.authorization, SHARED_TOKEN)) return json(res, 401, { error: 'Invalid resolver credentials.' });
      const body = await jsonBody(req);
      if (url.pathname === '/messages/health') return json(res, 200, await messenger.readBotProfile(body.refresh === true));
      if (url.pathname === '/messages/friend') return json(res, 200, await messenger.requestFriend(body.steamId));
      if (url.pathname === '/commands/poll') return json(res, 200, commands.poll());
      if (url.pathname === '/commands/reply') return json(res, 200, await commands.reply(body));
      return json(res, 200, url.pathname === '/messages' ? await messenger.send(body) : await messenger.status(body.steamId, body.accept === true));
    }
    const demoMatch = req.method === 'GET' && url.pathname.match(/^\/demo\/([A-Za-z0-9_-]{43})\.dem$/);
    if (demoMatch) return serveDemo(req, res, demoMatch[1]);
    return json(res, 404, { error: 'Not found.' });
  }).catch(error => {
    console.warn('Resolver request failed:', error.message);
    if (!res.headersSent) json(res, Number(error.statusCode) || 500, { error: Number(error.statusCode) ? error.message : 'Resolver request failed.' });
    else res.destroy();
  });
});

const cleanupInterval = setInterval(() => cleanup().catch(error => console.warn('Resolver cleanup failed:', error.message)), 60_000);
cleanupInterval.unref?.();
try { gc.start(); } catch (error) { gc.lastError = error.message; console.warn('Steam GC login not started:', error.message); }
messenger.trackProfile();
commands.attach();
const commandInterval = setInterval(() => commands.maintain().catch(() => {}), 15000);
commandInterval.unref?.();
const friendInterval = setInterval(() => messenger.maintainFriends().catch(() => {}), 15000);
friendInterval.unref?.();
server.listen(PORT, '0.0.0.0', () => console.log(`CS2 demo resolver listening on ${PORT}`));

function shutdown() {
  clearInterval(cleanupInterval);
  clearInterval(commandInterval);
  clearInterval(friendInterval);
  gc.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
