'use strict';

// Temporary operator onboarding is closed after setup. Keep explicit 404s so
// stale tabs, old scripts, and pending callbacks cannot start or finish grants.
// This does not touch the encrypted bot grant or its background token refresh.
function registerXSetup(app) {
  const closed = (_req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
    return res.status(404).type('text').send('Not found.');
  };
  app.get('/admin/chaster-strike/x', closed);
  app.get('/admin/chaster-strike/x/client.js', closed);
  for (const action of ['status', 'connect', 'disconnect']) app.post(`/api/admin/chasterstrike/x/${action}`, closed);
  // Ordinary users can still link X; only the retired bot-specific flow stops.
  app.get('/auth/x/callback', (req, res, next) => {
    if (typeof req.query.state !== 'string' || !req.query.state.startsWith('csx_')) return next();
    if (req.session) delete req.session.chasterXBot;
    return closed(req, res);
  });
}
module.exports = { registerXSetup };
