'use strict';

// LockLink's game list. Status is what this repository can do today.
// Marks are original line icons. Game names are the names players use.
// Official logos and favicons are left out: the trademarks are not licensed
// for this app.

const STATUS_LABEL = Object.freeze({
  working: 'Working',
  beta: 'Beta',
  'coming-soon': 'Coming soon'
});

const GAMES = Object.freeze([
  {
    id: 'cs2',
    name: 'Counter-Strike 2',
    status: 'working',
    officialLogo: false,
    summary: 'Live on this PC.',
    note: 'This app listens to Valve Game State Integration and the local console log, and can confirm a Zeus death from calibrated playback. An Omerta-linked device can also settle a match summary. The crosshair is a neutral mark, not a Valve logo.'
  },
  {
    id: 'gmod',
    name: "Garry's Mod",
    status: 'beta',
    officialLogo: false,
    summary: "Garry's Lock server addon.",
    note: "Garry's Lock is already in the repo: opted-in events, rules, a timer HUD, and Chaster time. A server owner installs the addon. This window does not run a Garry's Mod server. Until migration 20261018052000_garrys_lock_rules.sql is applied, the bridge still returns a timer and an empty opt-in list. That migration is not applied from this app."
  },
  {
    id: 'webfishing',
    name: 'WEBFISHING',
    status: 'beta',
    officialLogo: false,
    summary: 'Separate GDWeave bridge.',
    note: 'ResupplyLocker for WEBFISHING is a public GDWeave mod with cloud saves, a server-side wallet, and a sanitized Locked Launch status written into its own bridge file. The mod never receives a Chaster token. This desktop app does not inject into the game; the mod is installed on its own.'
  },
  {
    id: 'tf2',
    name: 'Team Fortress 2',
    status: 'beta',
    officialLogo: false,
    summary: 'Logs and demos on the server.',
    note: 'Peen Fortress scores logs.tf, demos.tf, uploads, and an optional SourceMod bridge for an active Locked Launch session. A signed local companion that watches tf/demos is not built, so this app does not read TF2 demos yet.'
  },
  {
    id: 'css',
    name: 'Counter-Strike: Source',
    status: 'beta',
    officialLogo: false,
    summary: 'Opt-in server plugin.',
    note: 'A SourceMod plugin reports players who opted into one server. There is no demo parser, and a player recording does not auto-apply. The classic tables ship as migration 20261018051000_chasterstrike_classic_counterstrike.sql, which the API does not run at boot.'
  },
  {
    id: 'cs16',
    name: 'Counter-Strike 1.6',
    status: 'beta',
    officialLogo: false,
    summary: 'Opt-in AMXX plugin.',
    note: 'An AMX Mod X plugin reports opted-in players over HTTPS. GoldSrc demos are not parsed. Scoring uses the same classic rules and the same unapplied migration as Counter-Strike: Source.'
  },
  {
    id: 'destiny2',
    name: 'Destiny 2',
    status: 'coming-soon',
    officialLogo: false,
    summary: 'Bungie sign-in only.',
    note: 'Omerta can link a Bungie.net account with the official OAuth endpoints. Nothing in this repo calls Destiny 2 profile, activity, or post-game methods, and this app has no Bungie API key. Match actions are not live.'
  },
  {
    id: 'marathon',
    name: 'MARATHON',
    status: 'coming-soon',
    officialLogo: false,
    summary: 'No shared Bungie API.',
    note: 'The Bungie.net API behind that sign-in is the Destiny 2 platform API. Bungie has not published a Marathon API, and Marathon stats are not on the Destiny 2 endpoints, so the Destiny login cannot be reused for Marathon matches.'
  },
  {
    id: 'minecraft',
    name: 'Minecraft',
    status: 'coming-soon',
    officialLogo: false,
    summary: 'Economy adapters only.',
    note: 'Paper, Fabric, Forge, and Bedrock sources in the repo talk to the coin API. They do not report lock time, and this app does not bundle them.'
  }
]);

const ICONS = Object.freeze({
  cs2: '<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v3.2M12 18.3v3.2M2.5 12h3.2M18.3 12h3.2"/>',
  gmod: '<path d="M4.5 9.5h15v9h-15z"/><path d="M8 9.5V6.5h8v3"/>',
  webfishing: '<path d="M3.5 13c3.2-5 7-5.2 11.2-.4-3.4 1.8-7.2 1.8-11.2.4z"/><path d="M14.6 12.6l5-2.2-5-1.6"/>',
  tf2: '<path d="M6 10.5 12 6l6 4.5"/><path d="M6 16.5 12 12l6 4.5"/>',
  css: '<circle cx="12" cy="12" r="7"/><path d="M12 8.5v7M8.5 12h7"/>',
  cs16: '<path d="M6 6h4.5v4.5H6zM13.5 6H18v4.5h-4.5zM6 13.5h4.5V18H6zM13.5 13.5H18V18h-4.5z"/>',
  destiny2: '<path d="M12 4.5 18.5 8v8L12 19.5 5.5 16V8z"/>',
  marathon: '<path d="M5 16.5c2.2-4 4-6.2 6.2-6.2 1.6 0 2.6.8 3.6 2.2"/><path d="M14.2 10.2 18 8.8l-.4 3.6"/><path d="M7 18.5h10"/>',
  minecraft: '<path d="M12 4.5 19 8.5 12 12.5 5 8.5z"/><path d="M5 8.5V15.5L12 19.5 19 15.5V8.5"/><path d="M12 12.5V19.5"/>'
});

function icon(id) {
  const body = ICONS[id] || '<circle cx="12" cy="12" r="6"/>';
  return `<svg class="game-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

function statusLabel(status) {
  return STATUS_LABEL[status] || 'Coming soon';
}

function gameById(id) {
  return GAMES.find(game => game.id === id) || null;
}

const api = { GAMES, ICONS, STATUS_LABEL, gameById, icon, statusLabel };

(function attach(root) {
  if (root) root.LockLinkGames = api;
}(typeof globalThis !== 'undefined' ? globalThis : null));

if (typeof module === 'object' && module.exports) module.exports = api;
