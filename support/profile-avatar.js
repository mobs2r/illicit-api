'use strict';

const { selectedNftAvatar } = require('./crypto-profile');
const { assetKey, hiddenAssetKeys, withItemVisibility } = require('./asset-safety');

// Only verified artwork leaves this resolver; wallet identities stay server-side.
function createProfileAvatarResolver({ loadOwnedNft, getCachedValue, setCachedValue }) {
  const pending = new Map();
  async function resolve(settings = {}, wallets = []) {
    const selected = assetKey(settings.cryptoAvatar);
    if (!selected || hiddenAssetKeys(settings.hiddenExternalItems).includes(selected)) return null;
    for (const wallet of wallets) {
      const address = wallet.provider_user_id;
      const key = `owned-nft:${address}:${selected}`;
      let result = getCachedValue(key);
      if (!result) {
        if (!pending.has(key)) {
          pending.set(key, Promise.resolve().then(() => loadOwnedNft(address, selected))
            .then(nft => setCachedValue(key, { nft }, 30000))
            .catch(() => setCachedValue(key, { nft: null }, 10000))
            .finally(() => pending.delete(key)));
        }
        result = await pending.get(key);
      }
      const artwork = withItemVisibility({ items: result.nft ? [result.nft] : [] }, settings).items.filter(item => !item.hidden);
      const avatar = selectedNftAvatar(artwork, selected);
      if (avatar) return avatar;
    }
    return null;
  }

  async function forAccounts(pool, accounts) {
    const ids = [...new Set(accounts.filter(row => !row.banned_at).map(row => row.steam_id))];
    const result = new Map();
    if (!ids.length) return result;
    // One batched query, rather than querying settings and wallets for each row.
    const { rows } = await pool.query(`SELECT ai.account_id, ai.provider_user_id, us.settings
      FROM auth_identities ai JOIN user_settings us ON us.steam_id = ai.account_id
      WHERE ai.account_id = ANY($1::text[]) AND ai.provider = 'wallet'
        AND COALESCE(us.settings->>'cryptoAvatar', '') <> ''
      ORDER BY ai.last_login_at DESC`, [ids]);
    const groups = new Map();
    for (const row of rows) {
      if (!groups.has(row.account_id)) groups.set(row.account_id, []);
      groups.get(row.account_id).push(row);
    }
    const entries = [...groups];
    // Bound ownership-provider concurrency; ordinary avatars make no external calls.
    for (let offset = 0; offset < entries.length; offset += 3) {
      await Promise.all(entries.slice(offset, offset + 3).map(async ([id, wallets]) => {
        const avatar = await resolve(wallets[0].settings, wallets);
        if (avatar) result.set(id, avatar.imageUrl);
      }));
    }
    return result;
  }
  return { resolve, forAccounts };
}

module.exports = { createProfileAvatarResolver };
