'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const DOWNLOAD_PATH = '/chasterstrike/companion/download';
const GUIDE_PATH = '/chasterstrike/companion/guide';
const MARKER = '<!-- COMPANION -->';

function externalDownloadUrl(env = process.env, key = 'CHASTERSTRIKE_COMPANION_DOWNLOAD_URL') {
  const raw = String((env && env[key]) || '').trim();
  if (!raw) return '';
  let url;
  try { url = new URL(raw); } catch { return ''; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  if (url.username || url.password) return '';
  return url.toString();
}

const FILE_NAMES = Object.freeze({
  windows: 'Chaster-Strike.exe',
  linux: 'Chaster-Strike.AppImage'
});
const FILE_TYPES = Object.freeze({
  windows: 'application/vnd.microsoft.portable-executable',
  linux: 'application/octet-stream'
});
const METADATA_TTL_MS = 10 * 60 * 1000;
const DEFAULT_CACHE_MAX_BYTES = 400 * 1024 * 1024;
const releaseState = { metadata: new Map(), inflight: new Map() };

function localDownloadHref(osName) {
  return osName ? `${DOWNLOAD_PATH}?os=${osName}` : DOWNLOAD_PATH;
}

function artifactPath(rootDir, osName) {
  if (!rootDir || !FILE_NAMES[osName]) return '';
  const dist = path.resolve(rootDir, 'dist');
  const file = path.resolve(dist, FILE_NAMES[osName]);
  if (file !== dist && !file.startsWith(dist + path.sep)) return '';
  try {
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  } catch { return ''; }
  return '';
}

function overrideUrl(env, osName) {
  const specific = osName === 'windows'
    ? 'CHASTERSTRIKE_COMPANION_DOWNLOAD_URL_WINDOWS'
    : 'CHASTERSTRIKE_COMPANION_DOWNLOAD_URL_LINUX';
  return externalDownloadUrl(env, specific) || externalDownloadUrl(env);
}

function githubToken(env = process.env) {
  return String((env && env.CHASTERSTRIKE_COMPANION_GITHUB_TOKEN) || '').trim();
}

function releaseRepo(env = process.env) {
  const raw = String((env && env.CHASTERSTRIKE_COMPANION_RELEASE_REPO) || 'mobs2r/chaster-strike').trim();
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw) ? raw : '';
}

function releaseTag(env = process.env) {
  const raw = String((env && env.CHASTERSTRIKE_COMPANION_RELEASE_TAG) || 'latest').trim();
  if (raw === 'latest') return 'latest';
  return /^[A-Za-z0-9._+-]{1,128}$/.test(raw) ? raw : '';
}

function githubConfigured(env = process.env) {
  return Boolean(githubToken(env) && releaseRepo(env) && releaseTag(env));
}

function downloadTarget(env, rootDir, osName) {
  return overrideUrl(env, osName) || ((githubConfigured(env) || artifactPath(rootDir, osName)) ? localDownloadHref(osName) : '');
}

function companionOffer({ env = process.env, rootDir } = {}) {
  const guide = Boolean(rootDir && fs.existsSync(path.join(rootDir, 'README.md')));
  const windowsUrl = downloadTarget(env, rootDir, 'windows');
  const linuxUrl = downloadTarget(env, rootDir, 'linux');
  if (!windowsUrl && !linuxUrl) return null;
  return {
    windowsUrl,
    linuxUrl,
    guideUrl: guide ? GUIDE_PATH : ''
  };
}

function redactSecrets(value, token) {
  let text = String(value || '');
  const secret = String(token || '');
  if (secret.length >= 8) text = text.split(secret).join('[redacted]');
  text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]+\b/g, '[redacted]');
  text = text.replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, '[redacted]');
  text = text.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, url => (/github|token|sig|jwt/i.test(url) ? '[redacted-url]' : url));
  return text;
}

function cacheMaxBytes(env = process.env) {
  const raw = env && env.CHASTERSTRIKE_COMPANION_CACHE_MAX_BYTES;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_CACHE_MAX_BYTES;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_CACHE_MAX_BYTES;
}

function cacheDirFor(env = process.env) {
  const configured = String((env && env.CHASTERSTRIKE_COMPANION_CACHE_DIR) || '').trim();
  return configured || path.join(os.tmpdir(), 'chasterstrike-companion');
}

