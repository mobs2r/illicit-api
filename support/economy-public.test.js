'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

function extractFunction(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, name);
  let depth = 0;
  let seen = false;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') { depth += 1; seen = true; }
    else if (source[i] === '}') {
      depth -= 1;
      if (seen && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed ${name}`);
}

const routeStart = source.indexOf("app.get('/api/public/economy-dashboard'");
const routeEnd = source.indexOf("app.get('/api/transactions'", routeStart);
assert.ok(routeStart > 0 && routeEnd > routeStart);
const routeSource = source.slice(routeStart, routeEnd);

test('public economy dashboard uses the existing cache helper inside its try', () => {
  assert.equal(source.includes('setPublicReadCache'), false);
  assert.match(routeSource, /setPublicCache\(res, 60\)/);
  const tryAt = routeSource.indexOf('try {');
  const cacheAt = routeSource.indexOf('setPublicCache(res, 60)');
  const catchAt = routeSource.indexOf('} catch (err)');
  assert.ok(tryAt >= 0 && tryAt < cacheAt && cacheAt < catchAt);
  assert.match(routeSource, /if \(!res\.headersSent\) res\.status\(500\)/);
});

async function run(options = {}) {
  const routes = {};
  const context = vm.createContext({
    app: { get(route, handler) { routes[route] = handler; } },
    dbConnected: options.dbConnected !== false,
    pool: {
      query: async () => {
        if (options.queryThrows) throw new Error('relation missing');
        return { rows: [{ sources_24h: '4', balance: 9, volume: 3, jackpot: 2 }] };
      }
    },
    logEndpointError() {
      if (options.logThrows) throw new Error('log failed');
    },
    setPublicCache(res, seconds = 60) {
      if (options.cacheThrows) throw new ReferenceError('setPublicCache is not defined');
      res.setHeader('Cache-Control', `public, max-age=${seconds}, stale-while-revalidate=${seconds * 4}`);
    }
  });
  if (!options.cacheThrows) vm.runInContext(extractFunction('setPublicCache'), context);
  vm.runInContext(routeSource, context);
  const res = {
    statusCode: 200,
    headers: {},
    headersSent: false,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) {
      if (this.headersSent) throw new Error('double send');
      this.headersSent = true;
      this.body = body;
      return this;
    }
  };
  await routes['/api/public/economy-dashboard']({ method: 'GET', path: '/api/public/economy-dashboard' }, res);
  return res;
}

test('public economy dashboard returns the public payload', async () => {
  const res = await run();
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'public, max-age=60, stale-while-revalidate=240');
  assert.equal(res.body.flow.sources_24h, '4');
  assert.equal(res.body.treasury.balance, 9);
  assert.equal(res.headersSent, true);
});

test('public economy dashboard responds when the database is down', async () => {
  const res = await run({ dbConnected: false });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, 'Database not connected');
  assert.equal(res.headers['Cache-Control'], 'public, max-age=60, stale-while-revalidate=240');
});

test('public economy dashboard responds when the query fails', async () => {
  const res = await run({ queryThrows: true });
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error, 'Failed to load economy dashboard');
});

test('public economy dashboard responds when caching or logging throws', async () => {
  const cached = await run({ cacheThrows: true });
  assert.equal(cached.statusCode, 500);
  assert.equal(cached.body.error, 'Failed to load economy dashboard');
  const logged = await run({ queryThrows: true, logThrows: true });
  assert.equal(logged.statusCode, 500);
  assert.equal(logged.body.error, 'Failed to load economy dashboard');
});
