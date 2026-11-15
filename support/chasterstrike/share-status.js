'use strict';

const { retryableAutomationError } = require('./automation');

function transientNetworkError(error) {
  if (!error || error.statusCode) return false;
  const name = String(error.name || '');
  const code = String(error.code || '');
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  if (error.killed === true) return true;
  if (/^(ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|EPIPE|UND_ERR_)/.test(code)) return true;
  return /aborted due to timeout|fetch failed|socket hang up/i.test(String(error.message || ''));
}

function shareCodeResultStatus(error) {
  if (transientNetworkError(error) || retryableAutomationError(error)) return 'queued';
  const message = String(error?.message || '');
  if (/expired|did not return a replay|could not find a live Valve demo|began before/i.test(message)) return 'expired';
  return 'failed';
}

module.exports = { shareCodeResultStatus, transientNetworkError };