function pruneCacheDir(dir, maxBytes) {
  if (!dir || !fs.existsSync(dir)) return;
  const now = Date.now();
  const files = [];
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    let stat;
    try { stat = fs.statSync(file); } catch { continue; }
    if (!stat.isFile()) continue;
    if (name.startsWith('.partial-') && now - stat.mtimeMs > 30 * 60 * 1000) {
      fs.rmSync(file, { force: true });
      continue;
    }
    if (name.startsWith('.partial-')) continue;
    files.push({ file, size: stat.size, mtime: stat.mtimeMs });
  }
  files.sort((left, right) => left.mtime - right.mtime);
  let total = files.reduce((sum, entry) => sum + entry.size, 0);
  while (total > maxBytes && files.length) {
    const oldest = files.shift();
    fs.rmSync(oldest.file, { force: true });
    total -= oldest.size;
  }
}

function cacheFileFor(dir, asset) {
  const stamp = String(asset.updatedAt || '0').replace(/[^0-9A-Za-z]/g, '') || '0';
  const safeName = String(asset.name || 'asset').replace(/[^A-Za-z0-9._-]/g, '_');
  return path.join(dir, `${asset.id}-${stamp}-${safeName}`);
}

function releaseApiUrl(repo, tag) {
  if (tag === 'latest') return `https://api.github.com/repos/${repo}/releases/latest`;
  return `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`;
}

function githubHeaders(token, accept) {
  return {
    Accept: accept,
    Authorization: `Bearer ${token}`,
    'User-Agent': 'omerta-chasterstrike-companion',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}

async function lookupReleaseAssets(env, { fetchImpl, now, cache }) {
  const token = githubToken(env);
  const repo = releaseRepo(env);
  const tag = releaseTag(env);
  const key = `${repo}@${tag}`;
  const clock = now();
  const cached = cache.metadata.get(key);
  if (cached && clock - cached.at < METADATA_TTL_MS) return cached.assets;
  const response = await fetchImpl(releaseApiUrl(repo, tag), {
    headers: githubHeaders(token, 'application/vnd.github+json'),
    redirect: 'manual'
  });
  if (!response.ok) throw new Error(`GitHub release lookup failed (${response.status})`);
  const body = await response.json();
  const assets = {};
  for (const asset of (body && body.assets) || []) {
    const id = Number(asset && asset.id);
    const name = asset && String(asset.name || '');
    if (!Number.isInteger(id) || id <= 0) continue;
    if (name !== FILE_NAMES.windows && name !== FILE_NAMES.linux) continue;
    assets[name] = {
      id,
      name,
      size: Number(asset.size) > 0 ? Number(asset.size) : 0,
      updatedAt: String(asset.updated_at || '')
    };
  }
  cache.metadata.set(key, { at: clock, assets });
  return assets;
}

function nodeBody(body) {
  if (!body) return Readable.from([]);
  if (typeof body.getReader === 'function') return Readable.fromWeb(body);
  if (typeof body.pipe === 'function') return body;
  return Readable.from(Buffer.isBuffer(body) ? [body] : []);
}

async function openReleaseAsset(env, repo, asset, fetchImpl) {
  const token = githubToken(env);
  const apiUrl = `https://api.github.com/repos/${repo}/releases/assets/${asset.id}`;
  const first = await fetchImpl(apiUrl, {
    headers: githubHeaders(token, 'application/octet-stream'),
    redirect: 'manual'
  });
  if (first.status >= 300 && first.status < 400) {
    const location = String(first.headers.get('location') || '');
    if (first.body && typeof first.body.cancel === 'function') await first.body.cancel().catch(() => {});
    let redirectUrl;
    try { redirectUrl = new URL(location); } catch { throw new Error('GitHub asset redirect was missing'); }
    if (redirectUrl.protocol !== 'https:') throw new Error('GitHub asset redirect was not https');
    const second = await fetchImpl(redirectUrl.toString(), {
      headers: { 'User-Agent': 'omerta-chasterstrike-companion', Accept: 'application/octet-stream' },
      redirect: 'follow'
    });
    if (!second.ok) throw new Error(`GitHub asset download failed (${second.status})`);
    return second;
  }
  if (!first.ok) throw new Error(`GitHub asset download failed (${first.status})`);
  return first;
}

function attachmentHeaders(res, filename, length) {
  res.status(200);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (length > 0) res.setHeader('Content-Length', String(length));
}

function streamFile(res, file, filename) {
  const size = fs.statSync(file).size;
  attachmentHeaders(res, filename, size);
  fs.createReadStream(file).pipe(res);
}

async function streamReleaseAsset(req, res, env, asset, deps) {
  const dir = deps.cacheDir;
  const maxBytes = deps.cacheMaxBytes;
  const filename = asset.name;
  if (maxBytes > 0) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const cached = cacheFileFor(dir, asset);
    if (fs.existsSync(cached) && (!asset.size || fs.statSync(cached).size === asset.size)) {
      streamFile(res, cached, filename);
      return;
    }
    const key = `${asset.id}:${asset.updatedAt}`;
    if (deps.cache.inflight.has(key)) {
      try { await deps.cache.inflight.get(key); } catch { /* the writer failed; fetch again */ }
      if (fs.existsSync(cached) && (!asset.size || fs.statSync(cached).size === asset.size)) {
        streamFile(res, cached, filename);
        return;
      }
    }
    let finish;
    let fail;
    const pending = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
    pending.catch(() => {});
    deps.cache.inflight.set(key, pending);
    const partial = path.join(dir, `.partial-${asset.id}-${process.pid}-${Date.now()}`);
    let file;
    try {
      const upstream = await openReleaseAsset(env, deps.repo, asset, deps.fetchImpl);
      const length = asset.size || Number(upstream.headers.get('content-length')) || 0;
      attachmentHeaders(res, filename, length);
      file = fs.createWriteStream(partial, { mode: 0o600 });
      let diskOk = true;
      file.on('error', () => { diskOk = false; });
      const fan = new Transform({
        transform(chunk, encoding, callback) {
          if (!diskOk) {
            callback(null, chunk);
            return;
          }
          if (!file.write(chunk)) file.once('drain', () => callback(null, chunk));
          else callback(null, chunk);
        },
        flush(callback) {
          if (!diskOk) {
            file.destroy();
            callback();
            return;
          }
          file.end(() => callback());
        }
      });
      await pipeline(nodeBody(upstream.body), fan, res);
      if (diskOk && fs.existsSync(partial)) {
        fs.renameSync(partial, cached);
        pruneCacheDir(dir, maxBytes);
      }
      finish();
    } catch (error) {
      if (file) file.destroy();
      fs.rmSync(partial, { force: true });
      fail(error);
      throw error;
    } finally {
      deps.cache.inflight.delete(key);
    }
    return;
  }
  const upstream = await openReleaseAsset(env, deps.repo, asset, deps.fetchImpl);
  const length = asset.size || Number(upstream.headers.get('content-length')) || 0;
  attachmentHeaders(res, filename, length);
  await pipeline(nodeBody(upstream.body), res);
}

