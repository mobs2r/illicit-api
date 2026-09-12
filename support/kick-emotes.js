'use strict';

// Omerta only. Catalog discovery is not proof of subscription entitlement.
const crypto = require('node:crypto');
const BADGE_TTL_MS = 15 * 60 * 1000;
const DELIVERY_TTL_MS = 5 * 60 * 1000;
const EVENT_TYPES = ['chat.message.sent', 'channel.subscription.new', 'channel.subscription.renewal', 'channel.subscription.gifts'];
// Kick's published signing key. Rotate with https://api.kick.com/public/v1/public-key.
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAq/+l1WnlRrGSolDMA+A8
6rAhMbQGmQ2SapVcGM3zq8ANXjnhDWocMqfWcTd95btDydITa10kDvHzw9WQOqp2
MZI7ZyrfzJuz5nhTPCiJwTwnEtWft7nV14BYRDHvlfqPUaZ+1KR4OCaO/wWIk/rQ
L/TjY0M70gse8rlBkbo2a8rKhu69RQTRsoaf4DVhDPEeSeI5jVrRDGAMGL3cGuyY
6CLKGdjVEM78g3JfYOvDU/RvfqD7L89TZ3iN94jrmWdGz34JNlEI5hqK8dd7C5EF
BEbZ5jgB8s8ReQV8H+MkuffjdAj3ajDDX3DOJMIut1lBrUVD1AaSrGCKHooWoL2e
twIDAQAB
-----END PUBLIC KEY-----`;

function id(value) {
  const text = String(value ?? '');
  return /^[1-9]\d{0,18}$/.test(text) ? text : '';
}

function verifyDelivery(headers, rawBody, publicKey, now = Date.now()) {
  const messageId = headers['kick-event-message-id'];
  const timestamp = headers['kick-event-message-timestamp'];
  const signature = headers['kick-event-signature'];
  if (typeof messageId !== 'string' || !/^[\w-]{1,128}$/.test(messageId)
      || typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))
      || Math.abs(now - Date.parse(timestamp)) > DELIVERY_TTL_MS
      || typeof signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)
      || signature.length > 1024 || !Buffer.isBuffer(rawBody)) return false;
  try {
    return crypto.verify('RSA-SHA256', Buffer.concat([Buffer.from(`${messageId}.${timestamp}.`), rawBody]),
      { key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(signature, 'base64'));
  } catch (_) { return false; }
}

function subscriptionEvidence(eventType, payload, now = Date.now()) {
  if (!EVENT_TYPES.includes(eventType)) return [];
  const slug = String(payload?.broadcaster?.channel_slug || '').toLowerCase();
  const broadcasterId = id(payload?.broadcaster?.user_id);
  const observedAt = Date.parse(payload?.created_at);
  if (!/^[a-z0-9_-]{1,25}$/.test(slug) || !broadcasterId || !Number.isFinite(observedAt)
      || observedAt > now + 60000 || observedAt < now - DELIVERY_TTL_MS) return [];
  let recipients;
  let expiresAt;
  let months = null;
  if (eventType === 'chat.message.sent') {
    // Never use replies_to.sender, message text, or a browser-supplied claim.
    const sender = payload.sender;
    if (sender?.is_anonymous === true || !Array.isArray(sender?.identity?.badges)) return [];
    const badge = sender.identity.badges.find(item => item?.type === 'subscriber');
    if (!badge) return [];
    months = Number.isSafeInteger(badge.count) && badge.count >= 0 ? Math.min(badge.count, 1200) : null;
    recipients = [sender];
    expiresAt = observedAt + BADGE_TTL_MS;
  } else {
    recipients = eventType === 'channel.subscription.gifts' ? payload.giftees : [payload.subscriber];
    expiresAt = Date.parse(payload.expires_at);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) return [];
  }
  if (!Array.isArray(recipients) || recipients.length > 1000) return [];
  return [...new Map(recipients.filter(person => person?.is_anonymous !== true && id(person?.user_id)).map(person => {
    const userId = id(person.user_id);
    return [userId, { userId, slug, broadcasterId, observedAt: new Date(observedAt),
      expiresAt: new Date(expiresAt), source: eventType, months }];
  })).values()];
}

function catalogEmotes(payload, { slug = '', subscribed = false, expectedChannelId = '' } = {}) {
  if (!Array.isArray(payload) || payload.length > 100) throw new Error('Unexpected Kick emote catalog.');
  const result = new Map();
  for (const group of payload) {
    if (!Array.isArray(group?.emotes)) continue;
    const global = group.id === 'Global' || group.id === 'Emoji';
    const channelId = id(group.id);
    if (!global && (!subscribed || !slug || !channelId || channelId !== expectedChannelId)) continue;
    for (const item of group.emotes) {
      const emoteId = id(item?.id);
      if (!emoteId || typeof item.name !== 'string' || !item.name.trim()) continue;
      if (global && (item.channel_id != null || item.subscribers_only !== false)) continue;
      if (!global && (id(item.channel_id) !== channelId || typeof item.subscribers_only !== 'boolean')) continue;
      const name = `kick_${emoteId}`;
      result.set(name, { name, code: `:${name}:`, provider: 'kick', providerEmoteId: emoteId,
        displayName: item.name.slice(0, 120), iconUrl: `https://files.kick.com/emotes/${emoteId}/fullsize`,
        count: 1, channelId: global ? '' : channelId, channelName: global ? 'Kick Global' : slug,
        source: 'kick-website', entitlement: global ? 'global' : 'subscription', default: false });
      if (result.size > 10000) throw new Error('Kick emote catalog is too large.');
    }
  }
  return [...result.values()];
}

