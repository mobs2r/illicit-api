// Runs after the shared interface has bound its controls. No duplicate app shell.
document.addEventListener("DOMContentLoaded", () => {
  document
    .querySelectorAll(
      '#adultToggle, #adultModeSettingBtn, [data-chaster-mode-setting], #adultConnectionsSection, #assistantToggle, #omertaAssistant, #mascotGuideSetting'
    )
    .forEach((node) => node.closest('.setting-item')?.remove() || node.remove());
  document
    .querySelectorAll('#tabAuction, .community-trades-section, [data-chat-channel="nsfw"], [data-chat-channel="trade"], [data-adult-dependency]')
    .forEach((node) => (node.hidden = true));
});
