'use strict';

// EU and EEA members, the UK, Switzerland, the European microstates that follow
// EU data rules, and the territories that share them.
const RESTRICTED = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  'IS', 'LI', 'NO',
  'CH', 'MC', 'SM', 'VA', 'AD',
  'GB', 'UK', 'GG', 'JE', 'IM', 'GI',
  'AX', 'GF', 'GP', 'MQ', 'RE', 'YT', 'MF', 'EA', 'IC',
  'EU'
]);

// Railway edge POPs in Europe. A request that lands on one is treated as European.
const EUROPE_EDGES = new Set([
  'ams', 'arn', 'bcn', 'ber', 'bru', 'cdg', 'cph', 'dub', 'fra', 'hel', 'lhr', 'lis', 'mad', 'man', 'mil', 'mxp',
  'osl', 'otp', 'prg', 'vie', 'waw', 'zrh'
]);

// Country codes that mean "unknown" on common geo headers.
const UNKNOWN = new Set(['XX', 'T1', 'A1', 'A2', 'O1', 'ZZ']);

function header(req, name) {
  const value = req?.headers?.[name];
  return String(Array.isArray(value) ? value[0] || '' : value || '').trim();
}

// AI_REGION_FROM_EDGE must stay off until we have verified that Railway
// overwrites an X-Railway-Edge header sent by the client. If it passes a client
// value through, anyone could claim a non-European edge and reach DeepSeek.
function edgeOf(req) {
  return header(req, 'x-railway-edge').toLowerCase().replace(/\d+$/, '');
}

// Returns an ISO country code, 'EU' for a European edge, or null when the
// region is unknown.
// AI_COUNTRY_HEADER is spoofable: any client can send it. Only set it when a
// proxy in front of the app (for example Cloudflare with cf-ipcountry)
// overwrites that header on every request. Railway alone does not.
function regionFor(req, env = process.env) {
  const edge = edgeOf(req);
  if (edge && EUROPE_EDGES.has(edge)) return 'EU';
  const name = String(env.AI_COUNTRY_HEADER || '').trim().toLowerCase();
  if (name) {
    const code = header(req, name).toUpperCase();
    if (/^[A-Z]{2}$/.test(code) && !UNKNOWN.has(code)) return code;
  }
  if (String(env.AI_REGION_FROM_EDGE || '') === '1' && /^[a-z]{3}$/.test(edge)) return `edge:${edge}`;
  return null;
}

function deepseekAllowed(region) {
  const value = String(region || '');
  if (/^edge:[a-z]{3}$/.test(value)) return !EUROPE_EDGES.has(value.slice(5));
  if (!/^[A-Z]{2}$/.test(value) || UNKNOWN.has(value)) return false;
  return !RESTRICTED.has(value);
}

function hostOf(baseUrl) {
  try { return new URL(String(baseUrl || '')).hostname.toLowerCase(); } catch { return ''; }
}

// DeepSeek itself, a DeepSeek model through a router, or a compatible URL on DeepSeek's host.
function sendsToDeepseek({ provider, model, baseUrl } = {}) {
  if (provider === 'deepseek') return true;
  if (provider === 'openrouter' || provider === 'compatible') {
    if (/deepseek/i.test(String(model || ''))) return true;
    const host = hostOf(baseUrl);
    if (host === 'deepseek.com' || host.endsWith('.deepseek.com')) return true;
  }
  return false;
}

// Covers both a confirmed restricted region and an unknown one without saying which.
const REGION_MESSAGE = 'DeepSeek is not available here. It is off for people in the EU, EEA, UK and Switzerland, and whenever we cannot confirm where you are. Ask the bot owner to pick another model.';

module.exports = { RESTRICTED, EUROPE_EDGES, regionFor, deepseekAllowed, sendsToDeepseek, REGION_MESSAGE };
