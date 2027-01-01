'use strict';
const { participants } = require('./workspace');
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const optionKeys = ['disputes', 'processing', 'deliveryErrors'];
const retryReasons = ['offline', 'add_friend', 'rate_limited', 'busy', 'unavailable', 'waiting'];
function notificationOptions(row = {}) {
  const value = row.notification_options || {};
  return { disputes: typeof value.disputes === 'boolean' ? value.disputes : row.enabled === true,
    processing: value.processing === true, deliveryErrors: value.deliveryErrors === true };
}
function noticeAllowed(row, job) {
  const key = job.preference_key || (job.kind === 'dispute' ? 'disputes' : null);
  return key ? optionKeys.includes(key) && notificationOptions(row)[key] : row.enabled === true;
}
function createDeliveryExperience({ pool, ensureSchema, rateLimit }) {
  async function overview(source, analysisIds = []) {
    const who = participants(source);
    const ids = analysisIds.slice(0, 30).map(String);
    const preferences = await pool.query('SELECT chaster_user_id,enabled FROM chasterstrike_card_preferences WHERE session_id=$1 AND chaster_user_id=ANY($2::text[])', [who.id, [who.wearer, who.holder].filter(Boolean)]);
    const result = await pool.query(`SELECT DISTINCT ON (d.analysis_id,d.recipient_user_id) d.*
      FROM chasterstrike_card_deliveries d JOIN chasterstrike_demo_logs l ON l.id=d.analysis_id
      WHERE d.session_id=$1 AND l.chaster_lock_id=$2 AND d.analysis_id=ANY($3::text[])
      AND d.recipient_user_id=ANY($4::text[]) ORDER BY d.analysis_id,d.recipient_user_id,(d.phase='result') DESC,d.created_at DESC`, [who.id, who.lockId, ids, [who.wearer, who.holder].filter(Boolean)]);
    const deliveries = {};
    for (const id of ids) deliveries[id] = [['wearer', who.wearer], ['keyholder', who.holder]].filter(([, recipient]) => recipient).map(([role, recipient]) => {
      const row = result.rows.find(item => item.analysis_id === id && item.recipient_user_id === recipient);
      const pref = preferences.rows.find(item => item.chaster_user_id === recipient);
      const status = row?.status || (pref ? pref.enabled ? 'not_queued' : 'disabled' : 'not_connected');
      return { role, status, phase: row?.phase || null, reason: retryReasons.includes(row?.last_result) ? row.last_result : null,
        sentAt: row?.sent_at || null, own: recipient === who.actor,
        retryId: recipient === who.actor && pref?.enabled && ['queued','expired'].includes(status) && retryReasons.includes(row?.last_result) ? row.id : null };
    });
    const queued = await pool.query(`SELECT c.status,c.discovered_at,c.last_attempt_at,c.last_error IS NOT NULL AS waiting,
      (c.status='expired' AND COALESCE(c.last_error,'') ILIKE '%began before%') AS pre_session
      FROM chasterstrike_share_codes c JOIN chasterstrike_extension_sessions s ON s.account_id=c.account_id
      WHERE s.session_id=$1 AND s.lock_id=$2 AND s.status='active' AND s.deleted_at IS NULL
      AND c.discovered_at>=s.created_at AND c.status IN ('queued','analyzing','failed','expired')
      ORDER BY c.discovered_at DESC LIMIT 8`, [who.id, who.lockId]);
    return { deliveries, queue: queued.rows.map(row => ({ status: row.status, discoveredAt: row.discovered_at, waiting: row.waiting === true, preSession: row.pre_session === true })) };
  }
  function register(app, authenticate) {
    const route = fn => async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const who = participants(req.chasterExtensionSession);
        if (!rateLimit(`strike-delivery-options:${who.actor}`, 60000, 6)) throw fail(429, 'Try again in a minute.');
        await ensureSchema();
        await fn(req, res, who);
      } catch (error) { res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Notification update unavailable.' }); }
    };
    app.post('/api/chasterstrike/extension/notification-options', authenticate, route(async (req, res, who) => {
      const input = req.body?.options;
      if (!input || optionKeys.some(key => typeof input[key] !== 'boolean') || Object.keys(input).some(key => !optionKeys.includes(key))) throw fail(400, 'Choose valid notification options.');
      const result = await pool.query(`UPDATE chasterstrike_card_preferences SET notification_options=$3::jsonb,updated_at=NOW()
        WHERE session_id=$1 AND chaster_user_id=$2 RETURNING enabled,notification_options`, [who.id, who.actor, JSON.stringify(input)]);
      if (!result.rows[0]) throw fail(409, 'Connect Steam and save your card preferences first.');
      res.json({ options: notificationOptions(result.rows[0]) });
    }));
    app.post('/api/chasterstrike/extension/retry-card', authenticate, route(async (req, res, who) => {
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(req.body?.deliveryId || '')) throw fail(400, 'Choose a delivery.');
      // Notification-only retry. Never call parsing, scoring or any Chaster action.
      const result = await pool.query(`UPDATE chasterstrike_card_deliveries d SET status='queued',attempts=0,next_attempt_at=NOW(),retry_requested_at=NOW()
        FROM chasterstrike_card_preferences p,chasterstrike_extension_sessions s,chasterstrike_demo_logs l
        WHERE d.id=$1 AND d.session_id=$2 AND d.recipient_user_id=$3
        AND d.status IN ('queued','expired') AND d.last_result=ANY($4::text[])
        AND p.session_id=d.session_id AND p.chaster_user_id=d.recipient_user_id AND p.enabled
        AND s.session_id=d.session_id AND s.lock_id=$5 AND s.status='active' AND s.deleted_at IS NULL
        AND l.id=d.analysis_id AND l.chaster_lock_id=$5 AND l.stats->'automation'->>'extensionSessionId'=$2
        RETURNING d.id`, [req.body.deliveryId, who.id, who.actor, retryReasons, who.lockId]);
      if (!result.rows[0]) throw fail(409, 'This delivery cannot be retried safely. Use !last to request a separate copy.');
      res.json({ status: 'queued' });
    }));
  }
  async function scanAlerts() {
    // Only newly enabled, explicit opt-ins; never backfill notices for old matches.
    await pool.query(`INSERT INTO chasterstrike_bot_messages(session_id,lock_id,recipient_user_id,steam_id,kind,message,dedupe_key,preference_key)
      SELECT p.session_id,s.lock_id,p.chaster_user_id,p.steam_id,'notice',
        'A CS2 demo could not finish processing. Open Chaster-Strike for its status. This message does not retry or change your lock.',
        'processing:'||c.id||':'||p.session_id||':'||p.chaster_user_id,'processing'
      FROM chasterstrike_card_preferences p JOIN chasterstrike_extension_sessions s USING(session_id)
      JOIN chasterstrike_share_codes c ON c.account_id=s.account_id AND c.discovered_at>=s.created_at
      WHERE p.notification_options->>'processing'='true' AND s.status='active' AND s.deleted_at IS NULL
      AND c.status IN ('failed','expired') AND NOT (c.status='expired' AND COALESCE(c.last_error,'') ILIKE '%began before%')
      AND c.discovered_at>=p.updated_at AND c.discovered_at>NOW()-INTERVAL '24 hours'
      AND NOT EXISTS (SELECT 1 FROM chasterstrike_bot_messages m WHERE m.dedupe_key='processing:'||c.id||':'||p.session_id||':'||p.chaster_user_id)
      ORDER BY c.discovered_at DESC LIMIT 100 ON CONFLICT(dedupe_key) DO NOTHING`);
    await pool.query(`INSERT INTO chasterstrike_bot_messages(session_id,lock_id,recipient_user_id,steam_id,analysis_id,kind,message,dedupe_key,preference_key)
      SELECT p.session_id,s.lock_id,p.chaster_user_id,p.steam_id,d.analysis_id,'notice',
        'A playercard delivery needs attention. Check delivery status in Chaster-Strike, or use !last for another copy. Lock results are unchanged.',
        'delivery:'||d.id,'deliveryErrors'
      FROM chasterstrike_card_preferences p JOIN chasterstrike_extension_sessions s USING(session_id)
      JOIN chasterstrike_card_deliveries d ON d.session_id=p.session_id AND d.recipient_user_id=p.chaster_user_id
      WHERE p.notification_options->>'deliveryErrors'='true' AND s.status='active' AND s.deleted_at IS NULL
      AND d.status IN ('unknown','rejected','expired') AND d.created_at>=p.updated_at AND d.created_at>NOW()-INTERVAL '24 hours'
      AND NOT EXISTS (SELECT 1 FROM chasterstrike_bot_messages m WHERE m.dedupe_key='delivery:'||d.id)
      ORDER BY d.created_at DESC LIMIT 100 ON CONFLICT(dedupe_key) DO NOTHING`);
  }
  return { overview, register, scanAlerts };
}
module.exports = { createDeliveryExperience, notificationOptions, noticeAllowed };
