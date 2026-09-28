'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { environmentFlag, matchBelongsToSession, positiveInteger, retryableAutomationError, resolverFailureStatus } = require('./automation');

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
});
