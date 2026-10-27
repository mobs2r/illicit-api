'use strict';

const crypto = require('crypto');
const http = require('http');

const MAX_BODY_BYTES = 256 * 1024;

function isLoopback(address) {
  const text = String(address || '').replace(/^::ffff:/i, '');
  return text === '127.0.0.1' || text === '::1';
}

function tokensEqual(expected, given) {
  const left = Buffer.from(String(expected));
  const right = Buffer.from(String(given == null ? '' : given));
  if (left.length !== right.length || left.length === 0) return false;
  return crypto.timingSafeEqual(left, right);
}

function evaluateGsiRequest({ method, remoteAddress, rawBody, token, maxBytes }) {
  if (!isLoopback(remoteAddress)) return { status: 403, error: 'localhost only' };
  if (method !== 'POST') return { status: 405, error: 'POST only' };
  const bodyText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  if (Buffer.byteLength(bodyText) > (maxBytes || MAX_BODY_BYTES)) return { status: 413, error: 'body too large' };
  let payload;
  try {
    payload = JSON.parse(bodyText);
  } catch (_) {
    return { status: 400, error: 'invalid json' };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 400, error: 'invalid payload' };
  if (token) {
    const given = payload.auth && payload.auth.token;
    if (!tokensEqual(token, given)) return { status: 401, error: 'bad token' };
  }
  if (payload.auth) delete payload.auth;
  return { status: 200, payload };
}

function createGsiServer({ port, token, onPayload, maxBytes }) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > (maxBytes || MAX_BODY_BYTES)) {
        tooBig = true;
        res.writeHead(413, { 'Content-Type': 'text/plain' });
        res.end('body too large');
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig || res.writableEnded) return;
      const result = evaluateGsiRequest({
        method: req.method,
        remoteAddress: req.socket && req.socket.remoteAddress,
        rawBody: Buffer.concat(chunks),
        token,
        maxBytes
      });
      if (result.payload && onPayload) onPayload(result.payload);
      res.writeHead(result.status, { 'Content-Type': 'text/plain' });
      res.end(result.error || 'ok');
    });
    req.on('error', () => {
      if (!res.writableEnded) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('bad request');
      }
    });
  });
  return {
    server,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve(server.address());
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  };
}

module.exports = {
  MAX_BODY_BYTES,
  createGsiServer,
  evaluateGsiRequest,
  isLoopback
};
