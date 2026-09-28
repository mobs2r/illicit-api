'use strict';
const crypto = require('node:crypto');
const { validCard, sendCard } = require('./card-message');
const BOT_STEAM_ID = '76561198068524670';
const steamIdValid = value => /^7656119\d{10}$/.test(String(value || ''));

class SteamMessenger {
  constructor(resolver) {
    this.resolver = resolver;
    this.deliveries = new Map();
    this.lastSent = new Map();
  }
  async status(steamId, accept = false) {
    if (!steamIdValid(steamId) || steamId === BOT_STEAM_ID) return { status: 'invalid' };
    const steam = this.resolver.steam;
    if (!steam?.steamID || !this.resolver.steamOnline) return { status: 'offline' };
    if (steam.steamID.getSteamID64() !== BOT_STEAM_ID) return { status: 'unavailable' };
    if (steam.myFriends?.[steamId] === 2 && accept) {
      try { await steam.addFriend(steamId); } catch { return { status: 'add_friend' }; }
    }
    return { status: steam.myFriends?.[steamId] === 3 ? 'ready' : 'add_friend' };
  }
  async send({ id, steamId, message, imageUrl }) {
    if (!/^[a-f0-9-]{36}$/.test(String(id || '')) || !steamIdValid(steamId)
      || (imageUrl !== undefined ? !validCard(imageUrl) || message !== undefined : typeof message !== 'string' || !message.trim() || message.length > 1500 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(message))) {
      return { status: 'rejected' };
    }
    const fingerprint = crypto.createHash('sha256').update(`${steamId}\n${imageUrl || message}`).digest('hex');
    const previous = this.deliveries.get(id);
    if (previous) return previous.fingerprint === fingerprint ? previous.result : { status: 'rejected' };
    const connection = await this.status(steamId, true);
    if (connection.status !== 'ready') return { status: connection.status, retryable: ['offline','add_friend','unavailable'].includes(connection.status) };
    const now = Date.now();
    if (now - (this.lastSent.get(steamId) || 0) < 30000) return { status: 'rate_limited', retryable: true };
    for (const [key, value] of this.deliveries) if (now - value.createdAt > 86400000) this.deliveries.delete(key);
    for (const [key, value] of this.lastSent) if (now - value > 60000) this.lastSent.delete(key);
    if (this.deliveries.size >= 10000) return { status: 'busy', retryable: true };
    if (this.deliveries.has(id)) return this.deliveries.get(id).result;
    const receipt = { fingerprint, createdAt: now, result: { status: 'unknown' } };
    this.deliveries.set(id, receipt);
    this.lastSent.set(steamId, now);
    try {
      if(imageUrl){
        const result=await sendCard(this.resolver.steam,steamId,imageUrl);
        receipt.result={status:result.sent?'sent':'unknown',image:result.image};
      }else{
        await this.resolver.steam.chat.sendFriendMessage(steamId, message, { containsBbCode: false });
        receipt.result = { status: 'sent' };
      }
    } catch (error) {
      if (imageUrl && error.beforeDelivery === true) {
        receipt.result = { status: 'unavailable', retryable: true };
        this.deliveries.delete(id);
        if (this.lastSent.get(steamId) === now) this.lastSent.delete(steamId);
      } else receipt.result = { status: 'unknown' };
    }
    return receipt.result;
  }
}
module.exports = { SteamMessenger, BOT_STEAM_ID };
