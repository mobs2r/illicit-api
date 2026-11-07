'use strict';

// Session advisory locks have no timeout and stick to whichever Postgres
// backend happened to run them. Under a transaction-mode pooler that backend
// is reused by later clients, so a lock taken with pg_try_advisory_lock and
// released on a different server connection never clears. Transaction locks
// die with COMMIT, ROLLBACK, or a dropped client, including when the pooler
// pins one server connection for the whole transaction.
// The v2 key ignores session locks already leaked on chasterstrike-sync:*.
const IDLE_IN_TRANSACTION_MS = 300000;
const STATEMENT_TIMEOUT_MS = 15000;
const LOCK_TIMEOUT_MS = 2000;

function chasterStrikeSyncLockKey(accountId) {
  return `chasterstrike-sync-v2:${accountId}`;
}

function skippedSteamSync() {
  return { skipped: true, discovered: [], hasMore: false };
}

async function withChasterStrikeSyncLock(pool, accountId, work, onLockedError) {
  const client = await pool.connect();
  let open = false;
  try {
    await client.query('BEGIN');
    open = true;
    await client.query(
      `SELECT set_config('idle_in_transaction_session_timeout', $1, true),
              set_config('statement_timeout', $2, true),
              set_config('lock_timeout', $3, true)`,
      [String(IDLE_IN_TRANSACTION_MS), String(STATEMENT_TIMEOUT_MS), String(LOCK_TIMEOUT_MS)]
    );
    const claimed = await client.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS claimed',
      [chasterStrikeSyncLockKey(accountId)]
    );
    if (claimed.rows[0]?.claimed !== true) {
      await client.query('ROLLBACK');
      open = false;
      return skippedSteamSync();
    }
    const started = await client.query('SELECT clock_timestamp() AS started_at');
    const startedAt = started.rows[0]?.started_at ?? null;
    await client.query('SAVEPOINT chasterstrike_sync');
    try {
      const result = await work(client);
      await client.query('RELEASE SAVEPOINT chasterstrike_sync');
      await client.query('COMMIT');
      open = false;
      return result;
    } catch (error) {
      // Keep the transaction, and therefore the xact lock, until the failure
      // row is written. A full ROLLBACK here would let a newer success commit
      // and then be overwritten by this attempt's bookkeeping.
      const restored = await client.query('ROLLBACK TO SAVEPOINT chasterstrike_sync').then(() => true).catch(() => false);
      if (!restored) {
        await client.query('ROLLBACK').catch(() => {});
        open = false;
        throw error;
      }
      try {
        if (onLockedError) await onLockedError(client, error, startedAt);
        await client.query('COMMIT');
        open = false;
      } catch (writeError) {
        await client.query('ROLLBACK').catch(() => {});
        open = false;
      }
      throw error;
    }
  } catch (error) {
    if (open) {
      await client.query('ROLLBACK').catch(() => {});
      open = false;
    }
    throw error;
  } finally {
    if (open) await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

module.exports = {
  IDLE_IN_TRANSACTION_MS,
  LOCK_TIMEOUT_MS,
  STATEMENT_TIMEOUT_MS,
  chasterStrikeSyncLockKey,
  skippedSteamSync,
  withChasterStrikeSyncLock
};
