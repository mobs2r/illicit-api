'use strict';
const labels={player_death:'eliminated',player_hurt:'damaged',player_blind:'flashed',bomb_planted:'planted',bomb_defused:'defused',hostage_rescued:'rescued',bomb_beginplant:'planting',bomb_begindefuse:'defusing',hostage_follows:'escorting',round_mvp:'MVP',player_disconnect:'disconnected'};
const clean=value=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,'').slice(0,80);
function recordedEvent(event,steamId,playerName=''){
  const kind=event.event_name;
  if(!labels[kind]||event.is_warmup_period===true)return null;
  const victim=String(event.user_steamid||event.userid_steamid||event.user_xuid||''),attacker=String(event.attacker_steamid||event.attacker_xuid||''),assister=String(event.assister_steamid||event.assister_xuid||'');
  const combat=['player_death','player_hurt','player_blind'].includes(kind);
  const ownActor=(combat?attacker:victim)===steamId,ownTarget=combat&&victim===steamId,ownAssist=kind==='player_death'&&assister===steamId;
  if(kind!=='player_death'&&!ownActor&&!ownTarget)return null;
  const aTeam=Number(event.attacker_team_num),vTeam=Number(event.user_team_num??event.userid_team_num);
  const relation=[2,3].includes(aTeam)&&[2,3].includes(vTeam)?aTeam===vTeam?'team':'enemy':'unknown';
  const blindDuration=Number(event.blind_duration);
  const effective=kind==='player_blind'&&Number.isFinite(blindDuration)&&blindDuration>=1&&victim!==attacker;
  let label=kind==='player_blind'?effective?(relation==='enemy'?'effective flash':relation==='team'?'team flash':'flash'):'flash':labels[kind];
  if(kind==='player_death'&&ownAssist)label+=' · your assist';
  if(kind==='player_death'&&(event.headshot===true||event.headshot===1))label+=' · headshot';
  if(kind==='player_hurt')label+=` · ${Math.max(0,Number(event.dmg_health)||0)} HP`;
  const assistName=kind==='player_death'?clean(event.assister_name??event.assister_user_name??event.assister??(ownAssist?playerName:'')):'';
  return {kind,label,tick:Math.max(0,Number(event.tick)||0),
    actor:clean(combat?event.attacker_name:event.user_name??event.userid_name)||'World',
    target:combat?clean(event.user_name??event.userid_name):'',weapon:combat?clean(event.weapon):'',assistName,
    ownActor,ownTarget,ownAssist,relation,effective,
    headshot:event.headshot===true||event.headshot===1,
    damage:kind==='player_hurt'?Math.max(0,Number(event.dmg_health)||0):0};
}
function eventSeconds(event,contract,rules,multiplier=1){
  let seconds=0;
  if(event.kind==='player_death'){
    if(event.ownTarget)seconds+=contract.deathTax*multiplier;
    if(event.ownActor&&!event.ownTarget)seconds-=contract.killCredit+(event.headshot?rules.headshot:0);
    if(event.ownAssist)seconds-=contract.killCredit*contract.assistFraction;
  }
  if(event.kind==='round_mvp'&&event.ownActor)seconds+=rules.mvp;
  if(contract.scoring==='rank_v2'&&event.ownActor){
    if(contract.bombEnabled&&event.kind==='bomb_planted')seconds-=60;
    if(contract.bombEnabled&&event.kind==='bomb_defused')seconds-=90;
    if(contract.hostageEnabled&&event.kind==='hostage_rescued')seconds-=90;
    if(contract.flashesEnabled&&event.kind==='player_blind'&&event.effective){
      if(event.relation==='enemy')seconds-=10;
      if(event.relation==='team')seconds+=20*multiplier;
    }
  }
  return Math.round(seconds);
}
function objectiveSeconds(counts,contract,multiplier){
  if(contract.scoring!=='rank_v2')return 0;
  const count=key=>Math.max(0,Math.min(100000,Number(counts?.[key])||0));
  return -(contract.bombEnabled?count('plants')*60+count('defuses')*90:0)
    -(contract.hostageEnabled?count('rescues')*90:0)
    +(contract.flashesEnabled?count('teamFlashes')*Math.round(20*multiplier)-count('enemyFlashes')*10:0);
}
module.exports={recordedEvent,eventSeconds,objectiveSeconds};
