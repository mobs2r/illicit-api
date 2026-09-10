'use strict';
const $ = id => document.getElementById(id);
const localFile = location.protocol === 'file:';
const localCatalog = window.ATLANTIS_CATALOG || [];
let session = { account: null, providers: [], catalog: localCatalog };
let serviceState = localFile ? 'local' : 'connecting';
const pending = new Set();
function optionalText(id, value) { if ($(id)) $(id).textContent = value; }
function notice(text) { $('notice').textContent = text; }
async function request(url, body) {
  if (localFile) throw new Error('Accounts and purchases require the Atlantis server.');
  const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Atlantis-CSRF': session?.csrf || '' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed.');
  return data;
}
async function refresh() {
  if (localFile) { renderSession(); return; }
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
  updateReset();
  renderItems();
}
function renderItems() {
  const account = session.account;
  const query = ($('itemSearch')?.value || '').trim().normalize('NFC').toLocaleLowerCase();
  const slot = $('itemType')?.value || 'all';
  const catalog = session.catalog || localCatalog;
  const items = catalog.filter(item => (slot === 'all' || item.slot === slot) && `${item.name} ${item.slot}`.normalize('NFC').toLocaleLowerCase().includes(query));
  optionalText('itemCount', `${items.length} of ${catalog.length} Items`);
  $('items').replaceChildren();
  for (const item of items) {
    const card = document.createElement('article'); card.className = 'item'; card.dataset.item = item.id; card.dataset.slot = item.slot;
    const visual = document.createElement('div'); visual.className = 'item-visual'; visual.setAttribute('aria-hidden','true');
    const icon = document.createElement('span'); icon.className = 'icon'; icon.textContent = item.icon; icon.setAttribute('aria-hidden','true');
    visual.append(icon);
    const meta = document.createElement('span'); meta.className = 'item-meta'; meta.textContent = item.slot === 'ball' ? 'Pool Ball' : 'Profile Badge';
    const title = document.createElement('h2'); title.textContent = item.name;
    const price = document.createElement('p'); price.className = 'item-price'; price.textContent = `${item.price.toLocaleString()} Coins`;
    const buy = document.createElement('button'); const owned = account?.inventory.includes(item.id);
    buy.type = 'button'; buy.textContent = owned ? 'Collected' : 'Collect'; buy.disabled = serviceState !== 'online' || !account || owned || account.coins < item.price || pending.has('/api/shop');
    buy.title = owned ? 'Already in your collection' : !account ? 'Sign in to collect this item' : account.coins < item.price ? 'Not enough coins' : `Collect ${item.name}`;
    buy.addEventListener('click', () => mutate(buy, '/api/shop', {itemId:item.id}, `${item.name} added to your collection.`));
    card.append(visual,meta,title,price,buy); $('items').append(card);
  }
  if (!items.length) {
    const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'No items match your search.'; $('items').append(empty);
  }
}
async function mutate(button, url, body, success) {
  if (localFile || pending.has(url)) return;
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
const viewNames = { home:'Overview', typing:'Typing', pool:'Pool', library:'Library', collection:'Collection', costs:'Upkeep' };
function showView(id, focus = false) {
  const current = Object.hasOwn(viewNames, id) ? id : 'home';
  document.querySelectorAll('.view').forEach(view => { view.hidden = view.id !== current; });
  document.querySelectorAll('nav [data-view]').forEach(tab => { if (tab.dataset.view === current) tab.setAttribute('aria-current','page'); else tab.removeAttribute('aria-current'); });
  optionalText('viewTitle', viewNames[current]);
  document.title = `${viewNames[current]} · Atlantis Chat`;
  if (focus) { $('main').scrollTop = 0; $('main').focus({ preventScroll: true }); }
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
  ctx.clearRect(0,0,900,450); ctx.fillStyle='#071725'; ctx.fillRect(0,0,900,450);ctx.fillStyle='#0c4461';ctx.fillRect(22,22,856,406);
  for(const [x,y] of pockets){ctx.beginPath();ctx.arc(x,y,21,0,Math.PI*2);ctx.fillStyle='#020914';ctx.fill();}
  for(const ball of balls){ctx.beginPath();ctx.arc(ball.x,ball.y,12,0,Math.PI*2);ctx.fillStyle=ball.c;ctx.fill();}
  if(!moving){const cue=balls.find(b=>b.cue),a=Number($('aim').value)*Math.PI/180;ctx.beginPath();ctx.moveTo(cue.x,cue.y);ctx.lineTo(cue.x+Math.cos(a)*80,cue.y+Math.sin(a)*80);ctx.strokeStyle='#fff9';ctx.setLineDash([5,5]);ctx.stroke();ctx.setLineDash([]);}
}
function tick(){
  for(const b of balls){b.x+=b.vx;b.y+=b.vy;b.vx*=.987;b.vy*=.987;if(b.x<34||b.x>866){b.vx*=-.9;b.x=Math.max(34,Math.min(866,b.x));}if(b.y<34||b.y>416){b.vy*=-.9;b.y=Math.max(34,Math.min(416,b.y));}}
  for(let i=0;i<balls.length;i++)for(let j=i+1;j<balls.length;j++){const a=balls[i],b=balls[j],dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);if(d>0&&d<24){const nx=dx/d,ny=dy/d,p=(a.vx-b.vx)*nx+(a.vy-b.vy)*ny;if(p>0){a.vx-=p*nx;a.vy-=p*ny;b.vx+=p*nx;b.vy+=p*ny;}const overlap=(24-d)/2;a.x-=nx*overlap;a.y-=ny*overlap;b.x+=nx*overlap;b.y+=ny*overlap;}}
  balls=balls.filter(b=>{if(!pockets.some(([x,y])=>Math.hypot(b.x-x,b.y-y)<25))return true;if(b.cue){b.x=220;b.y=225;b.vx=b.vy=0;return true;}potted++;updateScore();return false;});
  moving=balls.some(b=>Math.hypot(b.vx,b.vy)>.08);$('shoot').disabled=moving||potted===6;draw();if(moving)frame=requestAnimationFrame(tick);
}
$('shoot').addEventListener('click',()=>{if(moving)return;const cue=balls.find(b=>b.cue),a=Number($('aim').value)*Math.PI/180,p=Number($('power').value);cue.vx=Math.cos(a)*p;cue.vy=Math.sin(a)*p;moving=true;tick();});
$('rack').addEventListener('click',()=>{cancelAnimationFrame(frame);rack();$('shoot').disabled=false;});$('aim').addEventListener('input',draw);
canvas.addEventListener('pointerdown',event=>{if(moving)return;const r=canvas.getBoundingClientRect(),cue=balls.find(b=>b.cue);const angle=Math.atan2((event.clientY-r.top)*450/r.height-cue.y,(event.clientX-r.left)*900/r.width-cue.x);$('aim').value=(angle*180/Math.PI+360)%360;draw();});rack();
renderSession();
setInterval(updateReset, 60000);
if (!localFile) refresh().catch(() => {
  serviceState = 'offline';
  renderSession();
  notice('Account services could not load. Practice games, the library, and catalog browsing remain available.');
});
