'use strict';
const crypto = require('node:crypto');
const { BOT_STEAM_ID } = require('./messenger');
const { validCard, sendCard } = require('./card-message');
class SteamCommands {
  constructor(resolver, now = Date.now, feedback = null) {
    this.resolver = resolver;
    this.now = now;
    this.jobs = new Map();
    this.seen = new Map();
    this.limits = new Map();
    this.attached = null;
    this.lastPoll = 0;
    this.feedback = feedback;
    this.maintaining = false;
  }
  attach() {
    const chat = this.resolver.steam?.chat;
    if (!chat || this.attached === chat) return;
    this.attached = chat;
    chat.on('friendMessage', event => this.receive(event));
  }
  receive(event) {
    const now = this.now(), steam = this.resolver.steam;
    const steamId = event?.steamid_friend?.getSteamID64?.();
    const timestamp = event?.server_timestamp?.getTime?.();
    if (!this.resolver.steamOnline || steam?.steamID?.getSteamID64() !== BOT_STEAM_ID
      || !/^7656119\d{10}$/.test(steamId || '') || steamId === BOT_STEAM_ID || steam.myFriends?.[steamId] !== 3
      || event.local_echo || event.chat_entry_type !== 1 || typeof event.message !== 'string'
      || event.message.length > (/^\s*!feedback(?:\s|$)/i.test(event.message)?1024:100) || !event.message.trim().startsWith('!')
      || !Number.isFinite(timestamp) || now - timestamp > 300000 || timestamp > now + 30000
      || !Number.isInteger(event.ordinal) || event.ordinal < 0) return;
    this.prune();
    const key = `${steamId}:${timestamp}:${event.ordinal}`;
    if (this.seen.has(key) || this.seen.size >= 10000 || this.jobs.size >= 1000) return;
    const recent = (this.limits.get(steamId) || []).filter(t => now - t < 60000);
    if (recent.length >= 6) return;
    this.limits.set(steamId, [...recent, now]);
    this.seen.set(key, now);
    const feedback=/^\s*!feedback(?:\s+([\s\S]*))?$/i.exec(event.message);
    if(feedback){
      const id=crypto.randomUUID();
      this.jobs.set(id,{id,steamId,command:'feedback',feedbackText:feedback[1]||'',createdAt:now,leaseUntil:0,state:'queued',timestamp});
      return;
    }
    const input = event.message.trim().toLowerCase();
    const match = /^!match\s+([1-5])$/.exec(input);
    const pet = /^!(?:last|card)\s+([a-z0-9_.-]{1,80})$/.exec(input);
    const name = /^!(status|last|help|queue|matches|rank|stats|result|settings|links|ping|card|history|commands|modes|rules)$/.exec(input)?.[1];
    const setting=/^!(?:settings\s+)?(cards|private|performance|kick|coop|bombs|hostages|flashes|freeze|review|leaderboard)\s+(on|off)$/.exec(input);
    const mode=/^!mode\s+(premier|competitive|wingman)\s+(on|off)$/.exec(input);
    const command = pet?`last ${pet[1]}`:setting?`${setting[1]} ${setting[2]}`:mode?`mode ${mode[1]} ${mode[2]}`:match ? `match ${match[1]}` : ({card:'last',history:'matches',commands:'help'})[name] || name || 'help';
    const id = crypto.randomUUID();
    this.jobs.set(id, { id, steamId, command, createdAt: now, leaseUntil: 0, state: 'queued', timestamp });
  }
  prune() {
    const now = this.now();
    for (const [id, job] of this.jobs) if (now - job.createdAt > 300000) this.jobs.delete(id);
    for (const [key, time] of this.seen) if (now - time > 600000) this.seen.delete(key);
    for (const [id, times] of this.limits) if (now - times.at(-1) > 60000) this.limits.delete(id);
  }
  poll() {
    this.lastPoll = this.now();
    this.prune();
    const commands = [];
    for (const job of this.jobs.values()) {
      if (job.command === 'feedback' || job.state !== 'queued' || job.leaseUntil > this.now()) continue;
      job.leaseUntil = this.now() + 60000;
      commands.push({ id: job.id, steamId: job.steamId, command: job.command });
      if (commands.length === 10) break;
    }
    return { commands, resolverReady: this.resolver.ready === true };
  }
  health() {
    return {
      commandsReady: Boolean(this.attached && this.attached === this.resolver.steam?.chat && this.resolver.steamOnline
        && this.resolver.steam?.steamID?.getSteamID64() === BOT_STEAM_ID),
      commandWorkerReady: this.lastPoll > 0 && this.now() - this.lastPoll < 30000,
      feedbackReady: this.feedback?.ready() === true
    };
  }
  async reply({ id, message, imageUrl }) {
    const job = this.jobs.get(id);
    if (!job || this.now() - job.createdAt > 300000 || (imageUrl !== undefined ? !validCard(imageUrl) || message !== undefined : typeof message !== 'string' || !message.trim()
      || message.length > 1500 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(message))) return { status: 'rejected' };
    if (job.state !== 'queued') return { status: job.state };
    const steam = this.resolver.steam;
    if (!this.resolver.steamOnline || steam?.steamID?.getSteamID64() !== BOT_STEAM_ID) return { status: 'offline' };
    if (steam.myFriends?.[job.steamId] !== 3) { job.state = 'cancelled'; return { status: job.state }; }
    job.state = 'unknown';
    try {
      if(imageUrl){const result=await sendCard(steam,job.steamId,imageUrl);job.state=result.sent?'sent':'unknown';}
      else {await steam.chat.sendFriendMessage(job.steamId, message, { containsBbCode: false });job.state = 'sent';}
      try { steam.chat.ackFriendMessage(job.steamId, new Date(job.timestamp)); } catch {}
    } catch (error) {
      if (imageUrl && error.beforeDelivery === true && this.resolver.steamOnline && steam.myFriends?.[job.steamId] === 3) {
        try { await steam.chat.sendFriendMessage(job.steamId, 'The playercard could not upload. Please try the command again shortly.', { containsBbCode: false }); } catch {}
      }
    }
    return { status: job.state };
  }
  async maintain() {
    if(this.maintaining)return;
    this.maintaining=true;
    try{
      this.prune();
      await this.feedback?.prepare().catch(()=>{});
      for (const job of this.jobs.values()) {
        if(job.command==='feedback'&&job.state==='queued'){
          job.feedbackReply ||= this.feedback?await this.feedback.replyFor(job):'Feedback is temporarily unavailable.';
          await this.reply({id:job.id,message:job.feedbackReply});
        }else if (job.state === 'queued' && this.now() - job.createdAt > 120000) {
          await this.reply({ id: job.id, message: 'The report service is temporarily unavailable. Please retry your command shortly.' });
        }
      }
    }finally{this.maintaining=false;}
  }
}
module.exports = { SteamCommands };
