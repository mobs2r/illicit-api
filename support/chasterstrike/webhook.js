'use strict';

const { chasterWebhookDelivery, webhookAuthorizationMatches } = require('./extension');

function createChasterStrikeWebhookAuth({ username, password } = {}) {
  return function requireChasterStrikeWebhookAuth(req, res, next) {
    if (!username || !password) {
      return res.status(503).json({ error: 'Chaster-Strike webhooks are not configured.' });
    }
    if (!webhookAuthorizationMatches(req.headers?.authorization, username, password)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Chaster-Strike webhook"');
      return res.status(401).json({ error: 'Invalid webhook credentials.' });
    }
    return next();
  };
}

function ignoredWebhookLabel(event) {
  const label = String(event || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
  return label || null;
}

// Authenticated deliveries Chaster still expects a 2xx for: event types this
// extension does not persist, including lock_event.created, and test events.
function acknowledgeUnhandledChasterWebhook(req, res, log = console) {
  const delivery = chasterWebhookDelivery(req?.body, req?.headers);
  if (delivery.handled) return false;
  const details = {
    event: ignoredWebhookLabel(delivery.event),
    test: delivery.test === true
  };
  try {
    if (typeof log?.info === 'function') log.info('Chaster-Strike webhook ignored', details);
  } catch (_) {}
  res.status(204).end();
  return true;
}

module.exports = {
  acknowledgeUnhandledChasterWebhook,
  createChasterStrikeWebhookAuth
};
