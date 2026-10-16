'use strict';
const { createHash } = require('node:crypto');

// Explicit immutable Illicit account IDs only. Display names, UIDs, roles and
// client-supplied flags never grant developer access. Empty on self-hosted forks.
function developerAccount(accountId, env = process.env) {
  return typeof accountId === 'string' && accountId.length > 0
    && String(env.CODCITY_DEVELOPER_ACCOUNT_IDS || '').split(',').map(id => id.trim()).filter(Boolean).includes(accountId);
}
function developerInstance(accountId, itemId) {
  const hex = createHash('sha256').update(`codcity/developer-item/v1\0${accountId}\0${itemId}`).digest('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
function developerRows(accountId, items) {
  return items.map(item => ({ instance_id: developerInstance(accountId, item.id), item_id: item.id,
    wear_float: item.finish ? 0 : null, paint_seed: 0, source: 'codcity_developer', favorite: false,
    developer: true, tradable: false, marketable: false, salvageable: false }));
}
function developerItem(accountId, instanceId, items) {
  return items.find(item => developerInstance(accountId, item.id) === instanceId) || null;
}
function developerGrant(enabled, now = Date.now()) {
  return { schema: 1, enabled: enabled === true, scope: 'codcity-developer',
    expiresAt: enabled === true ? now + 60000 : 0, allItems: enabled === true };
}
module.exports = { developerAccount, developerInstance, developerRows, developerItem, developerGrant };
