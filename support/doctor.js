'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const strict = process.argv.includes('--strict');
let failed = false;

function result(ok, message, required = true) {
  const label = ok ? 'OK' : required ? 'ERROR' : 'WARN';
  console.log(`[${label}] ${message}`);
  if (!ok && required) failed = true;
}

const major = Number(process.versions.node.split('.')[0]);
result(major >= 18, `Node ${process.versions.node} (18 or newer required)`);

for (const file of ['server.js', 'index.html', 'package.json', '.env.example']) {
  result(fs.existsSync(path.join(root, file)), `${file} is present`);
}

const envPath = path.join(root, '.env');
if (!fs.existsSync(envPath)) {
  result(false, 'No .env file; copy .env.example to .env before running locally', strict);
} else {
  const env = Object.fromEntries(
    fs.readFileSync(envPath, 'utf8')
      .split(/\r?\n/)
      .filter(line => line && !line.trimStart().startsWith('#') && line.includes('='))
      .map(line => {
        const split = line.indexOf('=');
        return [line.slice(0, split).trim(), line.slice(split + 1).trim()];
      })
  );
  for (const key of ['DATABASE_URL', 'API_SECRET', 'SESSION_SECRET']) {
    const value = env[key] || '';
    const placeholder = /replace-with|postgres:password/i.test(value);
    result(Boolean(value) && !placeholder, `${key} is configured`, strict);
  }
}

const sqlScratch = [
  path.join(root, 'continued-dev.sql'),
  path.join(root, 'support', 'continued-dev.sql')
];
const foundSqlScratch = sqlScratch.filter(fs.existsSync);
if (foundSqlScratch.length) {
  console.log(`[INFO] Local SQL scratch file: ${path.relative(root, foundSqlScratch[0])}`);
}

if (failed) process.exitCode = 1;
