'use strict';

const { assertPublicHttps } = require('./bot-ssrf');
const { pinnedFetch, MAX_BYTES, TIMEOUT_MS } = require('./bot-http');
const { redact } = require('./bot-crypto');
const { deepseekAllowed, sendsToDeepseek, REGION_MESSAGE } = require('./ai-region');

const PROVIDERS = {
  openai: { style: 'openai', url: 'https://api.openai.com/v1/chat/completions', env: ['OPENAI_API_KEY'], model: 'gpt-4o-mini' },
  anthropic: { style: 'anthropic', url: 'https://api.anthropic.com/v1/messages', env: ['ANTHROPIC_API_KEY'], model: 'claude-3-5-haiku-latest' },
  xai: { style: 'openai', url: 'https://api.x.ai/v1/chat/completions', env: ['XAI_API_KEY', 'GROK_API_KEY'], model: 'grok-2-latest' },
  deepseek: { style: 'openai', url: 'https://api.deepseek.com/chat/completions', env: ['DEEPSEEK_API_KEY'], model: 'deepseek-chat' },
  gemini: { style: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent', env: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], model: 'gemini-2.0-flash' },
  openrouter: { style: 'openai', url: 'https://openrouter.ai/api/v1/chat/completions', env: ['OPENROUTER_API_KEY'], model: 'openrouter/auto' },
  compatible: { style: 'openai', url: '', env: [], model: 'gpt-4o-mini' }
};

function fail(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

function clamp(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function platformKey(provider, env = process.env) {
  const names = PROVIDERS[provider]?.env || [];
  for (const name of names) {
    const value = String(env[name] || '').trim();
    if (value) return value;
  }
  return '';
}

function endpointFor(provider, model, baseUrl) {
  const spec = PROVIDERS[provider];
  if (!spec) throw fail(400, 'Choose a model provider.');
  if (provider === 'compatible') {
    const url = assertPublicHttps(baseUrl);
    const path = url.pathname.endsWith('/chat/completions') ? url.pathname : `${url.pathname.replace(/\/$/, '')}/v1/chat/completions`;
    url.pathname = path;
    url.search = '';
    url.hash = '';
    return { style: 'openai', url: url.toString() };
  }
  if (spec.style === 'gemini') {
    const url = spec.url.replace('{model}', encodeURIComponent(model || spec.model));
    assertPublicHttps(url);
    return { style: 'gemini', url };
  }
  assertPublicHttps(spec.url);
  return { style: spec.style, url: spec.url };
}

function textFrom(style, payload) {
  if (style === 'anthropic') {
    const blocks = Array.isArray(payload?.content) ? payload.content : [];
    return blocks.map(block => block?.text || '').join('').trim();
  }
  if (style === 'gemini') {
    const parts = payload?.candidates?.[0]?.content?.parts || [];
    return parts.map(part => part?.text || '').join('').trim();
  }
  return String(payload?.choices?.[0]?.message?.content || '').trim();
}

async function readPayload(response) {
  if (response && typeof response.json === 'function' && response.body == null) {
    try { return await response.json(); } catch { return {}; }
  }
  const raw = Buffer.isBuffer(response?.body) ? response.body : Buffer.from(String(response?.body || ''), 'utf8');
  if (raw.length > MAX_BYTES) throw fail(502, 'The model response is too large.');
  try { return JSON.parse(raw.toString('utf8') || '{}'); } catch { return {}; }
}

const ZERO_USAGE_STATUS = new Set([400, 401, 403, 404, 429]);

function isZeroUsageProviderError(provider, error) {
  if (!provider || provider === 'compatible' || !PROVIDERS[provider]) return false;
  return ZERO_USAGE_STATUS.has(Number(error?.providerStatus || 0));
}

async function completeModel({ provider, model, baseUrl, region, apiKey, system, prompt, temperature, maxTokens, requestImpl, lookup, signal, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES, onRequestSent }) {
  if (!apiKey) throw fail(400, 'Attach your own model key.');
  const spec = PROVIDERS[provider];
  if (!spec) throw fail(400, 'Choose a model provider.');
  const chosenModel = String(model || spec.model).slice(0, 80);
  const outside = deepseekAllowed(region);
  if (!outside && sendsToDeepseek({ provider, model: chosenModel, baseUrl })) {
    throw Object.assign(fail(451, REGION_MESSAGE), { code: 'REGION_BLOCKED' });
  }
  const heat = clamp(temperature, 0.7, 0, 2);
  const tokens = Math.round(clamp(maxTokens, 300, 1, 1000));
  const target = endpointFor(provider, chosenModel, baseUrl);
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  let body;
  if (target.style === 'anthropic') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    body = { model: chosenModel, max_tokens: tokens, temperature: heat, system: String(system || '').slice(0, 2000), messages: [{ role: 'user', content: String(prompt || '').slice(0, 2000) }] };
  } else if (target.style === 'gemini') {
    headers['x-goog-api-key'] = apiKey;
    body = {
      systemInstruction: { parts: [{ text: String(system || '').slice(0, 2000) }] },
      contents: [{ role: 'user', parts: [{ text: String(prompt || '').slice(0, 2000) }] }],
      generationConfig: { temperature: heat, maxOutputTokens: tokens }
    };
  } else {
    headers.authorization = `Bearer ${apiKey}`;
    body = {
      model: chosenModel,
      temperature: heat,
      max_tokens: tokens,
      messages: [
        { role: 'system', content: String(system || '').slice(0, 2000) },
        { role: 'user', content: String(prompt || '').slice(0, 2000) }
      ]
    };
    if (provider === 'openrouter' && !outside) body.provider = { ignore: ['deepseek'] };
  }
  let response;
  try {
    response = await pinnedFetch({
      url: target.url,
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      lookup,
      requestImpl,
      signal,
      timeoutMs,
      maxBytes,
      onRequestSent
    });
  } catch (error) {
    if (error.statusCode) throw error;
    if (error.code === 'BODY_CAP' || error.code === 'TIMEOUT') throw error;
    throw fail(502, 'The model could not be reached.');
  }
  if (response.status >= 300 && response.status < 400) throw fail(502, 'The model refused a redirect.');
  const payload = await readPayload(response);
  if (response.status && response.status >= 400 || response.ok === false) {
    const error = fail(502, 'The model refused the call.');
    error.providerStatus = Number(response.status || 0);
    throw error;
  }
  const reply = redact(textFrom(target.style, payload), apiKey).slice(0, 2000);
  if (!reply) throw fail(502, 'The model returned an empty reply.');
  return { reply, model: chosenModel, maxTokens: tokens };
}

module.exports = { PROVIDERS, platformKey, completeModel, textFrom, isZeroUsageProviderError, MAX_BYTES, TIMEOUT_MS };
