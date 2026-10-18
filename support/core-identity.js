'use strict';

// Core identity adapter. Omerta does not own these functions.
//
// TODO: Confirm the deployed signatures in schema `core` before setting
// CORE_IDENTITY=1. This module is the only call site, so a signature change
// belongs here and nowhere else.
//
//   core.resolve_account(product text, product_account_id text) RETURNS uuid
//   core.link_external_id(account_id uuid, provider text, external_id text, product text) RETURNS void
//
// resolve_account returns the shared core account for this product's account id,
// creating one when needed. link_external_id records a provider subject on that
// core account. The live function takes four arguments; the fourth is the
// product, 'omerta'. Both calls are best-effort: failures are logged and never thrown.

const PRODUCT = 'omerta';

function coreIdentityEnabled(env = process.env) {
  return String(env.CORE_IDENTITY || '') === '1';
}

async function syncCoreIdentity(db, { productAccountId, provider, externalId } = {}, env = process.env) {
  if (!coreIdentityEnabled(env) || !db || !productAccountId) return { skipped: true };
  try {
    const resolved = await db.query(
      'SELECT core.resolve_account($1::text, $2::text) AS account_id',
      [PRODUCT, String(productAccountId)]
    );
    const accountId = resolved.rows[0]?.account_id || null;
    if (accountId && provider && externalId) {
      await db.query(
        'SELECT core.link_external_id($1::uuid, $2::text, $3::text, $4::text)',
        [accountId, String(provider), String(externalId), PRODUCT]
      );
    }
    return { skipped: false, accountId };
  } catch (err) {
    console.warn(`core identity sync skipped: ${err.message}`);
    return { skipped: true, error: err.message };
  }
}

function noteCoreIdentity(db, details, env = process.env) {
  if (!coreIdentityEnabled(env)) return;
  setImmediate(() => {
    syncCoreIdentity(db, details, env).catch((err) => {
      console.warn(`core identity sync skipped: ${err.message}`);
    });
  });
}

module.exports = {
  PRODUCT,
  coreIdentityEnabled,
  noteCoreIdentity,
  syncCoreIdentity
};
