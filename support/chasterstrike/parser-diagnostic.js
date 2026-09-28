'use strict';
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
async function diagnoseParser(id,deps){
  if(!/^[a-f0-9-]{36}$/.test(id||''))return;
  const result=await deps.pool.query(`SELECT c.share_code_cipher,c.steam_id FROM chasterstrike_share_codes c
    JOIN chasterstrike_demo_logs l ON l.id=c.analysis_id WHERE l.id=$1 AND l.source_type='share_code' LIMIT 1`,[id]);
  if(!result.rows[0])return;
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'strike-parser-check-'));
  try{
    const file=path.join(dir,'match.dem');
    await deps.download(result.rows[0],file);
    const stats=await deps.analyze(file,result.rows[0].steam_id);
    console.info('[parser-check]',JSON.stringify({map:stats.mapName,mode:stats.gameMode,rank:stats.rank,evidence:stats.parserEvidence,won:stats.roundsWon,lost:stats.roundsLost}));
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
module.exports={diagnoseParser};
