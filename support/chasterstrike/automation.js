'use strict';

function positiveInteger(value, fallback, maximum) {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(maximum, parsed);
}

function environmentFlag(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(String(value).trim().toLowerCase());
}

function matchBelongsToSession(matchTimeSeconds, sessionCreatedAt, toleranceSeconds = 30) {
  const matchMs = Number(matchTimeSeconds) * 1000;
  const sessionMs = new Date(sessionCreatedAt).getTime();
  if (!Number.isFinite(matchMs) || matchMs <= 0 || !Number.isFinite(sessionMs)) return false;
  return matchMs + Math.max(0, Number(toleranceSeconds) || 0) * 1000 >= sessionMs;
}

function transientNetworkError(error) {
  if (!error || error.statusCode) return false;
  const name = String(error.name || '');
  const code = String(error.code || '');
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  if (error.killed === true) return true;
  if (/^(ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|EPIPE|UND_ERR_)/.test(code)) return true;
  return /aborted due to timeout|fetch failed|socket hang up/i.test(String(error.message || ''));
}

function retryableAutomationError(error) {
  return transientNetworkError(error) || [429, 502, 503, 504].includes(Number(error?.statusCode));
}

function shareCodeResultStatus(error) {
  if (retryableAutomationError(error)) return 'queued';
  const message = String(error?.message || '');
  if (/expired|did not return a replay|could not find a live Valve demo|began before/i.test(message)) return 'expired';
  return 'failed';
}

function resolverFailureStatus(status) {
  return [400,413,422].includes(Number(status)) ? Number(status) : 502;
}

module.exports = { environmentFlag, matchBelongsToSession, positiveInteger, retryableAutomationError, resolverFailureStatus, shareCodeResultStatus, transientNetworkError };
