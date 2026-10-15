'use strict';
const SCOPES = 'users.read tweet.read tweet.write dm.read dm.write media.write offline.access';
const BOT = 'ChasterStrike';
const id = value => typeof value === 'string' && /^\d{1,25}$/.test(value);
const problem = (reason, retryable = false) => Object.assign(new Error('Xwitter connection unavailable.'), { reason, retryable });

// Fixed destinations only. Provider bodies/tokens are never included in errors.
async function xRequest(path, token, body, fetchImpl = fetch) {
  if (!/^\/(?:users\/me|media\/upload|tweets|dm_conversations\/with\/\d{1,25}\/messages)$/.test(path)) throw problem('invalid_request');
  let response;
  try { response = await fetchImpl('https://api.x.com/2' + path, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body === undefined ? {} : {'Content-Type':'application/json'}) },
    ...(body === undefined ? {} : {body:JSON.stringify(body)})
  }); } catch { throw problem('connection_error', true); }
  if (!response.ok) {
    await response.body?.cancel();
    throw problem(({401:'authorization_required',402:'api_access_required',403:'permission_denied',429:'rate_limited'})[response.status] || 'provider_error', response.status === 429 || response.status >= 500);
  }
  const chunks=[]; let size=0;
  try{for await (const part of response.body) { size+=part.length; if(size>262144)throw problem('invalid_response'); chunks.push(part); }}catch(error){throw error.reason?error:problem('connection_error',true);}
  try { const result=JSON.parse(Buffer.concat(chunks).toString()); if(result.errors?.length)throw Error(); return result; }
  catch { throw problem('invalid_response'); }
}

function createXClient({pool, encrypt, decrypt, clientId, clientSecret, callbackUrl, fetchImpl=fetch, now=Date.now}) {
  let refreshing;
  const configured=Boolean(clientId&&clientSecret&&callbackUrl);
  async function read(){const row=(await pool.query("SELECT grant_cipher FROM chasterstrike_x_bot WHERE bot='ChasterStrike'")).rows[0];return row?{...JSON.parse(decrypt(row.grant_cipher)),cipher:row.grant_cipher}:null;}
  async function save(grant){await pool.query("INSERT INTO chasterstrike_x_bot(bot,grant_cipher) VALUES('ChasterStrike',$1) ON CONFLICT(bot) DO UPDATE SET grant_cipher=EXCLUDED.grant_cipher,updated_at=NOW()",[encrypt(JSON.stringify(grant))]);}
  async function identity(accessToken){const data=(await xRequest('/users/me',accessToken,undefined,fetchImpl)).data;if(!id(data?.id)||data.username?.toLowerCase()!==BOT.toLowerCase())throw problem('wrong_bot_account');return data.id;}
  function grantFor(data,previous){
    const scopes=String(data.scope||previous?.scopes||'').split(/\s+/);
    const refreshToken=data.refresh_token||previous?.refreshToken;
    if(!SCOPES.split(' ').every(s=>scopes.includes(s))||typeof data.access_token!=='string'||!data.access_token||data.access_token.length>16384||typeof refreshToken!=='string'||!refreshToken||refreshToken.length>16384||!Number.isFinite(Number(data.expires_in))||Number(data.expires_in)<=0)throw problem('permissions_required');
    return {accessToken:data.access_token,refreshToken,scopes:scopes.join(' '),expiresAt:now()+Math.min(Number(data.expires_in),86400)*1000,botId:previous?.botId};
  }
  async function exchange(parameters){
    let response;
    try {response=await fetchImpl('https://api.x.com/2/oauth2/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{Authorization:'Basic '+Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(parameters)});}catch{throw problem('connection_error');}
    if(!response.ok){await response.body?.cancel();throw problem('authorization_required');}
    // Token replies are never logged or returned to a browser.
    const text=await response.text();if(text.length>32768)throw problem('invalid_response');
    try{return JSON.parse(text);}catch{throw problem('invalid_response');}
  }
  async function connect(code,verifier){
    const data=await exchange({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:callbackUrl});
    const grant=grantFor(data);grant.botId=await identity(grant.accessToken);await save(grant);
  }
  async function credentials(){
    if(!configured)throw problem('not_configured');
    let grant=await read();if(!grant)throw problem('not_connected');
    if(grant.expiresAt<=now()+60000){
      if(!refreshing)refreshing=(async()=>{
        const original=grant,next=grantFor(await exchange({grant_type:'refresh_token',refresh_token:grant.refreshToken}),grant);
        next.botId=await identity(next.accessToken);
        if(next.botId!==original.botId)throw problem('wrong_bot_account');
        // CAS: refreshing cannot resurrect a disconnected/replaced grant.
        const saved=await pool.query("UPDATE chasterstrike_x_bot SET grant_cipher=$1,updated_at=NOW() WHERE bot='ChasterStrike' AND grant_cipher=$2 RETURNING bot",[encrypt(JSON.stringify(next)),original.cipher]);
        if(!saved.rows.length)throw problem('consent_changed');return next;
      })().finally(()=>{refreshing=null;});
      return refreshing;
    }
    return grant;
  }
  async function status(){try{return {configured,connected:configured&&Boolean(await read()),handle:BOT};}catch{return {configured,connected:false,handle:BOT};}}
  async function prepare(channel,recipient,image,text){
    if(!['dm','public'].includes(channel)||channel==='dm'&&!id(recipient)||!Buffer.isBuffer(image)||image.length>4000000)throw problem('invalid_request');
    const grant=await credentials();if(await identity(grant.accessToken)!==grant.botId)throw problem('wrong_bot_account');
    const media=await xRequest('/media/upload',grant.accessToken,{media:image.toString('base64'),media_category:channel==='dm'?'dm_image':'tweet_image',media_type:'image/png'},fetchImpl);
    const mediaId=media.data?.id;if(!id(mediaId)||media.data?.processing_info&&media.data.processing_info.state!=='succeeded')throw problem('media_unavailable',true);
    return async()=>{
      const current=await read();if(!current||current.botId!==grant.botId||current.accessToken!==grant.accessToken)throw problem('consent_changed');
      const result=await xRequest(channel==='dm'?`/dm_conversations/with/${recipient}/messages`:'/tweets',grant.accessToken,
        channel==='dm'?{text,attachments:[{media_id:mediaId}]}:{text,media:{media_ids:[mediaId]},possibly_sensitive:true},fetchImpl);
      const sent=channel==='dm'?result.data?.dm_event_id:result.data?.id;if(!id(sent))throw problem('unconfirmed');return sent;
    };
  }
  return {configured,connect,status,prepare,disconnect:()=>pool.query("DELETE FROM chasterstrike_x_bot WHERE bot='ChasterStrike'")};
}
module.exports={createXClient,xRequest,SCOPES,BOT,id,problem};
