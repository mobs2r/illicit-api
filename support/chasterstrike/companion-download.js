'use strict';

const fs = require('fs');
const path = require('path');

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

function companionOffer({ env = process.env, rootDir } = {}) {
  const guide = Boolean(rootDir && fs.existsSync(path.join(rootDir, 'README.md')));
  const windowsUrl = overrideUrl(env, 'windows') || (artifactPath(rootDir, 'windows') ? localDownloadHref('windows') : '');
  const linuxUrl = overrideUrl(env, 'linux') || (artifactPath(rootDir, 'linux') ? localDownloadHref('linux') : '');
  if (!windowsUrl && !linuxUrl) return null;
  return {
    windowsUrl,
    linuxUrl,
    guideUrl: guide ? GUIDE_PATH : ''
  };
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

function sendCompanionDownload(req, res, { rootDir, env = process.env } = {}) {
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
  const file = artifactPath(rootDir, osName);
  if (!file) {
    res.status(404).type('text/plain').send('Companion download is not available.');
    return;
  }
  res.status(200);
  res.setHeader('Content-Type', FILE_TYPES[osName]);
  res.setHeader('Content-Disposition', `attachment; filename="${FILE_NAMES[osName]}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(file);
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

function registerCompanionRoutes(app, { rootDir, rateLimit, env = process.env } = {}) {
  const limit = (req, res) => {
    if (typeof rateLimit === 'function' && !rateLimit(`chasterstrike-companion:${req.ip}`, 60000, 30)) {
      res.status(429).type('text/plain').send('Too many requests.');
      return false;
    }
    return true;
  };
  app.get(DOWNLOAD_PATH, (req, res) => {
    if (!limit(req, res)) return undefined;
    return sendCompanionDownload(req, res, { rootDir, env });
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
  guidePage,
  normalizeOs,
  registerCompanionRoutes,
  renderExtensionPage,
  sendCompanionDownload,
  sendCompanionGuide
};
