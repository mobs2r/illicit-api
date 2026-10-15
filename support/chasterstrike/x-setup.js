'use strict';
const crypto=require('node:crypto');
const {SCOPES}=require('./x-client');
function registerXSetup(app,{bot,pool,ensureSchema,requireUser,rateLimit,clientId,callbackUrl}){
  const root='/admin/chaster-strike/x';
  let canonical;try{canonical=new URL(callbackUrl);}catch{}
  const admin=async(req,res,next)=>{
    try{await ensureSchema();const row=(await pool.query('SELECT is_admin FROM players WHERE steam_id=$1 AND banned_at IS NULL AND deleted_at IS NULL',[req.steamId])).rows[0];
      if(!row?.is_admin)return res.status(403).json({error:'An Illicit administrator is required.'});
      if(!rateLimit(`strike-x-setup:${req.steamId}`,60000,10))return res.status(429).json({error:'Try again shortly.'});return next();
    }catch{return res.status(503).json({error:'Setup is temporarily unavailable.'});}
  };
  app.get(root,(req,res)=>{res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex'});
    // Start on the callback origin so the session-bound state cookie returns.
    if(canonical&&req.headers.host!==canonical.host)return res.redirect(canonical.origin+root);
    res.type('html').send(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Chaster-Strike · Xwitter</title><style>body{background:#201e2d;color:#eee9fb;font:16px system-ui;max-width:560px;margin:8vh auto;padding:24px}button,a{color:inherit}button{background:#7774bd;border:1px solid #aaa4e3;border-radius:10px;padding:12px 18px;cursor:pointer;margin:8px 8px 8px 0}p{line-height:1.5}small{color:#c0b9d1}</style><h1>Chaster-Strike × Xwitter</h1><p id="status" role="status">Checking administrator access…</p><p>Connect <a href="https://x.com/ChasterStrike" target="_blank" rel="noopener noreferrer">@ChasterStrike</a> to deliver opt-in match cards and public posts. Sign in to the bot account on X before connecting.</p><p><small>Connecting does not enable any user's reports. Public cards never include private lock details.</small></p><button id="connect" disabled>Connect @ChasterStrike</button><button id="disconnect" hidden>Disconnect</button><p><a href="/">Back to Omerta Chat</a></p><script src="${root}/client.js"></script></html>`);});
  app.get(root+'/client.js',(_req,res)=>res.type('js').send(`'use strict';const s=document.getElementById('status'),c=document.getElementById('connect'),d=document.getElementById('disconnect');async function api(action){let token='';try{token=localStorage.getItem('crabcoin_token')||'';}catch{}const r=await fetch('/api/admin/chasterstrike/x/'+action,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:'{}'});const b=await r.json();if(!r.ok)throw Error(b.error||'Sign in to Omerta Chat as an administrator, then reopen this page.');return b;}async function load(){try{const b=await api('status');s.textContent=b.connected?'@ChasterStrike connected. Reports remain opt-in.':b.configured?'Not connected. Authorize the bot account below.':'Configure X_CLIENT_ID, X_CLIENT_SECRET and X_CALLBACK_URL in Railway first.';c.disabled=!b.configured;d.hidden=!b.connected;}catch(e){s.textContent=e.message;}}c.onclick=async()=>{c.disabled=true;try{const b=await api('connect');location.assign(b.url);}catch(e){s.textContent=e.message;c.disabled=false;}};d.onclick=async()=>{if(!confirm('Disconnect the ChasterStrike bot? Xwitter deliveries will stop.'))return;try{await api('disconnect');await load();}catch(e){s.textContent=e.message;}};load();`));
  app.post('/api/admin/chasterstrike/x/status',requireUser,admin,async(_req,res)=>{res.set('Cache-Control','no-store');res.json(await bot.status());});
  app.post('/api/admin/chasterstrike/x/connect',requireUser,admin,(req,res)=>{
    res.set('Cache-Control','no-store');if(!bot.configured)return res.status(503).json({error:'X OAuth is not configured.'});
    const state='csx_'+crypto.randomBytes(32).toString('base64url'),verifier=crypto.randomBytes(48).toString('base64url');
    req.session.chasterXBot={state,verifier,accountId:req.steamId,createdAt:Date.now()};
    const url=new URL('https://x.com/i/oauth2/authorize');for(const[k,v]of Object.entries({client_id:clientId,redirect_uri:callbackUrl,response_type:'code',scope:SCOPES,state,code_challenge_method:'S256',code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url')}))url.searchParams.set(k,v);
    req.session.save(error=>error?res.status(503).json({error:'Could not start authorization.'}):res.json({url:url.href}));
  });
  app.post('/api/admin/chasterstrike/x/disconnect',requireUser,admin,async(_req,res)=>{res.set('Cache-Control','no-store');try{await bot.disconnect();res.json({connected:false});}catch{res.status(503).json({error:'Could not disconnect.'});}});
  // Registered before ordinary X linking. Bot credentials never become a user identity.
  app.get('/auth/x/callback',async(req,res,next)=>{
    if(typeof req.query.state!=='string'||!req.query.state.startsWith('csx_'))return next();
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    const pending=req.session.chasterXBot;delete req.session.chasterXBot;
    try{
      if(!pending||pending.state!==req.query.state||Date.now()-pending.createdAt>600000||req.query.error||typeof req.query.code!=='string'||req.query.code.length>4096)throw Error();
      const row=(await pool.query('SELECT is_admin FROM players WHERE steam_id=$1 AND banned_at IS NULL AND deleted_at IS NULL',[pending.accountId])).rows[0];if(!row?.is_admin)throw Error();
      await bot.connect(req.query.code,pending.verifier);res.redirect(root);
    }catch(error){
      const message={wrong_bot_account:'Sign into @ChasterStrike on X, then reconnect.',permissions_required:'X did not grant all required bot permissions.',api_access_required:'X API access or credits are required in the X Developer Console.',permission_denied:'X denied profile API access. Check the app permissions in the Developer Console.',authorization_required:'X rejected the authorization exchange. Check the app credentials and exact callback URL.',connection_error:'X is temporarily unavailable. Try again shortly.'}[error.reason]||'Authorization expired or was cancelled. Start again below.';
      res.status(400).type('html').send(message+' <a href="'+root+'">Try again</a>');
    }
  });
}
module.exports={registerXSetup};
