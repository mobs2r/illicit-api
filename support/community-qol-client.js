'use strict';
window.installCommunityQol = function(api) {
  const byId = id => document.getElementById(id);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const style = document.createElement('style');
  style.textContent = `
    .community-directory-controls{display:flex;flex-wrap:wrap;gap:12px;align-items:end;padding:16px 0;border-bottom:1px solid currentColor;margin-bottom:16px}
    .community-directory-controls label{display:grid;gap:6px;min-width:150px;font-size:12px}
    .community-directory-controls[hidden],.community-directory-controls [hidden]{display:none!important}
    .community-directory-controls select{width:100%;max-width:100%;font:inherit;padding:10px;border-radius:8px}
    #leaderboardSortBar{display:none!important} #allPlayersList{max-height:none!important}
    .directory-widget .b1-collector-summary{background:transparent;color:inherit;border:0;padding:0 0 16px;box-shadow:none}
    .directory-widget .b1-collector-summary-copy strong{font:inherit;font-size:24px;color:inherit;letter-spacing:-.03em}
    .directory-widget .b1-collector-stat{background:transparent;color:inherit;border:1px solid #8884;border-radius:10px;padding:14px}
    .directory-widget .b1-collector-stat strong,.directory-widget .b1-collector-stat span{color:inherit}
    .directory-widget .b1-collector-table{border:1px solid #8884;border-radius:12px;overflow:hidden}
    .directory-widget .b1-collector-row{background:transparent;border-color:#8883;padding:14px 12px}
    .b1-sync-note{display:block;font-size:10px;font-weight:400;opacity:.75;margin-top:4px}
    #chatView{height:100%;min-height:0;padding:0!important;overflow:hidden}
    #chatView .chat-wrapper{height:100%;max-height:none;margin:0;border:0;display:flex;flex-direction:column}
    #chatView .chat-panel{height:auto!important;max-height:none!important;flex:1;min-height:0;display:flex!important;flex-direction:column}
    #chatView .chat-messages{flex:1;min-height:0;max-height:none!important}
    #chatView #communityChatResize,#chatView #chatDockBtn,#chatView #assistantToggle{display:none!important}
    #chatView .chat-composer{flex-shrink:0}
    .community-safety-dialog{box-sizing:border-box;width:min(560px,calc(100vw - 24px));max-height:85dvh;overflow:auto;border:1px solid #8886;border-radius:14px;padding:20px;background:var(--qol-bg,#171513);color:var(--qol-text,#f4efea);font:14px/1.5 system-ui}
    .community-safety-dialog::backdrop{background:#0009}
    .community-safety-dialog header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}
    .community-safety-dialog h2{font-size:18px;margin:0}.community-safety-dialog label{display:grid;gap:6px;margin:12px 0}
    .community-safety-dialog input,.community-safety-dialog textarea,.community-safety-dialog select{box-sizing:border-box;width:100%;max-width:100%;font:inherit;padding:10px;background:transparent;color:inherit;border:1px solid #8888;border-radius:8px}
    .community-safety-dialog option{background:var(--qol-bg,#171513);color:inherit}
    .community-safety-dialog button{font:inherit;padding:8px 12px;cursor:pointer;border:1px solid #8888;border-radius:8px;background:transparent;color:inherit}
    .community-safety-dialog button:disabled{opacity:.5;cursor:default}.community-safety-dialog article{border-top:1px solid #8885;padding:12px 0;overflow-wrap:anywhere}
    .community-safety-dialog [role=status]{min-height:1.5em}.community-safety-dialog .safety-actions{display:flex;gap:8px;flex-wrap:wrap}
  `;
  document.head.append(style);
  const chat = byId('chatWrapper');
  const anchor = document.createComment('Chat dock home');
  chat.before(anchor);
  const view = document.createElement('div'); view.id = 'chatView'; view.style.display = 'none';
  byId('dynamicContent').append(view);
  const expand = document.createElement('button');
  expand.type = 'button'; expand.id = 'chatMaximizeBtn'; expand.className = 'chat-header-btn';
  expand.textContent = '⛶'; expand.title = 'Open full chat'; expand.setAttribute('aria-label','Open full chat');
  byId('chatPopoutBtn').before(expand);
  let full = false;
  const dock = () => {
    if (!full) return;
    anchor.after(chat); view.style.display = 'none'; full = false;
    expand.title = 'Open full chat'; expand.setAttribute('aria-label','Open full chat'); expand.setAttribute('aria-pressed','false');
  };
  expand.onclick = () => {
    if (full) { api.navigate('navigation'); return; }
    if (api.navigate('chat') === false) return;
    view.append(chat); full = true; chat.classList.remove('collapsed');
    byId('chatToggleBtn').setAttribute('aria-expanded','true');
    expand.title = 'Return chat to dock'; expand.setAttribute('aria-label','Return chat to dock'); expand.setAttribute('aria-pressed','true');
    api.openChat(); byId('communityChatInput').focus();
  };
  byId('chatToggleBtn').addEventListener('click', () => { if (full) { chat.classList.remove('collapsed'); byId('chatToggleBtn').setAttribute('aria-expanded','true'); } });
  const toolbar = document.createElement('div'); toolbar.className = 'community-directory-controls';
  toolbar.innerHTML = '<label>Community<select id="communityDirectoryView" class="setting-select"><option value="players">Player leaderboard</option><option value="b1">B1 collectors</option></select></label><label id="communityRankingLabel">Rank by<select id="communityRanking" class="setting-select"><option value="season">Season score</option><option value="stats">Activity</option><option value="coins">Coins</option><option value="items">Items</option><option value="b1">B1 owned</option><option value="uid">Join order</option><option value="art">Art contributions</option></select></label>';
  byId('standardLeaderboardPanel').before(toolbar);
  byId('communityDirectoryView').onchange = event => api.navigate('profiles', { b1Collectors:event.target.value === 'b1' });
  byId('communityRanking').onchange = event => api.rank(event.target.value);
  const syncDirectory = () => {
    byId('communityDirectoryView').value = api.isB1() ? 'b1' : 'players';
    byId('communityRankingLabel').hidden = api.isB1();
    byId('communityRanking').value = api.sort();
    toolbar.hidden = !byId('publicProfilePanel').hidden;
  };
  syncDirectory();
  const observer = new MutationObserver(syncDirectory);
  observer.observe(byId('publicProfilePanel'), {attributes:true,attributeFilter:['hidden']});
  let safety = { blocked:[], reported:[], canReview:false };
  let loadedAccount = '', safetyRequest = 0;
  async function refreshSafety() {
    const account = api.account(), request = ++safetyRequest;
    if (!account) { safety = { blocked:[], reported:[], canReview:false }; loadedAccount = ''; return; }
    const next = await api.request('safety');
    if (account !== api.account() || request !== safetyRequest) return;
    safety = next; loadedAccount = account;
  }
  const dialog = document.createElement('dialog'); dialog.className = 'community-safety-dialog'; dialog.setAttribute('aria-label','Chat safety');
  document.body.append(dialog);
  const manage = document.createElement('button'); manage.type = 'button'; manage.className = 'chat-channel-btn'; manage.id = 'chatSafetyButton'; manage.textContent = 'Safety';
  byId('chatToolsButton').after(manage);
  const pending = async work => {
    if (dialog.dataset.pending === 'true') return;
    const account = api.account(); dialog.dataset.pending = 'true';
    const controls = [...dialog.querySelectorAll('button,input,textarea,select')]; controls.forEach(x => x.disabled = true);
    try { await work(); }
    catch (error) { if (account === api.account()) dialog.querySelector('[role=status]').textContent = error.message; }
    finally { controls.forEach(x => x.disabled = false); dialog.dataset.pending = 'false'; }
  };
  async function openSafety(messageId) {
    if (!api.account()) return api.toast('Sign in to use chat safety tools.','warning');
    const account = api.account();
    const target = api.messages().find(message => String(message.id) === String(messageId));
    const widget = document.querySelector('.directory-widget');
    dialog.style.setProperty('--qol-bg',widget.dataset.theme === 'light' ? '#f5f7fa' : window.ATLANTIS_SFW ? '#101923' : '#171513');
    dialog.style.setProperty('--qol-text',widget.dataset.theme === 'light' ? '#142c48' : '#f4efea');
    dialog.innerHTML = '<header><h2>Chat safety</h2><button type="button" data-close aria-label="Close">×</button></header><div id="safetyBody"></div><p role="status">Loading…</p>';
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    if (!dialog.open) dialog.showModal();
    try {
      await refreshSafety();
      if (account !== api.account()) { dialog.close(); return; }
      const body = dialog.querySelector('#safetyBody');
      const status = dialog.querySelector('[role=status]'); status.textContent = '';
      if (target?.user?.steamId && target.user.steamId !== account) {
        const id = target.user.steamId, blocked = safety.blocked.some(row => row.target_id === id), reported = safety.reported.includes(id);
        body.innerHTML = `<h3>${escape(target.user.username)}</h3><p>Blocking hides this person's messages for you and stops DMs in both directions. Public profiles remain public.</p><button type="button" id="safetyBlock">${blocked ? 'Unblock user' : 'Block user'}</button><h3>Report to moderators</h3><p>You can report each account once. Include the context moderators need; reports do not automatically punish anyone.</p>${reported ? '<p>You already reported this account.</p>' : '<label>Reason<select id="safetyCategory"><option value="harassment">Harassment</option><option value="hate">Hate</option><option value="spam">Spam or scams</option><option value="sexual">Sexual content</option><option value="violence">Violence or threats</option><option value="other">Other rule violation</option></select></label><label>Details<textarea id="safetyDetails" rows="4" minlength="5" maxlength="1500" placeholder="Explain what happened. The selected message is attached."></textarea></label><button type="button" id="safetyReport">Submit report</button>'}`;
        byId('safetyBlock').onclick = () => pending(async () => {
          if (account !== api.account()) return dialog.close();
          await api.request('blocks',{targetId:id,blocked:!blocked}); await refreshSafety();
          await api.refreshChat(); dialog.close(); api.toast(blocked ? 'User unblocked.' : 'User blocked.','success');
        });
        byId('safetyReport')?.addEventListener('click', () => pending(async () => {
          if (account !== api.account()) return dialog.close();
          await api.request('reports',{targetId:id,messageId:target.id,category:byId('safetyCategory').value,details:byId('safetyDetails').value});
          await refreshSafety(); byId('safetyReport').remove(); status.textContent = 'Report submitted for moderation review.';
        }));
      } else {
        body.innerHTML = '<p>Manage blocked users here. To report someone, use Safety next to one of their chat messages.</p><h3>Blocked users</h3>' + (safety.blocked.map(row => `<article>${escape(row.username)} <button type="button" data-unblock="${escape(row.target_id)}">Unblock</button></article>`).join('') || '<p>No blocked users.</p>') + (safety.canReview ? '<hr><h3>Moderation reports</h3><label>Queue<select id="reportQueue"><option value="open">Open</option><option value="reviewing">Reviewing</option><option value="resolved">Resolved</option><option value="dismissed">Dismissed</option></select></label><div id="moderatorReports"></div><button type="button" id="moreReports" hidden>Load more</button>' : '');
        body.querySelectorAll('[data-unblock]').forEach(button => button.onclick = () => pending(async () => {
          if (account !== api.account()) return dialog.close();
          await api.request('blocks',{targetId:button.dataset.unblock,blocked:false}); await refreshSafety(); button.closest('article').remove(); await api.refreshChat();
        }));
        if (safety.canReview) {
          let queueVersion = 0;
          const load = async (cursor = '') => {
            const version = ++queueVersion;
            if (account !== api.account()) return dialog.close();
            try {
              const data = await api.request(`reports?status=${byId('reportQueue').value}${cursor ? '&before='+encodeURIComponent(cursor) : ''}`);
              if (version !== queueVersion || account !== api.account() || !byId('moderatorReports')) return;
              const list = byId('moderatorReports'); if (!cursor) list.replaceChildren();
              list.insertAdjacentHTML('beforeend',data.reports.map(row => `<article><strong>${escape(row.target_name)} · ${escape(row.category)}</strong><p>${escape(row.details)}</p>${row.evidence ? `<blockquote>${escape(row.evidence)}</blockquote>` : ''}<small>${escape(new Date(row.created_at).toLocaleString())}</small><div class="safety-actions">${['reviewing','resolved','dismissed'].map(action => `<button type="button" data-review-id="${escape(row.id)}" data-review-status="${action}">${escape(action)}</button>`).join('')}</div></article>`).join('') || '<p>No reports in this queue.</p>');
              list.querySelectorAll('[data-review-id]').forEach(button => button.onclick = () => pending(async () => { if (account !== api.account()) return dialog.close(); await api.request(`reports/${button.dataset.reviewId}/review`,{status:button.dataset.reviewStatus}); await load(); }));
              byId('moreReports').hidden = !data.nextCursor; byId('moreReports').onclick = () => load(data.nextCursor);
            } catch (error) { status.textContent = error.message; }
          };
          byId('reportQueue').onchange = () => load(); await load();
        }
      }
    } catch (error) { if (dialog.open) dialog.querySelector('[role=status]').textContent = error.message; }
  }
  manage.onclick = () => openSafety();
  document.addEventListener('click', event => { const button = event.target.closest('[data-chat-safety]'); if (button) void openSafety(button.dataset.chatSafety); });
  return {
    beforeNavigate: name => { if (name !== 'chat') dock(); },
    syncDirectory,
    refresh: () => refreshSafety().then(() => api.refreshChat()).catch(() => {}),
    hidden: message => loadedAccount === api.account() && safety.blocked.some(row => row.target_id === message.user?.steamId)
  };
};
