'use strict';
const {BOT_STEAM_ID}=require('./messenger');
// Verified from https://steamcommunity.com/id/cs2mvp/?xml=1. Never accept a recipient from chat.
const FEEDBACK_STEAM_ID='76561199615027621';
const MAX_FEEDBACK=800;
const cleanText=value=>String(value||'').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim();
class SteamFeedback {
  constructor(resolver,messenger,now=Date.now){
    this.resolver=resolver;this.messenger=messenger;this.now=now;
    this.recent=new Map();this.global=[];this.lastPrepare=0;
  }
  ready(){return this.resolver.steamOnline===true&&this.resolver.steam?.steamID?.getSteamID64()===BOT_STEAM_ID
    &&this.resolver.steam.myFriends?.[FEEDBACK_STEAM_ID]===3;}
  async prepare(){
    const now=this.now();if(this.ready()||now-this.lastPrepare<60000)return;
    this.lastPrepare=now;
    await this.messenger.requestFriend(FEEDBACK_STEAM_ID);
  }
  async replyFor(job){
    if(job.feedbackReply)return job.feedbackReply;
    const text=cleanText(job.feedbackText);
    if(!text||text.length>MAX_FEEDBACK)return `Use !feedback <message> (1–${MAX_FEEDBACK} characters). Sent to the devs with your Steam profile.`;
    const steam=this.resolver.steam;
    if(!/^7656119\d{10}$/.test(job.steamId||'')||steam?.myFriends?.[job.steamId]!==3)return 'Feedback unavailable. Add the bot first.';
    if(!this.ready())return 'Feedback is temporarily unavailable. Please try again later.';
    const now=this.now();
    for(const [id,times] of this.recent){const keep=times.filter(t=>now-t<86400000);if(keep.length)this.recent.set(id,keep);else this.recent.delete(id);}
    const recent=this.recent.get(job.steamId)||[];
    this.global=this.global.filter(t=>now-t<600000);
    if(recent.length>=5||recent.some(t=>now-t<300000))return 'Please wait before sending more feedback (5 minutes between messages; 5 per day).';
    if(this.global.length>=25||this.recent.size>=10000)return 'Feedback is busy. Please try again later.';
    this.recent.set(job.steamId,[...recent,now]);this.global.push(now);
    // Mark before the remote call: a timeout must not forward the same message twice.
    job.feedbackReply='Feedback delivery could not be confirmed.';
    try{
      await steam.chat.sendFriendMessage(FEEDBACK_STEAM_ID,
        `Feedback from https://steamcommunity.com/profiles/${job.steamId}\n\n${text}`,{containsBbCode:false});
      job.feedbackReply='Feedback sent to the devs. Thank you!';
    }catch{}
    return job.feedbackReply;
  }
}
module.exports={SteamFeedback,FEEDBACK_STEAM_ID,MAX_FEEDBACK};
