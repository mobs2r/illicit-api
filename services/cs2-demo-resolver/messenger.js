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
    this.friendAttempts = new Map();
    this.friendJobs = new Map();
    this.accepting = false;
    this.outgoingFriends = new Map();
    this.outgoingTimes = [];
    this.profile = {};
    this.profileCheckedAt = 0;
    this.profileRequest = null;
    this.friendsLoaded = false;
  }
  health() {
    return { online: this.resolver.steamOnline === true && this.resolver.steam?.steamID?.getSteamID64() === BOT_STEAM_ID, autoAccept: true };
  }
  trackProfile() {
    const steam = this.resolver.steam;
    if (!steam || this.profileSteam === steam) return;
    this.profileSteam = steam;
    steam.on('friendsList', () => { this.friendsLoaded = true; });
    const reset = () => { this.friendsLoaded = false; this.profileCheckedAt = 0; };
    steam.on('disconnected', reset);
    steam.on('error', reset);
    steam.on('loggedOn', () => { reset(); void this.refreshProfile(); });
  }
  async refreshProfile(force = false) {
    if (!this.health().online) return;
    if (this.profileRequest) return this.profileRequest;
    // Explicit checks bypass the normal cache, with a short global cooldown
    // so multiple extension visitors cannot flood Steam with profile queries.
    if (Date.now() - this.profileCheckedAt < (force ? 5000 : 300000)) return;
    const steam = this.resolver.steam;
    this.profileCheckedAt = Date.now();
    this.profileRequest = (async () => {
      const [levels, personas] = await Promise.allSettled([
        Promise.resolve().then(() => steam.getSteamLevels([BOT_STEAM_ID])),
        Promise.resolve().then(() => steam.getPersonas([BOT_STEAM_ID]))
      ]);
      if (!this.health().online || this.resolver.steam !== steam) return;
      const level = levels.status === 'fulfilled' ? levels.value?.users?.[BOT_STEAM_ID] : null;
      this.profile.level = Number.isInteger(level) && level >= 0 ? level : null;
      const persona = personas.status === 'fulfilled' ? personas.value?.personas?.[BOT_STEAM_ID] : steam.users?.[BOT_STEAM_ID];
      if (persona?.avatar_url_full) this.profile.avatarUrl = persona.avatar_url_full;
      if (this.profile.level === null || !this.profile.avatarUrl) this.profileCheckedAt = Date.now() - 240000;
    })().finally(() => { this.profileRequest = null; });
    return this.profileRequest;
  }
  async readBotProfile(force = false) {
    await this.refreshProfile(force);
    return this.botHealth();
  }
  botHealth() {
    const health = this.health();
    void this.refreshProfile();
    return {...health, avatarUrl:this.profile.avatarUrl || null,
      level:health.online ? this.profile.level ?? null : null,
      friendCount:health.online && this.friendsLoaded
        ? Object.values(this.resolver.steam.myFriends || {}).filter(relationship => relationship === 3).length : null};
  }
  async acceptFriend(steamId) {
    if (!steamIdValid(steamId) || !this.health().online || this.resolver.steam.myFriends?.[steamId] !== 2) return;
    if (this.friendJobs.has(steamId)) return this.friendJobs.get(steamId);
    const now=Date.now();
    for(const [id,time] of this.friendAttempts)if(now-time>60000)this.friendAttempts.delete(id);
    if(this.friendAttempts.has(steamId)||this.friendAttempts.size>=100)return;
    this.friendAttempts.set(steamId,now);
    const job=Promise.resolve().then(()=>this.resolver.steam.addFriend(steamId)).catch(()=>{}).finally(()=>this.friendJobs.delete(steamId));
    this.friendJobs.set(steamId,job);return job;
  }
  async maintainFriends() {
    if(this.accepting||!this.health().online)return;
    this.accepting=true;
    try {
      const pending=Object.entries(this.resolver.steam.myFriends||{}).filter(([id,relationship])=>relationship===2&&steamIdValid(id)&&(!this.friendAttempts.has(id)||Date.now()-this.friendAttempts.get(id)>60000)).slice(0,3);
      for(const [id] of pending)await this.acceptFriend(id);
    } finally {this.accepting=false;}
  }
  async status(steamId, accept = false) {
    if (!steamIdValid(steamId) || steamId === BOT_STEAM_ID) return { status: 'invalid' };
    const steam = this.resolver.steam;
    if (!steam?.steamID || !this.resolver.steamOnline) return { status: 'offline' };
    if (steam.steamID.getSteamID64() !== BOT_STEAM_ID) return { status: 'unavailable' };
    if (steam.myFriends?.[steamId] === 2 && accept) {
      await this.acceptFriend(steamId);
    }
    return { status: steam.myFriends?.[steamId] === 3 ? 'ready' : 'add_friend' };
  }
  async requestFriend(steamId) {
    if (!steamIdValid(steamId) || steamId===BOT_STEAM_ID)return {status:'blocked'};
    if (!this.health().online)return {status:'offline',retryable:true};
    const relationship=this.resolver.steam.myFriends?.[steamId]||0;
    if(relationship===3)return {status:'ready'};
    if(relationship===4)return {status:'sent'};
    if(![0,2].includes(relationship))return {status:'blocked'};
    if(relationship===2){await this.acceptFriend(steamId);return {status:this.resolver.steam.myFriends?.[steamId]===3?'ready':'unknown'};}
    if(this.outgoingFriends.has(steamId))return this.outgoingFriends.get(steamId);
    const now=Date.now();
    this.outgoingTimes=this.outgoingTimes.filter(time=>now-time<60000);
    if(this.outgoingTimes.length>=3)return {status:'rate_limited',retryable:true};
    if(this.outgoingFriends.size>=10000)return {status:'busy',retryable:true};
    this.outgoingTimes.push(now);
    const job=Promise.resolve().then(()=>this.resolver.steam.addFriend(steamId))
      .then(()=>({status:this.resolver.steam.myFriends?.[steamId]===3?'ready':'sent'}))
      .catch(()=>({status:'unknown'}));
    this.outgoingFriends.set(steamId,job);
    return job;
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
