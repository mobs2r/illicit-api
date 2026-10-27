'use strict';

const fs = require('fs');
const path = require('path');

const SECRET_FIELDS = new Set([
  'username', 'apikey', 'apiKey', 'code', 'password', 'authorization',
  'Username', 'Apikey', 'Code', 'gsiToken', 'token'
]);

function redact(text, secrets) {
  let out = String(text);
  const values = [secrets && secrets.apiKey, secrets && secrets.code, secrets && secrets.username, secrets && secrets.gsiToken];
  for (const secret of values) {
    if (!secret || String(secret).length < 4) continue;
    out = out.split(String(secret)).join('[redacted]');
  }
  return out;
}

function safeFields(fields) {
  const out = {};
  for (const [key, value] of Object.entries(fields || {})) {
    if (SECRET_FIELDS.has(key)) continue;
    if (value && typeof value === 'object') continue;
    out[key] = value;
  }
  return out;
}

function createLogger({ sink, filePath, secrets }) {
  let stream = null;
  if (filePath) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    stream = fs.createWriteStream(filePath, { flags: 'a' });
  }
  return {
    write(level, message, fields) {
      const line = redact(JSON.stringify({
        t: new Date().toISOString(),
        level,
        message,
        ...safeFields(fields)
      }), secrets);
      if (sink) sink(line);
      if (stream) stream.write(`${line}\n`);
      return line;
    },
    close() {
      if (stream) stream.end();
    }
  };
}

module.exports = {
  createLogger,
  redact,
  safeFields
};
