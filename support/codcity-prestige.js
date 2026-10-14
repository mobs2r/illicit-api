'use strict';
const items = require('./codcity-items');

// Called only after the caller resolves the authenticated Omerta account.
// The row lock serializes match awards and prestige; expectedPrestige makes
// double-clicks/retries unable to consume a second prestige.
async function prestigeAccount({ pool, accountId, expectedPrestige, grant, rng }) {
  if (!Number.isSafeInteger(expectedPrestige) || expectedPrestige < 0) throw Object.assign(new Error('Refresh your rank before prestiging.'), { statusCode: 400 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT xp, prestige, prestige_xp FROM codcity_progress WHERE account_id = $1 FOR UPDATE', [accountId]);
    const state = rows[0], progress = items.progressPayload(state?.xp || 0, state);
    if (!state || !progress.prestige_available || progress.prestige !== expectedPrestige) throw Object.assign(new Error('Prestige requires rank 40 and a current rank confirmation.'), { statusCode: 409 });
    const next = progress.prestige + 1, { item, float } = items.rollPrestigeDrop(rng);
    await client.query('INSERT INTO codcity_prestige_awards (account_id, prestige, item_id) VALUES ($1, $2, $3)', [accountId, next, item.id]);
    const instanceId = await grant(client, accountId, item, float, next);
    if (!instanceId) throw Error('Prestige item was not granted');
    await client.query('UPDATE codcity_prestige_awards SET instance_id = $3 WHERE account_id = $1 AND prestige = $2', [accountId, next, instanceId]);
    await client.query('UPDATE codcity_progress SET prestige = $2, prestige_xp = xp, updated_at = NOW() WHERE account_id = $1', [accountId, next]);
    await client.query('COMMIT');
    return { success: true, progress: items.progressPayload(state.xp, { prestige: next, prestige_xp: state.xp }), reward: { ...items.publicItem(item), instance_id: instanceId, float } };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
  finally { client.release(); }
}
module.exports = { prestigeAccount };
