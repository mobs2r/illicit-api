'use strict';
const { MODES } = require('./modes');
const { participants } = require('./workspace');
const RULES=Object.freeze({kick:'kickPenaltyEnabled',coop:'coopEnabled',bombs:'bombEnabled',hostages:'hostageEnabled',flashes:'flashesEnabled',freeze:'clutchFreeze',topfrag:'topFraggerEnabled',bottomfrag:'bottomFraggerEnabled',negativekd:'negativeKdPenaltyEnabled',streak:'lossStreakPenaltyEnabled',humiliation:'humiliationPenaltyEnabled',teamkills:'teamKillPenaltyEnabled',review:'manualApproval',leaderboard:'leaderboardEnabled'});
const PREFERENCES=['cards','private','performance'];
const USAGE=[
  ...PREFERENCES.map(key=>`• !${key} on/off`),
  'Rules (keyholder / Self-Lock):',
  ...Object.keys(RULES).map(key=>`• !${key} on/off`),
  '• !mode <mode> on/off',
  '• !task off|win[:target]|positive_kd[:target]|top_frag[:target]',
  '• !modes — enabled modes',
  '• !rules — current rules'
].join('\n');
function parseSetting(command){
  const toggle=/^(?:settings )?(cards|private|performance|kick|coop|bombs|hostages|flashes|freeze|topfrag|bottomfrag|negativekd|streak|humiliation|teamkills|review|leaderboard) (on|off)$/.exec(command);
  if(toggle)return {key:toggle[1],value:toggle[2]==='on'};
  const task=/^(?:settings )?task (off|win|positive_kd|top_frag)(?::([1-9]|10))?$/.exec(command);
  if(task)return {key:'task',value:task[1],target:Math.max(1,Number(task[2])||1)};
  const mode=/^mode (premier|competitive|wingman|rush) (on|off)$/.exec(command);
  return mode?{key:'mode',mode:mode[1],value:mode[2]==='on'}:null;
}
async function changeSetting(deps,source,steamId,setting){
  const {key,value,mode,target}=setting;
  if(PREFERENCES.includes(key)){
    await deps.changePreference(source,key,value,steamId);
    return `${key[0].toUpperCase()+key.slice(1)}: ${value?'on':'off'}. Saved.${key==='private'?' Names and rank '+(value?'are hidden from':'can appear on')+' your cards. Chaster-hidden time stays hidden.':''}`;
  }
  const who=participants(source);
  if(who.role!=='keyholder'&&!who.selfLock)throw Object.assign(new Error('Only your keyholder can change lock rules through the bot. Your card preferences are still yours to change.'),{statusCode:403});
  await deps.saveSettings(source,previous=>{
    if(previous.scoring!=='rank_v2')throw Object.assign(new Error('Save the current rules in the extension once before changing them through chat.'),{statusCode:409});
    if(key==='mode')return {...previous,enabledModes:MODES.filter(m=>m===mode?value:previous.enabledModes.includes(m))};
    if(key==='task')return {...previous,dailyTasks:value==='off'?[]:[{kind:value,target}],dailyTask:value==='off'?{kind:'none',target:0}:{kind:value,target}};
    return {...previous,[RULES[key]]:value};
  },steamId);
  if (key === 'task') return `Daily tasks: ${value === 'off' ? 'off' : `${value} ×${target}`}. Saved for future analyses. Existing results are unchanged.`;
  return `${key==='freeze'?'Automatic freeze':mode||key}: ${value?'on':'off'}. Saved for future analyses. Existing results are unchanged.`;
}
module.exports={RULES,USAGE,parseSetting,changeSetting};
