'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { regionFor, deepseekAllowed, sendsToDeepseek } = require('./ai-region');
const { completeModel } = require('./bot-ai');

const req = headers => ({ headers });

test('region is unknown unless a configured geo header or opted-in edge says otherwise', () => {
  assert.equal(regionFor(req({ 'cf-ipcountry': 'US' }), {}), null);
  assert.equal(regionFor(req({ 'cf-ipcountry': 'us' }), { AI_COUNTRY_HEADER: 'CF-IPCountry' }), 'US');
  assert.equal(regionFor(req({ 'cf-ipcountry': 'XX' }), { AI_COUNTRY_HEADER: 'cf-ipcountry' }), null);
  assert.equal(regionFor(req({ 'x-railway-edge': 'lhr1', 'cf-ipcountry': 'US' }), { AI_COUNTRY_HEADER: 'cf-ipcountry' }), 'EU');
  assert.equal(regionFor(req({ 'x-railway-edge': 'lax1' }), {}), null);
  assert.equal(regionFor(req({ 'x-railway-edge': 'lax1' }), { AI_REGION_FROM_EDGE: '1' }), 'edge:lax');
  assert.equal(regionFor(null, {}), null);
});

test('DeepSeek is allowed only for a known region outside the EU, EEA, and UK', () => {
  for (const code of ['DE', 'FR', 'IE', 'NO', 'IS', 'LI', 'GB', 'UK', 'JE', 'GI', 'RE', 'EU', 'CH', 'MC', 'SM', 'VA', 'AD']) assert.equal(deepseekAllowed(code), false, code);
  for (const value of [null, undefined, '', 'XX', 'T1', 'usa', 'edge:ams']) assert.equal(deepseekAllowed(value), false, String(value));
  for (const code of ['US', 'CA', 'BR', 'JP', 'edge:lax']) assert.equal(deepseekAllowed(code), true, code);
});

test('DeepSeek is caught through routers and compatible URLs', () => {
  assert.equal(sendsToDeepseek({ provider: 'deepseek' }), true);
  assert.equal(sendsToDeepseek({ provider: 'openrouter', model: 'deepseek/deepseek-chat' }), true);
  assert.equal(sendsToDeepseek({ provider: 'compatible', model: 'chat', baseUrl: 'https://api.deepseek.com/v1' }), true);
  assert.equal(sendsToDeepseek({ provider: 'compatible', model: 'chat', baseUrl: 'https://deepseek.com.example.net/v1' }), false);
  assert.equal(sendsToDeepseek({ provider: 'openai', model: 'gpt-4o-mini' }), false);
  assert.equal(sendsToDeepseek({ provider: 'openrouter', model: 'openrouter/auto' }), false);
});

function fakeRequest(seen) {
  const { EventEmitter } = require('node:events');
  return (opts, callback) => {
    const out = new EventEmitter();
    out.write = chunk => { seen.body += chunk; };
    out.end = () => {
      seen.calls += 1;
      out.emit('finish');
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      callback(res);
      res.emit('data', Buffer.from(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })));
      res.emit('end');
    };
    out.destroy = () => {};
    return out;
  };
}

test('completeModel refuses DeepSeek before any request and steers OpenRouter away from it', async () => {
  const seen = { calls: 0, body: '' };
  const base = { apiKey: 'sk-test-0000000000', prompt: 'hi', requestImpl: fakeRequest(seen), lookup: async () => [{ address: '93.184.0.34', family: 4 }] };
  await assert.rejects(completeModel({ ...base, provider: 'deepseek' }), error => error.statusCode === 451 && error.code === 'REGION_BLOCKED');
  await assert.rejects(completeModel({ ...base, provider: 'openrouter', model: 'deepseek/deepseek-r1', region: 'FR' }), error => error.statusCode === 451);
  assert.equal(seen.calls, 0);
  await completeModel({ ...base, provider: 'openrouter', model: 'openrouter/auto' });
  assert.deepEqual(JSON.parse(seen.body).provider, { ignore: ['deepseek'] });
  seen.body = '';
  await completeModel({ ...base, provider: 'openrouter', model: 'openrouter/auto', region: 'US' });
  assert.equal(JSON.parse(seen.body).provider, undefined);
  seen.body = '';
  const reply = await completeModel({ ...base, provider: 'deepseek', region: 'US' });
  assert.equal(reply.reply, 'ok');
});
