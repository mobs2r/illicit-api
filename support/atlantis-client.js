// Runs after the shared interface has bound its controls. No duplicate app shell.
document.addEventListener("DOMContentLoaded", () => {
  document
    .querySelectorAll(
      '#adultToggle, #adultModeSettingBtn, [data-chaster-mode-setting], #adultConnectionsSection, #assistantToggle, #omertaAssistant, #mascotGuideSetting'
    )
    .forEach((node) => node.closest('.setting-item')?.remove() || node.remove());
  const legal = document.getElementById("infoView");
  if (legal)
    legal.innerHTML = `<div class="info-disclaimer-content legal-hub"><aside class="legal-nav"><div class="legal-kicker">Atlantis Chat</div><p>About &amp; Community Rules</p></aside><div class="legal-content"><h2>One coin, many worlds.</h2><p>Atlantis brings the Omerta interface to a separate, family-friendly network: the same controls, your own profile, your own collection and your own balance.</p><h3>Play &amp; collect</h3><p>Typing, Pool, Chess, Feed and Place. No wagers, casino games, paid random prizes, adult mode or adult integrations. Purchases show the item and price before confirmation.</p><h3>B1 &amp; Super Animal Royale</h3><p>Connect Steam and refresh your verified inventory or level in Profiles. Eligible Arcade earnings include your B1 and SAR bonuses. Atlantis coins are separate from Omerta coins.</p><h3>Keep the harbor welcoming</h3><p>No sexual content, harassment, threats or hate. Do not share private information. Moderators can remove messages and ban accounts. Links, external GIFs and unreviewed provider emotes are disabled. Use the standard reactions to respond.</p><h3>Your account</h3><p>Manage connected sign-ins, recovery, sessions, profile settings and account deletion in Settings. Credentials and progress are stored in Atlantis's dedicated database, not Omerta's.</p><h3>Prototype notice</h3><p>PG describes our content policy, not a guarantee about every user message. This is a moderated community prototype, not a service designed for unsupervised young children. Please involve a parent or guardian where appropriate. Feed restarts with server deployments; Chess rooms and Place pixels persist.</p></div></div>`;
  document
    .querySelectorAll('[data-chat-channel="nsfw"], [data-adult-dependency]')
    .forEach((node) => (node.hidden = true));
});
