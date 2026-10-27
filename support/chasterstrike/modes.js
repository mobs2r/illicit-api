'use strict';
const MODES = Object.freeze(['premier','competitive','wingman','rush','casual','retakes','armsrace','deathmatch']);
const DEFAULT_MODES = Object.freeze(['premier','competitive','wingman','rush']);
function demoMode(header, events, rank, liveRows=[]) {
  const vars = {};
  for(const event of events){const name=event.cvarname??event.name;if(event.event_name==='server_cvar'&&['game_type','game_mode'].includes(name))vars[name]=String(event.cvarvalue??event.value);}
  const mode=vars.game_mode ?? header.game_mode;
  // RUSH servers send game_mode 6 but leave game_type at its default of 0.
  const type=vars.game_type ?? header.game_type ?? (String(mode)==='6'?'0':undefined);
  const pair=`${type}:${mode}`;
  if(pair==='0:4')return 'unknown';
  const explicit=({'0:0':'casual','0:1':'competitive','0:2':'wingman','0:3':'competitive','0:5':'retakes','0:6':'rush','1:0':'armsrace','1:2':'deathmatch'})[pair];
  if(explicit==='competitive'&&rank?.mode==='premier')return 'premier';
  if(explicit)return explicit;
  if(MODES.includes(header.gameMode))return header.gameMode;
  if(MODES.includes(header.game_mode))return header.game_mode;
  const queued=new Set(liveRows.filter(row=>row.is_matchmaking===true&&row.is_valve_dedicated_server===true&&Number.isInteger(row.match_making_mode)).map(row=>row.match_making_mode));
  if(queued.size===1){const mode=[...queued][0];if(mode===6)return 'rush';if(mode===5)return 'retakes';}
  return rank?.mode || 'unknown';
}
module.exports={MODES,DEFAULT_MODES,demoMode};
