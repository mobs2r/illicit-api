'use strict';

const { randomBytes } = require('node:crypto');
const ROOM_CHANNEL = /^room_[a-f0-9]{32}$/;
const STREAM_PROVIDERS = new Set(['twitch', 'kick']);
const PUBLIC_CHANNELS = new Set(['general', 'trade', 'nsfw']);
const fail = (status, message) => Object.assign(new Error(message), { statusCode: status });

function createChatModeration(pool, { atlantis = process.env.PRODUCT_PROFILE === 'atlantis', staffIds = String(process.env.ATLANTIS_CHAT_MODERATORS || '').split(',').map(id => id.trim()).filter(Boolean), accessRole = async () => null } = {}) {
  const allowedProviders = atlantis ? ['twitch'] : [...STREAM_PROVIDERS];
  async function role(accountId, db = pool) {
    if (!accountId) return { admin: false, staff: false, canModerate: false, canBan: false };
    const granted = await accessRole(accountId, db);
    const result = await db.query(`SELECT p.is_admin, m.can_moderate, m.can_ban
      FROM players p LEFT JOIN chat_moderators m ON m.steam_id = p.steam_id
      WHERE p.steam_id = $1 AND p.deleted_at IS NULL`, [accountId]);
    const row = result.rows[0] || {};
    const admin = row.is_admin === true || granted === 'owner' || granted === 'admin';
    const configuredStaff = atlantis && result.rows.length > 0 && staffIds.includes(accountId);
    // A core moderator can hide messages and open the staff tools. Timeouts,
    // room bans, unbans, and the restriction list stay with admins (owner or
    // admin), configured Atlantis staff, room owners, and chat_moderators.can_ban.
    const coreModerator = granted === 'moderator' && row.can_moderate !== true && row.can_ban !== true;
    return { admin, staff: admin || configuredStaff || coreModerator || row.can_moderate === true || row.can_ban === true,
      canModerate: admin || configuredStaff || coreModerator || row.can_moderate === true,
      canBan: admin || configuredStaff || row.can_ban === true };
  }

  async function room(channel, db = pool) {
    if (!ROOM_CHANNEL.test(String(channel || ''))) return null;
    // Ownership must still be backed by the linked provider identity, not a supplied username.
    const result = await db.query(`SELECT r.channel, r.owner_account_id, r.provider, ai.username
      FROM chat_stream_rooms r JOIN auth_identities ai ON ai.account_id = r.owner_account_id
        AND ai.provider = r.provider AND ai.provider_user_id = r.provider_user_id
      JOIN players p ON p.steam_id = r.owner_account_id AND p.deleted_at IS NULL
      WHERE r.channel = $1 AND r.enabled = true`, [channel]);
    const row = result.rows[0];
    return row && allowedProviders.includes(row.provider) ? row : null;
  }

  async function assertChannel(channel, db = pool) {
    if (atlantis && ['nsfw', 'trade'].includes(channel)) throw fail(403, 'This channel is unavailable in Atlantis.');
    if (PUBLIC_CHANNELS.has(channel)) return;
    if (!await room(channel, db)) throw fail(404, 'Chat room is unavailable.');
  }

  async function capabilities(accountId, channel, db = pool) {
    if ((atlantis && ['nsfw', 'trade'].includes(channel)) || (!PUBLIC_CHANNELS.has(channel) && !ROOM_CHANNEL.test(String(channel || '')))) {
      return { admin: false, staff: false, canModerate: false, canBan: false, roomOwner: false };
    }
    const actor = await role(accountId, db);
    const currentRoom = ROOM_CHANNEL.test(channel) ? await room(channel, db) : null;
    const owner = !!accountId && currentRoom?.owner_account_id === accountId;
    const available = PUBLIC_CHANNELS.has(channel) || !!currentRoom;
    return { ...actor, canModerate: available && (actor.canModerate || owner),
      canBan: available && (actor.canBan || owner), roomOwner: owner };
  }

  async function authorize(actorId, targetId, channel, capability, db = pool) {
    await assertChannel(channel, db);
    const actor = await capabilities(actorId, channel, db);
    if (!actor[capability]) throw fail(403, 'Moderation is limited to your own rooms.');
    if (!targetId || actorId === targetId) throw fail(400, 'Choose another player.');
    const target = await role(targetId, db);
    if (target.staff && !actor.admin) throw fail(403, 'Official staff cannot be moderated by room owners or other moderators.');
    return actor;
  }

  async function transaction(work) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally { db.release(); }
  }

  async function createRoom(accountId, provider) {
    if (!allowedProviders.includes(provider)) throw fail(400, 'Choose an eligible connected streaming account.');
    return transaction(async db => {
      const linked = await db.query(`SELECT provider_user_id, username FROM auth_identities
        WHERE account_id = $1 AND provider = $2 ORDER BY linked_at LIMIT 1 FOR SHARE`, [accountId, provider]);
      if (!linked.rows[0]) throw fail(403, 'Connect this streaming account first.');
      const identity = linked.rows[0];
      const result = await db.query(`INSERT INTO chat_stream_rooms (channel, owner_account_id, provider, provider_user_id)
        VALUES ($1, $2, $3, $4) ON CONFLICT (provider, provider_user_id)
        DO UPDATE SET owner_account_id = EXCLUDED.owner_account_id, enabled = true
        RETURNING channel`, ['room_' + randomBytes(16).toString('hex'), accountId, provider, identity.provider_user_id]);
      return { channel: result.rows[0].channel, provider, username: identity.username, owned: true };
    });
  }

  async function listRooms(accountId) {
    const result = await pool.query(`SELECT r.channel, r.provider, ai.username, (r.owner_account_id = $1) AS owned
      FROM chat_stream_rooms r JOIN auth_identities ai ON ai.account_id = r.owner_account_id
        AND ai.provider = r.provider AND ai.provider_user_id = r.provider_user_id
      JOIN players p ON p.steam_id = r.owner_account_id AND p.deleted_at IS NULL
      WHERE r.enabled = true AND r.provider = ANY($2::text[]) ORDER BY (r.owner_account_id = $1) DESC, lower(ai.username), r.channel LIMIT 100`, [accountId || null, allowedProviders]);
    return result.rows;
  }

  async function assertCanPost(accountId, channel, db = pool) {
    const result = await db.query(`SELECT reason FROM chat_room_bans
      WHERE account_id = $1 AND channel = $2 AND (expires_at IS NULL OR expires_at > NOW()) LIMIT 1`, [accountId, channel]);
    if (result.rows.length) throw fail(403, 'You are timed out or banned in this room.');
  }

  async function hideMessage(actorId, messageId, reason, adultAccess) {
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw fail(400, 'Invalid message.');
    return transaction(async db => {
      const found = await db.query(`SELECT id, steam_id, channel, recipient_steam_id FROM chat_messages
        WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [messageId]);
      const message = found.rows[0];
      if (!message || message.recipient_steam_id) throw fail(404, 'Public message not found.');
      if (message.channel === 'nsfw' && !adultAccess) throw fail(403, 'Fresh 18+ access is required.');
      await authorize(actorId, message.steam_id, message.channel, 'canModerate', db);
      await db.query(`UPDATE chat_messages SET moderation_status = 'hidden', moderation_reason = $2,
        moderated_by = $3, moderated_at = NOW() WHERE id = $1`, [messageId, reason, actorId]);
      await audit(db, actorId, message.steam_id, message.channel, 'hide', reason, messageId);
      return { id: Number(message.id), steamId: message.steam_id, channel: message.channel, recipientSteamId: '' };
    });
  }

  async function audit(db, actorId, targetId, channel, action, reason, messageId = null) {
    await db.query(`INSERT INTO chat_moderation_audit (actor_account_id, target_account_id, channel, action, reason, message_id)
      VALUES ($1, $2, $3, $4, $5, $6)`, [actorId, targetId, channel, action, reason, messageId]);
  }

  async function restrict(actorId, targetId, channel, minutes, reason, global = false) {
    if (minutes !== null && (!Number.isFinite(minutes) || minutes < 1 || minutes > 525600)) throw fail(400, 'Timeout must be between 1 minute and 1 year.');
    return transaction(async db => {
      const actor = await authorize(actorId, targetId, channel, 'canBan', db);
      if (global && !actor.admin) throw fail(403, 'Only administrators can apply site-wide bans.');
      const target = await db.query('SELECT steam_id FROM players WHERE steam_id = $1 AND deleted_at IS NULL FOR SHARE', [targetId]);
      if (!target.rows.length) throw fail(404, 'Player not found.');
      if (global) {
        await db.query(`INSERT INTO chat_bans (steam_id, banned_by, reason, expires_at) VALUES ($1, $2, $3,
          CASE WHEN $4::numeric IS NULL THEN NULL ELSE NOW() + $4::numeric * INTERVAL '1 minute' END)
          ON CONFLICT (steam_id) DO UPDATE SET banned_by = EXCLUDED.banned_by, reason = EXCLUDED.reason,
          expires_at = EXCLUDED.expires_at, created_at = NOW()`, [targetId, actorId, reason, minutes]);
      } else {
        await db.query(`INSERT INTO chat_room_bans (account_id, channel, banned_by, reason, expires_at) VALUES ($1, $2, $3, $4,
          CASE WHEN $5::numeric IS NULL THEN NULL ELSE NOW() + $5::numeric * INTERVAL '1 minute' END)
          ON CONFLICT (account_id, channel) DO UPDATE SET banned_by = EXCLUDED.banned_by, reason = EXCLUDED.reason,
          expires_at = EXCLUDED.expires_at, created_at = NOW()`, [targetId, channel, actorId, reason, minutes]);
      }
      await audit(db, actorId, targetId, global ? '*' : channel, minutes === null ? 'ban' : 'timeout', reason);
    });
  }

  async function restrictions(actorId, channel) {
    const actor = await capabilities(actorId, channel);
    if (!actor.canBan) throw fail(403, 'Moderation permission required.');
    const result = await pool.query(`SELECT b.account_id, p.username, b.reason, b.expires_at, false AS global
      FROM chat_room_bans b JOIN players p ON p.steam_id = b.account_id
      WHERE b.channel = $1 AND (b.expires_at IS NULL OR b.expires_at > NOW())
      UNION ALL SELECT b.steam_id, p.username, b.reason, b.expires_at, true AS global
      FROM chat_bans b JOIN players p ON p.steam_id = b.steam_id
      WHERE $2::boolean AND (b.expires_at IS NULL OR b.expires_at > NOW()) LIMIT 100`, [channel, actor.admin]);
    return result.rows;
  }

  async function unrestrict(actorId, targetId, channel, global) {
    return transaction(async db => {
      const actor = await authorize(actorId, targetId, channel, 'canBan', db);
      if (global && !actor.admin) throw fail(403, 'Only administrators can remove site-wide bans.');
      const target = await db.query('SELECT steam_id FROM players WHERE steam_id = $1 AND deleted_at IS NULL FOR SHARE', [targetId]);
      if (!target.rows.length) throw fail(404, 'Player not found.');
      if (global) await db.query('DELETE FROM chat_bans WHERE steam_id = $1', [targetId]);
      else await db.query('DELETE FROM chat_room_bans WHERE account_id = $1 AND channel = $2', [targetId, channel]);
      await audit(db, actorId, targetId, global ? '*' : channel, 'unban', 'Restriction removed');
    });
  }
  return { role, room, assertChannel, capabilities, authorize, createRoom, listRooms, assertCanPost, hideMessage, restrict, restrictions, unrestrict };
}

module.exports = { createChatModeration, ROOM_CHANNEL };
