"use strict";
const policy = require("./atlantis-policy");
const fs = require("node:fs");
const path = require("node:path");
const icon =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path fill="none" stroke="#65b5ff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" d="M32 57V9m-7 7 7-8 7 8M13 21v15c0 12 38 12 38 0V21M7 26l6-8 6 8m26 0 6-8 6 8"/></svg>';
// Recolor only CSS. Equipment art, profile colors, fonts, layout and all
// components remain the very same shared source as Omerta.
function tint(hex) {
  let value = hex.slice(1);
  if (value.length === 3)
    value = value
      .split("")
      .map((c) => c + c)
      .join("");
  if (value.length !== 6) return hex;
  const [r, g, b] = [0, 2, 4].map(
    (i) => parseInt(value.slice(i, i + 2), 16) / 255,
  );
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    delta = max - min,
    light = (max + min) / 2;
  const hue = !delta
    ? 0
    : max === r
      ? (((g - b) / delta + 6) % 6) * 60
      : max === g
        ? ((b - r) / delta + 2) * 60
        : ((r - g) / delta + 4) * 60;
  if (delta < 0.015 && light > 0.3) return hex;
  // Warm red/neutral Omerta surfaces become ocean blue. Light-mode greens
  // become gold; semantic blue and equipped game art are not hue-shifted.
  let target;
  if (delta < 0.015 || hue < 48 || hue > 330) target = 210;
  else if (hue >= 70 && hue < 170) target = 46;
  else return hex;
  const sat =
    delta < 0.015
      ? 0.32
      : Math.min(0.85, delta / (1 - Math.abs(2 * light - 1)));
  return `hsl(${target} ${Math.round(sat * 100)}% ${Math.round(light * 100)}%)`;
}
function tintCss(css) {
  return css
    .replace(/#[\da-f]{6}\b|#[\da-f]{3}\b/gi, tint)
    .replace(
      /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/g,
      (all, r, g, b, a) => {
        const color = tint(
          "#" +
            [r, g, b]
              .map((v) => Number(v).toString(16).padStart(2, "0"))
              .join(""),
        );
        return a === undefined
          ? color
          : `color-mix(in srgb, ${color} ${Number(a) * 100}%, transparent)`;
      },
    );
}
function stripRestrictedMarkup(source) {
  let html = String(source || "");
  // These controls are part of the shared Omerta document, but must not be
  // shipped in the Atlantis DOM at all. Route and response policy below is a
  // second boundary for clients that do not execute the browser helpers.
  html = html
    .replace(/<div\b[^>]*\bid="chasterArcadeContext"[^>]*>[\s\S]*?<\/div>/gi, "")
    .replace(/<div class="setting-item">\s*<span class="setting-label">18\+ Mode<\/span>\s*<button\b[^>]*\bid="adultModeSettingBtn"[^>]*>[\s\S]*?<\/button>\s*<\/div>/gi, "")
    .replace(/<button\b[^>]*\bid="adultToggle"[^>]*>[\s\S]*?<\/button>/gi, "")
    .replace(/<div id="ageModal" class="age-modal"[^>]*>[\s\S]*?(?=<div class="command-palette-overlay")/i, "")
    .replace(/<button\b[^>]*data-chat-channel="(?:nsfw|trade)"[^>]*>[\s\S]*?<\/button>/gi, "")
    .replace(/<div class="setting-item">\s*<span class="setting-label">Alyx Guide<\/span>[\s\S]*?<\/div>/gi, "")
    .replace(/<div class="setting-item chaster-mode-setting"[^>]*>[\s\S]*?<input\b[^>]*\bid="chasterModeSetting"[^>]*>\s*<\/div>/gi, "")
    .replace(/<div[^>]*id="adultConnectionsSection"[^>]*>[\s\S]*?<\/div>/gi, "")
    .replace(/<button\b[^>]*\bid="assistantToggle"[^>]*>[\s\S]*?<\/button>/gi, "")
    .replace(/<aside\b[^>]*\bid="omertaAssistant"[^>]*>[\s\S]*?<\/aside>/gi, "")
    .replace(/<button\b[^>]*\bid="tabInfo"[^>]*>[\s\S]*?<\/button>/gi, "")
    .replace(/<button\b[^>]*\bid="tabAuction"[^>]*>[\s\S]*?<\/button>/gi, "")
    .replace(/<section class="inventory-section community-trades-section"[^>]*>[\s\S]*?<\/section>/gi, "")
    .replace(/<div id="infoView" style="display: none;">[\s\S]*?(?=<div id="profileView")/i, '<div id="infoView" style="display: none;"></div>\n        ')
    .replace(/Alyx, the Traitor Fox|Alyx Gallery|Alyx Guide|Message Alyx(?:…)?/g, "Community Guide");
  return html;
}
let cachedSource, cachedHtml;
function render(source) {
  if (source === cachedSource) return cachedHtml;
  const config = JSON.stringify({
    product: "atlantis",
    items: [...policy.itemIds],
    reactions: policy.reactionEntries,
    topics,
  });
  let html = stripRestrictedMarkup(source)
    .replace(
      /<style>([\s\S]*?)<\/style>/g,
      (_, css) => `<style>${tintCss(css)}</style>`,
    )
    .replace(/\bOmerta\b/g, "Atlantis")
    .replace(/<div class="typing-training-links">[\s\S]*?<\/div>/g, "")
    .replace(/OMERTA/g, "ATLANTIS")
    .replace(/CrabCoin Arcade/g, "Atlantis Arcade")
    .replace(/CrabCoin/g, "Coins")
    .replace(/ILLICIT ACCOUNT/g, "ATLANTIS ACCOUNT")
    .replace(/Illicit account/g, "Atlantis account")
    .replace(
      /Steam, Google, Chaster, e621, Lovense, PiShock, and similar links/g,
      "Steam, Google, Discord, and Twitch links",
    )
    .replace(
      /https:\/\/illicit\.up\.railway\.app/g,
      "https://ill.up.railway.app",
    )
    .replace(
      /<link rel="(?:icon|apple-touch-icon)"[^>]*>/g,
      '<link rel="icon" type="image/svg+xml" href="/atlantis-icon.svg">',
    )
    .replace(/(<span class="zap-logo"[^>]*>)[^<]*(<\/span>)/g, "$1🔱$2")
    .replace(
      "Ping the zap: one coin, with a 15% chance of five coins",
      "Ping the trident: one coin per confirmed click",
    )
    .replace(/15% chance of five coins/g, "one coin per click");
  html = html.replace(
    "<head>",
    `<head><script>window.ATLANTIS_PROFILE=${config};window.ATLANTIS_SFW=true;</script>`,
  );
  html = html.replace(
    "</head>",
    `<style>${fs.readFileSync(path.join(__dirname, "atlantis-interface.css"), "utf8")}</style></head>`,
  );
  html = html.replace(
    "</body>",
    `<script>${fs.readFileSync(path.join(__dirname, "atlantis-client.js"), "utf8")}</script></body>`,
  );
  cachedSource = source;
  cachedHtml = html;
  return html;
}
const topics = [
  {
    id: "arcade",
    title: "Play",
    text: "Play Typing and Pool, invite a friend to Chess, join the live Feed arena, or paint the Place world map. There are no entry wagers. A confirmed Place pixel costs one coin.",
  },
  {
    id: "coins",
    title: "Coins and rewards",
    text: "Your Atlantis balance belongs to this network only. Claim 100 daily coins, plus a 1% daily streak bonus per consecutive day, capped at 30%. Verified activity earns other rewards. The trident awards one coin per confirmed signed-in click.",
  },
  {
    id: "inventory",
    title: "Your collection",
    text: "Buy reviewed cosmetics for a shown price, equip them in Inventory, inspect condition and repair eligible items. Random exchanges and paid mystery prizes are unavailable on Atlantis.",
  },
  {
    id: "webfishing",
    title: "WEBFISHING",
    text: "Browse the WEBFISHING library entry. The external game bridge is not available yet.",
  },
  {
    id: "b1",
    title: "B1 and SAR",
    text: "Link Steam to verify your B1 inventory and Super Animal Royale level. Refresh them in your profile to receive bonuses on eligible game earnings.",
  },
  {
    id: "chat",
    title: "Community chat",
    text: "Open the chat bar at the bottom to join. Sign in to send messages, use standard reactions and browse G-rated GIPHY GIFs. Be respectful. Pasted links and unreviewed provider emotes are unavailable. Moderators can hide messages and ban accounts.",
  },
];
// Staff moderation panel (/admin/chat): Atlantis branding, ocean palette, no
// #trade/#nsfw anywhere in the markup, plus the Place cleanup tab.
const chatAdminProduct = {
  name: "Atlantis",
  place: true,
  excludedChannels: ["trade", "nsfw"],
  render(file, read) {
    if (file === "style.css") return tintCss(read());
    if (file !== "index.html") return null;
    return read()
      .replace(/<option value="(?:trade|nsfw)"[^>]*>[^<]*<\/option>/g, "")
      .replace(/<span class="mark">[^<]*<\/span> Omerta/, '<span class="mark">🔱</span> Atlantis')
      .replace(/>Open Omerta</g, ">Open Atlantis<");
  },
};
module.exports = { render, tintCss, stripRestrictedMarkup, icon, topics, chatAdminProduct };
