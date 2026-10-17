'use strict';
const SCOPES = 'users.read tweet.read tweet.write dm.read dm.write media.write offline.access';
const BOT = 'ChasterStrike';
const id = value => typeof value === 'string' && /^\d{1,25}$/.test(value);
const problem = (reason, retryable = false) => Object.assign(new Error('Xwitter connection unavailable.'), { reason, retryable });
// A post that contains a URL is billed much higher than a plain post.
function publicPostText(value) {
  return String(value || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\bwww\.\S+/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Fixed destinations only. Provider bodies/tokens are never included in errors.
async function xRequest(path, token, body, fetchImpl = fetch) {
  const split = path.indexOf('?');
  const pathname = split < 0 ? path : path.slice(0, split);
  const search = split < 0 ? '' : path.slice(split + 1);
  if (!/^\/(?:users\/me|media\/upload|tweets|dm_events|users\/\d{1,25}\/mentions|dm_conversations\/with\/\d{1,25}\/messages)$/.test(pathname)) throw problem('invalid_request');
  if (search && !/^\/(?:dm_events|users\/\d{1,25}\/mentions)$/.test(pathname)) throw problem('invalid_request');
  if (search.length > 1200 || (search && !/^[A-Za-z0-9._%=&-]+$/.test(search))) throw problem('invalid_request');
  let response;
  try { response = await fetchImpl('https://api.x.com/2' + pathname + (search ? '?' + search : ''), {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body === undefined ? {} : {'Content-Type':'application/json'}) },
    ...(body === undefined ? {} : {body:JSON.stringify(body)})
  }); } catch { throw problem('connection_error', true); }
  if (!response.ok) {
    await response.body?.cancel();
    const reason = ({401:'authorization_required',402:'api_access_required',403:'permission_denied',429:'rate_limited'})[response.status] || 'provider_error';
    throw Object.assign(problem(reason, response.status === 429 || response.status >= 500), { status: response.status });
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
    const postText=channel==='public'?publicPostText(text):String(text||'');
    if(channel==='public'&&!postText)throw problem('invalid_request');
    const grant=await credentials();if(await identity(grant.accessToken)!==grant.botId)throw problem('wrong_bot_account');
    const media=await xRequest('/media/upload',grant.accessToken,{media:image.toString('base64'),media_category:channel==='dm'?'dm_image':'tweet_image',media_type:'image/png'},fetchImpl);
    const mediaId=media.data?.id;if(!id(mediaId)||media.data?.processing_info&&media.data.processing_info.state!=='succeeded')throw problem('media_unavailable',true);
    return async()=>{
      const current=await read();if(!current||current.botId!==grant.botId||current.accessToken!==grant.accessToken)throw problem('consent_changed');
      const result=await xRequest(channel==='dm'?`/dm_conversations/with/${recipient}/messages`:'/tweets',grant.accessToken,
        channel==='dm'?{text,attachments:[{media_id:mediaId}]}:{text:postText,media:{media_ids:[mediaId]},possibly_sensitive:true},fetchImpl);
      const sent=channel==='dm'?result.data?.dm_event_id:result.data?.id;if(!id(sent))throw problem('unconfirmed');return sent;
    };
  }
  async function readInbox(kind, sinceId, pageToken, maxResults) {
    if (sinceId && !id(sinceId)) throw problem('invalid_request');
    if (pageToken && !/^[A-Za-z0-9._-]{1,200}$/.test(pageToken)) throw problem('invalid_request');
    if (kind !== 'mention' && kind !== 'dm') throw problem('invalid_request');
    const grant = await credentials();
    if (!id(grant.botId)) throw problem('not_connected');
    const min = kind === 'mention' ? 5 : 1;
    const requested = Number.isFinite(Number(maxResults)) ? Math.floor(Number(maxResults)) : min;
    const params = new URLSearchParams({ max_results: String(Math.min(100, Math.max(min, requested))) });
    if (sinceId) params.set('since_id', sinceId);
    if (pageToken) params.set('pagination_token', pageToken);
    if (kind === 'mention') {
      params.set('tweet.fields', 'author_id,created_at,conversation_id');
      return { ...(await xRequest(`/users/${grant.botId}/mentions?${params}`, grant.accessToken, undefined, fetchImpl)), botId: grant.botId };
    }
    params.set('event_types', 'MessageCreate');
    params.set('dm_event.fields', 'id,text,sender_id,created_at,event_type');
    return { ...(await xRequest(`/dm_events?${params}`, grant.accessToken, undefined, fetchImpl)), botId: grant.botId };
  }
  async function sendText(channel, recipient, text, replyTo) {
    const clean = String(text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
    const post = channel === 'dm' ? clean : publicPostText(clean);
    if (channel === 'dm') {
      if (!id(recipient) || !post || post.length > 10000) throw problem('invalid_request');
    } else if (channel !== 'reply' || !id(replyTo) || !post || post.length > 280) throw problem('invalid_request');
    const grant = await credentials();
    if (channel === 'dm') {
      const result = await xRequest(`/dm_conversations/with/${recipient}/messages`, grant.accessToken, { text: post }, fetchImpl);
      const sent = result.data?.dm_event_id;
      if (!id(sent)) throw problem('unconfirmed');
      return sent;
    }
    const result = await xRequest('/tweets', grant.accessToken, { text: post, reply: { in_reply_to_tweet_id: replyTo } }, fetchImpl);
    const sent = result.data?.id;
    if (!id(sent)) throw problem('unconfirmed');
    return sent;
  }
  return {configured,connect,status,prepare,readInbox,sendText,disconnect:()=>pool.query("DELETE FROM chasterstrike_x_bot WHERE bot='ChasterStrike'")};
}
module.exports={createXClient,xRequest,SCOPES,BOT,id,problem,publicPostText};
