// Runs after the shared interface has bound its controls. No duplicate app shell.
document.addEventListener("DOMContentLoaded", () => {
  document
    .querySelectorAll(
      '#adultToggle, #adultModeSettingBtn, [data-chaster-mode-setting], #adultConnectionsSection, #assistantToggle, #omertaAssistant, #mascotGuideSetting'
    )
    .forEach((node) => node.closest('.setting-item')?.remove() || node.remove());
  document
    .querySelectorAll('[data-chat-channel="nsfw"], [data-adult-dependency]')
    .forEach((node) => (node.hidden = true));
});
