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
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true;
  if (a >= 224) return true;
  return false;
}

function expandIPv6(input) {
  let text = String(input || '').toLowerCase().split('%')[0];
  if (!text.includes(':')) return null;
  const tail = text.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail) {
    const parts = ipv4Parts(tail[2]);
    if (!parts) return null;
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    text = `${tail[1]}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parse = side => {
    if (!side) return [];
    const groups = side.split(':');
    if (groups.some(group => !/^[0-9a-f]{1,4}$/.test(group))) return null;
    return groups.map(group => Number.parseInt(group, 16));
  };
  const left = parse(halves[0]);
  const right = halves.length === 2 ? parse(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 && missing < 1) return null;
  const hextets = [...left, ...Array(Math.max(0, missing)).fill(0), ...right];
  if (hextets.length !== 8 || hextets.some(part => part > 0xffff)) return null;
  return hextets;
}

function embeddedV4(hi, lo) {
  return [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255];
}

function privateV6(host) {
  const hextets = expandIPv6(host);
  if (!hextets) return true;
  const [a, b, c, d, e, f, g, h] = hextets;
  if (hextets.every(part => part === 0)) return true;
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0 && g === 0 && h === 1) return true;
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) return privateV4(embeddedV4(g, h));
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0) return privateV4(embeddedV4(g, h));
  if ((a & 0xffc0) === 0xfe80) return true;
  if ((a & 0xffc0) === 0xfec0) return true;
  if ((a & 0xfe00) === 0xfc00) return true;
  if ((a & 0xff00) === 0xff00) return true;
  if (a === 0x0100 && b === 0 && c === 0 && d === 0) return true;
  if (a === 0x2001 && b === 0x0db8) return true;
  if (a === 0x0064 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) return true;
  if (a === 0x0064 && b === 0xff9b && c === 0x0001) return true;
  if (a === 0x2002 && privateV4(embeddedV4(b, c))) return true;
  if (a === 0x2001 && b === 0) return true;
  return false;
}

function numericHost(host) {
  return /^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host);
}

function canonicalAddress(host) {
  const name = String(host || '').replace(/^\[|\]$/g, '').split('%')[0];
  const parts = ipv4Parts(name);
  if (parts) return { address: parts.join('.'), family: 4 };
  if (net.isIP(name) === 6 || name.includes(':')) {
    const hextets = expandIPv6(name);
    if (!hextets) return null;
    return { address: hextets.map(part => part.toString(16)).join(':'), family: 6 };
  }
  return null;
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
  const literal = canonicalAddress(host);
  if (literal) {
    url.address = literal.address;
    url.family = literal.family;
    return url;
  }
  let records;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw fail('That host could not be resolved.');
  }
  const list = Array.isArray(records) ? records : [records];
  if (!list.length) throw fail('That host could not be resolved.');
  const pinned = [];
  for (const record of list) {
    const address = typeof record === 'string' ? record : record?.address;
    const family = typeof record === 'object' && record?.family ? record.family : net.isIP(address);
    if (!address) throw fail('That host could not be resolved.');
    assertAddress(address);
    const canonical = canonicalAddress(address);
    if (!canonical) throw fail('That address is not allowed.');
    pinned.push({ address: canonical.address, family: canonical.family || family });
  }
  url.address = pinned[0].address;
  url.family = pinned[0].family;
  url.addresses = pinned;
  return url;
}

module.exports = { assertPublicHttps, assertPublicHttpsResolved, assertAddress, privateV4, privateV6, expandIPv6 };
