'use strict';
const $ = id => document.getElementById(id);
const localFile = location.protocol === 'file:';
const embedded = !localFile && window.self !== window.top;
const localCatalog = window.ATLANTIS_CATALOG || [];
let session = { account: null, providers: [], catalog: localCatalog };
let serviceState = localFile ? 'local' : 'connecting';
const pending = new Set();
function optionalText(id, value) { if ($(id)) $(id).textContent = value; }
function notice(text) { $('notice').textContent = text; }
const slotNames = { ball:'Arcade Ball', cue_ball:'Cue Ball', cue:'Pool Cue', felt:'Table Felt', trail:'Trail', badge:'Profile Badge' };
function artImage(item) {
  const img = document.createElement('img'); img.src = window.ATLANTIS_ITEM_ART(item); img.alt = ''; img.width = 64; img.height = 64; img.decoding = 'async'; return img;
}
function equipped(slot) { return localCatalog.find(item => item.id === session.account?.equipment?.[slot]); }
function directLink(hash = location.hash) {
  const link = document.createElement('a'); link.href = `${location.origin}/${hash}`; link.target = '_blank'; link.rel = 'noopener'; link.textContent = 'Open Atlantis ↗'; return link;
}
async function request(url, body) {
  if (localFile || embedded) throw new Error('Open Atlantis in its own tab to use your account.');
  const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Atlantis-CSRF': session?.csrf || '' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed.');
  return data;
}
async function refresh() {
  if (localFile || embedded) { renderSession(); return; }
  session = await request('/api/session');
  serviceState = 'online';
  renderSession();
}
function updateReset() {
  const now = new Date();
  const remaining = 86400000 - (now.getUTCHours() * 3600000 + now.getUTCMinutes() * 60000 + now.getUTCSeconds() * 1000);
  const minutes = Math.ceil(remaining / 60000);
  optionalText('nextReset', `${Math.floor(minutes / 60)}h ${minutes % 60}m`);
  if ($('nextReset')) $('nextReset').title = 'Next daily reset: midnight UTC';
}
function renderSession() {
  const account = session.account;
  $('account').textContent = account ? `${account.display_name} · ${account.coins.toLocaleString()} coins` : 'Choose a sign-in provider. Your Atlantis account starts with its own balance.';
  $('providers').replaceChildren();
  if (!account && serviceState === 'online') for (const provider of session.providers) {
    const name = { steam:'Steam', google:'Google', discord:'Discord', twitch:'Twitch' }[provider];
    if (!name) continue;
    const link = document.createElement('a'); link.href = `/auth/${provider}`; link.textContent = name; link.className = `provider provider-${provider}`; $('providers').append(link);
  }
  if (localFile) $('account').textContent = 'Opened from a local file. Practice games and the catalog work here; sign-in and coins need the Atlantis server.';
  else if (serviceState === 'offline') $('account').textContent = 'Account service is unavailable. Practice games and catalog browsing remain available.';
  else if (!account && serviceState === 'connecting') $('account').textContent = 'Connecting to Atlantis…';
  else if (!account && !session.providers.length) $('account').textContent = 'Sign-in is not configured on this deployment.';
  if (embedded) {
    $('account').textContent = 'Play and browse here. Open Atlantis in its own tab for sign-in, daily coins, and your collection.';
    $('providers').append(directLink('#home'));
  }
  optionalText('serviceStatus', { local:'Local File', connecting:'Connecting', online:'Connected', offline:'Offline' }[serviceState]);
  if ($('serviceStatus')) { $('serviceStatus').dataset.state = serviceState; $('serviceStatus').title = $('account').textContent; }
  optionalText('sessionLabel', account ? account.display_name : localFile ? 'Local File' : serviceState === 'offline' ? 'Offline' : 'Guest');
  $('logout').hidden = !account;
  $('logout').disabled = pending.has('/api/logout');
  $('claim').disabled = serviceState !== 'online' || !account || !account.daily.available || pending.has('/api/daily');
  $('claim').textContent = pending.has('/api/daily') ? 'Claiming…' : account && !account.daily.available ? 'Claimed Today' : 'Claim Daily Coins';
  $('dailyStatus').textContent = account ? `${account.streak} day streak · ${account.daily.available ? `${account.daily.coins} coins available today` : 'Today’s coins claimed'}` : 'Sign in to claim.';
  optionalText('dailyAmount', account ? account.daily.available ? account.daily.coins.toLocaleString() : 'Claimed' : '100');
  optionalText('streakCount', account ? String(account.streak) : '—');
  const bonus = account?.daily.streakBonusBps ?? (account ? Math.min(30, Math.max(0, account.streak - 1)) * 100 : null);
  optionalText('streakBonus', bonus === null ? '—' : `+${bonus / 100}%`);
  $('balance').textContent = account ? `${account.coins.toLocaleString()} coins · ${account.inventory.length} items collected` : 'Sign in to collect items.';
  if (localFile) $('balance').textContent = 'Browse the Atlantis catalog. Your balance and collection load after server sign-in.';
  if (embedded) { $('balance').replaceChildren(directLink('#collection')); optionalText('serviceStatus','Guest Embed'); }
  const badge = equipped('badge');
  $('profileBadge').replaceChildren();
  if (badge) { $('profileBadge').append(artImage(badge)); $('profileBadge').title = badge.name; }
  renderLoadout();
  updateReset();
  renderItems();
}
function renderItems() {
  const account = session.account;
  const query = ($('itemSearch')?.value || '').trim().normalize('NFC').toLocaleLowerCase();
  const slot = $('itemType')?.value || 'all';
  const catalog = session.catalog || localCatalog;
  const ownership = $('itemOwned')?.value || 'all';
  const items = catalog.filter(item => (slot === 'all' || item.slot === slot) && (ownership !== 'owned' || account?.inventory.includes(item.id)) && `${item.name} ${slotNames[item.slot]} ${item.rarity}`.normalize('NFC').toLocaleLowerCase().includes(query));
  const sort = $('itemSort')?.value;
  if (sort === 'low') items.sort((a,b) => a.price-b.price || a.name.localeCompare(b.name));
  if (sort === 'high') items.sort((a,b) => b.price-a.price || a.name.localeCompare(b.name));
  if (sort === 'name') items.sort((a,b) => a.name.localeCompare(b.name));
  optionalText('itemCount', `${items.length} of ${catalog.length} Items`);
  $('items').replaceChildren();
  for (const item of items) {
    const card = document.createElement('article'); card.className = 'item'; card.dataset.item = item.id; card.dataset.slot = item.slot;
    const visual = document.createElement('div'); visual.className = 'item-visual'; visual.setAttribute('aria-hidden','true');
    visual.append(artImage(item));
    const meta = document.createElement('span'); meta.className = 'item-meta'; meta.textContent = `${slotNames[item.slot]} · ${item.rarity}`;
    const title = document.createElement('h2'); title.textContent = item.name;
    const price = document.createElement('p'); price.className = 'item-price'; price.textContent = `${item.price.toLocaleString()} Coins`;
    const buy = document.createElement('button'); const owned = account?.inventory.includes(item.id);
    const isEquipped = account?.equipment?.[item.slot] === item.id;
    card.dataset.owned = String(Boolean(owned)); card.dataset.equipped = String(Boolean(isEquipped));
    buy.type = 'button'; buy.textContent = isEquipped ? 'Unequip' : owned ? 'Equip' : 'Collect'; buy.disabled = serviceState !== 'online' || embedded || !account || (!owned && account.coins < item.price) || pending.has('/api/shop') || pending.has('/api/equip');
    buy.title = isEquipped ? `Unequip ${item.name}` : owned ? `Equip ${item.name}` : !account ? 'Sign in to collect this item' : account.coins < item.price ? 'Not enough coins' : `Collect ${item.name}`;
    buy.addEventListener('click', () => owned ? mutate(buy,'/api/equip',{itemId:item.id,enabled:!isEquipped},`${item.name} ${isEquipped ? 'unequipped' : 'equipped'}.`) : mutate(buy, '/api/shop', {itemId:item.id}, `${item.name} added to your collection.`));
    card.append(visual,meta,title,price);
    if ($('collection').dataset.mode !== 'wiki') card.append(buy);
    $('items').append(card);
  }
  if (!items.length) {
    const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'No items match your search.'; $('items').append(empty);
  }
}
function renderLoadout() {
  $('loadout').replaceChildren();
  $('loadout').hidden = !session.account;
  for (const [slot,label] of Object.entries(slotNames)) {
    const item = equipped(slot), cell = document.createElement('div'); cell.className = 'loadout-slot';
    const text = document.createElement('span'); text.textContent = label;
    const name = document.createElement('strong'); name.textContent = item?.name || 'Default';
    if (item) cell.append(artImage(item));
    cell.append(text,name); $('loadout').append(cell);
  }
  draw();
}
async function mutate(button, url, body, success) {
  if (localFile || embedded || pending.has(url)) return;
  pending.add(url);
  button.disabled = true;
  button.setAttribute('aria-busy','true');
  renderSession();
  try {
    await request(url,body);
    try { await refresh(); notice(success); }
    catch (_) { serviceState = 'offline'; session = { account:null, providers:[], catalog:localCatalog }; notice(`${success} Account information could not reload. Refresh before making another change.`); }
  } catch (error) {
    notice(error.message);
    try { await refresh(); } catch (_) { serviceState = 'offline'; session = { account:null, providers:[], catalog:localCatalog }; }
  } finally {
    pending.delete(url);
    button.removeAttribute('aria-busy');
    renderSession();
  }
}
const viewNames = { home:'Navigation', typing:'Typing', pool:'Pool', library:'Library', collection:'Collection', shop:'Shop', inventory:'Inventory', wiki:'Item Wiki', account:'Account', daily:'Daily Coins', costs:'Upkeep' };
function showView(id, focus = false) {
  const current = Object.hasOwn(viewNames, id) ? id : 'home';
  const surface = ['inventory','shop','wiki'].includes(current) ? 'collection' : ['daily','account'].includes(current) ? 'home' : current;
  document.querySelectorAll('.view').forEach(view => { view.hidden = view.id !== surface; });
  const arcade = ['daily','pool','typing','library'].includes(current);
  $('arcadeTabs').hidden = !arcade;
  document.querySelectorAll('nav [data-view]').forEach(tab => { if (tab.dataset.view === current || (arcade && tab.dataset.group === 'arcade')) tab.setAttribute('aria-current','page'); else tab.removeAttribute('aria-current'); });
  if (surface === 'collection') {
    optionalText('collectionTitle', viewNames[current]);
    $('itemOwned').value = current === 'inventory' ? 'owned' : 'all';
    $('itemSearch').value = '';
    $('collection').dataset.mode = current;
    renderItems();
  }
  optionalText('viewTitle', viewNames[current]);
  document.title = `${viewNames[current]} · Atlantis Chat`;
  if (focus) { $('main').scrollTop = 0; $('main').focus({ preventScroll: true }); }
  if (focus && current === 'daily') $('claim').scrollIntoView({block:'center'});
  if (focus && current === 'account') $('account').scrollIntoView({block:'center'});
}
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', event => {
  event.preventDefault();
  const target = button.dataset.view;
  if (!Object.hasOwn(viewNames, target)) return;
  if (location.hash !== `#${target}`) {
    try { history.pushState(null, '', `#${target}`); } catch (_) { location.hash = target; }
  }
  showView(target, true);
}));
window.addEventListener('popstate', () => showView(location.hash.slice(1)));
window.addEventListener('hashchange', () => showView(location.hash.slice(1)));
showView(location.hash.slice(1));
$('itemSearch')?.addEventListener('input', renderItems);
$('itemType')?.addEventListener('change', renderItems);
$('itemSort')?.addEventListener('change', renderItems);
$('itemOwned')?.addEventListener('change', renderItems);
function theme(value) {
  const current = value === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = current;
  $('theme').textContent = current === 'light' ? '☾' : '☀';
  $('theme').title = current === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode';
  $('theme').setAttribute('aria-label', $('theme').title);
}
theme('dark');
try { theme(localStorage.getItem('atlantis.theme') || 'dark'); } catch (_) {}
$('theme').addEventListener('click', () => { const value = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; theme(value); try { localStorage.setItem('atlantis.theme',value); } catch (_) {} });
$('maximize')?.addEventListener('click', () => {
  const expanded = document.documentElement.classList.toggle('expanded');
  $('maximize').setAttribute('aria-pressed', String(expanded));
  $('maximize').title = expanded ? 'Restore Window' : 'Expand Window';
  $('maximize').setAttribute('aria-label', $('maximize').title);
});
$('claim').addEventListener('click', () => mutate($('claim'), '/api/daily', {}, 'Daily coins claimed. See you tomorrow.'));
$('logout').addEventListener('click', () => mutate($('logout'), '/api/logout', {}, 'Signed out.'));
const passages = ['The quiet harbor comes alive as the first light crosses the water. Every small journey begins with one deliberate step.', 'A good navigator watches the weather, checks the map, and leaves room for a change of course. Patience is part of the journey.', 'Below the surface, a city of blue windows glows beside the reef. A library stays open for anyone with a question.'];
let round = 0, started = 0, finished = false;
function resetTyping() { $('passage').textContent = passages[round++ % passages.length]; $('typingInput').value = ''; started = 0; finished = false; $('typingInput').disabled = false; $('typingResult').textContent = 'Your timer starts with the first character.'; }
resetTyping(); $('typingReset').addEventListener('click', resetTyping);
$('typingInput').addEventListener('paste', event => event.preventDefault());
$('typingInput').addEventListener('input', () => {
  if (finished) return;
  started ||= performance.now();
  const text = $('typingInput').value, target = $('passage').textContent;
  const correct = [...text].filter((char,index) => char === target[index]).length;
  const accuracy = text.length ? Math.round(correct / text.length * 100) : 100;
  $('typingResult').textContent = `${accuracy}% accuracy · ${text.length} / ${target.length} characters`;
  if (text === target) { finished = true; $('typingInput').disabled = true; const minutes = Math.max(1,(performance.now()-started)/1000)/60; $('typingResult').textContent = `Complete · ${Math.round(target.length/5/minutes)} WPM · 100% final accuracy`; }
});
// Local practice physics. No network scores or coin awards are accepted.
const canvas = $('table'), ctx = canvas.getContext('2d');
let balls = [], potted = 0, frame = 0, moving = false;
const pockets = [[22,22],[450,16],[878,22],[22,428],[450,434],[878,428]];
function rack() { balls = [{x:220,y:225,vx:0,vy:0,c:'#f5f4e8',cue:true}]; for(let row=0;row<3;row++) for(let col=0;col<=row;col++) balls.push({x:580+row*24,y:225+(col-row/2)*28,vx:0,vy:0,c:['#ffd262','#62bbff','#efad87'][row]}); potted=0; moving=false; updateScore(); draw(); }
function updateScore(){ $('poolScore').textContent=`${potted} / 6 potted${potted===6?' · Rack complete':''}`; }
function draw() {
  ctx.clearRect(0,0,900,450); ctx.fillStyle='#071725'; ctx.fillRect(0,0,900,450);ctx.fillStyle=equipped('felt')?.color || '#0c4461';ctx.fillRect(22,22,856,406);
  for(const [x,y] of pockets){ctx.beginPath();ctx.arc(x,y,21,0,Math.PI*2);ctx.fillStyle='#020914';ctx.fill();}
  const trail=equipped('trail');
  for(const ball of balls){
    if(trail && ball.history?.length){ctx.lineWidth=4;for(let i=1;i<ball.history.length;i++){ctx.beginPath();ctx.moveTo(...ball.history[i-1]);ctx.lineTo(...ball.history[i]);ctx.strokeStyle=(trail.palette||[trail.color])[i%(trail.palette?.length||1)];ctx.globalAlpha=i/ball.history.length*.6;ctx.stroke();}ctx.globalAlpha=1;ctx.lineWidth=1;}
    const item=equipped(ball.cue?'cue_ball':'ball');ctx.beginPath();ctx.arc(ball.x,ball.y,12,0,Math.PI*2);ctx.fillStyle=item?.color||ball.c;ctx.fill();
    ctx.beginPath();ctx.arc(ball.x-4,ball.y-4,3,0,Math.PI*2);ctx.fillStyle='#ffffff55';ctx.fill();
    if(item?.symbol){ctx.fillStyle=item.pool?'#fff':'#edc477';if(item.pool){ctx.beginPath();ctx.arc(ball.x,ball.y,7,0,Math.PI*2);ctx.fill();ctx.fillStyle='#142334';}ctx.font='bold 10px Arial';ctx.textAlign='center';ctx.fillText(item.symbol,ball.x,ball.y+4);}
  }
  if(!moving){const cue=balls.find(b=>b.cue),a=Number($('aim').value)*Math.PI/180;ctx.beginPath();ctx.moveTo(cue.x,cue.y);ctx.lineTo(cue.x+Math.cos(a)*80,cue.y+Math.sin(a)*80);ctx.strokeStyle='#fff9';ctx.setLineDash([5,5]);ctx.stroke();ctx.setLineDash([]);ctx.beginPath();ctx.moveTo(cue.x-Math.cos(a)*22,cue.y-Math.sin(a)*22);ctx.lineTo(cue.x-Math.cos(a)*110,cue.y-Math.sin(a)*110);ctx.strokeStyle=equipped('cue')?.color||'#C8954B';ctx.lineWidth=5;ctx.stroke();ctx.lineWidth=1;}
}
function tick(){
  for(const b of balls){b.history ||= []; if(Math.hypot(b.vx,b.vy)>.08)b.history.push([b.x,b.y]);else b.history.shift();if(b.history.length>12)b.history.shift();}
  for(const b of balls){b.x+=b.vx;b.y+=b.vy;b.vx*=.987;b.vy*=.987;if(b.x<34||b.x>866){b.vx*=-.9;b.x=Math.max(34,Math.min(866,b.x));}if(b.y<34||b.y>416){b.vy*=-.9;b.y=Math.max(34,Math.min(416,b.y));}}
  for(let i=0;i<balls.length;i++)for(let j=i+1;j<balls.length;j++){const a=balls[i],b=balls[j],dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);if(d>0&&d<24){const nx=dx/d,ny=dy/d,p=(a.vx-b.vx)*nx+(a.vy-b.vy)*ny;if(p>0){a.vx-=p*nx;a.vy-=p*ny;b.vx+=p*nx;b.vy+=p*ny;}const overlap=(24-d)/2;a.x-=nx*overlap;a.y-=ny*overlap;b.x+=nx*overlap;b.y+=ny*overlap;}}
  balls=balls.filter(b=>{if(!pockets.some(([x,y])=>Math.hypot(b.x-x,b.y-y)<25))return true;if(b.cue){b.x=220;b.y=225;b.vx=b.vy=0;return true;}potted++;updateScore();return false;});
  moving=balls.some(b=>Math.hypot(b.vx,b.vy)>.08);$('shoot').disabled=moving||potted===6;draw();if(moving)frame=requestAnimationFrame(tick);
}
$('shoot').addEventListener('click',()=>{if(moving)return;const cue=balls.find(b=>b.cue),a=Number($('aim').value)*Math.PI/180,p=Number($('power').value);cue.vx=Math.cos(a)*p;cue.vy=Math.sin(a)*p;moving=true;tick();});
$('rack').addEventListener('click',()=>{cancelAnimationFrame(frame);rack();$('shoot').disabled=false;});$('aim').addEventListener('input',draw);
canvas.addEventListener('pointerdown',event=>{if(moving)return;const r=canvas.getBoundingClientRect(),cue=balls.find(b=>b.cue);const angle=Math.atan2((event.clientY-r.top)*450/r.height-cue.y,(event.clientX-r.left)*900/r.width-cue.x);$('aim').value=(angle*180/Math.PI+360)%360;draw();});rack();
renderSession();
let displayedDay = new Date().toISOString().slice(0,10);
setInterval(() => {
  updateReset();
  const day = new Date().toISOString().slice(0,10);
  if (day !== displayedDay && !localFile && !embedded) {
    displayedDay = day;
    refresh().catch(() => notice('Refresh Atlantis to check the new daily reward.'));
  }
}, 60000);
if (embedded) {
  document.documentElement.dataset.embedded = 'true';
  $('maximize').hidden = true;
  $('embedNotice').hidden = false;
  $('embedNotice').append(directLink());
  fetch('/api/config',{credentials:'omit'}).then(r=>{if(!r.ok)throw new Error();return r.json();}).then(config=>{
    if(config.product!=='atlantis'||config.origin!==location.origin||!Array.isArray(config.embedOrigins))return;
    for(const parent of config.embedOrigins) window.parent.postMessage({type:'atlantis:ready',version:1},parent);
  }).catch(()=>notice('The account service is unavailable. Practice games and the catalog still work here.'));
}
if (!localFile && !embedded) refresh().catch(() => {
  serviceState = 'offline';
  renderSession();
  notice('Account services could not load. Practice games, the library, and catalog browsing remain available.');
});