function unavailablePage() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Companion download</title>
  <link rel="stylesheet" href="/chaster-strike/extension/assets/extension.css">
</head>
<body class="main-extension companion-guide-page">
  <main class="shell">
    <article class="panel">
      <h2>Companion download is not available yet</h2>
      <p>The Windows and Linux builds are not configured on this server. Try again later.</p>
    </article>
  </main>
</body>
</html>`;
}

function sendUnavailable(res) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.status(503);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(unavailablePage());
}

function reportDownloadError(env, error, log) {
  const message = redactSecrets(error && error.message, githubToken(env));
  if (typeof log === 'function') log(message);
  else if (message) console.error(`companion download: ${message}`);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function safeHref(url) {
  if (url === DOWNLOAD_PATH || url === GUIDE_PATH || url === localDownloadHref('windows') || url === localDownloadHref('linux')) return url;
  return externalDownloadUrl({ CHASTERSTRIKE_COMPANION_DOWNLOAD_URL: url });
}

function ghostMarkup() {
  const file = path.join(__dirname, 'zeus-shock', 'ghost.svg');
  if (!fs.existsSync(file)) return '';
  return fs.readFileSync(file, 'utf8').replace(/<\?xml[^>]*>/, '').replace('<svg ', '<svg class="companion-ghost" ');
}

function companionSection(offer) {
  if (!offer) return '';
  const windows = safeHref(offer.windowsUrl);
  const linux = safeHref(offer.linuxUrl);
  if (!windows && !linux) return '';
  const guide = safeHref(offer.guideUrl);
  return `<section class="companion-download" id="companionDownload" aria-label="Companion App">
        <div class="section-heading"><h2>${ghostMarkup()}Companion App</h2></div>
        <p>The official companion app will allow you to add actions to the lock live, rather than relying on the demo resolver. It runs on your PC, rather than sending your demo files back to our server for resolving, making it slightly better for discreet users as well. Furthermore, live access to in-game actions allows for even more fun integrations. For example: shock connections for live shocks when dying to the Zeus-x27.</p>
        <div class="actions">
          ${windows ? `<a class="button" id="companionDownloadWindows" href="${escapeHtml(windows)}">Download for Windows</a>` : ''}
          ${linux ? `<a class="button" id="companionDownloadLinux" href="${escapeHtml(linux)}">Download for Linux</a>` : ''}
          ${guide ? `<a class="button secondary" id="companionGuideLink" href="${escapeHtml(guide)}">Setup guide</a>` : ''}
        </div>
      </section>`;
}

function renderExtensionPage(offer, templatePath) {
  const template = fs.readFileSync(templatePath, 'utf8');
  if (!template.includes(MARKER)) throw new Error('Companion marker missing from the extension page.');
  return template.replace(MARKER, companionSection(offer));
}

function normalizeOs(value) {
  const text = String(value || '').trim().toLowerCase();
  if (!text) return '';
  if (text === 'windows' || text === 'win' || text === 'win32') return 'windows';
  if (text === 'linux') return 'linux';
  return null;
}

async function sendCompanionDownload(req, res, { rootDir, env = process.env, fetchImpl = globalThis.fetch, now = Date.now, log, cache = releaseState } = {}) {
  const osName = normalizeOs(req.query && req.query.os);
  if (!osName) {
    res.status(400).type('text/plain').send('os must be windows or linux.');
    return;
  }
  const override = overrideUrl(env, osName);
  if (override) {
    res.redirect(302, override);
    return;
  }
  if (githubConfigured(env)) {
    try {
      const assets = await lookupReleaseAssets(env, { fetchImpl, now, cache });
      const asset = assets[FILE_NAMES[osName]];
      if (asset) {
        await streamReleaseAsset(req, res, env, asset, {
          fetchImpl,
          cache,
          repo: releaseRepo(env),
          cacheDir: cacheDirFor(env),
          cacheMaxBytes: cacheMaxBytes(env)
        });
        return;
      }
    } catch (error) {
      reportDownloadError(env, error, log);
      if (res.headersSent) {
        res.destroy();
        return;
      }
    }
  }
  const file = artifactPath(rootDir, osName);
  if (file) {
    res.status(200);
    res.setHeader('Content-Type', FILE_TYPES[osName]);
    res.setHeader('Content-Disposition', `attachment; filename="${FILE_NAMES[osName]}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(file);
    return;
  }
  sendUnavailable(res);
}

