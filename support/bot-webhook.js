'use strict';

const crypto = require('node:crypto');

const EVENTS = new Set(['message_create', 'command', 'member_join', 'reaction_add']);
const MAX_BODY = 8000;

function signWebhook(secret, rawBody, timestamp, deliveryId) {
  const v1 = crypto.createHmac('sha256', String(secret)).update(`${timestamp}.${deliveryId}.${rawBody}`).digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

function verifyWebhook(secret, rawBody, header, now = Date.now(), toleranceSec = 300, deliveryId) {
  const match = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(String(header || ''));
  if (!match) return false;
  const timestamp = Number(match[1]);
  if (!Number.isFinite(timestamp) || Math.abs(Math.floor(now / 1000) - timestamp) > toleranceSec) return false;
  const expected = signWebhook(secret, rawBody, timestamp, deliveryId);
  const left = Buffer.from(expected);
  const right = Buffer.from(String(header));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function payloadWithinCap(value) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return raw.length <= MAX_BODY ? raw : '';
}

module.exports = { signWebhook, verifyWebhook, payloadWithinCap, EVENTS, MAX_BODY };
