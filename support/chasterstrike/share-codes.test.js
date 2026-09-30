'use strict';

const assert = require('assert/strict');
const {
  maskCs2ShareCode,
  normalizeCs2ShareCode,
  normalizeSteamGameAuthCode,
  parseRetryAfterMs,
  secretFingerprint
} = require('./share-codes');

const shareCode = 'CSGO-ZT42K-Jabcd-K1234-5pqrs-Oixyz';
assert.equal(normalizeCs2ShareCode(` ${shareCode} `), shareCode);
assert.equal(normalizeCs2ShareCode(`steam://rungame/730/76561202255233023/+csgo_download_match%20${shareCode}`), shareCode);
assert.equal(maskCs2ShareCode(shareCode), 'CSGO-•••••-•••••-•••••-•••••-Oixyz');
assert.throws(() => normalizeCs2ShareCode('CSGO-too-short'), /complete CS2 sharing code/);

assert.equal(normalizeSteamGameAuthCode('abcd-ef123-ghij'), 'ABCD-EF123-GHIJ');
assert.throws(() => normalizeSteamGameAuthCode('steam-guard-code'), /AAAA-AAAAA-AAAA/);

assert.equal(secretFingerprint('secret', 'key'), secretFingerprint('secret', 'key'));
assert.notEqual(secretFingerprint('secret', 'key'), secretFingerprint('other', 'key'));
assert.equal(parseRetryAfterMs('30', 0), 30000);
assert.equal(parseRetryAfterMs('Thu, 01 Jan 1970 00:01:00 GMT', 0), 60000);

console.log('Chaster-Strike share-code helpers ok');
