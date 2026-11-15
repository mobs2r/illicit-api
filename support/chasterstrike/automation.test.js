'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { environmentFlag, matchBelongsToSession, positiveInteger, retryableAutomationError, resolverFailureStatus } = require('./automation');
const { shareCodeResultStatus } = require('./share-status');

test('automation settings have bounded, explicit parsing', () => {
  assert.equal(environmentFlag('false', true), false);
  assert.equal(environmentFlag(undefined, true), true);
  assert.equal(positiveInteger('999', 5, 20), 20);
  assert.equal(positiveInteger('bad', 5, 20), 5);
});

test('automatic application rejects matches predating the extension session', () => {
  const session = '2026-09-26T12:00:00.000Z';
  assert.equal(matchBelongsToSession(1790424000, session), true);
  assert.equal(matchBelongsToSession(1790423600, session), false);
  assert.equal(matchBelongsToSession(null, session), false);
});

test('only transient upstream failures are retried', () => {
  assert.equal(retryableAutomationError({ statusCode: 503 }), true);
  assert.equal(retryableAutomationError({ statusCode: 404 }), false);
  assert.equal(retryableAutomationError(new Error('parse failure')), false);
  for (const status of [400,413,422]) {
    assert.equal(resolverFailureStatus(status),status);
    assert.equal(retryableAutomationError({statusCode:resolverFailureStatus(status)}),false);
  }
  for (const status of [404,429,500,502,503,504]) assert.equal(retryableAutomationError({statusCode:resolverFailureStatus(status)}),true);
  const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  assert.equal(retryableAutomationError(timeout), false);
  assert.equal(shareCodeResultStatus(timeout), 'queued');
  assert.equal(shareCodeResultStatus(Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' })), 'queued');
  assert.equal(shareCodeResultStatus({ statusCode: 413, message: 'Compressed Valve replay exceeds the configured size limit.' }), 'failed');
  assert.equal(shareCodeResultStatus({ statusCode: 422, message: 'Valve replay decompression failed.' }), 'failed');
  assert.equal(shareCodeResultStatus({ statusCode: 422, message: 'The file could not be parsed as a current CS2 demo.' }), 'failed');
  assert.equal(shareCodeResultStatus({ statusCode: 503, message: 'Demo parsing timed out. The match stays queued.' }), 'queued');
  assert.equal(shareCodeResultStatus({ statusCode: 409, message: 'This match began before the active Chaster-Strike extension session and was not applied.' }), 'expired');
  assert.equal(shareCodeResultStatus({ statusCode: 404, message: 'Valve did not return a replay for this match. It may still be processing or may have expired.' }), 'expired');
});
