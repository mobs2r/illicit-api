'use strict';

const { createClassicService, createPgStore } = require('./service');

function bridgeToken(req, getRequestAuthToken) {
  return String(getRequestAuthToken(req, {
    headerNames: ['x-locked-launch-token'],
    cookieName: '',
    allowQuery: false
  }) || '').trim().slice(0, 200);
}

function registerClassicCounterStrike(app, deps) {
  const { isReliefAdmin, pool } = deps;
  const service = deps.service || createClassicService({
    store: createPgStore(deps.pool),
    applyLockTime: deps.applyLockTime,
    recordEvent: (sessionId, eventType, payload) => deps.recordEvent(deps.pool, sessionId, eventType, payload),
    autoPenaltiesEnabled: () => require('./rules').classicAutoPenaltiesEnabled(),
    penaltyCaps: () => require('./rules').classicPenaltyCaps(),
    resolveReliefAuthority: deps.resolveReliefAuthority,
    linkedChasterId: deps.linkedChasterId,
    isAdmin: deps.isAdmin
  });
  const done = (req, res, work) => {
    deps.setNoStore(res);
    Promise.resolve()
      .then(() => work(req))
      .then(body => {
        if (!res.headersSent) res.json(body);
      })
      .catch(error => {
        if (res.headersSent) return;
        const status = Number(error.statusCode) || 500;
        if (status >= 500) console.error('Classic Counter-Strike bridge failed:', error.message);
        res.status(status).json({ error: status >= 500 ? 'Classic Counter-Strike bridge unavailable' : error.message });
      });
  };
  const limit = (req, res, key, windowMs, max) => {
    if (deps.rateLimit(key, windowMs, max)) return true;
    deps.setNoStore(res);
    res.status(429).json({ error: 'Too many Counter-Strike bridge requests' });
    return false;
  };

  app.post('/api/locked-launch/classic/servers', deps.requireUser, deps.requireAdultAccess, (req, res) => {
    if (!limit(req, res, `classic-cs-server:${req.steamId}`, 60 * 60 * 1000, 10)) return;
    done(req, res, () => service.registerServer(req.steamId, req.body || {}));
  });
  app.post('/api/locked-launch/classic/servers/:id/verify', deps.requireUser, deps.requireAdultAccess, deps.requireStaffOperator, (req, res) => {
    done(req, res, async () => {
      let admin = false;
      try {
        admin = await isReliefAdmin(req.steamId, pool);
      } catch {
        const error = new Error('Classic Counter-Strike bridge unavailable');
        error.statusCode = 503;
        throw error;
      }
      if (admin !== true) {
        const error = new Error('Only an admin can verify a Counter-Strike server');
        error.statusCode = 403;
        throw error;
      }
      return service.verifyServer(req.params.id, req.body?.verified === true, req.staffOperator?.accountId || req.steamId);
    });
  });
  app.put('/api/locked-launch/classic/rules', deps.requireUser, deps.requireAdultAccess, (req, res) => {
    if (!limit(req, res, `classic-cs-rules:${req.steamId}`, 60 * 1000, 20)) return;
    done(req, res, () => service.saveRules(req.steamId, req.body || {}));
  });
  app.get('/api/locked-launch/classic/status', deps.requireUser, deps.requireAdultAccess, (req, res) => {
    done(req, res, () => service.status(req.steamId, String(req.query.gameId || '')));
  });
  app.post('/api/locked-launch/classic/opt-in', deps.requireUser, deps.requireAdultAccess, (req, res) => {
    if (!limit(req, res, `classic-cs-optin:${req.steamId}`, 60 * 1000, 20)) return;
    done(req, res, () => service.optIn(req.steamId, req.body || {}));
  });
  app.post('/api/locked-launch/classic/judgements/:id/decide', deps.requireUser, deps.requireAdultAccess, (req, res) => {
    if (!limit(req, res, `classic-cs-decide:${req.steamId}`, 60 * 1000, 30)) return;
    done(req, res, () => service.decide(req.steamId, req.params.id, String(req.body?.decision || '')));
  });
  app.get('/api/locked-launch/bridge/classic/roster', (req, res) => {
    const token = bridgeToken(req, deps.getRequestAuthToken);
    if (!limit(req, res, `classic-cs-roster:${deps.requestClientIp(req) || 'unknown'}`, 10 * 1000, 30)) return;
    done(req, res, () => service.roster(token));
  });
  app.post('/api/locked-launch/bridge/classic/events', (req, res) => {
    const token = bridgeToken(req, deps.getRequestAuthToken);
    if (!limit(req, res, `classic-cs-events:${deps.requestClientIp(req) || 'unknown'}`, 1000, 20)) return;
    done(req, res, () => service.ingest(token, req.body || {}));
  });
}

module.exports = { registerClassicCounterStrike, bridgeToken };
