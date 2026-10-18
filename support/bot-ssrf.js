'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');

const BLOCKED_NAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.google.com',
  'instance-data',
  'kubernetes',
  'kubernetes.default',
  'kubernetes.default.svc'
]);

function fail(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function ipv4FromNumber(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) return null;
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

function ipv4Parts(host) {
  if (/^\d+$/.test(host)) return ipv4FromNumber(Number(host));
  if (/^0x[0-9a-f]+$/i.test(host)) return ipv4FromNumber(Number.parseInt(host, 16));
  const bits = host.split('.');
  if (bits.length !== 4) return null;
  const parts = [];
  for (const part of bits) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const number = Number(part);
    if (!Number.isInteger(number) || number > 255) return null;
    parts.push(number);
  }
  return parts;
}

function privateV4(parts) {
  if (!parts) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true;
  if (a >= 224) return true;
  return false;
}

function privateV6(host) {
  const text = String(host || '').toLowerCase().split('%')[0];
  if (text === '::' || text === '::1') return true;
  if (text.startsWith('fe80:') || text.startsWith('fc') || text.startsWith('fd') || text.startsWith('ff')) return true;
  const dotted = text.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return privateV4(ipv4Parts(dotted[1]));
  const hex = text.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return privateV4([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255]);
  }
  return false;
}

function numericHost(host) {
  return /^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host);
}

function assertAddress(host) {
  const name = String(host || '').replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!name || BLOCKED_NAMES.has(name) || name.endsWith('.local') || name.endsWith('.internal') || name.endsWith('.localhost')) {
    throw fail('That host is not allowed.');
  }
  if (numericHost(name) || net.isIP(name) === 4) {
    const parts = ipv4Parts(name);
    if (!parts || privateV4(parts)) throw fail('That address is not allowed.');
    return;
  }
  if (net.isIP(name) === 6 || name.includes(':')) {
    if (privateV6(name)) throw fail('That address is not allowed.');
  }
}

function assertPublicHttps(value) {
  let url;
  try { url = new URL(String(value || '').trim()); }
  catch { throw fail('Use an https URL.'); }
  if (url.protocol !== 'https:') throw fail('Only https URLs are allowed.');
  if (url.username || url.password) throw fail('URLs cannot include credentials.');
  if (url.port === '0') throw fail('That port is not allowed.');
  assertAddress(url.hostname);
  return url;
}

async function assertPublicHttpsResolved(value, lookup = (host, options) => dns.lookup(host, options)) {
  const url = assertPublicHttps(value);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) || numericHost(host)) return url;
  let records;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw fail('That host could not be resolved.');
  }
  const list = Array.isArray(records) ? records : [records];
  if (!list.length) throw fail('That host could not be resolved.');
  for (const record of list) {
    const address = typeof record === 'string' ? record : record?.address;
    if (!address) throw fail('That host could not be resolved.');
    assertAddress(address);
  }
  return url;
}

module.exports = { assertPublicHttps, assertPublicHttpsResolved, assertAddress };