function guidePage(markdown) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Zeus companion setup</title>
  <link rel="stylesheet" href="/chaster-strike/extension/assets/extension.css">
</head>
<body class="main-extension companion-guide-page">
  <main class="shell">
    <article class="panel">
      <h2>Setup guide</h2>
      <pre class="companion-guide">${escapeHtml(markdown)}</pre>
    </article>
  </main>
</body>
</html>`;
}

function sendCompanionGuide(req, res, { rootDir } = {}) {
  const readme = rootDir && path.join(rootDir, 'README.md');
  if (!readme || !fs.existsSync(readme)) {
    res.status(404).type('text/plain').send('Setup guide is not available.');
    return;
  }
  res.status(200);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(guidePage(fs.readFileSync(readme, 'utf8')));
}

function registerCompanionRoutes(app, { rootDir, rateLimit, env = process.env, fetchImpl, now, log, cache } = {}) {
  const limit = (req, res) => {
    if (typeof rateLimit === 'function' && !rateLimit(`chasterstrike-companion:${req.ip}`, 60000, 30)) {
      res.status(429).type('text/plain').send('Too many requests.');
      return false;
    }
    return true;
  };
  app.get(DOWNLOAD_PATH, (req, res) => {
    if (!limit(req, res)) return undefined;
    if (typeof rateLimit === 'function' && !rateLimit(`chasterstrike-companion-file:${req.ip}`, 10 * 60 * 1000, 12)) {
      res.status(429).type('text/plain').send('Too many downloads. Try again in a few minutes.');
      return undefined;
    }
    sendCompanionDownload(req, res, { rootDir, env, fetchImpl, now, log, cache }).catch(error => {
      reportDownloadError(env, error, undefined);
      sendUnavailable(res);
    });
    return undefined;
  });
  app.get(GUIDE_PATH, (req, res) => {
    if (!limit(req, res)) return undefined;
    return sendCompanionGuide(req, res, { rootDir });
  });
}

module.exports = {
  DOWNLOAD_PATH,
  GUIDE_PATH,
  FILE_NAMES,
  MARKER,
  artifactPath,
  companionOffer,
  companionSection,
  externalDownloadUrl,
  githubConfigured,
  guidePage,
  normalizeOs,
  pruneCacheDir,
  redactSecrets,
  registerCompanionRoutes,
  renderExtensionPage,
  sendCompanionDownload,
  sendCompanionGuide,
  unavailablePage
};
