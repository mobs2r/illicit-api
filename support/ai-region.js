'use strict';

// EU and EEA members, the UK, and the territories that share their data rules.
const RESTRICTED = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  'IS', 'LI', 'NO',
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

function edgeOf(req) {
  return header(req, 'x-railway-edge').toLowerCase().replace(/\d+$/, '');
}

// Returns an ISO country code, 'EU' for a European edge, or null when the
// region is unknown. AI_COUNTRY_HEADER is only safe when a proxy in front of
// the app (for example Cloudflare and cf-ipcountry) overwrites that header.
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

const REGION_MESSAGE = 'DeepSeek is not available in your region, and we could not confirm where you are. Ask the bot owner to pick another model.';

module.exports = { RESTRICTED, EUROPE_EDGES, regionFor, deepseekAllowed, sendsToDeepseek, REGION_MESSAGE };
