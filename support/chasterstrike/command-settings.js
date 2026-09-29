'use strict';
const { MODES } = require('./modes');
const { participants } = require('./workspace');
const RULES=Object.freeze({kick:'kickPenaltyEnabled',coop:'coopEnabled',bombs:'bombEnabled',hostages:'hostageEnabled',flashes:'flashesEnabled',freeze:'clutchFreeze',review:'manualApproval',leaderboard:'leaderboardEnabled'});
const PREFERENCES=['cards','private','performance'];
const USAGE='!cards on/off · !private on/off · !performance on/off\n!kick on/off · !coop on/off · !bombs on/off · !hostages on/off · !flashes on/off · !freeze on/off · !review on/off · !leaderboard on/off\n!mode <mode> on/off · !modes · !rules';
function parseSetting(command){
  const toggle=/^(?:settings )?(cards|private|performance|kick|coop|bombs|hostages|flashes|freeze|review|leaderboard) (on|off)$/.exec(command);
  if(toggle)return {key:toggle[1],value:toggle[2]==='on'};
  const mode=/^mode (premier|competitive|wingman|rush|retakes|armsrace) (on|off)$/.exec(command);
  return mode?{key:'mode',mode:mode[1],value:mode[2]==='on'}:null;
}
async function changeSetting(deps,source,steamId,setting){
  const {key,value,mode}=setting;
  if(PREFERENCES.includes(key)){
    await deps.changePreference(source,key,value,steamId);
    return `${key[0].toUpperCase()+key.slice(1)}: ${value?'on':'off'}. Saved.${key==='private'?' Names and rank '+(value?'are hidden from':'can appear on')+' your cards. Chaster-hidden time stays hidden.':''}`;
  }
  const who=participants(source);
  if(who.role!=='keyholder'&&!who.selfLock)throw Object.assign(new Error('Only your keyholder can change lock rules through the bot. Your card preferences are still yours to change.'),{statusCode:403});
  await deps.saveSettings(source,previous=>{
    if(previous.scoring!=='rank_v2')throw Object.assign(new Error('Save the current rules in the extension once before changing them through chat.'),{statusCode:409});
    if(key==='mode')return {...previous,enabledModes:MODES.filter(m=>m===mode?value:previous.enabledModes.includes(m))};
    return {...previous,[RULES[key]]:value};
  },steamId);
  return `${key==='freeze'?'Automatic freeze':mode||key}: ${value?'on':'off'}. Saved for future analyses. Existing results are unchanged.`;
}
module.exports={RULES,USAGE,parseSetting,changeSetting};