async function readKickJson(fetchImpl, url) {
  const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Kick emote catalog is temporarily unavailable.');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('Kick emote catalog is too large.');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function readCatalog(fetchImpl, slug, channel = false) {
  if (!/^[a-z0-9_-]{1,25}$/.test(slug)) throw new Error('Invalid Kick channel.');
  return readKickJson(fetchImpl, `https://kick.com/${channel ? 'api/v2/channels' : 'emotes'}/${slug}`);
}

function createKickEmotes({ fetchImpl = fetch, publicKey = PUBLIC_KEY, now = Date.now } = {}) {
  const catalogs = new Map();
  function catalog(slug, channel = false) {
    const key = `${channel ? 'channel' : 'emotes'}:${slug}`;
    const cached = catalogs.get(key);
    if (cached && cached.expiresAt > now()) return cached.promise;
    // Coalesce concurrent refreshes; briefly cache failures without serving stale unlocks.
    if (catalogs.size >= 200) catalogs.delete(catalogs.keys().next().value);
    const entry = { expiresAt: now() + 5 * 60 * 1000 };
    entry.promise = readCatalog(fetchImpl, slug, channel).catch(error => { entry.expiresAt = now() + 30000; throw error; });
    catalogs.set(key, entry);
    return entry.promise;
  }

  async function load(identity, client) {
    const emotes = []; const errors = [];
    try { emotes.push(...catalogEmotes(await catalog('kick'))); }
    catch (_) { errors.push('Kick’s emote catalog is temporarily unavailable.'); }
    let channels = [];
    try {
      const result = await client.query(`SELECT channel_slug, broadcaster_user_id, expires_at FROM public.kick_emote_entitlements
        WHERE provider_user_id = $1 AND expires_at > now() ORDER BY observed_at DESC LIMIT 50`, [identity.providerUserId]);
      channels = result.rows;
    } catch (_) { errors.push('Kick subscription verification is not available yet. Global emotes are still usable.'); }
    // Batches bound requests even if an account has many subscriptions.
    for (let offset = 0; offset < channels.length; offset += 5) {
      await Promise.all(channels.slice(offset, offset + 5).map(async row => {
        try {
          // Website channel IDs differ from OAuth/broadcaster IDs. Bind both, and
          // fail closed if a slug has changed hands since subscription evidence.
          const channel = await catalog(row.channel_slug, true);
          if (id(channel?.user_id || channel?.user?.id) !== row.broadcaster_user_id) throw new Error('Channel owner changed');
          const payload = await catalog(row.channel_slug);
          if (new Date(row.expires_at).getTime() > now()) {
            emotes.push(...catalogEmotes(payload, { slug: row.channel_slug, subscribed: true, expectedChannelId: id(channel.id) }));
          }
        }
        catch (_) { errors.push('Some Kick channel emotes could not refresh.'); }
      }));
    }
    const unique = [...new Map(emotes.map(emote => [emote.name, emote])).values()];
    return { emotes: unique, state: errors.length ? 'degraded' : 'ready', ownedCount: unique.length,
      availableCount: unique.length, error: [...new Set(errors)].join(' ') || null,
      verification: channels.length ? 'verified_channels' : 'awaiting_channel_event' };
  }

  async function receive(headers, rawBody, client) {
    if (!verifyDelivery(headers, rawBody, publicKey, now())) return 401;
    if (headers['kick-event-version'] !== '1') return 204;
    let payload;
    try { payload = JSON.parse(rawBody.toString('utf8')); } catch (_) { return 400; }
    const evidence = subscriptionEvidence(headers['kick-event-type'], payload, now());
    for (const item of evidence) {
      // Only keep proof for an already linked identity; no chat bodies or unrelated viewers.
      // Strict event ordering makes duplicate delivery a no-op, including across instances.
      await client.query(`INSERT INTO public.kick_emote_entitlements
        (provider, provider_user_id, channel_slug, broadcaster_user_id, observed_at, expires_at, source, tenure_months)
        SELECT 'kick', ai.provider_user_id, $2, $3, $4, $5, $6, $7
        FROM public.auth_identities ai WHERE ai.provider = 'kick' AND ai.provider_user_id = $1
        ON CONFLICT (provider_user_id, channel_slug) DO UPDATE SET
          broadcaster_user_id = EXCLUDED.broadcaster_user_id,
          observed_at = EXCLUDED.observed_at,
          expires_at = CASE WHEN EXCLUDED.source = 'chat.message.sent'
            AND kick_emote_entitlements.broadcaster_user_id = EXCLUDED.broadcaster_user_id
            THEN GREATEST(kick_emote_entitlements.expires_at, EXCLUDED.expires_at) ELSE EXCLUDED.expires_at END,
          source = EXCLUDED.source, tenure_months = EXCLUDED.tenure_months
        WHERE kick_emote_entitlements.observed_at < EXCLUDED.observed_at`,
      [item.userId, item.slug, item.broadcasterId, item.observedAt, item.expiresAt, item.source, item.months]);
    }
    return 204;
  }
  return { load, receive };
}

module.exports = { createKickEmotes, verifyDelivery, subscriptionEvidence, catalogEmotes, readCatalog, BADGE_TTL_MS, EVENT_TYPES, PUBLIC_KEY };
