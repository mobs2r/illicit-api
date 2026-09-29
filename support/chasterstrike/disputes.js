'use strict';
const { participants } = require('./workspace');
const fail = (status, message) => Object.assign(new Error(message), { statusCode: status });
const clean = (value, max = 1200) => String(value || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);
const uuid = value => /^[0-9a-f-]{36}$/i.test(String(value || ''));

function summary(row) {
  const stats = row?.stats && typeof row.stats === 'object' ? row.stats : {};
  return { id: row.id, mapName: String(row.map_name || stats.mapName || 'CS2').slice(0, 80), playerName: String(row.player_name || 'Player').slice(0, 80), actionStatus: row.action_status, analyzedAt: row.analyzed_at, kills: Number(stats.kills) || 0, deaths: Number(stats.deaths) || 0, assists: Number(stats.assists) || 0 };
}

function createDisputes(deps) {
  async function load(source) {
    const who = participants(source);
    const result = who.role === 'keyholder'
      ? await deps.pool.query(`SELECT d.*,l.map_name,l.player_name,l.stats,l.action_status,l.analyzed_at
          FROM chasterstrike_disputes d JOIN chasterstrike_demo_logs l ON l.id=d.analysis_id
          WHERE d.lock_id=$1 AND d.keyholder_chaster_user_id=$2 ORDER BY d.created_at DESC LIMIT 30`, [who.lockId, who.actor])
      : await deps.pool.query(`SELECT d.*,l.map_name,l.player_name,l.stats,l.action_status,l.analyzed_at
          FROM chasterstrike_disputes d JOIN chasterstrike_demo_logs l ON l.id=d.analysis_id
          WHERE d.lock_id=$1 AND d.wearer_chaster_user_id=$2 ORDER BY d.created_at DESC LIMIT 30`, [who.lockId, who.wearer]);
    return result.rows.map(row => ({ id: row.id, analysisId: row.analysis_id, scope: row.scope, roundNumber: row.round_number, eventIndex: row.event_index, message: clean(row.message), status: row.status, decisionMessage: clean(row.decision_message, 500), createdAt: row.created_at, analysis: summary(row) }));
  }
  function register(app, authenticate) {
    const endpoint = fn => async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try { await deps.ensureSchema(); await fn(req, res, participants(req.chasterExtensionSession)); }
      catch (error) { res.status(error.statusCode || 503).json({ error: error.statusCode ? error.message : 'Dispute service unavailable.' }); }
    };
    app.post('/api/chasterstrike/extension/disputes', authenticate, endpoint(async (req, res, who) => res.json({ disputes: await load(req.chasterExtensionSession) })));
    app.post('/api/chasterstrike/extension/dispute', authenticate, endpoint(async (req, res, who) => {
      if (who.role !== 'wearer') throw fail(403, 'Only the wearer can submit a dispute.');
      if (!who.holder) throw fail(409, 'This lock has no keyholder to review disputes.');
      const analysisId = String(req.body?.analysisId || '').trim();
      const scope = ['match', 'round', 'kill'].includes(req.body?.scope) ? req.body.scope : null;
      const message = clean(req.body?.message);
      const roundNumber = Number.parseInt(req.body?.roundNumber, 10);
      const eventIndex = Number.parseInt(req.body?.eventIndex, 10);
      if (!uuid(analysisId) || !scope || message.length < 3) throw fail(400, 'Choose a scope and explain the dispute.');
      if ((scope !== 'match' && (!Number.isInteger(roundNumber) || roundNumber < 1 || roundNumber > 1000)) || (scope === 'kill' && (!Number.isInteger(eventIndex) || eventIndex < 0 || eventIndex > 600))) throw fail(400, 'Choose a valid round or event.');
      const wearerSteam = await deps.steamIdentity(who.wearer, who.lockId);
      const loaded = await deps.pool.query(`SELECT * FROM chasterstrike_demo_logs WHERE id=$1 AND chaster_lock_id=$2 AND player_steam_id=$3 LIMIT 1`, [analysisId, who.lockId, wearerSteam]);
      const row = loaded.rows[0];
      if (!row) throw fail(404, 'That match is not available for this lock.');
      if (row.action_status !== 'pending') throw fail(409, 'This match is no longer waiting for review.');
      const client = await deps.pool.connect();
      try {
        await client.query('BEGIN');
        const claimed = await client.query(`UPDATE chasterstrike_demo_logs SET action_status='review', action_error=NULL
          WHERE id=$1 AND account_id=$2 AND action_status='pending' RETURNING id`, [row.id, row.account_id]);
        if (!claimed.rowCount) throw fail(409, 'This match was already claimed for review.');
        const inserted = await client.query(`INSERT INTO chasterstrike_disputes
          (analysis_id,lock_id,wearer_account_id,wearer_chaster_user_id,keyholder_chaster_user_id,scope,round_number,event_index,message)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [row.id, who.lockId, row.account_id, who.wearer, who.holder, scope, scope === 'match' ? null : roundNumber, scope === 'kill' ? eventIndex : null, message]);
        await client.query('COMMIT');
        const text = `Chaster-Strike dispute: ${summary(row).mapName}, ${scope === 'match' ? 'whole match' : `${scope} ${roundNumber}`}. ${message}`;
        await deps.queueMessage({ lockId: who.lockId, recipientUserId: who.holder, analysisId: row.id, kind: 'dispute', message: text, dedupeKey: `dispute:${inserted.rows[0].id}` }).catch(() => {});
        res.status(201).json({ disputeId: inserted.rows[0].id, status: 'review' });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
    }));
    app.post('/api/chasterstrike/extension/dispute-decision', authenticate, endpoint(async (req, res, who) => {
      if (who.role !== 'keyholder') throw fail(403, 'Only the keyholder can decide a dispute.');
      const disputeId = String(req.body?.disputeId || '').trim();
      const decision = ['allow', 'reject'].includes(req.body?.decision) ? req.body.decision : null;
      const decisionMessage = clean(req.body?.message, 500);
      if (!uuid(disputeId) || !decision) throw fail(400, 'Choose allow or reject.');
      const result = await deps.pool.query(`SELECT d.*,l.action_status,l.account_id,l.chaster_lock_id,l.id AS analysis_id
        FROM chasterstrike_disputes d JOIN chasterstrike_demo_logs l ON l.id=d.analysis_id
        WHERE d.id=$1 AND d.lock_id=$2 AND d.keyholder_chaster_user_id=$3 LIMIT 1`, [disputeId, who.lockId, who.actor]);
      const row = result.rows[0];
      if (!row || row.status !== 'pending' || row.action_status !== 'review') throw fail(409, 'This dispute is no longer pending.');
      if (decision === 'allow') {
        try {
          await deps.applyResult(row.account_id, row.analysis_id, { lockId: who.lockId, acknowledgeLowConfidence: true, allowReview: true });
        } catch (error) { throw fail(error.statusCode || 502, error.message || 'The reviewed time change could not be applied.'); }
        await deps.pool.query(`UPDATE chasterstrike_disputes SET status='allowed',decision_message=$2,resolved_at=NOW() WHERE id=$1`, [disputeId, decisionMessage || null]);
      } else {
        await deps.pool.query(`UPDATE chasterstrike_demo_logs SET action_status='skipped',action_error=$2 WHERE id=$1 AND action_status='review'`, [row.analysis_id, decisionMessage || 'Rejected by keyholder.']);
        await deps.pool.query(`UPDATE chasterstrike_disputes SET status='rejected',decision_message=$2,resolved_at=NOW() WHERE id=$1`, [disputeId, decisionMessage || null]);
      }
      await deps.queueMessage({ lockId: who.lockId, recipientUserId: row.wearer_chaster_user_id, analysisId: row.analysis_id, kind: 'notice', message: `Chaster-Strike dispute ${decision === 'allow' ? 'approved; the saved time change was applied.' : 'rejected; no time was removed.'}${decisionMessage ? ` ${decisionMessage}` : ''}`, dedupeKey: `dispute-decision:${disputeId}:${decision}` }).catch(() => {});
      res.json({ status: decision === 'allow' ? 'allowed' : 'rejected' });
    }));
  }
  return { register, load };
}

module.exports = { createDisputes, summary };
