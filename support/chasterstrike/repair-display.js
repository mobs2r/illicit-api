'use strict';
function displayRepair(row,parsed){
  if(!row||row.map_name!==parsed.mapName||row.player_steam_id!==parsed.playerSteamId||parsed.parserEvidence?.version!==2)return null;
  const old=row.stats||{};
  if(old.parserEvidence?.version>=2&&old.rank&&old.result!=='unknown')return null;
  const patch={parserEvidence:parsed.parserEvidence};
  if(parsed.rank)patch.rank=parsed.rank;
  if(parsed.gameMode&&parsed.gameMode!=='unknown')patch.gameMode=parsed.gameMode;
  if(['win','loss','tie'].includes(parsed.result))Object.assign(patch,{result:parsed.result,roundsWon:parsed.roundsWon,roundsLost:parsed.roundsLost,rounds:parsed.rounds});
  return patch;
}
module.exports={displayRepair};
