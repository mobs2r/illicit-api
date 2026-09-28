'use strict';
require('./commands.test');

const assert = require('node:assert/strict');
const test = require('node:test');
require('./messenger.test');
const { extractValveReplay, normalizeShareCode, privateAddress, timingSafeTokenMatches, uint64Text } = require('./resolver');

test('normalizes only CS2 sharing-code shaped input', () => {
  assert.equal(normalizeShareCode(' CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE '), 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE');
  assert.throws(() => normalizeShareCode('https://example.test/demo'));
});

test('bearer tokens are checked without comparing variable-length plaintext', () => {
  assert.equal(timingSafeTokenMatches('Bearer secret-value', 'secret-value'), true);
  assert.equal(timingSafeTokenMatches('Bearer nope', 'secret-value'), false);
  assert.equal(timingSafeTokenMatches('', 'secret-value'), false);
});

test('extracts the newest Valve replay and stable metadata', () => {
  const replay = extractValveReplay({
    matchid: { toString: () => '123456789012345678' },
    matchtime: 1712345678,
    roundstatsall: [{ map: 'de_dust2' }, { map: 'http://replay123.valve.net/730/abc.dem.bz2' }]
  });
  assert.equal(replay.matchId, '123456789012345678');
  assert.equal(replay.matchTime, 1712345678);
  assert.equal(replay.replayUrl, 'http://replay123.valve.net/730/abc.dem.bz2');
  assert.equal(uint64Text(123n), '123');
});

test('recognizes loopback and private address families', () => {
  for (const address of ['127.0.0.1', '10.0.0.2', '172.20.1.1', '192.168.1.1', '::1', 'fd00::1']) assert.equal(privateAddress(address), true);
  assert.equal(privateAddress('23.45.67.89'), false);
});
