'use strict';

const { retryableAutomationError } = require('./automation');

const DEFAULT_MAX_SHARE_CODE_ATTEMPTS = 8;
const SHARE_CODE_RETRY_DELAYS_MS = Object.freeze([
  5 * 60 * 1000,
  10 * 60 * 1000,
  20 * 60 * 1000,
  40 * 60 * 1000,
  80 * 60 * 1000,
  160 * 60 * 1000,
  320 * 60 * 1000,
  360 * 60 * 1000
]);

function transientNetworkError(error) {
  if (!error || error.statusCode) return false;
  const name = String(error.name || '');
  const code = String(error.code || '');
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  if (error.killed === true) return true;
  if (/^(ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|EPIPE|UND_ERR_)/.test(code)) return true;
  return /aborted due to timeout|fetch failed|socket hang up/i.test(String(error.message || ''));
}

function shareCodeRetryDelayMs(attempts = 1) {
  const index = Math.max(0, Math.min(SHARE_CODE_RETRY_DELAYS_MS.length - 1, Math.floor(Number(attempts) || 1) - 1));
  return SHARE_CODE_RETRY_DELAYS_MS[index];
}

function shareCodeUnavailableError(error) {
  if (Number(error?.resolverStatus) === 404) return true;
  const message = String(error?.message || '');
  return /expired|did not return a replay|could not find a live Valve demo|began before/i.test(message);
}

function shareCodeResultStatus(error, attempts = 0, maxAttempts = DEFAULT_MAX_SHARE_CODE_ATTEMPTS) {
  const retryable = transientNetworkError(error) || retryableAutomationError(error);
  const cap = Math.max(1, Math.floor(Number(maxAttempts) || DEFAULT_MAX_SHARE_CODE_ATTEMPTS));
  const used = Math.max(0, Math.floor(Number(attempts) || 0));
  if (retryable && used < cap) return 'queued';
  if (shareCodeUnavailableError(error)) return 'expired';
  return 'failed';
}

module.exports = {
  DEFAULT_MAX_SHARE_CODE_ATTEMPTS,
  SHARE_CODE_RETRY_DELAYS_MS,
  shareCodeResultStatus,
  shareCodeRetryDelayMs,
  shareCodeUnavailableError,
  transientNetworkError
};
