'use strict';

const fs = require('fs');
const path = require('path');

const DOWNLOAD_PATH = '/chasterstrike/companion/download';
const GUIDE_PATH = '/chasterstrike/companion/guide';
const ZIP_NAME = 'chaster-strike-zeus-shock.zip';
const MARKER = '<!-- COMPANION -->';
const SKIP_DIRS = new Set(['node_modules', 'logs', 'references']);
const SKIP_EXT = new Set(['.wav', '.mp3', '.vsnd', '.vsnd_c', '.log']);

function externalDownloadUrl(env = process.env) {
  const raw = String(env.CHASTERSTRIKE_COMPANION_DOWNLOAD_URL || '').trim();
  if (!raw) return '';
  let url;
  try { url = new URL(raw); } catch { return ''; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  if (url.username || url.password) return '';
  return url.toString();
}

function companionReady(rootDir) {
  try {
    return fs.existsSync(path.join(rootDir, 'cli.js')) && fs.existsSync(path.join(rootDir, 'package.json'));
  } catch {
    return false;
  }
}

function companionOffer({ env = process.env, rootDir } = {}) {
  const external = externalDownloadUrl(env);
  const local = rootDir && companionReady(rootDir);
  if (!external && !local) return null;
  const guide = local && fs.existsSync(path.join(rootDir, 'README.md'));
  return {
    downloadUrl: external || DOWNLOAD_PATH,
    guideUrl: guide ? GUIDE_PATH : ''
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function safeHref(url) {
  if (url === DOWNLOAD_PATH || url === GUIDE_PATH) return url;
  return externalDownloadUrl({ CHASTERSTRIKE_COMPANION_DOWNLOAD_URL: url });
}

function companionSection(offer) {
  if (!offer || !safeHref(offer.downloadUrl)) return '';
  const guide = safeHref(offer.guideUrl);
  return `<section class="companion-download" id="companionDownload" aria-label="Download companion">
        <h2>Download companion</h2>
        <p>Shocks your PiShock when you die to a Zeus in CS2. 18+. Starts in test mode. Needs your own PiShock credentials. Windows.</p>
        <div class="actions">
          <a class="button" id="companionDownloadLink" href="${escapeHtml(safeHref(offer.downloadUrl))}">Download companion</a>
          ${guide ? `<a class="button secondary" id="companionGuideLink" href="${escapeHtml(guide)}">Setup guide</a>` : ''}
        </div>
      </section>`;
}

function renderExtensionPage(offer, templatePath) {
  const template = fs.readFileSync(templatePath, 'utf8');
  if (!template.includes(MARKER)) throw new Error('Companion marker missing from the extension page.');
  return template.replace(MARKER, companionSection(offer));
}

function isSecretName(name) {
  if (name === 'config.json') return true;
  if (name === '.env') return true;
  if (name.startsWith('.env.') && name !== '.env.example') return true;
  return false;
}

function skippedFile(name) {
  if (isSecretName(name)) return true;
  if (name === '.gitignore' || name === '.env.example') return false;
  if (name.startsWith('.')) return true;
  return SKIP_EXT.has(path.extname(name).toLowerCase());
}

function collectFiles(rootDir) {
  const root = fs.realpathSync(rootDir);
  const files = [];
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        const real = fs.realpathSync(full);
        if (real !== root && !real.startsWith(root + path.sep)) continue;
        walk(full);
        continue;
      }
      if (!entry.isFile() || skippedFile(entry.name)) continue;
      const real = fs.realpathSync(full);
      if (real !== root && !real.startsWith(root + path.sep)) continue;
      const relative = path.relative(root, real).split(path.sep).join('/');
      files.push({ name: `zeus-shock/${relative}`, body: fs.readFileSync(real) });
    }
  };
  walk(root);
  files.sort((a, b) => a.name.localeCompare(b.name));
  return files;
}

function crc32(buffer) {
  let crc = ~0;
  for (let index = 0; index < buffer.length; index += 1) {
    crc ^= buffer[index];
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function dosTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

function buildCompanionZip(rootDir, now = new Date()) {
  if (!rootDir || !companionReady(rootDir)) return null;
  const files = collectFiles(rootDir);
  if (!files.length) return null;
  const stamp = dosTime(now);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const crc = crc32(file.body);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(file.body.length, 18);
    local.writeUInt32LE(file.body.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(file.body.length, 20);
    central.writeUInt32LE(file.body.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    locals.push(local, file.body);
    centrals.push(central);
    offset += local.length + file.body.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return {
    names: files.map(file => file.name),
    buffer: Buffer.concat([...locals, central, end])
  };
}

function zipNames(buffer) {
  const names = [];
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break;
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extra = buffer.readUInt16LE(offset + 28);
    names.push(buffer.toString('utf8', offset + 30, offset + 30 + nameLength));
    offset += 30 + nameLength + extra + size;
  }
  return names;
}

function sendCompanionDownload(req, res, { rootDir } = {}) {
  const zip = buildCompanionZip(rootDir);
  if (!zip) {
    res.status(404).type('text/plain').send('Companion download is not available.');
    return;
  }
  res.status(200);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${ZIP_NAME}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(zip.buffer);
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

function registerCompanionRoutes(app, { rootDir, rateLimit } = {}) {
  const limit = (req, res) => {
    if (typeof rateLimit === 'function' && !rateLimit(`chasterstrike-companion:${req.ip}`, 60000, 30)) {
      res.status(429).type('text/plain').send('Too many requests.');
      return false;
    }
    return true;
  };
  app.get(DOWNLOAD_PATH, (req, res) => {
    if (!limit(req, res)) return undefined;
    return sendCompanionDownload(req, res, { rootDir });
  });
  app.get(GUIDE_PATH, (req, res) => {
    if (!limit(req, res)) return undefined;
    return sendCompanionGuide(req, res, { rootDir });
  });
}

module.exports = {
  DOWNLOAD_PATH,
  GUIDE_PATH,
  MARKER,
  buildCompanionZip,
  companionOffer,
  companionSection,
  externalDownloadUrl,
  guidePage,
  registerCompanionRoutes,
  renderExtensionPage,
  sendCompanionDownload,
  sendCompanionGuide,
  zipNames
};
