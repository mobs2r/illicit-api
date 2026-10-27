'use strict';

const OPERATE_URL = 'https://do.pishock.com/api/apioperate';
const APP_NAME = 'Chaster-Strike';
const OPS = Object.freeze({ shock: 0, vibrate: 1, beep: 2 });

function buildOperateBody({ username, apiKey, code, op, intensity, duration }) {
  const opNum = Number(op);
  const durationNum = Number(duration);
  if (![0, 1, 2].includes(opNum)) {
    const error = new Error('invalid op');
    error.code = 'INVALID_OP';
    throw error;
  }
  if (!Number.isInteger(durationNum) || durationNum < 1 || durationNum > 15) {
    const error = new Error('invalid duration');
    error.code = 'INVALID_DURATION';
    throw error;
  }
  const body = {
    Username: username,
    Apikey: apiKey,
    Code: code,
    Name: APP_NAME,
    Op: String(opNum),
    Duration: String(durationNum)
  };
  if (opNum !== OPS.beep) {
    const intensityNum = Number(intensity);
    if (!Number.isInteger(intensityNum) || intensityNum < 1 || intensityNum > 100) {
      const error = new Error('invalid intensity');
      error.code = 'INVALID_INTENSITY';
      throw error;
    }
    body.Intensity = String(intensityNum);
  }
  return body;
}

async function operate({ username, apiKey, code, op, intensity, duration, fetchImpl, timeoutMs }) {
  const body = buildOperateBody({ username, apiKey, code, op, intensity, duration });
  const fetchFn = fetchImpl || fetch;
  const response = await fetchFn(OPERATE_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/plain'
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs || 10000)
  });
  const text = await response.text();
  const ok = response.ok && /operation succeeded/i.test(text);
  return {
    ok,
    status: response.status,
    body: String(text || '').slice(0, 300)
  };
}

module.exports = {
  APP_NAME,
  OPERATE_URL,
  OPS,
  buildOperateBody,
  operate
};
