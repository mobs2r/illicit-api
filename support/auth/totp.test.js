const assert = require('assert');
const {
  buildOtpAuthUri,
  decodeBase32,
  encodeBase32,
  hotpForCounter,
  verifyTotpCode
} = require('./totp');

const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
assert.strictEqual(encodeBase32(decodeBase32(rfcSecret)), rfcSecret);

const vectors = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130']
];
for (const [timestamp, expected] of vectors) {
  const counter = Math.floor(timestamp / 30);
  assert.strictEqual(hotpForCounter(rfcSecret, counter, { digits: 8 }), expected);
  assert.strictEqual(verifyTotpCode(rfcSecret, expected, { now: timestamp * 1000, digits: 8 }), counter);
  assert.strictEqual(verifyTotpCode(rfcSecret, expected, { now: timestamp * 1000, digits: 8, lastCounter: counter }), null);
}

const uri = buildOtpAuthUri(rfcSecret, 'mobs2r');
assert.match(uri, /^otpauth:\/\/totp\/OMERTA%3Amobs2r\?/);
assert.match(uri, /issuer=OMERTA/);
assert.match(uri, /digits=6/);

console.log('TOTP RFC 6238 vectors ready');
