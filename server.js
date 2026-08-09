const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const compression = require('compression');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const DiscordStrategy = require('passport-discord').Strategy;
const crypto = require('crypto');
const http = require('http');
const WebSocket = require('ws');
const Busboy = require('busboy');
const { execFile } = require('child_process');
const { lookup } = require('dns').promises;
const fs = require('fs');
const { isIP } = require('net');
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const QRCode = require('qrcode');
const createIntegrationDownloads = require('./support/integration-downloads');
const {
  buildOtpAuthUri,
  generateTotpSecret,
  verifyTotpCode
} = require('./support/auth/totp');
const { buildPunishmentPlan, isPunishmentPreset } = require('./support/chasterstrike/rules');
const {
  maskCs2ShareCode,
  normalizeCs2ShareCode: normalizeCs2ShareCodeValue,
  normalizeSteamGameAuthCode,
  parseRetryAfterMs,
  secretFingerprint
} = require('./support/chasterstrike/share-codes');
const execFileAsync = promisify(execFile);
let rateLimitMiddlewareFactory = null;
let body = null;
let validationResult = null;
let cron = null;
try {
  rateLimitMiddlewareFactory = require('express-rate-limit');
} catch (err) {
  console.warn('express-rate-limit not installed; using in-memory fallback limits.');
}
try {
  ({ body, validationResult } = require('express-validator'));
} catch (err) {
  console.warn('express-validator not installed; using local validation only.');
}
try {
  cron = require('node-cron');
} catch (err) {
  console.warn('node-cron not installed; scheduled jobs disabled.');
}

// Express 4 does not catch rejections thrown by async route handlers, and
// Node terminates the process on any unhandled rejection/exception by
// default. With ~100+ async handlers in this file (many calling third-party
// APIs like Steam), a single transient failure - e.g. a Steam inventory
// lookup timing out during login - would otherwise take the whole server
// down for every connected player. Log and keep serving instead of crashing.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection (server staying up):', reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception (server staying up):', err);
});

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const startedAt = Date.now();
const mainHtmlPath = path.join(__dirname, 'index.html');
const manifestPath = path.join(__dirname, 'manifest.webmanifest');

function sendFrontendMissingPage(res) {
  res.status(503).type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>OMERTA frontend missing</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #050505;
      color: #FFCCCC;
      font-family: "Segoe UI", Tahoma, Verdana, Arial, sans-serif;
    }
    .panel {
      width: min(560px, calc(100vw - 32px));
      background: #1A1A1A;
      border: 1px solid #8B0000;
      border-radius: 20px;
      box-shadow: 0 10px 30px rgba(255, 0, 0, 0.2);
      overflow: hidden;
    }
    .header {
      background: linear-gradient(145deg, #8B0000, #330000);
      color: #FFF;
      padding: 12px 16px;
      font-weight: 700;
    }
    .body {
      padding: 18px;
      line-height: 1.5;
    }
    code {
      color: #FF8888;
    }
    a {
      color: #FF8888;
    }
  </style>
</head>
<body>
  <div class="panel">
    <div class="header">⚡ OMERTA</div>
    <div class="body">
      <strong>The API is online, but <code>index.html</code> is missing from this deployment.</strong><br>
      Add <code>index.html</code> beside <code>server.js</code> and redeploy so mmm.page can load the widget instead of a blank embed.
    </div>
  </div>
</body>
</html>`);
}

app.set('trust proxy', 1);

const {
  DATABASE_URL,
  SUPABASE_DB_URL,
  POSTGRES_URL,
  DATABASE_SSL = 'true',
  STEAM_API_KEY: STEAM_API_KEY_ENV,
  STEAM_WEB_API_KEY,
  STEAM_KEY,
  STEAM_AUTH_API_KEY,
  STEAM_PUBLISHER_API_KEY,
  STEAM_CALLBACK_URL: STEAM_CALLBACK_URL_ENV,
  STEAM_REALM: STEAM_REALM_ENV,
  GOOGLE_CLIENT_ID: GOOGLE_CLIENT_ID_ENV,
  GOOGLE_CLIENT_SECRET: GOOGLE_CLIENT_SECRET_ENV,
  GOOGLE_OAUTH_CLIENT_ID,
  GOOGLE_OAUTH_CLIENT_SECRET,
  OAUTH_GOOGLE_CLIENT_ID,
  OAUTH_GOOGLE_CLIENT_SECRET,
  GOOGLE_CALLBACK,
  GOOGLE_REDIRECT_URI,
  GOOGLE_CALLBACK_URL: GOOGLE_CALLBACK_URL_ENV,
  DISCORD_CLIENT_ID: DISCORD_CLIENT_ID_ENV,
  DISCORD_CLIENT_SECRET: DISCORD_CLIENT_SECRET_ENV,
  DISCORD_OAUTH_CLIENT_ID,
  DISCORD_OAUTH_CLIENT_SECRET,
  OAUTH_DISCORD_CLIENT_ID,
  OAUTH_DISCORD_CLIENT_SECRET,
  DISCORD_CALLBACK,
  DISCORD_REDIRECT_URI,
  DISCORD_CALLBACK_URL: DISCORD_CALLBACK_URL_ENV,
  CHASTER_CLIENT_ID: CHASTER_CLIENT_ID_ENV,
  CHASTER_CLIENT_SECRET: CHASTER_CLIENT_SECRET_ENV,
  CHASTER_OAUTH_CLIENT_ID,
  CHASTER_OAUTH_CLIENT_SECRET,
  OAUTH_CHASTER_CLIENT_ID,
  OAUTH_CHASTER_CLIENT_SECRET,
  CHASTER_CALLBACK,
  CHASTER_REDIRECT_URI,
  CHASTER_CALLBACK_URL: CHASTER_CALLBACK_URL_ENV,
  CHASTER_OAUTH_SCOPE,
  CHASTER_API_URL = 'https://api.chaster.app',
  CS2_DEMO_RESOLVER_URL,
  CS2_DEMO_RESOLVER_TOKEN,
  MAX_CS2_DEMO_BYTES,
  REDDIT_CLIENT_ID: REDDIT_CLIENT_ID_ENV,
  REDDIT_CLIENT_SECRET: REDDIT_CLIENT_SECRET_ENV,
  REDDIT_OAUTH_CLIENT_ID,
  REDDIT_OAUTH_CLIENT_SECRET,
  OAUTH_REDDIT_CLIENT_ID,
  OAUTH_REDDIT_CLIENT_SECRET,
  REDDIT_CALLBACK,
  REDDIT_REDIRECT_URI,
  REDDIT_CALLBACK_URL: REDDIT_CALLBACK_URL_ENV,
  TWITCH_CLIENT_ID: TWITCH_CLIENT_ID_ENV,
  TWITCH_CLIENT_SECRET: TWITCH_CLIENT_SECRET_ENV,
  TWITCH_OAUTH_CLIENT_ID,
  TWITCH_OAUTH_CLIENT_SECRET,
  TWITCH_CALLBACK,
  TWITCH_REDIRECT_URI,
  TWITCH_CALLBACK_URL: TWITCH_CALLBACK_URL_ENV,
  KICK_CLIENT_ID: KICK_CLIENT_ID_ENV,
  KICK_CLIENT_SECRET: KICK_CLIENT_SECRET_ENV,
  KICK_OAUTH_CLIENT_ID,
  KICK_OAUTH_CLIENT_SECRET,
  KICK_CALLBACK,
  KICK_REDIRECT_URI,
  KICK_CALLBACK_URL: KICK_CALLBACK_URL_ENV,
  XBOX_CLIENT_ID: XBOX_CLIENT_ID_ENV,
  XBOX_CLIENT_SECRET: XBOX_CLIENT_SECRET_ENV,
  MICROSOFT_CLIENT_ID,
  MICROSOFT_CLIENT_SECRET,
  XBOX_CALLBACK,
  XBOX_REDIRECT_URI,
  XBOX_CALLBACK_URL: XBOX_CALLBACK_URL_ENV,
  EPIC_CLIENT_ID: EPIC_CLIENT_ID_ENV,
  EPIC_CLIENT_SECRET: EPIC_CLIENT_SECRET_ENV,
  EPIC_OAUTH_CLIENT_ID,
  EPIC_OAUTH_CLIENT_SECRET,
  EPIC_CALLBACK,
  EPIC_REDIRECT_URI,
  EPIC_CALLBACK_URL: EPIC_CALLBACK_URL_ENV,
  ROBLOX_CLIENT_ID: ROBLOX_CLIENT_ID_ENV,
  ROBLOX_CLIENT_SECRET: ROBLOX_CLIENT_SECRET_ENV,
  ROBLOX_OAUTH_CLIENT_ID,
  ROBLOX_OAUTH_CLIENT_SECRET,
  ROBLOX_CALLBACK,
  ROBLOX_REDIRECT_URI,
  ROBLOX_CALLBACK_URL: ROBLOX_CALLBACK_URL_ENV,
  FACEBOOK_CLIENT_ID: FACEBOOK_CLIENT_ID_ENV,
  FACEBOOK_CLIENT_SECRET: FACEBOOK_CLIENT_SECRET_ENV,
  FACEBOOK_OAUTH_CLIENT_ID,
  FACEBOOK_OAUTH_CLIENT_SECRET,
  FACEBOOK_CALLBACK,
  FACEBOOK_REDIRECT_URI,
  FACEBOOK_CALLBACK_URL: FACEBOOK_CALLBACK_URL_ENV,
  GOG_CLIENT_ID: GOG_CLIENT_ID_ENV,
  GOG_CLIENT_SECRET: GOG_CLIENT_SECRET_ENV,
  GOG_OAUTH_CLIENT_ID,
  GOG_OAUTH_CLIENT_SECRET,
  GOG_CALLBACK,
  GOG_REDIRECT_URI,
  GOG_CALLBACK_URL: GOG_CALLBACK_URL_ENV,
  GOG_AUTHORIZATION_URL,
  GOG_TOKEN_URL,
  GOG_USERINFO_URL,
  X_CLIENT_ID: X_CLIENT_ID_ENV,
  X_CLIENT_SECRET: X_CLIENT_SECRET_ENV,
  X_OAUTH_CLIENT_ID,
  X_OAUTH_CLIENT_SECRET,
  X_CALLBACK,
  X_REDIRECT_URI,
  X_CALLBACK_URL: X_CALLBACK_URL_ENV,
  GITHUB_CLIENT_ID: GITHUB_CLIENT_ID_ENV,
  GITHUB_CLIENT_SECRET: GITHUB_CLIENT_SECRET_ENV,
  GITHUB_OAUTH_CLIENT_ID,
  GITHUB_OAUTH_CLIENT_SECRET,
  GITHUB_CALLBACK,
  GITHUB_REDIRECT_URI,
  GITHUB_CALLBACK_URL: GITHUB_CALLBACK_URL_ENV,
  SPOTIFY_CLIENT_ID,
  SPOTIFY_CLIENT_SECRET,
  SPOTIFY_CALLBACK_URL: SPOTIFY_CALLBACK_URL_ENV,
  SOUNDCLOUD_CLIENT_ID,
  SOUNDCLOUD_CLIENT_SECRET,
  SOUNDCLOUD_CALLBACK_URL: SOUNDCLOUD_CALLBACK_URL_ENV,
  YANDEX_CLIENT_ID,
  YANDEX_CLIENT_SECRET,
  YANDEX_CALLBACK_URL: YANDEX_CALLBACK_URL_ENV,
  VK_CLIENT_ID,
  VK_CALLBACK_URL: VK_CALLBACK_URL_ENV,
  BATTLENET_CLIENT_ID,
  BATTLENET_CLIENT_SECRET,
  BATTLENET_CALLBACK_URL: BATTLENET_CALLBACK_URL_ENV,
  OSU_CLIENT_ID,
  OSU_CLIENT_SECRET,
  OSU_CALLBACK_URL: OSU_CALLBACK_URL_ENV,
  STRAVA_CLIENT_ID,
  STRAVA_CLIENT_SECRET,
  STRAVA_CALLBACK_URL: STRAVA_CALLBACK_URL_ENV,
  BITBUCKET_CLIENT_ID,
  BITBUCKET_CLIENT_SECRET,
  BITBUCKET_CALLBACK_URL: BITBUCKET_CALLBACK_URL_ENV,
  PATREON_CLIENT_ID,
  PATREON_CLIENT_SECRET,
  PATREON_CALLBACK_URL: PATREON_CALLBACK_URL_ENV,
  TIKTOK_CLIENT_KEY,
  TIKTOK_CLIENT_SECRET,
  TIKTOK_CALLBACK_URL: TIKTOK_CALLBACK_URL_ENV,
  RADIO_BROWSER_API_BASE_URL,
  BSKY_CLIENT_ID,
  BSKY_CLIENT_SECRET,
  BSKY_CALLBACK,
  BSKY_REDIRECT_URI,
  BSKY_CALLBACK_URL: BSKY_CALLBACK_URL_ENV,
  PRIVY_APP_ID,
  PRIVY_APP_SECRET,
  PRIVY_CLIENT_ID,
  PRIVY_CLIENT_SECRET,
  OPENAI_API_KEY,
  OPENAI_MODEL,
  ANTHROPIC_API_KEY,
  ANTHROPIC_MODEL,
  DEEPSEEK_API_KEY,
  DEEPSEEK_MODEL,
  XAI_API_KEY,
  XAI_MODEL,
  GROK_API_KEY,
  GROK_MODEL,
  AI_OPINION_DEFAULT_PROVIDER,
  API_BASE_URL,
  PUBLIC_API_URL,
  RAILWAY_PUBLIC_DOMAIN,
  ALLOWED_ORIGINS = '',
  FRONTEND_URL = 'https://illicit.page',
  API_SECRET,
  SESSION_SECRET,
  WEB_SESSION_TTL_DAYS,
  WEBFISHING_TOKEN_TTL_DAYS,
  WEBFISHING_DAILY_CREDIT_CAP,
  WEBFISHING_MAX_MUTATION,
  WEBFISHING_STEAM_APP_ID,
  WEBFISHING_STEAM_PUBLISHER_API_KEY,
  SAR_STATS_API_BASE_URL,
  SAR_LEVEL_BONUS_PER_LEVEL,
  SAR_LEVEL_BONUS_MAX,
  SAR_LEVEL_CACHE_HOURS,
  PORT = 3000
} = process.env;

const DATABASE_CONNECTION_URL = DATABASE_URL || SUPABASE_DB_URL || POSTGRES_URL;
const STEAM_API_KEY = STEAM_API_KEY_ENV || STEAM_WEB_API_KEY || STEAM_KEY || '';
const STEAM_TICKET_API_KEY = WEBFISHING_STEAM_PUBLISHER_API_KEY || STEAM_PUBLISHER_API_KEY || STEAM_AUTH_API_KEY || STEAM_API_KEY;
const GOOGLE_CLIENT_ID = GOOGLE_CLIENT_ID_ENV || GOOGLE_OAUTH_CLIENT_ID || OAUTH_GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = GOOGLE_CLIENT_SECRET_ENV || GOOGLE_OAUTH_CLIENT_SECRET || OAUTH_GOOGLE_CLIENT_SECRET || '';
const GOOGLE_PROFILE_SCOPES = Object.freeze([
  'profile',
  'email',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/games_lite'
]);
const GOOGLE_PROFILE_CONNECTION_SERVICES = Object.freeze(['youtube', 'googleplay']);
const DISCORD_CLIENT_ID = DISCORD_CLIENT_ID_ENV || DISCORD_OAUTH_CLIENT_ID || OAUTH_DISCORD_CLIENT_ID || '';
const DISCORD_CLIENT_SECRET = DISCORD_CLIENT_SECRET_ENV || DISCORD_OAUTH_CLIENT_SECRET || OAUTH_DISCORD_CLIENT_SECRET || '';
const CHASTER_CLIENT_ID = CHASTER_CLIENT_ID_ENV || CHASTER_OAUTH_CLIENT_ID || OAUTH_CHASTER_CLIENT_ID || '';
const CHASTER_CLIENT_SECRET = CHASTER_CLIENT_SECRET_ENV || CHASTER_OAUTH_CLIENT_SECRET || OAUTH_CHASTER_CLIENT_SECRET || '';
const REDDIT_CLIENT_ID = REDDIT_CLIENT_ID_ENV || REDDIT_OAUTH_CLIENT_ID || OAUTH_REDDIT_CLIENT_ID || '';
const REDDIT_CLIENT_SECRET = REDDIT_CLIENT_SECRET_ENV || REDDIT_OAUTH_CLIENT_SECRET || OAUTH_REDDIT_CLIENT_SECRET || '';
const TWITCH_CLIENT_ID = TWITCH_CLIENT_ID_ENV || TWITCH_OAUTH_CLIENT_ID || '';
const TWITCH_CLIENT_SECRET = TWITCH_CLIENT_SECRET_ENV || TWITCH_OAUTH_CLIENT_SECRET || '';
const KICK_CLIENT_ID = KICK_CLIENT_ID_ENV || KICK_OAUTH_CLIENT_ID || '';
const KICK_CLIENT_SECRET = KICK_CLIENT_SECRET_ENV || KICK_OAUTH_CLIENT_SECRET || '';
const XBOX_CLIENT_ID = XBOX_CLIENT_ID_ENV || MICROSOFT_CLIENT_ID || '';
const XBOX_CLIENT_SECRET = XBOX_CLIENT_SECRET_ENV || MICROSOFT_CLIENT_SECRET || '';
const EPIC_CLIENT_ID = EPIC_CLIENT_ID_ENV || EPIC_OAUTH_CLIENT_ID || '';
const EPIC_CLIENT_SECRET = EPIC_CLIENT_SECRET_ENV || EPIC_OAUTH_CLIENT_SECRET || '';
const ROBLOX_CLIENT_ID = ROBLOX_CLIENT_ID_ENV || ROBLOX_OAUTH_CLIENT_ID || '';
const ROBLOX_CLIENT_SECRET = ROBLOX_CLIENT_SECRET_ENV || ROBLOX_OAUTH_CLIENT_SECRET || '';
const FACEBOOK_CLIENT_ID = FACEBOOK_CLIENT_ID_ENV || FACEBOOK_OAUTH_CLIENT_ID || '';
const FACEBOOK_CLIENT_SECRET = FACEBOOK_CLIENT_SECRET_ENV || FACEBOOK_OAUTH_CLIENT_SECRET || '';
const GOG_CLIENT_ID = GOG_CLIENT_ID_ENV || GOG_OAUTH_CLIENT_ID || '';
const GOG_CLIENT_SECRET = GOG_CLIENT_SECRET_ENV || GOG_OAUTH_CLIENT_SECRET || '';
const X_CLIENT_ID = X_CLIENT_ID_ENV || X_OAUTH_CLIENT_ID || '';
const X_CLIENT_SECRET = X_CLIENT_SECRET_ENV || X_OAUTH_CLIENT_SECRET || '';
const GITHUB_CLIENT_ID = GITHUB_CLIENT_ID_ENV || GITHUB_OAUTH_CLIENT_ID || '';
const GITHUB_CLIENT_SECRET = GITHUB_CLIENT_SECRET_ENV || GITHUB_OAUTH_CLIENT_SECRET || '';
const BSKY_OAUTH_CLIENT_ID = BSKY_CLIENT_ID || '';
const BSKY_OAUTH_CLIENT_SECRET = BSKY_CLIENT_SECRET || '';
const PRIVY_AUTH_APP_ID = PRIVY_APP_ID || PRIVY_CLIENT_ID || '';
const PRIVY_AUTH_SECRET = PRIVY_APP_SECRET || PRIVY_CLIENT_SECRET || '';
const WALLETCONNECT_PROJECT_ID = String(process.env.WALLETCONNECT_PROJECT_ID || '').trim();
const RIOT_CLIENT_ID = String(process.env.RIOT_CLIENT_ID || process.env.RIOT_RSO_CLIENT_ID || '').trim();
const RIOT_CLIENT_SECRET = String(process.env.RIOT_CLIENT_SECRET || process.env.RIOT_RSO_CLIENT_SECRET || '').trim();
const GITLAB_CLIENT_ID = String(process.env.GITLAB_CLIENT_ID || '').trim();
const GITLAB_CLIENT_SECRET = String(process.env.GITLAB_CLIENT_SECRET || '').trim();
const DIGITALOCEAN_CLIENT_ID = String(process.env.DIGITALOCEAN_CLIENT_ID || '').trim();
const DIGITALOCEAN_CLIENT_SECRET = String(process.env.DIGITALOCEAN_CLIENT_SECRET || '').trim();
const HEROKU_CLIENT_ID = String(process.env.HEROKU_CLIENT_ID || '').trim();
const HEROKU_CLIENT_SECRET = String(process.env.HEROKU_CLIENT_SECRET || '').trim();
const LINKEDIN_CLIENT_ID = String(process.env.LINKEDIN_CLIENT_ID || '').trim();
const LINKEDIN_CLIENT_SECRET = String(process.env.LINKEDIN_CLIENT_SECRET || '').trim();
const ENTRA_CLIENT_ID = String(process.env.ENTRA_CLIENT_ID || process.env.AZURE_AD_CLIENT_ID || '').trim();
const ENTRA_CLIENT_SECRET = String(process.env.ENTRA_CLIENT_SECRET || process.env.AZURE_AD_CLIENT_SECRET || '').trim();
const SLACK_CLIENT_ID = String(process.env.SLACK_CLIENT_ID || '').trim();
const SLACK_CLIENT_SECRET = String(process.env.SLACK_CLIENT_SECRET || '').trim();
const ATLASSIAN_CLIENT_ID = String(process.env.ATLASSIAN_CLIENT_ID || '').trim();
const ATLASSIAN_CLIENT_SECRET = String(process.env.ATLASSIAN_CLIENT_SECRET || '').trim();
const STRIPE_CONNECT_CLIENT_ID = String(process.env.STRIPE_CONNECT_CLIENT_ID || '').trim();
const STRIPE_CONNECT_CLIENT_SECRET = String(process.env.STRIPE_CONNECT_CLIENT_SECRET || process.env.STRIPE_SECRET_KEY || '').trim();
const PAYPAL_CLIENT_ID = String(process.env.PAYPAL_CLIENT_ID || '').trim();
const PAYPAL_CLIENT_SECRET = String(process.env.PAYPAL_CLIENT_SECRET || '').trim();
const COINBASE_CLIENT_ID = String(process.env.COINBASE_CLIENT_ID || '').trim();
const COINBASE_CLIENT_SECRET = String(process.env.COINBASE_CLIENT_SECRET || '').trim();
const PINTEREST_CLIENT_ID = String(process.env.PINTEREST_CLIENT_ID || '').trim();
const PINTEREST_CLIENT_SECRET = String(process.env.PINTEREST_CLIENT_SECRET || '').trim();
const LINE_CLIENT_ID = String(process.env.LINE_CLIENT_ID || '').trim();
const LINE_CLIENT_SECRET = String(process.env.LINE_CLIENT_SECRET || '').trim();
const APPLE_CLIENT_ID = String(process.env.APPLE_CLIENT_ID || '').trim();
const APPLE_CLIENT_SECRET = String(process.env.APPLE_CLIENT_SECRET || '').trim();
const BUNGIE_CLIENT_ID = String(process.env.BUNGIE_CLIENT_ID || '').trim();
const BUNGIE_CLIENT_SECRET = String(process.env.BUNGIE_CLIENT_SECRET || '').trim();
const EVE_CLIENT_ID = String(process.env.EVE_CLIENT_ID || '').trim();
const EVE_CLIENT_SECRET = String(process.env.EVE_CLIENT_SECRET || '').trim();
const HUGGINGFACE_CLIENT_ID = String(process.env.HUGGINGFACE_CLIENT_ID || '').trim();
const HUGGINGFACE_CLIENT_SECRET = String(process.env.HUGGINGFACE_CLIENT_SECRET || '').trim();
const NETLIFY_CLIENT_ID = String(process.env.NETLIFY_CLIENT_ID || '').trim();
const NETLIFY_CLIENT_SECRET = String(process.env.NETLIFY_CLIENT_SECRET || '').trim();
const LINEAR_CLIENT_ID = String(process.env.LINEAR_CLIENT_ID || '').trim();
const LINEAR_CLIENT_SECRET = String(process.env.LINEAR_CLIENT_SECRET || '').trim();
const SCHOOL42_CLIENT_ID = String(process.env.SCHOOL42_CLIENT_ID || process.env.FORTYTWO_CLIENT_ID || '').trim();
const SCHOOL42_CLIENT_SECRET = String(process.env.SCHOOL42_CLIENT_SECRET || process.env.FORTYTWO_CLIENT_SECRET || '').trim();
const NAVER_CLIENT_ID = String(process.env.NAVER_CLIENT_ID || '').trim();
const NAVER_CLIENT_SECRET = String(process.env.NAVER_CLIENT_SECRET || '').trim();
const KAKAO_CLIENT_ID = String(process.env.KAKAO_CLIENT_ID || '').trim();
const KAKAO_CLIENT_SECRET = String(process.env.KAKAO_CLIENT_SECRET || '').trim();
const SALESFORCE_CLIENT_ID = String(process.env.SALESFORCE_CLIENT_ID || '').trim();
const SALESFORCE_CLIENT_SECRET = String(process.env.SALESFORCE_CLIENT_SECRET || '').trim();
const NOTION_CLIENT_ID = String(process.env.NOTION_CLIENT_ID || '').trim();
const NOTION_CLIENT_SECRET = String(process.env.NOTION_CLIENT_SECRET || '').trim();
const BOX_CLIENT_ID = String(process.env.BOX_CLIENT_ID || '').trim();
const BOX_CLIENT_SECRET = String(process.env.BOX_CLIENT_SECRET || '').trim();
const DROPBOX_CLIENT_ID = String(process.env.DROPBOX_CLIENT_ID || '').trim();
const DROPBOX_CLIENT_SECRET = String(process.env.DROPBOX_CLIENT_SECRET || '').trim();
const ETSY_CLIENT_ID = String(process.env.ETSY_CLIENT_ID || process.env.ETSY_KEYSTRING || '').trim();
const ETSY_CLIENT_SECRET = String(process.env.ETSY_CLIENT_SECRET || process.env.ETSY_SHARED_SECRET || '').trim();
const OPENAI_OPINION_MODEL = OPENAI_MODEL || 'gpt-5-mini';
const ANTHROPIC_OPINION_MODEL = ANTHROPIC_MODEL || 'claude-sonnet-5';
const DEEPSEEK_OPINION_MODEL = DEEPSEEK_MODEL || 'deepseek-v4-flash';
const XAI_OPINION_API_KEY = XAI_API_KEY || GROK_API_KEY || '';
const XAI_OPINION_MODEL = XAI_MODEL || GROK_MODEL || 'grok-4.5';
const API_ORIGIN = (API_BASE_URL || PUBLIC_API_URL || (RAILWAY_PUBLIC_DOMAIN ? `https://${RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${PORT}`)).replace(/\/+$/, '');

const oauthCallbackConfigurationWarnings = [];
function resolveOAuthCallbackUrl(provider, ...candidates) {
  const expectedPath = `/auth/${provider}/callback`;
  const fallback = `${API_ORIGIN}${expectedPath}`;
  const configured = candidates.map(value => String(value || '').trim()).find(Boolean);
  if (!configured) return fallback;
  try {
    const parsed = new URL(configured);
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    if (['http:', 'https:'].includes(parsed.protocol) && pathname === expectedPath) {
      parsed.hash = '';
      return parsed.toString();
    }
  } catch (err) {
    // The warning below is intentionally provider-only so configuration secrets never enter logs or health output.
  }
  oauthCallbackConfigurationWarnings.push(provider);
  console.warn(`${provider} OAuth callback is not a callback route; using ${fallback}.`);
  return fallback;
}

const STEAM_CALLBACK_URL = resolveOAuthCallbackUrl('steam', STEAM_CALLBACK_URL_ENV);
const STEAM_REALM = (STEAM_REALM_ENV || API_ORIGIN).replace(/\/?$/, '/');
const GOOGLE_CALLBACK_URL = resolveOAuthCallbackUrl('google', GOOGLE_CALLBACK_URL_ENV, GOOGLE_CALLBACK, GOOGLE_REDIRECT_URI);
const DISCORD_CALLBACK_URL = resolveOAuthCallbackUrl('discord', DISCORD_CALLBACK_URL_ENV, DISCORD_CALLBACK, DISCORD_REDIRECT_URI);
const CHASTER_CALLBACK_URL = resolveOAuthCallbackUrl('chaster', CHASTER_CALLBACK_URL_ENV, CHASTER_CALLBACK, CHASTER_REDIRECT_URI);
const CHASTER_API_ORIGIN = String(CHASTER_API_URL || 'https://api.chaster.app').replace(/\/+$/, '');
const SAR_STATS_API_ORIGIN = String(SAR_STATS_API_BASE_URL || 'https://sar.fisk.cc/api').replace(/\/+$/, '');
const MAX_CS2_DEMO_BYTES_VALUE = Math.min(
  512 * 1024 * 1024,
  Math.max(1024 * 1024, Number(MAX_CS2_DEMO_BYTES) || 160 * 1024 * 1024)
);
let activeCs2DemoParsers = 0;
const REDDIT_CALLBACK_URL = resolveOAuthCallbackUrl('reddit', REDDIT_CALLBACK_URL_ENV, REDDIT_CALLBACK, REDDIT_REDIRECT_URI);
const TWITCH_CALLBACK_URL = resolveOAuthCallbackUrl('twitch', TWITCH_CALLBACK_URL_ENV, TWITCH_CALLBACK, TWITCH_REDIRECT_URI);
const KICK_CALLBACK_URL = resolveOAuthCallbackUrl('kick', KICK_CALLBACK_URL_ENV, KICK_CALLBACK, KICK_REDIRECT_URI);
const XBOX_CALLBACK_URL = resolveOAuthCallbackUrl('xbox', XBOX_CALLBACK_URL_ENV, XBOX_CALLBACK, XBOX_REDIRECT_URI);
const EPIC_CALLBACK_URL = resolveOAuthCallbackUrl('epic', EPIC_CALLBACK_URL_ENV, EPIC_CALLBACK, EPIC_REDIRECT_URI);
const ROBLOX_CALLBACK_URL = resolveOAuthCallbackUrl('roblox', ROBLOX_CALLBACK_URL_ENV, ROBLOX_CALLBACK, ROBLOX_REDIRECT_URI);
const FACEBOOK_CALLBACK_URL = resolveOAuthCallbackUrl('facebook', FACEBOOK_CALLBACK_URL_ENV, FACEBOOK_CALLBACK, FACEBOOK_REDIRECT_URI);
const GOG_CALLBACK_URL = resolveOAuthCallbackUrl('gog', GOG_CALLBACK_URL_ENV, GOG_CALLBACK, GOG_REDIRECT_URI);
const GOG_AUTHORIZATION_ENDPOINT = String(GOG_AUTHORIZATION_URL || '').trim();
const GOG_TOKEN_ENDPOINT = String(GOG_TOKEN_URL || '').trim();
const GOG_USERINFO_ENDPOINT = String(GOG_USERINFO_URL || '').trim();
const X_CALLBACK_URL = resolveOAuthCallbackUrl('x', X_CALLBACK_URL_ENV, X_CALLBACK, X_REDIRECT_URI);
const GITHUB_CALLBACK_URL = resolveOAuthCallbackUrl('github', GITHUB_CALLBACK_URL_ENV, GITHUB_CALLBACK, GITHUB_REDIRECT_URI);
const SPOTIFY_CALLBACK_URL = resolveOAuthCallbackUrl('spotify', SPOTIFY_CALLBACK_URL_ENV);
const SOUNDCLOUD_CALLBACK_URL = resolveOAuthCallbackUrl('soundcloud', SOUNDCLOUD_CALLBACK_URL_ENV);
const YANDEX_CALLBACK_URL = resolveOAuthCallbackUrl('yandex', YANDEX_CALLBACK_URL_ENV);
const VK_CALLBACK_URL = resolveOAuthCallbackUrl('vk', VK_CALLBACK_URL_ENV);
const BATTLENET_CALLBACK_URL = resolveOAuthCallbackUrl('battlenet', BATTLENET_CALLBACK_URL_ENV);
const OSU_CALLBACK_URL = resolveOAuthCallbackUrl('osu', OSU_CALLBACK_URL_ENV);
const STRAVA_CALLBACK_URL = resolveOAuthCallbackUrl('strava', STRAVA_CALLBACK_URL_ENV);
const BITBUCKET_CALLBACK_URL = resolveOAuthCallbackUrl('bitbucket', BITBUCKET_CALLBACK_URL_ENV);
const PATREON_CALLBACK_URL = resolveOAuthCallbackUrl('patreon', PATREON_CALLBACK_URL_ENV);
const TIKTOK_CALLBACK_URL = resolveOAuthCallbackUrl('tiktok', TIKTOK_CALLBACK_URL_ENV);
const RADIO_BROWSER_API_ORIGIN = String(RADIO_BROWSER_API_BASE_URL || 'https://de1.api.radio-browser.info').replace(/\/+$/, '');
const MONKEYTYPE_API_ORIGIN = String(process.env.MONKEYTYPE_API_BASE_URL || 'https://api.monkeytype.com').replace(/\/+$/, '');
const BSKY_CALLBACK_URL = resolveOAuthCallbackUrl('bsky', BSKY_CALLBACK_URL_ENV, BSKY_CALLBACK, BSKY_REDIRECT_URI);
const RIOT_CALLBACK_URL = resolveOAuthCallbackUrl('riot', process.env.RIOT_CALLBACK_URL);
const GITLAB_CALLBACK_URL = resolveOAuthCallbackUrl('gitlab', process.env.GITLAB_CALLBACK_URL);
const DIGITALOCEAN_CALLBACK_URL = resolveOAuthCallbackUrl('digitalocean', process.env.DIGITALOCEAN_CALLBACK_URL);
const HEROKU_CALLBACK_URL = resolveOAuthCallbackUrl('heroku', process.env.HEROKU_CALLBACK_URL);
const LINKEDIN_CALLBACK_URL = resolveOAuthCallbackUrl('linkedin', process.env.LINKEDIN_CALLBACK_URL);
const ENTRA_CALLBACK_URL = resolveOAuthCallbackUrl('entra', process.env.ENTRA_CALLBACK_URL || process.env.AZURE_AD_CALLBACK_URL);
const SLACK_CALLBACK_URL = resolveOAuthCallbackUrl('slack', process.env.SLACK_CALLBACK_URL);
const ATLASSIAN_CALLBACK_URL = resolveOAuthCallbackUrl('atlassian', process.env.ATLASSIAN_CALLBACK_URL);
const STRIPE_CALLBACK_URL = resolveOAuthCallbackUrl('stripe', process.env.STRIPE_CALLBACK_URL);
const PAYPAL_CALLBACK_URL = resolveOAuthCallbackUrl('paypal', process.env.PAYPAL_CALLBACK_URL);
const COINBASE_CALLBACK_URL = resolveOAuthCallbackUrl('coinbase', process.env.COINBASE_CALLBACK_URL);
const PINTEREST_CALLBACK_URL = resolveOAuthCallbackUrl('pinterest', process.env.PINTEREST_CALLBACK_URL);
const LINE_CALLBACK_URL = resolveOAuthCallbackUrl('line', process.env.LINE_CALLBACK_URL);
const APPLE_CALLBACK_URL = resolveOAuthCallbackUrl('apple', process.env.APPLE_CALLBACK_URL);
const BUNGIE_CALLBACK_URL = resolveOAuthCallbackUrl('bungie', process.env.BUNGIE_CALLBACK_URL);
const EVE_CALLBACK_URL = resolveOAuthCallbackUrl('eve', process.env.EVE_CALLBACK_URL);
const HUGGINGFACE_CALLBACK_URL = resolveOAuthCallbackUrl('huggingface', process.env.HUGGINGFACE_CALLBACK_URL);
const NETLIFY_CALLBACK_URL = resolveOAuthCallbackUrl('netlify', process.env.NETLIFY_CALLBACK_URL);
const LINEAR_CALLBACK_URL = resolveOAuthCallbackUrl('linear', process.env.LINEAR_CALLBACK_URL);
const SCHOOL42_CALLBACK_URL = resolveOAuthCallbackUrl('school42', process.env.SCHOOL42_CALLBACK_URL || process.env.FORTYTWO_CALLBACK_URL);
const NAVER_CALLBACK_URL = resolveOAuthCallbackUrl('naver', process.env.NAVER_CALLBACK_URL);
const KAKAO_CALLBACK_URL = resolveOAuthCallbackUrl('kakao', process.env.KAKAO_CALLBACK_URL);
const SALESFORCE_CALLBACK_URL = resolveOAuthCallbackUrl('salesforce', process.env.SALESFORCE_CALLBACK_URL);
const NOTION_CALLBACK_URL = resolveOAuthCallbackUrl('notion', process.env.NOTION_CALLBACK_URL);
const BOX_CALLBACK_URL = resolveOAuthCallbackUrl('box', process.env.BOX_CALLBACK_URL);
const DROPBOX_CALLBACK_URL = resolveOAuthCallbackUrl('dropbox', process.env.DROPBOX_CALLBACK_URL);
const ETSY_CALLBACK_URL = resolveOAuthCallbackUrl('etsy', process.env.ETSY_CALLBACK_URL);
const SESSION_SECRET_FALLBACK = crypto.createHash('sha256')
  .update([
    API_SECRET,
    STEAM_API_KEY,
    DATABASE_CONNECTION_URL,
    'omerta-session-v1'
  ].filter(Boolean).join('|') || 'omerta-session-dev')
  .digest('hex');
const SESSION_COOKIE_SECRET = SESSION_SECRET || SESSION_SECRET_FALLBACK;
const RECOVERY_HASH_SECRET = crypto.createHash('sha256')
  .update(`${SESSION_COOKIE_SECRET}|account-recovery-v1`)
  .digest();
const RESEND_API_KEY_VALUE = String(process.env.RESEND_API_KEY || '').trim();
const PASSWORD_RESET_FROM_EMAIL = String(process.env.PASSWORD_RESET_FROM_EMAIL || '').trim();
const PASSWORD_RESET_PUBLIC_ORIGIN = normalizeHttpOrigin(process.env.PASSWORD_RESET_PUBLIC_ORIGIN || FRONTEND_URL) || FRONTEND_URL;
const TWILIO_ACCOUNT_SID_VALUE = String(process.env.TWILIO_ACCOUNT_SID || '').trim();
const TWILIO_AUTH_TOKEN_VALUE = String(process.env.TWILIO_AUTH_TOKEN || '').trim();
const TWILIO_FROM_NUMBER_VALUE = String(process.env.TWILIO_FROM_NUMBER || '').trim();
const EMAIL_RECOVERY_ENABLED = Boolean(RESEND_API_KEY_VALUE && PASSWORD_RESET_FROM_EMAIL);
const SMS_RECOVERY_ENABLED = Boolean(TWILIO_ACCOUNT_SID_VALUE && TWILIO_AUTH_TOKEN_VALUE && TWILIO_FROM_NUMBER_VALUE);
const RECOVERY_CHALLENGE_MINUTES = 30;
const PHONE_VERIFICATION_MINUTES = 10;
const RECOVERY_CODE_COUNT = 8;
const TWO_FACTOR_SETUP_MINUTES = 10;
const TWO_FACTOR_CHALLENGE_MINUTES = 5;
const TWO_FACTOR_MAX_ATTEMPTS = 5;

function productionConfigurationProblems() {
  if (process.env.NODE_ENV !== 'production') return [];
  const problems = [];
  if (!DATABASE_CONNECTION_URL) problems.push('DATABASE_URL (or SUPABASE_DB_URL / POSTGRES_URL) is required');
  if (!API_SECRET || API_SECRET.length < 32) problems.push('API_SECRET must contain at least 32 characters');
  if (!SESSION_SECRET || SESSION_SECRET.length < 32) problems.push('SESSION_SECRET must contain at least 32 characters');
  if (API_SECRET && SESSION_SECRET && API_SECRET === SESSION_SECRET) problems.push('API_SECRET and SESSION_SECRET must be different');
  if (!API_ORIGIN.startsWith('https://')) problems.push('API_BASE_URL / PUBLIC_API_URL must resolve to HTTPS');
  return problems;
}

const productionConfigProblems = productionConfigurationProblems();
if (productionConfigProblems.length) {
  throw new Error(`Unsafe production configuration: ${productionConfigProblems.join('; ')}`);
}
const SESSION_TTL_DAYS = Math.max(30, Math.min(365, parseInt(WEB_SESSION_TTL_DAYS, 10) || 180));
const WEBFISHING_TOKEN_TTL_DAYS_VALUE = Math.max(7, Math.min(365, parseInt(WEBFISHING_TOKEN_TTL_DAYS, 10) || 180));
const WEBFISHING_STEAM_APP_ID_VALUE = String(WEBFISHING_STEAM_APP_ID || '3146520');
const SESSION_TOKEN_COOKIE = 'omerta_session_token';
const ADULT_SESSION_COOKIE = 'omerta_adult_session';
const ADULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const AUTH_LINK_TICKET_TTL_MS = 2 * 60 * 1000;
const authLinkTickets = new Map();
const RESERVED_ROUTE_SLUGS = new Set([
  'api', 'auth', 'support', 'index', 'index.html', 'manifest', 'manifest.webmanifest',
  'nav', 'navigation', 'arcade', 'games', 'stats', 'profiles', 'profile', 'id', 'u',
  'shop', 'market', 'loadout', 'inventory', 'wiki', 'auction', 'art', 'donate',
  'donations', 'faq', 'info', 'settings', 'admin', 'public'
]);
function normalizeHttpOrigin(value) {
  try {
    const parsed = new URL(String(value || '').trim());
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : '';
  } catch (err) {
    return '';
  }
}

const allowedOrigins = new Set([
  'https://illicit.page',
  'https://www.illicit.page',
  'https://resupply.locker',
  'https://www.resupply.locker',
  'https://crab.quest',
  'https://mmm.page',
  'http://localhost:3000',
  'http://localhost:5500',
  API_ORIGIN,
  FRONTEND_URL,
  ...ALLOWED_ORIGINS.split(',')
].map(normalizeHttpOrigin).filter(Boolean));

function isAllowedOrigin(origin) {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    return allowedOrigins.has(parsed.origin) || host === 'mmm.page' || host.endsWith('.mmm.page');
  } catch (err) {
    return false;
  }
}

// Any *.mmm.page tenant may fetch public data cross-origin (profile widget embeds),
// but only our own known frontends may carry session cookies/credentials.
// mmm.page is a public multi-tenant site host, so trusting every subdomain with
// credentials would let any tenant page ride a visitor's session cookie (CSRF).
function isTrustedCredentialOrigin(origin) {
  if (!origin) return true;
  try {
    return allowedOrigins.has(new URL(origin).origin);
  } catch (err) {
    return false;
  }
}

function normalizeEnvNumber(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, parsed));
}

if (!STEAM_API_KEY) {
  console.warn('STEAM_API_KEY is not set; Steam OpenID sign-in still works, but Steam Web API profile enrichment is disabled.');
}
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
  console.warn('Google OAuth is not configured; set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable it.');
}
if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
  console.warn('Discord OAuth is not configured; set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET to enable it.');
}
if (!CHASTER_CLIENT_ID || !CHASTER_CLIENT_SECRET) {
  console.warn('Chaster OAuth is not configured; set CHASTER_CLIENT_ID and CHASTER_CLIENT_SECRET to enable it.');
}
if (!SESSION_SECRET) {
  console.warn('SESSION_SECRET is not set; using a stable derived session secret.');
}
console.log(`Auth origin ${API_ORIGIN}`);

app.use(compression({ threshold: 1024 }));
app.use(cors((req, callback) => {
  const origin = req.headers.origin;
  if (!isAllowedOrigin(origin)) {
    const error = new Error(`CORS blocked for origin ${origin}`);
    error.status = 403;
    return callback(error);
  }
  callback(null, { origin: true, credentials: isTrustedCredentialOrigin(origin) });
}));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https: wss:",
    "media-src 'self' blob: https:",
    "frame-src https://open.spotify.com https://w.soundcloud.com https://music.yandex.ru https://music.yandex.com https://www.youtube-nocookie.com https://embed.music.apple.com https://widget.deezer.com https://www.mixcloud.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "manifest-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self' https://illicit.page https://www.illicit.page https://resupply.locker https://www.resupply.locker https://mmm.page https://*.mmm.page"
  ].join('; '));
  if (process.env.NODE_ENV === 'production' || API_ORIGIN.startsWith('https://')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  req.requestId = crypto.randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  const unsafeMethod = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (unsafeMethod && fetchSite === 'cross-site' && !isAllowedOrigin(req.headers.origin)) {
    return res.status(403).json({ error: 'Cross-site request blocked' });
  }
  next();
});

function logEndpointError(req, error, context = 'Request failed') {
  const err = error instanceof Error ? error : new Error(String(error || 'Unknown error'));
  console.error(`[${req?.requestId || 'no-request-id'}] ${context}`, {
    method: req?.method || null,
    path: req?.route?.path || req?.path || null,
    code: err.code || null,
    message: err.message,
    stack: err.stack
  });
}

app.use(express.json({ limit: '256kb' }));

function makeApiRateLimiter(options) {
  if (rateLimitMiddlewareFactory) {
    return rateLimitMiddlewareFactory({
      windowMs: options.windowMs,
      limit: options.max,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many requests' },
      handler(req, res, next, limitOptions) {
        const statusCode = limitOptions?.statusCode || 429;
        const message = limitOptions?.message;
        if (message && typeof message === 'object') return res.status(statusCode).json(message);
        return res.status(statusCode).json({ error: message || 'Too many requests' });
      }
    });
  }
  return (req, res, next) => {
    const key = `${options.name || 'api'}:${req.ip || req.socket.remoteAddress || 'unknown'}`;
    if (!rateLimit(key, options.windowMs, options.max)) return res.status(429).json({ error: 'Too many requests' });
    next();
  };
}

const apiLimiter = makeApiRateLimiter({ name: 'api', windowMs: 15 * 60 * 1000, max: 600 });
const strictGameLimiter = makeApiRateLimiter({ name: 'strict-game', windowMs: 60 * 1000, max: 10 });
app.use('/api/', apiLimiter);
app.use('/api/game/send', strictGameLimiter);
app.use('/api/game/deduct-coins', strictGameLimiter);

let dbConnected = false;
let arcadeEconomySchemaStatus = { state: 'pending', checkedAt: null };
let postgresParameterReuseStatus = { state: 'pending', checks: [], checkedAt: null };
let authSessionRoundTripStatus = { state: 'pending', checkedAt: null };
let webfishingItemWithdrawalStatus = { state: 'pending', checkedAt: null };
const pool = new Pool({
  connectionString: DATABASE_CONNECTION_URL,
  ssl: DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
  max: 10
});

let dbReconnectAttempts = 0;
function scheduleDbReconnect() {
  if (dbReconnectAttempts >= 5) return;
  dbReconnectAttempts += 1;
  const delay = Math.min(30000, 1000 * (2 ** (dbReconnectAttempts - 1)));
  setTimeout(async () => {
    try {
      const client = await pool.connect();
      client.release();
      dbConnected = true;
      dbReconnectAttempts = 0;
      console.log('Database connection recovered');
      ensureArcadeEconomyTables();
    } catch (err) {
      console.error(`Database reconnect attempt ${dbReconnectAttempts} failed:`, err.message);
      scheduleDbReconnect();
    }
  }, delay).unref?.();
}

pool.on('error', (err) => {
  dbConnected = false;
  console.error('Database error:', err.message);
  scheduleDbReconnect();
});

pool.connect((err, client, release) => {
  if (err) {
    console.error('Database connection failed:', err.message);
  } else {
    dbConnected = true;
    console.log('Database connected successfully');
    release();
  }
});

const ECONOMY_MIN_AMOUNT = 0.1;
const GAME_MAX_BET = 5000;
const LOTTERY_TICKET_PRICE = 10;
const LOTTERY_TICKET_POOL_SHARE = 0.85;
const LOTTERY_BASE_JACKPOT = 500;
const LOTTERY_DRAW_TICKET_CAP = 1000;
const INACTIVITY_TAX_GRACE_DAYS = 30;
const INACTIVITY_TAX_DAYS = 7;
const INACTIVITY_TAX_RATE = 0.05;
const INACTIVITY_TAX_B1_REDUCTION = 0.0001;
const WEBFISHING_DAILY_CREDIT_CAP_VALUE = normalizeEnvNumber(WEBFISHING_DAILY_CREDIT_CAP, 2500, 0, 100000);
const WEBFISHING_MAX_MUTATION_VALUE = normalizeEnvNumber(WEBFISHING_MAX_MUTATION, GAME_MAX_BET, ECONOMY_MIN_AMOUNT, 100000);
const SAR_LEVEL_BONUS_PER_LEVEL_VALUE = normalizeEnvNumber(SAR_LEVEL_BONUS_PER_LEVEL, 0.0001, 0, 0.01);
const SAR_LEVEL_BONUS_MAX_VALUE = normalizeEnvNumber(SAR_LEVEL_BONUS_MAX, 1, 0, 10);
const SAR_LEVEL_CACHE_MS = normalizeEnvNumber(SAR_LEVEL_CACHE_HOURS, 6, 0.25, 168) * 60 * 60 * 1000;
const TYPING_CHALLENGE_TTL_MS = 10 * 60 * 1000;
const TYPING_DAILY_CREDIT_CAP = 1500;
const TYPING_MAX_BASE_RESULT_REWARD = 150;
const TYPING_MAX_RANKED_WPM = 240;
const TYPING_RACE_MAX_PLAYERS = 8;
const TYPING_RACE_BOT_FIELD_SIZE = 4;
const TYPING_RACE_TTL_MS = 20 * 60 * 1000;
const TYPING_RACE_START_DELAY_MS = 4500;
const typingRaceLobbies = new Map();

async function ensureSessionTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS "session" (
        "sid"    varchar      NOT NULL COLLATE "default",
        "sess"   json         NOT NULL,
        "expire" timestamp(6) NOT NULL,
        CONSTRAINT "session_pkey" PRIMARY KEY ("sid")
      );
      CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");
    `);
    console.log('Session table ready');
  } catch (err) {
    console.error('Failed to create session table:', err.message);
  }
}

ensureSessionTable();

let authSchemaReadyPromise = null;
let accountIdSchemaRepairStatus = { attempted: false, failed: [] };

async function runOptionalAuthSchemaQuery(sql, label) {
  try {
    await pool.query(sql);
  } catch (err) {
    console.warn(`Optional auth schema step skipped (${label}): ${err.message}`);
  }
}

async function repairLegacySteamIdentities() {
  await pool.query(`
    INSERT INTO auth_identities (
      provider,
      provider_user_id,
      account_id,
      username,
      avatar,
      email,
      email_normalized,
      display_on_profile,
      linked_at,
      last_login_at
    )
    SELECT
      'steam',
      p.steam_id,
      p.steam_id,
      COALESCE(NULLIF(p.username, ''), 'Steam User'),
      p.avatar,
      p.email,
      p.email_normalized,
      true,
      COALESCE(p.created_at, now()),
      COALESCE(p.last_login_at, now())
    FROM players p
    WHERE p.steam_id ~ '^[0-9]{17}$'
      AND NOT EXISTS (
        SELECT 1
        FROM auth_identities ai
        WHERE ai.provider = 'steam'
          AND ai.provider_user_id = p.steam_id
      )
    ON CONFLICT (provider, provider_user_id) DO NOTHING;

    UPDATE auth_identities ai
    SET account_id = ai.provider_user_id,
        last_login_at = now()
    WHERE ai.provider = 'steam'
      AND ai.provider_user_id ~ '^[0-9]{17}$'
      AND NOT EXISTS (
        SELECT 1 FROM players p WHERE p.steam_id = ai.account_id
      )
      AND EXISTS (
        SELECT 1 FROM players p WHERE p.steam_id = ai.provider_user_id
      );
  `);
}

async function repairWebSessionSchema() {
  await pool.query(`
    DO $$
    DECLARE
      constraint_ref record;
      index_ref record;
    BEGIN
      FOR constraint_ref IN
        SELECT n.nspname AS schema_name, c.relname AS table_name, con.conname AS constraint_name
        FROM pg_constraint con
        JOIN pg_class c ON c.oid = con.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname = 'web_sessions'
          AND con.contype = 'u'
          AND (
            SELECT array_agg(a.attname::text ORDER BY a.attname::text)
            FROM unnest(con.conkey) AS k(attnum)
            JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
          ) = ARRAY['steam_id']
      LOOP
        EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', constraint_ref.schema_name, constraint_ref.table_name, constraint_ref.constraint_name);
      END LOOP;

      FOR index_ref IN
        SELECT idx.indexrelid::regclass AS index_name
        FROM pg_index idx
        JOIN pg_class tbl ON tbl.oid = idx.indrelid
        JOIN pg_namespace n ON n.oid = tbl.relnamespace
        WHERE n.nspname = current_schema()
          AND tbl.relname = 'web_sessions'
          AND idx.indisunique
          AND NOT idx.indisprimary
          AND (
            SELECT array_agg(a.attname::text ORDER BY a.attname::text)
            FROM unnest(idx.indkey) AS k(attnum)
            JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attnum = k.attnum
            WHERE k.attnum <> 0
          ) = ARRAY['steam_id']
      LOOP
        EXECUTE format('DROP INDEX IF EXISTS %s', index_ref.index_name);
      END LOOP;
    END $$;
  `);
}

function sensitiveValueKey(purpose) {
  return crypto.createHash('sha256').update(`${SESSION_COOKIE_SECRET}|${purpose}`).digest();
}

function encryptSensitiveValue(value, purpose) {
  const raw = String(value || '');
  if (!raw) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', sensitiveValueKey(purpose), iv);
  const encrypted = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptSensitiveValue(value, purpose) {
  const raw = String(value || '');
  if (!raw) return '';
  const [ivText, tagText, bodyText] = raw.split(':');
  if (!ivText || !tagText || !bodyText) return '';
  const decipher = crypto.createDecipheriv('aes-256-gcm', sensitiveValueKey(purpose), Buffer.from(ivText, 'base64'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(bodyText, 'base64')), decipher.final()]).toString('utf8');
}

function encryptOAuthToken(value) {
  return encryptSensitiveValue(value, 'oauth-token-v1');
}

function decryptOAuthToken(value) {
  return decryptSensitiveValue(value, 'oauth-token-v1');
}

function encryptTotpSecret(value) {
  return encryptSensitiveValue(value, 'totp-secret-v1');
}

function decryptTotpSecret(value) {
  return decryptSensitiveValue(value, 'totp-secret-v1');
}

const ACCOUNT_ID_COLUMNS = [
  ['players', 'steam_id'],
  ['auth_identities', 'provider_user_id'],
  ['auth_identities', 'account_id'],
  ['web_sessions', 'steam_id'],
  ['oauth_tokens', 'account_id'],
  ['external_api_connections', 'account_id'],
  ['account_recovery_codes', 'account_id'],
  ['account_recovery_challenges', 'account_id'],
  ['auth_totp_setups', 'account_id'],
  ['auth_two_factor_challenges', 'account_id'],
  ['user_settings', 'steam_id'],
  ['user_inventory', 'steam_id'],
  ['user_loadout', 'steam_id'],
  ['daily_spins', 'steam_id'],
  ['clicker_stats', 'steam_id'],
  ['pool_matches', 'steam_id'],
  ['arcade_pool_sessions', 'steam_id'],
  ['user_activity_log', 'steam_id'],
  ['trade_offers', 'from_user'],
  ['trade_offers', 'to_user'],
  ['auction_listings', 'seller_steam_id'],
  ['auction_listings', 'buyer_steam_id'],
  ['buy_orders', 'buyer_steam_id'],
  ['buy_orders', 'seller_steam_id'],
  ['transactions', 'steam_id'],
  ['promo_code_redemptions', 'steam_id'],
  ['pachinko_scores', 'steam_id'],
  ['b1_inventory_cache', 'steam_inventory_id'],
  ['b1_inventory_cache', 'account_id'],
  ['player_emotes', 'steam_id'],
  ['chat_messages', 'steam_id'],
  ['chat_messages', 'recipient_steam_id'],
  ['chat_reactions', 'steam_id'],
  ['chat_moderators', 'steam_id'],
  ['chat_moderators', 'granted_by'],
  ['chat_bans', 'steam_id'],
  ['chat_bans', 'banned_by'],
  ['active_effects', 'steam_id'],
  ['friends', 'steam_id'],
  ['friends', 'friend_steam_id'],
  ['user_daily_quests', 'steam_id'],
  ['user_achievements', 'steam_id'],
  ['lottery_tickets', 'steam_id'],
  ['lottery_contributions', 'steam_id'],
  ['weekly_leaderboard', 'steam_id'],
  ['locked_launch_configs', 'account_id'],
  ['locked_launch_sessions', 'account_id'],
  ['chasterstrike_demo_logs', 'account_id'],
  ['chasterstrike_share_codes', 'account_id'],
  ['chasterstrike_steam_connections', 'account_id'],
  ['chasterstrike_lock_profiles', 'account_id'],
  ['integration_access_tokens', 'account_id'],
  ['webfishing_profiles', 'account_id'],
  ['webfishing_profiles', 'provider_user_id']
];

function sqlStringLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function sqlIdentifier(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function accountDeletedError() {
  const err = new Error('This account has been deleted.');
  err.code = 'ACCOUNT_DELETED';
  err.statusCode = 410;
  return err;
}

async function deleteAccountReferences(client, accountId) {
  const grouped = new Map();
  for (const [tableName, columnName] of ACCOUNT_ID_COLUMNS) {
    if (tableName === 'players') continue;
    if (!grouped.has(tableName)) grouped.set(tableName, new Set());
    grouped.get(tableName).add(columnName);
  }

  let deleted = 0;
  for (const [tableName, columnSet] of grouped) {
    const requestedColumns = [...columnSet];
    const existing = await client.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = $1
         AND column_name = ANY($2::text[])`,
      [tableName, requestedColumns]
    );
    const columns = existing.rows.map(row => row.column_name);
    if (!columns.length) continue;
    const whereClause = columns.map(column => `${sqlIdentifier(column)} = $1`).join(' OR ');
    const result = await client.query(
      `DELETE FROM ${sqlIdentifier(tableName)} WHERE ${whereClause}`,
      [accountId]
    );
    deleted += Number(result.rowCount) || 0;
  }
  return deleted;
}

async function widenAccountIdColumns() {
  const failed = [];
  for (const [tableName, columnName] of ACCOUNT_ID_COLUMNS) {
    const label = `${tableName}.${columnName}`;
    try {
      await pool.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = ${sqlStringLiteral(tableName)}
              AND column_name = ${sqlStringLiteral(columnName)}
              AND data_type <> 'text'
          ) THEN
            EXECUTE 'ALTER TABLE ' || quote_ident(${sqlStringLiteral(tableName)}) ||
                    ' ALTER COLUMN ' || quote_ident(${sqlStringLiteral(columnName)}) ||
                    ' TYPE text USING ' || quote_ident(${sqlStringLiteral(columnName)}) || '::text';
          END IF;
        END $$;
      `);
    } catch (err) {
      failed.push(label);
      console.warn(`Account id column repair skipped (${label}): ${err.message}`);
    }
  }
  accountIdSchemaRepairStatus = { attempted: true, failed };
}

async function prepareAuthSchema() {
  await widenAccountIdColumns();
  await pool.query(`
    CREATE SEQUENCE IF NOT EXISTS player_uid_seq;
    ALTER TABLE players
      ADD COLUMN IF NOT EXISTS uid bigint,
      ADD COLUMN IF NOT EXISTS b1_sync_status text,
      ADD COLUMN IF NOT EXISTS sar_level integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS sar_level_synced_at timestamptz,
      ADD COLUMN IF NOT EXISTS sar_level_sync_status text,
      ADD COLUMN IF NOT EXISTS sar_level_source text,
      ADD COLUMN IF NOT EXISTS pool_elo integer NOT NULL DEFAULT 1000,
      ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS login_username text,
      ADD COLUMN IF NOT EXISTS login_username_normalized text,
      ADD COLUMN IF NOT EXISTS email text,
      ADD COLUMN IF NOT EXISTS email_normalized text,
      ADD COLUMN IF NOT EXISTS password_hash text,
      ADD COLUMN IF NOT EXISTS password_updated_at timestamptz,
      ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
      ADD COLUMN IF NOT EXISTS inactivity_tax_last_at timestamptz,
      ADD COLUMN IF NOT EXISTS inactivity_tax_total numeric(20,3) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS inactivity_tax_days integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS vanity_slug text,
      ADD COLUMN IF NOT EXISTS profile_bio text,
      ADD COLUMN IF NOT EXISTS profile_showcase_item text,
      ADD COLUMN IF NOT EXISTS chaotic_integrations jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS hide_from_leaderboard boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
      ADD COLUMN IF NOT EXISTS deletion_notice text,
      ADD COLUMN IF NOT EXISTS chaster_username text,
      ADD COLUMN IF NOT EXISTS chaster_profile_url text,
      ADD COLUMN IF NOT EXISTS chaster_linked_at timestamptz,
      ADD COLUMN IF NOT EXISTS chaster_display_on_profile boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS e621_username text,
      ADD COLUMN IF NOT EXISTS e621_user_id text,
      ADD COLUMN IF NOT EXISTS e621_profile_url text,
      ADD COLUMN IF NOT EXISTS e621_linked_at timestamptz,
      ADD COLUMN IF NOT EXISTS e621_display_on_profile boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS lovense_username text,
      ADD COLUMN IF NOT EXISTS lovense_profile_url text,
      ADD COLUMN IF NOT EXISTS lovense_linked_at timestamptz,
      ADD COLUMN IF NOT EXISTS lovense_display_on_profile boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS pishock_username text,
      ADD COLUMN IF NOT EXISTS pishock_profile_url text,
      ADD COLUMN IF NOT EXISTS pishock_linked_at timestamptz,
      ADD COLUMN IF NOT EXISTS pishock_display_on_profile boolean NOT NULL DEFAULT true;
    WITH numbered AS (
      SELECT steam_id, ROW_NUMBER() OVER (ORDER BY created_at ASC NULLS LAST, steam_id ASC) AS next_uid
      FROM players
      WHERE uid IS NULL
    )
    UPDATE players p
    SET uid = numbered.next_uid
    FROM numbered
    WHERE p.steam_id = numbered.steam_id;
    SELECT setval('player_uid_seq', GREATEST(COALESCE((SELECT MAX(uid) FROM players), 0) + 1, 1), false);
    ALTER TABLE players
      ALTER COLUMN uid SET DEFAULT nextval('player_uid_seq');
    CREATE TABLE IF NOT EXISTS b1_inventory_cache (
      steam_inventory_id text PRIMARY KEY,
      account_id text REFERENCES players(steam_id) ON DELETE SET NULL,
      b1_count integer NOT NULL DEFAULT 0,
      emotes jsonb NOT NULL DEFAULT '{}'::jsonb,
      synced_at timestamptz,
      sync_status text NOT NULL DEFAULT 'pending',
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS player_emotes (
      steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      emote_name text NOT NULL,
      count integer NOT NULL DEFAULT 0,
      icon_url text,
      market_hash_name text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (steam_id, emote_name)
    );
    ALTER TABLE player_emotes
      ADD COLUMN IF NOT EXISTS icon_url text,
      ADD COLUMN IF NOT EXISTS market_hash_name text,
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    CREATE TABLE IF NOT EXISTS chat_messages (
      id bigserial PRIMARY KEY,
      steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
      channel text NOT NULL DEFAULT 'general',
      recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
      message_kind text NOT NULL DEFAULT 'message',
      body text NOT NULL,
      emotes jsonb NOT NULL DEFAULT '[]'::jsonb,
      gif_url text,
      link_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
      moderation_status text NOT NULL DEFAULT 'visible',
      moderation_reason text,
      moderated_by text REFERENCES players(steam_id) ON DELETE SET NULL,
      moderated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      edited_at timestamptz,
      deleted_at timestamptz
    );
    ALTER TABLE chat_messages
      ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'general',
      ADD COLUMN IF NOT EXISTS recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS message_kind text NOT NULL DEFAULT 'message',
      ADD COLUMN IF NOT EXISTS gif_url text,
      ADD COLUMN IF NOT EXISTS link_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'visible',
      ADD COLUMN IF NOT EXISTS moderation_reason text,
      ADD COLUMN IF NOT EXISTS moderated_by text REFERENCES players(steam_id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS moderated_at timestamptz,
      ADD COLUMN IF NOT EXISTS edited_at timestamptz,
      ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
    CREATE TABLE IF NOT EXISTS chat_reactions (
      message_id bigint NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      emote_name text NOT NULL,
      emote_code text NOT NULL,
      icon_url text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (message_id, steam_id, emote_name)
    );
    CREATE TABLE IF NOT EXISTS chat_moderators (
      steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      granted_by text REFERENCES players(steam_id) ON DELETE SET NULL,
      can_moderate boolean NOT NULL DEFAULT true,
      can_ban boolean NOT NULL DEFAULT true,
      granted_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS chat_bans (
      steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      banned_by text REFERENCES players(steam_id) ON DELETE SET NULL,
      reason text,
      expires_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS chat_blocked_terms (
      term text PRIMARY KEY,
      category text NOT NULL DEFAULT 'abuse',
      enabled boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS auth_identities (
      provider text NOT NULL,
      provider_user_id text NOT NULL,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      username text,
      avatar text,
      email text,
      email_normalized text,
      display_on_profile boolean NOT NULL DEFAULT true,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      linked_at timestamptz NOT NULL DEFAULT now(),
      last_login_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (provider, provider_user_id)
    );
    ALTER TABLE auth_identities
      ADD COLUMN IF NOT EXISTS email_normalized text,
      ADD COLUMN IF NOT EXISTS display_on_profile boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS linked_at timestamptz NOT NULL DEFAULT now();
    UPDATE auth_identities SET display_on_profile = false WHERE provider = 'google' AND display_on_profile = true;
    ALTER TABLE players
      ADD COLUMN IF NOT EXISTS phone_e164 text,
      ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz,
      ADD COLUMN IF NOT EXISTS totp_secret_cipher text,
      ADD COLUMN IF NOT EXISTS totp_enabled_at timestamptz,
      ADD COLUMN IF NOT EXISTS totp_last_counter bigint;
    CREATE TABLE IF NOT EXISTS account_recovery_codes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      code_hash text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now(),
      used_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS account_recovery_challenges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      method text NOT NULL CHECK (method IN ('email', 'sms', 'phone_verify')),
      secret_hash text NOT NULL,
      delivery_target text,
      expires_at timestamptz NOT NULL,
      attempts integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      used_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS auth_totp_setups (
      account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      secret_cipher text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_two_factor_challenges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      provider text NOT NULL,
      challenge_hash text NOT NULL UNIQUE,
      attempts integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS auth_two_factor_challenges_account_idx
      ON auth_two_factor_challenges(account_id, created_at DESC);
    INSERT INTO b1_inventory_cache (steam_inventory_id, account_id, b1_count, synced_at, sync_status, updated_at)
    SELECT DISTINCT ON (COALESCE(ai.provider_user_id, p.steam_id))
           COALESCE(ai.provider_user_id, p.steam_id) AS steam_inventory_id,
           p.steam_id AS account_id,
           COALESCE(p.b1_count, 0) AS b1_count,
           p.b1_last_synced AS synced_at,
           COALESCE(p.b1_sync_status, CASE WHEN p.b1_last_synced IS NULL THEN 'pending' ELSE 'cached' END) AS sync_status,
           now() AS updated_at
    FROM players p
    LEFT JOIN auth_identities ai
      ON ai.account_id = p.steam_id
     AND ai.provider = 'steam'
    WHERE COALESCE(ai.provider_user_id, p.steam_id) IS NOT NULL
    ORDER BY COALESCE(ai.provider_user_id, p.steam_id), p.b1_last_synced DESC NULLS LAST
    ON CONFLICT (steam_inventory_id) DO UPDATE
    SET account_id = COALESCE(EXCLUDED.account_id, b1_inventory_cache.account_id),
        b1_count = GREATEST(EXCLUDED.b1_count, b1_inventory_cache.b1_count),
        synced_at = COALESCE(EXCLUDED.synced_at, b1_inventory_cache.synced_at),
        sync_status = COALESCE(EXCLUDED.sync_status, b1_inventory_cache.sync_status),
        updated_at = now();
    CREATE TABLE IF NOT EXISTS oauth_tokens (
      provider text NOT NULL,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      access_token_cipher text,
      refresh_token_cipher text,
      expires_at timestamptz,
      scopes text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (provider, account_id)
    );
    CREATE TABLE IF NOT EXISTS external_api_connections (
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      provider text NOT NULL,
      username text,
      base_url text,
      credential_cipher text,
      settings jsonb NOT NULL DEFAULT '{}'::jsonb,
      display_on_profile boolean NOT NULL DEFAULT true,
      sync_status text NOT NULL DEFAULT 'saved',
      last_verified_at timestamptz,
      last_sync_error text,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, provider)
    );
    CREATE INDEX IF NOT EXISTS external_api_connections_provider_idx
      ON external_api_connections(provider, updated_at DESC);
    CREATE TABLE IF NOT EXISTS user_presence (
      account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      game_provider text,
      game_id text,
      game_name text,
      game_url text,
      game_icon_url text,
      game_started_at timestamptz,
      game_earnings_enabled boolean NOT NULL DEFAULT false,
      game_updated_at timestamptz,
      music_provider text,
      music_media_id text,
      music_title text,
      music_artist text,
      music_album text,
      music_artwork_url text,
      music_external_url text,
      music_embed_url text,
      music_duration_ms integer,
      music_position_ms integer,
      music_is_playing boolean NOT NULL DEFAULT false,
      radio_station_uuid text,
      radio_station_name text,
      radio_stream_url text,
      radio_homepage_url text,
      radio_favicon_url text,
      music_updated_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE user_presence
      ADD COLUMN IF NOT EXISTS game_icon_url text,
      ADD COLUMN IF NOT EXISTS game_started_at timestamptz,
      ADD COLUMN IF NOT EXISTS game_earnings_enabled boolean NOT NULL DEFAULT false;
    CREATE INDEX IF NOT EXISTS user_presence_game_updated_idx ON user_presence(game_updated_at DESC);
    CREATE INDEX IF NOT EXISTS user_presence_music_updated_idx ON user_presence(music_updated_at DESC);
    CREATE TABLE IF NOT EXISTS locked_launch_configs (
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      game_id text NOT NULL,
      steam_app_id text NOT NULL,
      chaster_lock_id text,
      chaster_required boolean NOT NULL DEFAULT true,
      cs2_share_code_cipher text,
      pishock_zeus_enabled boolean NOT NULL DEFAULT false,
      lovense_enabled boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, game_id)
    );
    ALTER TABLE locked_launch_configs
      ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true;
    UPDATE locked_launch_configs
      SET chaster_required = false
      WHERE chaster_lock_id IS NULL AND updated_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';
    CREATE TABLE IF NOT EXISTS locked_launch_sessions (
      id text PRIMARY KEY,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      game_id text NOT NULL,
      steam_app_id text NOT NULL,
      status text NOT NULL DEFAULT 'created',
      chaster_lock_id text,
      started_at timestamptz NOT NULL DEFAULT now(),
      ended_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE locked_launch_sessions
      ADD COLUMN IF NOT EXISTS duration_seconds integer NOT NULL DEFAULT 1800,
      ADD COLUMN IF NOT EXISTS ends_at timestamptz,
      ADD COLUMN IF NOT EXISTS requested_ends_at timestamptz,
      ADD COLUMN IF NOT EXISTS chaster_ends_at timestamptz,
      ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS last_sync_at timestamptz,
      ADD COLUMN IF NOT EXISTS remote_status text,
      ADD COLUMN IF NOT EXISTS sync_state text NOT NULL DEFAULT 'local',
      ADD COLUMN IF NOT EXISTS last_sync_error text,
      ADD COLUMN IF NOT EXISTS sync_failures integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS bridge_token_hash text,
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
    UPDATE locked_launch_sessions
      SET chaster_required = false
      WHERE chaster_lock_id IS NULL AND created_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';
    CREATE TABLE IF NOT EXISTS locked_launch_events (
      id bigserial PRIMARY KEY,
      session_id text NOT NULL REFERENCES locked_launch_sessions(id) ON DELETE CASCADE,
      event_type text NOT NULL,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS chasterstrike_demo_logs (
      id text PRIMARY KEY,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      source_type text NOT NULL CHECK (source_type IN ('upload', 'share_code')),
      file_name text,
      demo_sha256 text NOT NULL,
      player_query text NOT NULL,
      player_steam_id text NOT NULL,
      player_name text NOT NULL,
      map_name text,
      preset text NOT NULL CHECK (preset IN ('merciful', 'balanced', 'strict')),
      stats jsonb NOT NULL DEFAULT '{}'::jsonb,
      planned_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
      chaster_lock_id text,
      action_status text NOT NULL DEFAULT 'pending' CHECK (action_status IN ('pending', 'processing', 'applied', 'partial', 'failed', 'skipped')),
      applied_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
      action_error text,
      analyzed_at timestamptz NOT NULL DEFAULT now(),
      applied_at timestamptz,
      UNIQUE (account_id, demo_sha256, player_steam_id)
    );
    CREATE INDEX IF NOT EXISTS idx_chasterstrike_demo_logs_account_time
      ON chasterstrike_demo_logs(account_id, analyzed_at DESC);
    CREATE TABLE IF NOT EXISTS chasterstrike_share_codes (
      id text PRIMARY KEY,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      steam_id text NOT NULL,
      share_code_hash text NOT NULL,
      share_code_cipher text NOT NULL,
      share_code_hint text NOT NULL,
      source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'steam_history')),
      status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'analyzing', 'analyzed', 'expired', 'failed')),
      analysis_id text REFERENCES chasterstrike_demo_logs(id) ON DELETE SET NULL,
      discovered_at timestamptz NOT NULL DEFAULT now(),
      analyzed_at timestamptz,
      last_attempt_at timestamptz,
      last_error text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (account_id, share_code_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_chasterstrike_share_codes_account_status
      ON chasterstrike_share_codes(account_id, status, discovered_at DESC);
    CREATE TABLE IF NOT EXISTS chasterstrike_steam_connections (
      account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      steam_id text NOT NULL,
      game_auth_code_cipher text NOT NULL,
      current_share_code_cipher text NOT NULL,
      current_share_code_hash text NOT NULL,
      current_share_code_hint text NOT NULL,
      connection_status text NOT NULL DEFAULT 'ready' CHECK (connection_status IN ('ready', 'needs_attention', 'rate_limited')),
      last_sync_at timestamptz,
      next_sync_at timestamptz,
      last_error text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS chasterstrike_lock_profiles (
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      lock_id text NOT NULL,
      connected_role text NOT NULL DEFAULT 'wearer' CHECK (connected_role IN ('wearer', 'keyholder', 'visitor')),
      lock_title text,
      lock_status text,
      wearer_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
      keyholder_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
      synced_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, lock_id)
    );
    CREATE INDEX IF NOT EXISTS idx_chasterstrike_lock_profiles_account_sync
      ON chasterstrike_lock_profiles(account_id, synced_at DESC);
    CREATE TABLE IF NOT EXISTS web_sessions (
      token text PRIMARY KEY,
      steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${SESSION_TTL_DAYS} days'),
      last_seen_at timestamptz,
      user_agent text,
      ip_address text,
      browser_name text,
      device_name text
    );
    ALTER TABLE web_sessions
      ADD COLUMN IF NOT EXISTS expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${SESSION_TTL_DAYS} days'),
      ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
      ADD COLUMN IF NOT EXISTS user_agent text,
      ADD COLUMN IF NOT EXISTS ip_address text,
      ADD COLUMN IF NOT EXISTS browser_name text,
      ADD COLUMN IF NOT EXISTS device_name text;
    CREATE TABLE IF NOT EXISTS integration_access_tokens (
      id text PRIMARY KEY,
      provider text NOT NULL,
      provider_user_id text NOT NULL,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE,
      device_id text,
      display_name text,
      scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz,
      token_expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${WEBFISHING_TOKEN_TTL_DAYS_VALUE} days'),
      revoked_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE integration_access_tokens
      ADD COLUMN IF NOT EXISTS provider_user_id text,
      ADD COLUMN IF NOT EXISTS device_id text,
      ADD COLUMN IF NOT EXISTS display_name text,
      ADD COLUMN IF NOT EXISTS scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
      ADD COLUMN IF NOT EXISTS token_expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${WEBFISHING_TOKEN_TTL_DAYS_VALUE} days'),
      ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    DROP TABLE IF EXISTS integration_save_mirrors;
    CREATE TABLE IF NOT EXISTS webfishing_profiles (
      account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      provider_user_id text NOT NULL,
      profile_slot text NOT NULL DEFAULT 'slot_0',
      status text NOT NULL DEFAULT 'illicit_profile',
      avatar_loadout jsonb NOT NULL DEFAULT '{}'::jsonb,
      server_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      tutorial_skipped boolean NOT NULL DEFAULT true,
      local_save_deleted_at timestamptz,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_synced_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE webfishing_profiles
      ADD COLUMN IF NOT EXISTS provider_user_id text,
      ADD COLUMN IF NOT EXISTS profile_slot text NOT NULL DEFAULT 'slot_0',
      ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'illicit_profile',
      ADD COLUMN IF NOT EXISTS avatar_loadout jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS server_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS tutorial_skipped boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS local_save_deleted_at timestamptz,
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS last_synced_at timestamptz NOT NULL DEFAULT now();
    CREATE TABLE IF NOT EXISTS webfishing_item_definitions (
      item_id text PRIMARY KEY,
      name text NOT NULL,
      category text NOT NULL DEFAULT 'cosmetic',
      rarity text NOT NULL DEFAULT 'Common',
      tradable boolean NOT NULL DEFAULT true,
      marketable boolean NOT NULL DEFAULT true,
      repairable boolean NOT NULL DEFAULT true,
      properties jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE webfishing_item_definitions
      ADD COLUMN IF NOT EXISTS name text,
      ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'cosmetic',
      ADD COLUMN IF NOT EXISTS rarity text NOT NULL DEFAULT 'Common',
      ADD COLUMN IF NOT EXISTS tradable boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS marketable boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS repairable boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS properties jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    CREATE TABLE IF NOT EXISTS webfishing_season_stats (
      season_id text NOT NULL DEFAULT 'season-0',
      steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      fish_caught bigint NOT NULL DEFAULT 0,
      fish_sold bigint NOT NULL DEFAULT 0,
      total_sales numeric(20,3) NOT NULL DEFAULT 0,
      shop_purchases bigint NOT NULL DEFAULT 0,
      shop_spent numeric(20,3) NOT NULL DEFAULT 0,
      quests_completed bigint NOT NULL DEFAULT 0,
      species_discovered integer NOT NULL DEFAULT 0,
      titles_unlocked integer NOT NULL DEFAULT 0,
      cosmetics_owned integer NOT NULL DEFAULT 0,
      compendium jsonb NOT NULL DEFAULT '{}'::jsonb,
      completed boolean NOT NULL DEFAULT false,
      last_seen_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (season_id, steam_id)
    );
    ALTER TABLE webfishing_season_stats
      ADD COLUMN IF NOT EXISTS fish_caught bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS fish_sold bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS total_sales numeric(20,3) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS shop_purchases bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS shop_spent numeric(20,3) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS quests_completed bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS species_discovered integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS titles_unlocked integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS cosmetics_owned integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS compendium jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS completed boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    UPDATE players SET email_normalized = lower(email) WHERE email IS NOT NULL AND email_normalized IS NULL;
    UPDATE auth_identities SET email_normalized = lower(email) WHERE email IS NOT NULL AND email_normalized IS NULL;
    UPDATE web_sessions SET expires_at = created_at + INTERVAL '${SESSION_TTL_DAYS} days' WHERE expires_at IS NULL;
  `);
  await repairWebSessionSchema();
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_web_sessions_steam_id ON web_sessions(steam_id)',
    'web session account lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_players_login_username_normalized ON players(login_username_normalized) WHERE login_username_normalized IS NOT NULL',
    'login username uniqueness'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_players_email_normalized ON players(email_normalized) WHERE email_normalized IS NOT NULL',
    'player email lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_players_uid ON players(uid) WHERE uid IS NOT NULL',
    'player uid uniqueness'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_players_vanity_slug ON players(vanity_slug) WHERE vanity_slug IS NOT NULL',
    'player vanity uniqueness'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_players_uid_public ON players(uid) WHERE hide_from_leaderboard = false',
    'player uid public ordering'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_players_uid_active_public ON players(uid) WHERE hide_from_leaderboard = false AND deleted_at IS NULL',
    'player active uid public ordering'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_b1_inventory_cache_synced ON b1_inventory_cache(synced_at NULLS FIRST)',
    'b1 cache sync ordering'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_auth_identities_account_id ON auth_identities(account_id)',
    'identity account lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_auth_identities_email_normalized ON auth_identities(email_normalized) WHERE email_normalized IS NOT NULL',
    'identity email lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_recovery_codes_account_unused ON account_recovery_codes(account_id, created_at DESC) WHERE used_at IS NULL',
    'recovery code lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_recovery_challenges_account_method ON account_recovery_challenges(account_id, method, created_at DESC)',
    'recovery challenge lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_players_phone_verified_unique ON players(phone_e164) WHERE phone_e164 IS NOT NULL AND phone_verified_at IS NOT NULL',
    'verified phone uniqueness'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_oauth_tokens_account_id ON oauth_tokens(account_id)',
    'oauth token account lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_locked_launch_sessions_account_id ON locked_launch_sessions(account_id, created_at DESC)',
    'locked launch session lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_integration_access_tokens_account ON integration_access_tokens(account_id, provider, last_seen_at DESC)',
    'integration token account lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_integration_access_tokens_provider_user ON integration_access_tokens(provider, provider_user_id, created_at DESC)',
    'integration token provider lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_webfishing_profiles_provider_user ON webfishing_profiles(provider_user_id, last_synced_at DESC)',
    'WEBFISHING profile lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_webfishing_item_definitions_category ON webfishing_item_definitions(category, rarity, item_id)',
    'WEBFISHING item definition lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_webfishing_season_stats_seen ON webfishing_season_stats(last_seen_at DESC)',
    'WEBFISHING season presence lookup'
  );
  await repairLegacySteamIdentities();
}

async function ensureAuthSchemaReady() {
  if (!authSchemaReadyPromise) {
    authSchemaReadyPromise = prepareAuthSchema()
      .then(() => {
        console.log('Auth schema ready');
        return true;
      })
      .catch((err) => {
        authSchemaReadyPromise = null;
        console.error('Failed to prepare auth schema:', err.message);
        throw err;
      });
  }
  return authSchemaReadyPromise;
}

ensureAuthSchemaReady().catch(() => {});

async function verifyPostgresParameterReuseQueries() {
  const checks = [
    {
      name: 'inventory grant floats',
      sql: `SELECT $1::numeric AS wear_float,
                   CASE WHEN $2::text = 'wear' AND $1::numeric >= 1
                     THEN COALESCE($3::timestamptz, now()) ELSE NULL END AS broken_at`,
      values: [1, 'wear', null]
    },
    {
      name: 'inventory mastery gain',
      sql: `SELECT $1::bigint AS mastery_delta,
                   LEAST(100, 1 + FLOOR(SQRT(($2::bigint + $1::bigint) / 10.0)))::integer AS mastery_level`,
      values: [4, 0]
    },
    {
      name: 'inventory wear gain',
      sql: `SELECT LEAST(1::numeric, $1::numeric + CASE
                     WHEN $2::text = 'haunted_standard' THEN $3::numeric / 2
                     ELSE $3::numeric
                   END) AS wear_float,
                   CASE WHEN LEAST(1::numeric, $1::numeric + CASE
                     WHEN $2::text = 'haunted_standard' THEN $3::numeric / 2
                     ELSE $3::numeric
                   END) >= 1 THEN now() ELSE NULL END AS broken_at`,
      values: [0.95, 'standard', 0.05]
    },
    {
      name: 'clicker earnings credit',
      sql: `SELECT $1::numeric + $2::numeric AS pending,
                   $3::numeric + $2::numeric AS total_earned`,
      values: [0, 12.345, 0]
    }
  ];
  const passed = [];
  try {
    for (const check of checks) {
      await pool.query(check.sql, check.values);
      passed.push(check.name);
    }
    postgresParameterReuseStatus = {
      state: 'passed',
      checks: passed,
      checkedAt: new Date().toISOString()
    };
    console.log(`PostgreSQL parameter checks ready: ${passed.join(', ')}`);
  } catch (err) {
    postgresParameterReuseStatus = {
      state: 'failed',
      checks: passed,
      checkedAt: new Date().toISOString(),
      code: err.code || null
    };
    throw err;
  }
}

async function verifyAuthSessionRoundTrip() {
  const client = await pool.connect();
  const accountId = `health:${crypto.randomUUID()}`;
  const syntheticUid = -(parseInt(crypto.randomBytes(6).toString('hex'), 16) + 1);
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query(
      `INSERT INTO players (steam_id, uid, username, balance, last_login_at)
       VALUES ($1, $2, 'Auth health check', 0, NOW())`,
      [accountId, syntheticUid]
    );
    const token = await issueSessionToken(accountId, client, null);
    const session = await client.query(
      `SELECT steam_id
       FROM web_sessions
       WHERE token = $1 AND steam_id = $2
       LIMIT 1`,
      [token, accountId]
    );
    if (!session.rows.length) throw new Error('Auth session round trip did not persist inside its transaction');
    await client.query('ROLLBACK');
    transactionStarted = false;
    authSessionRoundTripStatus = { state: 'passed', checkedAt: new Date().toISOString() };
    console.log('Auth session round-trip check ready');
  } catch (err) {
    authSessionRoundTripStatus = {
      state: 'failed',
      checkedAt: new Date().toISOString(),
      code: err.code || null
    };
    throw err;
  } finally {
    if (transactionStarted) await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

async function withdrawWebfishingItems() {
  const client = await pool.connect();
  webfishingItemWithdrawalStatus = { state: 'preparing', checkedAt: null };
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '45s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('omerta:webfishing-item-withdrawal'))");
    const activeOrders = await client.query(
      `SELECT id, buyer_steam_id, price
       FROM buy_orders
       WHERE status = 'active'
         AND escrowed = true
         AND item_id::text LIKE 'webfishing:%'
       FOR UPDATE`
    );
    for (const order of activeOrders.rows) {
      await client.query('UPDATE players SET balance = balance + $1::numeric WHERE steam_id = $2', [order.price, order.buyer_steam_id]);
      await client.query(
        'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
        [order.buyer_steam_id, order.price, 'webfishing_catalog_withdrawal_refund']
      );
    }
    await client.query(
      `UPDATE buy_orders
       SET status = 'cancelled', escrowed = false, updated_at = NOW()
       WHERE status = 'active' AND item_id::text LIKE 'webfishing:%'`
    );
    await client.query(
      `UPDATE auction_listings
       SET status = 'cancelled', updated_at = NOW()
       WHERE status = 'active' AND item_id::text LIKE 'webfishing:%'`
    );
    await client.query(
      `UPDATE trade_offers
       SET status = 'cancelled', updated_at = NOW()
       WHERE status = 'pending'
         AND (from_items_json::text LIKE '%webfishing:%' OR to_items_json::text LIKE '%webfishing:%')`
    );
    const removed = await client.query("DELETE FROM user_inventory WHERE item_id::text LIKE 'webfishing:%'");
    await client.query("DELETE FROM inventory_discoveries WHERE item_id::text LIKE 'webfishing:%'");
    await client.query("DELETE FROM shop_items WHERE item_id::text LIKE 'webfishing:%' OR id::text LIKE 'webfishing:%'");
    await client.query("DELETE FROM items WHERE id::text LIKE 'webfishing:%' OR type::text LIKE 'webfishing_%'");
    await client.query('DELETE FROM webfishing_item_definitions');
    await client.query(
      `UPDATE webfishing_profiles
       SET avatar_loadout = '{}'::jsonb,
           metadata = metadata || '{"items_temporarily_withdrawn":true}'::jsonb,
           last_synced_at = NOW()
       WHERE avatar_loadout <> '{}'::jsonb`
    );
    await client.query('COMMIT');
    webfishingItemWithdrawalStatus = { state: 'ready', checkedAt: new Date().toISOString() };
    if (removed.rowCount || activeOrders.rowCount) {
      console.log(`WEBFISHING item withdrawal ready: removed ${removed.rowCount} inventory rows and refunded ${activeOrders.rowCount} buy orders`);
    } else {
      console.log('WEBFISHING item withdrawal ready');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    webfishingItemWithdrawalStatus = {
      state: 'deferred',
      checkedAt: new Date().toISOString(),
      code: err.code || null
    };
    throw err;
  } finally {
    client.release();
  }
}

async function ensureArcadeEconomyTables() {
  arcadeEconomySchemaStatus = { state: 'preparing', checkedAt: null };
  try {
    await pool.query(`
      CREATE SEQUENCE IF NOT EXISTS player_uid_seq;
      ALTER TABLE players
        ADD COLUMN IF NOT EXISTS uid bigint,
        ADD COLUMN IF NOT EXISTS b1_sync_status text,
        ADD COLUMN IF NOT EXISTS sar_level integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS sar_level_synced_at timestamptz,
        ADD COLUMN IF NOT EXISTS sar_level_sync_status text,
        ADD COLUMN IF NOT EXISTS sar_level_source text,
        ADD COLUMN IF NOT EXISTS pool_elo integer NOT NULL DEFAULT 1000,
        ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS login_username text,
        ADD COLUMN IF NOT EXISTS login_username_normalized text,
        ADD COLUMN IF NOT EXISTS email text,
        ADD COLUMN IF NOT EXISTS email_normalized text,
        ADD COLUMN IF NOT EXISTS password_hash text,
        ADD COLUMN IF NOT EXISTS password_updated_at timestamptz,
        ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
        ADD COLUMN IF NOT EXISTS inactivity_tax_last_at timestamptz,
        ADD COLUMN IF NOT EXISTS inactivity_tax_total numeric(20,3) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS inactivity_tax_days integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS vanity_slug text,
        ADD COLUMN IF NOT EXISTS profile_bio text,
        ADD COLUMN IF NOT EXISTS profile_showcase_item text,
        ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
        ADD COLUMN IF NOT EXISTS deletion_notice text,
        ADD COLUMN IF NOT EXISTS chaster_username text,
        ADD COLUMN IF NOT EXISTS chaster_profile_url text,
        ADD COLUMN IF NOT EXISTS chaster_linked_at timestamptz,
        ADD COLUMN IF NOT EXISTS chaster_display_on_profile boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS e621_username text,
        ADD COLUMN IF NOT EXISTS e621_user_id text,
        ADD COLUMN IF NOT EXISTS e621_profile_url text,
        ADD COLUMN IF NOT EXISTS e621_linked_at timestamptz,
        ADD COLUMN IF NOT EXISTS e621_display_on_profile boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS lovense_username text,
        ADD COLUMN IF NOT EXISTS lovense_profile_url text,
        ADD COLUMN IF NOT EXISTS lovense_linked_at timestamptz,
        ADD COLUMN IF NOT EXISTS lovense_display_on_profile boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS pishock_username text,
        ADD COLUMN IF NOT EXISTS pishock_profile_url text,
        ADD COLUMN IF NOT EXISTS pishock_linked_at timestamptz,
        ADD COLUMN IF NOT EXISTS pishock_display_on_profile boolean NOT NULL DEFAULT true;
      WITH numbered AS (
        SELECT steam_id, ROW_NUMBER() OVER (ORDER BY created_at ASC NULLS LAST, steam_id ASC) AS next_uid
        FROM players
        WHERE uid IS NULL
      )
      UPDATE players p
      SET uid = numbered.next_uid
      FROM numbered
      WHERE p.steam_id = numbered.steam_id;
      SELECT setval('player_uid_seq', GREATEST(COALESCE((SELECT MAX(uid) FROM players), 0) + 1, 1), false);
      ALTER TABLE players
        ALTER COLUMN uid SET DEFAULT nextval('player_uid_seq');
      CREATE TABLE IF NOT EXISTS b1_inventory_cache (
        steam_inventory_id text PRIMARY KEY,
        account_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        b1_count integer NOT NULL DEFAULT 0,
        emotes jsonb NOT NULL DEFAULT '{}'::jsonb,
        synced_at timestamptz,
        sync_status text NOT NULL DEFAULT 'pending',
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS player_emotes (
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        emote_name text NOT NULL,
        count integer NOT NULL DEFAULT 0,
        icon_url text,
        market_hash_name text,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (steam_id, emote_name)
      );
      ALTER TABLE player_emotes
        ADD COLUMN IF NOT EXISTS icon_url text,
        ADD COLUMN IF NOT EXISTS market_hash_name text,
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
      CREATE TABLE IF NOT EXISTS chat_messages (
        id bigserial PRIMARY KEY,
        steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        channel text NOT NULL DEFAULT 'general',
        recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        message_kind text NOT NULL DEFAULT 'message',
        body text NOT NULL,
        emotes jsonb NOT NULL DEFAULT '[]'::jsonb,
        gif_url text,
        link_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
        moderation_status text NOT NULL DEFAULT 'visible',
        moderation_reason text,
        moderated_by text REFERENCES players(steam_id) ON DELETE SET NULL,
        moderated_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        edited_at timestamptz,
        deleted_at timestamptz
      );
      ALTER TABLE chat_messages
        ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'general',
        ADD COLUMN IF NOT EXISTS recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS message_kind text NOT NULL DEFAULT 'message',
        ADD COLUMN IF NOT EXISTS gif_url text,
        ADD COLUMN IF NOT EXISTS link_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'visible',
        ADD COLUMN IF NOT EXISTS moderation_reason text,
        ADD COLUMN IF NOT EXISTS moderated_by text REFERENCES players(steam_id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS moderated_at timestamptz,
        ADD COLUMN IF NOT EXISTS edited_at timestamptz,
        ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
      CREATE TABLE IF NOT EXISTS chat_reactions (
        message_id bigint NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        emote_name text NOT NULL,
        emote_code text NOT NULL,
        icon_url text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (message_id, steam_id, emote_name)
      );
      CREATE TABLE IF NOT EXISTS chat_moderators (
        steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        granted_by text REFERENCES players(steam_id) ON DELETE SET NULL,
        can_moderate boolean NOT NULL DEFAULT true,
        can_ban boolean NOT NULL DEFAULT true,
        granted_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS chat_bans (
        steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        banned_by text REFERENCES players(steam_id) ON DELETE SET NULL,
        reason text,
        expires_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS chat_blocked_terms (
        term text PRIMARY KEY,
        category text NOT NULL DEFAULT 'abuse',
        enabled boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS auth_identities (
        provider text NOT NULL,
        provider_user_id text NOT NULL,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        username text,
        avatar text,
        email text,
        email_normalized text,
        display_on_profile boolean NOT NULL DEFAULT true,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        linked_at timestamptz NOT NULL DEFAULT now(),
        last_login_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (provider, provider_user_id)
      );
      ALTER TABLE auth_identities
        ADD COLUMN IF NOT EXISTS email_normalized text,
        ADD COLUMN IF NOT EXISTS display_on_profile boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS linked_at timestamptz NOT NULL DEFAULT now();
      UPDATE auth_identities SET display_on_profile = false WHERE provider = 'google' AND display_on_profile = true;
      INSERT INTO b1_inventory_cache (steam_inventory_id, account_id, b1_count, synced_at, sync_status, updated_at)
      SELECT DISTINCT ON (COALESCE(ai.provider_user_id, p.steam_id))
             COALESCE(ai.provider_user_id, p.steam_id) AS steam_inventory_id,
             p.steam_id AS account_id,
             COALESCE(p.b1_count, 0) AS b1_count,
             p.b1_last_synced AS synced_at,
             COALESCE(p.b1_sync_status, CASE WHEN p.b1_last_synced IS NULL THEN 'pending' ELSE 'cached' END) AS sync_status,
             now() AS updated_at
      FROM players p
      LEFT JOIN auth_identities ai
        ON ai.account_id = p.steam_id
       AND ai.provider = 'steam'
      WHERE COALESCE(ai.provider_user_id, p.steam_id) IS NOT NULL
      ORDER BY COALESCE(ai.provider_user_id, p.steam_id), p.b1_last_synced DESC NULLS LAST
      ON CONFLICT (steam_inventory_id) DO UPDATE
      SET account_id = COALESCE(EXCLUDED.account_id, b1_inventory_cache.account_id),
          b1_count = GREATEST(EXCLUDED.b1_count, b1_inventory_cache.b1_count),
          synced_at = COALESCE(EXCLUDED.synced_at, b1_inventory_cache.synced_at),
          sync_status = COALESCE(EXCLUDED.sync_status, b1_inventory_cache.sync_status),
          updated_at = now();
      CREATE TABLE IF NOT EXISTS oauth_tokens (
        provider text NOT NULL,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        access_token_cipher text,
        refresh_token_cipher text,
        expires_at timestamptz,
        scopes text,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (provider, account_id)
      );
      CREATE TABLE IF NOT EXISTS external_api_connections (
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        provider text NOT NULL,
        username text,
        base_url text,
        credential_cipher text,
        settings jsonb NOT NULL DEFAULT '{}'::jsonb,
        display_on_profile boolean NOT NULL DEFAULT true,
        sync_status text NOT NULL DEFAULT 'saved',
        last_verified_at timestamptz,
        last_sync_error text,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (account_id, provider)
      );
      CREATE INDEX IF NOT EXISTS external_api_connections_provider_idx
        ON external_api_connections(provider, updated_at DESC);
      CREATE TABLE IF NOT EXISTS user_presence (
        account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        game_provider text,
        game_id text,
        game_name text,
        game_url text,
        game_icon_url text,
        game_started_at timestamptz,
        game_earnings_enabled boolean NOT NULL DEFAULT false,
        game_updated_at timestamptz,
        music_provider text,
        music_media_id text,
        music_title text,
        music_artist text,
        music_album text,
        music_artwork_url text,
        music_external_url text,
        music_embed_url text,
        music_duration_ms integer,
        music_position_ms integer,
        music_is_playing boolean NOT NULL DEFAULT false,
        radio_station_uuid text,
        radio_station_name text,
        radio_stream_url text,
        radio_homepage_url text,
        radio_favicon_url text,
        music_updated_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE user_presence
        ADD COLUMN IF NOT EXISTS game_icon_url text,
        ADD COLUMN IF NOT EXISTS game_started_at timestamptz,
        ADD COLUMN IF NOT EXISTS game_earnings_enabled boolean NOT NULL DEFAULT false;
      CREATE INDEX IF NOT EXISTS user_presence_game_updated_idx ON user_presence(game_updated_at DESC);
      CREATE INDEX IF NOT EXISTS user_presence_music_updated_idx ON user_presence(music_updated_at DESC);
      CREATE TABLE IF NOT EXISTS locked_launch_configs (
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        game_id text NOT NULL,
        steam_app_id text NOT NULL,
        chaster_lock_id text,
        chaster_required boolean NOT NULL DEFAULT true,
        cs2_share_code_cipher text,
        pishock_zeus_enabled boolean NOT NULL DEFAULT false,
        lovense_enabled boolean NOT NULL DEFAULT false,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (account_id, game_id)
      );
      ALTER TABLE locked_launch_configs
        ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true;
      UPDATE locked_launch_configs
        SET chaster_required = false
        WHERE chaster_lock_id IS NULL AND updated_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';
      CREATE TABLE IF NOT EXISTS locked_launch_sessions (
        id text PRIMARY KEY,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        game_id text NOT NULL,
        steam_app_id text NOT NULL,
        status text NOT NULL DEFAULT 'created',
        chaster_lock_id text,
        started_at timestamptz NOT NULL DEFAULT now(),
        ended_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE locked_launch_sessions
        ADD COLUMN IF NOT EXISTS duration_seconds integer NOT NULL DEFAULT 1800,
        ADD COLUMN IF NOT EXISTS ends_at timestamptz,
        ADD COLUMN IF NOT EXISTS requested_ends_at timestamptz,
        ADD COLUMN IF NOT EXISTS chaster_ends_at timestamptz,
        ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS last_sync_at timestamptz,
        ADD COLUMN IF NOT EXISTS remote_status text,
        ADD COLUMN IF NOT EXISTS sync_state text NOT NULL DEFAULT 'local',
        ADD COLUMN IF NOT EXISTS last_sync_error text,
        ADD COLUMN IF NOT EXISTS sync_failures integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS bridge_token_hash text,
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
      UPDATE locked_launch_sessions
        SET chaster_required = false
        WHERE chaster_lock_id IS NULL AND created_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';
      CREATE TABLE IF NOT EXISTS locked_launch_events (
        id bigserial PRIMARY KEY,
        session_id text NOT NULL REFERENCES locked_launch_sessions(id) ON DELETE CASCADE,
        event_type text NOT NULL,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS chasterstrike_demo_logs (
        id text PRIMARY KEY,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        source_type text NOT NULL CHECK (source_type IN ('upload', 'share_code')),
        file_name text,
        demo_sha256 text NOT NULL,
        player_query text NOT NULL,
        player_steam_id text NOT NULL,
        player_name text NOT NULL,
        map_name text,
        preset text NOT NULL CHECK (preset IN ('merciful', 'balanced', 'strict')),
        stats jsonb NOT NULL DEFAULT '{}'::jsonb,
        planned_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
        chaster_lock_id text,
        action_status text NOT NULL DEFAULT 'pending' CHECK (action_status IN ('pending', 'processing', 'applied', 'partial', 'failed', 'skipped')),
        applied_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
        action_error text,
        analyzed_at timestamptz NOT NULL DEFAULT now(),
        applied_at timestamptz,
        UNIQUE (account_id, demo_sha256, player_steam_id)
      );
      CREATE INDEX IF NOT EXISTS idx_chasterstrike_demo_logs_account_time
        ON chasterstrike_demo_logs(account_id, analyzed_at DESC);
      CREATE TABLE IF NOT EXISTS chasterstrike_share_codes (
        id text PRIMARY KEY,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        steam_id text NOT NULL,
        share_code_hash text NOT NULL,
        share_code_cipher text NOT NULL,
        share_code_hint text NOT NULL,
        source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'steam_history')),
        status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'analyzing', 'analyzed', 'expired', 'failed')),
        analysis_id text REFERENCES chasterstrike_demo_logs(id) ON DELETE SET NULL,
        discovered_at timestamptz NOT NULL DEFAULT now(),
        analyzed_at timestamptz,
        last_attempt_at timestamptz,
        last_error text,
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (account_id, share_code_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_chasterstrike_share_codes_account_status
        ON chasterstrike_share_codes(account_id, status, discovered_at DESC);
      CREATE TABLE IF NOT EXISTS chasterstrike_steam_connections (
        account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        steam_id text NOT NULL,
        game_auth_code_cipher text NOT NULL,
        current_share_code_cipher text NOT NULL,
        current_share_code_hash text NOT NULL,
        current_share_code_hint text NOT NULL,
        connection_status text NOT NULL DEFAULT 'ready' CHECK (connection_status IN ('ready', 'needs_attention', 'rate_limited')),
        last_sync_at timestamptz,
        next_sync_at timestamptz,
        last_error text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS chasterstrike_lock_profiles (
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        lock_id text NOT NULL,
        connected_role text NOT NULL DEFAULT 'wearer' CHECK (connected_role IN ('wearer', 'keyholder', 'visitor')),
        lock_title text,
        lock_status text,
        wearer_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
        keyholder_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
        synced_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (account_id, lock_id)
      );
      CREATE INDEX IF NOT EXISTS idx_chasterstrike_lock_profiles_account_sync
        ON chasterstrike_lock_profiles(account_id, synced_at DESC);
      CREATE TABLE IF NOT EXISTS web_sessions (
        token text PRIMARY KEY,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${SESSION_TTL_DAYS} days'),
        last_seen_at timestamptz,
        user_agent text,
        ip_address text,
        browser_name text,
        device_name text
      );
      ALTER TABLE web_sessions
        ADD COLUMN IF NOT EXISTS expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${SESSION_TTL_DAYS} days'),
        ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
        ADD COLUMN IF NOT EXISTS user_agent text,
        ADD COLUMN IF NOT EXISTS ip_address text,
        ADD COLUMN IF NOT EXISTS browser_name text,
        ADD COLUMN IF NOT EXISTS device_name text;
      CREATE TABLE IF NOT EXISTS integration_access_tokens (
        id text PRIMARY KEY,
        provider text NOT NULL,
        provider_user_id text NOT NULL,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        token_hash text NOT NULL UNIQUE,
        device_id text,
        display_name text,
        scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz,
        token_expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${WEBFISHING_TOKEN_TTL_DAYS_VALUE} days'),
        revoked_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE integration_access_tokens
        ADD COLUMN IF NOT EXISTS provider_user_id text,
        ADD COLUMN IF NOT EXISTS device_id text,
        ADD COLUMN IF NOT EXISTS display_name text,
        ADD COLUMN IF NOT EXISTS scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
        ADD COLUMN IF NOT EXISTS token_expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${WEBFISHING_TOKEN_TTL_DAYS_VALUE} days'),
        ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
      DROP TABLE IF EXISTS integration_save_mirrors;
      CREATE TABLE IF NOT EXISTS webfishing_profiles (
        account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        provider_user_id text NOT NULL,
        profile_slot text NOT NULL DEFAULT 'slot_0',
        status text NOT NULL DEFAULT 'illicit_profile',
        avatar_loadout jsonb NOT NULL DEFAULT '{}'::jsonb,
        server_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
        tutorial_skipped boolean NOT NULL DEFAULT true,
        local_save_deleted_at timestamptz,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_synced_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE webfishing_profiles
        ADD COLUMN IF NOT EXISTS provider_user_id text,
        ADD COLUMN IF NOT EXISTS profile_slot text NOT NULL DEFAULT 'slot_0',
        ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'illicit_profile',
        ADD COLUMN IF NOT EXISTS avatar_loadout jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS server_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS tutorial_skipped boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS local_save_deleted_at timestamptz,
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS last_synced_at timestamptz NOT NULL DEFAULT now();
      CREATE TABLE IF NOT EXISTS webfishing_item_definitions (
        item_id text PRIMARY KEY,
        name text NOT NULL,
        category text NOT NULL DEFAULT 'cosmetic',
        rarity text NOT NULL DEFAULT 'Common',
        tradable boolean NOT NULL DEFAULT true,
        marketable boolean NOT NULL DEFAULT true,
        repairable boolean NOT NULL DEFAULT true,
        properties jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE webfishing_item_definitions
        ADD COLUMN IF NOT EXISTS name text,
        ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'cosmetic',
        ADD COLUMN IF NOT EXISTS rarity text NOT NULL DEFAULT 'Common',
        ADD COLUMN IF NOT EXISTS tradable boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS marketable boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS repairable boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS properties jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
      CREATE TABLE IF NOT EXISTS webfishing_season_stats (
        season_id text NOT NULL DEFAULT 'season-0',
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        fish_caught bigint NOT NULL DEFAULT 0,
        fish_sold bigint NOT NULL DEFAULT 0,
        total_sales numeric(20,3) NOT NULL DEFAULT 0,
        shop_purchases bigint NOT NULL DEFAULT 0,
        shop_spent numeric(20,3) NOT NULL DEFAULT 0,
        quests_completed bigint NOT NULL DEFAULT 0,
        species_discovered integer NOT NULL DEFAULT 0,
        titles_unlocked integer NOT NULL DEFAULT 0,
        cosmetics_owned integer NOT NULL DEFAULT 0,
        compendium jsonb NOT NULL DEFAULT '{}'::jsonb,
        completed boolean NOT NULL DEFAULT false,
        last_seen_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (season_id, steam_id)
      );
      ALTER TABLE webfishing_season_stats
        ADD COLUMN IF NOT EXISTS fish_caught bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS fish_sold bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS total_sales numeric(20,3) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS shop_purchases bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS shop_spent numeric(20,3) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS quests_completed bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS species_discovered integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS titles_unlocked integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS cosmetics_owned integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS compendium jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS completed boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
      CREATE INDEX IF NOT EXISTS idx_web_sessions_token_created_at ON web_sessions(token, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_web_sessions_steam_id ON web_sessions(steam_id);
      CREATE UNIQUE INDEX IF NOT EXISTS ux_players_login_username_normalized ON players(login_username_normalized) WHERE login_username_normalized IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_players_email_normalized ON players(email_normalized) WHERE email_normalized IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_players_uid ON players(uid) WHERE uid IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_players_vanity_slug ON players(vanity_slug) WHERE vanity_slug IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_players_uid_public ON players(uid) WHERE hide_from_leaderboard = false;
      CREATE INDEX IF NOT EXISTS idx_players_uid_active_public ON players(uid) WHERE hide_from_leaderboard = false AND deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_b1_inventory_cache_synced ON b1_inventory_cache(synced_at NULLS FIRST);
    CREATE INDEX IF NOT EXISTS idx_player_emotes_steam_updated ON player_emotes(steam_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages(created_at DESC) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_chat_messages_channel_created ON chat_messages(channel, created_at DESC) WHERE recipient_steam_id IS NULL AND deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_chat_messages_dm_created ON chat_messages(steam_id, recipient_steam_id, created_at DESC) WHERE recipient_steam_id IS NOT NULL AND deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_chat_reactions_message ON chat_reactions(message_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_bans_expires ON chat_bans(expires_at);
    CREATE INDEX IF NOT EXISTS idx_chat_blocked_terms_enabled ON chat_blocked_terms(enabled);
    CREATE INDEX IF NOT EXISTS idx_auth_identities_account_id ON auth_identities(account_id);
      CREATE INDEX IF NOT EXISTS idx_auth_identities_email_normalized ON auth_identities(email_normalized) WHERE email_normalized IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_oauth_tokens_account_id ON oauth_tokens(account_id);
      CREATE INDEX IF NOT EXISTS idx_locked_launch_sessions_account_id ON locked_launch_sessions(account_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_locked_launch_events_session_id ON locked_launch_events(session_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_integration_access_tokens_account ON integration_access_tokens(account_id, provider, last_seen_at DESC);
      CREATE INDEX IF NOT EXISTS idx_integration_access_tokens_provider_user ON integration_access_tokens(provider, provider_user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_webfishing_profiles_provider_user ON webfishing_profiles(provider_user_id, last_synced_at DESC);
      CREATE INDEX IF NOT EXISTS idx_webfishing_item_definitions_category ON webfishing_item_definitions(category, rarity, item_id);
      CREATE INDEX IF NOT EXISTS idx_webfishing_season_stats_seen ON webfishing_season_stats(last_seen_at DESC);
      CREATE TABLE IF NOT EXISTS active_effects (
        id bigserial PRIMARY KEY,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        effect_type text NOT NULL,
        multiplier numeric(12,5) NOT NULL DEFAULT 1,
        remaining_uses integer,
        expires_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      DELETE FROM active_effects a
      USING active_effects b
      WHERE a.steam_id = b.steam_id
        AND a.effect_type = b.effect_type
        AND a.id > b.id;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_active_effects_steam_type ON active_effects(steam_id, effect_type);
      UPDATE players SET email_normalized = lower(email) WHERE email IS NOT NULL AND email_normalized IS NULL;
      UPDATE auth_identities SET email_normalized = lower(email) WHERE email IS NOT NULL AND email_normalized IS NULL;
      ALTER TABLE daily_spins
        ADD COLUMN IF NOT EXISTS spin_type text NOT NULL DEFAULT 'day',
        ADD COLUMN IF NOT EXISTS streak integer NOT NULL DEFAULT 0;
      ALTER TABLE daily_spins DROP CONSTRAINT IF EXISTS daily_spins_pkey;
      ALTER TABLE daily_spins ADD PRIMARY KEY (steam_id, spin_type);
      DO $inventory_migration$
      DECLARE
        dependency record;
      BEGIN
        FOR dependency IN
          SELECT c.conrelid::regclass AS table_name,
                 c.conname AS constraint_name,
                 child_column.attname AS column_name
          FROM pg_constraint c
          JOIN pg_attribute child_column
            ON child_column.attrelid = c.conrelid
           AND child_column.attnum = c.conkey[1]
          JOIN pg_attribute parent_column
            ON parent_column.attrelid = c.confrelid
           AND parent_column.attnum = c.confkey[1]
          WHERE c.contype = 'f'
            AND c.confrelid = 'items'::regclass
            AND cardinality(c.conkey) = 1
            AND cardinality(c.confkey) = 1
            AND parent_column.attname = 'id'
        LOOP
          EXECUTE format(
            'ALTER TABLE %s DROP CONSTRAINT %I',
            dependency.table_name,
            dependency.constraint_name
          );
          EXECUTE format(
            'ALTER TABLE %s ALTER COLUMN %I TYPE text USING %I::text',
            dependency.table_name,
            dependency.column_name,
            dependency.column_name
          );
        END LOOP;
      END
      $inventory_migration$;

      ALTER TABLE user_inventory ALTER COLUMN item_id TYPE text USING item_id::text;
      ALTER TABLE shop_items ALTER COLUMN item_id TYPE text USING item_id::text;
      ALTER TABLE items ALTER COLUMN id DROP DEFAULT;
      ALTER TABLE items ALTER COLUMN id TYPE text USING id::text;
      ALTER TABLE items
        ADD COLUMN IF NOT EXISTS domain text NOT NULL DEFAULT 'Arcade',
        ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'Collectible',
        ADD COLUMN IF NOT EXISTS stack_policy text NOT NULL DEFAULT 'instance',
        ADD COLUMN IF NOT EXISTS collection_key text,
        ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS progression jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE items DROP CONSTRAINT IF EXISTS items_stack_policy_check;
      ALTER TABLE items ADD CONSTRAINT items_stack_policy_check CHECK (stack_policy IN ('instance', 'stack', 'material'));
      UPDATE items
      SET domain = CASE
            WHEN id::text LIKE 'webfishing:%' OR type LIKE 'webfishing_%' THEN 'WEBFISHING'
            WHEN type IN ('cue', 'cue_ball', 'felt') THEN 'Pool'
            WHEN type = 'idler_utility' THEN 'Idler'
            ELSE COALESCE(NULLIF(domain, ''), 'Arcade')
          END,
          category = CASE
            WHEN type IN ('utility', 'idler_utility', 'scratcher', 'lottery_ticket', 'webfishing_bait') THEN 'Utility'
            WHEN type IN ('cue', 'webfishing_tool') THEN 'Equipment'
            WHEN type IN ('ball', 'cue_ball', 'trail', 'felt', 'webfishing_cosmetic') THEN 'Style'
            ELSE COALESCE(NULLIF(category, ''), 'Collectible')
          END,
          collection_key = COALESCE(NULLIF(collection_key, ''),
            CASE
              WHEN id::text LIKE 'webfishing:%' OR type LIKE 'webfishing_%' THEN 'webfishing'
              WHEN type IN ('cue', 'cue_ball', 'felt') THEN 'pool'
              WHEN type = 'idler_utility' THEN 'idler'
              ELSE 'arcade'
            END);
      ALTER TABLE user_inventory
        ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
        ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'legacy',
        ADD COLUMN IF NOT EXISTS acquired_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS wear_float numeric(6,5) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS wear_class text NOT NULL DEFAULT 'vintage',
        ADD COLUMN IF NOT EXISTS instance_id uuid NOT NULL DEFAULT gen_random_uuid(),
        ADD COLUMN IF NOT EXISTS acquisition_float numeric(6,5),
        ADD COLUMN IF NOT EXISTS repair_count integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS item_quality text NOT NULL DEFAULT 'vintage',
        ADD COLUMN IF NOT EXISTS paint_index integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS paint_seed integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS acquisition_season text NOT NULL DEFAULT 'Pre-Alpha Artifact',
        ADD COLUMN IF NOT EXISTS favorite boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS protected boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS nickname text,
        ADD COLUMN IF NOT EXISTS binding text NOT NULL DEFAULT 'unbound',
        ADD COLUMN IF NOT EXISTS mastery_xp bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS mastery_level integer NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS use_count bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS traits jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS last_used_at timestamptz,
        ADD COLUMN IF NOT EXISTS broken_at timestamptz;
      UPDATE user_inventory
      SET item_quality = CASE
            WHEN wear_class = 'default' THEN 'default'
            WHEN item_quality IN ('haunted_standard', 'haunted_genuine', 'haunted_vintage') THEN item_quality
            WHEN wear_class = 'vintage' THEN 'vintage'
            WHEN item_quality NOT IN ('standard', 'genuine', 'vintage') THEN 'standard'
            ELSE item_quality
          END,
          acquisition_float = CASE WHEN wear_class = 'wear' THEN COALESCE(acquisition_float, wear_float) ELSE NULL END,
          broken_at = CASE
            WHEN wear_class = 'wear' AND wear_float >= 1 AND item_quality IN ('standard', 'haunted_standard')
              THEN COALESCE(broken_at, updated_at, now())
            ELSE NULL
          END;
      UPDATE user_inventory
      SET wear_class = 'none',
          wear_float = 0,
          acquisition_float = NULL,
          broken_at = NULL
      WHERE item_id IN (
        'webfishing:tool:simple_fishing_rod',
        'webfishing:bait:quality_worms',
        'webfishing:collectible:tide_title'
      );
      ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_quality_check;
      ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_quality_check
        CHECK (item_quality IN ('standard', 'genuine', 'vintage', 'default', 'haunted_standard', 'haunted_genuine', 'haunted_vintage'));
      ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_steam_id_item_id_key;
      CREATE TABLE IF NOT EXISTS user_loadout (
        steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        ball_item_id text NOT NULL DEFAULT 'clash',
        trail_item_id text NOT NULL DEFAULT 'none',
        cue_item_id text NOT NULL DEFAULT 'defaultCue',
        cue_ball_item_id text NOT NULL DEFAULT 'defaultCueBall',
        felt_item_id text NOT NULL DEFAULT 'greenFelt',
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE user_loadout
        ADD COLUMN IF NOT EXISTS cue_ball_item_id text NOT NULL DEFAULT 'defaultCueBall',
        ADD COLUMN IF NOT EXISTS felt_item_id text NOT NULL DEFAULT 'greenFelt';
      CREATE TABLE IF NOT EXISTS auction_listings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        seller_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        item_id text NOT NULL,
        price numeric(18, 2) NOT NULL CHECK (price > 0),
        status text NOT NULL DEFAULT 'active',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        sold_at timestamptz,
        buyer_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL
      );
      ALTER TABLE auction_listings
        ADD COLUMN IF NOT EXISTS inventory_instance_id uuid;
      CREATE TABLE IF NOT EXISTS buy_orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        buyer_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        item_id text NOT NULL,
        price numeric(18, 2) NOT NULL CHECK (price > 0),
        status text NOT NULL DEFAULT 'active',
        escrowed boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        filled_at timestamptz,
        seller_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL
      );
      ALTER TABLE buy_orders
        ADD COLUMN IF NOT EXISTS escrowed boolean NOT NULL DEFAULT false;
      CREATE TABLE IF NOT EXISTS clicker_stats (
        steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        clicks bigint NOT NULL DEFAULT 0,
        pending numeric(18, 2) NOT NULL DEFAULT 0,
        prestige integer NOT NULL DEFAULT 0,
        mastery integer NOT NULL DEFAULT 0,
        last_claim_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE clicker_stats
        ADD COLUMN IF NOT EXISTS mastery integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS upgrades jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS total_earned numeric(18, 3) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS last_tick_at timestamptz NOT NULL DEFAULT now();
      CREATE TABLE IF NOT EXISTS inventory_trade_up_contracts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        signer_username text NOT NULL,
        input_instance_ids uuid[] NOT NULL,
        input_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
        output_instance_id uuid,
        output_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
        accepted_terms_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS inventory_materials (
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        material_id text NOT NULL,
        quantity bigint NOT NULL DEFAULT 0 CHECK (quantity >= 0),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (steam_id, material_id)
      );
      CREATE TABLE IF NOT EXISTS inventory_discoveries (
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        item_id text NOT NULL,
        first_acquired_at timestamptz NOT NULL DEFAULT now(),
        last_acquired_at timestamptz NOT NULL DEFAULT now(),
        acquisition_count bigint NOT NULL DEFAULT 1,
        crafted_count bigint NOT NULL DEFAULT 0,
        salvaged_count bigint NOT NULL DEFAULT 0,
        mastery_peak integer NOT NULL DEFAULT 1,
        PRIMARY KEY (steam_id, item_id)
      );
      CREATE TABLE IF NOT EXISTS inventory_events (
        id bigserial PRIMARY KEY,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        instance_id uuid,
        item_id text,
        event_type text NOT NULL,
        event_data jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS inventory_workshop_progress (
        steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        xp bigint NOT NULL DEFAULT 0 CHECK (xp >= 0),
        level integer NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 100),
        total_salvaged bigint NOT NULL DEFAULT 0 CHECK (total_salvaged >= 0),
        total_crafted bigint NOT NULL DEFAULT 0 CHECK (total_crafted >= 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_binding_check;
      ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_binding_check
        CHECK (binding IN ('unbound', 'account', 'game'));
      ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_mastery_level_check;
      ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_mastery_level_check
        CHECK (mastery_level BETWEEN 1 AND 100);
      UPDATE user_inventory
      SET provenance = jsonb_build_object(
            'origin', COALESCE(NULLIF(source, ''), 'legacy'),
            'firstOwner', steam_id,
            'backfilled', true
          )
      WHERE provenance IS NULL OR provenance = '{}'::jsonb;
      CREATE INDEX IF NOT EXISTS idx_inventory_materials_player ON inventory_materials(steam_id, material_id);
      CREATE INDEX IF NOT EXISTS idx_inventory_discoveries_player ON inventory_discoveries(steam_id, last_acquired_at DESC);
      CREATE INDEX IF NOT EXISTS idx_inventory_events_player_time ON inventory_events(steam_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_user_inventory_player_preferences ON user_inventory(steam_id, favorite DESC, protected DESC, updated_at DESC);
      CREATE TABLE IF NOT EXISTS arcade_mines_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        bet numeric(18, 3) NOT NULL CHECK (bet > 0),
        mine_count integer NOT NULL CHECK (mine_count BETWEEN 1 AND 24),
        mine_positions integer[] NOT NULL,
        revealed_positions integer[] NOT NULL DEFAULT '{}',
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','lost','cashed_out')),
        payout numeric(18, 3) NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        ended_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS idx_arcade_mines_player_active
        ON arcade_mines_sessions (steam_id, status, created_at DESC);
      CREATE TABLE IF NOT EXISTS arcade_crash_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        bet numeric(18, 3) NOT NULL CHECK (bet > 0),
        crash_point numeric(12, 6) NOT NULL CHECK (crash_point >= 1),
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','crashed','cashed_out')),
        cashout_multiplier numeric(12, 6),
        payout numeric(18, 3) NOT NULL DEFAULT 0,
        started_at timestamptz NOT NULL DEFAULT now(),
        ended_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS idx_arcade_crash_player_active
        ON arcade_crash_sessions (steam_id, status, started_at DESC);
      CREATE TABLE IF NOT EXISTS arcade_pool_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        mode text NOT NULL DEFAULT '8-ball',
        opponent text NOT NULL DEFAULT 'bot:normal',
        stake numeric(18, 3) NOT NULL DEFAULT 0,
        reward numeric(18, 3) NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','won','lost','expired')),
        created_at timestamptz NOT NULL DEFAULT now(),
        settled_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS idx_arcade_pool_player_active
        ON arcade_pool_sessions (steam_id, status, created_at DESC);
      CREATE TABLE IF NOT EXISTS arcade_typing_results (
        id bigserial PRIMARY KEY,
        challenge_id uuid NOT NULL UNIQUE,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        mode text NOT NULL CHECK (mode IN ('time','sprint','quote')),
        difficulty text NOT NULL CHECK (difficulty IN ('normal','expert','master')),
        duration_ms integer NOT NULL CHECK (duration_ms BETWEEN 1000 AND 600000),
        chars_typed integer NOT NULL DEFAULT 0,
        correct_chars integer NOT NULL DEFAULT 0,
        errors integer NOT NULL DEFAULT 0,
        wpm numeric(8,2) NOT NULL DEFAULT 0,
        raw_wpm numeric(8,2) NOT NULL DEFAULT 0,
        accuracy numeric(6,2) NOT NULL DEFAULT 0,
        consistency numeric(6,2) NOT NULL DEFAULT 0,
        completed boolean NOT NULL DEFAULT false,
        ranked boolean NOT NULL DEFAULT false,
        reward numeric(20,3) NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_arcade_typing_player_time
        ON arcade_typing_results (steam_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_arcade_typing_ranked_wpm
        ON arcade_typing_results (wpm DESC, created_at ASC)
        WHERE ranked = true;
      CREATE TABLE IF NOT EXISTS pool_matches (
        id bigserial PRIMARY KEY,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        opponent text,
        mode text NOT NULL DEFAULT '8-ball',
        won boolean NOT NULL DEFAULT false,
        stake numeric(18, 2) NOT NULL DEFAULT 0,
        reward numeric(18, 2) NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS user_activity_log (
        id bigserial PRIMARY KEY,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        action text NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS trade_offers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        from_user text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        to_user text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        from_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        to_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        status text NOT NULL DEFAULT 'pending',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK (from_user <> to_user)
      );
      CREATE TABLE IF NOT EXISTS trade_follows (
        follower_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        followed_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (follower_steam_id, followed_steam_id),
        CHECK (follower_steam_id <> followed_steam_id)
      );
      CREATE TABLE IF NOT EXISTS trade_candidate_hides (
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        hidden_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (steam_id, hidden_steam_id),
        CHECK (steam_id <> hidden_steam_id)
      );
      CREATE TABLE IF NOT EXISTS promo_codes (
        code text PRIMARY KEY,
        code_hash text,
        active boolean NOT NULL DEFAULT true,
        reward_coins numeric(18, 2) NOT NULL DEFAULT 0,
        reward_item_id text,
        reward_quantity integer NOT NULL DEFAULT 0,
        reward_quality text NOT NULL DEFAULT 'genuine',
        reward_items jsonb NOT NULL DEFAULT '[]'::jsonb,
        per_account_limit integer NOT NULL DEFAULT 1,
        max_redemptions integer,
        starts_at timestamptz,
        ends_at timestamptz,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE promo_codes
        ADD COLUMN IF NOT EXISTS code_hash text,
        ADD COLUMN IF NOT EXISTS reward_items jsonb NOT NULL DEFAULT '[]'::jsonb;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_promo_codes_code_hash
        ON promo_codes(code_hash)
        WHERE code_hash IS NOT NULL;
      CREATE TABLE IF NOT EXISTS promo_code_redemptions (
        code text NOT NULL REFERENCES promo_codes(code) ON DELETE CASCADE,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        redemption_number integer NOT NULL DEFAULT 1,
        reward_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
        redeemed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (code, steam_id, redemption_number)
      );
      -- Promo codes are intentionally not seeded here. Add real codes privately
      -- in Supabase so source access does not reveal active coupons.
      CREATE TABLE IF NOT EXISTS arcade_seasons (
        id text PRIMARY KEY,
        name text NOT NULL,
        starts_at timestamptz NOT NULL,
        ends_at timestamptz,
        active boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO arcade_seasons (id, name, starts_at, active)
      VALUES ('season-0', 'Season 0', TIMESTAMPTZ '2026-06-18 00:00:00-06', true)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, active = true;
      CREATE TABLE IF NOT EXISTS season_arcade_stats (
        season_id text NOT NULL REFERENCES arcade_seasons(id) ON DELETE CASCADE,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        pachinko_drops bigint NOT NULL DEFAULT 0,
        pachinko_wagered numeric(20,3) NOT NULL DEFAULT 0,
        pachinko_winnings numeric(20,3) NOT NULL DEFAULT 0,
        roulette_bets bigint NOT NULL DEFAULT 0,
        roulette_wagered numeric(20,3) NOT NULL DEFAULT 0,
        roulette_winnings numeric(20,3) NOT NULL DEFAULT 0,
        mines_games bigint NOT NULL DEFAULT 0,
        mines_wagered numeric(20,3) NOT NULL DEFAULT 0,
        mines_winnings numeric(20,3) NOT NULL DEFAULT 0,
        crash_games bigint NOT NULL DEFAULT 0,
        crash_wagered numeric(20,3) NOT NULL DEFAULT 0,
        crash_winnings numeric(20,3) NOT NULL DEFAULT 0,
        pool_games bigint NOT NULL DEFAULT 0,
        pool_wins bigint NOT NULL DEFAULT 0,
        pool_wagered numeric(20,3) NOT NULL DEFAULT 0,
        pool_winnings numeric(20,3) NOT NULL DEFAULT 0,
        clicker_clicks bigint NOT NULL DEFAULT 0,
        clicker_claimed numeric(20,3) NOT NULL DEFAULT 0,
        trade_ups bigint NOT NULL DEFAULT 0,
        promo_redemptions bigint NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (season_id, steam_id)
      );
      CREATE TABLE IF NOT EXISTS pachinko_daily_activity (
        activity_date date PRIMARY KEY,
        drops bigint NOT NULL DEFAULT 0,
        wagered numeric(20,3) NOT NULL DEFAULT 0,
        winnings numeric(20,3) NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS lottery_draws (
        id bigserial PRIMARY KEY,
        name text NOT NULL DEFAULT 'Lottery',
        ticket_price numeric(20,3) NOT NULL DEFAULT ${LOTTERY_TICKET_PRICE},
        jackpot numeric(20,3) NOT NULL DEFAULT ${LOTTERY_BASE_JACKPOT},
        tickets_sold integer NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'active',
        draw_date timestamptz,
        winner_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS lottery_tickets (
        id bigserial PRIMARY KEY,
        draw_id text NOT NULL,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        numbers jsonb NOT NULL DEFAULT '[]'::jsonb,
        purchased_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS lottery_contributions (
        id bigserial PRIMARY KEY,
        draw_id text,
        steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        amount numeric(20,3) NOT NULL CHECK (amount > 0),
        source text NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE lottery_tickets
        ADD COLUMN IF NOT EXISTS draw_id text,
        ADD COLUMN IF NOT EXISTS steam_id text REFERENCES players(steam_id) ON DELETE CASCADE,
        ADD COLUMN IF NOT EXISTS numbers jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS purchased_at timestamptz NOT NULL DEFAULT now();
      ALTER TABLE lottery_contributions
        ADD COLUMN IF NOT EXISTS draw_id text,
        ADD COLUMN IF NOT EXISTS steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS amount numeric(20,3) NOT NULL DEFAULT 0.100,
        ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'economy_sink',
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
      ALTER TABLE lottery_draws
        ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT 'Lottery',
        ADD COLUMN IF NOT EXISTS ticket_price numeric(20,3) NOT NULL DEFAULT ${LOTTERY_TICKET_PRICE},
        ADD COLUMN IF NOT EXISTS jackpot numeric(20,3) NOT NULL DEFAULT ${LOTTERY_BASE_JACKPOT},
        ADD COLUMN IF NOT EXISTS tickets_sold integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
        ADD COLUMN IF NOT EXISTS draw_date timestamptz,
        ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS winner_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL;
      INSERT INTO lottery_draws (name, ticket_price, jackpot, draw_date, status)
      SELECT 'Community Lottery', ${LOTTERY_TICKET_PRICE}, ${LOTTERY_BASE_JACKPOT}, NOW() + INTERVAL '7 days', 'active'
      WHERE NOT EXISTS (
        SELECT 1 FROM lottery_draws WHERE status = 'active'
      );
      CREATE INDEX IF NOT EXISTS idx_lottery_draws_active ON lottery_draws (status, draw_date);
      CREATE INDEX IF NOT EXISTS idx_lottery_tickets_draw ON lottery_tickets (draw_id, purchased_at DESC);
      CREATE INDEX IF NOT EXISTS idx_lottery_contributions_draw ON lottery_contributions (draw_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_auction_listings_item_id ON auction_listings(item_id, status, price);
      CREATE INDEX IF NOT EXISTS idx_buy_orders_item_id ON buy_orders(item_id, status, price DESC);
      CREATE INDEX IF NOT EXISTS idx_trade_offers_users_status ON trade_offers(from_user, to_user, status, created_at DESC);
      DROP INDEX IF EXISTS ux_user_inventory_steam_item_status;
      INSERT INTO user_inventory
        (steam_id, item_id, quantity, status, source, acquired_at, updated_at, wear_float,
         wear_class, acquisition_float, repair_count, item_quality, paint_index, paint_seed, instance_id, acquisition_season,
         favorite, protected, nickname, binding, mastery_xp, mastery_level, use_count, traits, provenance, last_used_at, broken_at)
      SELECT ui.steam_id, ui.item_id, 1, ui.status, ui.source, ui.acquired_at, ui.updated_at,
             ui.wear_float, ui.wear_class, ui.acquisition_float, ui.repair_count,
             ui.item_quality, ui.paint_index, ui.paint_seed, gen_random_uuid(), ui.acquisition_season,
             ui.favorite, ui.protected, ui.nickname, ui.binding, ui.mastery_xp, ui.mastery_level, ui.use_count,
             ui.traits, ui.provenance, ui.last_used_at, ui.broken_at
      FROM user_inventory ui
      CROSS JOIN LATERAL generate_series(2, ui.quantity) copy_number
      WHERE ui.quantity > 1;
      UPDATE user_inventory SET quantity = 1 WHERE quantity > 1;
      INSERT INTO inventory_discoveries
        (steam_id, item_id, first_acquired_at, last_acquired_at, acquisition_count, mastery_peak)
      SELECT steam_id, item_id, MIN(acquired_at), MAX(acquired_at), COUNT(*)::bigint, MAX(mastery_level)
      FROM user_inventory
      GROUP BY steam_id, item_id
      ON CONFLICT (steam_id, item_id) DO UPDATE
      SET first_acquired_at = LEAST(inventory_discoveries.first_acquired_at, EXCLUDED.first_acquired_at),
          last_acquired_at = GREATEST(inventory_discoveries.last_acquired_at, EXCLUDED.last_acquired_at),
          acquisition_count = GREATEST(inventory_discoveries.acquisition_count, EXCLUDED.acquisition_count),
          mastery_peak = GREATEST(inventory_discoveries.mastery_peak, EXCLUDED.mastery_peak);
      ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_paint_seed_check;
      UPDATE user_inventory
      SET paint_index = abs(hashtext(instance_id::text || ':paint')::bigint) % 10000,
          paint_seed = abs(hashtext(instance_id::text || ':seed')::bigint) % 10000,
          acquisition_season = 'Pre-Alpha Artifact'
      WHERE item_quality = 'vintage';
      ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_paint_seed_check CHECK (paint_seed >= 0 AND paint_seed <= 9999);
      DO $$
      DECLARE target record;
      BEGIN
        FOR target IN SELECT * FROM (VALUES
          ('players','balance'), ('transactions','amount'), ('auction_listings','price'),
          ('buy_orders','price'), ('clicker_stats','pending'), ('pool_matches','stake'),
          ('pool_matches','reward'), ('promo_codes','reward_coins'), ('lottery_draws','ticket_price'),
          ('lottery_draws','jackpot')
        ) AS columns_to_convert(table_name, column_name)
        LOOP
          IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = target.table_name AND c.column_name = target.column_name) THEN
            EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE numeric(20,3) USING round(%I::numeric, 3)', target.table_name, target.column_name, target.column_name);
          END IF;
        END LOOP;
      END $$;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_user_inventory_instance_id ON user_inventory(instance_id);
      CREATE INDEX IF NOT EXISTS idx_user_inventory_steam_status ON user_inventory(steam_id, status);
      CREATE INDEX IF NOT EXISTS idx_user_inventory_broken_expiry
        ON user_inventory(broken_at)
        WHERE status = 'active' AND wear_class = 'wear' AND wear_float >= 1;
      CREATE INDEX IF NOT EXISTS idx_promo_redemptions_account ON promo_code_redemptions(steam_id, redeemed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pachinko_scores_steam_id ON pachinko_scores(steam_id);
      CREATE INDEX IF NOT EXISTS idx_pool_matches_steam_id ON pool_matches(steam_id, created_at DESC);
    `);
    await verifyPostgresParameterReuseQueries();
    await verifyAuthSessionRoundTrip();
    arcadeEconomySchemaStatus = { state: 'ready', checkedAt: new Date().toISOString() };
    console.log('Arcade economy tables ready');
    // WEBFISHING items are disabled in every public/runtime path already. Keep
    // the one-time data withdrawal observable, but never let marketplace row
    // locks prevent Railway from promoting an otherwise healthy release.
    try {
      await withdrawWebfishingItems();
    } catch (err) {
      console.error('WEBFISHING item withdrawal deferred:', err.message);
    }
  } catch (err) {
    arcadeEconomySchemaStatus = {
      state: 'failed',
      checkedAt: new Date().toISOString(),
      code: err.code || null
    };
    console.error('Failed to prepare arcade economy tables:', err.message);
  }
}

ensureArcadeEconomyTables();

app.use(session({
  store: new pgSession({
    pool,
    tableName: 'session',
    createTableIfMissing: false
  }),
  secret: SESSION_COOKIE_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { 
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge: SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
    sameSite: 'lax'
  }
}));

app.use(passport.initialize());
app.use(passport.session());

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

const authProviders = new Set(['local']);
const AUTH_PROVIDER_NAMES = new Set([
  'steam', 'google', 'discord', 'chaster', 'reddit', 'xbox', 'epic',
  'psn', 'roblox', 'facebook', 'gog', 'x', 'github', 'bsky', 'wallet',
  'twitch', 'kick', 'spotify', 'soundcloud', 'yandex', 'vk', 'battlenet',
  'osu', 'strava', 'bitbucket', 'patreon', 'tiktok', 'riot', 'gitlab',
  'digitalocean', 'heroku', 'linkedin', 'entra', 'slack', 'atlassian',
  'stripe', 'paypal', 'coinbase', 'pinterest', 'line', 'wechat', 'apple',
  'bungie', 'eve', 'huggingface', 'netlify', 'linear', 'school42', 'naver',
  'kakao', 'salesforce', 'notion', 'box', 'dropbox', 'etsy', 'local'
]);
const ADULT_AUTH_PROVIDER_NAMES = new Set(['chaster']);
const LINK_ONLY_AUTH_PROVIDER_NAMES = new Set([
  'spotify', 'soundcloud', 'stripe', 'paypal', 'coinbase',
  'linear', 'notion', 'dropbox', 'etsy'
]);
const ADULT_CONNECTION_PROVIDERS = new Set(['e621', 'lovense', 'pishock']);
const ADULT_CONNECTION_DISPLAY_COLUMNS = {
  e621: 'e621_display_on_profile',
  lovense: 'lovense_display_on_profile',
  pishock: 'pishock_display_on_profile'
};

function missingAuthEnv(entries) {
  return entries.filter(entry => !entry.value).map(entry => entry.name);
}

function missingAnyAuthEnv(label, entries) {
  return entries.some(entry => entry.value) ? [] : [label];
}

const EXPANDED_DIRECT_OAUTH_PROVIDERS = [
  'riot', 'gitlab', 'digitalocean', 'heroku', 'linkedin', 'entra', 'slack',
  'atlassian', 'stripe', 'paypal', 'coinbase', 'pinterest', 'line', 'apple',
  'bungie', 'eve', 'huggingface', 'netlify', 'linear', 'school42', 'naver',
  'kakao', 'salesforce', 'notion', 'box', 'dropbox', 'etsy'
];

function expandedOAuthConfigSnapshot() {
  return Object.fromEntries(EXPANDED_DIRECT_OAUTH_PROVIDERS.map(provider => {
    const config = DIRECT_OAUTH_PROVIDERS[provider] || {};
    const missing = [];
    if (!config.clientId) missing.push(config.clientIdEnv || `${provider.toUpperCase()}_CLIENT_ID`);
    if (!config.clientSecret && !config.clientSecretOptional) {
      missing.push(config.clientSecretEnv || `${provider.toUpperCase()}_CLIENT_SECRET`);
    }
    return [provider, {
      enabled: missing.length === 0,
      callbackUrl: config.callbackUrl,
      scope: config.scope || '',
      linkOnly: config.linkOnly === true,
      approvalRequired: config.approvalRequired === true,
      missing
    }];
  }));
}

function authConfigSnapshot() {
  const oauthMissing = (idLabel, secretLabel, idEntries, secretEntries) => [
    ...missingAnyAuthEnv(idLabel, idEntries),
    ...missingAnyAuthEnv(secretLabel, secretEntries)
  ];
  const googleMissing = oauthMissing(
    'GOOGLE_CLIENT_ID or GOOGLE_OAUTH_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET or GOOGLE_OAUTH_CLIENT_SECRET',
    [
      { name: 'GOOGLE_CLIENT_ID', value: GOOGLE_CLIENT_ID_ENV },
      { name: 'GOOGLE_OAUTH_CLIENT_ID', value: GOOGLE_OAUTH_CLIENT_ID },
      { name: 'OAUTH_GOOGLE_CLIENT_ID', value: OAUTH_GOOGLE_CLIENT_ID }
    ],
    [
      { name: 'GOOGLE_CLIENT_SECRET', value: GOOGLE_CLIENT_SECRET_ENV },
      { name: 'GOOGLE_OAUTH_CLIENT_SECRET', value: GOOGLE_OAUTH_CLIENT_SECRET },
      { name: 'OAUTH_GOOGLE_CLIENT_SECRET', value: OAUTH_GOOGLE_CLIENT_SECRET }
    ]
  );
  const discordMissing = oauthMissing(
    'DISCORD_CLIENT_ID or DISCORD_OAUTH_CLIENT_ID',
    'DISCORD_CLIENT_SECRET or DISCORD_OAUTH_CLIENT_SECRET',
    [
      { name: 'DISCORD_CLIENT_ID', value: DISCORD_CLIENT_ID_ENV },
      { name: 'DISCORD_OAUTH_CLIENT_ID', value: DISCORD_OAUTH_CLIENT_ID },
      { name: 'OAUTH_DISCORD_CLIENT_ID', value: OAUTH_DISCORD_CLIENT_ID }
    ],
    [
      { name: 'DISCORD_CLIENT_SECRET', value: DISCORD_CLIENT_SECRET_ENV },
      { name: 'DISCORD_OAUTH_CLIENT_SECRET', value: DISCORD_OAUTH_CLIENT_SECRET },
      { name: 'OAUTH_DISCORD_CLIENT_SECRET', value: OAUTH_DISCORD_CLIENT_SECRET }
    ]
  );
  const chasterMissing = oauthMissing(
    'CHASTER_CLIENT_ID or CHASTER_OAUTH_CLIENT_ID',
    'CHASTER_CLIENT_SECRET or CHASTER_OAUTH_CLIENT_SECRET',
    [
      { name: 'CHASTER_CLIENT_ID', value: CHASTER_CLIENT_ID_ENV },
      { name: 'CHASTER_OAUTH_CLIENT_ID', value: CHASTER_OAUTH_CLIENT_ID },
      { name: 'OAUTH_CHASTER_CLIENT_ID', value: OAUTH_CHASTER_CLIENT_ID }
    ],
    [
      { name: 'CHASTER_CLIENT_SECRET', value: CHASTER_CLIENT_SECRET_ENV },
      { name: 'CHASTER_OAUTH_CLIENT_SECRET', value: CHASTER_OAUTH_CLIENT_SECRET },
      { name: 'OAUTH_CHASTER_CLIENT_SECRET', value: OAUTH_CHASTER_CLIENT_SECRET }
    ]
  );
  const redditMissing = oauthMissing(
    'REDDIT_CLIENT_ID or REDDIT_OAUTH_CLIENT_ID',
    'REDDIT_CLIENT_SECRET or REDDIT_OAUTH_CLIENT_SECRET',
    [
      { name: 'REDDIT_CLIENT_ID', value: REDDIT_CLIENT_ID_ENV },
      { name: 'REDDIT_OAUTH_CLIENT_ID', value: REDDIT_OAUTH_CLIENT_ID },
      { name: 'OAUTH_REDDIT_CLIENT_ID', value: OAUTH_REDDIT_CLIENT_ID }
    ],
    [
      { name: 'REDDIT_CLIENT_SECRET', value: REDDIT_CLIENT_SECRET_ENV },
      { name: 'REDDIT_OAUTH_CLIENT_SECRET', value: REDDIT_OAUTH_CLIENT_SECRET },
      { name: 'OAUTH_REDDIT_CLIENT_SECRET', value: OAUTH_REDDIT_CLIENT_SECRET }
    ]
  );
  const twitchMissing = oauthMissing(
    'TWITCH_CLIENT_ID or TWITCH_OAUTH_CLIENT_ID',
    'TWITCH_CLIENT_SECRET or TWITCH_OAUTH_CLIENT_SECRET',
    [
      { name: 'TWITCH_CLIENT_ID', value: TWITCH_CLIENT_ID_ENV },
      { name: 'TWITCH_OAUTH_CLIENT_ID', value: TWITCH_OAUTH_CLIENT_ID }
    ],
    [
      { name: 'TWITCH_CLIENT_SECRET', value: TWITCH_CLIENT_SECRET_ENV },
      { name: 'TWITCH_OAUTH_CLIENT_SECRET', value: TWITCH_OAUTH_CLIENT_SECRET }
    ]
  );
  const kickMissing = oauthMissing(
    'KICK_CLIENT_ID or KICK_OAUTH_CLIENT_ID',
    'KICK_CLIENT_SECRET or KICK_OAUTH_CLIENT_SECRET',
    [
      { name: 'KICK_CLIENT_ID', value: KICK_CLIENT_ID_ENV },
      { name: 'KICK_OAUTH_CLIENT_ID', value: KICK_OAUTH_CLIENT_ID }
    ],
    [
      { name: 'KICK_CLIENT_SECRET', value: KICK_CLIENT_SECRET_ENV },
      { name: 'KICK_OAUTH_CLIENT_SECRET', value: KICK_OAUTH_CLIENT_SECRET }
    ]
  );
  const xboxMissing = oauthMissing(
    'XBOX_CLIENT_ID or MICROSOFT_CLIENT_ID',
    'XBOX_CLIENT_SECRET or MICROSOFT_CLIENT_SECRET',
    [
      { name: 'XBOX_CLIENT_ID', value: XBOX_CLIENT_ID_ENV },
      { name: 'MICROSOFT_CLIENT_ID', value: MICROSOFT_CLIENT_ID }
    ],
    [
      { name: 'XBOX_CLIENT_SECRET', value: XBOX_CLIENT_SECRET_ENV },
      { name: 'MICROSOFT_CLIENT_SECRET', value: MICROSOFT_CLIENT_SECRET }
    ]
  );
  const epicMissing = oauthMissing(
    'EPIC_CLIENT_ID or EPIC_OAUTH_CLIENT_ID',
    'EPIC_CLIENT_SECRET or EPIC_OAUTH_CLIENT_SECRET',
    [
      { name: 'EPIC_CLIENT_ID', value: EPIC_CLIENT_ID_ENV },
      { name: 'EPIC_OAUTH_CLIENT_ID', value: EPIC_OAUTH_CLIENT_ID }
    ],
    [
      { name: 'EPIC_CLIENT_SECRET', value: EPIC_CLIENT_SECRET_ENV },
      { name: 'EPIC_OAUTH_CLIENT_SECRET', value: EPIC_OAUTH_CLIENT_SECRET }
    ]
  );
  const robloxMissing = oauthMissing(
    'ROBLOX_CLIENT_ID or ROBLOX_OAUTH_CLIENT_ID',
    'ROBLOX_CLIENT_SECRET or ROBLOX_OAUTH_CLIENT_SECRET',
    [
      { name: 'ROBLOX_CLIENT_ID', value: ROBLOX_CLIENT_ID_ENV },
      { name: 'ROBLOX_OAUTH_CLIENT_ID', value: ROBLOX_OAUTH_CLIENT_ID }
    ],
    [
      { name: 'ROBLOX_CLIENT_SECRET', value: ROBLOX_CLIENT_SECRET_ENV },
      { name: 'ROBLOX_OAUTH_CLIENT_SECRET', value: ROBLOX_OAUTH_CLIENT_SECRET }
    ]
  );
  const facebookMissing = oauthMissing(
    'FACEBOOK_CLIENT_ID or FACEBOOK_OAUTH_CLIENT_ID',
    'FACEBOOK_CLIENT_SECRET or FACEBOOK_OAUTH_CLIENT_SECRET',
    [
      { name: 'FACEBOOK_CLIENT_ID', value: FACEBOOK_CLIENT_ID_ENV },
      { name: 'FACEBOOK_OAUTH_CLIENT_ID', value: FACEBOOK_OAUTH_CLIENT_ID }
    ],
    [
      { name: 'FACEBOOK_CLIENT_SECRET', value: FACEBOOK_CLIENT_SECRET_ENV },
      { name: 'FACEBOOK_OAUTH_CLIENT_SECRET', value: FACEBOOK_OAUTH_CLIENT_SECRET }
    ]
  );
  const gogMissing = [
    ...oauthMissing(
      'GOG_CLIENT_ID or GOG_OAUTH_CLIENT_ID',
      'GOG_CLIENT_SECRET or GOG_OAUTH_CLIENT_SECRET',
      [
        { name: 'GOG_CLIENT_ID', value: GOG_CLIENT_ID_ENV },
        { name: 'GOG_OAUTH_CLIENT_ID', value: GOG_OAUTH_CLIENT_ID }
      ],
      [
        { name: 'GOG_CLIENT_SECRET', value: GOG_CLIENT_SECRET_ENV },
        { name: 'GOG_OAUTH_CLIENT_SECRET', value: GOG_OAUTH_CLIENT_SECRET }
      ]
    ),
    ...missingAuthEnv([
      { name: 'GOG_AUTHORIZATION_URL', value: GOG_AUTHORIZATION_ENDPOINT },
      { name: 'GOG_TOKEN_URL', value: GOG_TOKEN_ENDPOINT },
      { name: 'GOG_USERINFO_URL', value: GOG_USERINFO_ENDPOINT }
    ])
  ];
  const xMissing = oauthMissing(
    'X_CLIENT_ID or X_OAUTH_CLIENT_ID',
    'X_CLIENT_SECRET or X_OAUTH_CLIENT_SECRET',
    [
      { name: 'X_CLIENT_ID', value: X_CLIENT_ID_ENV },
      { name: 'X_OAUTH_CLIENT_ID', value: X_OAUTH_CLIENT_ID }
    ],
    [
      { name: 'X_CLIENT_SECRET', value: X_CLIENT_SECRET_ENV },
      { name: 'X_OAUTH_CLIENT_SECRET', value: X_OAUTH_CLIENT_SECRET }
    ]
  );
  const githubMissing = oauthMissing(
    'GITHUB_CLIENT_ID or GITHUB_OAUTH_CLIENT_ID',
    'GITHUB_CLIENT_SECRET or GITHUB_OAUTH_CLIENT_SECRET',
    [
      { name: 'GITHUB_CLIENT_ID', value: GITHUB_CLIENT_ID_ENV },
      { name: 'GITHUB_OAUTH_CLIENT_ID', value: GITHUB_OAUTH_CLIENT_ID }
    ],
    [
      { name: 'GITHUB_CLIENT_SECRET', value: GITHUB_CLIENT_SECRET_ENV },
      { name: 'GITHUB_OAUTH_CLIENT_SECRET', value: GITHUB_OAUTH_CLIENT_SECRET }
    ]
  );
  const spotifyMissing = oauthMissing(
    'SPOTIFY_CLIENT_ID',
    'SPOTIFY_CLIENT_SECRET',
    [{ name: 'SPOTIFY_CLIENT_ID', value: SPOTIFY_CLIENT_ID }],
    [{ name: 'SPOTIFY_CLIENT_SECRET', value: SPOTIFY_CLIENT_SECRET }]
  );
  const soundcloudMissing = oauthMissing(
    'SOUNDCLOUD_CLIENT_ID',
    'SOUNDCLOUD_CLIENT_SECRET',
    [{ name: 'SOUNDCLOUD_CLIENT_ID', value: SOUNDCLOUD_CLIENT_ID }],
    [{ name: 'SOUNDCLOUD_CLIENT_SECRET', value: SOUNDCLOUD_CLIENT_SECRET }]
  );
  const yandexMissing = oauthMissing(
    'YANDEX_CLIENT_ID',
    'YANDEX_CLIENT_SECRET',
    [{ name: 'YANDEX_CLIENT_ID', value: YANDEX_CLIENT_ID }],
    [{ name: 'YANDEX_CLIENT_SECRET', value: YANDEX_CLIENT_SECRET }]
  );
  const vkMissing = missingAuthEnv([
    { name: 'VK_CLIENT_ID', value: VK_CLIENT_ID }
  ]);
  const battlenetMissing = oauthMissing(
    'BATTLENET_CLIENT_ID',
    'BATTLENET_CLIENT_SECRET',
    [{ name: 'BATTLENET_CLIENT_ID', value: BATTLENET_CLIENT_ID }],
    [{ name: 'BATTLENET_CLIENT_SECRET', value: BATTLENET_CLIENT_SECRET }]
  );
  const osuMissing = oauthMissing(
    'OSU_CLIENT_ID',
    'OSU_CLIENT_SECRET',
    [{ name: 'OSU_CLIENT_ID', value: OSU_CLIENT_ID }],
    [{ name: 'OSU_CLIENT_SECRET', value: OSU_CLIENT_SECRET }]
  );
  const stravaMissing = oauthMissing(
    'STRAVA_CLIENT_ID',
    'STRAVA_CLIENT_SECRET',
    [{ name: 'STRAVA_CLIENT_ID', value: STRAVA_CLIENT_ID }],
    [{ name: 'STRAVA_CLIENT_SECRET', value: STRAVA_CLIENT_SECRET }]
  );
  const bitbucketMissing = oauthMissing(
    'BITBUCKET_CLIENT_ID',
    'BITBUCKET_CLIENT_SECRET',
    [{ name: 'BITBUCKET_CLIENT_ID', value: BITBUCKET_CLIENT_ID }],
    [{ name: 'BITBUCKET_CLIENT_SECRET', value: BITBUCKET_CLIENT_SECRET }]
  );
  const patreonMissing = oauthMissing(
    'PATREON_CLIENT_ID',
    'PATREON_CLIENT_SECRET',
    [{ name: 'PATREON_CLIENT_ID', value: PATREON_CLIENT_ID }],
    [{ name: 'PATREON_CLIENT_SECRET', value: PATREON_CLIENT_SECRET }]
  );
  const tiktokMissing = oauthMissing(
    'TIKTOK_CLIENT_KEY',
    'TIKTOK_CLIENT_SECRET',
    [{ name: 'TIKTOK_CLIENT_KEY', value: TIKTOK_CLIENT_KEY }],
    [{ name: 'TIKTOK_CLIENT_SECRET', value: TIKTOK_CLIENT_SECRET }]
  );
  const bskyMissing = oauthMissing(
    'BSKY_CLIENT_ID',
    'BSKY_CLIENT_SECRET',
    [{ name: 'BSKY_CLIENT_ID', value: BSKY_OAUTH_CLIENT_ID }],
    [{ name: 'BSKY_CLIENT_SECRET', value: BSKY_OAUTH_CLIENT_SECRET }]
  );
  const walletMissing = [
    ...missingAnyAuthEnv('WALLETCONNECT_PROJECT_ID or PRIVY_APP_ID', [
      { name: 'WALLETCONNECT_PROJECT_ID', value: WALLETCONNECT_PROJECT_ID },
      { name: 'PRIVY_APP_ID', value: PRIVY_APP_ID },
      { name: 'PRIVY_CLIENT_ID', value: PRIVY_CLIENT_ID }
    ])
  ];
  const steamMissing = missingAnyAuthEnv('STEAM_API_KEY or STEAM_WEB_API_KEY', [
    { name: 'STEAM_API_KEY', value: STEAM_API_KEY_ENV },
    { name: 'STEAM_WEB_API_KEY', value: STEAM_WEB_API_KEY },
    { name: 'STEAM_KEY', value: STEAM_KEY }
  ]);
  return {
    providers: {
      steam: {
        enabled: Boolean(STEAM_CALLBACK_URL && STEAM_REALM),
        callbackUrl: STEAM_CALLBACK_URL,
        realm: STEAM_REALM,
        apiKeyConfigured: Boolean(STEAM_API_KEY),
        missing: steamMissing
      },
      local: {
        enabled: true
      },
      google: {
        enabled: googleMissing.length === 0,
        callbackUrl: GOOGLE_CALLBACK_URL,
        missing: googleMissing
      },
      discord: {
        enabled: discordMissing.length === 0,
        callbackUrl: DISCORD_CALLBACK_URL,
        missing: discordMissing
      },
      chaster: {
        enabled: chasterMissing.length === 0,
        callbackUrl: CHASTER_CALLBACK_URL,
        scope: CHASTER_OAUTH_SCOPE || 'profile locks keyholder',
        adultOnly: true,
        missing: chasterMissing
      },
      reddit: {
        enabled: redditMissing.length === 0,
        callbackUrl: REDDIT_CALLBACK_URL,
        scope: 'identity',
        missing: redditMissing
      },
      twitch: {
        enabled: twitchMissing.length === 0,
        callbackUrl: TWITCH_CALLBACK_URL,
        scope: 'user:read:email user:read:emotes',
        missing: twitchMissing
      },
      kick: {
        enabled: kickMissing.length === 0,
        callbackUrl: KICK_CALLBACK_URL,
        scope: 'user:read',
        missing: kickMissing
      },
      xbox: {
        enabled: xboxMissing.length === 0,
        callbackUrl: XBOX_CALLBACK_URL,
        scope: 'User.Read',
        missing: xboxMissing
      },
      epic: {
        enabled: epicMissing.length === 0,
        callbackUrl: EPIC_CALLBACK_URL,
        scope: 'basic_profile',
        missing: epicMissing
      },
      roblox: {
        enabled: robloxMissing.length === 0,
        callbackUrl: ROBLOX_CALLBACK_URL,
        scope: 'openid profile',
        missing: robloxMissing
      },
      facebook: {
        enabled: facebookMissing.length === 0,
        callbackUrl: FACEBOOK_CALLBACK_URL,
        scope: 'public_profile email',
        missing: facebookMissing
      },
      gog: {
        enabled: gogMissing.length === 0,
        callbackUrl: GOG_CALLBACK_URL,
        missing: gogMissing
      },
      x: {
        enabled: xMissing.length === 0,
        callbackUrl: X_CALLBACK_URL,
        scope: 'users.read tweet.read offline.access',
        missing: xMissing
      },
      github: {
        enabled: githubMissing.length === 0,
        callbackUrl: GITHUB_CALLBACK_URL,
        scope: 'read:user user:email',
        missing: githubMissing
      },
      spotify: {
        enabled: spotifyMissing.length === 0,
        callbackUrl: SPOTIFY_CALLBACK_URL,
        scope: 'user-read-private user-read-email user-read-currently-playing user-read-playback-state',
        linkOnly: true,
        missing: spotifyMissing
      },
      soundcloud: {
        enabled: soundcloudMissing.length === 0,
        callbackUrl: SOUNDCLOUD_CALLBACK_URL,
        linkOnly: true,
        missing: soundcloudMissing
      },
      yandex: {
        enabled: yandexMissing.length === 0,
        callbackUrl: YANDEX_CALLBACK_URL,
        scope: 'login:info login:email login:avatar',
        missing: yandexMissing
      },
      vk: {
        enabled: vkMissing.length === 0,
        callbackUrl: VK_CALLBACK_URL,
        scope: 'email',
        missing: vkMissing
      },
      battlenet: {
        enabled: battlenetMissing.length === 0,
        callbackUrl: BATTLENET_CALLBACK_URL,
        scope: 'openid',
        missing: battlenetMissing
      },
      osu: {
        enabled: osuMissing.length === 0,
        callbackUrl: OSU_CALLBACK_URL,
        scope: 'public identify',
        missing: osuMissing
      },
      strava: {
        enabled: stravaMissing.length === 0,
        callbackUrl: STRAVA_CALLBACK_URL,
        scope: 'read',
        missing: stravaMissing
      },
      bitbucket: {
        enabled: bitbucketMissing.length === 0,
        callbackUrl: BITBUCKET_CALLBACK_URL,
        scope: 'account email',
        missing: bitbucketMissing
      },
      patreon: {
        enabled: patreonMissing.length === 0,
        callbackUrl: PATREON_CALLBACK_URL,
        scope: 'identity identity[email]',
        missing: patreonMissing
      },
      tiktok: {
        enabled: tiktokMissing.length === 0,
        callbackUrl: TIKTOK_CALLBACK_URL,
        scope: 'user.info.basic',
        missing: tiktokMissing
      },
      ...expandedOAuthConfigSnapshot(),
      bsky: {
        enabled: false,
        callbackUrl: BSKY_CALLBACK_URL,
        missing: bskyMissing.length ? bskyMissing : ['Bluesky OAuth is not enabled in this build yet.']
      },
      wallet: {
        enabled: false,
        provider: 'walletconnect',
        missing: walletMissing.length ? walletMissing : ['WalletConnect AppKit/SIWE must be wired in the browser before wallet sign-in can be enabled.']
      },
      psn: {
        enabled: false,
        manualOnly: true,
        missing: ['PlayStation Network OAuth is partner-gated; add as a manual profile link for now.']
      },
      wechat: {
        enabled: false,
        manualOnly: true,
        missing: ['WeChat Login requires an approved Open Platform application; this build does not pretend a generic OAuth flow exists.']
      }
    },
    frontendUrl: FRONTEND_URL,
    apiOrigin: API_ORIGIN,
    recovery: {
      recoveryKeys: true,
      emailEnabled: EMAIL_RECOVERY_ENABLED,
      smsEnabled: SMS_RECOVERY_ENABLED,
      authenticatorApps: true,
      authenticatorStandard: 'TOTP (RFC 6238)'
    }
  };
}

function publicAuthConfigSnapshot() {
  const snapshot = authConfigSnapshot();
  for (const provider of ADULT_AUTH_PROVIDER_NAMES) delete snapshot.providers[provider];
  return snapshot;
}

const EXTERNAL_API_CONNECTION_CATALOG = Object.freeze({
  monkeytype: {
    label: 'Monkeytype',
    category: 'Typing',
    method: 'ape_key',
    credentialLabel: 'ApeKey',
    userConfigurable: true,
    optionalUsername: true,
    verify: 'monkeytype',
    profileUrl: username => `https://monkeytype.com/profile/${encodeURIComponent(username)}`,
    docsUrl: 'https://api.monkeytype.com/docs/',
    summary: 'Imports completed tests, time typing, streak, and a 60-second personal best.'
  },
  lastfm: {
    label: 'Last.fm',
    category: 'Music',
    method: 'app_oauth',
    appEnv: ['LASTFM_API_KEY', 'LASTFM_SHARED_SECRET'],
    credentialLabel: 'User session key',
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://www.last.fm/user/${encodeURIComponent(username)}`,
    docsUrl: 'https://www.last.fm/api',
    summary: 'Scrobbles and recent listening; full write access needs a Last.fm app session.'
  },
  listenbrainz: {
    label: 'ListenBrainz',
    category: 'Music',
    method: 'user_token',
    credentialLabel: 'User token',
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://listenbrainz.org/user/${encodeURIComponent(username)}/`,
    docsUrl: 'https://listenbrainz.readthedocs.io/',
    summary: 'Open listening history and now-playing data.'
  },
  yandexmusic: {
    label: 'Yandex Music',
    category: 'Music',
    method: 'oauth',
    appEnv: ['YANDEX_CLIENT_ID', 'YANDEX_CLIENT_SECRET'],
    connectProvider: 'yandex',
    docsUrl: 'https://music.yandex.com/',
    summary: 'Yandex ID links the profile; public album and track links play through the Yandex Music embed.'
  },
  youtube: {
    label: 'YouTube / YouTube Music',
    category: 'Music',
    method: 'app_oauth',
    appEnv: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'YOUTUBE_API_KEY'],
    docsUrl: 'https://developers.google.com/youtube/v3',
    summary: 'YouTube account activity through Google OAuth and the YouTube Data API.'
  },
  spotify: {
    label: 'Spotify',
    category: 'Music',
    method: 'oauth',
    appEnv: ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'],
    connectProvider: 'spotify',
    docsUrl: 'https://developer.spotify.com/documentation/web-api',
    summary: 'Currently-playing presence through the existing linked-account flow.'
  },
  soundcloud: {
    label: 'SoundCloud',
    category: 'Music',
    method: 'oauth',
    appEnv: ['SOUNDCLOUD_CLIENT_ID', 'SOUNDCLOUD_CLIENT_SECRET'],
    connectProvider: 'soundcloud',
    docsUrl: 'https://developers.soundcloud.com/docs/api/guide',
    summary: 'Profile and playback embeds through the existing linked-account flow.'
  },
  radiobrowser: {
    label: 'Radio Browser',
    category: 'Music',
    method: 'public_api',
    appEnv: ['RADIO_BROWSER_API_BASE_URL'],
    defaultConfigured: true,
    docsUrl: 'https://api.radio-browser.info/',
    summary: 'Community-maintained local and worldwide internet-radio directory.'
  },
  battlenet: {
    label: 'Battle.net',
    category: 'Games',
    method: 'app_oauth',
    appEnv: ['BATTLENET_CLIENT_ID', 'BATTLENET_CLIENT_SECRET', 'BATTLENET_CALLBACK_URL'],
    connectProvider: 'battlenet',
    docsUrl: 'https://develop.battle.net/documentation/guides/using-oauth',
    summary: 'Battle.net profile and supported Blizzard game data.'
  },
  riot: {
    label: 'Riot Games',
    category: 'Games',
    method: 'partner_api',
    appEnv: ['RIOT_API_KEY'],
    needsUsername: true,
    userConfigurable: true,
    docsUrl: 'https://developer.riotgames.com/',
    summary: 'Riot ID can be saved now; production RSO access is approval-gated.'
  },
  playstation: {
    label: 'PlayStation Network',
    category: 'Games',
    method: 'partner_gated',
    needsUsername: true,
    userConfigurable: true,
    docsUrl: 'https://partners.playstation.net/',
    summary: 'Manual profile only until Sony grants partner API access.'
  },
  nintendo: {
    label: 'Nintendo',
    category: 'Games',
    method: 'unavailable',
    needsUsername: true,
    userConfigurable: true,
    docsUrl: 'https://developer.nintendo.com/',
    summary: 'Manual profile only; no public consumer account API is advertised.'
  },
  osu: {
    label: 'osu!',
    category: 'Games',
    method: 'app_oauth',
    appEnv: ['OSU_CLIENT_ID', 'OSU_CLIENT_SECRET', 'OSU_CALLBACK_URL'],
    connectProvider: 'osu',
    profileUrl: username => `https://osu.ppy.sh/users/${encodeURIComponent(username)}`,
    docsUrl: 'https://osu.ppy.sh/docs/index.html',
    summary: 'Public player profile now, OAuth-backed scores when the app is configured.'
  },
  chesscom: {
    label: 'Chess.com',
    category: 'Games',
    method: 'public_username',
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://www.chess.com/member/${encodeURIComponent(username)}`,
    docsUrl: 'https://www.chess.com/news/view/published-data-api',
    summary: 'Public ratings and recent game activity.'
  },
  lichess: {
    label: 'Lichess',
    category: 'Games',
    method: 'user_token',
    credentialLabel: 'Personal API token',
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://lichess.org/@/${encodeURIComponent(username)}`,
    docsUrl: 'https://lichess.org/api',
    summary: 'Ratings and game activity; a token is optional for private data.'
  },
  strava: {
    label: 'Strava',
    category: 'Activity',
    method: 'app_oauth',
    appEnv: ['STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET', 'STRAVA_CALLBACK_URL'],
    connectProvider: 'strava',
    docsUrl: 'https://developers.strava.com/docs/',
    summary: 'Fitness activity through a separately configured Strava OAuth app.'
  },
  trakt: {
    label: 'Trakt',
    category: 'Activity',
    method: 'app_oauth',
    appEnv: ['TRAKT_CLIENT_ID', 'TRAKT_CLIENT_SECRET', 'TRAKT_CALLBACK_URL'],
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://trakt.tv/users/${encodeURIComponent(username)}`,
    docsUrl: 'https://trakt.docs.apiary.io/',
    summary: 'TV and movie watching history.'
  },
  letterboxd: {
    label: 'Letterboxd',
    category: 'Activity',
    method: 'partner_gated',
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://letterboxd.com/${encodeURIComponent(username)}/`,
    docsUrl: 'https://letterboxd.com/api-beta/',
    summary: 'Manual public profile until API access is approved.'
  },
  duolingo: {
    label: 'Duolingo',
    category: 'Activity',
    method: 'unofficial_public',
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://www.duolingo.com/profile/${encodeURIComponent(username)}`,
    docsUrl: 'https://www.duolingo.com/',
    summary: 'Manual public profile; no unsupported private endpoint is called.'
  },
  anilist: {
    label: 'AniList',
    category: 'Activity',
    method: 'app_oauth',
    appEnv: ['ANILIST_CLIENT_ID', 'ANILIST_CLIENT_SECRET', 'ANILIST_CALLBACK_URL'],
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://anilist.co/user/${encodeURIComponent(username)}/`,
    docsUrl: 'https://docs.anilist.co/',
    summary: 'Anime and manga activity through AniList GraphQL.'
  },
  myanimelist: {
    label: 'MyAnimeList',
    category: 'Activity',
    method: 'app_oauth',
    appEnv: ['MYANIMELIST_CLIENT_ID', 'MYANIMELIST_CLIENT_SECRET', 'MYANIMELIST_CALLBACK_URL'],
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://myanimelist.net/profile/${encodeURIComponent(username)}`,
    docsUrl: 'https://myanimelist.net/apiconfig/references/api/v2',
    summary: 'Anime and manga activity after configuring a MAL OAuth client.'
  },
  githubactivity: {
    label: 'GitHub Activity',
    category: 'Developer',
    method: 'oauth',
    appEnv: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'],
    connectProvider: 'github',
    docsUrl: 'https://docs.github.com/en/rest',
    summary: 'Public developer activity through the existing GitHub connection.'
  },
  gitlab: {
    label: 'GitLab',
    category: 'Developer',
    method: 'user_token',
    credentialLabel: 'Personal access token',
    needsUsername: true,
    needsBaseUrl: true,
    defaultBaseUrl: 'https://gitlab.com',
    userConfigurable: true,
    docsUrl: 'https://docs.gitlab.com/api/',
    summary: 'GitLab.com or self-managed profile and contribution activity.'
  },
  bitbucket: {
    label: 'Bitbucket',
    category: 'Developer',
    method: 'app_oauth',
    appEnv: ['BITBUCKET_CLIENT_ID', 'BITBUCKET_CLIENT_SECRET', 'BITBUCKET_CALLBACK_URL'],
    connectProvider: 'bitbucket',
    profileUrl: username => `https://bitbucket.org/${encodeURIComponent(username)}/`,
    docsUrl: 'https://developer.atlassian.com/cloud/bitbucket/rest/',
    summary: 'Bitbucket profile now, OAuth-backed activity when configured.'
  },
  bluesky: {
    label: 'Bluesky',
    category: 'Social',
    method: 'oauth_pending',
    appEnv: ['BSKY_CLIENT_ID', 'BSKY_CLIENT_SECRET', 'BSKY_CALLBACK_URL'],
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://bsky.app/profile/${encodeURIComponent(username)}`,
    docsUrl: 'https://docs.bsky.app/docs/advanced-guides/oauth-client',
    summary: 'Profile can be saved now; the existing placeholder OAuth flow remains disabled.'
  },
  mastodon: {
    label: 'Mastodon',
    category: 'Social',
    method: 'user_token',
    credentialLabel: 'Access token',
    needsUsername: true,
    needsBaseUrl: true,
    userConfigurable: true,
    docsUrl: 'https://docs.joinmastodon.org/api/',
    summary: 'Per-instance profile connection.'
  },
  tumblr: {
    label: 'Tumblr',
    category: 'Social',
    method: 'app_oauth',
    appEnv: ['TUMBLR_CONSUMER_KEY', 'TUMBLR_CONSUMER_SECRET', 'TUMBLR_CALLBACK_URL'],
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://${encodeURIComponent(username)}.tumblr.com/`,
    docsUrl: 'https://www.tumblr.com/docs/en/api/v2',
    summary: 'Tumblr profile now, API activity when the app is configured.'
  },
  tiktok: {
    label: 'TikTok',
    category: 'Social',
    method: 'app_oauth',
    appEnv: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'TIKTOK_CALLBACK_URL'],
    connectProvider: 'tiktok',
    profileUrl: username => `https://www.tiktok.com/@${encodeURIComponent(username.replace(/^@/, ''))}`,
    docsUrl: 'https://developers.tiktok.com/doc/login-kit-web/',
    summary: 'Public profile now, Login Kit connection when approved and configured.'
  },
  patreon: {
    label: 'Patreon',
    category: 'Creator',
    method: 'app_oauth',
    appEnv: ['PATREON_CLIENT_ID', 'PATREON_CLIENT_SECRET', 'PATREON_CALLBACK_URL'],
    connectProvider: 'patreon',
    profileUrl: username => `https://www.patreon.com/${encodeURIComponent(username)}`,
    docsUrl: 'https://docs.patreon.com/',
    summary: 'Creator profile and membership data after Patreon OAuth setup.'
  },
  kofi: {
    label: 'Ko-fi',
    category: 'Creator',
    method: 'webhook_token',
    credentialLabel: 'Webhook verification token',
    needsUsername: true,
    userConfigurable: true,
    profileUrl: username => `https://ko-fi.com/${encodeURIComponent(username)}`,
    docsUrl: 'https://ko-fi.com/manage/webhooks',
    summary: 'Creator profile and webhook verification setting.'
  },
  plex: {
    label: 'Plex',
    category: 'Self-hosted',
    method: 'user_token',
    credentialLabel: 'Plex token',
    needsUsername: true,
    needsBaseUrl: true,
    userConfigurable: true,
    defaultDisplayOnProfile: false,
    docsUrl: 'https://www.plex.tv/',
    summary: 'Personal media presence from a server you control.'
  },
  jellyfin: {
    label: 'Jellyfin',
    category: 'Self-hosted',
    method: 'user_token',
    credentialLabel: 'API key',
    needsUsername: true,
    needsBaseUrl: true,
    userConfigurable: true,
    defaultDisplayOnProfile: false,
    docsUrl: 'https://api.jellyfin.org/',
    summary: 'Personal media presence from a Jellyfin server.'
  },
  navidrome: {
    label: 'Navidrome',
    category: 'Self-hosted',
    method: 'user_token',
    credentialLabel: 'Subsonic token',
    needsUsername: true,
    needsBaseUrl: true,
    userConfigurable: true,
    defaultDisplayOnProfile: false,
    docsUrl: 'https://www.navidrome.org/docs/developers/subsonic-api/',
    summary: 'Self-hosted music profile and playback presence.'
  },
  openweather: {
    label: 'Weather',
    category: 'Utility',
    method: 'app_api_key',
    appEnv: ['OPENWEATHER_API_KEY'],
    userConfigurable: true,
    settingsFields: ['location'],
    verify: 'openweather',
    docsUrl: 'https://openweathermap.org/api',
    summary: 'Current profile weather using the site API key and a user-selected location.'
  },
  homeassistant: {
    label: 'Home Assistant',
    category: 'Utility',
    method: 'user_token',
    credentialLabel: 'Long-lived access token',
    needsBaseUrl: true,
    userConfigurable: true,
    defaultDisplayOnProfile: false,
    settingsFields: ['entityId'],
    docsUrl: 'https://developers.home-assistant.io/docs/api/rest/',
    summary: 'Opt-in smart-home presence from a Home Assistant instance.'
  }
});

function externalApiProvider(provider) {
  const normalized = String(provider || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return EXTERNAL_API_CONNECTION_CATALOG[normalized] ? normalized : null;
}

function externalAppSettingStatus(config) {
  const names = Array.isArray(config.appEnv) ? config.appEnv : [];
  const missing = names.filter(name => !String(process.env[name] || '').trim());
  const usesDefault = config.defaultConfigured === true;
  return {
    configured: usesDefault || (names.length > 0 && missing.length === 0),
    missing: usesDefault ? [] : missing
  };
}

function publicExternalApiCatalog() {
  return Object.entries(EXTERNAL_API_CONNECTION_CATALOG).map(([id, config]) => ({
    id,
    label: config.label,
    category: config.category,
    method: config.method,
    credentialLabel: config.credentialLabel || null,
    userConfigurable: config.userConfigurable === true,
    needsUsername: config.needsUsername === true,
    optionalUsername: config.optionalUsername === true,
    needsBaseUrl: config.needsBaseUrl === true,
    defaultBaseUrl: config.defaultBaseUrl || null,
    settingsFields: config.settingsFields || [],
    defaultDisplayOnProfile: config.defaultDisplayOnProfile !== false,
    connectProvider: config.connectProvider || null,
    canRefresh: Boolean(config.verify),
    docsUrl: config.docsUrl || null,
    summary: config.summary,
    app: externalAppSettingStatus(config)
  }));
}

function sanitizeExternalApiUsername(value) {
  return String(value || '').trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 160);
}

function sanitizeExternalApiBaseUrl(value, fallback = '') {
  const raw = String(value || fallback || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && url.protocol === 'http:')) return '';
    url.username = '';
    url.password = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
  } catch (err) {
    return '';
  }
}

function sanitizeExternalApiSettings(value, allowedFields = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const output = {};
  for (const key of allowedFields) {
    const raw = value[key];
    if (typeof raw === 'boolean') output[key] = raw;
    else if (Number.isFinite(raw)) output[key] = Math.max(-1000000, Math.min(1000000, raw));
    else if (typeof raw === 'string') output[key] = raw.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 240);
  }
  return output;
}

function externalApiProfileUrl(provider, username, baseUrl = '') {
  const config = EXTERNAL_API_CONNECTION_CATALOG[provider];
  if (!config || !username) return null;
  if (typeof config.profileUrl === 'function') return config.profileUrl(username);
  if (provider === 'gitlab' && baseUrl) return `${baseUrl}/${encodeURIComponent(username)}`;
  if (provider === 'mastodon' && baseUrl) return `${baseUrl}/@${encodeURIComponent(username.replace(/^@/, '').split('@')[0])}`;
  return null;
}

function publicExternalConnectionRow(row, { includePrivate = true } = {}) {
  const provider = externalApiProvider(row?.provider);
  if (!provider) return null;
  const config = EXTERNAL_API_CONNECTION_CATALOG[provider];
  const username = sanitizeExternalApiUsername(row.username);
  const baseUrl = sanitizeExternalApiBaseUrl(row.base_url);
  return {
    provider,
    label: config.label,
    category: config.category,
    method: config.method,
    username: username || null,
    baseUrl: includePrivate ? baseUrl || null : null,
    profileUrl: externalApiProfileUrl(provider, username, baseUrl),
    configured: Boolean(row.credential_cipher || username || baseUrl || Object.keys(row.settings || {}).length),
    credentialConfigured: includePrivate && Boolean(row.credential_cipher),
    displayOnProfile: row.display_on_profile !== false,
    syncStatus: row.sync_status || 'saved',
    lastVerifiedAt: row.last_verified_at || null,
    lastSyncError: includePrivate ? row.last_sync_error || null : null,
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    settings: includePrivate && row.settings && typeof row.settings === 'object' ? row.settings : {},
    updatedAt: row.updated_at || null
  };
}

function unwrapExternalApiData(payload) {
  return payload?.data && typeof payload.data === 'object' ? payload.data : payload;
}

async function fetchMonkeytypeApi(pathname, apeKey) {
  const response = await fetch(`${MONKEYTYPE_API_ORIGIN}${pathname}`, {
    headers: {
      Accept: 'application/json',
      Authorization: `ApeKey ${apeKey}`,
      'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)'
    },
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.message || payload?.error || `Monkeytype HTTP ${response.status}`;
    throw new Error(String(message).slice(0, 240));
  }
  return unwrapExternalApiData(payload) || {};
}

function bestMonkeytypeResult(payload) {
  const candidates = [];
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    if (Number.isFinite(Number(value.wpm))) candidates.push(value);
    if (Array.isArray(value)) value.forEach(visit);
    else Object.values(value).forEach(visit);
  };
  visit(payload);
  return candidates.sort((a, b) => Number(b.wpm) - Number(a.wpm))[0] || null;
}

async function verifyMonkeytypeApeKey(apeKey) {
  const stats = await fetchMonkeytypeApi('/users/stats', apeKey);
  const [personalBests, streak] = await Promise.all([
    fetchMonkeytypeApi('/users/personalBests?mode=time&mode2=60', apeKey).catch(err => ({ syncWarning: err.message })),
    fetchMonkeytypeApi('/users/streak', apeKey).catch(err => ({ syncWarning: err.message }))
  ]);
  const best = bestMonkeytypeResult(personalBests);
  return {
    completedTests: Math.max(0, Number(stats.completedTests) || 0),
    startedTests: Math.max(0, Number(stats.startedTests) || 0),
    timeTyping: Math.max(0, Number(stats.timeTyping) || 0),
    bestWpm60: best ? Math.max(0, Number(best.wpm) || 0) : null,
    bestAccuracy60: best ? Math.max(0, Number(best.acc) || Number(best.accuracy) || 0) : null,
    streak: Math.max(0, Number(streak.length ?? streak.current ?? streak.streak) || 0),
    maxStreak: Math.max(0, Number(streak.maxLength ?? streak.max ?? streak.longest) || 0)
  };
}

async function verifyOpenWeatherLocation(location) {
  const apiKey = String(process.env.OPENWEATHER_API_KEY || '').trim();
  const requestedLocation = String(location || '').trim().slice(0, 240);
  if (!apiKey) throw new Error('OPENWEATHER_API_KEY is not configured on Railway');
  if (!requestedLocation) throw new Error('Weather location is required');

  const geocodeUrl = new URL('https://api.openweathermap.org/geo/1.0/direct');
  geocodeUrl.searchParams.set('q', requestedLocation);
  geocodeUrl.searchParams.set('limit', '1');
  geocodeUrl.searchParams.set('appid', apiKey);
  const locations = await fetchJsonWithTimeout(geocodeUrl.toString(), 10000);
  const match = Array.isArray(locations) ? locations[0] : null;
  if (!match || !Number.isFinite(Number(match.lat)) || !Number.isFinite(Number(match.lon))) {
    throw new Error('OpenWeather could not find that location');
  }

  const weatherUrl = new URL('https://api.openweathermap.org/data/2.5/weather');
  weatherUrl.searchParams.set('lat', String(match.lat));
  weatherUrl.searchParams.set('lon', String(match.lon));
  weatherUrl.searchParams.set('units', 'metric');
  weatherUrl.searchParams.set('appid', apiKey);
  const weather = await fetchJsonWithTimeout(weatherUrl.toString(), 10000);
  const condition = Array.isArray(weather?.weather) ? weather.weather[0] || {} : {};
  const locationName = [match.name, match.state, match.country].filter(Boolean).join(', ');
  return {
    locationName: String(locationName || requestedLocation).slice(0, 180),
    condition: String(condition.description || condition.main || 'Current conditions').slice(0, 80),
    conditionGroup: String(condition.main || '').slice(0, 40),
    iconCode: /^[0-9]{2}[dn]$/.test(String(condition.icon || '')) ? String(condition.icon) : null,
    temperatureC: Number.isFinite(Number(weather?.main?.temp)) ? Number(Number(weather.main.temp).toFixed(1)) : null,
    feelsLikeC: Number.isFinite(Number(weather?.main?.feels_like)) ? Number(Number(weather.main.feels_like).toFixed(1)) : null,
    humidity: Number.isFinite(Number(weather?.main?.humidity)) ? Math.max(0, Math.min(100, Number(weather.main.humidity))) : null,
    observedAt: Number.isFinite(Number(weather?.dt)) ? new Date(Number(weather.dt) * 1000).toISOString() : new Date().toISOString()
  };
}

const AI_OPINION_SITE_SUMMARY = [
  'Omerta Chat is the illicit.page front-end where users can chat, trade, earn coins and items, play Arcade games, use profiles, and connect account providers.',
  'Illicit API is the Railway-hosted Node/Express API and Supabase/Postgres data layer that keeps accounts, sessions, inventory, economy records, chat, moderation, and linked-provider data synchronized.',
  'Resupply Locker is the third-party game integration suite that mirrors selected Illicit API account, economy, rank, and stats data into game servers under each server or game mode rules.',
  'The project is experimental, community-run, early access, and intended to become open-source later as unbranded boilerplate for other operators.'
].join(' ');

const AI_OPINION_PROVIDER_CONFIG = {
  openai: {
    id: 'openai',
    label: 'ChatGPT',
    vendor: 'OpenAI',
    apiKey: OPENAI_API_KEY || '',
    model: OPENAI_OPINION_MODEL,
    kind: 'responses',
    endpoint: 'https://api.openai.com/v1/responses',
    missing: ['OPENAI_API_KEY']
  },
  anthropic: {
    id: 'anthropic',
    label: 'Claude',
    vendor: 'Anthropic',
    apiKey: ANTHROPIC_API_KEY || '',
    model: ANTHROPIC_OPINION_MODEL,
    kind: 'anthropic-messages',
    endpoint: 'https://api.anthropic.com/v1/messages',
    missing: ['ANTHROPIC_API_KEY']
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    vendor: 'DeepSeek',
    apiKey: DEEPSEEK_API_KEY || '',
    model: DEEPSEEK_OPINION_MODEL,
    kind: 'chat-completions',
    endpoint: 'https://api.deepseek.com/chat/completions',
    missing: ['DEEPSEEK_API_KEY']
  },
  xai: {
    id: 'xai',
    label: 'Grok',
    vendor: 'xAI',
    apiKey: XAI_OPINION_API_KEY,
    model: XAI_OPINION_MODEL,
    kind: 'responses',
    endpoint: 'https://api.x.ai/v1/responses',
    missing: ['XAI_API_KEY or GROK_API_KEY']
  }
};

function publicAiOpinionProviders() {
  return Object.values(AI_OPINION_PROVIDER_CONFIG).map(provider => ({
    id: provider.id,
    label: provider.label,
    vendor: provider.vendor,
    model: provider.model,
    enabled: Boolean(provider.apiKey),
    missing: provider.apiKey ? [] : provider.missing
  }));
}

function defaultAiOpinionProviderId() {
  const requested = String(AI_OPINION_DEFAULT_PROVIDER || '').toLowerCase();
  if (AI_OPINION_PROVIDER_CONFIG[requested]?.apiKey) return requested;
  return publicAiOpinionProviders().find(provider => provider.enabled)?.id || 'openai';
}

function aiOpinionSystemPrompt(label) {
  return [
    `You are ${label}, responding for a legal and disclaimer page.`,
    'Give a concise outside opinion of the website from the provided project summary only.',
    'Do not claim you browsed the live website, do not imply official endorsement, and do not provide legal advice.',
    'Use plain English, 2 to 4 short paragraphs, and mention both the appeal and the practical risks users should understand.'
  ].join(' ');
}

function aiOpinionUserPrompt(label) {
  return [
    `What does ${label} think of Omerta Chat (illicit.page)?`,
    '',
    `Project summary: ${AI_OPINION_SITE_SUMMARY}`
  ].join('\n');
}

function extractResponsesText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) return data.output_text.trim();
  const chunks = [];
  for (const item of data?.output || []) {
    for (const content of item?.content || []) {
      if (typeof content?.text === 'string') chunks.push(content.text);
      if (typeof content?.output_text === 'string') chunks.push(content.output_text);
    }
  }
  return chunks.join('\n').trim();
}

function extractAnthropicText(data) {
  return (data?.content || [])
    .map(part => typeof part?.text === 'string' ? part.text : '')
    .filter(Boolean)
    .join('\n')
    .trim();
}

function extractChatCompletionText(data) {
  const message = data?.choices?.[0]?.message;
  if (typeof message?.content === 'string') return message.content.trim();
  if (Array.isArray(message?.content)) {
    return message.content.map(part => part?.text || part?.content || '').join('\n').trim();
  }
  return String(data?.choices?.[0]?.text || '').trim();
}

function aiOpinionFailure(provider, error) {
  const status = Number(error?.status) || 0;
  let upstreamType = '';
  let upstreamMessage = '';
  try {
    const body = JSON.parse(String(error?.body || '{}'));
    upstreamType = String(body?.error?.type || body?.type || body?.error?.code || body?.code || '').toLowerCase();
    upstreamMessage = String(body?.error?.message || body?.message || body?.error_description || '').toLowerCase();
  } catch (parseErr) {
    upstreamMessage = String(error?.body || '').toLowerCase();
  }
  const billingProblem = status === 402 || /billing|credit|balance|payment/.test(`${upstreamType} ${upstreamMessage}`);
  if (billingProblem) {
    return { status: 402, code: 'provider_billing_required', error: `${provider.label} is connected, but its API account needs billing or credits.` };
  }
  if (status === 401) return { status: 502, code: 'provider_key_rejected', error: `${provider.label} rejected its API key. Replace the key in Railway.` };
  if (status === 403) return { status: 502, code: 'provider_permission_denied', error: `${provider.label} accepted the key but it lacks access to the configured model.` };
  if (status === 404 || /model.*(?:not found|unknown|invalid)/.test(upstreamMessage)) {
    return { status: 502, code: 'provider_model_unavailable', error: `${provider.label} cannot access the configured model (${provider.model}).` };
  }
  if (status === 429) return { status: 429, code: 'provider_rate_limited', error: `${provider.label} is rate-limited right now. Try again shortly.` };
  if (status === 400) {
    return { status: 502, code: 'provider_request_rejected', error: `${provider.label} rejected the configured request. Check ${provider.id === 'anthropic' ? 'ANTHROPIC_MODEL' : `${provider.id.toUpperCase()}_MODEL`} and model access.` };
  }
  return { status: 502, code: 'provider_unavailable', error: `${provider.label} could not answer right now.` };
}

async function callResponsesOpinion(provider) {
  const data = await fetchJsonRequestWithTimeout(provider.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${provider.apiKey}`
    },
    body: JSON.stringify({
      model: provider.model,
      input: [
        { role: 'system', content: aiOpinionSystemPrompt(provider.label) },
        { role: 'user', content: aiOpinionUserPrompt(provider.label) }
      ],
      max_output_tokens: 650,
      store: false
    })
  }, 30000);
  return extractResponsesText(data);
}

async function callAnthropicOpinion(provider) {
  const data = await fetchJsonRequestWithTimeout(provider.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': provider.apiKey
    },
    body: JSON.stringify({
      model: provider.model,
      max_tokens: 650,
      system: aiOpinionSystemPrompt(provider.label),
      messages: [{ role: 'user', content: aiOpinionUserPrompt(provider.label) }]
    })
  }, 30000);
  return extractAnthropicText(data);
}

async function callChatCompletionsOpinion(provider) {
  const data = await fetchJsonRequestWithTimeout(provider.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${provider.apiKey}`
    },
    body: JSON.stringify({
      model: provider.model,
      messages: [
        { role: 'system', content: aiOpinionSystemPrompt(provider.label) },
        { role: 'user', content: aiOpinionUserPrompt(provider.label) }
      ],
      max_tokens: 650,
      thinking: { type: 'disabled' },
      stream: false
    })
  }, 30000);
  return extractChatCompletionText(data);
}

async function generateAiOpinion(provider) {
  const text = provider.kind === 'anthropic-messages'
    ? await callAnthropicOpinion(provider)
    : provider.kind === 'chat-completions'
      ? await callChatCompletionsOpinion(provider)
      : await callResponsesOpinion(provider);
  const clean = String(text || '').trim().slice(0, 5000);
  if (!clean) throw new Error(`${provider.label} returned an empty response`);
  return clean;
}

function cleanAccountId(provider, providerUserId) {
  const safeProvider = String(provider || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const safeId = String(providerUserId || '').replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 160);
  if (safeProvider === 'steam') return safeId;
  return `${safeProvider}:${safeId}`;
}

function providerFromAccountId(accountId) {
  if (isValidSteamId(accountId)) return 'steam';
  const provider = String(accountId || '').split(':')[0];
  return AUTH_PROVIDER_NAMES.has(provider) ? provider : 'steam';
}

function getDiscordAvatar(profile) {
  if (!profile?.avatar) return null;
  if (String(profile.avatar).startsWith('http')) return profile.avatar;
  const ext = String(profile.avatar).startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.${ext}?size=128`;
}

function googleProfileLookupResult(service, status, values = {}) {
  const checkedAt = new Date().toISOString();
  const providerUserId = String(values.providerUserId || '').trim().slice(0, 180);
  const username = String(values.username || '').trim().slice(0, 180);
  return {
    service,
    available: status === 'ready' && Boolean(providerUserId),
    status,
    providerUserId: providerUserId || null,
    username: username || null,
    avatar: sanitizeProfileUrl(values.avatar || ''),
    profileUrl: sanitizeProfileUrl(values.profileUrl || ''),
    level: Number.isFinite(Number(values.level)) ? Math.max(0, Math.floor(Number(values.level))) : null,
    checkedAt
  };
}

async function fetchGoogleProfileConnections(accessToken) {
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${accessToken}`
  };
  const [youtubeResult, googlePlayResult] = await Promise.allSettled([
    fetchJsonRequestWithTimeout(
      'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true&maxResults=1',
      { headers },
      10000
    ),
    fetchJsonRequestWithTimeout(
      'https://games.googleapis.com/games/v1/players/me',
      { headers },
      10000
    )
  ]);

  let youtube;
  if (youtubeResult.status === 'fulfilled') {
    const channel = Array.isArray(youtubeResult.value?.items) ? youtubeResult.value.items[0] : null;
    youtube = channel?.id
      ? googleProfileLookupResult('youtube', 'ready', {
          providerUserId: channel.id,
          username: channel.snippet?.title,
          avatar: channel.snippet?.thumbnails?.default?.url || channel.snippet?.thumbnails?.medium?.url,
          profileUrl: `https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`
        })
      : googleProfileLookupResult('youtube', 'not_found');
  } else {
    console.warn(`Google YouTube profile lookup skipped: ${youtubeResult.reason?.message || 'request failed'}`);
    youtube = googleProfileLookupResult('youtube', 'unavailable');
  }

  let googleplay;
  if (googlePlayResult.status === 'fulfilled') {
    const player = googlePlayResult.value || {};
    googleplay = player.playerId
      ? googleProfileLookupResult('googleplay', 'ready', {
          providerUserId: player.playerId,
          username: player.displayName,
          avatar: player.avatarImageUrl,
          level: player.experienceInfo?.currentLevel?.level
        })
      : googleProfileLookupResult('googleplay', 'not_found');
  } else {
    console.warn(`Google Play Games profile lookup skipped: ${googlePlayResult.reason?.message || 'request failed'}`);
    googleplay = googleProfileLookupResult('googleplay', 'unavailable');
  }

  return { youtube, googleplay };
}

if (STEAM_CALLBACK_URL && STEAM_REALM) {
  authProviders.add('steam');
}

if (STEAM_API_KEY) {
  passport.use(new SteamStrategy({
    returnURL: STEAM_CALLBACK_URL,
    realm: STEAM_REALM,
    apiKey: STEAM_API_KEY
  }, (identifier, profile, done) => {
    const steamId = identifier.split('/').pop();
    const avatar = profile.photos?.[0]?.value || null;
    return done(null, {
      provider: 'steam',
      providerUserId: steamId,
      accountId: steamId,
      username: profile.displayName || 'Steam User',
      avatar,
      email: null,
      emailVerified: false
    });
  }));
}

if (GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET) {
  passport.use(new GoogleStrategy({
    clientID: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    callbackURL: GOOGLE_CALLBACK_URL
  }, async (accessToken, refreshToken, profile, done) => {
    try {
      const email = profile.emails?.[0]?.value || null;
      const emailVerified = profile.emails?.[0]?.verified === true;
      const profileConnections = await fetchGoogleProfileConnections(accessToken);
      return done(null, {
        provider: 'google',
        providerUserId: profile.id,
        accountId: cleanAccountId('google', profile.id),
        username: 'Google User',
        identityUsername: 'Google Account',
        avatar: null,
        email,
        emailVerified,
        identityMetadata: { profileConnections }
      });
    } catch (err) {
      console.error('Google identity processing failed:', err.message);
      return done(err);
    }
  }));
  authProviders.add('google');
}

if (DISCORD_CLIENT_ID && DISCORD_CLIENT_SECRET) {
  passport.use(new DiscordStrategy({
    clientID: DISCORD_CLIENT_ID,
    clientSecret: DISCORD_CLIENT_SECRET,
    callbackURL: DISCORD_CALLBACK_URL,
    scope: ['identify', 'email']
  }, (accessToken, refreshToken, profile, done) => {
    return done(null, {
      provider: 'discord',
      providerUserId: profile.id,
      accountId: cleanAccountId('discord', profile.id),
      username: profile.global_name || profile.username || 'Discord User',
      avatar: getDiscordAvatar(profile),
      email: profile.email || null,
      emailVerified: profile.verified === true
    });
  }));
  authProviders.add('discord');
}

const DIRECT_OAUTH_PROVIDERS = {
  chaster: {
    clientId: CHASTER_CLIENT_ID,
    clientSecret: CHASTER_CLIENT_SECRET,
    callbackUrl: CHASTER_CALLBACK_URL,
    authorizationUrl: 'https://sso.chaster.app/auth/realms/app/protocol/openid-connect/auth',
    tokenUrl: 'https://sso.chaster.app/auth/realms/app/protocol/openid-connect/token',
    userInfoUrl: 'https://sso.chaster.app/auth/realms/app/protocol/openid-connect/userinfo',
    // Chaster-Strike supports both a wearer's own locks and wearers controlled
    // by a connected keyholder. Remote mutations still require an explicit
    // per-analysis approval.
    scope: CHASTER_OAUTH_SCOPE || 'profile locks keyholder',
    pkce: true
  },
  reddit: {
    clientId: REDDIT_CLIENT_ID,
    clientSecret: REDDIT_CLIENT_SECRET,
    callbackUrl: REDDIT_CALLBACK_URL,
    authorizationUrl: 'https://www.reddit.com/api/v1/authorize',
    tokenUrl: 'https://www.reddit.com/api/v1/access_token',
    userInfoUrl: 'https://oauth.reddit.com/api/v1/me',
    scope: 'identity',
    authParams: { duration: 'permanent' },
    basicAuth: true
  },
  twitch: {
    clientId: TWITCH_CLIENT_ID,
    clientSecret: TWITCH_CLIENT_SECRET,
    callbackUrl: TWITCH_CALLBACK_URL,
    authorizationUrl: 'https://id.twitch.tv/oauth2/authorize',
    tokenUrl: 'https://id.twitch.tv/oauth2/token',
    userInfoUrl: 'https://api.twitch.tv/helix/users',
    scope: 'user:read:email user:read:emotes',
    userInfoHeaders: config => ({ 'Client-Id': config.clientId })
  },
  kick: {
    clientId: KICK_CLIENT_ID,
    clientSecret: KICK_CLIENT_SECRET,
    callbackUrl: KICK_CALLBACK_URL,
    authorizationUrl: 'https://id.kick.com/oauth/authorize',
    tokenUrl: 'https://id.kick.com/oauth/token',
    userInfoUrl: 'https://api.kick.com/public/v1/users',
    scope: 'user:read',
    pkce: true
  },
  xbox: {
    clientId: XBOX_CLIENT_ID,
    clientSecret: XBOX_CLIENT_SECRET,
    callbackUrl: XBOX_CALLBACK_URL,
    authorizationUrl: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
    userInfoUrl: 'https://graph.microsoft.com/v1.0/me',
    scope: 'User.Read'
  },
  epic: {
    clientId: EPIC_CLIENT_ID,
    clientSecret: EPIC_CLIENT_SECRET,
    callbackUrl: EPIC_CALLBACK_URL,
    authorizationUrl: 'https://www.epicgames.com/id/authorize',
    tokenUrl: 'https://api.epicgames.dev/epic/oauth/v2/token',
    userInfoUrl: 'https://api.epicgames.dev/epic/oauth/v2/userInfo',
    scope: 'basic_profile'
  },
  roblox: {
    clientId: ROBLOX_CLIENT_ID,
    clientSecret: ROBLOX_CLIENT_SECRET,
    callbackUrl: ROBLOX_CALLBACK_URL,
    authorizationUrl: 'https://apis.roblox.com/oauth/v1/authorize',
    tokenUrl: 'https://apis.roblox.com/oauth/v1/token',
    userInfoUrl: 'https://apis.roblox.com/oauth/v1/userinfo',
    scope: 'openid profile'
  },
  facebook: {
    clientId: FACEBOOK_CLIENT_ID,
    clientSecret: FACEBOOK_CLIENT_SECRET,
    callbackUrl: FACEBOOK_CALLBACK_URL,
    authorizationUrl: 'https://www.facebook.com/v19.0/dialog/oauth',
    tokenUrl: 'https://graph.facebook.com/v19.0/oauth/access_token',
    userInfoUrl: 'https://graph.facebook.com/me?fields=id,name,picture,email',
    scope: 'public_profile email'
  },
  gog: {
    clientId: GOG_CLIENT_ID,
    clientSecret: GOG_CLIENT_SECRET,
    callbackUrl: GOG_CALLBACK_URL,
    authorizationUrl: GOG_AUTHORIZATION_ENDPOINT,
    tokenUrl: GOG_TOKEN_ENDPOINT,
    userInfoUrl: GOG_USERINFO_ENDPOINT,
    scope: 'profile'
  },
  x: {
    clientId: X_CLIENT_ID,
    clientSecret: X_CLIENT_SECRET,
    callbackUrl: X_CALLBACK_URL,
    authorizationUrl: 'https://twitter.com/i/oauth2/authorize',
    tokenUrl: 'https://api.twitter.com/2/oauth2/token',
    userInfoUrl: 'https://api.twitter.com/2/users/me',
    scope: 'users.read tweet.read offline.access',
    pkce: true,
    basicAuth: true
  },
  github: {
    clientId: GITHUB_CLIENT_ID,
    clientSecret: GITHUB_CLIENT_SECRET,
    callbackUrl: GITHUB_CALLBACK_URL,
    authorizationUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    userInfoUrl: 'https://api.github.com/user',
    scope: 'read:user user:email'
  },
  spotify: {
    clientId: SPOTIFY_CLIENT_ID,
    clientSecret: SPOTIFY_CLIENT_SECRET,
    callbackUrl: SPOTIFY_CALLBACK_URL,
    authorizationUrl: 'https://accounts.spotify.com/authorize',
    tokenUrl: 'https://accounts.spotify.com/api/token',
    userInfoUrl: 'https://api.spotify.com/v1/me',
    scope: 'user-read-private user-read-email user-read-currently-playing user-read-playback-state',
    basicAuth: true,
    linkOnly: true
  },
  soundcloud: {
    clientId: SOUNDCLOUD_CLIENT_ID,
    clientSecret: SOUNDCLOUD_CLIENT_SECRET,
    callbackUrl: SOUNDCLOUD_CALLBACK_URL,
    authorizationUrl: 'https://secure.soundcloud.com/authorize',
    tokenUrl: 'https://secure.soundcloud.com/oauth/token',
    userInfoUrl: 'https://api.soundcloud.com/me',
    scope: '',
    pkce: true,
    accessTokenScheme: 'OAuth',
    linkOnly: true
  },
  yandex: {
    clientId: YANDEX_CLIENT_ID,
    clientSecret: YANDEX_CLIENT_SECRET,
    callbackUrl: YANDEX_CALLBACK_URL,
    authorizationUrl: 'https://oauth.yandex.com/authorize',
    tokenUrl: 'https://oauth.yandex.com/token',
    userInfoUrl: 'https://login.yandex.ru/info?format=json',
    scope: 'login:info login:email login:avatar'
  },
  vk: {
    clientId: VK_CLIENT_ID,
    clientSecret: '',
    clientSecretOptional: true,
    callbackUrl: VK_CALLBACK_URL,
    authorizationUrl: 'https://id.vk.ru/authorize',
    tokenUrl: 'https://id.vk.ru/oauth2/auth',
    userInfoUrl: 'https://id.vk.ru/oauth2/user_info',
    scope: 'email',
    pkce: true,
    pkceMethod: 's256'
  },
  battlenet: {
    clientId: BATTLENET_CLIENT_ID,
    clientSecret: BATTLENET_CLIENT_SECRET,
    callbackUrl: BATTLENET_CALLBACK_URL,
    authorizationUrl: 'https://oauth.battle.net/authorize',
    tokenUrl: 'https://oauth.battle.net/token',
    userInfoUrl: 'https://oauth.battle.net/userinfo',
    scope: 'openid',
    basicAuth: true
  },
  osu: {
    clientId: OSU_CLIENT_ID,
    clientSecret: OSU_CLIENT_SECRET,
    callbackUrl: OSU_CALLBACK_URL,
    authorizationUrl: 'https://osu.ppy.sh/oauth/authorize',
    tokenUrl: 'https://osu.ppy.sh/oauth/token',
    userInfoUrl: 'https://osu.ppy.sh/api/v2/me',
    scope: 'public identify'
  },
  strava: {
    clientId: STRAVA_CLIENT_ID,
    clientSecret: STRAVA_CLIENT_SECRET,
    callbackUrl: STRAVA_CALLBACK_URL,
    authorizationUrl: 'https://www.strava.com/oauth/authorize',
    tokenUrl: 'https://www.strava.com/api/v3/oauth/token',
    userInfoUrl: 'https://www.strava.com/api/v3/athlete',
    scope: 'read',
    authParams: { approval_prompt: 'auto' }
  },
  bitbucket: {
    clientId: BITBUCKET_CLIENT_ID,
    clientSecret: BITBUCKET_CLIENT_SECRET,
    callbackUrl: BITBUCKET_CALLBACK_URL,
    authorizationUrl: 'https://bitbucket.org/site/oauth2/authorize',
    tokenUrl: 'https://bitbucket.org/site/oauth2/access_token',
    userInfoUrl: 'https://api.bitbucket.org/2.0/user',
    scope: 'account email',
    basicAuth: true
  },
  patreon: {
    clientId: PATREON_CLIENT_ID,
    clientSecret: PATREON_CLIENT_SECRET,
    callbackUrl: PATREON_CALLBACK_URL,
    authorizationUrl: 'https://www.patreon.com/oauth2/authorize',
    tokenUrl: 'https://www.patreon.com/api/oauth2/token',
    userInfoUrl: 'https://www.patreon.com/api/oauth2/v2/identity?fields%5Buser%5D=full_name,image_url,email',
    scope: 'identity identity[email]'
  },
  tiktok: {
    clientId: TIKTOK_CLIENT_KEY,
    clientSecret: TIKTOK_CLIENT_SECRET,
    callbackUrl: TIKTOK_CALLBACK_URL,
    authorizationUrl: 'https://www.tiktok.com/v2/auth/authorize/',
    tokenUrl: 'https://open.tiktokapis.com/v2/oauth/token/',
    userInfoUrl: 'https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,avatar_url,display_name',
    scope: 'user.info.basic',
    authorizationClientIdParam: 'client_key',
    tokenClientIdParam: 'client_key'
  },
  riot: {
    clientId: RIOT_CLIENT_ID,
    clientSecret: RIOT_CLIENT_SECRET,
    clientIdEnv: 'RIOT_CLIENT_ID or RIOT_RSO_CLIENT_ID',
    clientSecretEnv: 'RIOT_CLIENT_SECRET or RIOT_RSO_CLIENT_SECRET',
    callbackUrl: RIOT_CALLBACK_URL,
    authorizationUrl: 'https://auth.riotgames.com/authorize',
    tokenUrl: 'https://auth.riotgames.com/token',
    userInfoUrl: 'https://americas.api.riotgames.com/riot/account/v1/accounts/me',
    scope: 'openid offline_access',
    basicAuth: true,
    approvalRequired: true
  },
  gitlab: {
    clientId: GITLAB_CLIENT_ID,
    clientSecret: GITLAB_CLIENT_SECRET,
    callbackUrl: GITLAB_CALLBACK_URL,
    authorizationUrl: 'https://gitlab.com/oauth/authorize',
    tokenUrl: 'https://gitlab.com/oauth/token',
    userInfoUrl: 'https://gitlab.com/api/v4/user',
    scope: 'read_user'
  },
  digitalocean: {
    clientId: DIGITALOCEAN_CLIENT_ID,
    clientSecret: DIGITALOCEAN_CLIENT_SECRET,
    callbackUrl: DIGITALOCEAN_CALLBACK_URL,
    authorizationUrl: 'https://cloud.digitalocean.com/v1/oauth/authorize',
    tokenUrl: 'https://cloud.digitalocean.com/v1/oauth/token',
    userInfoUrl: 'https://api.digitalocean.com/v2/account',
    scope: 'account:read'
  },
  heroku: {
    clientId: HEROKU_CLIENT_ID,
    clientSecret: HEROKU_CLIENT_SECRET,
    callbackUrl: HEROKU_CALLBACK_URL,
    authorizationUrl: 'https://id.heroku.com/oauth/authorize',
    tokenUrl: 'https://id.heroku.com/oauth/token',
    userInfoUrl: 'https://api.heroku.com/account',
    scope: 'identity',
    userInfoHeaders: { Accept: 'application/vnd.heroku+json; version=3' }
  },
  linkedin: {
    clientId: LINKEDIN_CLIENT_ID,
    clientSecret: LINKEDIN_CLIENT_SECRET,
    callbackUrl: LINKEDIN_CALLBACK_URL,
    authorizationUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    userInfoUrl: 'https://api.linkedin.com/v2/userinfo',
    scope: 'openid profile email'
  },
  entra: {
    clientId: ENTRA_CLIENT_ID,
    clientSecret: ENTRA_CLIENT_SECRET,
    clientIdEnv: 'ENTRA_CLIENT_ID or AZURE_AD_CLIENT_ID',
    clientSecretEnv: 'ENTRA_CLIENT_SECRET or AZURE_AD_CLIENT_SECRET',
    callbackUrl: ENTRA_CALLBACK_URL,
    authorizationUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    userInfoUrl: 'https://graph.microsoft.com/v1.0/me',
    scope: 'openid profile email User.Read'
  },
  slack: {
    clientId: SLACK_CLIENT_ID,
    clientSecret: SLACK_CLIENT_SECRET,
    callbackUrl: SLACK_CALLBACK_URL,
    authorizationUrl: 'https://slack.com/openid/connect/authorize',
    tokenUrl: 'https://slack.com/api/openid.connect.token',
    userInfoUrl: 'https://slack.com/api/openid.connect.userInfo',
    scope: 'openid profile email'
  },
  atlassian: {
    clientId: ATLASSIAN_CLIENT_ID,
    clientSecret: ATLASSIAN_CLIENT_SECRET,
    callbackUrl: ATLASSIAN_CALLBACK_URL,
    authorizationUrl: 'https://auth.atlassian.com/authorize',
    tokenUrl: 'https://auth.atlassian.com/oauth/token',
    userInfoUrl: 'https://api.atlassian.com/me',
    scope: 'read:me',
    tokenRequestJson: true,
    authParams: { audience: 'api.atlassian.com', prompt: 'consent' }
  },
  stripe: {
    clientId: STRIPE_CONNECT_CLIENT_ID,
    clientSecret: STRIPE_CONNECT_CLIENT_SECRET,
    clientIdEnv: 'STRIPE_CONNECT_CLIENT_ID',
    clientSecretEnv: 'STRIPE_CONNECT_CLIENT_SECRET or STRIPE_SECRET_KEY',
    callbackUrl: STRIPE_CALLBACK_URL,
    authorizationUrl: 'https://connect.stripe.com/oauth/authorize',
    tokenUrl: 'https://connect.stripe.com/oauth/token',
    scope: 'read_write',
    omitTokenClientId: true,
    linkOnly: true,
    profileFromToken: tokenSet => ({
      account_id: tokenSet.stripe_user_id,
      name: 'Stripe account'
    })
  },
  paypal: {
    clientId: PAYPAL_CLIENT_ID,
    clientSecret: PAYPAL_CLIENT_SECRET,
    callbackUrl: PAYPAL_CALLBACK_URL,
    authorizationUrl: 'https://www.paypal.com/signin/authorize',
    tokenUrl: 'https://api-m.paypal.com/v1/identity/openidconnect/tokenservice',
    userInfoUrl: 'https://api-m.paypal.com/v1/identity/openidconnect/userinfo?schema=paypalv1.1',
    scope: 'openid profile email',
    basicAuth: true,
    linkOnly: true
  },
  coinbase: {
    clientId: COINBASE_CLIENT_ID,
    clientSecret: COINBASE_CLIENT_SECRET,
    callbackUrl: COINBASE_CALLBACK_URL,
    authorizationUrl: 'https://login.coinbase.com/oauth2/auth',
    tokenUrl: 'https://login.coinbase.com/oauth2/token',
    userInfoUrl: 'https://api.coinbase.com/v2/user',
    scope: '',
    pkce: true,
    linkOnly: true,
    approvalRequired: true
  },
  pinterest: {
    clientId: PINTEREST_CLIENT_ID,
    clientSecret: PINTEREST_CLIENT_SECRET,
    callbackUrl: PINTEREST_CALLBACK_URL,
    authorizationUrl: 'https://www.pinterest.com/oauth/',
    tokenUrl: 'https://api.pinterest.com/v5/oauth/token',
    userInfoUrl: 'https://api.pinterest.com/v5/user_account',
    scope: 'user_accounts:read',
    basicAuth: true
  },
  line: {
    clientId: LINE_CLIENT_ID,
    clientSecret: LINE_CLIENT_SECRET,
    callbackUrl: LINE_CALLBACK_URL,
    authorizationUrl: 'https://access.line.me/oauth2/v2.1/authorize',
    tokenUrl: 'https://api.line.me/oauth2/v2.1/token',
    userInfoUrl: 'https://api.line.me/oauth2/v2.1/userinfo',
    scope: 'openid profile email'
  },
  apple: {
    clientId: APPLE_CLIENT_ID,
    clientSecret: APPLE_CLIENT_SECRET,
    clientSecretEnv: 'APPLE_CLIENT_SECRET (signed client-secret JWT)',
    callbackUrl: APPLE_CALLBACK_URL,
    authorizationUrl: 'https://appleid.apple.com/auth/authorize',
    tokenUrl: 'https://appleid.apple.com/auth/token',
    scope: '',
    profileFromToken: verifyAppleIdentityToken
  },
  bungie: {
    clientId: BUNGIE_CLIENT_ID,
    clientSecret: BUNGIE_CLIENT_SECRET,
    callbackUrl: BUNGIE_CALLBACK_URL,
    authorizationUrl: 'https://www.bungie.net/en/oauth/authorize',
    tokenUrl: 'https://www.bungie.net/platform/app/oauth/token/',
    scope: '',
    basicAuth: true,
    profileFromToken: tokenSet => ({
      membership_id: tokenSet.membership_id,
      name: 'Bungie.net User'
    })
  },
  eve: {
    clientId: EVE_CLIENT_ID,
    clientSecret: EVE_CLIENT_SECRET,
    callbackUrl: EVE_CALLBACK_URL,
    authorizationUrl: 'https://login.eveonline.com/v2/oauth/authorize',
    tokenUrl: 'https://login.eveonline.com/v2/oauth/token',
    scope: '',
    basicAuth: true,
    profileFromToken: eveProfileFromToken
  },
  huggingface: {
    clientId: HUGGINGFACE_CLIENT_ID,
    clientSecret: HUGGINGFACE_CLIENT_SECRET,
    callbackUrl: HUGGINGFACE_CALLBACK_URL,
    authorizationUrl: 'https://huggingface.co/oauth/authorize',
    tokenUrl: 'https://huggingface.co/oauth/token',
    userInfoUrl: 'https://huggingface.co/oauth/userinfo',
    scope: 'openid profile',
    basicAuth: true
  },
  netlify: {
    clientId: NETLIFY_CLIENT_ID,
    clientSecret: NETLIFY_CLIENT_SECRET,
    callbackUrl: NETLIFY_CALLBACK_URL,
    authorizationUrl: 'https://app.netlify.com/authorize',
    tokenUrl: 'https://api.netlify.com/oauth/token',
    userInfoUrl: 'https://api.netlify.com/api/v1/user',
    scope: ''
  },
  linear: {
    clientId: LINEAR_CLIENT_ID,
    clientSecret: LINEAR_CLIENT_SECRET,
    callbackUrl: LINEAR_CALLBACK_URL,
    authorizationUrl: 'https://linear.app/oauth/authorize',
    tokenUrl: 'https://api.linear.app/oauth/token',
    scope: 'read',
    linkOnly: true,
    profileFromToken: linearProfileFromToken
  },
  school42: {
    clientId: SCHOOL42_CLIENT_ID,
    clientSecret: SCHOOL42_CLIENT_SECRET,
    clientIdEnv: 'SCHOOL42_CLIENT_ID or FORTYTWO_CLIENT_ID',
    clientSecretEnv: 'SCHOOL42_CLIENT_SECRET or FORTYTWO_CLIENT_SECRET',
    callbackUrl: SCHOOL42_CALLBACK_URL,
    authorizationUrl: 'https://api.intra.42.fr/oauth/authorize',
    tokenUrl: 'https://api.intra.42.fr/oauth/token',
    userInfoUrl: 'https://api.intra.42.fr/v2/me',
    scope: 'public'
  },
  naver: {
    clientId: NAVER_CLIENT_ID,
    clientSecret: NAVER_CLIENT_SECRET,
    callbackUrl: NAVER_CALLBACK_URL,
    authorizationUrl: 'https://nid.naver.com/oauth2.0/authorize',
    tokenUrl: 'https://nid.naver.com/oauth2.0/token',
    userInfoUrl: 'https://openapi.naver.com/v1/nid/me',
    scope: ''
  },
  kakao: {
    clientId: KAKAO_CLIENT_ID,
    clientSecret: KAKAO_CLIENT_SECRET,
    callbackUrl: KAKAO_CALLBACK_URL,
    authorizationUrl: 'https://kauth.kakao.com/oauth/authorize',
    tokenUrl: 'https://kauth.kakao.com/oauth/token',
    userInfoUrl: 'https://kapi.kakao.com/v2/user/me',
    scope: ''
  },
  salesforce: {
    clientId: SALESFORCE_CLIENT_ID,
    clientSecret: SALESFORCE_CLIENT_SECRET,
    callbackUrl: SALESFORCE_CALLBACK_URL,
    authorizationUrl: 'https://login.salesforce.com/services/oauth2/authorize',
    tokenUrl: 'https://login.salesforce.com/services/oauth2/token',
    userInfoUrl: 'https://login.salesforce.com/services/oauth2/userinfo',
    scope: 'openid profile email'
  },
  notion: {
    clientId: NOTION_CLIENT_ID,
    clientSecret: NOTION_CLIENT_SECRET,
    callbackUrl: NOTION_CALLBACK_URL,
    authorizationUrl: 'https://api.notion.com/v1/oauth/authorize',
    tokenUrl: 'https://api.notion.com/v1/oauth/token',
    scope: '',
    basicAuth: true,
    tokenRequestJson: true,
    linkOnly: true,
    authParams: { owner: 'user' },
    profileFromToken: notionProfileFromToken
  },
  box: {
    clientId: BOX_CLIENT_ID,
    clientSecret: BOX_CLIENT_SECRET,
    callbackUrl: BOX_CALLBACK_URL,
    authorizationUrl: 'https://account.box.com/api/oauth2/authorize',
    tokenUrl: 'https://api.box.com/oauth2/token',
    userInfoUrl: 'https://api.box.com/2.0/users/me',
    scope: ''
  },
  dropbox: {
    clientId: DROPBOX_CLIENT_ID,
    clientSecret: DROPBOX_CLIENT_SECRET,
    callbackUrl: DROPBOX_CALLBACK_URL,
    authorizationUrl: 'https://www.dropbox.com/oauth2/authorize',
    tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
    scope: 'account_info.read',
    linkOnly: true,
    authParams: { token_access_type: 'offline' },
    profileFromToken: dropboxProfileFromToken
  },
  etsy: {
    clientId: ETSY_CLIENT_ID,
    clientSecret: ETSY_CLIENT_SECRET,
    clientIdEnv: 'ETSY_CLIENT_ID or ETSY_KEYSTRING',
    clientSecretEnv: 'ETSY_CLIENT_SECRET or ETSY_SHARED_SECRET',
    callbackUrl: ETSY_CALLBACK_URL,
    authorizationUrl: 'https://www.etsy.com/oauth/connect',
    tokenUrl: 'https://openapi.etsy.com/v3/public/oauth/token',
    userInfoUrl: 'https://openapi.etsy.com/v3/application/users/me',
    scope: 'shops_r',
    pkce: true,
    linkOnly: true,
    omitTokenClientSecret: true,
    userInfoHeaders: config => ({ 'x-api-key': `${config.clientId}:${config.clientSecret}` })
  }
};

for (const [provider, config] of Object.entries(DIRECT_OAUTH_PROVIDERS)) {
  if (config.clientId && (config.clientSecret || config.clientSecretOptional)) authProviders.add(provider);
}

const rateLimits = new Map();
const B1_CLASSID_FALLBACK = '171857344';
const B1_BONUS_PER_EMOTE = 0.001;
const PROFILE_NAME_FONTS = [
  'Arial', 'EB Garamond', 'Lora', 'Lato', 'Roboto Mono', 'Times New Roman',
  'Anton', 'Della Respira', 'Balsamiq Sans', 'Calistoga', 'Creepster', 'Dancing Script', 'Finger Paint',
  'Fira Code', 'Fredericka the Great', 'Gamja Flower', 'Luckiest Guy', 'Playfair Display', 'Permanent Marker', 'Rubik Glitch',
  'Rye', 'Work Sans', 'Special Elite',
  'Audiowide', 'Averia Serif Libre', 'Bangers', 'Barlow', 'Bebas Neue', 'Bitter', 'BIZ UDMincho',
  'Bree Serif', 'Bubblegum Sans', 'Bungee Hairline', 'Cabin Sketch', 'Cardo', 'Chango', 'Cinzel',
  'Codystar', 'Coiny', 'Comic Neue', 'Coming Soon', 'Cormorant', 'Cormorant Garamond', 'Courier New',
  'Courier Prime', 'Crete Round', 'Cutive Mono', 'Dekko', 'Dela Gothic One', 'Diplomata', 'DM Sans',
  'Domine', 'DotGothic16', 'Erica One', 'Fascinate', 'Flavors', 'Freckle Face', 'Gochi Hand',
  'Heebo', 'Henny Penny', 'Homemade Apple', 'IBM Plex Mono', 'IBM Plex Sans', 'IBM Plex Serif',
  'Inria Serif', 'Inter', 'Itim', 'JetBrains Mono', 'Karla', 'Kirang Haerang', 'Knewave',
  'Kosugi Maru', 'Lalezar', 'Libre Barcode 39', 'Libre Barcode 39 Text', 'Libre Baskerville', 'Libre Bodoni', 'Limelight',
  'Major Mono Display', 'Martel', 'Merriweather', 'Modak', 'Moulpali', 'Monoton',
  'Montserrat', 'Mulish', 'Nanum Myeongjo', 'Nanum Pen Script', 'Noto Sans', 'Noto Sans Mono', 'Noto Serif',
  'Nunito', 'Open Sans', 'Oswald', 'Overpass Mono', 'Oxygen Mono', 'Pacifico', 'Patrick Hand',
  'Patrick Hand SC', 'Plaster', 'Poppins', 'Prata', 'Press Start 2P', 'PT Mono',
  'PT Serif', 'Quicksand', 'Raleway Dots', 'Red Hat Mono', 'Roboto', 'Roboto Condensed', 'Roboto Slab',
  'Rock 3D', 'Rock Salt', 'Rokkitt', 'Rubik Microbe', 'Rubik Moonrocks', 'Rubik Puddles',
  'Shantell Sans', 'Short Stack', 'Shrikhand', 'Slabo 27px', 'Source Code Pro', 'Source Serif 4', 'Space Mono',
  'Square Peg', 'Syncopate', 'Ubuntu', 'UnifrakturCook', 'Unkempt', 'Volkhov', 'Vollkorn',
  'VT323', 'Yeseva One', 'Zilla Slab', 'Zilla Slab Highlight'
];
const PROFILE_NAME_FONT_SET = new Set(PROFILE_NAME_FONTS.map(font => font.toLowerCase()));
const STEAM_ID_RE = /^\d{17}$/;
const PLAYER_ID_RE = /^(?:\d{17}|discord:\d{5,32}|local:[a-f0-9-]{36}|(?:google|steam|chaster|reddit|twitch|kick|xbox|epic|roblox|facebook|gog|x|github|bsky|wallet|riot|gitlab|digitalocean|heroku|linkedin|entra|slack|atlassian|stripe|paypal|coinbase|pinterest|line|wechat|apple|bungie|eve|huggingface|netlify|linear|school42|naver|kakao|salesforce|notion|box|dropbox|etsy|minecraft|bedrock|zomboid|fivem|redm|altv|webfishing|legacy_csgo|csgo|cs2|counterstrike|game):[a-zA-Z0-9_.:@#-]{2,180})$/;
const STEAM_EMOTE_INVENTORIES = [{ appId: '753', contextId: '6' }];
const LOCKED_LAUNCH_GAMES = {
  gmod: { id: 'gmod', name: "Garry's Mod", steamAppId: '4000', source: 'garrys_lock', supportsAddon: true },
  tf2: { id: 'tf2', name: 'Team Fortress 2', steamAppId: '440', source: 'peen_fortress', supportsHud: true },
  cs2: { id: 'cs2', name: 'Counter-Strike 2', steamAppId: '730', source: 'steam_demo_share_code', supportsDemoShareCode: true, supportsPishockZeus: true }
};
const publicCache = new Map();
const CHAT_MAX_BODY_LENGTH = 300;
const CHAT_HISTORY_LIMIT = 80;
const CHAT_EMOTE_LIMIT = 500;
const B1_EMOTE_ICON_URL = 'https://images.guns.lol/721920c5c16b94fbe460e95f201414f587469750/l0aryR.png';
const CHAT_CHANNELS = new Set(['general', 'trade', 'nsfw']);
const CHAT_NSFW_CHANNEL = 'nsfw';
const CHAT_LINK_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const CHAT_ALLOWED_GIF_HOSTS = new Set([
  'media.giphy.com',
  'i.giphy.com',
  'media0.giphy.com',
  'media1.giphy.com',
  'media2.giphy.com',
  'media3.giphy.com',
  'media4.giphy.com',
  'media.tenor.com',
  'c.tenor.com'
]);
const CHAT_GIF_SEARCH_LIMIT = 12;
const CHAT_MODERATION_CACHE_MS = 60 * 1000;
let chatBlockedTermsCache = { expiresAt: 0, terms: [] };
const STEAM_CONNECTION_CHAT_EMOTE_NAMES = [
  'steamhappy',
  'steambored',
  'steamsad',
  'steamthumbsup',
  'steamthumbsdown',
  'steamfacepalm',
  'steammocking',
  'steamsalty',
  'steamthis'
];
const STEAM_CONNECTION_CHAT_EMOTE_NAME_SET = new Set(STEAM_CONNECTION_CHAT_EMOTE_NAMES);
const CHAT_EMOTE_PROVIDERS = new Set(['steam', 'twitch', 'kick']);
const CHAT_PROVIDER_EMOTE_CACHE_MS = 5 * 60 * 1000;
const twitchUserEmoteCache = new Map();
let b1ClassIdCache = { value: B1_CLASSID_FALLBACK, expiresAt: 0 };
const DEFAULT_ARCADE_ITEM_IDS = new Set(['clash', 'defaultCue', 'defaultCueBall', 'greenFelt']);

function webfishingWikiItemSource(page, fileName = '') {
  const safePage = String(page || '').replace(/^\/+/, '') || 'WEBFISHING_Wiki';
  const safeFile = String(fileName || '').trim();
  return {
    wiki_base_url: 'https://webfishing.wiki.gg/',
    wiki_page_url: `https://webfishing.wiki.gg/wiki/${encodeURIComponent(safePage).replace(/%2F/g, '/')}`,
    wiki_file: safeFile,
    wiki_icon_url: safeFile ? `https://webfishing.wiki.gg/wiki/Special:Redirect/file/${encodeURIComponent(safeFile).replace(/%20/g, '_')}` : '',
    icon_source: 'webfishing.wiki.gg'
  };
}

const ARCADE_CATALOG = [
  { id: 'clash', type: 'ball', price: 0, rarity: 'Null', marketable: false, tradable: false },
  { id: 'defaultCueBall', type: 'cue_ball', price: 0, rarity: 'Null', marketable: false, tradable: false },
  { id: 'greenFelt', type: 'felt', price: 0, rarity: 'Null', marketable: false, tradable: false },
  { id: 'defaultCue', type: 'cue', price: 0, rarity: 'Null', marketable: false, tradable: false },
  { id: 'gball', type: 'ball', price: 90, rarity: 'Common' },
  { id: 'nineball', type: 'ball', price: 90, rarity: 'Uncommon' },
  { id: 'bitcoin', type: 'ball', price: 120, rarity: 'Rare', cryptoDonationOnly: true, storeHidden: true },
  { id: 'ethereum', type: 'ball', price: 120, rarity: 'Rare', cryptoDonationOnly: true, storeHidden: true },
  { id: 'solana', type: 'ball', price: 120, rarity: 'Rare', cryptoDonationOnly: true, storeHidden: true },
  { id: 'pearlBall', type: 'ball', price: 140, rarity: 'Rare' },
  { id: 'rubyBall', type: 'ball', price: 180, rarity: 'Epic' },
  { id: 'slimeBall', type: 'ball', price: 160, rarity: 'Epic' },
  { id: 'plasmaBall', type: 'ball', price: 260, rarity: 'Legendary' },
  { id: 'matteWhiteBall', type: 'ball', price: 45, rarity: 'Common' },
  { id: 'amberBall', type: 'ball', price: 95, rarity: 'Uncommon' },
  { id: 'sapphireBall', type: 'ball', price: 150, rarity: 'Rare' },
  { id: 'nebulaBall', type: 'ball', price: 230, rarity: 'Epic' },
  { id: 'solarBall', type: 'ball', price: 360, rarity: 'Legendary' },
  { id: 'eclipseBall', type: 'ball', price: 460, rarity: 'Mythical' },
  { id: 'chromeBall', type: 'ball', price: 520, rarity: 'Shiny' },
  { id: 'freakyEyeBall', type: 'ball', price: 420, rarity: 'Freaky', nightOnly: true, nightShopOnly: true },
  { id: 'xeniumCoreBall', type: 'ball', price: 580, rarity: 'Xenium', nightOnly: true, nightShopOnly: true },
  { id: 'twilightPearlBall', type: 'ball', price: 720, rarity: 'Twilight', nightOnly: true, nightShopOnly: true },
  { id: 'pool1', type: 'ball', price: 35, rarity: 'Common' },
  { id: 'pool2', type: 'ball', price: 35, rarity: 'Common' },
  { id: 'pool3', type: 'ball', price: 35, rarity: 'Common' },
  { id: 'pool4', type: 'ball', price: 35, rarity: 'Common' },
  { id: 'pool5', type: 'ball', price: 35, rarity: 'Common' },
  { id: 'pool6', type: 'ball', price: 35, rarity: 'Common' },
  { id: 'pool7', type: 'ball', price: 35, rarity: 'Common' },
  { id: 'redwoodCue', type: 'cue', price: 180, rarity: 'Uncommon' },
  { id: 'carbonCue', type: 'cue', price: 260, rarity: 'Rare' },
  { id: 'neonCue', type: 'cue', price: 360, rarity: 'Epic' },
  { id: 'goldCue', type: 'cue', price: 520, rarity: 'Legendary' },
  { id: 'ivoryCueBall', type: 'cue_ball', price: 120, rarity: 'Uncommon' },
  { id: 'chalkCueBall', type: 'cue_ball', price: 160, rarity: 'Rare' },
  { id: 'midnightCueBall', type: 'cue_ball', price: 260, rarity: 'Epic' },
  { id: 'emeraldFelt', type: 'felt', price: 160, rarity: 'Uncommon' },
  { id: 'burgundyFelt', type: 'felt', price: 220, rarity: 'Rare' },
  { id: 'midnightFelt', type: 'felt', price: 280, rarity: 'Epic' },
  { id: 'onyxFelt', type: 'felt', price: 340, rarity: 'Legendary' },
  { id: 'zapTrail', type: 'trail', price: 160, rarity: 'Uncommon' },
  { id: 'smokeTrail', type: 'trail', price: 110, rarity: 'Common' },
  { id: 'rainbowTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'transTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'nonbinaryTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'lesbianTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'biTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'panTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'aceTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'aroTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'genderfluidTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'agenderTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'intersexTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'femboyTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'beamTrail', type: 'trail', price: 260, rarity: 'Legendary' },
  { id: 'stardustTrail', type: 'trail', price: 300, rarity: 'Legendary' },
  { id: 'bubbleTrail', type: 'trail', price: 180, rarity: 'Rare' },
  { id: 'glitchTrail', type: 'trail', price: 320, rarity: 'Mythical' },
  { id: 'demiboyTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'demigirlTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'polysexualTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'bigenderTrail', type: 'trail', price: 220, rarity: 'Epic' },
  { id: 'mapleCue', type: 'cue', price: 70, rarity: 'Common' },
  { id: 'practiceFelt', type: 'felt', price: 85, rarity: 'Common' },
  { id: 'porcelainCueBall', type: 'cue_ball', price: 75, rarity: 'Common' },
  { id: 'chalkDustTrail', type: 'trail', price: 65, rarity: 'Common' },
  { id: 'brassCue', type: 'cue', price: 140, rarity: 'Uncommon' },
  { id: 'lagoonFelt', type: 'felt', price: 150, rarity: 'Uncommon' },
  { id: 'mintCueBall', type: 'cue_ball', price: 135, rarity: 'Uncommon' },
  { id: 'cometTrail', type: 'trail', price: 150, rarity: 'Uncommon' },
  { id: 'galaxyCue', type: 'cue', price: 300, rarity: 'Rare' },
  { id: 'stormFelt', type: 'felt', price: 260, rarity: 'Rare' },
  { id: 'moonCueBall', type: 'cue_ball', price: 240, rarity: 'Rare' },
  { id: 'ionTrail', type: 'trail', price: 240, rarity: 'Rare' },
  { id: 'auroraCue', type: 'cue', price: 390, rarity: 'Epic' },
  { id: 'nebulaFelt', type: 'felt', price: 410, rarity: 'Epic' },
  { id: 'candyCueBall', type: 'cue_ball', price: 350, rarity: 'Epic' },
  { id: 'emberTrail', type: 'trail', price: 340, rarity: 'Epic' },
  { id: 'sunburstCueBall', type: 'cue_ball', price: 470, rarity: 'Legendary' },
  { id: 'dragonFelt', type: 'felt', price: 560, rarity: 'Legendary' },
  { id: 'dragonTrail', type: 'trail', price: 540, rarity: 'Legendary' },
  { id: 'phantomCue', type: 'cue', price: 660, rarity: 'Mythical' },
  { id: 'voidFelt', type: 'felt', price: 720, rarity: 'Mythical' },
  { id: 'runeCueBall', type: 'cue_ball', price: 620, rarity: 'Mythical' },
  { id: 'voidTrail', type: 'trail', price: 640, rarity: 'Mythical' },
  { id: 'prismaticCue', type: 'cue', price: 760, rarity: 'Shiny' },
  { id: 'mirrorFelt', type: 'felt', price: 820, rarity: 'Shiny' },
  { id: 'crystalCueBall', type: 'cue_ball', price: 740, rarity: 'Shiny' },
  { id: 'prismTrail', type: 'trail', price: 760, rarity: 'Shiny' },
  { id: 'freakyCue', type: 'cue', price: 460, rarity: 'Freaky', nightOnly: true, nightShopOnly: true },
  { id: 'freakyFelt', type: 'felt', price: 500, rarity: 'Freaky', nightOnly: true, nightShopOnly: true },
  { id: 'freakyCueBall', type: 'cue_ball', price: 440, rarity: 'Freaky', nightOnly: true, nightShopOnly: true },
  { id: 'freakyTrail', type: 'trail', price: 470, rarity: 'Freaky', nightOnly: true, nightShopOnly: true },
  { id: 'xeniumCue', type: 'cue', price: 620, rarity: 'Xenium', nightOnly: true, nightShopOnly: true },
  { id: 'xeniumFelt', type: 'felt', price: 680, rarity: 'Xenium', nightOnly: true, nightShopOnly: true },
  { id: 'xeniumCueBall', type: 'cue_ball', price: 600, rarity: 'Xenium', nightOnly: true, nightShopOnly: true },
  { id: 'xeniumTrail', type: 'trail', price: 640, rarity: 'Xenium', nightOnly: true, nightShopOnly: true },
  { id: 'twilightCue', type: 'cue', price: 760, rarity: 'Twilight', nightOnly: true, nightShopOnly: true },
  { id: 'twilightFelt', type: 'felt', price: 820, rarity: 'Twilight', nightOnly: true, nightShopOnly: true },
  { id: 'twilightCueBall', type: 'cue_ball', price: 740, rarity: 'Twilight', nightOnly: true, nightShopOnly: true },
  { id: 'twilightTrail', type: 'trail', price: 790, rarity: 'Twilight', nightOnly: true, nightShopOnly: true },
  { id: 'eightball', type: 'ball', price: 0, rarity: 'Legendary', spinnerOnly: true },
  { id: 'eyeball', type: 'ball', price: 0, rarity: 'Mythical', spinnerOnly: true },
  { id: 'prismatic8', type: 'ball', price: 0, rarity: 'Shiny', spinnerOnly: true },
  { id: 'voidball', type: 'ball', price: 0, rarity: 'Mythical', spinnerOnly: true },
  { id: 'freakyBall', type: 'ball', price: 0, rarity: 'Freaky', spinnerOnly: true, nightOnly: true },
  { id: 'xeniumBall', type: 'ball', price: 0, rarity: 'Xenium', spinnerOnly: true, nightOnly: true },
  { id: 'twilightBall', type: 'ball', price: 0, rarity: 'Twilight', spinnerOnly: true, nightOnly: true },
  { id: 'goldZapTrail', type: 'trail', price: 0, rarity: 'Legendary', spinnerOnly: true },
  { id: 'repairKit', type: 'utility', price: 100, rarity: 'Utility', alwaysShop: true, marketable: false, tradable: false },
  { id: 'displayNameChange', type: 'utility', price: 250, rarity: 'Utility', profileUtility: true, marketable: false, tradable: false },
  { id: 'nameColorChange', type: 'utility', price: 350, rarity: 'Utility', profileUtility: true, marketable: false, tradable: false },
  { id: 'nameFontChange', type: 'utility', price: 450, rarity: 'Utility', profileUtility: true, marketable: false, tradable: false },
  { id: 'vanityUrlChange', type: 'utility', price: 500, rarity: 'Utility', profileUtility: true, marketable: false, tradable: false },
  { id: 'lotteryTicket', type: 'lottery_ticket', price: LOTTERY_TICKET_PRICE, rarity: 'Utility', alwaysShop: true, marketable: false, tradable: false },
  { id: 'dailyScratcher', type: 'scratcher', price: 25, rarity: 'Common', dailyShopOnly: true },
  { id: 'nightlyScratcher', type: 'scratcher', price: 35, rarity: 'Uncommon', nightShopOnly: true },
  { id: 'canadaDayScratcher', type: 'scratcher', price: 50, rarity: 'Rare', eventShopOnly: 'canada_day' },
  { id: 'independenceDayScratcher', type: 'scratcher', price: 50, rarity: 'Rare', eventShopOnly: 'independence_day' },
  { id: 'stPatricksScratcher', type: 'scratcher', price: 45, rarity: 'Rare', eventShopOnly: 'st_patricks' },
  { id: 'easterScratcher', type: 'scratcher', price: 45, rarity: 'Rare', eventShopOnly: 'easter' },
  { id: 'christmasScratcher', type: 'scratcher', price: 75, rarity: 'Epic', eventShopOnly: 'christmas' },
  { id: 'newYearsScratcher', type: 'scratcher', price: 75, rarity: 'Epic', eventShopOnly: 'new_years' },
  { id: 'birthdayScratcher', type: 'scratcher', price: 60, rarity: 'Rare', eventShopOnly: 'birthday' },
  { id: 'valentinesScratcher', type: 'scratcher', price: 45, rarity: 'Rare', eventShopOnly: 'valentines' },
  { id: 'halloweenScratcher', type: 'scratcher', price: 75, rarity: 'Epic', eventShopOnly: 'halloween' }
];
const ARCADE_CATALOG_BY_ID = new Map(ARCADE_CATALOG.map(item => [item.id, item]));
const WEBFISHING_ITEMS_ENABLED = false;
const WEBFISHING_ITEM_PREFIX = 'webfishing:';
const WEBFISHING_ITEM_TYPES = new Set(['webfishing_cosmetic', 'webfishing_tool', 'webfishing_bait', 'webfishing_fish', 'webfishing_collectible']);
const WEBFISHING_RARITIES = new Set(['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythical', 'Shiny']);
const webfishingDefinitionCache = new Map();
const WEBFISHING_STATIC_CATALOG = ARCADE_CATALOG.filter(item => String(item.id || '').startsWith(WEBFISHING_ITEM_PREFIX));
const WEBFISHING_STARTER_ITEM_ID = 'webfishing:tool:simple_fishing_rod';
const ECONOMY_ITEM_TYPES = new Set(['ball', 'trail', 'cue', 'cue_ball', 'felt', ...WEBFISHING_ITEM_TYPES]);
const ECONOMY_INVENTORY_ITEM_IDS = ARCADE_CATALOG
  .filter(item => ECONOMY_ITEM_TYPES.has(item.type) && !DEFAULT_ARCADE_ITEM_IDS.has(item.id))
  .map(item => item.id);
const BROKEN_ITEM_GRACE_DAYS = 7;
const TRADE_UP_RARITY_TIERS = new Map([
  ['Common', 0], ['Uncommon', 1], ['Rare', 2], ['Epic', 3], ['Legendary', 4],
  ['Mythical', 5], ['Shiny', 6], ['Freaky', 7], ['Xenium', 8], ['Twilight', 9]
]);
const ARCADE_ITEM_TYPES = new Set(['ball', 'trail', 'cue', 'cue_ball', 'felt', 'scratcher', ...WEBFISHING_ITEM_TYPES]);
const STORE_BLOCKED_RARITIES = new Set(['Legendary', 'Mythical', 'Shiny']);
const NIGHT_SHOP_RARITIES = new Set(['Freaky', 'Xenium', 'Twilight']);
const CRYPTO_DONATION_ITEM_IDS = new Set(['bitcoin', 'ethereum', 'solana']);
const INVENTORY_MATERIAL_DEFINITIONS = Object.freeze({
  parts: { id: 'parts', name: 'Parts', description: 'Reliable components recovered from equipment and cosmetics.' },
  thread: { id: 'thread', name: 'Thread', description: 'Flexible material used for wearables, bait, and finishing work.' },
  essence: { id: 'essence', name: 'Essence', description: 'A concentrated trace of an item\'s history and rarity.' },
  core: { id: 'core', name: 'Core', description: 'A scarce catalyst recovered from exceptional items.' }
});
const INVENTORY_RECIPES = Object.freeze([
  {
    id: 'field-repair-kit', name: 'Field Repair Kit', category: 'Maintenance', level: 1,
    description: 'Build one Repair Kit for any compatible Arcade item.',
    costs: { parts: 12, essence: 2 }, output: { itemId: 'repairKit', quantity: 1 }
  }
]);
const INVENTORY_RARITY_VALUE = new Map([
  ['Null', 0], ['Utility', 1], ['Common', 1], ['Uncommon', 2], ['Rare', 3], ['Epic', 5],
  ['Legendary', 8], ['Mythical', 12], ['Shiny', 16], ['Freaky', 9], ['Xenium', 13], ['Twilight', 18]
]);

function inventoryDomain(item = {}) {
  if (String(item.id || '').startsWith(WEBFISHING_ITEM_PREFIX) || String(item.type || '').startsWith('webfishing_')) return 'WEBFISHING';
  if (item.type === 'idler_utility') return 'Idler';
  if (['cue', 'cue_ball', 'felt'].includes(item.type)) return 'Pool';
  return 'Arcade';
}

function inventoryCategory(item = {}) {
  if (['utility', 'idler_utility', 'scratcher', 'lottery_ticket', 'webfishing_bait'].includes(item.type)) return 'Utility';
  if (['cue', 'webfishing_tool'].includes(item.type)) return 'Equipment';
  if (['ball', 'cue_ball', 'trail', 'felt', 'webfishing_cosmetic'].includes(item.type)) return 'Style';
  return 'Collectible';
}

function inventoryItemName(item = {}) {
  return String(item.name || item.id || 'Item')
    .replace(/^webfishing:/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_:-]+/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase())
    .trim() || 'Item';
}

function inventoryMasteryLevel(xp) {
  return Math.max(1, Math.min(100, 1 + Math.floor(Math.sqrt(Math.max(0, Number(xp) || 0) / 10))));
}

function inventoryWorkshopLevel(xp) {
  return Math.max(1, Math.min(100, 1 + Math.floor(Math.sqrt(Math.max(0, Number(xp) || 0) / 20))));
}

function inventorySalvageYield(item = {}, row = {}) {
  const rarityValue = Math.max(1, INVENTORY_RARITY_VALUE.get(item.rarity) || 1);
  const conditionBonus = row.wear_class === 'wear' ? Math.max(0, Math.floor((1 - Math.max(0, Math.min(1, Number(row.wear_float) || 0))) * 2)) : 1;
  const output = { parts: Math.max(1, rarityValue * 2 + conditionBonus), thread: 0, essence: Math.max(1, Math.ceil(rarityValue / 2)), core: 0 };
  if (['trail', 'felt', 'webfishing_cosmetic', 'webfishing_bait'].includes(item.type)) {
    output.thread = Math.max(1, rarityValue + conditionBonus);
    output.parts = Math.max(1, output.parts - 1);
  }
  if (['Legendary', 'Mythical', 'Shiny', 'Freaky', 'Xenium', 'Twilight'].includes(item.rarity)) output.core = 1;
  return Object.fromEntries(Object.entries(output).filter(([, quantity]) => quantity > 0));
}

function inventoryQuoteSignature(payload) {
  return crypto.createHmac('sha256', SESSION_COOKIE_SECRET).update(payload).digest('base64url');
}

function signInventoryQuote(data) {
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  return `${payload}.${inventoryQuoteSignature(payload)}`;
}

function readInventoryQuote(token, steamId) {
  const [payload, suppliedSignature, ...extra] = String(token || '').split('.');
  if (!payload || !suppliedSignature || extra.length) return null;
  const expectedSignature = inventoryQuoteSignature(payload);
  const supplied = Buffer.from(suppliedSignature);
  const expected = Buffer.from(expectedSignature);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (parsed.steamId !== String(steamId) || Number(parsed.expiresAt) <= Date.now() || Number(parsed.expiresAt) > Date.now() + 6 * 60 * 1000) return null;
    return parsed;
  } catch (err) {
    return null;
  }
}

const TYPING_WORD_BANK = Object.freeze([
  'after', 'again', 'agent', 'arcade', 'balance', 'before', 'bright', 'build', 'calm', 'careful',
  'change', 'choice', 'clear', 'client', 'clock', 'close', 'coins', 'color', 'common', 'compact',
  'connect', 'control', 'correct', 'create', 'daily', 'detail', 'direct', 'early', 'economy', 'energy',
  'enough', 'every', 'exact', 'fast', 'feature', 'finish', 'focus', 'friend', 'future', 'game',
  'gentle', 'great', 'green', 'guide', 'handle', 'history', 'honest', 'input', 'inside', 'item',
  'keyboard', 'level', 'local', 'market', 'master', 'match', 'minute', 'mode', 'motion', 'native',
  'number', 'open', 'option', 'original', 'passage', 'player', 'practice', 'precise', 'profile', 'progress',
  'quick', 'quiet', 'quote', 'race', 'ready', 'record', 'repeat', 'result', 'reward', 'rhythm',
  'route', 'safe', 'score', 'server', 'session', 'shared', 'short', 'signal', 'simple', 'skill',
  'smooth', 'sound', 'speed', 'sprint', 'steady', 'store', 'system', 'target', 'terminal', 'test',
  'theme', 'timer', 'token', 'track', 'trade', 'train', 'typing', 'update', 'value', 'verify',
  'visible', 'wallet', 'window', 'words', 'world', 'write'
]);

const TYPING_NUMBER_WORDS = Object.freeze(['7', '12', '18', '24', '42', '64', '128', '404', '730', '2026']);
const TYPING_QUOTE_PASSAGES = Object.freeze([
  { id: 'omerta-001', size: 'short', title: 'Steady Start', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'A clean run begins with a steady rhythm, not a frantic first word.' },
  { id: 'omerta-002', size: 'short', title: 'Accuracy First', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Accuracy builds speed because every correction costs more than one careful key.' },
  { id: 'omerta-003', size: 'short', title: 'Honest Clock', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'The arcade clock is honest: breathe, look ahead, and keep moving.' },
  { id: 'omerta-004', size: 'short', title: 'Light Hands', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Light hands travel farther than tense fingers, especially when the timer gets loud.' },
  { id: 'omerta-005', size: 'short', title: 'One Word Ahead', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Read one word ahead and let the current word leave through your fingertips.' },
  { id: 'omerta-006', size: 'short', title: 'Quiet Progress', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Quiet practice makes visible progress when every run has one clear purpose.' },
  { id: 'omerta-007', size: 'short', title: 'Reset', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'A missed key is information; correct it, release it, and recover your pace.' },
  { id: 'omerta-008', size: 'short', title: 'Clean Lines', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Fast lines look effortless because the difficult work happened during slow practice.' },
  { id: 'omerta-009', size: 'short', title: 'Rhythm', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Consistency is a rhythm you can hear before it appears on the results screen.' },
  { id: 'omerta-010', size: 'short', title: 'Control', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Control the first ten words and the rest of the passage will follow.' },
  { id: 'omerta-011', size: 'medium', title: 'The Terminal', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'The cursor crossed the terminal one deliberate key at a time. The fastest route was not a burst of guesses, but a calm line with no wasted corrections.' },
  { id: 'omerta-012', size: 'medium', title: 'Look Ahead', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'A strong typist reads beyond the current word, keeps a light touch on the keyboard, and lets accuracy turn into speed instead of chasing the timer.' },
  { id: 'omerta-013', size: 'medium', title: 'Ordinary Runs', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Every arcade record starts as an ordinary practice run. Small improvements in rhythm, posture, and attention eventually become visible on the board.' },
  { id: 'omerta-014', size: 'medium', title: 'The Next Line', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'The next line is easier when your eyes arrive before your hands. Give the sentence room to form, then let each key land without forcing the pace.' },
  { id: 'omerta-015', size: 'medium', title: 'Useful Mistakes', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'A useful mistake has a name and a location. Notice the awkward pair of letters, replay the passage, and turn that rough corner into an easy movement.' },
  { id: 'omerta-016', size: 'medium', title: 'Second Attempt', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'The second attempt should not be a copy of the first. Relax the hand that rushed, protect the word that broke, and make the new run more deliberate.' },
  { id: 'omerta-017', size: 'medium', title: 'Measured Pace', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'The best pace feels almost too slow at the beginning. It becomes fast only after the same controlled motion survives every difficult word in the passage.' },
  { id: 'omerta-018', size: 'medium', title: 'Small Signals', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Watch the small signals: a tense shoulder, a repeated correction, a sudden burst. Smooth those moments and the whole run becomes easier to trust.' },
  { id: 'omerta-019', size: 'medium', title: 'Recovery', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Recovery is part of speed. A calm correction costs one moment, while frustration can scatter the next five words and hide the rhythm you already built.' },
  { id: 'omerta-020', size: 'medium', title: 'Practice Record', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Keep the result that teaches you something. A personal record is exciting, but a precise record of your weak keys is what creates the next one.' },
  { id: 'omerta-021', size: 'long', title: 'Late Shift', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'The late shift left the arcade quiet enough to hear every switch beneath the keys. A red cursor moved across the terminal while the clock counted down, and the best score came from keeping an even pace through every comma, number, and difficult word.' },
  { id: 'omerta-022', size: 'long', title: 'Clear Feedback', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Good tools make progress easy to understand. They show what was correct, where time disappeared, and which words deserve another attempt. The result should feel useful even when it is not a personal best, because a clear mistake is also a clear place to improve.' },
  { id: 'omerta-023', size: 'long', title: 'More Than Speed', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Speed is only one part of a typing run. Accuracy keeps the line readable, consistency keeps the pace under control, and patience keeps a single mistake from turning into five. Put those pieces together and the timer becomes feedback instead of pressure.' },
  { id: 'omerta-024', size: 'long', title: 'Morning Practice', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Morning practice began before the room was fully awake. The goal was simple: finish one long passage without fighting the keyboard. By the final sentence, the hands had stopped rushing and the words arrived in a quiet, predictable rhythm that felt faster than effort ever had.' },
  { id: 'omerta-025', size: 'long', title: 'Replay With Purpose', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'Replaying a passage is useful when the reason is clear. One attempt can focus on punctuation, another on awkward letter pairs, and a third on keeping the same speed from beginning to end. Repetition becomes training when each run answers a different question.' },
  { id: 'omerta-026', size: 'long', title: 'The Quiet Record', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'The record did not arrive with a dramatic final sprint. It came from a clean opening, an ordinary middle, and a careful final line. Nothing felt exceptional while it happened, which was exactly why the score proved that controlled practice had become a dependable skill.' },
  { id: 'omerta-027', size: 'long', title: 'A Better Metric', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'A high number can be satisfying, but it cannot explain the whole run. Look at accuracy, consistency, and the shape of the pace graph. Together they reveal whether the result came from stable control or one lucky burst that will be difficult to repeat.' },
  { id: 'omerta-028', size: 'long', title: 'Room to Improve', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'There is always room between the current score and the next one. Fill it with small changes: a lighter touch, an earlier glance at the next word, a calmer correction after a mistake. Progress becomes much less mysterious when every improvement has a specific shape.' },
  { id: 'omerta-029', size: 'long', title: 'The Seed', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'A saved seed turns a random dictionary into a permanent course. Return to it after a week and the words have not moved, but your hands have. The comparison is honest because the challenge stays still while your speed, accuracy, and confidence continue to change.' },
  { id: 'omerta-030', size: 'long', title: 'Finish Clean', author: 'Omerta Arcade', source: 'Arcade field notes', year: 2026, text: 'The last line deserves the same attention as the first. Do not throw away a controlled run by racing the final words. Keep reading ahead, let the punctuation set the rhythm, and finish with enough composure that you could begin another passage immediately.' }
]);

function normalizeTypingSeed(value) {
  return String(value || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
}

function createTypingSeed() {
  return crypto.randomBytes(9).toString('base64url');
}

function typingSeedIndex(seed, counter, length) {
  if (!length) return 0;
  const digest = crypto.createHash('sha256').update(`typing-seed:${seed}:${counter}`).digest();
  return digest.readUInt32BE(0) % length;
}

function cleanTypingChallengeConfig(input = {}) {
  const mode = ['time', 'sprint', 'quote'].includes(String(input.mode || '').toLowerCase())
    ? String(input.mode).toLowerCase()
    : 'time';
  const difficulty = ['normal', 'expert', 'master'].includes(String(input.difficulty || '').toLowerCase())
    ? String(input.difficulty).toLowerCase()
    : 'normal';
  let length;
  if (mode === 'time') {
    const requested = Number(input.length);
    length = [15, 30, 60].includes(requested) ? requested : 30;
  } else if (mode === 'sprint') {
    const requested = Number(input.length);
    length = [25, 50, 100].includes(requested) ? requested : 50;
  } else {
    const requested = String(input.length || '').toLowerCase();
    length = ['short', 'medium', 'long'].includes(requested) ? requested : 'medium';
  }
  return {
    mode,
    difficulty,
    length,
    punctuation: input.punctuation === true,
    numbers: input.numbers === true,
    seed: normalizeTypingSeed(input.seed),
    quoteId: String(input.quoteId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)
  };
}

function randomTypingEntry(entries) {
  return entries[crypto.randomInt(0, entries.length)];
}

function buildTypingWords(wordCount, options = {}, seed = '') {
  const count = Math.max(10, Math.min(380, Number(wordCount) || 50));
  const words = [];
  let sentenceStart = true;
  let randomCounter = 0;
  const pick = entries => seed
    ? entries[typingSeedIndex(seed, randomCounter++, entries.length)]
    : randomTypingEntry(entries);
  for (let index = 0; index < count; index += 1) {
    let word = options.numbers === true && index > 0 && index % 13 === 0
      ? pick(TYPING_NUMBER_WORDS)
      : pick(TYPING_WORD_BANK);
    if (word === words[words.length - 1]) word = pick(TYPING_WORD_BANK);
    if (options.punctuation === true) {
      if (sentenceStart && /^[a-z]/.test(word)) word = `${word[0].toUpperCase()}${word.slice(1)}`;
      const sentenceEnd = index === count - 1 || (index > 0 && (index + 1) % 11 === 0);
      const comma = !sentenceEnd && index > 0 && (index + 1) % 7 === 0;
      if (sentenceEnd) {
        word += (index / 11) % 3 === 1 ? '?' : '.';
        sentenceStart = true;
      } else {
        if (comma) word += ',';
        sentenceStart = false;
      }
    }
    words.push(word);
  }
  return words.join(' ');
}

function createTypingContent(config, options = {}) {
  if (config.mode === 'quote') {
    const candidates = TYPING_QUOTE_PASSAGES.filter(entry => entry.size === config.length);
    const requested = config.quoteId && candidates.find(entry => entry.id === config.quoteId);
    const excluded = String(options.excludeQuoteId || '');
    const eligible = requested ? [requested] : candidates.filter(entry => entry.id !== excluded);
    const entry = randomTypingEntry(eligible.length ? eligible : candidates);
    return {
      text: entry.text,
      quote: {
        id: entry.id,
        title: entry.title,
        author: entry.author,
        source: entry.source,
        year: entry.year,
        size: entry.size
      },
      seed: ''
    };
  }
  const wordCount = config.mode === 'time'
    ? Math.min(380, Number(config.length) * 6 + 20)
    : Number(config.length);
  const seed = normalizeTypingSeed(config.seed) || createTypingSeed();
  return { text: buildTypingWords(wordCount, config, seed), quote: null, seed };
}

function typingChallengeSignature(payload) {
  return crypto.createHmac('sha256', SESSION_COOKIE_SECRET).update(`typing:${payload}`).digest('base64url');
}

function signTypingChallenge(data) {
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  return `${payload}.${typingChallengeSignature(payload)}`;
}

function readTypingChallenge(token, steamId) {
  const [payload, suppliedSignature, ...extra] = String(token || '').split('.');
  if (!payload || !suppliedSignature || extra.length || payload.length > 20000) return null;
  const expectedSignature = typingChallengeSignature(payload);
  const supplied = Buffer.from(suppliedSignature);
  const expected = Buffer.from(expectedSignature);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (parsed.v !== 1
        || parsed.steamId !== String(steamId)
        || !/^[0-9a-f-]{36}$/i.test(String(parsed.id || ''))
        || !['time', 'sprint', 'quote'].includes(parsed.mode)
        || !['normal', 'expert', 'master'].includes(parsed.difficulty)
        || typeof parsed.text !== 'string'
        || parsed.text.length < 20
        || parsed.text.length > 4000
        || Number(parsed.issuedAt) > Date.now() + 5000
        || Number(parsed.expiresAt) <= Date.now()
        || Number(parsed.expiresAt) > Date.now() + TYPING_CHALLENGE_TTL_MS + 5000) {
      return null;
    }
    return parsed;
  } catch (err) {
    return null;
  }
}

function calculateTypingResult(challenge, input = {}, now = Date.now()) {
  const target = String(challenge.text || '');
  const typed = String(input.typedText || '').replace(/\r\n?/g, '\n').slice(0, target.length + 100);
  const serverElapsedMs = Math.max(0, now - Number(challenge.issuedAt || now));
  const requestedDurationMs = Math.round(Number(input.durationMs) || 0);
  if (requestedDurationMs < 1000
      || requestedDurationMs > 600000
      || requestedDurationMs > serverElapsedMs + 2500
      || serverElapsedMs > requestedDurationMs + 5000) {
    const error = new Error('Typing timer did not pass validation');
    error.statusCode = 400;
    throw error;
  }

  let correctChars = 0;
  let positionalErrors = 0;
  for (let index = 0; index < typed.length; index += 1) {
    if (typed[index] === target[index]) correctChars += 1;
    else positionalErrors += 1;
  }
  const reportedErrors = Math.max(0, Math.min(10000, Math.floor(Number(input.errors) || 0)));
  const errors = Math.max(positionalErrors, reportedErrors);
  const keyCount = Math.max(typed.length, Math.min(20000, Math.floor(Number(input.keyCount) || typed.length)));
  const durationMinutes = requestedDurationMs / 60000;
  const wpm = Math.max(0, Math.min(999, Number(((correctChars / 5) / durationMinutes).toFixed(2))));
  const rawWpm = Math.max(wpm, Math.min(999, Number(((keyCount / 5) / durationMinutes).toFixed(2))));
  const accuracy = keyCount > 0
    ? Math.max(0, Math.min(100, Number((((keyCount - Math.min(errors, keyCount)) / keyCount) * 100).toFixed(2))))
    : 0;
  const consistency = Math.max(0, Math.min(100, Number(Number(input.consistency || 0).toFixed(2))));
  const configuredDurationMs = challenge.mode === 'time' ? Number(challenge.length) * 1000 : 0;
  const completed = challenge.mode === 'time'
    ? requestedDurationMs >= configuredDurationMs - 900
    : typed === target;
  const ranked = completed
    && requestedDurationMs >= 8000
    && typed.length >= 20
    && accuracy >= 85
    && wpm >= 5
    && wpm <= TYPING_MAX_RANKED_WPM
    && serverElapsedMs >= requestedDurationMs - 2500;

  return {
    typed,
    durationMs: requestedDurationMs,
    charsTyped: typed.length,
    correctChars,
    errors,
    wpm,
    rawWpm,
    accuracy,
    consistency,
    completed,
    ranked
  };
}

function isNightShopItem(item) {
  return !!item && (item.nightShopOnly === true || NIGHT_SHOP_RARITIES.has(item.rarity));
}

function isValidSteamId(steamId) {
  return STEAM_ID_RE.test(String(steamId || ''));
}

function isValidPlayerId(playerId) {
  return PLAYER_ID_RE.test(String(playerId || ''));
}

function cleanLockedLaunchGameId(value) {
  const id = String(value || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return LOCKED_LAUNCH_GAMES[id] ? id : null;
}

function parseLimit(value, fallback = 100, max = 100) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

function normalizeProvider(provider) {
  const value = String(provider || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return AUTH_PROVIDER_NAMES.has(value) ? value : null;
}

function normalizeAdultConnectionProvider(provider) {
  const value = String(provider || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return ADULT_CONNECTION_PROVIDERS.has(value) ? value : null;
}

function wantsAdultPublicConnections(req) {
  const raw = String(req?.query?.adult || req?.query?.adultConnections || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

function clearPublicProfileCache(accountId) {
  const id = String(accountId || '');
  if (!id) return;
  publicCache.delete(`profile:${id}`);
  publicCache.delete(`profile:${id}:sfw`);
  publicCache.delete(`profile:${id}:adult`);
}

function normalizeLoginUsername(username) {
  return String(username || '').trim().toLowerCase();
}

function cleanLoginUsername(username) {
  const value = String(username || '').trim().replace(/^@+/, '');
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(value)) return null;
  return value;
}

function cleanPublicUsername(username) {
  const value = String(username || '').trim().replace(/^@+/, '').slice(0, 80);
  if (!/^[a-zA-Z0-9_. -]{2,80}$/.test(value)) return null;
  return value;
}

function cleanVanitySlug(value, { allowEmpty = false } = {}) {
  const raw = String(value || '').trim().replace(/^\/+|^@+/, '').toLowerCase();
  if (!raw) return allowEmpty ? '' : null;
  if (!/^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$/.test(raw)) return null;
  if (!/[a-z]/.test(raw) || !/\d/.test(raw)) return null;
  if (RESERVED_ROUTE_SLUGS.has(raw)) return null;
  return raw;
}

function normalizeEmail(email) {
  const raw = String(email || '').trim().toLowerCase();
  if (!raw || raw.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw)) return null;
  const [localPart, domainPart] = raw.split('@');
  if (!localPart || !domainPart) return null;
  if (domainPart === 'gmail.com' || domainPart === 'googlemail.com') {
    const canonicalLocal = localPart.split('+')[0].replace(/\./g, '');
    return `${canonicalLocal}@gmail.com`;
  }
  return `${localPart.split('+')[0]}@${domainPart}`;
}

function cleanEmail(email) {
  const raw = String(email || '').trim().toLowerCase();
  return normalizeEmail(raw) ? raw : null;
}

function sanitizeProfileUrl(value) {
  const raw = String(value || '').trim().slice(0, 240);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) return '';
    return parsed.toString();
  } catch (err) {
    return '';
  }
}

function sanitizeGunsLolUrl(value) {
  const url = sanitizeProfileUrl(value);
  if (!url) return '';
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return host === 'guns.lol' || host === 'www.guns.lol' ? parsed.toString() : '';
  } catch (err) {
    return '';
  }
}

async function allowsAdultPublicConnections(req) {
  if (!wantsAdultPublicConnections(req)) return false;
  const token = getBearerToken(req);
  if (!token) return false;
  const accountId = await getUserFromToken(token, req);
  return requestHasAdultAccess(req, accountId, pool, token);
}

function adultBirthdateIs18(value, now = new Date()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const birthdate = new Date(Date.UTC(year, month - 1, day));
  if (birthdate.getUTCFullYear() !== year || birthdate.getUTCMonth() !== month - 1 || birthdate.getUTCDate() !== day) return false;
  const regina = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Regina', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now).reduce((parts, part) => {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
    return parts;
  }, {});
  let age = regina.year - year;
  if (regina.month < month || (regina.month === month && regina.day < day)) age -= 1;
  return age >= 18 && age < 130;
}

async function accountHasAdultAccess(accountId, db = pool) {
  if (!accountId) return false;
  try {
    const result = await db.query('SELECT settings FROM user_settings WHERE steam_id = $1 LIMIT 1', [accountId]);
    const settings = result.rows[0]?.settings || {};
    return adultBirthdateIs18(settings.adultBirthdate) && settings.adultBlocked !== true;
  } catch (err) {
    return false;
  }
}

async function requestHasAdultAccess(req, accountId, db = pool, tokenOverride = null) {
  const token = tokenOverride || getBearerToken(req);
  if (!adultSessionProofIsValid(adultSessionProofFromRequest(req), accountId, token)) return false;
  return accountHasAdultAccess(accountId, db);
}

function sanitizeProfileNameColor(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const match = raw.match(/^#?([0-9a-fA-F]{6})$/);
  return match ? `#${match[1].toUpperCase()}` : '';
}

function sanitizeProfileNameFont(value) {
  const raw = String(value || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!raw) return '';
  return PROFILE_NAME_FONT_SET.has(raw.toLowerCase()) ? PROFILE_NAME_FONTS.find(font => font.toLowerCase() === raw.toLowerCase()) || raw : '';
}

function sanitizeUserSettings(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const settings = {};
  const boolKeys = [
    'hideFromLeaderboard',
    'publicProfile',
    'publicInventory',
    'publicActivity',
    'show8Ball',
    'show9Ball',
    'showBets',
    'showBackpack',
    'displayBirthday',
    'soundEnabled'
  ];
  boolKeys.forEach(key => {
    if (Object.prototype.hasOwnProperty.call(raw, key)) settings[key] = raw[key] === true;
  });
  const shortTextKeys = ['gravatarEmail'];
  shortTextKeys.forEach(key => {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      settings[key] = String(raw[key] || '').replace(/[<>]/g, '').trim().slice(0, 120);
    }
  });
  if (Object.prototype.hasOwnProperty.call(raw, 'profileBio')) {
    settings.profileBio = String(raw.profileBio || '').replace(/[<>]/g, '').trim().slice(0, 220);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'profileWebsite')) {
    settings.profileWebsite = sanitizeProfileUrl(raw.profileWebsite);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'profileGuns')) {
    settings.profileGuns = sanitizeGunsLolUrl(raw.profileGuns);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'profileNameColor')) {
    settings.profileNameColor = sanitizeProfileNameColor(raw.profileNameColor);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'profileNameFont')) {
    settings.profileNameFont = sanitizeProfileNameFont(raw.profileNameFont);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'adultBirthdate')) {
    settings.adultBirthdate = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.adultBirthdate || '')) ? String(raw.adultBirthdate) : '';
    const adultAllowed = adultBirthdateIs18(settings.adultBirthdate);
    settings.adultVerified = adultAllowed;
    settings.adultBlocked = Boolean(settings.adultBirthdate) && !adultAllowed;
    settings.adultMode = adultAllowed && raw.adultMode === true;
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'avatarSource')) {
    settings.avatarSource = ['steam', 'discord', 'google', 'gravatar', 'custom'].includes(raw.avatarSource) ? raw.avatarSource : 'steam';
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'avatarShape')) {
    settings.avatarShape = raw.avatarShape === 'square' ? 'square' : 'circle';
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'theme')) {
    settings.theme = raw.theme === 'light' ? 'light' : 'dark';
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'profileShowcaseItem')) {
    settings.profileShowcaseItem = cleanItemId(raw.profileShowcaseItem) || 'clash';
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'soundVolume')) {
    settings.soundVolume = Math.max(0, Math.min(100, Math.round(Number(raw.soundVolume) || 0)));
  }
  if (Array.isArray(raw.linkedAccountOrder)) {
    settings.linkedAccountOrder = [...new Set(raw.linkedAccountOrder
      .map(value => String(value || '').replace(/[^a-z0-9:_-]/gi, '').slice(0, 180))
      .filter(Boolean))].slice(0, 30);
  }
  return settings;
}

async function resolveProfileAvatarFromSettings(accountId, settings) {
  if (!Object.prototype.hasOwnProperty.call(settings, 'avatarSource')) return null;
  const source = settings.avatarSource;
  if (source === 'gravatar') {
    const email = cleanEmail(settings.gravatarEmail || '');
    if (!email) return null;
    const hash = crypto.createHash('md5').update(email.trim().toLowerCase()).digest('hex');
    return `https://www.gravatar.com/avatar/${hash}?s=128&d=identicon`;
  }
  if (source === 'discord' || source === 'google' || source === 'steam') {
    const result = await pool.query(
      `SELECT avatar
       FROM auth_identities
       WHERE account_id = $1 AND provider = $2 AND avatar IS NOT NULL AND avatar <> ''
       ORDER BY last_login_at DESC NULLS LAST, linked_at DESC NULLS LAST
       LIMIT 1`,
      [accountId, source]
    );
    return result.rows[0]?.avatar || null;
  }
  return null;
}

function hashPassword(password) {
  const raw = String(password || '');
  if (raw.length < 10 || raw.length > 200) throw new Error('Password must be 10 to 200 characters');
  const salt = crypto.randomBytes(16).toString('hex');
  const params = { n: 16384, r: 8, p: 1, keylen: 64 };
  const hash = crypto.scryptSync(raw, salt, params.keylen, { N: params.n, r: params.r, p: params.p }).toString('hex');
  return `scrypt$${params.n}$${params.r}$${params.p}$${salt}$${hash}`;
}

function normalizeRecoveryCode(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function recoverySecretHash(value) {
  return crypto.createHmac('sha256', RECOVERY_HASH_SECRET)
    .update(String(value || ''))
    .digest('hex');
}

function recoveryCodeHash(value) {
  return recoverySecretHash(`code:${normalizeRecoveryCode(value)}`);
}

function generateRecoveryCode() {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let value = '';
  for (let index = 0; index < 20; index += 1) {
    value += alphabet[crypto.randomInt(0, alphabet.length)];
  }
  return `OMR-${value.slice(0, 5)}-${value.slice(5, 10)}-${value.slice(10, 15)}-${value.slice(15)}`;
}

function cleanPhoneE164(value) {
  const phone = String(value || '').trim().replace(/[\s().-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

function maskEmail(value) {
  const email = String(value || '');
  const at = email.indexOf('@');
  if (at < 1) return '';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${local.slice(0, 1)}${'*'.repeat(Math.min(6, Math.max(1, local.length - 1)))}@${domain}`;
}

function maskPhone(value) {
  const phone = String(value || '');
  if (!phone) return '';
  return `${phone.slice(0, Math.min(3, phone.length - 4))}${'*'.repeat(Math.max(0, phone.length - 7))}${phone.slice(-4)}`;
}

function escapeEmailHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendRecoveryEmail(to, resetUrl) {
  if (!EMAIL_RECOVERY_ENABLED) throw new Error('Email recovery is not configured');
  const safeUrl = escapeEmailHtml(resetUrl);
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY_VALUE}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: PASSWORD_RESET_FROM_EMAIL,
      to: [to],
      subject: 'Reset your OMERTA password',
      text: `A password reset was requested for your OMERTA account. Open this link within ${RECOVERY_CHALLENGE_MINUTES} minutes: ${resetUrl}\n\nIf you did not request this, ignore this email.`,
      html: `<p>A password reset was requested for your OMERTA account.</p><p><a href="${safeUrl}">Reset your password</a> within ${RECOVERY_CHALLENGE_MINUTES} minutes.</p><p>If you did not request this, ignore this email.</p>`
    }),
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Resend returned HTTP ${response.status}${body ? `: ${body.slice(0, 180)}` : ''}`);
  }
}

async function sendRecoverySms(to, body) {
  if (!SMS_RECOVERY_ENABLED) throw new Error('SMS recovery is not configured');
  const params = new URLSearchParams({ To: to, From: TWILIO_FROM_NUMBER_VALUE, Body: body });
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(TWILIO_ACCOUNT_SID_VALUE)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${TWILIO_ACCOUNT_SID_VALUE}:${TWILIO_AUTH_TOKEN_VALUE}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: params,
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(`Twilio returned HTTP ${response.status}${result.message ? `: ${String(result.message).slice(0, 180)}` : ''}`);
  }
}

async function createRecoveryChallenge(client, accountId, method, secret, deliveryTarget, ttlMinutes) {
  const result = await client.query(
    `INSERT INTO account_recovery_challenges (account_id, method, secret_hash, delivery_target, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + ($5::int * INTERVAL '1 minute'))
     RETURNING id`,
    [accountId, method, recoverySecretHash(`${method}:${secret}`), deliveryTarget || null, ttlMinutes]
  );
  return result.rows[0].id;
}

function twoFactorChallengeHash(value) {
  return recoverySecretHash(`two-factor-challenge:${String(value || '')}`);
}

async function accountTwoFactorState(client, accountId) {
  const result = await client.query(
    `SELECT totp_secret_cipher, totp_enabled_at, totp_last_counter
     FROM players
     WHERE steam_id = $1 AND deleted_at IS NULL
     LIMIT 1`,
    [accountId]
  );
  const row = result.rows[0] || {};
  return {
    enabled: Boolean(row.totp_secret_cipher && row.totp_enabled_at),
    secretCipher: row.totp_secret_cipher || null,
    enabledAt: row.totp_enabled_at || null,
    lastCounter: row.totp_last_counter === null || row.totp_last_counter === undefined
      ? null
      : Number(row.totp_last_counter)
  };
}

async function createTwoFactorLoginChallenge(client, accountId, provider) {
  const challenge = crypto.randomBytes(32).toString('base64url');
  await client.query(
    `DELETE FROM auth_two_factor_challenges
     WHERE account_id = $1 AND created_at < NOW() - INTERVAL '1 day'`,
    [accountId]
  );
  await client.query(
    `UPDATE auth_two_factor_challenges
     SET used_at = COALESCE(used_at, NOW())
     WHERE account_id = $1 AND used_at IS NULL`,
    [accountId]
  );
  await client.query(
    `INSERT INTO auth_two_factor_challenges (account_id, provider, challenge_hash, expires_at)
     VALUES ($1, $2, $3, NOW() + ($4::int * INTERVAL '1 minute'))`,
    [accountId, normalizeProvider(provider) || 'account', twoFactorChallengeHash(challenge), TWO_FACTOR_CHALLENGE_MINUTES]
  );
  return challenge;
}

async function consumeRecoveryKeyForAccount(client, accountId, value) {
  const normalizedCode = normalizeRecoveryCode(value);
  if (normalizedCode.length < 20) return false;
  const result = await client.query(
    `SELECT id
     FROM account_recovery_codes
     WHERE account_id = $1 AND code_hash = $2 AND used_at IS NULL
     LIMIT 1
     FOR UPDATE`,
    [accountId, recoveryCodeHash(normalizedCode)]
  );
  const id = result.rows[0]?.id;
  if (!id) return false;
  await client.query('UPDATE account_recovery_codes SET used_at = NOW() WHERE id = $1', [id]);
  return true;
}

function hashPromoCode(code) {
  return crypto.createHash('sha256').update(String(code || '').trim().toUpperCase()).digest('hex');
}

function verifyPassword(password, storedHash) {
  try {
    const parts = String(storedHash || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, n, r, p, salt, expectedHex] = parts;
    const expected = Buffer.from(expectedHex, 'hex');
    if (expected.length === 0) return false;
    const actual = crypto.scryptSync(String(password || ''), salt, expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p)
    });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (err) {
    return false;
  }
}

function publicIdentityUrl(identity) {
  const provider = String(identity?.provider || '');
  const id = String(identity?.provider_user_id || '');
  const username = String(identity?.username || '').trim();
  const explicitUrl = sanitizeProfileUrl(identity?.profile_url || identity?.profileUrl || '');
  if (explicitUrl) return explicitUrl;
  if (provider === 'steam' && isValidSteamId(id)) return `https://steamcommunity.com/profiles/${id}`;
  if (provider === 'discord') return `https://discord.com/users/${encodeURIComponent(id)}`;
  if (provider === 'google') return null;
  if (provider === 'youtube' && id) return `https://www.youtube.com/channel/${encodeURIComponent(id)}`;
  if (provider === 'googleplay') return null;
  if (provider === 'chaster' && id) return `https://chaster.app/user/${encodeURIComponent(id)}`;
  if (provider === 'reddit' && id) return `https://www.reddit.com/user/${encodeURIComponent(id)}/`;
  if (provider === 'twitch') return username ? `https://www.twitch.tv/${encodeURIComponent(username)}` : 'https://www.twitch.tv/';
  if (provider === 'kick') return username ? `https://kick.com/${encodeURIComponent(username)}` : 'https://kick.com/';
  if (provider === 'xbox') return 'https://www.xbox.com/play';
  if (provider === 'epic') return 'https://www.epicgames.com/account/personal';
  if (provider === 'psn') return 'https://www.playstation.com/';
  if (provider === 'roblox' && id) return `https://www.roblox.com/users/${encodeURIComponent(id)}/profile`;
  if (provider === 'facebook' && id) return `https://www.facebook.com/${encodeURIComponent(id)}`;
  if (provider === 'gog') return 'https://www.gog.com/account';
  if (provider === 'x' && id) return username ? `https://x.com/${encodeURIComponent(username.replace(/^@+/, ''))}` : `https://x.com/i/user/${encodeURIComponent(id)}`;
  if (provider === 'github') return username ? `https://github.com/${encodeURIComponent(username)}` : 'https://github.com/settings/profile';
  if (provider === 'battlenet') return 'https://account.battle.net/';
  if (provider === 'osu') return id ? `https://osu.ppy.sh/users/${encodeURIComponent(id)}` : 'https://osu.ppy.sh/';
  if (provider === 'strava') return id ? `https://www.strava.com/athletes/${encodeURIComponent(id)}` : 'https://www.strava.com/dashboard';
  if (provider === 'bitbucket') return username ? `https://bitbucket.org/${encodeURIComponent(username)}/` : 'https://bitbucket.org/account/settings/';
  if (provider === 'patreon') return 'https://www.patreon.com/settings/profile';
  if (provider === 'tiktok') return 'https://www.tiktok.com/';
  if (provider === 'riot') return 'https://account.riotgames.com/';
  if (provider === 'gitlab') return username ? `https://gitlab.com/${encodeURIComponent(username)}` : 'https://gitlab.com/-/profile';
  if (provider === 'digitalocean') return 'https://cloud.digitalocean.com/account/profile';
  if (provider === 'heroku') return 'https://dashboard.heroku.com/account';
  if (provider === 'linkedin') return 'https://www.linkedin.com/in/me/';
  if (provider === 'entra') return 'https://myaccount.microsoft.com/';
  if (provider === 'slack') return 'https://app.slack.com/';
  if (provider === 'atlassian') return 'https://id.atlassian.com/manage-profile/profile-and-visibility';
  if (provider === 'stripe') return 'https://dashboard.stripe.com/settings/profile';
  if (provider === 'paypal') return 'https://www.paypal.com/myaccount/settings/';
  if (provider === 'coinbase') return 'https://www.coinbase.com/settings/profile';
  if (provider === 'pinterest') return username ? `https://www.pinterest.com/${encodeURIComponent(username)}/` : 'https://www.pinterest.com/settings/';
  if (provider === 'line') return 'https://account.line.biz/';
  if (provider === 'wechat') return 'https://www.wechat.com/';
  if (provider === 'apple') return 'https://account.apple.com/';
  if (provider === 'bsky') return username ? `https://bsky.app/profile/${encodeURIComponent(username.replace(/^@+/, ''))}` : 'https://bsky.app/';
  if (provider === 'e621' && id) return `https://e621.net/users/${encodeURIComponent(id)}`;
  if (provider === 'lovense') return 'https://www.lovense.com/';
  if (provider === 'pishock') return 'https://pishock.com/';
  return null;
}

function publicIdentityPayload(identity) {
  return {
    provider: identity.provider,
    provider_user_id: identity.provider_user_id,
    username: identity.username || null,
    avatar: identity.avatar || null,
    linked_at: identity.linked_at || null,
    profile_url: publicIdentityUrl(identity)
  };
}

function adultConnectionPayload(provider, row) {
  if (provider === 'e621') {
    if (!row.e621_username || row.e621_display_on_profile === false) return null;
    return publicIdentityPayload({
      provider,
      provider_user_id: row.e621_user_id || row.e621_username,
      username: row.e621_username,
      profile_url: row.e621_profile_url,
      linked_at: row.e621_linked_at
    });
  }
  if (provider === 'lovense') {
    if (!row.lovense_username || row.lovense_display_on_profile === false) return null;
    return publicIdentityPayload({
      provider,
      provider_user_id: row.lovense_username,
      username: row.lovense_username,
      profile_url: row.lovense_profile_url,
      linked_at: row.lovense_linked_at
    });
  }
  if (provider === 'pishock') {
    if (!row.pishock_username || row.pishock_display_on_profile === false) return null;
    return publicIdentityPayload({
      provider,
      provider_user_id: row.pishock_username,
      username: row.pishock_username,
      profile_url: row.pishock_profile_url,
      linked_at: row.pishock_linked_at
    });
  }
  return null;
}

async function loadPublicAdultConnectionsByAccountIds(accountIds) {
  const ids = [...new Set((accountIds || []).filter(Boolean))];
  const empty = new Map(ids.map(id => [id, []]));
  if (!ids.length || !dbConnected) return empty;
  try {
    const result = await pool.query(
      `SELECT steam_id,
              e621_username, e621_user_id, e621_profile_url, e621_linked_at, e621_display_on_profile,
              lovense_username, lovense_profile_url, lovense_linked_at, lovense_display_on_profile,
              pishock_username, pishock_profile_url, pishock_linked_at, pishock_display_on_profile
       FROM players
       WHERE steam_id = ANY($1::text[])`,
      [ids]
    );
    result.rows.forEach(row => {
      const bucket = empty.get(row.steam_id);
      if (!bucket) return;
      ['e621', 'lovense', 'pishock'].forEach(provider => {
        const payload = adultConnectionPayload(provider, row);
        if (payload) bucket.push(payload);
      });
    });
    return empty;
  } catch (err) {
    console.warn('Public adult connections skipped:', err.message);
    return empty;
  }
}

async function loadPublicIdentitiesByAccountIds(accountIds, includeAdultConnections = false) {
  const ids = [...new Set((accountIds || []).filter(Boolean))];
  if (!ids.length || !dbConnected) return new Map();
  try {
    const result = await pool.query(
      `SELECT account_id, provider, provider_user_id, username, avatar, display_on_profile, metadata, linked_at, last_login_at
       FROM auth_identities
       WHERE account_id = ANY($1::text[])
         AND provider <> 'local'
         AND (display_on_profile = true OR provider = 'google')
       ORDER BY provider = 'steam' DESC, provider ASC, last_login_at DESC`,
      [ids]
    );
    const identityRows = includeAdultConnections
      ? result.rows
      : result.rows.filter(row => !ADULT_AUTH_PROVIDER_NAMES.has(row.provider));
    const byAccount = new Map(ids.map(id => [id, []]));
    identityRows.forEach(row => {
      const bucket = byAccount.get(row.account_id);
      if (bucket) bucket.push(...publicIdentityPayloads(row));
    });
    if (includeAdultConnections) {
      const adultByAccount = await loadPublicAdultConnectionsByAccountIds(ids);
      adultByAccount.forEach((connections, accountId) => {
        const bucket = byAccount.get(accountId);
        if (bucket && connections.length) bucket.push(...connections);
      });
    }
    return byAccount;
  } catch (err) {
    console.warn('Public identities skipped:', err.message);
    return new Map(ids.map(id => [id, []]));
  }
}

async function resolvePublicPlayerIdByUsername(rawUsername, client = pool) {
  const username = cleanPublicUsername(rawUsername);
  if (!username) {
    const err = new Error('Username must be 2-80 letters, numbers, spaces, dots, dashes, or underscores');
    err.statusCode = 400;
    throw err;
  }
  const loginCandidate = cleanLoginUsername(username);
  const loginNormalized = normalizeLoginUsername(loginCandidate || username);
  const vanitySlug = cleanVanitySlug(username, { allowEmpty: true });
  const displayNormalized = username.toLowerCase();
  const result = await client.query(
    `SELECT steam_id, username, login_username, vanity_slug,
            CASE
              WHEN vanity_slug = $3 THEN 0
              WHEN login_username_normalized = $1 THEN 1
              ELSE 2
            END AS match_priority
     FROM players
     WHERE hide_from_leaderboard = false
       AND deleted_at IS NULL
       AND (
         vanity_slug = $3
         OR
         login_username_normalized = $1
         OR lower(username) = $2
       )
     ORDER BY match_priority ASC, last_login_at DESC NULLS LAST, created_at DESC NULLS LAST
     LIMIT 3`,
    [loginNormalized, displayNormalized, vanitySlug || null]
  );
  if (result.rows.length === 0) {
    const err = new Error('Profile not found');
    err.statusCode = 404;
    throw err;
  }

  const best = result.rows[0];
  const bestPriority = Number(best.match_priority) || 0;
  const samePriorityMatches = result.rows.filter(row => Number(row.match_priority) === bestPriority);
  if (bestPriority > 0 && samePriorityMatches.length > 1) {
    const err = new Error('That display name is shared. Choose the player by UID from the recipient list.');
    err.statusCode = 409;
    throw err;
  }
  return best.steam_id;
}

async function resolvePublicPlayerIdByUid(rawUid, client = pool) {
  const normalizedUid = String(rawUid ?? '').trim();
  const uid = Number(normalizedUid);
  if (!/^\d{1,15}$/.test(normalizedUid) || !Number.isSafeInteger(uid) || uid < 1) {
    const err = new Error('Invalid UID');
    err.statusCode = 400;
    throw err;
  }
  const result = await client.query(
    `SELECT steam_id
     FROM players
     WHERE uid = $1
       AND deleted_at IS NULL
     LIMIT 1`,
    [uid]
  );
  if (result.rows.length === 0) {
    const err = new Error('Profile not found');
    err.statusCode = 404;
    throw err;
  }
  return result.rows[0].steam_id;
}

function setPublicCache(res, seconds = 60) {
  res.setHeader('Cache-Control', `public, max-age=${seconds}, stale-while-revalidate=${seconds * 4}`);
}

function setNoStore(res) {
  res.setHeader('Cache-Control', 'no-store');
}

function getCachedValue(key) {
  const cached = publicCache.get(key);
  if (!cached || Date.now() > cached.expiresAt) {
    publicCache.delete(key);
    return null;
  }
  return cached.value;
}

function setCachedValue(key, value, ttlMs) {
  publicCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

function invalidatePublicEconomyCache() {
  for (const key of publicCache.keys()) {
    if (key.startsWith('leaderboard:') || key === 'global-stats') publicCache.delete(key);
  }
}

function normalizeEmoteName(name) {
  return String(name || '')
    .trim()
    .replace(/^:+|:+$/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

function isB1InventoryItem(asset, desc, classId) {
  if (String(asset?.classid || '') === String(classId || '')) return true;
  const text = `${desc?.name || ''} ${desc?.market_name || ''} ${desc?.market_hash_name || ''}`.toLowerCase();
  return text.includes(':b1:') || normalizeEmoteName(text).split('_').includes('b1');
}

function parseSteamInventoryAmount(value) {
  const cleaned = String(value ?? '').replace(/[^\d]/g, '');
  const parsed = parseInt(cleaned, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function steamAssetAmount(asset, desc) {
  return parseSteamInventoryAmount(asset?.amount)
    ?? parseSteamInventoryAmount(asset?.quantity)
    ?? parseSteamInventoryAmount(asset?.count)
    ?? parseSteamInventoryAmount(asset?.stack_count)
    ?? parseSteamInventoryAmount(desc?.amount)
    ?? parseSteamInventoryAmount(desc?.quantity)
    ?? parseSteamInventoryAmount(desc?.count)
    ?? 1;
}

function steamAssetDedupeKey(source, asset, assetIndex) {
  const assetId = asset?.assetid || asset?.id;
  if (assetId) return `${source.appId}:${source.contextId}:asset:${assetId}`;
  const classId = asset?.classid || 'unknown';
  const instanceId = asset?.instanceid || '0';
  return `${source.appId}:${source.contextId}:row:${assetIndex}:${classId}:${instanceId}`;
}

function mapSteamDescriptions(descriptions) {
  const descriptionsMap = new Map();
  if (!Array.isArray(descriptions)) return descriptionsMap;
  for (const desc of descriptions) {
    descriptionsMap.set(String(desc.classid), desc);
    descriptionsMap.set(`${desc.classid}_${desc.instanceid || '0'}`, desc);
  }
  return descriptionsMap;
}

function steamDescriptionForAsset(descriptionsMap, asset) {
  return descriptionsMap.get(`${asset?.classid}_${asset?.instanceid || '0'}`)
    || descriptionsMap.get(String(asset?.classid));
}

function steamEconomyImageUrl(iconUrl) {
  const value = String(iconUrl || '').trim();
  if (!value) return '';
  if (/^https:\/\/(?:community\.steamstatic\.com|community\.cloudflare\.steamstatic\.com|cdn\.cloudflare\.steamstatic\.com|steamcommunity-a\.akamaihd\.net)\//i.test(value)) {
    return value.slice(0, 300);
  }
  if (!/^[a-zA-Z0-9/_\-.]+$/.test(value)) return '';
  return `https://community.cloudflare.steamstatic.com/economy/image/${value}`.slice(0, 300);
}

function steamEmoteFallbackUrl(emoteName) {
  const clean = normalizeEmoteName(emoteName);
  return clean ? `https://community.steamstatic.com/economy/emoticon/:${clean}:` : '';
}

function steamEmoteIconUrl(desc, emoteName) {
  return steamEconomyImageUrl(desc?.icon_url || desc?.icon_url_large) || steamEmoteFallbackUrl(emoteName);
}

function chatProviderImageUrl(value, provider = 'steam') {
  if (provider === 'steam') return steamEconomyImageUrl(value);
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'https:') return '';
    const hostname = url.hostname.toLowerCase();
    const allowed = provider === 'twitch'
      ? hostname === 'static-cdn.jtvnw.net' || hostname.endsWith('.jtvnw.net')
      : provider === 'kick'
        ? hostname === 'kick.com' || hostname.endsWith('.kick.com') || hostname.endsWith('.kickcdn.com')
        : false;
    return allowed ? url.toString().slice(0, 500) : '';
  } catch (err) {
    return '';
  }
}

function steamDescriptionIsEmoticon(desc = {}) {
  const tags = Array.isArray(desc.tags) ? desc.tags : [];
  const itemClass = tags.find(tag => String(tag.category || '').toLowerCase() === 'item_class');
  const itemClassName = String(itemClass?.internal_name || itemClass?.localized_tag_name || '').toLowerCase();
  if (itemClassName.includes('item_class_4') || itemClassName === 'emoticon') return true;
  if (itemClassName && !itemClassName.includes('item_class_4')) return false;
  const fields = [
    desc.type,
    desc.name,
    desc.market_name,
    desc.market_hash_name,
    desc.name_color,
    desc.icon_url,
    desc.icon_url_large
  ].map(value => String(value || '').toLowerCase());
  if (String(desc.type || '').toLowerCase().includes('emoticon')) return true;
  if (fields.some(value => value.includes('/emoticon/'))) return true;
  const actions = Array.isArray(desc.actions) ? desc.actions : [];
  if (actions.some(action => /:[a-z0-9_]{1,40}:/i.test(`${action?.name || ''} ${action?.link || ''}`))) return true;
  const ownerDescriptions = Array.isArray(desc.owner_descriptions) ? desc.owner_descriptions : [];
  if (ownerDescriptions.some(entry => /:[a-z0-9_]{1,40}:/i.test(String(entry?.value || entry || '')))) return true;
  return tags.some(tag => {
    const text = `${tag.category || ''} ${tag.internal_name || ''} ${tag.localized_category_name || ''} ${tag.localized_tag_name || ''}`.toLowerCase();
    return text.includes('emoticon') || text.includes('emote') || text.includes('communityitem_class_4');
  });
}

function steamEmoteNameFromDescription(desc = {}, classId = '') {
  const candidates = [desc.name, desc.market_hash_name, desc.market_name].map(value => String(value || ''));
  for (const candidate of candidates) {
    const match = candidate.match(/:([a-zA-Z0-9_]{1,40}):/);
    if (match) return match[1];
  }
  const actionText = [
    ...(Array.isArray(desc.actions) ? desc.actions.map(action => `${action?.name || ''} ${action?.link || ''}`) : []),
    ...(Array.isArray(desc.owner_descriptions) ? desc.owner_descriptions.map(entry => String(entry?.value || entry || '')) : []),
    desc.icon_url,
    desc.icon_url_large
  ].join(' ');
  const urlMatch = actionText.match(/\/emoticon\/:?([a-zA-Z0-9_]{1,40}):?/i);
  if (urlMatch) return urlMatch[1];
  for (const candidate of candidates) {
    const labelMatch = candidate.match(/(?:emoticon|emote)\s*:?\s*([a-zA-Z0-9_]{1,40})/i);
    if (labelMatch && !/^steam$/i.test(labelMatch[1])) return labelMatch[1];
  }
  return `emote_${classId}`;
}

function publicSteamEmotePayload(row = {}) {
  const name = normalizeEmoteName(row.emote_name || row.name);
  if (!name) return null;
  const count = Math.max(0, parseInt(row.count, 10) || 0);
  return {
    name,
    code: String(row.code || (name === 'b1' ? ':B1:' : `:${name}:`)).slice(0, 80),
    count,
    iconUrl: steamEconomyImageUrl(row.icon_url || row.iconUrl) || (name === 'b1' ? B1_EMOTE_ICON_URL : steamEmoteFallbackUrl(name)),
    marketHashName: String(row.market_hash_name || row.marketHashName || '').slice(0, 160),
    displayName: String(row.displayName || row.market_hash_name || row.marketHashName || row.code || `:${name}:`).slice(0, 160),
    default: false,
    provider: 'steam',
    source: String(row.source || 'inventory').slice(0, 40),
    entitlement: String(row.entitlement || 'inventory').slice(0, 40)
  };
}

function googleProfileConnectionSource(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  const source = metadata.profileConnections;
  return source && typeof source === 'object' && !Array.isArray(source) ? source : {};
}

function normalizeGoogleProfileConnections(metadata) {
  const source = googleProfileConnectionSource(metadata);
  return Object.fromEntries(GOOGLE_PROFILE_CONNECTION_SERVICES.map(service => {
    const raw = source[service] && typeof source[service] === 'object' && !Array.isArray(source[service])
      ? source[service]
      : {};
    const providerUserId = String(raw.providerUserId || raw.provider_user_id || '').trim().slice(0, 180);
    const username = String(raw.username || '').trim().slice(0, 180);
    const status = ['ready', 'stale', 'not_found', 'unavailable'].includes(raw.status) ? raw.status : 'unavailable';
    const hasLevel = raw.level !== null && raw.level !== undefined && raw.level !== '' && Number.isFinite(Number(raw.level));
    return [service, {
      service,
      available: raw.available === true && Boolean(providerUserId),
      status,
      providerUserId: providerUserId || null,
      username: username || null,
      avatar: sanitizeProfileUrl(raw.avatar || ''),
      profileUrl: service === 'youtube' ? sanitizeProfileUrl(raw.profileUrl || raw.profile_url || '') : null,
      level: hasLevel ? Math.max(0, Math.floor(Number(raw.level))) : null,
      checkedAt: String(raw.checkedAt || '').slice(0, 80) || null,
      displayOnProfile: raw.displayOnProfile !== false
    }];
  }));
}

function mergeGoogleIdentityMetadata(existingMetadata, incomingMetadata) {
  const existing = existingMetadata && typeof existingMetadata === 'object' && !Array.isArray(existingMetadata)
    ? existingMetadata
    : {};
  const incoming = incomingMetadata && typeof incomingMetadata === 'object' && !Array.isArray(incomingMetadata)
    ? incomingMetadata
    : {};
  const existingSource = googleProfileConnectionSource(existing);
  const incomingSource = googleProfileConnectionSource(incoming);
  const previousProfiles = normalizeGoogleProfileConnections(existing);
  const nextProfiles = {};

  GOOGLE_PROFILE_CONNECTION_SERVICES.forEach(service => {
    const previous = previousProfiles[service];
    if (!incomingSource[service]) {
      nextProfiles[service] = previous;
      return;
    }
    const next = normalizeGoogleProfileConnections({ profileConnections: { [service]: incomingSource[service] } })[service];
    if (next.available) {
      nextProfiles[service] = {
        ...next,
        displayOnProfile: typeof existingSource[service]?.displayOnProfile === 'boolean'
          ? previous.displayOnProfile
          : true
      };
      return;
    }
    if (next.status === 'not_found' || !previous.available) {
      nextProfiles[service] = { ...next, displayOnProfile: false };
      return;
    }
    nextProfiles[service] = {
      ...previous,
      status: 'stale',
      checkedAt: next.checkedAt || previous.checkedAt
    };
  });

  return {
    ...existing,
    ...incoming,
    profileConnections: nextProfiles
  };
}

function publicGoogleProfilePayloads(identity) {
  const profiles = normalizeGoogleProfileConnections(identity?.metadata);
  return GOOGLE_PROFILE_CONNECTION_SERVICES.flatMap(service => {
    const profile = profiles[service];
    if (!profile.available || profile.displayOnProfile === false) return [];
    return [publicIdentityPayload({
      provider: service,
      provider_user_id: profile.providerUserId,
      username: profile.username,
      avatar: profile.avatar,
      profile_url: profile.profileUrl,
      linked_at: identity.linked_at
    })];
  });
}

function publicIdentityPayloads(identity) {
  if (identity?.provider === 'google') return publicGoogleProfilePayloads(identity);
  if (identity?.provider === 'local' || identity?.display_on_profile === false) return [];
  return [publicIdentityPayload(identity)];
}

function steamConnectionChatEmotePayload(name) {
  const clean = normalizeEmoteName(name);
  if (!clean || !STEAM_CONNECTION_CHAT_EMOTE_NAME_SET.has(clean)) return null;
  return {
    name: clean,
    code: `:${clean}:`,
    count: 1,
    iconUrl: steamEmoteFallbackUrl(clean),
    marketHashName: `Steam standard :${clean}:`,
    displayName: `:${clean}:`,
    default: false,
    provider: 'steam',
    source: 'steam-standard',
    entitlement: 'steam_connection'
  };
}

function steamConnectionChatEmotes() {
  return STEAM_CONNECTION_CHAT_EMOTE_NAMES.map(steamConnectionChatEmotePayload).filter(Boolean);
}

function publicProviderChatEmotePayload(row = {}) {
  const provider = String(row.provider || '').toLowerCase();
  if (!CHAT_EMOTE_PROVIDERS.has(provider)) return null;
  if (provider === 'steam') return publicSteamEmotePayload(row);
  const name = normalizeEmoteName(row.name || row.emote_name);
  const iconUrl = chatProviderImageUrl(row.iconUrl || row.icon_url, provider);
  if (!name || !iconUrl) return null;
  return {
    name,
    code: String(row.code || `:${name}:`).slice(0, 80),
    count: Math.max(1, parseInt(row.count, 10) || 1),
    iconUrl,
    marketHashName: String(row.marketHashName || row.market_hash_name || '').slice(0, 160),
    displayName: String(row.displayName || row.display_name || row.code || name).slice(0, 160),
    provider,
    providerEmoteId: String(row.providerEmoteId || row.provider_emote_id || '').slice(0, 160),
    source: String(row.source || 'subscription').slice(0, 40),
    entitlement: String(row.entitlement || 'subscription').slice(0, 40),
    default: false
  };
}

function chatEmoteProviderSummary({ steamLinked = false, steamOwnedCount = 0, steamAvailableCount = 0, syncError = '', twitch = {}, kick = {} } = {}) {
  return {
    contractVersion: 2,
    providers: [
      {
        id: 'steam',
        state: steamLinked ? (syncError ? 'degraded' : 'ready') : 'needs_link',
        entitlement: 'connection_and_public_inventory',
        ownedCount: Math.max(0, Number(steamOwnedCount) || 0),
        availableCount: Math.max(0, Number(steamAvailableCount) || 0),
        error: syncError || null
      },
      {
        id: 'twitch',
        state: twitch.state || 'needs_link',
        entitlement: 'subscription',
        ownedCount: Math.max(0, Number(twitch.ownedCount) || 0),
        availableCount: Math.max(0, Number(twitch.availableCount) || 0),
        error: twitch.error || null
      },
      {
        id: 'kick',
        state: kick.state || 'needs_link',
        entitlement: 'subscription',
        ownedCount: Math.max(0, Number(kick.ownedCount) || 0),
        availableCount: Math.max(0, Number(kick.availableCount) || 0),
        error: kick.error || null
      }
    ]
  };
}

function mergeChatEmotes(...groups) {
  const merged = new Map();
  for (const group of groups) {
    for (const emote of group || []) {
      const payload = publicProviderChatEmotePayload(emote);
      if (!payload) continue;
      const existing = merged.get(payload.name);
      if (existing && existing.source !== 'steam-standard' && payload.source === 'steam-standard') continue;
      merged.set(payload.name, payload);
    }
  }
  return Array.from(merged.values()).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }));
}

function b1MultiplierFromCount(count) {
  const total = Math.max(parseInt(count, 10) || 0, 0);
  return 1 + total * B1_BONUS_PER_EMOTE;
}

function bonusPercentFromMultiplier(multiplier) {
  return Math.round((Math.max(Number(multiplier) || 1, 1) - 1) * 10000) / 100;
}

function b1BonusPercentFromMultiplier(multiplier) {
  return bonusPercentFromMultiplier(multiplier);
}

function sarLevelFromStatsPayload(payload) {
  const stats = payload && typeof payload === 'object' && payload.stats && typeof payload.stats === 'object'
    ? payload.stats
    : payload;
  const entry = stats?.AccountLevelNew ?? stats?.AccountLevel;
  const rawLevel = entry && typeof entry === 'object' ? entry.value : entry;
  const numericLevel = Number(rawLevel);
  if (!Number.isFinite(numericLevel) || numericLevel < 0) {
    throw new Error('Super Animal Royale stats did not include a valid account level');
  }

  // royale.pet exposes SAR's zero-based AccountLevelNew value. Its public site
  // presents that value as a one-based account level.
  return Math.floor(numericLevel) + 1;
}

function sarLevelMultiplier(level, bonusPerLevel = 0.0001, maximumBonus = 1) {
  const safeLevel = Math.max(0, Math.floor(Number(level) || 0));
  const safeRate = Math.max(0, Number(bonusPerLevel) || 0);
  const safeMaximum = Math.max(0, Number(maximumBonus) || 0);
  return 1 + Math.min(safeLevel * safeRate, safeMaximum);
}

function applyB1BonusAmount(amount, b1Bonus, extraMultiplier = 1) {
  const baseAmount = Math.max(Number(amount) || 0, 0);
  const multiplier = Math.max(Number(extraMultiplier) || 1, 0) * Math.max(Number(b1Bonus?.multiplier) || 1, 1);
  return Math.round(baseAmount * multiplier * 10000) / 10000;
}

function getRequestAuthToken(req, options = {}) {
  const headerNames = Array.isArray(options.headerNames) ? options.headerNames : [];
  for (const headerName of headerNames) {
    const value = firstHeaderValue(req?.headers?.[headerName]).trim();
    if (value) return value;
  }
  const authorization = firstHeaderValue(req?.headers?.authorization);
  const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (bearer) return bearer;
  const cookieName = options.cookieName === undefined ? SESSION_TOKEN_COOKIE : options.cookieName;
  const cookieToken = cookieName ? readCookie(req, cookieName) : null;
  if (cookieToken) return cookieToken;
  if (options.allowQuery === true) {
    const queryNames = Array.isArray(options.queryNames) && options.queryNames.length ? options.queryNames : ['token'];
    for (const queryName of queryNames) {
      const value = firstQueryValue(req?.query?.[queryName]);
      if (value) return String(value).trim();
    }
  }
  return '';
}

function getBearerToken(req) {
  return getRequestAuthToken(req);
}

async function requireUser(req, res, next) {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const token = getBearerToken(req);
  if (!token) return res.status(401).json({ error: 'No token' });
  const steamId = await getUserFromToken(token, req);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  req.token = token;
  req.steamId = steamId;
  next();
}

async function requireAdultAccess(req, res, next) {
  if (!req.steamId) return res.status(401).json({ error: 'Sign in before using adult integrations' });
  if (!await requestHasAdultAccess(req, req.steamId, pool, req.token)) {
    return res.status(403).json({ error: 'Fresh 18+ session verification is required for this integration' });
  }
  next();
}

async function fetchJsonWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchTextWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)',
        ...(options.headers || {})
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJsonRequestWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)',
        ...(options.headers || {})
      }
    });
    const text = await res.text();
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      error.status = res.status;
      error.body = text.slice(0, 500);
      throw error;
    }
    return text ? JSON.parse(text) : {};
  } finally {
    clearTimeout(timeout);
  }
}

function rateLimit(key, windowMs = 1000, maxRequests = 5) {
  const now = Date.now();
  const record = rateLimits.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > record.resetAt) {
    record.count = 1;
    record.resetAt = now + windowMs;
  } else {
    record.count++;
  }
  rateLimits.set(key, record);
  return record.count <= maxRequests;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, record] of rateLimits) {
    if (now > record.resetAt) {
      rateLimits.delete(key);
    }
  }
}, 60000);

async function getUserFromToken(token, req = null) {
  if (!dbConnected) return null;
  try {
    await ensureAuthSchemaReady();
    const metadata = sessionMetadataFromRequest(req);
    const result = await pool.query(
      `WITH updated_session AS (
         UPDATE web_sessions
         SET last_seen_at = NOW(),
             expires_at = GREATEST(COALESCE(expires_at, NOW()), NOW() + ($2::int * INTERVAL '1 day')),
             ip_address = COALESCE($3, ip_address),
             user_agent = COALESCE($4, user_agent),
             browser_name = COALESCE($5, browser_name),
             device_name = COALESCE($6, device_name)
         WHERE token = $1
           AND COALESCE(expires_at, created_at + ($2::int * INTERVAL '1 day')) > NOW()
         RETURNING steam_id
       )
       SELECT updated_session.steam_id
       FROM updated_session
       JOIN players p ON p.steam_id = updated_session.steam_id
       WHERE p.deleted_at IS NULL
       LIMIT 1`,
      [
        token,
        SESSION_TTL_DAYS,
        metadata.ipAddress,
        metadata.userAgent,
        metadata.browserName,
        metadata.deviceName
      ]
    );
    return result.rows[0]?.steam_id;
  } catch (err) {
    return null;
  }
}

async function getB1ClassId() {
  if (Date.now() < b1ClassIdCache.expiresAt) return b1ClassIdCache.value;
  try {
    const result = await pool.query('SELECT value FROM app_config WHERE key = $1', ['b1_classid']);
    if (result.rows.length > 0) {
      b1ClassIdCache = { value: result.rows[0].value, expiresAt: Date.now() + 5 * 60 * 1000 };
      return b1ClassIdCache.value;
    }
    b1ClassIdCache = { value: B1_CLASSID_FALLBACK, expiresAt: Date.now() + 5 * 60 * 1000 };
    return b1ClassIdCache.value;
  } catch (err) {
    return b1ClassIdCache.value || B1_CLASSID_FALLBACK;
  }
}

async function fetchUserInventory(steamId, startAssetId = null, appId = '753', contextId = '6') {
  const params = new URLSearchParams({ l: 'english', count: '2000' });
  if (startAssetId) params.set('start_assetid', startAssetId);
  const url = `https://steamcommunity.com/inventory/${steamId}/${appId}/${contextId}/?${params.toString()}`;
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)' }
      });
      if (response.status === 429 && attempt < 3) {
        const retryAfter = Math.max(1, Number(response.headers.get('retry-after')) || attempt + 1);
        await new Promise(resolve => setTimeout(resolve, retryAfter * 1000));
        continue;
      }
      if (!response.ok) throw new Error(`Steam inventory HTTP ${response.status}`);
      const payload = await response.json();
      if (payload?.success !== 1 && payload?.success !== true) throw new Error('Steam inventory response was unsuccessful');
      return payload;
    } catch (err) {
      lastError = err;
      if (attempt < 3) {
        await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
        continue;
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError || new Error('Steam inventory rate limit did not clear');
}

async function getDetailedSteamEmotesFromInventory(steamId, retryCount = 0) {
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 1000;
  
  const B1_CLASSID = await getB1ClassId();
  const emotesMap = new Map();
  const seenAssets = new Set();

  for (const source of STEAM_EMOTE_INVENTORIES) {
    let startAssetId = null;
    let more = true;
    let pages = 0;
    
    while (more && pages < 25) {
      try {
        pages++;
        const data = await fetchUserInventory(steamId, startAssetId, source.appId, source.contextId);
        
        if (!data.assets || !data.assets.length) {
          break;
        }
        
        const descriptionsMap = mapSteamDescriptions(data.descriptions);
        
        for (const [assetIndex, asset] of data.assets.entries()) {
          const classId = asset.classid;
          const desc = steamDescriptionForAsset(descriptionsMap, asset);
          const isB1 = isB1InventoryItem(asset, desc, B1_CLASSID);
          const isEmoticon = desc && steamDescriptionIsEmoticon(desc);
          if (!isB1 && !isEmoticon) continue;

          const assetKey = steamAssetDedupeKey(source, asset, `${pages}:${assetIndex}`);
          if (seenAssets.has(assetKey)) continue;
          seenAssets.add(assetKey);

          const emoteName = isB1 ? 'b1' : steamEmoteNameFromDescription(desc, classId);
          const cleanName = normalizeEmoteName(emoteName);
          if (!cleanName) continue;
          const amount = steamAssetAmount(asset, desc);
          const existing = emotesMap.get(cleanName) || {
            emote_name: cleanName,
            count: 0,
            icon_url: '',
            market_hash_name: ''
          };
          existing.count += amount;
          existing.icon_url = existing.icon_url || steamEmoteIconUrl(desc, cleanName);
          existing.market_hash_name = existing.market_hash_name || String(desc?.market_hash_name || desc?.market_name || desc?.name || `:${cleanName}:`).slice(0, 160);
          emotesMap.set(cleanName, existing);
        }
        
        more = data.more_items === 1 || data.more_items === true || data.more_items === '1';
        startAssetId = more ? data.last_assetid : null;
        if (more) await new Promise(resolve => setTimeout(resolve, 300));
        
      } catch (err) {
        if (retryCount < MAX_RETRIES) {
          await new Promise(r => setTimeout(r, RETRY_DELAY));
          return getDetailedSteamEmotesFromInventory(steamId, retryCount + 1);
        }
        throw err;
      }
    }
  }
  
  return emotesMap;
}

async function getAllEmotesFromInventory(steamId, retryCount = 0) {
  const detailed = await getDetailedSteamEmotesFromInventory(steamId, retryCount);
  return new Map(Array.from(detailed.entries()).map(([name, entry]) => [name, entry.count]));
}

async function countB1Emote(steamId, retryCount = 0) {
  const B1_CLASSID = await getB1ClassId();
  let totalCount = 0;
  const seenAssets = new Set();

  for (const source of STEAM_EMOTE_INVENTORIES) {
    let startAssetId = null;
    let more = true;
    let pages = 0;
    
    while (more && pages < 25) {
      try {
        pages++;
        const data = await fetchUserInventory(steamId, startAssetId, source.appId, source.contextId);
        if (!data.assets || !data.assets.length) {
          break;
        }

        const descriptionsMap = mapSteamDescriptions(data.descriptions);
        
        let pageCount = 0;
        for (const [assetIndex, asset] of data.assets.entries()) {
          const assetKey = steamAssetDedupeKey(source, asset, `${pages}:${assetIndex}`);
          const desc = steamDescriptionForAsset(descriptionsMap, asset);
          if (isB1InventoryItem(asset, desc, B1_CLASSID) && !seenAssets.has(assetKey)) {
            seenAssets.add(assetKey);
            const amount = steamAssetAmount(asset, desc);
            pageCount += amount;
          }
        }
        
        totalCount += pageCount;
        
        more = data.more_items === 1 || data.more_items === true || data.more_items === '1';
        startAssetId = more ? data.last_assetid : null;
        if (more) await new Promise(resolve => setTimeout(resolve, 300));
      } catch (err) {
        if (retryCount < 3) {
          await new Promise(r => setTimeout(r, 1000));
          return countB1Emote(steamId, retryCount + 1);
        }
        throw err;
      }
    }
  }
  
  return totalCount;
}

function clearB1CacheFor(accountId, steamInventoryId = accountId) {
  [accountId, steamInventoryId].filter(Boolean).forEach(id => publicCache.delete(`b1count:${id}`));
}

async function readStoredB1Count(accountId, client = pool) {
  if (!dbConnected || !accountId) return 0;
  try {
    const result = await client.query(
      `SELECT b1_count, synced_at AS b1_last_synced
       FROM b1_inventory_cache
       WHERE account_id = $1 OR steam_inventory_id = $1
       UNION ALL
       SELECT b1_count, b1_last_synced
       FROM players
       WHERE steam_id = $1
          OR steam_id IN (
            SELECT account_id
            FROM auth_identities
            WHERE provider = 'steam' AND provider_user_id = $1
          )
       ORDER BY b1_last_synced DESC NULLS LAST
       LIMIT 1`,
      [accountId]
    );
    return Math.max(0, parseInt(result.rows[0]?.b1_count, 10) || 0);
  } catch (err) {
    const result = await client.query('SELECT COALESCE(b1_count, 0) AS b1_count FROM players WHERE steam_id = $1', [accountId]);
    return Math.max(0, parseInt(result.rows[0]?.b1_count, 10) || 0);
  }
}

async function persistB1CountForSteamInventory(accountId, steamInventoryId, count, client = pool) {
  if (!dbConnected || !accountId || !isValidSteamId(steamInventoryId)) return;
  const safeCount = Math.max(0, parseInt(count, 10) || 0);
  await client.query(
    `INSERT INTO b1_inventory_cache (steam_inventory_id, account_id, b1_count, synced_at, sync_status, updated_at)
     VALUES ($1, $2, $3, NOW(), 'success', NOW())
     ON CONFLICT (steam_inventory_id) DO UPDATE
       SET account_id = COALESCE(EXCLUDED.account_id, b1_inventory_cache.account_id),
           b1_count = EXCLUDED.b1_count,
           synced_at = EXCLUDED.synced_at,
           sync_status = 'success',
           updated_at = NOW()`,
    [steamInventoryId, accountId, safeCount]
  );
  await client.query(
    `UPDATE players
     SET b1_count = $1, b1_last_synced = NOW(), b1_sync_status = 'success'
     WHERE steam_id = $2
        OR steam_id IN (
          SELECT account_id
          FROM auth_identities
          WHERE provider = 'steam' AND provider_user_id = $3
        )`,
    [safeCount, accountId, steamInventoryId]
  );
  clearB1CacheFor(accountId, steamInventoryId);
  invalidatePublicEconomyCache();
}

async function refreshAllEmotes(accountId, steamInventoryId = accountId) {
  if (!dbConnected) return null;
  if (!isValidSteamId(steamInventoryId)) return null;
  await Promise.all([
    pool.query(`UPDATE players SET b1_sync_status = 'pending' WHERE steam_id = $1`, [accountId]),
    pool.query(
      `INSERT INTO b1_inventory_cache (steam_inventory_id, account_id, sync_status, updated_at)
       VALUES ($1, $2, 'pending', NOW())
       ON CONFLICT (steam_inventory_id) DO UPDATE
       SET account_id = COALESCE(EXCLUDED.account_id, b1_inventory_cache.account_id),
           sync_status = 'pending',
           updated_at = NOW()`,
      [steamInventoryId, accountId]
    )
  ]).catch(err => {
    console.error(`Steam emote pending status failed for ${steamInventoryId}:`, err.message || err);
  });
  try {
    const detailedEmotes = await getDetailedSteamEmotesFromInventory(steamInventoryId);
    const countMap = new Map(Array.from(detailedEmotes.entries()).map(([name, entry]) => [name, entry.count]));
    const b1Count = countMap.get('b1') ?? await countB1Emote(steamInventoryId);
    const cachedRows = await loadChatEmoteRows(accountId).catch(() => []);
    const onlyB1Synced = detailedEmotes.size === 1 && detailedEmotes.has('b1');
    if ((detailedEmotes.size === 0 || onlyB1Synced) && cachedRows.length > (onlyB1Synced ? 1 : 0)) {
      await persistB1CountForSteamInventory(accountId, steamInventoryId, b1Count);
      broadcastToUser(accountId, { type: 'emotes_update', ownedCount: cachedRows.length, retainedCache: true });
      return { emotesMap: countMap, detailedEmotes, b1Count, retainedCache: true };
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await persistB1CountForSteamInventory(accountId, steamInventoryId, b1Count, client);
      await client.query(
        `UPDATE b1_inventory_cache
         SET emotes = $2::jsonb, synced_at = NOW(), sync_status = 'success', updated_at = NOW()
         WHERE steam_inventory_id = $1`,
        [steamInventoryId, JSON.stringify(Object.fromEntries(countMap))]
      );
      await client.query('DELETE FROM player_emotes WHERE steam_id = $1', [accountId]);
      for (const [emoteName, emote] of detailedEmotes.entries()) {
        await client.query(
          `INSERT INTO player_emotes (steam_id, emote_name, count, icon_url, market_hash_name, updated_at)
           VALUES ($1, $2, $3, $4, $5, NOW())`,
          [accountId, emoteName, emote.count, emote.icon_url || '', emote.market_hash_name || '']
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(rollbackErr => {
        console.error(`Steam emote rollback failed for ${steamInventoryId}:`, rollbackErr.message || rollbackErr);
      });
      throw err;
    } finally {
      client.release();
    }
    broadcastToUser(accountId, { type: 'emotes_update', ownedCount: detailedEmotes.size, retainedCache: false });
    return { emotesMap: countMap, detailedEmotes, b1Count };
  } catch (err) {
    console.error(`Steam emote refresh failed for ${steamInventoryId}:`, err.message || err);
    await Promise.all([
      pool.query(`UPDATE players SET b1_sync_status = 'error' WHERE steam_id = $1`, [accountId]),
      pool.query(
        `UPDATE b1_inventory_cache SET sync_status = 'error', updated_at = NOW() WHERE steam_inventory_id = $1`,
        [steamInventoryId]
      )
    ]).catch(statusErr => {
      console.error(`Steam emote failure status update failed for ${steamInventoryId}:`, statusErr.message || statusErr);
    });
    return null;
  }
}

async function refreshB1Count(accountId, steamInventoryId = accountId) {
  if (!dbConnected) return;
  if (!isValidSteamId(steamInventoryId)) return 0;
  try {
    await pool.query('UPDATE players SET b1_sync_status = $1 WHERE steam_id = $2', ['pending', accountId]);
    const count = await countB1Emote(steamInventoryId);
    await persistB1CountForSteamInventory(accountId, steamInventoryId, count);
    broadcastToUser(accountId, { type: 'b1_update', steamId: accountId, b1_count: count, status: 'success' });
    return count;
  } catch (err) {
    await pool.query(
      'UPDATE players SET b1_sync_status = $1 WHERE steam_id = $2',
      ['error', accountId]
    ).catch(() => {});
    queueB1Retry(accountId, steamInventoryId);
    return readStoredB1Count(accountId);
  }
}

const b1RetryAttempts = new Map();
function queueB1Retry(accountId, steamInventoryId = accountId) {
  const attempt = (b1RetryAttempts.get(accountId) || 0) + 1;
  if (attempt > 3) {
    b1RetryAttempts.delete(accountId);
    return;
  }
  b1RetryAttempts.set(accountId, attempt);
  const delay = 15000 * (2 ** (attempt - 1));
  setTimeout(async () => {
    await refreshB1Count(accountId, steamInventoryId);
    if ((b1RetryAttempts.get(accountId) || 0) >= attempt) b1RetryAttempts.delete(accountId);
  }, delay).unref?.();
}

function broadcastToUser(steamId, message) {
  const ws = userConnections.get(steamId);
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

async function refreshB1CountLegacy(steamId) {
  if (!dbConnected) return;
  try {
    const count = await countB1Emote(steamId);
    await persistB1CountForSteamInventory(steamId, steamId, count);
    return count;
  } catch (err) {
    return readStoredB1Count(steamId);
  }
}

async function refreshStaleLeaderboardB1Batch(limit = 12) {
  if (!dbConnected) return;
  try {
    const stale = await pool.query(`
      SELECT p.steam_id AS account_id,
             COALESCE(
               CASE WHEN p.steam_id ~ '^[0-9]{17}$' THEN p.steam_id END,
               linked.provider_user_id
             ) AS steam_inventory_id
      FROM players p
      LEFT JOIN LATERAL (
        SELECT provider_user_id
        FROM auth_identities
        WHERE account_id = p.steam_id AND provider = 'steam'
        ORDER BY last_login_at DESC NULLS LAST, linked_at DESC NULLS LAST
        LIMIT 1
      ) linked ON true
      WHERE p.deleted_at IS NULL
        AND (p.b1_last_synced IS NULL OR p.b1_last_synced < NOW() - INTERVAL '4 hours')
        AND COALESCE(
          CASE WHEN p.steam_id ~ '^[0-9]{17}$' THEN p.steam_id END,
          linked.provider_user_id
        ) ~ '^[0-9]{17}$'
      ORDER BY p.b1_last_synced NULLS FIRST
      LIMIT $1
    `, [limit]);

    for (const row of stale.rows) {
      if (!rateLimit('steam-inventory-background', 60 * 1000, 18)) break;
      await refreshB1Count(row.account_id, row.steam_inventory_id);
      await refreshSarLevel(row.account_id, row.steam_inventory_id).catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  } catch (err) {
    console.warn('Background B1 refresh failed:', err.message);
  }
}

const sarLevelRefreshes = new Map();

function emptySarLevelPayload() {
  return {
    level: 0,
    syncedAt: null,
    status: 'pending',
    source: 'royale.pet'
  };
}

async function readStoredSarLevel(accountId, client = pool) {
  if (!dbConnected || !isValidPlayerId(accountId)) return emptySarLevelPayload();
  try {
    const result = await client.query(
      `SELECT sar_level, sar_level_synced_at, sar_level_sync_status, sar_level_source
       FROM players
       WHERE steam_id = $1
       LIMIT 1`,
      [accountId]
    );
    const row = result.rows[0] || {};
    return {
      level: Math.max(0, parseInt(row.sar_level, 10) || 0),
      syncedAt: row.sar_level_synced_at || null,
      status: row.sar_level_sync_status || 'pending',
      source: row.sar_level_source || 'royale.pet'
    };
  } catch (err) {
    return emptySarLevelPayload();
  }
}

async function fetchSarLevel(steamInventoryId) {
  if (!isValidSteamId(steamInventoryId)) throw new Error('A linked SteamID64 is required for SAR level sync');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${SAR_STATS_API_ORIGIN}/player/${encodeURIComponent(steamInventoryId)}/stats`, {
      headers: {
        accept: 'application/json',
        'user-agent': 'Chaster-Strike SAR level integration/1.0'
      },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`royale.pet returned HTTP ${response.status}`);
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > 1024 * 1024) throw new Error('royale.pet stats response was too large');
    return sarLevelFromStatsPayload(JSON.parse(text));
  } finally {
    clearTimeout(timeout);
  }
}

async function refreshSarLevel(accountId, steamInventoryId, options = {}) {
  if (!dbConnected || !isValidPlayerId(accountId) || !isValidSteamId(steamInventoryId)) {
    return { ...emptySarLevelPayload(), refreshed: false };
  }

  const stored = await readStoredSarLevel(accountId);
  const syncedAt = stored.syncedAt ? new Date(stored.syncedAt).getTime() : 0;
  if (!options.force && syncedAt && Number.isFinite(syncedAt) && Date.now() - syncedAt < SAR_LEVEL_CACHE_MS) {
    return { ...stored, refreshed: false, cached: true };
  }

  if (sarLevelRefreshes.has(accountId)) return sarLevelRefreshes.get(accountId);
  const refresh = (async () => {
    await pool.query(
      `UPDATE players
       SET sar_level_sync_status = 'pending'
       WHERE steam_id = $1`,
      [accountId]
    ).catch(() => {});
    try {
      const level = await fetchSarLevel(steamInventoryId);
      const result = await pool.query(
        `UPDATE players
         SET sar_level = $1,
             sar_level_synced_at = NOW(),
             sar_level_sync_status = 'success',
             sar_level_source = 'royale.pet'
         WHERE steam_id = $2
         RETURNING sar_level, sar_level_synced_at, sar_level_sync_status, sar_level_source`,
        [level, accountId]
      );
      const row = result.rows[0] || {};
      const payload = {
        level: Math.max(0, parseInt(row.sar_level, 10) || level),
        syncedAt: row.sar_level_synced_at || new Date().toISOString(),
        status: row.sar_level_sync_status || 'success',
        source: row.sar_level_source || 'royale.pet',
        refreshed: true
      };
      invalidatePublicEconomyCache();
      clearPublicProfileCache(accountId);
      const b1Count = await readStoredB1Count(accountId);
      const b1Multiplier = b1MultiplierFromCount(b1Count);
      const sarMultiplier = sarLevelMultiplier(
        payload.level,
        SAR_LEVEL_BONUS_PER_LEVEL_VALUE,
        SAR_LEVEL_BONUS_MAX_VALUE
      );
      broadcastToUser(accountId, {
        type: 'sar_level_update',
        sar_level: payload.level,
        sar_bonus_percent: bonusPercentFromMultiplier(sarMultiplier),
        coin_bonus_percent: bonusPercentFromMultiplier(b1Multiplier + sarMultiplier - 1),
        status: payload.status
      });
      return payload;
    } catch (err) {
      console.warn(`SAR level refresh failed for ${steamInventoryId}:`, err.message || err);
      await pool.query(
        `UPDATE players
         SET sar_level_sync_status = 'error'
         WHERE steam_id = $1`,
        [accountId]
      ).catch(() => {});
      return { ...stored, status: 'error', refreshed: false, error: err.message || 'SAR level refresh failed' };
    }
  })();
  sarLevelRefreshes.set(accountId, refresh);
  try {
    return await refresh;
  } finally {
    sarLevelRefreshes.delete(accountId);
  }
}

async function getB1BonusForSteamId(steamId, client = pool) {
  if (!dbConnected || !isValidPlayerId(steamId)) {
    return {
      count: 0,
      multiplier: 1,
      bonusPercent: 0,
      sarLevel: 0,
      sarMultiplier: 1,
      sarBonusPercent: 0,
      totalBonusPercent: 0
    };
  }
  const count = await readStoredB1Count(steamId, client);
  const sar = await readStoredSarLevel(steamId, client);
  const b1Multiplier = b1MultiplierFromCount(count);
  const sarMultiplier = sarLevelMultiplier(sar.level, SAR_LEVEL_BONUS_PER_LEVEL_VALUE, SAR_LEVEL_BONUS_MAX_VALUE);
  const multiplier = b1Multiplier + sarMultiplier - 1;
  return {
    count,
    multiplier,
    bonusPercent: b1BonusPercentFromMultiplier(b1Multiplier),
    sarLevel: sar.level,
    sarMultiplier,
    sarBonusPercent: bonusPercentFromMultiplier(sarMultiplier),
    totalBonusPercent: bonusPercentFromMultiplier(multiplier)
  };
}

function coinGainBonusFields(bonus = {}) {
  return {
    b1_count: Math.max(0, Number(bonus.count) || 0),
    b1_bonus_percent: Math.max(0, Number(bonus.bonusPercent) || 0),
    sar_level: Math.max(0, Number(bonus.sarLevel) || 0),
    sar_bonus_percent: Math.max(0, Number(bonus.sarBonusPercent) || 0),
    coin_bonus_percent: Math.max(0, Number(bonus.totalBonusPercent) || 0)
  };
}

function cleanItemId(value) {
  const itemId = String(value || '').trim().replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 80);
  return itemId || null;
}

function cleanAuctionId(value) {
  const id = String(value || '').trim();
  return /^[0-9a-fA-F-]{36}$/.test(id) ? id : null;
}

function isWebfishingItemId(itemId) {
  return String(itemId || '').startsWith(WEBFISHING_ITEM_PREFIX);
}

function cleanWebfishingKey(value, fallback = 'item') {
  const key = String(value || fallback)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 80);
  return key || fallback;
}

function webfishingTitle(value) {
  return String(value || '')
    .replace(/^webfishing:/, '')
    .replace(/[_:-]+/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase())
    .trim() || 'WEBFISHING Item';
}

function normalizeWebfishingCategory(value) {
  const raw = cleanWebfishingKey(value, 'cosmetic').replace(/^webfishing_/, '');
  if (['tool', 'tools', 'rod', 'bait', 'fish', 'collectible', 'repair'].includes(raw)) {
    if (raw === 'tools' || raw === 'rod') return 'tool';
    if (raw === 'repair') return 'tool';
    return raw;
  }
  return 'cosmetic';
}

function webfishingTypeForCategory(category) {
  return {
    cosmetic: 'webfishing_cosmetic',
    tool: 'webfishing_tool',
    bait: 'webfishing_bait',
    fish: 'webfishing_fish',
    collectible: 'webfishing_collectible'
  }[normalizeWebfishingCategory(category)] || 'webfishing_cosmetic';
}

function normalizeWebfishingRarity(value) {
  const rarity = webfishingTitle(value || 'Common').replace(/\s+/g, '');
  return WEBFISHING_RARITIES.has(rarity) ? rarity : 'Common';
}

function makeWebfishingItemId(category, key) {
  return `${WEBFISHING_ITEM_PREFIX}${normalizeWebfishingCategory(category)}:${cleanWebfishingKey(key)}`;
}

function webfishingVirtualItem(itemId) {
  if (!WEBFISHING_ITEMS_ENABLED) return null;
  const cleanId = cleanItemId(itemId);
  if (!cleanId || !isWebfishingItemId(cleanId)) return null;
  const cached = webfishingDefinitionCache.get(cleanId);
  if (cached) return { ...cached };
  const [, category = 'cosmetic', ...keyParts] = cleanId.split(':');
  const key = keyParts.join(':') || 'item';
  return {
    id: cleanId,
    name: webfishingTitle(key),
    type: webfishingTypeForCategory(category),
    rarity: 'Common',
    price: 0,
    tradable: true,
    marketable: true,
    webfishing: true
  };
}

function getArcadeItem(itemId) {
  const cleanId = cleanItemId(itemId);
  return ARCADE_CATALOG_BY_ID.get(cleanId) || webfishingVirtualItem(cleanId);
}

function isEconomyInventoryItem(itemId) {
  const item = getArcadeItem(itemId);
  return !!item && ECONOMY_ITEM_TYPES.has(item.type) && !DEFAULT_ARCADE_ITEM_IDS.has(cleanItemId(itemId));
}

function repairCostForWear(item = {}, wearFloat = 1) {
  const repairCosts = {
    Common: 25, Uncommon: 45, Rare: 75, Epic: 125, Legendary: 200,
    Mythical: 320, Shiny: 500, Freaky: 180, Xenium: 260, Twilight: 400
  };
  const baseCost = repairCosts[item.rarity] || 50;
  const damage = Math.max(0, Math.min(1, Number(wearFloat) || 0));
  if (damage <= 0) return 0;
  return Math.max(5, Math.ceil(baseCost * Math.max(0.2, damage)));
}

async function purgeExpiredBrokenInventory(db = pool) {
  if (!dbConnected) return 0;
  const result = await db.query(
    `DELETE FROM user_inventory
     WHERE status = 'active'
       AND quantity > 0
       AND (item_id = ANY($1::text[]) OR item_id LIKE 'webfishing:%')
       AND wear_class = 'wear'
       AND item_quality IN ('standard', 'haunted_standard')
       AND wear_float >= 1
       AND COALESCE(broken_at, updated_at, acquired_at) <= NOW() - ($2::int * INTERVAL '1 day')
     RETURNING steam_id`,
    [ECONOMY_INVENTORY_ITEM_IDS, BROKEN_ITEM_GRACE_DAYS]
  );
  if (result.rows.length) {
    invalidatePublicEconomyCache();
    [...new Set(result.rows.map(row => row.steam_id).filter(Boolean))].forEach(clearPublicProfileCache);
    console.log(`Purged ${result.rows.length} expired broken inventory item(s)`);
  }
  return result.rows.length;
}

function isCryptoDonationItem(itemId) {
  const cleanId = cleanItemId(itemId);
  const item = getArcadeItem(cleanId);
  return CRYPTO_DONATION_ITEM_IDS.has(cleanId) || item?.cryptoDonationOnly === true;
}

function isAuctionableArcadeItem(itemId) {
  const item = getArcadeItem(itemId);
  return !!item
    && ARCADE_ITEM_TYPES.has(item.type)
    && item.marketable !== false
    && item.tradable !== false
    && !DEFAULT_ARCADE_ITEM_IDS.has(item.id);
}

function isTradeableArcadeItem(itemId) {
  const item = getArcadeItem(itemId);
  return !!item
    && ARCADE_ITEM_TYPES.has(item.type)
    && item.tradable !== false
    && !DEFAULT_ARCADE_ITEM_IDS.has(item.id);
}

const POOL_CONFUSING_BALL_SKINS = new Set(['pool1', 'pool2', 'pool3', 'pool4', 'pool5', 'pool6', 'pool7', 'nineball', 'eightball', 'prismatic8']);

function isPoolCueBallCompatible(item) {
  return !!item && (item.type === 'cue_ball' || (item.type === 'ball' && !POOL_CONFUSING_BALL_SKINS.has(item.id)));
}

function isItemAllowedForSlot(itemId, slot) {
  const item = getArcadeItem(itemId);
  if (!item) return false;
  if (slot === 'ball') return item.type === 'ball' || item.type === 'cue_ball';
  if (slot === 'cue_ball') return isPoolCueBallCompatible(item);
  return item.type === slot;
}

function currentWeekNumber(now = new Date()) {
  const start = new Date(now.getFullYear(), 0, 1);
  return Math.floor(((now - start) / 86400000 + start.getDay()) / 7);
}

function zonedDateParts(now = new Date(), timeZone = 'America/Regina') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    weekday: 'short'
  }).formatToParts(now);
  const out = {};
  for (const part of parts) if (part.type !== 'literal') out[part.type] = part.value;
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    hour: Number(out.hour),
    minute: Number(out.minute),
    second: Number(out.second),
    weekday: out.weekday
  };
}

function makeUtcFromRegina(year, month, day, hour = 0, minute = 0, second = 0) {
  return new Date(Date.UTC(year, month - 1, day, hour + 6, minute, second));
}

const FULL_MOON_REFERENCE_UTC = Date.UTC(2000, 0, 21, 4, 40, 0);
const SYNODIC_MONTH_DAYS = 29.530588853;

function isApproxFullMoonDate(parts) {
  const localNoonUtc = makeUtcFromRegina(parts.year, parts.month, parts.day, 12).getTime();
  const days = (localNoonUtc - FULL_MOON_REFERENCE_UTC) / 86400000;
  const phase = ((days % SYNODIC_MONTH_DAYS) + SYNODIC_MONTH_DAYS) % SYNODIC_MONTH_DAYS;
  const distance = Math.min(phase, SYNODIC_MONTH_DAYS - phase);
  return distance <= 0.75;
}

function easterMonthDay(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

function shopEventState(now = new Date()) {
  const parts = zonedDateParts(now);
  const halloweenWeek = parts.month === 10 && parts.day >= 25 && parts.day <= 31;
  const halloweenDay = parts.month === 10 && parts.day === 31;
  const easter = easterMonthDay(parts.year);
  const fullMoon = isApproxFullMoonDate(parts);
  return {
    fullMoon,
    halloweenWeek,
    halloweenDay,
    canadaDay: parts.month === 7 && parts.day === 1,
    independenceDay: parts.month === 7 && parts.day === 4,
    stPatricks: parts.month === 3 && parts.day === 17,
    easterDay: parts.month === easter.month && parts.day === easter.day,
    christmasDay: parts.month === 12 && parts.day >= 24 && parts.day <= 26,
    newYears: (parts.month === 12 && parts.day === 31) || (parts.month === 1 && parts.day === 1),
    birthday: parts.month === 6 && parts.day === 18,
    valentines: parts.month === 2 && parts.day === 14,
    fullMoonEvent: fullMoon || halloweenWeek
  };
}

function isShopEventItemActive(item, events = shopEventState()) {
  const key = item?.eventShopOnly;
  if (!key) return true;
  return {
    canada_day: events.canadaDay,
    independence_day: events.independenceDay,
    st_patricks: events.stPatricks,
    easter: events.easterDay,
    christmas: events.christmasDay,
    new_years: events.newYears,
    birthday: events.birthday,
    valentines: events.valentines,
    halloween: events.halloweenWeek || events.halloweenDay
  }[key] === true;
}

function shopRotationWindow(now = new Date()) {
  const p = zonedDateParts(now);
  const events = shopEventState(now);
  const dayStart = makeUtcFromRegina(p.year, p.month, p.day, 8);
  const nightStart = makeUtcFromRegina(p.year, p.month, p.day, 20);
  const minutes = p.hour * 60 + p.minute;
  const isNight = minutes >= 20 * 60 || minutes < 8 * 60;
  const mode = isNight ? 'nightly' : 'daily';
  const displayDailyStart = minutes < 8 * 60 ? new Date(dayStart.getTime() - 24 * 60 * 60 * 1000) : dayStart;
  const displayDailyEnd = new Date(displayDailyStart.getTime() + 24 * 60 * 60 * 1000);
  const nightlyStart = minutes < 8 * 60 ? new Date(nightStart.getTime() - 24 * 60 * 60 * 1000) : nightStart;
  const nightlyEnd = new Date(nightlyStart.getTime() + 12 * 60 * 60 * 1000);
  const nextDailySwitchAt = minutes < 8 * 60 ? dayStart : new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const nextNightlySwitchAt = minutes < 20 * 60 ? nightStart : new Date(nightStart.getTime() + 24 * 60 * 60 * 1000);
  const featuredStart = mode === 'nightly'
    ? (minutes < 8 * 60 ? new Date(nightStart.getTime() - 24 * 60 * 60 * 1000) : nightStart)
    : dayStart;
  const featuredEnd = mode === 'nightly'
    ? nightlyEnd
    : nightStart;
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const weekday = weekdayMap[p.weekday] ?? 0;
  const daysSinceSunday = weekday;
  const weeklyStart = new Date(dayStart.getTime() - daysSinceSunday * 24 * 60 * 60 * 1000);
  const weeklyEnd = new Date(weeklyStart.getTime() + 7 * 24 * 60 * 60 * 1000);
  return {
    mode,
    featuredStart,
    featuredEnd,
    displayDailyStart,
    displayDailyEnd,
    nightlyStart,
    nightlyEnd,
    nextDailySwitchAt,
    nextNightlySwitchAt,
    weeklyStart,
    weeklyEnd,
    ...events,
    showDaily: mode === 'daily' || events.fullMoonEvent,
    showNightly: mode === 'nightly' || events.fullMoonEvent,
    hauntedDaily: mode === 'daily' && events.halloweenDay,
    hauntedNightly: events.fullMoonEvent,
    hauntedWeekly: events.halloweenWeek
  };
}

function withMarketSnapshot(item) {
  const marketPrice = Number.isFinite(Number(item.market_price)) ? Number(item.market_price)
    : Math.ceil((Number(item.price) || 0) * (1.08 + ((item.id.length % 7) * 0.035)));
  const discountPercent = marketPrice > 0 && item.price > 0 ? Math.max(0, Math.round((1 - item.price / marketPrice) * 100)) : 0;
  return {
    ...item,
    community_market_url: item.community_market_url || `https://steamcommunity.com/market/search?q=${encodeURIComponent(item.id)}`,
    market_price: marketPrice,
    discount_percent: discountPercent
  };
}

function seededShuffle(items, seed) {
  const result = [...items];
  let x = seed || 1;
  for (let i = result.length - 1; i > 0; i--) {
    x = (x * 1664525 + 1013904223) >>> 0;
    const j = x % (i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function pickShopItems(pool, seed, limit, pinnedPool = []) {
  const poolIds = new Set(pool.map(item => item.id));
  const pinned = pinnedPool.filter(item => poolIds.has(item.id));
  const pinnedIds = new Set(pinned.map(item => item.id));
  return [
    ...pinned,
    ...seededShuffle(pool.filter(item => !pinnedIds.has(item.id)), seed)
  ].slice(0, limit).map(withMarketSnapshot);
}

const UTILITY_SHOP_TYPES = new Set(['utility', 'lottery_ticket', 'scratcher']);

function isUtilityShopItem(item) {
  return !!item && UTILITY_SHOP_TYPES.has(item.type);
}

function utilityShopItems(rotation) {
  const activeScratcherId = rotation.mode === 'nightly' ? 'nightlyScratcher' : 'dailyScratcher';
  const order = {
    utility: 10,
    lottery_ticket: 20,
    scratcher: 30
  };
  return ARCADE_CATALOG
    .filter(item => {
      if (!isUtilityShopItem(item)) return false;
      if (Number(item.price) <= 0 || item.retired === true || isCryptoDonationItem(item.id)) return false;
      if (item.eventShopOnly) return isShopEventItemActive(item, rotation);
      if (item.type === 'scratcher') return item.id === activeScratcherId;
      return true;
    })
    .sort((a, b) => (order[a.type] || 99) - (order[b.type] || 99) || String(a.name).localeCompare(String(b.name)))
    .map(withMarketSnapshot);
}

function currentArcadeShopItems(now = new Date()) {
  const rotation = shopRotationWindow(now);
  const canSell = item =>
    Number(item.price) > 0
    && item.storeHidden !== true
    && item.spinnerOnly !== true
    && item.retired !== true
    && !isCryptoDonationItem(item.id)
    && (item.alwaysShop === true || (item.marketable !== false && item.tradable !== false))
    && isShopEventItemActive(item, rotation);
  const rotatingCatalog = ARCADE_CATALOG.filter(item => !isUtilityShopItem(item));
  const dailyPool = rotatingCatalog.filter(item =>
    canSell(item)
    && item.nightShopOnly !== true
    && !item.nightOnly
    && !isNightShopItem(item)
    && !STORE_BLOCKED_RARITIES.has(item.rarity)
  );
  const nightlySpecialPool = rotatingCatalog.filter(item => canSell(item) && isNightShopItem(item));
  const nightlyGeneralPool = dailyPool.filter(item => item.dailyShopOnly !== true && !nightlySpecialPool.some(special => special.id === item.id));
  const nightlyPool = [...nightlySpecialPool, ...nightlyGeneralPool];
  const weeklyPool = dailyPool.filter(item => !item.nightOnly && !isNightShopItem(item));
  const alwaysShopPool = rotatingCatalog.filter(item => canSell(item) && item.alwaysShop === true);
  const dailySeed = Number(`${rotation.displayDailyStart.getUTCFullYear()}${String(rotation.displayDailyStart.getUTCMonth() + 1).padStart(2, '0')}${String(rotation.displayDailyStart.getUTCDate()).padStart(2, '0')}08`);
  const nightlySeed = Number(`${rotation.nightlyStart.getUTCFullYear()}${String(rotation.nightlyStart.getUTCMonth() + 1).padStart(2, '0')}${String(rotation.nightlyStart.getUTCDate()).padStart(2, '0')}20`);
  const weeklySeed = Number(`${rotation.weeklyStart.getUTCFullYear()}${String(rotation.weeklyStart.getUTCMonth() + 1).padStart(2, '0')}${String(rotation.weeklyStart.getUTCDate()).padStart(2, '0')}`);
  const daily = pickShopItems(dailyPool, dailySeed, 8, alwaysShopPool);
  const dailyIds = new Set(daily.map(item => item.id));
  const nightly = pickShopItems(nightlyPool.filter(item => !dailyIds.has(item.id) || item.alwaysShop === true), nightlySeed, 10, alwaysShopPool);
  const featured = rotation.mode === 'nightly' ? nightly : daily;
  const featuredIds = new Set([...daily, ...nightly].map(item => item.id));
  const weekly = pickShopItems(weeklyPool.filter(item => !featuredIds.has(item.id)), weeklySeed, 8);
  const utilityItems = utilityShopItems(rotation);
  return {
    mode: rotation.mode,
    featuredItems: featured,
    dailyItems: daily,
    nightlyItems: nightly,
    weeklyItems: weekly,
    utilityItems,
    showDaily: rotation.showDaily,
    showNightly: rotation.showNightly,
    fullMoon: rotation.fullMoon,
    fullMoonEvent: rotation.fullMoonEvent,
    halloweenWeek: rotation.halloweenWeek,
    halloweenDay: rotation.halloweenDay,
    hauntedDaily: rotation.hauntedDaily,
    hauntedNightly: rotation.hauntedNightly,
    hauntedWeekly: rotation.hauntedWeekly,
    items: [...daily, ...nightly, ...weekly, ...utilityItems],
    activeItemIds: [
      ...(rotation.showDaily ? daily : []),
      ...(rotation.showNightly ? nightly : []),
      ...weekly,
      ...utilityItems
    ].map(item => item.id),
    nextFeaturedRefreshAt: rotation.featuredEnd.toISOString(),
    nextDailyRefreshAt: rotation.displayDailyEnd.toISOString(),
    nextNightlyRefreshAt: (rotation.showNightly ? rotation.nightlyEnd : rotation.nightlyStart).toISOString(),
    nextDailySwitchAt: rotation.nextDailySwitchAt.toISOString(),
    nextNightlySwitchAt: rotation.nextNightlySwitchAt.toISOString(),
    nextWeeklyRefreshAt: rotation.weeklyEnd.toISOString(),
    serverTime: now.toISOString()
  };
}

function shopPurchaseQualityForItem(shopSnapshot, itemId, baseQuality = 'standard') {
  const inDaily = (shopSnapshot.dailyItems || []).some(item => item.id === itemId);
  const inNightly = (shopSnapshot.nightlyItems || []).some(item => item.id === itemId);
  const inWeekly = (shopSnapshot.weeklyItems || []).some(item => item.id === itemId);
  const haunted = (inNightly && shopSnapshot.showNightly && shopSnapshot.hauntedNightly)
    || (inWeekly && shopSnapshot.hauntedWeekly)
    || (inDaily && shopSnapshot.showDaily && shopSnapshot.hauntedDaily);
  return normalizeItemQuality(baseQuality, 'standard', { haunted });
}

const SHOP_GENUINE_MINT_CHANCE = 0.03;

function qualityParts(quality = 'standard') {
  const text = String(quality || 'standard').toLowerCase();
  const haunted = text.includes('haunted');
  let base = 'standard';
  if (text.includes('default')) base = 'default';
  else if (text.includes('vintage')) base = 'vintage';
  else if (text.includes('genuine')) base = 'genuine';
  return { base, haunted, permanent: base === 'vintage' || base === 'genuine' || base === 'default' };
}

function composeQuality(base = 'standard', haunted = false) {
  const cleanBase = ['standard', 'genuine', 'vintage', 'default'].includes(base) ? base : 'standard';
  if (cleanBase === 'default') return 'default';
  return haunted ? `haunted_${cleanBase}` : cleanBase;
}

function normalizeItemQuality(value, fallback = 'standard', options = {}) {
  const requested = qualityParts(value || fallback);
  const fallbackParts = qualityParts(fallback);
  const base = requested.base || fallbackParts.base || 'standard';
  return composeQuality(base, requested.haunted || options.haunted === true);
}

function isStandardWearQuality(quality = 'standard') {
  return qualityParts(quality).base === 'standard';
}

function isPermanentQuality(quality = 'standard') {
  return qualityParts(quality).permanent;
}

function randomPaintIdentity() {
  return Math.floor(Math.random() * 10000);
}

function normalizeCoinAmount(value, minimum = 0, maximum = 1000000) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return minimum;
  return Number(Math.max(minimum, Math.min(maximum, amount)).toFixed(3));
}

function requireMinimumAmount(amount, label = 'Amount') {
  if (!Number.isFinite(Number(amount)) || Number(amount) < ECONOMY_MIN_AMOUNT) {
    throw new Error(`${label} must be at least ${ECONOMY_MIN_AMOUNT.toFixed(3)}`);
  }
}

function requestedCoinAmount(value, { minimum = ECONOMY_MIN_AMOUNT, maximum = 1000000, label = 'Amount' } = {}) {
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw < minimum) throw new Error(`${label} must be at least ${minimum.toFixed(3)}`);
  if (raw > maximum) throw new Error(`${label} cannot exceed ${maximum.toLocaleString()} coins`);
  return normalizeCoinAmount(raw, minimum, maximum);
}

function requireMaxGameBet(amount) {
  requireMinimumAmount(amount, 'Bet');
  if (Number(amount) > GAME_MAX_BET) throw new Error(`Bet cannot exceed ${GAME_MAX_BET.toLocaleString()} coins`);
}

function ensureBalanceReserve(balance, amount, label = 'Insufficient balance') {
  const current = Number(balance) || 0;
  const debit = Number(amount) || 0;
  if (current < debit) throw new Error(label);
  if (current - debit < ECONOMY_MIN_AMOUNT) throw new Error(`Balance cannot go below ${ECONOMY_MIN_AMOUNT.toFixed(3)} coins`);
}

function ensureWagerAllowed(balance, amount) {
  const current = Number(balance) || 0;
  if (current < 0) {
    throw new Error('Your balance is negative. Earn coins in Typing or another free mode before wagering again.');
  }
  ensureBalanceReserve(current, amount);
}

const POOL_BOT_CONFIGS = {
  easy: { cost: 10, reward: 18, label: 'Easy' },
  normal: { cost: 25, reward: 55, label: 'Normal' },
  hard: { cost: 60, reward: 150, label: 'Hard' }
};

function poolSessionSpecFromSpend(reason, amount) {
  const text = String(reason || '');
  const botMatch = /^pool_bot_(easy|normal|hard)$/.exec(text);
  if (botMatch) {
    const difficulty = botMatch[1];
    const config = POOL_BOT_CONFIGS[difficulty] || POOL_BOT_CONFIGS.normal;
    if (Math.abs(Number(amount) - config.cost) > 0.0005) {
      throw new Error(`${config.label} Pool costs ${config.cost.toFixed(3)} coins`);
    }
    return {
      mode: '8-ball',
      opponent: `bot:${difficulty}`,
      stake: config.cost,
      reward: config.reward
    };
  }
  return null;
}

async function createArcadePoolSession(db, steamId, spec) {
  if (!spec) return null;
  const result = await db.query(
    `INSERT INTO arcade_pool_sessions (steam_id, mode, opponent, stake, reward)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, mode, opponent, stake, reward, created_at`,
    [
      steamId,
      spec.mode || '8-ball',
      spec.opponent || 'bot:normal',
      normalizeCoinAmount(spec.stake, 0),
      normalizeCoinAmount(spec.reward, 0)
    ]
  );
  return result.rows[0] || null;
}

function randomLotteryNumbers() {
  const numbers = new Set();
  while (numbers.size < 5) numbers.add(1 + Math.floor(Math.random() * 50));
  return [...numbers].sort((a, b) => a - b);
}

function normalizeLotteryNumbers(value) {
  if (!Array.isArray(value)) return randomLotteryNumbers();
  const numbers = value.map(entry => Number(entry)).filter(Number.isInteger);
  const unique = [...new Set(numbers)].filter(number => number >= 1 && number <= 50).sort((a, b) => a - b);
  if (unique.length !== 5) throw new Error('Pick 5 unique numbers from 1-50');
  return unique;
}

async function settleExpiredLotteryDraws(db) {
  const expired = await db.query(
    `SELECT *
     FROM lottery_draws
     WHERE status = 'active'
       AND draw_date IS NOT NULL
       AND draw_date <= NOW()
     ORDER BY draw_date ASC, id ASC
     FOR UPDATE`
  );
  for (const draw of expired.rows) {
    const winner = await db.query(
      `SELECT steam_id
       FROM lottery_tickets
       WHERE draw_id = $1
       ORDER BY random()
       LIMIT 1`,
      [draw.id]
    );
    const winnerSteamId = winner.rows[0]?.steam_id || null;
    const jackpot = normalizeCoinAmount(draw.jackpot, 0);
    if (winnerSteamId && jackpot >= ECONOMY_MIN_AMOUNT) {
      await db.query('UPDATE players SET balance = balance + $1 WHERE steam_id = $2', [jackpot, winnerSteamId]);
      await db.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [winnerSteamId, jackpot, 'lottery_win']);
      await db.query(
        `UPDATE lottery_draws
         SET status = 'drawn', winner_steam_id = $2
         WHERE id = $1`,
        [draw.id, winnerSteamId]
      );
    } else {
      await db.query("UPDATE lottery_draws SET status = 'expired' WHERE id = $1", [draw.id]);
    }
    invalidatePublicEconomyCache();
  }
}

async function getOrCreateCurrentLotteryDraw(db) {
  await settleExpiredLotteryDraws(db);
  const active = await db.query(
    `SELECT * FROM lottery_draws
     WHERE status = 'active' AND (draw_date IS NULL OR draw_date > NOW())
     ORDER BY draw_date ASC NULLS LAST, id ASC
     LIMIT 1
     FOR UPDATE`
  );
  if (active.rows.length) {
    const row = active.rows[0];
    if (!row.draw_date) {
      const updated = await db.query(
        `UPDATE lottery_draws SET draw_date = NOW() + INTERVAL '7 days' WHERE id = $1 RETURNING *`,
        [row.id]
      );
      return updated.rows[0] || row;
    }
    return row;
  }
  const created = await db.query(
    `INSERT INTO lottery_draws (name, ticket_price, jackpot, draw_date, status)
     VALUES ('Community Lottery', $1, $2, NOW() + INTERVAL '7 days', 'active')
     RETURNING *`,
    [LOTTERY_TICKET_PRICE, LOTTERY_BASE_JACKPOT]
  );
  return created.rows[0];
}

async function addLotteryContribution(db, amount, source, steamId = null, metadata = {}) {
  const rawAmount = Number(amount);
  if (!Number.isFinite(rawAmount) || rawAmount < ECONOMY_MIN_AMOUNT) return null;
  const cleanAmount = normalizeCoinAmount(rawAmount, 0);
  if (!Number.isFinite(cleanAmount) || cleanAmount < ECONOMY_MIN_AMOUNT) return null;
  const draw = await getOrCreateCurrentLotteryDraw(db);
  await db.query(
    `UPDATE lottery_draws SET jackpot = jackpot + $1 WHERE id = $2`,
    [cleanAmount, draw.id]
  );
  await db.query(
    `INSERT INTO lottery_contributions (draw_id, steam_id, amount, source, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [draw.id, steamId || null, cleanAmount, String(source || 'economy_sink').slice(0, 80), JSON.stringify(metadata || {})]
  );
  invalidatePublicEconomyCache();
  return { drawId: draw.id, amount: cleanAmount };
}

async function issueLotteryTicket(db, steamId, source = 'lottery_ticket') {
  const draw = await getOrCreateCurrentLotteryDraw(db);
  if ((Number(draw.tickets_sold) || 0) >= LOTTERY_DRAW_TICKET_CAP) {
    throw new Error('Lottery draw is sold out');
  }
  const numbers = randomLotteryNumbers();
  await db.query(
    `INSERT INTO lottery_tickets (draw_id, steam_id, numbers) VALUES ($1, $2, $3::jsonb)`,
    [draw.id, steamId, JSON.stringify(numbers)]
  );
  await db.query('UPDATE lottery_draws SET tickets_sold = tickets_sold + 1 WHERE id = $1', [draw.id]);
  return { draw, numbers, source };
}

async function applyInactivityTaxForUser(db, steamId) {
  if (!steamId) return null;
  const result = await db.query(
    `SELECT balance, b1_count, last_login_at
     FROM players
     WHERE steam_id = $1
     FOR UPDATE`,
    [steamId]
  );
  const row = result.rows[0];
  if (!row?.last_login_at) return null;
  const lastLoginAt = new Date(row.last_login_at).getTime();
  if (!Number.isFinite(lastLoginAt)) return null;
  const inactiveDays = Math.floor((Date.now() - lastLoginAt) / 86400000);
  const taxableDays = Math.min(INACTIVITY_TAX_DAYS, Math.max(0, inactiveDays - INACTIVITY_TAX_GRACE_DAYS));
  let balance = Number(row.balance) || 0;
  const b1Count = Math.max(0, Number(row.b1_count) || 0);
  const rate = Math.max(0, INACTIVITY_TAX_RATE - b1Count * INACTIVITY_TAX_B1_REDUCTION);
  if (taxableDays <= 0 || rate <= 0 || balance <= ECONOMY_MIN_AMOUNT) return null;
  let totalTax = 0;
  for (let day = 0; day < taxableDays; day += 1) {
    const dailyTax = Math.min(balance - ECONOMY_MIN_AMOUNT, balance * rate);
    const roundedTax = normalizeCoinAmount(dailyTax, 0);
    if (roundedTax <= 0) break;
    balance = normalizeCoinAmount(balance - roundedTax, ECONOMY_MIN_AMOUNT);
    totalTax = normalizeCoinAmount(totalTax + roundedTax, 0);
  }
  if (totalTax < ECONOMY_MIN_AMOUNT) return null;
  await db.query(
    `UPDATE players
     SET balance = $2,
         inactivity_tax_last_at = NOW(),
         inactivity_tax_total = COALESCE(inactivity_tax_total, 0) + $3,
         inactivity_tax_days = COALESCE(inactivity_tax_days, 0) + $4
     WHERE steam_id = $1`,
    [steamId, balance, totalTax, taxableDays]
  );
  await db.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, -totalTax, 'inactivity_tax']);
  await addLotteryContribution(db, totalTax, 'inactivity_tax', steamId, {
    inactiveDays,
    taxedDays: taxableDays,
    b1Count,
    rate
  });
  return { amount: totalTax, newBalance: balance, inactiveDays, taxedDays: taxableDays, rate };
}

const CHAOTIC_PROFILE_WIDGET_PROVIDERS = new Set([
  'github', 'gitlab', 'chesscom', 'lichess', 'listenbrainz', 'codewars'
]);

function sanitizeChaoticIntegrations(value) {
  let source = value;
  if (typeof source === 'string') {
    try { source = JSON.parse(source); } catch (err) { source = {}; }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {};
  const result = {};
  for (const provider of CHAOTIC_PROFILE_WIDGET_PROVIDERS) {
    const raw = source[provider];
    if (!raw || typeof raw !== 'object' || raw.enabled === false || raw.display === false) continue;
    const username = String(raw.username || raw.handle || raw.user || '').trim().replace(/^@+/, '').slice(0, 80);
    if (!username || !/^[\p{L}\p{N}_.@#-]+$/u.test(username)) continue;
    result[provider] = { enabled: true, username };
  }
  return result;
}

async function applyInactivityTaxWithoutBlockingAuth(db, steamId, req, context = 'sign-in') {
  try {
    return await withSavepoint(
      db,
      'sp_auth_inactivity_tax',
      () => applyInactivityTaxForUser(db, steamId)
    );
  } catch (err) {
    logEndpointError(req, err, `Inactivity tax skipped during ${context}`);
    return null;
  }
}

const SCRATCHER_SYMBOLS = [
  '\u{1F980}', '\u26A1', '\u{1F3B1}', '\u{1FA99}', '\u{1F48E}', '\u{1F525}',
  '\u{1F319}', '\u{1F340}', '\u{1F48C}', '\u{1F47B}', '\u{1F384}', '\u{1F386}'
];

function scratcherThemeMultiplier(item = {}) {
  if (item.rarity === 'Epic') return 1.75;
  if (item.rarity === 'Rare') return 1.35;
  if (item.id === 'nightlyScratcher') return 1.18;
  return 1;
}

function scratcherPrizeItemPool() {
  return ARCADE_CATALOG.filter(item =>
    item.price > 0
    && ['ball', 'trail', 'cue', 'cue_ball', 'felt'].includes(item.type)
    && item.marketable !== false
    && item.tradable !== false
    && !isCryptoDonationItem(item.id)
    && !STORE_BLOCKED_RARITIES.has(item.rarity)
  );
}

function buildScratcherResult(item = {}) {
  const price = Math.max(ECONOMY_MIN_AMOUNT, Number(item.price) || 25);
  const multiplier = scratcherThemeMultiplier(item);
  const winRoll = Math.random();
  const won = winRoll < Math.min(0.42, 0.28 + multiplier * 0.035);
  const symbols = seededShuffle(SCRATCHER_SYMBOLS, Math.floor(Math.random() * 0xFFFFFFFF)).slice(0, 9);
  if (!won) return { won: false, symbols, prize: { type: 'none' } };

  const matchSymbol = symbols[0] || SCRATCHER_SYMBOLS[0];
  symbols[2] = matchSymbol;
  symbols[4] = matchSymbol;
  symbols[7] = matchSymbol;
  if (Math.random() < 0.22) {
    const pool = scratcherPrizeItemPool();
    const prizeItem = pool[Math.floor(Math.random() * pool.length)];
    if (prizeItem) return { won: true, symbols, prize: { type: 'item', itemId: prizeItem.id, quantity: 1 } };
  }
  const low = price * (1.2 + Math.random() * 1.8);
  const high = price * (3.5 + Math.random() * 4.5) * multiplier;
  const coins = normalizeCoinAmount(Math.random() < 0.75 ? low : high, ECONOMY_MIN_AMOUNT, GAME_MAX_BET);
  return { won: true, symbols, prize: { type: 'coins', amount: coins } };
}

const SEASON_STAT_FIELDS = new Set([
  'pachinko_drops', 'pachinko_wagered', 'pachinko_winnings',
  'roulette_bets', 'roulette_wagered', 'roulette_winnings',
  'mines_games', 'mines_wagered', 'mines_winnings',
  'crash_games', 'crash_wagered', 'crash_winnings',
  'pool_games', 'pool_wins', 'pool_wagered', 'pool_winnings',
  'clicker_clicks', 'clicker_claimed', 'trade_ups', 'promo_redemptions'
]);

async function incrementSeasonStats(db, steamId, changes = {}) {
  const entries = Object.entries(changes)
    .filter(([field, value]) => SEASON_STAT_FIELDS.has(field) && Number.isFinite(Number(value)) && Number(value) !== 0);
  if (!steamId || !entries.length) return;
  const columns = entries.map(([field]) => field);
  const values = entries.map(([, value]) => Number(value));
  const placeholders = values.map((_, index) => `$${index + 3}`);
  const updates = columns.map(field => `${field} = season_arcade_stats.${field} + EXCLUDED.${field}`);
  await db.query(
    `INSERT INTO season_arcade_stats (season_id, steam_id, ${columns.join(', ')})
     VALUES ($1, $2, ${placeholders.join(', ')})
     ON CONFLICT (season_id, steam_id) DO UPDATE SET
       ${updates.join(', ')}, updated_at = now()`,
    ['season-0', steamId, ...values]
  );
}

function inventoryState(row = {}) {
  return {
    instanceId: row.instance_id || null,
    wearFloat: Math.max(0, Math.min(1, Number(row.wear_float) || 0)),
    acquisitionFloat: row.acquisition_float === null || row.acquisition_float === undefined
      ? null
      : Math.max(0, Math.min(1, Number(row.acquisition_float) || 0)),
    wearClass: row.wear_class || 'vintage',
    repairCount: Math.max(0, Number(row.repair_count) || 0),
    quality: row.item_quality || 'vintage',
    paintIndex: Math.max(0, Math.min(9999, Number(row.paint_index) || 0)),
    paintSeed: Math.max(0, Math.min(9999, Number(row.paint_seed) || 0)),
    acquisitionSeason: row.acquisition_season || 'Pre-Alpha Artifact',
    acquiredAt: row.acquired_at || null,
    favorite: row.favorite === true,
    protected: row.protected === true,
    nickname: row.nickname || null,
    binding: row.binding || 'unbound',
    masteryXp: Math.max(0, Number(row.mastery_xp) || 0),
    masteryLevel: Math.max(1, Math.min(100, Number(row.mastery_level) || 1)),
    useCount: Math.max(0, Number(row.use_count) || 0),
    traits: row.traits && typeof row.traits === 'object' ? row.traits : {},
    provenance: row.provenance && typeof row.provenance === 'object' ? row.provenance : {},
    lastUsedAt: row.last_used_at || null,
    brokenAt: row.broken_at || null
  };
}

async function moveInventoryItem(client, steamId, itemId, fromStatus, toStatus, source, instanceId = null) {
  const cleanId = cleanItemId(itemId);
  if (!cleanId) throw new Error('Invalid item');
  const cleanInstanceId = instanceId ? cleanAuctionId(instanceId) : null;
  if (instanceId && !cleanInstanceId) throw new Error('Invalid inventory instance');
  const inv = await client.query(
    `SELECT id, instance_id, quantity, wear_float, acquisition_float, wear_class,
            repair_count, item_quality, paint_index, paint_seed, acquisition_season, acquired_at,
            favorite, protected, nickname, binding, mastery_xp, mastery_level, use_count, traits, provenance, last_used_at, broken_at
     FROM user_inventory
     WHERE steam_id = $1 AND item_id = $2 AND status = $3 AND quantity > 0
       AND protected = false
       AND ($4::uuid IS NULL OR instance_id = $4::uuid)
     ORDER BY acquired_at ASC
     LIMIT 1
     FOR UPDATE`,
    [steamId, cleanId, fromStatus, cleanInstanceId]
  );
  if (inv.rows.length === 0) throw new Error('No available copy of that item');
  const row = inv.rows[0];
  if (Number(row.quantity) > 1) {
    await client.query('UPDATE user_inventory SET quantity = quantity - 1, updated_at = NOW() WHERE id = $1', [row.id]);
    const moved = await client.query(
      `INSERT INTO user_inventory
       (steam_id, item_id, quantity, status, source, wear_float, acquisition_float, wear_class,
        repair_count, item_quality, paint_index, paint_seed, acquisition_season, acquired_at,
        favorite, protected, nickname, binding, mastery_xp, mastery_level, use_count, traits, provenance, last_used_at, broken_at)
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
               $14, $15, $16, $17, $18, $19, $20, $21::jsonb, $22::jsonb, $23, $24)
       RETURNING instance_id, wear_float, acquisition_float, wear_class, repair_count, item_quality, paint_index, paint_seed,
                 acquisition_season, acquired_at, favorite, protected, nickname, binding, mastery_xp, mastery_level,
                 use_count, traits, provenance, last_used_at, broken_at`,
      [steamId, cleanId, toStatus, source, row.wear_float, row.acquisition_float, row.wear_class,
        row.repair_count, row.item_quality, row.paint_index, row.paint_seed, row.acquisition_season, row.acquired_at,
        row.favorite, row.protected, row.nickname, row.binding, row.mastery_xp, row.mastery_level, row.use_count,
        JSON.stringify(row.traits || {}), JSON.stringify(row.provenance || {}), row.last_used_at, row.broken_at]
    );
    return inventoryState(moved.rows[0]);
  }
  const moved = await client.query(
    `UPDATE user_inventory SET status = $2, source = $3, updated_at = NOW()
     WHERE id = $1
     RETURNING instance_id, wear_float, acquisition_float, wear_class, repair_count, item_quality, paint_index, paint_seed,
               acquisition_season, acquired_at, favorite, protected, nickname, binding, mastery_xp, mastery_level,
               use_count, traits, provenance, last_used_at, broken_at`,
    [row.id, toStatus, source]
  );
  return inventoryState(moved.rows[0]);
}

async function consumeInventoryItem(client, steamId, itemId, status, instanceId = null) {
  const cleanId = cleanItemId(itemId);
  if (!cleanId) throw new Error('Invalid item');
  const cleanInstanceId = instanceId ? cleanAuctionId(instanceId) : null;
  if (instanceId && !cleanInstanceId) throw new Error('Invalid inventory instance');
  const inv = await client.query(
    `SELECT id, instance_id, quantity, wear_float, acquisition_float, wear_class,
            repair_count, item_quality, paint_index, paint_seed, acquisition_season, acquired_at,
            favorite, protected, nickname, binding, mastery_xp, mastery_level, use_count, traits, provenance, last_used_at, broken_at
     FROM user_inventory
     WHERE steam_id = $1 AND item_id = $2 AND status = $3 AND quantity > 0
       AND protected = false
       AND ($4::uuid IS NULL OR instance_id = $4::uuid)
     ORDER BY acquired_at ASC
     LIMIT 1
     FOR UPDATE`,
    [steamId, cleanId, status, cleanInstanceId]
  );
  if (inv.rows.length === 0) throw new Error('No available copy of that item');
  if (Number(inv.rows[0].quantity) > 1) {
    await client.query('UPDATE user_inventory SET quantity = quantity - 1, updated_at = NOW() WHERE id = $1', [inv.rows[0].id]);
  } else {
    await client.query('DELETE FROM user_inventory WHERE id = $1', [inv.rows[0].id]);
  }
  return inventoryState(inv.rows[0]);
}

function getReginaParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Regina',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(date).reduce((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = part.value;
    return acc;
  }, {});
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour === '24' ? '0' : parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second)
  };
}

function reginaSlotInfo(spinType, now = new Date()) {
  const p = getReginaParts(now);
  const minutes = p.hour * 60 + p.minute;
  const isDay = minutes >= 8 * 60 && minutes < 20 * 60;
  const allowed = spinType === 'day' ? isDay : !isDay;
  const today8 = Date.UTC(p.year, p.month - 1, p.day, 14, 0, 0); // Regina is CST year-round.
  const today20 = Date.UTC(p.year, p.month - 1, p.day + 1, 2, 0, 0);
  let slotStart;
  let nextStart;
  if (spinType === 'day') {
    slotStart = new Date(today8);
    nextStart = isDay ? new Date(today8 + 24 * 60 * 60 * 1000) : (minutes < 8 * 60 ? new Date(today8) : new Date(today8 + 24 * 60 * 60 * 1000));
  } else {
    slotStart = minutes >= 20 * 60 ? new Date(today20) : new Date(today20 - 24 * 60 * 60 * 1000);
    nextStart = allowed ? new Date(slotStart.getTime() + 24 * 60 * 60 * 1000) : new Date(today20);
  }
  return { allowed, slotStart, nextStart };
}

function reginaDailyResetSlot(now = new Date()) {
  const p = getReginaParts(now);
  const minutes = p.hour * 60 + p.minute;
  let slotStart = new Date(Date.UTC(p.year, p.month - 1, p.day, 14, 0, 0));
  if (minutes < 8 * 60) slotStart = new Date(slotStart.getTime() - 24 * 60 * 60 * 1000);
  return {
    slotStart,
    nextStart: new Date(slotStart.getTime() + 24 * 60 * 60 * 1000)
  };
}

function choosePrize(spinType, streak = 0) {
  const rareDayBalls = ['eightball', 'eyeball'].filter(itemId => !isCryptoDonationItem(itemId));
  const rareNightBalls = ['xeniumBall', 'xeniumCoreBall', 'voidball', 'freakyBall', 'freakyEyeBall', 'twilightBall', 'twilightPearlBall'].filter(itemId => !isCryptoDonationItem(itemId));
  const utilityDrops = ['repairKit'];
  const roll = Math.random();
  if (streak > 0 && streak % 7 === 6) {
    const pool = spinType === 'night' ? rareNightBalls : rareDayBalls;
    return { type: 'item', itemId: pool[Math.floor(Math.random() * pool.length)], label: 'Guaranteed rare' };
  }
  if (roll < 0.10) {
    const itemId = utilityDrops[Math.floor(Math.random() * utilityDrops.length)];
    return { type: 'item', itemId, label: 'UTILITY' };
  }
  if (roll < (spinType === 'night' ? 0.22 : 0.18)) {
    const pool = spinType === 'night' ? rareNightBalls : rareDayBalls;
    return { type: 'item', itemId: pool[Math.floor(Math.random() * pool.length)], label: 'BALL' };
  }
  const basePool = spinType === 'night' ? [30, 90, 180, 350] : [10, 25, 50, 75, 100, 150, 250, 500];
  const base = basePool[Math.floor(Math.random() * basePool.length)];
  return { type: 'coin', amount: base + Math.min(500, streak * 10), base };
}

async function ensurePlayer(client, steamId) {
  const existing = await client.query('SELECT balance, deleted_at FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
  if (existing.rows.length > 0) {
    if (existing.rows[0]?.deleted_at) throw accountDeletedError();
    return existing.rows[0];
  }
  await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steamId]);
  return { balance: 0 };
}

async function grantInventoryItem(client, steamId, itemId, quantity = 1, source = 'grant', options = {}) {
  const cleanId = cleanItemId(itemId);
  if (!cleanId || quantity <= 0) throw new Error('Invalid item');
  const account = await client.query('SELECT deleted_at FROM players WHERE steam_id = $1 LIMIT 1', [steamId]);
  if (account.rows[0]?.deleted_at) throw accountDeletedError();
  const item = getArcadeItem(cleanId);
  const requested = options && typeof options === 'object' ? options : {};
  const defaultQuality = !item || DEFAULT_ARCADE_ITEM_IDS.has(cleanId) ? 'default' : 'standard';
  const quality = normalizeItemQuality(requested.quality, defaultQuality, { haunted: requested.haunted === true });
  const qualityBase = qualityParts(quality).base;
  const wearClass = ['default', 'vintage', 'wear', 'none'].includes(requested.wearClass)
    ? requested.wearClass
      : qualityBase === 'default' ? 'default'
      : qualityBase === 'vintage' ? 'vintage'
        : qualityBase === 'genuine' || item?.repairable === false || ['utility', 'idler_utility', 'lottery_ticket', 'scratcher'].includes(item?.type) ? 'none'
          : 'wear';
  const granted = [];
  for (let index = 0; index < Math.max(1, Math.floor(quantity)); index += 1) {
    const wearFloat = wearClass === 'wear'
      ? Number.isFinite(Number(requested.wearFloat)) ? Math.max(0, Math.min(1, Number(requested.wearFloat))) : 0
      : 0;
    const acquisitionFloat = wearClass === 'wear'
      ? Number.isFinite(Number(requested.acquisitionFloat)) ? Math.max(0, Math.min(1, Number(requested.acquisitionFloat))) : wearFloat
      : null;
    const paintIndex = Number.isInteger(Number(requested.paintIndex))
      ? Math.max(0, Math.min(9999, Number(requested.paintIndex)))
      : randomPaintIdentity();
    const paintSeed = Number.isInteger(Number(requested.paintSeed))
      ? Math.max(0, Math.min(9999, Number(requested.paintSeed)))
      : randomPaintIdentity();
    const result = await client.query(
      `INSERT INTO user_inventory
       (steam_id, item_id, quantity, status, source, wear_float, acquisition_float, wear_class,
        repair_count, item_quality, paint_index, paint_seed, acquisition_season, instance_id, acquired_at,
        favorite, protected, nickname, binding, mastery_xp, mastery_level, use_count, traits, provenance, last_used_at, broken_at)
       VALUES ($1, $2, 1, 'active', $3, $4::numeric, $5::numeric, $6, $7, $8, $9, $10, $11,
                COALESCE($12::uuid, gen_random_uuid()), COALESCE($13::timestamptz, now()),
                $14, $15, $16, $17, $18, $19, $20, $21::jsonb, $22::jsonb, $23::timestamptz,
                CASE WHEN $6 = 'wear' AND $4::numeric >= 1 THEN COALESCE($24::timestamptz, now()) ELSE NULL END)
       RETURNING instance_id, wear_float, acquisition_float, wear_class, repair_count, item_quality, paint_index, paint_seed,
                 acquisition_season, acquired_at, favorite, protected, nickname, binding, mastery_xp, mastery_level,
                 use_count, traits, provenance, last_used_at, broken_at`,
      [steamId, cleanId, source, wearFloat, acquisitionFloat, wearClass,
        Math.max(0, Number(requested.repairCount) || 0), quality, paintIndex, paintSeed,
        requested.acquisitionSeason || 'Season 0', requested.instanceId || null, requested.acquiredAt || null,
        requested.favorite === true, requested.protected === true, String(requested.nickname || '').trim().slice(0, 32) || null,
        ['unbound', 'account', 'game'].includes(requested.binding) ? requested.binding : 'unbound',
        Math.max(0, Number(requested.masteryXp) || 0), Math.max(1, Math.min(100, Number(requested.masteryLevel) || inventoryMasteryLevel(requested.masteryXp))),
        Math.max(0, Number(requested.useCount) || 0), JSON.stringify(requested.traits || {}),
        JSON.stringify(requested.provenance || { origin: source, firstOwner: steamId }), requested.lastUsedAt || null, requested.brokenAt || null]
    );
    const state = inventoryState(result.rows[0]);
    granted.push(state);
    await client.query(
      `INSERT INTO inventory_discoveries
       (steam_id, item_id, first_acquired_at, last_acquired_at, acquisition_count, mastery_peak)
       VALUES ($1, $2, COALESCE($3::timestamptz, now()), now(), 1, $4)
       ON CONFLICT (steam_id, item_id) DO UPDATE
       SET last_acquired_at = now(), acquisition_count = inventory_discoveries.acquisition_count + 1,
           mastery_peak = GREATEST(inventory_discoveries.mastery_peak, EXCLUDED.mastery_peak)`,
      [steamId, cleanId, state.acquiredAt, state.masteryLevel]
    );
    await client.query(
      `INSERT INTO inventory_events (steam_id, instance_id, item_id, event_type, event_data)
       VALUES ($1, $2, $3, 'acquired', $4::jsonb)`,
      [steamId, state.instanceId, cleanId, JSON.stringify({ source, quality: state.quality })]
    );
  }
  return granted;
}

async function applyInventoryWear(client, steamId, itemIds, amount) {
  const ids = [...new Set((Array.isArray(itemIds) ? itemIds : [itemIds])
    .map(cleanItemId)
    .filter(itemId => itemId && isEconomyInventoryItem(itemId)))];
  let wear = Math.max(0, Math.min(0.1, Number(amount) || 0));
  if (!ids.length || wear <= 0) return [];
  const masteryGain = Math.max(1, Math.round(wear * 1000));
  const mastery = await client.query(
    `WITH targets AS (
       SELECT DISTINCT ON (item_id) id
       FROM user_inventory
       WHERE steam_id = $1 AND item_id = ANY($2::text[]) AND status = 'active' AND quantity > 0
       ORDER BY item_id, updated_at ASC
     )
     UPDATE user_inventory ui
     SET mastery_xp = ui.mastery_xp + $3::bigint,
         mastery_level = LEAST(100, 1 + FLOOR(SQRT((ui.mastery_xp + $3::bigint) / 10.0)))::integer,
         use_count = ui.use_count + 1,
         last_used_at = NOW(),
         updated_at = NOW()
     FROM targets
     WHERE ui.id = targets.id
     RETURNING ui.item_id, ui.instance_id, ui.mastery_xp, ui.mastery_level, ui.use_count, ui.last_used_at`,
    [steamId, ids, masteryGain]
  );
  for (const row of mastery.rows) {
    await client.query(
      `INSERT INTO inventory_discoveries (steam_id, item_id, mastery_peak)
       VALUES ($1, $2, $3)
       ON CONFLICT (steam_id, item_id) DO UPDATE
       SET mastery_peak = GREATEST(inventory_discoveries.mastery_peak, EXCLUDED.mastery_peak)`,
      [steamId, row.item_id, row.mastery_level]
    );
  }
  const guard = await client.query(
    `SELECT multiplier FROM active_effects
     WHERE steam_id = $1 AND effect_type = 'wear_guard' AND expires_at > NOW() AND remaining_uses > 0
     LIMIT 1`,
    [steamId]
  );
  if (guard.rows.length) {
    wear *= Math.max(0.1, Math.min(1, Number(guard.rows[0].multiplier) || 0.5));
    await client.query(
      `UPDATE active_effects
       SET remaining_uses = GREATEST(0, remaining_uses - 1)
       WHERE steam_id = $1 AND effect_type = 'wear_guard'`,
      [steamId]
    );
  }
  const result = await client.query(
    `WITH targets AS (
       SELECT DISTINCT ON (item_id) id
       FROM user_inventory
       WHERE steam_id = $1 AND item_id = ANY($2::text[]) AND status = 'active'
         AND quantity > 0 AND wear_class = 'wear' AND item_quality IN ('standard', 'haunted_standard')
       ORDER BY item_id, updated_at ASC
     )
     UPDATE user_inventory ui
     SET wear_float = LEAST(1, ui.wear_float + CASE WHEN ui.item_quality = 'haunted_standard' THEN $3::numeric / 2 ELSE $3::numeric END),
         broken_at = CASE
           WHEN LEAST(1, ui.wear_float + CASE WHEN ui.item_quality = 'haunted_standard' THEN $3::numeric / 2 ELSE $3::numeric END) >= 1
             THEN COALESCE(ui.broken_at, NOW())
           ELSE NULL
         END,
         updated_at = NOW()
     FROM targets
     WHERE ui.id = targets.id
     RETURNING ui.item_id, ui.instance_id, ui.wear_float, ui.broken_at`,
    [steamId, ids, wear]
  );
  const wornByInstance = new Map(result.rows.map(row => [row.instance_id, row]));
  return mastery.rows.map(row => ({ ...row, ...(wornByInstance.get(row.instance_id) || {}) }));
}

async function applyEquippedWear(client, steamId, slots, amount) {
  const slotColumns = {
    ball: 'ball_item_id',
    trail: 'trail_item_id',
    cue: 'cue_item_id',
    cue_ball: 'cue_ball_item_id',
    felt: 'felt_item_id'
  };
  const columns = [...new Set((slots || []).map(slot => slotColumns[slot]).filter(Boolean))];
  if (!columns.length) return [];
  const loadout = await client.query(`SELECT ${columns.join(', ')} FROM user_loadout WHERE steam_id = $1`, [steamId]);
  if (!loadout.rows.length) return [];
  return applyInventoryWear(client, steamId, columns.map(column => loadout.rows[0][column]), amount);
}

function getSafeReturnTo(value) {
  const fallback = FRONTEND_URL.replace(/\/+$/, '');
  if (!value) return fallback;
  try {
    const parsed = new URL(value);
    if (!isAllowedOrigin(parsed.origin)) return fallback;
    parsed.searchParams.delete('token');
    parsed.searchParams.delete('error');
    parsed.searchParams.delete('detail');
    return parsed.toString().replace(/\/+$/, '');
  } catch (err) {
    return fallback;
  }
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  const prefix = `${name}=`;
  const match = header.split(';').map(part => part.trim()).find(part => part.startsWith(prefix));
  if (!match) return null;
  try {
    return decodeURIComponent(match.slice(prefix.length));
  } catch (err) {
    return null;
  }
}

function firstHeaderValue(value) {
  if (Array.isArray(value)) return value[0] || '';
  return String(value || '');
}

function cleanClientIp(value) {
  const raw = String(value || '').split(',')[0].trim();
  if (!raw) return null;
  return raw.replace(/^::ffff:/, '').replace(/^\[|\]$/g, '').slice(0, 80);
}

function requestClientIp(req) {
  if (!req) return null;
  return cleanClientIp(
    firstHeaderValue(req.headers?.['cf-connecting-ip'])
    || firstHeaderValue(req.headers?.['x-real-ip'])
    || firstHeaderValue(req.headers?.['x-forwarded-for'])
    || req.ip
    || req.socket?.remoteAddress
  );
}

function browserNameFromUserAgent(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return 'Unknown browser';
  if (/Edg\//i.test(ua)) return 'Microsoft Edge';
  if (/(OPR|Opera)\//i.test(ua)) return 'Opera';
  if (/Firefox\/|FxiOS\//i.test(ua)) return 'Firefox';
  if (/CriOS\//i.test(ua)) return 'Chrome';
  if (/Chrome\/|Chromium\//i.test(ua)) return 'Chrome';
  if (/Safari\//i.test(ua)) return 'Safari';
  return 'Browser';
}

function deviceNameFromUserAgent(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return 'Unknown device';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows NT/i.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Device';
}

function sessionMetadataFromRequest(req) {
  const userAgent = firstHeaderValue(req?.headers?.['user-agent']).slice(0, 512) || null;
  return {
    userAgent,
    ipAddress: requestClientIp(req),
    browserName: userAgent ? browserNameFromUserAgent(userAgent) : null,
    deviceName: userAgent ? deviceNameFromUserAgent(userAgent) : null
  };
}

function authReturnCookieOptions(includeMaxAge = true) {
  const options = {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production'
  };
  if (includeMaxAge) options.maxAge = 10 * 60 * 1000;
  return options;
}

function authSessionCookieOptions(includeMaxAge = true) {
  const options = {
    httpOnly: true,
    sameSite: 'none',
    secure: process.env.NODE_ENV === 'production' || API_ORIGIN.startsWith('https://'),
    path: '/'
  };
  if (includeMaxAge) options.maxAge = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
  return options;
}

function adultSessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: process.env.NODE_ENV === 'production' || API_ORIGIN.startsWith('https://') ? 'none' : 'lax',
    secure: process.env.NODE_ENV === 'production' || API_ORIGIN.startsWith('https://'),
    path: '/'
  };
}

function adultSessionTokenHash(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('base64url');
}

function signAdultSessionProof(accountId, token, expiresAt = Date.now() + ADULT_SESSION_TTL_MS) {
  const payload = Buffer.from(JSON.stringify({
    accountId: String(accountId || ''),
    session: adultSessionTokenHash(token),
    expiresAt
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', SESSION_COOKIE_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function adultSessionProofIsValid(proof, accountId, token) {
  const [payload, suppliedSignature, ...extra] = String(proof || '').split('.');
  if (!payload || !suppliedSignature || extra.length || !accountId || !token) return false;
  const expectedSignature = crypto.createHmac('sha256', SESSION_COOKIE_SECRET).update(payload).digest('base64url');
  const supplied = Buffer.from(suppliedSignature);
  const expected = Buffer.from(expectedSignature);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed.accountId === String(accountId)
      && parsed.session === adultSessionTokenHash(token)
      && Number(parsed.expiresAt) > Date.now()
      && Number(parsed.expiresAt) <= Date.now() + ADULT_SESSION_TTL_MS + 60000;
  } catch (err) {
    return false;
  }
}

function adultSessionProofFromRequest(req) {
  return String(req.headers?.['x-adult-session'] || readCookie(req, ADULT_SESSION_COOKIE) || '');
}

function setAdultSessionCookie(res, proof) {
  if (proof) res.cookie(ADULT_SESSION_COOKIE, proof, adultSessionCookieOptions());
}

function clearAdultSessionCookie(res) {
  res.clearCookie(ADULT_SESSION_COOKIE, adultSessionCookieOptions());
}

function issueAuthLinkTicket(accountId, provider, adultVerified = false) {
  const ticket = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  for (const [key, value] of authLinkTickets.entries()) {
    if (!value || value.expiresAt <= now) authLinkTickets.delete(key);
  }
  authLinkTickets.set(ticket, {
    accountId: String(accountId),
    provider: normalizeProvider(provider),
    adultVerified: adultVerified === true,
    expiresAt: now + AUTH_LINK_TICKET_TTL_MS
  });
  return ticket;
}

function consumeAuthLinkTicket(value, provider) {
  const ticket = String(value || '');
  const entry = authLinkTickets.get(ticket);
  if (ticket) authLinkTickets.delete(ticket);
  if (!entry || entry.expiresAt <= Date.now() || entry.provider !== normalizeProvider(provider)) return null;
  return entry;
}

function setAuthSessionCookie(res, token) {
  if (token) res.cookie(SESSION_TOKEN_COOKIE, token, authSessionCookieOptions());
}

function clearAuthSessionCookie(res) {
  res.clearCookie(SESSION_TOKEN_COOKIE, authSessionCookieOptions(false));
  clearAdultSessionCookie(res);
}

function redirectWithParams(base, params) {
  const url = new URL(getSafeReturnTo(base));
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, value);
  }
  return url.toString();
}

function classifyAuthError(error) {
  if (!error) return 'login_failed';
  const message = String(error.message || '');
  const constraint = String(error.constraint || '');
  const detail = String(error.detail || '');
  const conflictText = `${constraint} ${detail} ${message}`;
  if (error.code === '22001') return 'account_id_schema_too_short';
  if (error.code === 'ACCOUNT_DELETED' || /account has been deleted|account was deleted/i.test(message)) return 'account_deleted';
  if (error.code === '23503') return 'auth_reference_failed';
  if (error.code === '23505' && /auth_identities|provider_user_id|provider/i.test(conflictText)) return 'identity_already_linked';
  if (error.code === '23505') return 'login_failed';
  if (/Steam OpenID validation|Invalid Steam/i.test(message)) return 'steam_validation_failed';
  if (/Auth schema/i.test(message)) return 'auth_schema_failed';
  return 'login_failed';
}

function isWebSessionSteamUniqueError(error) {
  if (!error || error.code !== '23505') return false;
  const text = `${error.constraint || ''} ${error.detail || ''} ${error.message || ''}`;
  return /web_sessions.*steam_id|web_sessions_steam_id_key|steam_id/i.test(text);
}

function authErrorResponse(error) {
  const code = classifyAuthError(error);
  if (code === 'account_id_schema_too_short') {
    return {
      code,
      error: 'Auth account IDs are still too short in the database. Run support/start-up.sql and redeploy.'
    };
  }
  if (code === 'identity_already_linked') {
    return { code, error: 'That external account is already linked to another account.' };
  }
  if (code === 'auth_reference_failed') {
    return { code, error: 'Auth identity could not attach to a player account.' };
  }
  if (code === 'auth_schema_failed') {
    return { code, error: 'Auth schema is not ready.' };
  }
  if (code === 'account_deleted') {
    return { code, error: 'This account was deleted and its UID is now a tombstone.' };
  }
  return { code, error: 'Could not complete sign-in.' };
}

async function withSavepoint(client, name, fn) {
  await client.query(`SAVEPOINT ${name}`);
  try {
    const result = await fn();
    await client.query(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (err) {
    await client.query(`ROLLBACK TO SAVEPOINT ${name}`).catch(() => {});
    await client.query(`RELEASE SAVEPOINT ${name}`).catch(() => {});
    throw err;
  }
}

async function getLinkedSteamId(accountId, client = pool) {
  if (isValidSteamId(accountId)) return accountId;
  const result = await client.query(
    `SELECT provider_user_id
     FROM auth_identities
     WHERE account_id = $1 AND provider = 'steam'
     ORDER BY last_login_at DESC
     LIMIT 1`,
    [accountId]
  );
  return result.rows[0]?.provider_user_id || null;
}

async function getAccountIdForSteamInventory(steamInventoryId, client = pool) {
  if (!isValidSteamId(steamInventoryId)) return steamInventoryId;
  try {
    const result = await client.query(
      `SELECT account_id
       FROM auth_identities
       WHERE provider = 'steam' AND provider_user_id = $1
       ORDER BY last_login_at DESC NULLS LAST, linked_at DESC NULLS LAST
       LIMIT 1`,
      [steamInventoryId]
    );
    return result.rows[0]?.account_id || steamInventoryId;
  } catch (err) {
    return steamInventoryId;
  }
}

function sanitizeChatBody(value) {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CHAT_MAX_BODY_LENGTH);
}

function normalizeChatChannel(value) {
  const channel = String(value || 'general').trim().toLowerCase().replace(/^#/, '').replace(/[^a-z0-9_-]/g, '');
  return CHAT_CHANNELS.has(channel) ? channel : 'general';
}

function chatThreadFromInput(input = {}, viewerId = null) {
  const rawRecipient = String(input.recipientSteamId || input.recipient_steam_id || input.dm || '').trim();
  if (rawRecipient) {
    return {
      channel: 'dm',
      recipientSteamId: rawRecipient,
      isDm: true
    };
  }
  return {
    channel: normalizeChatChannel(input.channel),
    recipientSteamId: null,
    isDm: false
  };
}

function chatMessageVisibleTo(message = {}, viewerId = null) {
  const senderId = String(message.steamId || message.steam_id || '');
  const recipientId = String(message.recipientSteamId || message.recipient_steam_id || '');
  if (!recipientId) return true;
  return !!viewerId && (senderId === String(viewerId) || recipientId === String(viewerId));
}

function chatClientCanSee(client, message) {
  if (!client?.chatJoined) return false;
  if (!chatMessageVisibleTo(message, client.steamId || null)) return false;
  const senderId = String(message.steamId || message.steam_id || '');
  const recipientId = String(message.recipientSteamId || '');
  if (recipientId) {
    if (client.chatChannel !== 'dm') return false;
    const activeRecipient = String(client.chatRecipientSteamId || '');
    return (String(client.steamId || '') === senderId && activeRecipient === recipientId)
      || (String(client.steamId || '') === recipientId && activeRecipient === senderId);
  }
  const activeChannel = normalizeChatChannel(client.chatChannel || 'general');
  if (activeChannel === CHAT_NSFW_CHANNEL && !adultSessionProofIsValid(client.adultSessionProof, client.steamId, client.sessionToken)) return false;
  return activeChannel === normalizeChatChannel(message.channel || 'general');
}

function extractChatLinks(body) {
  return [...String(body || '').matchAll(CHAT_LINK_RE)]
    .map(match => String(match[0] || '').replace(/[),.;!?]+$/g, '').slice(0, 300))
    .filter(Boolean)
    .slice(0, 8);
}

function sanitizeChatGifUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return '';
    if (!CHAT_ALLOWED_GIF_HOSTS.has(url.hostname.toLowerCase())) return '';
    return url.toString().slice(0, 500);
  } catch (err) {
    return '';
  }
}

async function loadChatBlockedTerms(client = pool) {
  const now = Date.now();
  if (chatBlockedTermsCache.expiresAt > now) return chatBlockedTermsCache.terms;
  try {
    const result = await client.query(
      `SELECT term
       FROM chat_blocked_terms
       WHERE enabled = true
       ORDER BY length(term) DESC
       LIMIT 500`
    );
    const terms = result.rows
      .map(row => String(row.term || '').trim().toLowerCase())
      .filter(term => term.length >= 2);
    chatBlockedTermsCache = { expiresAt: now + CHAT_MODERATION_CACHE_MS, terms };
    return terms;
  } catch (err) {
    return chatBlockedTermsCache.terms || [];
  }
}

function chatTextContainsBlockedTerm(text, terms) {
  const normalized = String(text || '').toLowerCase();
  return (terms || []).some(term => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = /^[a-z0-9_ -]+$/i.test(term)
      ? new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i')
      : new RegExp(escaped, 'i');
    return pattern.test(normalized);
  });
}

async function ensureChatCanPost(accountId, client = pool) {
  const ban = await client.query(
    `SELECT reason, expires_at
     FROM chat_bans
     WHERE steam_id = $1
       AND (expires_at IS NULL OR expires_at > NOW())
     LIMIT 1`,
    [accountId]
  );
  if (ban.rows.length) {
    const err = new Error('Chat access is restricted.');
    err.statusCode = 403;
    throw err;
  }
}

async function ensureChatThreadAllowed(accountId, thread, client = pool, adultAccess = false) {
  if (thread.isDm) {
    if (!isValidPlayerId(thread.recipientSteamId) || thread.recipientSteamId === accountId) {
      const err = new Error('Choose a valid DM recipient.');
      err.statusCode = 400;
      throw err;
    }
    const recipient = await client.query('SELECT steam_id FROM players WHERE steam_id = $1 LIMIT 1', [thread.recipientSteamId]);
    if (!recipient.rows.length) {
      const err = new Error('DM recipient not found.');
      err.statusCode = 404;
      throw err;
    }
    return;
  }
  if (thread.channel === CHAT_NSFW_CHANNEL && adultAccess !== true) {
    const err = new Error('18+ access is required for #nsfw.');
    err.statusCode = 403;
    throw err;
  }
}

async function ensureChatMessageAdultAccess(messageId, adultAccess, client = pool) {
  const result = await client.query(
    'SELECT channel, recipient_steam_id FROM chat_messages WHERE id = $1 LIMIT 1',
    [messageId]
  );
  const row = result.rows[0];
  if (row && !row.recipient_steam_id && normalizeChatChannel(row.channel) === CHAT_NSFW_CHANNEL && adultAccess !== true) {
    const err = new Error('18+ access is required for #nsfw.');
    err.statusCode = 403;
    throw err;
  }
}

async function moderateChatBody(accountId, body, options = {}, client = pool) {
  const cleanBody = sanitizeChatBody(body);
  const gifUrl = sanitizeChatGifUrl(options.gifUrl || options.gif_url);
  if (!cleanBody && !gifUrl) {
    const err = new Error('Message is empty');
    err.statusCode = 400;
    throw err;
  }
  const links = extractChatLinks(cleanBody);
  if (links.length) {
    const err = new Error('External links are not allowed in chat.');
    err.statusCode = 400;
    throw err;
  }
  const blockedTerms = await loadChatBlockedTerms(client);
  if (chatTextContainsBlockedTerm(cleanBody, blockedTerms)) {
    const err = new Error('Message blocked by chat moderation.');
    err.statusCode = 400;
    throw err;
  }
  return {
    body: cleanBody,
    gifUrl,
    linkUrls: links,
    moderationStatus: 'visible',
    moderationReason: null
  };
}

async function isChatModerator(accountId, capability = 'can_moderate', client = pool) {
  if (!accountId) return false;
  const column = capability === 'can_ban' ? 'can_ban' : 'can_moderate';
  const result = await client.query(
    `SELECT ${column} AS allowed
     FROM chat_moderators
     WHERE steam_id = $1
     LIMIT 1`,
    [accountId]
  );
  return result.rows[0]?.allowed === true;
}

async function requireChatModerator(req, res, next) {
  try {
    if (!(await isChatModerator(req.steamId, 'can_moderate'))) {
      return res.status(403).json({ error: 'Chat moderator permission required' });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: 'Chat moderation unavailable' });
  }
}

function publicChatGifPayload(url, title = '', provider = 'gif') {
  const gifUrl = sanitizeChatGifUrl(url);
  if (!gifUrl) return null;
  return {
    url: gifUrl,
    title: String(title || 'GIF').slice(0, 80),
    provider
  };
}

async function searchChatGifs(query) {
  const q = String(query || '').trim().slice(0, 50);
  if (!q) return { gifs: [] };
  const giphyKey = process.env.GIPHY_API_KEY || process.env.CHAT_GIPHY_API_KEY || '';
  const tenorKey = process.env.TENOR_API_KEY || process.env.CHAT_TENOR_API_KEY || '';
  if (giphyKey) {
    const url = new URL('https://api.giphy.com/v1/gifs/search');
    url.searchParams.set('api_key', giphyKey);
    url.searchParams.set('q', q);
    url.searchParams.set('limit', String(CHAT_GIF_SEARCH_LIMIT));
    url.searchParams.set('rating', 'pg-13');
    const response = await fetch(url, { headers: { 'User-Agent': 'OmertaChat/1.0 (+https://illicit.page)' } });
    if (!response.ok) throw new Error(`GIPHY returned HTTP ${response.status}`);
    const data = await response.json();
    const gifs = (Array.isArray(data.data) ? data.data : [])
      .map(item => publicChatGifPayload(
        item?.images?.fixed_height_small?.url || item?.images?.fixed_width_small?.url || item?.images?.downsized?.url || item?.images?.original?.url,
        item?.title,
        'giphy'
      ))
      .filter(Boolean);
    return { gifs, provider: 'giphy' };
  }
  if (tenorKey) {
    const url = new URL('https://tenor.googleapis.com/v2/search');
    url.searchParams.set('key', tenorKey);
    url.searchParams.set('client_key', 'illicit_page_chat');
    url.searchParams.set('q', q);
    url.searchParams.set('limit', String(CHAT_GIF_SEARCH_LIMIT));
    url.searchParams.set('media_filter', 'tinygif,gif');
    const response = await fetch(url, { headers: { 'User-Agent': 'OmertaChat/1.0 (+https://illicit.page)' } });
    if (!response.ok) throw new Error(`Tenor returned HTTP ${response.status}`);
    const data = await response.json();
    const gifs = (Array.isArray(data.results) ? data.results : [])
      .map(item => publicChatGifPayload(
        item?.media_formats?.tinygif?.url || item?.media_formats?.gif?.url,
        item?.content_description,
        'tenor'
      ))
      .filter(Boolean);
    return { gifs, provider: 'tenor' };
  }
  return { gifs: [], needsKey: true };
}

function chatMessagePayload(row = {}) {
  const steamId = String(row.steam_id || '');
  const recipientSteamId = String(row.recipient_steam_id || '');
  const username = String(row.username || row.login_username || (steamId ? 'Steam User' : 'Deleted User')).slice(0, 80);
  const body = String(row.body || '');
  let rawEmotes = Array.isArray(row.emotes) ? row.emotes : [];
  if (!rawEmotes.length && typeof row.emotes === 'string') {
    try {
      const parsed = JSON.parse(row.emotes);
      rawEmotes = Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      rawEmotes = [];
    }
  }
  let linkUrls = Array.isArray(row.link_urls) ? row.link_urls : [];
  if (!linkUrls.length && typeof row.link_urls === 'string') {
    try {
      const parsed = JSON.parse(row.link_urls);
      linkUrls = Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      linkUrls = [];
    }
  }
  const messageEmotes = mergeChatEmotes(rawEmotes);
  return {
    id: Number(row.id) || 0,
    steamId,
    channel: recipientSteamId ? 'dm' : normalizeChatChannel(row.channel),
    recipientSteamId,
    messageKind: String(row.message_kind || 'message'),
    body,
    emotes: messageEmotes,
    gifUrl: sanitizeChatGifUrl(row.gif_url),
    linkUrls,
    moderationStatus: row.moderation_status || 'visible',
    createdAt: row.created_at || null,
    editedAt: row.edited_at || null,
    reactions: Array.isArray(row.reactions) ? row.reactions : [],
    user: {
      steamId,
      username,
      avatar: row.avatar || null,
      profileUsername: row.vanity_slug || row.login_username || username,
      profileNameColor: sanitizeProfileNameColor(row.profile_name_color),
      profileNameFont: sanitizeProfileNameFont(row.profile_name_font),
      uid: row.uid || null
    }
  };
}

async function attachChatReactions(messages = [], viewerId = null, client = pool) {
  const ids = messages.map(message => Number(message.id)).filter(Number.isFinite);
  if (!ids.length) return messages;
  const result = await client.query(
    `SELECT message_id,
            emote_name,
            MAX(emote_code) AS emote_code,
            MAX(icon_url) AS icon_url,
            COUNT(*)::int AS count,
            BOOL_OR(steam_id = $2) AS reacted_by_me
     FROM chat_reactions
     WHERE message_id = ANY($1::bigint[])
     GROUP BY message_id, emote_name
     ORDER BY message_id ASC, count DESC, emote_name ASC`,
    [ids, viewerId || '']
  );
  const byMessage = new Map();
  for (const row of result.rows) {
    const name = normalizeEmoteName(row.emote_name);
    if (!name) continue;
    const reaction = {
      name,
      code: row.emote_code || (name === 'b1' ? ':B1:' : `:${name}:`),
      iconUrl: chatProviderImageUrl(row.icon_url, name.startsWith('twitch_') ? 'twitch' : name.startsWith('kick_') ? 'kick' : 'steam') || steamEmoteFallbackUrl(name),
      count: Number(row.count) || 0,
      reactedByMe: row.reacted_by_me === true
    };
    if (!byMessage.has(Number(row.message_id))) byMessage.set(Number(row.message_id), []);
    byMessage.get(Number(row.message_id)).push(reaction);
  }
  messages.forEach(message => {
    message.reactions = byMessage.get(Number(message.id)) || [];
  });
  return messages;
}

async function loadSingleChatMessage(messageId, viewerId = null, client = pool) {
  const result = await client.query(
    `SELECT cm.id, cm.steam_id, cm.channel, cm.recipient_steam_id, cm.message_kind,
            cm.body, cm.emotes, cm.gif_url, cm.link_urls, cm.moderation_status,
            cm.created_at, cm.edited_at,
            p.username, p.login_username, p.avatar, p.vanity_slug, p.uid,
            us.settings->>'profileNameColor' AS profile_name_color,
            us.settings->>'profileNameFont' AS profile_name_font
     FROM chat_messages cm
     LEFT JOIN players p ON p.steam_id = cm.steam_id
     LEFT JOIN user_settings us ON us.steam_id = cm.steam_id
     WHERE cm.id = $1
       AND cm.deleted_at IS NULL
       AND cm.moderation_status = 'visible'
       AND (
         cm.recipient_steam_id IS NULL
         OR cm.steam_id = $2
         OR cm.recipient_steam_id = $2
       )
     LIMIT 1`,
    [messageId, viewerId || '']
  );
  if (!result.rows.length) return null;
  const messages = await attachChatReactions(result.rows.map(chatMessagePayload), viewerId, client);
  return messages[0] || null;
}

async function loadChatMessages(limit = CHAT_HISTORY_LIMIT, beforeId = null, client = pool, viewerId = null, threadInput = {}) {
  const safeLimit = Math.max(1, Math.min(CHAT_HISTORY_LIMIT, parseInt(limit, 10) || CHAT_HISTORY_LIMIT));
  const thread = chatThreadFromInput(threadInput, viewerId);
  const beforeClause = Number.isFinite(Number(beforeId)) && Number(beforeId) > 0 ? 'AND cm.id < $2' : '';
  const params = beforeClause ? [safeLimit, Number(beforeId)] : [safeLimit];
  let visibilityClause = '';
  if (thread.isDm) {
    if (!viewerId || !isValidPlayerId(thread.recipientSteamId)) return [];
    visibilityClause = `(
      (cm.steam_id = $${params.length + 1} AND cm.recipient_steam_id = $${params.length + 2})
      OR (cm.steam_id = $${params.length + 2} AND cm.recipient_steam_id = $${params.length + 1})
    )`;
    params.push(viewerId, thread.recipientSteamId);
  } else {
    visibilityClause = `cm.recipient_steam_id IS NULL AND cm.channel = $${params.length + 1}`;
    params.push(thread.channel);
  }
  const result = await client.query(
    `SELECT *
     FROM (
        SELECT cm.id, cm.steam_id, cm.channel, cm.recipient_steam_id, cm.message_kind,
               cm.body, cm.emotes, cm.gif_url, cm.link_urls, cm.moderation_status,
               cm.created_at, cm.edited_at,
               p.username, p.login_username, p.avatar, p.vanity_slug, p.uid,
               us.settings->>'profileNameColor' AS profile_name_color,
               us.settings->>'profileNameFont' AS profile_name_font
        FROM chat_messages cm
       LEFT JOIN players p ON p.steam_id = cm.steam_id
       LEFT JOIN user_settings us ON us.steam_id = cm.steam_id
       WHERE cm.deleted_at IS NULL
       AND cm.moderation_status = 'visible'
       AND ${visibilityClause}
       ${beforeClause}
       ORDER BY cm.id DESC
       LIMIT $1
     ) rows
     ORDER BY id ASC`,
    params
  );
  return attachChatReactions(result.rows.map(chatMessagePayload), viewerId, client);
}

async function loadChatEmoteRows(accountId, client = pool) {
  if (!accountId) return [];
  const result = await client.query(
    `SELECT emote_name, count, icon_url, market_hash_name
     FROM player_emotes
     WHERE steam_id = $1 AND count > 0
     ORDER BY emote_name ASC
     LIMIT $2`,
    [accountId, CHAT_EMOTE_LIMIT]
  );
  return result.rows.map(publicSteamEmotePayload).filter(Boolean);
}

function chatEmoteNamesFromBody(body) {
  return [...new Set([...String(body || '').matchAll(/:([a-zA-Z0-9_]{1,40}):/g)]
    .map(match => normalizeEmoteName(match[1]))
    .filter(Boolean))];
}

function chatEmotesUsedByBody(body, ownedEmotes = []) {
  const owned = new Map((ownedEmotes || []).map(emote => [normalizeEmoteName(emote.name || emote.emote_name), emote]));
  const usedNames = chatEmoteNamesFromBody(body);
  return usedNames.map(name => owned.get(name)).filter(Boolean).slice(0, 20);
}

async function resolveChatEmotesForBody(accountId, body, client = pool) {
  const usedNames = chatEmoteNamesFromBody(body);
  if (!usedNames.length) return [];
  let available = await loadAvailableChatEmotes(accountId, client);
  let usedEmotes = chatEmotesUsedByBody(body, available.emotes);
  let missingNames = usedNames.filter(name => !usedEmotes.some(emote => normalizeEmoteName(emote.name) === name));
  if (!missingNames.length) return usedEmotes;

  const canAutoSync = rateLimit(`chat:emote-autosync:${accountId}`, 5 * 60 * 1000, 1);
  if (!canAutoSync) return usedEmotes;
  if (available.steamLinked && missingNames.some(name => !name.startsWith('twitch_') && !name.startsWith('kick_'))) {
    await refreshAllEmotes(accountId, available.steamInventoryId);
  }
  available = await loadAvailableChatEmotes(accountId, client, {
    forceTwitch: missingNames.some(name => name.startsWith('twitch_'))
  });
  usedEmotes = chatEmotesUsedByBody(body, available.emotes);
  return usedEmotes;
}

async function insertChatMessage(accountId, body, client = pool, options = {}) {
  const thread = chatThreadFromInput(options, accountId);
  await ensureChatCanPost(accountId, client);
  await ensureChatThreadAllowed(accountId, thread, client, options.adultAccess === true);
  const moderation = await moderateChatBody(accountId, body, options, client);
  const usedEmotes = await resolveChatEmotesForBody(accountId, moderation.body, client);
  const messageKind = ['message', 'system', 'trade_offer', 'gif'].includes(String(options.messageKind || options.message_kind || '').toLowerCase())
    ? String(options.messageKind || options.message_kind).toLowerCase()
    : moderation.gifUrl && !moderation.body ? 'gif' : 'message';
  const result = await client.query(
    `INSERT INTO chat_messages
       (steam_id, channel, recipient_steam_id, message_kind, body, emotes, gif_url, link_urls, moderation_status, moderation_reason)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10)
     RETURNING id`,
    [
      accountId,
      thread.isDm ? 'general' : thread.channel,
      thread.isDm ? thread.recipientSteamId : null,
      messageKind,
      moderation.body,
      JSON.stringify(usedEmotes),
      moderation.gifUrl || null,
      JSON.stringify(moderation.linkUrls || []),
      moderation.moderationStatus,
      moderation.moderationReason
    ]
  );
  return loadSingleChatMessage(result.rows[0].id, accountId, client);
}

async function updateChatMessage(accountId, messageId, body, client = pool, options = {}) {
  await ensureChatMessageAdultAccess(messageId, options.adultAccess === true, client);
  const moderation = await moderateChatBody(accountId, body, options, client);
  const usedEmotes = await resolveChatEmotesForBody(accountId, moderation.body, client);
  const result = await client.query(
    `UPDATE chat_messages
     SET body = $3,
         emotes = $4::jsonb,
         gif_url = $5,
         link_urls = $6::jsonb,
         moderation_status = $7,
         moderation_reason = $8,
         edited_at = NOW()
     WHERE id = $1
       AND steam_id = $2
       AND deleted_at IS NULL
       AND message_kind IN ('message', 'gif')
     RETURNING id`,
    [
      messageId,
      accountId,
      moderation.body,
      JSON.stringify(usedEmotes),
      moderation.gifUrl || null,
      JSON.stringify(moderation.linkUrls || []),
      moderation.moderationStatus,
      moderation.moderationReason
    ]
  );
  if (!result.rows.length) {
    const err = new Error('Message not found or not yours');
    err.statusCode = 404;
    throw err;
  }
  return loadSingleChatMessage(messageId, accountId, client);
}

async function deleteChatMessage(accountId, messageId, client = pool, options = {}) {
  await ensureChatMessageAdultAccess(messageId, options.adultAccess === true, client);
  const result = await client.query(
    `UPDATE chat_messages
     SET deleted_at = NOW()
     WHERE id = $1 AND steam_id = $2 AND deleted_at IS NULL
     RETURNING id, steam_id, channel, recipient_steam_id`,
    [messageId, accountId]
  );
  if (!result.rows.length) {
    const err = new Error('Message not found or not yours');
    err.statusCode = 404;
    throw err;
  }
  return {
    id: Number(result.rows[0].id),
    steamId: String(result.rows[0].steam_id || ''),
    channel: result.rows[0].recipient_steam_id ? 'dm' : normalizeChatChannel(result.rows[0].channel),
    recipientSteamId: String(result.rows[0].recipient_steam_id || '')
  };
}

async function resolveChatReactionEmote(accountId, value, client = pool) {
  const name = normalizeEmoteName(value);
  if (!name) {
    const err = new Error('Choose an emote');
    err.statusCode = 400;
    throw err;
  }
  let available = await loadAvailableChatEmotes(accountId, client);
  let owned = available.emotes.find(emote => normalizeEmoteName(emote.name) === name);
  if (!owned && rateLimit(`chat:reaction-emote-sync:${accountId}`, 5 * 60 * 1000, 1)) {
    if (available.steamLinked && !name.startsWith('twitch_') && !name.startsWith('kick_')) {
      await refreshAllEmotes(accountId, available.steamInventoryId);
    }
    available = await loadAvailableChatEmotes(accountId, client, { forceTwitch: name.startsWith('twitch_') });
    owned = available.emotes.find(emote => normalizeEmoteName(emote.name) === name);
  }
  if (!owned) {
    const err = new Error('That emote is not available from your connected Steam, Twitch, or Kick entitlements');
    err.statusCode = 403;
    throw err;
  }
  return owned;
}

async function toggleChatReaction(accountId, messageId, emoteValue, client = pool, options = {}) {
  await ensureChatMessageAdultAccess(messageId, options.adultAccess === true, client);
  const message = await client.query(
    `SELECT id
     FROM chat_messages
     WHERE id = $1
       AND deleted_at IS NULL
       AND moderation_status = 'visible'
       AND (
         recipient_steam_id IS NULL
         OR steam_id = $2
         OR recipient_steam_id = $2
       )
     LIMIT 1`,
    [messageId, accountId]
  );
  if (!message.rows.length) {
    const err = new Error('Message not found');
    err.statusCode = 404;
    throw err;
  }
  const emote = await resolveChatReactionEmote(accountId, emoteValue, client);
  const name = normalizeEmoteName(emote.name);
  const existing = await client.query(
    'DELETE FROM chat_reactions WHERE message_id = $1 AND steam_id = $2 AND emote_name = $3 RETURNING message_id',
    [messageId, accountId, name]
  );
  const removed = existing.rows.length > 0;
  if (!removed) {
    await client.query(
      `INSERT INTO chat_reactions (message_id, steam_id, emote_name, emote_code, icon_url)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (message_id, steam_id, emote_name) DO NOTHING`,
      [messageId, accountId, name, emote.code || `:${name}:`, emote.iconUrl || steamEmoteFallbackUrl(name)]
    );
  }
  const updatedMessage = await loadSingleChatMessage(messageId, accountId, client);
  return { message: updatedMessage, removed };
}

async function getAccountIdentities(accountId, client = pool, publicOnly = false) {
  const [result, settingsResult] = await Promise.all([
    client.query(
    `SELECT provider, provider_user_id, username, avatar, email, display_on_profile, metadata, linked_at, last_login_at
     FROM auth_identities
     WHERE account_id = $1 ${publicOnly ? 'AND display_on_profile = true' : ''}
     ORDER BY provider = 'steam' DESC, provider ASC, last_login_at DESC`,
    [accountId]
    ),
    client.query('SELECT settings -> \'linkedAccountOrder\' AS account_order FROM user_settings WHERE steam_id = $1', [accountId]).catch(() => ({ rows: [] }))
  ]);
  const accountOrder = Array.isArray(settingsResult.rows[0]?.account_order) ? settingsResult.rows[0].account_order : [];
  const orderIndex = new Map(accountOrder.map((key, index) => [String(key), index]));
  return result.rows.map(row => ({
    provider: row.provider,
    providerUserId: row.provider_user_id,
    username: row.username || null,
    avatar: row.avatar || null,
    email: publicOnly ? null : row.email || null,
    displayOnProfile: row.provider === 'google' ? false : row.display_on_profile !== false,
    profileConnections: row.provider === 'google' ? normalizeGoogleProfileConnections(row.metadata) : undefined,
    linkedAt: row.linked_at || null,
    lastLoginAt: row.last_login_at || null,
    profileUrl: publicIdentityUrl({ provider: row.provider, provider_user_id: row.provider_user_id, username: row.username })
  })).sort((a, b) => {
    const aIndex = orderIndex.get(`${a.provider}:${a.providerUserId}`);
    const bIndex = orderIndex.get(`${b.provider}:${b.providerUserId}`);
    if (Number.isInteger(aIndex) || Number.isInteger(bIndex)) return (aIndex ?? 999) - (bIndex ?? 999);
    return a.provider === 'steam' ? -1 : b.provider === 'steam' ? 1 : a.provider.localeCompare(b.provider);
  });
}

async function findAccountByNormalizedEmail(client, emailNormalized, rawEmail = null) {
  if (!emailNormalized) return null;
  const raw = String(rawEmail || emailNormalized).trim().toLowerCase();
  const player = await client.query(
    `SELECT steam_id
     FROM players
     WHERE deleted_at IS NULL
       AND (email_normalized = $1 OR lower(email) = $2)
     ORDER BY last_login_at DESC NULLS LAST, created_at ASC
     LIMIT 1`,
    [emailNormalized, raw]
  );
  if (player.rows[0]?.steam_id) return player.rows[0].steam_id;

  const identity = await client.query(
    `SELECT account_id
     FROM auth_identities
     WHERE email_normalized = $1 OR lower(email) = $2
     ORDER BY last_login_at DESC
     LIMIT 1`,
    [emailNormalized, raw]
  );
  return identity.rows[0]?.account_id || null;
}

async function resolveOAuthAccountId(client, user, options = {}) {
  const provider = normalizeProvider(user.provider);
  const providerUserId = String(user.providerUserId || '');
  if (!provider || !providerUserId) throw new Error('Invalid identity');

  const existingIdentity = await client.query(
    `SELECT ai.account_id, p.steam_id AS existing_player_id, p.deleted_at AS existing_deleted_at
     FROM auth_identities ai
     LEFT JOIN players p ON p.steam_id = ai.account_id
     WHERE ai.provider = $1 AND ai.provider_user_id = $2
     LIMIT 1`,
    [provider, providerUserId]
  );
  if (existingIdentity.rows[0]?.existing_deleted_at) throw accountDeletedError();
  if (existingIdentity.rows[0]?.existing_player_id) {
    if (options.linkAccountId && existingIdentity.rows[0].account_id !== options.linkAccountId) {
      console.warn(`${provider} identity ${providerUserId} already belongs to ${existingIdentity.rows[0].account_id}; signing into that account instead of relinking to ${options.linkAccountId}.`);
    }
    return existingIdentity.rows[0].account_id;
  }
  if (provider === 'steam' && isValidSteamId(providerUserId)) {
    const steamPlayer = await client.query('SELECT steam_id, deleted_at FROM players WHERE steam_id = $1 LIMIT 1', [providerUserId]);
    if (steamPlayer.rows.length > 0) {
      if (steamPlayer.rows[0]?.deleted_at) throw accountDeletedError();
      if (existingIdentity.rows[0]?.account_id && existingIdentity.rows[0].account_id !== providerUserId) {
        console.warn(`Repairing orphaned Steam identity ${providerUserId}; missing account ${existingIdentity.rows[0].account_id}`);
      } else if (options.linkAccountId && options.linkAccountId !== providerUserId) {
        console.warn(`Steam ${providerUserId} has a legacy player row; signing into the Steam account instead of relinking to ${options.linkAccountId}.`);
      }
      return providerUserId;
    }
  }
  if (existingIdentity.rows[0]?.account_id && provider === 'steam' && isValidSteamId(providerUserId)) {
    console.warn(`Repairing orphaned Steam identity ${providerUserId}; missing account ${existingIdentity.rows[0].account_id}`);
    return providerUserId;
  }
  if (existingIdentity.rows[0]?.account_id) return existingIdentity.rows[0].account_id;

  if (options.linkAccountId) {
    const linkedAccount = await client.query('SELECT steam_id FROM players WHERE steam_id = $1 AND deleted_at IS NULL LIMIT 1', [options.linkAccountId]);
    if (linkedAccount.rows.length > 0) return options.linkAccountId;
  }

  // An unverified email claim must never silently sign a visitor into someone
  // else's existing account (account takeover) - only trust it when the
  // provider itself asserts the email is verified.
  if (user.emailVerified) {
    const emailAccount = await findAccountByNormalizedEmail(client, normalizeEmail(user.email), user.email);
    if (emailAccount) return emailAccount;
  }

  const candidateAccountId = user.accountId || cleanAccountId(provider, providerUserId);
  const candidate = await client.query('SELECT deleted_at FROM players WHERE steam_id = $1 LIMIT 1', [candidateAccountId]);
  if (candidate.rows[0]?.deleted_at) throw accountDeletedError();
  return candidateAccountId;
}

async function issueSessionToken(accountId, client = pool, req = null) {
  const token = crypto.randomBytes(48).toString('hex');
  const metadata = sessionMetadataFromRequest(req);
  const insertSession = () => client.query(
    `INSERT INTO web_sessions (
       token, steam_id, created_at, expires_at, last_seen_at,
       user_agent, ip_address, browser_name, device_name
     )
     VALUES ($1, $2, NOW(), NOW() + ($3::int * INTERVAL '1 day'), NOW(), $4, $5, $6, $7)`,
    [
      token,
      accountId,
      SESSION_TTL_DAYS,
      metadata.userAgent,
      metadata.ipAddress,
      metadata.browserName,
      metadata.deviceName
    ]
  );
  if (client !== pool) {
    await client.query('SAVEPOINT sp_issue_session');
    try {
      await insertSession();
      await client.query('RELEASE SAVEPOINT sp_issue_session');
      return token;
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT sp_issue_session').catch(() => {});
      if (!isWebSessionSteamUniqueError(err)) {
        await client.query('RELEASE SAVEPOINT sp_issue_session').catch(() => {});
        throw err;
      }
      console.warn(`Replacing existing session token for ${accountId} because legacy web_sessions.steam_id uniqueness is still present.`);
      await client.query('DELETE FROM web_sessions WHERE steam_id = $1', [accountId]);
      await insertSession();
      await client.query('RELEASE SAVEPOINT sp_issue_session').catch(() => {});
      return token;
    }
  }
  try {
    await insertSession();
  } catch (err) {
    if (!isWebSessionSteamUniqueError(err)) throw err;
    console.warn(`Replacing existing session token for ${accountId} because legacy web_sessions.steam_id uniqueness is still present.`);
    await client.query('DELETE FROM web_sessions WHERE steam_id = $1', [accountId]);
    await insertSession();
  }
  return token;
}

async function saveIdentity(client, accountId, user) {
  const provider = normalizeProvider(user.provider);
  const providerUserId = String(user.providerUserId || '');
  if (!provider || !providerUserId) throw new Error('Invalid identity');
  const email = cleanEmail(user.email);
  const emailNormalized = normalizeEmail(email);
  const identityUsername = user.identityUsername || user.username || null;
  let identityMetadata = user.identityMetadata && typeof user.identityMetadata === 'object' && !Array.isArray(user.identityMetadata)
    ? user.identityMetadata
    : {};
  const displayOnProfile = provider !== 'google';
  if (provider === 'google') {
    const existing = await client.query(
      'SELECT metadata FROM auth_identities WHERE provider = $1 AND provider_user_id = $2 LIMIT 1',
      [provider, providerUserId]
    );
    identityMetadata = mergeGoogleIdentityMetadata(existing.rows[0]?.metadata, identityMetadata);
  }
  await client.query(
    `INSERT INTO auth_identities (provider, provider_user_id, account_id, username, avatar, email, email_normalized, display_on_profile, metadata, linked_at, last_login_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, NOW(), NOW())
     ON CONFLICT (provider, provider_user_id) DO UPDATE
     SET account_id = EXCLUDED.account_id,
         username = EXCLUDED.username,
         avatar = COALESCE(EXCLUDED.avatar, auth_identities.avatar),
         email = COALESCE(EXCLUDED.email, auth_identities.email),
         email_normalized = COALESCE(EXCLUDED.email_normalized, auth_identities.email_normalized),
         display_on_profile = CASE WHEN EXCLUDED.provider = 'google' THEN false ELSE auth_identities.display_on_profile END,
         metadata = CASE WHEN EXCLUDED.provider = 'google' THEN EXCLUDED.metadata ELSE auth_identities.metadata END,
         last_login_at = NOW()`,
    [provider, providerUserId, accountId, identityUsername, user.avatar, email, emailNormalized, displayOnProfile, JSON.stringify(identityMetadata)]
  );
}

async function saveOAuthTokenSet(client, accountId, provider, tokenSet = {}) {
  const normalizedProvider = normalizeProvider(provider);
  if (!normalizedProvider || !accountId) return;
  const accessToken = tokenSet.access_token || tokenSet.accessToken || '';
  const refreshToken = tokenSet.refresh_token || tokenSet.refreshToken || '';
  if (!accessToken && !refreshToken) return;
  const expiresIn = Number(tokenSet.expires_in || tokenSet.expiresIn || 0);
  const expiresAt = expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000) : null;
  const scopes = String(tokenSet.scope || tokenSet.scopes || '').slice(0, 400);
  await client.query(
    `INSERT INTO oauth_tokens (provider, account_id, access_token_cipher, refresh_token_cipher, expires_at, scopes, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (provider, account_id) DO UPDATE
     SET access_token_cipher = COALESCE(EXCLUDED.access_token_cipher, oauth_tokens.access_token_cipher),
         refresh_token_cipher = COALESCE(EXCLUDED.refresh_token_cipher, oauth_tokens.refresh_token_cipher),
         expires_at = EXCLUDED.expires_at,
         scopes = COALESCE(EXCLUDED.scopes, oauth_tokens.scopes),
         updated_at = NOW()`,
    [
      normalizedProvider,
      accountId,
      encryptOAuthToken(accessToken),
      encryptOAuthToken(refreshToken),
      expiresAt,
      scopes || null
    ]
  );
}

const providerTokenRefreshes = new Map();

async function getProviderAccessToken(accountId, provider) {
  const normalizedProvider = normalizeProvider(provider);
  const config = DIRECT_OAUTH_PROVIDERS[normalizedProvider];
  if (!config) throw new Error('Unsupported OAuth provider');
  const result = await pool.query(
    `SELECT access_token_cipher, refresh_token_cipher, expires_at
     FROM oauth_tokens WHERE provider = $1 AND account_id = $2`,
    [normalizedProvider, accountId]
  );
  if (!result.rows.length) throw new Error(`${providerDisplayName(normalizedProvider)} is not linked with API access`);
  const row = result.rows[0];
  const accessToken = decryptOAuthToken(row.access_token_cipher);
  const expiresAt = row.expires_at ? new Date(row.expires_at).getTime() : 0;
  if (accessToken && (!expiresAt || expiresAt > Date.now() + 60000)) return accessToken;
  const refreshKey = `${normalizedProvider}:${accountId}`;
  if (providerTokenRefreshes.has(refreshKey)) return providerTokenRefreshes.get(refreshKey);
  const refreshPromise = (async () => {
    const refreshToken = decryptOAuthToken(row.refresh_token_cipher);
    if (!refreshToken) throw new Error(`${providerDisplayName(normalizedProvider)} authorization expired; link it again`);
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken
    });
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
    if (config.basicAuth) {
      headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`;
    } else {
      if (!config.omitTokenClientId) body.set(config.tokenClientIdParam || 'client_id', config.clientId);
      body.set('client_secret', config.clientSecret);
    }
    const requestBody = config.tokenRequestJson
      ? JSON.stringify(Object.fromEntries(body.entries()))
      : body;
    if (config.tokenRequestJson) headers['Content-Type'] = 'application/json';
    const response = await fetch(config.tokenUrl, {
      method: 'POST',
      headers,
      body: requestBody,
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
    });
    const tokenSet = await response.json().catch(() => ({}));
    if (!response.ok || !tokenSet.access_token) throw new Error(`${providerDisplayName(normalizedProvider)} authorization refresh failed`);
    if (!tokenSet.refresh_token) tokenSet.refresh_token = refreshToken;
    await saveOAuthTokenSet(pool, accountId, normalizedProvider, tokenSet);
    return tokenSet.access_token;
  })();
  providerTokenRefreshes.set(refreshKey, refreshPromise);
  try {
    return await refreshPromise;
  } finally {
    providerTokenRefreshes.delete(refreshKey);
  }
}

async function loadChatProviderIdentities(accountId, client = pool) {
  if (!accountId) return new Map();
  const result = await client.query(
    `SELECT ai.provider, ai.provider_user_id, ai.username, ot.scopes
     FROM auth_identities ai
     LEFT JOIN oauth_tokens ot
       ON ot.account_id = ai.account_id
      AND ot.provider = ai.provider
     WHERE ai.account_id = $1
       AND ai.provider = ANY($2::text[])
     ORDER BY ai.last_login_at DESC NULLS LAST, ai.linked_at DESC NULLS LAST`,
    [accountId, ['steam', 'twitch', 'kick']]
  );
  const identities = new Map();
  for (const row of result.rows) {
    const provider = String(row.provider || '').toLowerCase();
    if (!CHAT_EMOTE_PROVIDERS.has(provider) || identities.has(provider)) continue;
    identities.set(provider, {
      provider,
      providerUserId: String(row.provider_user_id || ''),
      username: String(row.username || ''),
      scopes: String(row.scopes || '')
    });
  }
  return identities;
}

function twitchSubscriptionEmotePayload(item = {}) {
  if (String(item.emote_type || '').toLowerCase() !== 'subscriptions') return null;
  const nativeName = String(item.name || '').trim();
  const providerEmoteId = String(item.id || '').trim();
  const name = normalizeEmoteName(`twitch_${nativeName}`).slice(0, 40);
  if (!nativeName || !providerEmoteId || !name) return null;
  const format = Array.isArray(item.format) && item.format.includes('animated') ? 'animated' : 'static';
  const iconUrl = `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(providerEmoteId)}/${format}/dark/2.0`;
  return publicProviderChatEmotePayload({
    name,
    code: `:${name}:`,
    count: 1,
    iconUrl,
    displayName: nativeName,
    marketHashName: `Twitch subscription emote ${nativeName}`,
    provider: 'twitch',
    providerEmoteId,
    source: 'subscription',
    entitlement: 'subscription'
  });
}

async function loadTwitchSubscriptionEmotes(accountId, identity, options = {}) {
  if (!identity?.providerUserId) return [];
  const cacheKey = `${accountId}:${identity.providerUserId}`;
  const cached = twitchUserEmoteCache.get(cacheKey);
  if (!options.force && cached && cached.expiresAt > Date.now()) return cached.emotes;
  const normalizedScopes = String(identity.scopes || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (normalizedScopes.length && !normalizedScopes.includes('user:read:emotes')) {
    const err = new Error('Reconnect Twitch to approve subscription-emote access.');
    err.code = 'TWITCH_EMOTE_SCOPE_REQUIRED';
    throw err;
  }
  const accessToken = await getProviderAccessToken(accountId, 'twitch');
  const emotes = [];
  let cursor = '';
  for (let page = 0; page < 10; page += 1) {
    const url = new URL('https://api.twitch.tv/helix/chat/emotes/user');
    url.searchParams.set('user_id', identity.providerUserId);
    if (cursor) url.searchParams.set('after', cursor);
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Client-Id': TWITCH_CLIENT_ID,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(response.status === 401
        ? 'Reconnect Twitch to approve subscription-emote access.'
        : `Twitch emotes returned HTTP ${response.status}`);
      err.code = response.status === 401 ? 'TWITCH_EMOTE_SCOPE_REQUIRED' : 'TWITCH_EMOTE_FETCH_FAILED';
      throw err;
    }
    for (const item of Array.isArray(payload.data) ? payload.data : []) {
      const emote = twitchSubscriptionEmotePayload(item);
      if (emote) emotes.push(emote);
    }
    cursor = String(payload.pagination?.cursor || '');
    if (!cursor || emotes.length >= CHAT_EMOTE_LIMIT) break;
  }
  const merged = mergeChatEmotes(emotes).slice(0, CHAT_EMOTE_LIMIT);
  twitchUserEmoteCache.set(cacheKey, { emotes: merged, expiresAt: Date.now() + CHAT_PROVIDER_EMOTE_CACHE_MS });
  return merged;
}

async function loadAvailableChatEmotes(accountId, client = pool, options = {}) {
  const identities = await loadChatProviderIdentities(accountId, client);
  const steamInventoryId = await getLinkedSteamId(accountId, client).catch(() => null);
  const steamLinked = isValidSteamId(steamInventoryId);
  const steamOwned = steamLinked ? await loadChatEmoteRows(accountId, client).catch(() => []) : [];
  const steamEmotes = steamLinked ? mergeChatEmotes(steamConnectionChatEmotes(), steamOwned) : [];
  const twitchIdentity = identities.get('twitch');
  let twitchEmotes = [];
  let twitch = { state: twitchIdentity ? 'ready' : 'needs_link', ownedCount: 0, availableCount: 0, error: null };
  if (twitchIdentity) {
    try {
      twitchEmotes = await loadTwitchSubscriptionEmotes(accountId, twitchIdentity, { force: options.forceTwitch === true });
      twitch = { state: 'ready', ownedCount: twitchEmotes.length, availableCount: twitchEmotes.length, error: null };
    } catch (err) {
      twitch = {
        state: err.code === 'TWITCH_EMOTE_SCOPE_REQUIRED' ? 'needs_reconnect' : 'degraded',
        ownedCount: 0,
        availableCount: 0,
        error: err.message || 'Twitch subscription emotes are unavailable.'
      };
    }
  }
  const kickLinked = identities.has('kick');
  const kick = kickLinked
    ? {
        state: 'api_unavailable',
        ownedCount: 0,
        availableCount: 0,
        error: 'Kick does not expose viewer subscription emotes through its public API yet.'
      }
    : { state: 'needs_link', ownedCount: 0, availableCount: 0, error: null };
  return {
    emotes: mergeChatEmotes(steamEmotes, twitchEmotes),
    steamInventoryId: steamLinked ? steamInventoryId : null,
    steamLinked,
    steamOwnedCount: steamOwned.length,
    steamAvailableCount: steamEmotes.length,
    twitch,
    kick
  };
}

function chasterDateValue(lock, keys) {
  for (const key of keys) {
    const value = lock?.[key];
    if (!value) continue;
    const numeric = Number(value);
    const normalized = Number.isFinite(numeric) && numeric > 0 && numeric < 1000000000000 ? numeric * 1000 : value;
    const date = new Date(normalized);
    if (Number.isFinite(date.getTime())) return date;
  }
  return null;
}

function normalizeChasterPublicProfile(value) {
  const source = value && typeof value === 'object' ? value : {};
  const id = String(source._id || source.id || source.userId || '').trim();
  const username = String(source.username || source.displayName || source.name || '').trim();
  const avatarUrl = String(source.avatarUrl || source.avatar || source.picture || '').trim();
  if (!id && !username) return {};
  return {
    id: id.slice(0, 160) || null,
    username: username.slice(0, 120) || null,
    avatarUrl: /^https:\/\//i.test(avatarUrl) ? avatarUrl.slice(0, 500) : null
  };
}

function chasterPermissionAllows(source, role, resource, fallback) {
  const grants = source?.permissions?.grants;
  if (!Array.isArray(grants)) return fallback;
  const grant = grants.find(item => item?.resource === resource);
  const verbs = grant?.subjects?.[role];
  return Array.isArray(verbs) && verbs.includes('edit');
}

function normalizeChasterLock(lock, fallbackLockId, forcedRole = null) {
  const source = lock?.lock || lock?.data || lock || {};
  const endsAt = chasterDateValue(source, [
    'endDate', 'endAt', 'endsAt', 'end_date', 'end_time',
    'maxDate', 'maxEndDate', 'expectedEndDate', 'estimatedEndDate'
  ]);
  const status = String(source.status || source.state || source.lockStatus || 'unknown').trim().toLowerCase();
  const inactiveStatuses = new Set(['unlocked', 'ended', 'completed', 'archived', 'deleted', 'inactive']);
  const activeStatuses = new Set(['locked', 'active', 'running', 'frozen']);
  const explicitlyInactive = source.isLocked === false || source.locked === false || source.unlocked === true
    || Boolean(source.unlockedAt || source.endedAt) || inactiveStatuses.has(status);
  const explicitlyActive = source.isLocked === true || source.locked === true || activeStatuses.has(status);
  const elapsed = Boolean(endsAt && endsAt.getTime() <= Date.now());
  const inactive = explicitlyInactive;
  const active = explicitlyActive && !inactive;
  const role = String(forcedRole || source.role || lock?.role || source.userRole || lock?.userRole || (source.isKeyholder || lock?.isKeyholder ? 'keyholder' : 'wearer')).slice(0, 40).toLowerCase();
  const connectedRole = ['wearer', 'keyholder', 'visitor'].includes(role) ? role : 'wearer';
  const legacyCanAddTime = connectedRole === 'wearer' || connectedRole === 'keyholder';
  const legacyCanControl = connectedRole === 'keyholder';
  return {
    id: String(source._id || source.id || fallbackLockId || ''),
    title: String(source.title || source.name || 'Chaster lock').slice(0, 120),
    status,
    active,
    inactive,
    verified: active || inactive,
    elapsed,
    role: connectedRole,
    wearerProfile: normalizeChasterPublicProfile(source.user || source.wearer),
    keyholderProfile: normalizeChasterPublicProfile(source.keyholder),
    isFrozen: Boolean(source.isFrozen || source.frozen || status === 'frozen'),
    canAddTime: chasterPermissionAllows(source, connectedRole, 'lock.time.add', legacyCanAddTime),
    canRemoveTime: chasterPermissionAllows(source, connectedRole, 'lock.time.remove', legacyCanControl),
    canFreeze: chasterPermissionAllows(source, connectedRole, 'lock.freeze', legacyCanControl),
    canUnfreeze: chasterPermissionAllows(source, connectedRole, 'lock.unfreeze', legacyCanControl),
    indefinite: active && !endsAt,
    endsAt: endsAt?.toISOString() || null,
    remainingSeconds: endsAt ? Math.max(0, Math.ceil((endsAt.getTime() - Date.now()) / 1000)) : null
  };
}

async function chasterApiJson(accessToken, endpoint, options = {}) {
  const response = await fetch(`${CHASTER_API_ORIGIN}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = String(payload.message || payload.error || `HTTP ${response.status}`).slice(0, 160);
    const error = new Error(response.status === 401
      ? 'Chaster authorization expired; link it again'
      : `Chaster request failed: ${detail}`);
    error.statusCode = response.status;
    throw error;
  }
  return payload;
}

async function getChasterOAuthMetadata(accountId) {
  const result = await pool.query(
    `SELECT scopes, expires_at, updated_at
     FROM oauth_tokens
     WHERE provider = 'chaster' AND account_id = $1
     LIMIT 1`,
    [accountId]
  );
  const row = result.rows[0];
  const scopes = String(row?.scopes || '').split(/[\s,]+/).filter(Boolean);
  return {
    connected: Boolean(row),
    scopes,
    expiresAt: row?.expires_at || null,
    updatedAt: row?.updated_at || null,
    keyholderEnabled: scopes.includes('keyholder')
  };
}

async function persistChasterLockProfiles(accountId, locks) {
  const snapshots = (Array.isArray(locks) ? locks : []).filter(lock => lock?.id).map(lock => ({
    id: lock.id,
    role: lock.role,
    title: lock.title,
    status: lock.status,
    wearerProfile: lock.wearerProfile || {},
    keyholderProfile: lock.keyholderProfile || {}
  }));
  if (!snapshots.length) return;
  await pool.query(
    `INSERT INTO chasterstrike_lock_profiles (
       account_id, lock_id, connected_role, lock_title, lock_status,
       wearer_profile, keyholder_profile, synced_at
     )
     SELECT $1, item ->> 'id', item ->> 'role', item ->> 'title', item ->> 'status',
            COALESCE(item -> 'wearerProfile', '{}'::jsonb),
            COALESCE(item -> 'keyholderProfile', '{}'::jsonb), NOW()
     FROM jsonb_array_elements($2::jsonb) AS items(item)
     ON CONFLICT (account_id, lock_id) DO UPDATE
     SET connected_role = EXCLUDED.connected_role,
         lock_title = EXCLUDED.lock_title,
         lock_status = EXCLUDED.lock_status,
         wearer_profile = EXCLUDED.wearer_profile,
         keyholder_profile = EXCLUDED.keyholder_profile,
         synced_at = NOW()`,
    [accountId, JSON.stringify(snapshots)]
  );
}

async function fetchChasterLock(accountId, lockId) {
  const cleanLockId = String(lockId || '').trim().replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 160);
  if (!cleanLockId) return null;
  const accessToken = await getProviderAccessToken(accountId, 'chaster');
  const payload = await chasterApiJson(accessToken, `/locks/${encodeURIComponent(cleanLockId)}`);
  const lock = normalizeChasterLock(payload, cleanLockId);
  await persistChasterLockProfiles(accountId, [lock]);
  return lock;
}

async function fetchChasterLocks(accountId) {
  const accessToken = await getProviderAccessToken(accountId, 'chaster');
  const oauth = await getChasterOAuthMetadata(accountId);
  const personalPayload = await chasterApiJson(accessToken, '/locks?status=active');
  const personalRows = Array.isArray(personalPayload) ? personalPayload
    : Array.isArray(personalPayload.locks) ? personalPayload.locks
      : Array.isArray(personalPayload.data) ? personalPayload.data
        : [];
  let keyholderRows = [];
  if (oauth.keyholderEnabled) {
    const keyholderPayload = await chasterApiJson(accessToken, '/keyholder/locks/search', {
      method: 'POST',
      body: JSON.stringify({ criteria: {}, status: 'locked', page: 0, limit: 50 })
    });
    keyholderRows = Array.isArray(keyholderPayload?.locks) ? keyholderPayload.locks : [];
  }
  const merged = new Map();
  for (const rawLock of [...personalRows, ...keyholderRows]) {
    const isKeyholderLock = keyholderRows.includes(rawLock);
    const lock = normalizeChasterLock(rawLock, null, isKeyholderLock ? 'keyholder' : null);
    if (!lock.id) continue;
    merged.set(lock.id, lock);
  }
  const locks = [...merged.values()];
  await persistChasterLockProfiles(accountId, locks);
  await pool.query(
    `DELETE FROM chasterstrike_lock_profiles
     WHERE account_id = $1
       AND NOT (lock_id = ANY($2::text[]))`,
    [accountId, locks.map(lock => lock.id)]
  );
  return locks;
}

function chasterStrikeHttpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function cleanChasterStrikeLockId(value) {
  return String(value || '').trim().replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 160);
}

function normalizeCs2ShareCode(value) {
  try {
    return normalizeCs2ShareCodeValue(value);
  } catch (error) {
    throw chasterStrikeHttpError(400, error.message);
  }
}

function normalizeSteamGameAuthCodeForRequest(value) {
  try {
    return normalizeSteamGameAuthCode(value);
  } catch (error) {
    throw chasterStrikeHttpError(400, error.message);
  }
}

function chasterStrikeSecretFingerprint(value) {
  return secretFingerprint(value, oauthTokenKey());
}

function normalizeChasterStrikeShareCodeRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    steamId: row.steam_id,
    hint: row.share_code_hint,
    source: row.source,
    status: row.status,
    analysisId: row.analysis_id || null,
    discoveredAt: row.discovered_at,
    analyzedAt: row.analyzed_at,
    lastAttemptAt: row.last_attempt_at,
    lastError: row.last_error || null
  };
}

async function upsertChasterStrikeShareCode(accountId, steamId, value, source = 'manual', client = pool) {
  const shareCode = normalizeCs2ShareCode(value);
  const hash = chasterStrikeSecretFingerprint(shareCode);
  const result = await client.query(
    `INSERT INTO chasterstrike_share_codes (
       id, account_id, steam_id, share_code_hash, share_code_cipher,
       share_code_hint, source, status, discovered_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued', NOW(), NOW())
     ON CONFLICT (account_id, share_code_hash) DO UPDATE
     SET steam_id = EXCLUDED.steam_id,
         share_code_cipher = EXCLUDED.share_code_cipher,
         share_code_hint = EXCLUDED.share_code_hint,
         source = CASE
           WHEN chasterstrike_share_codes.source = 'steam_history' OR EXCLUDED.source = 'steam_history'
             THEN 'steam_history'
           ELSE 'manual'
         END,
         updated_at = NOW()
     RETURNING *`,
    [
      crypto.randomUUID(),
      accountId,
      steamId,
      hash,
      encryptOAuthToken(shareCode),
      maskCs2ShareCode(shareCode),
      source === 'steam_history' ? 'steam_history' : 'manual'
    ]
  );
  return result.rows[0];
}

async function loadChasterStrikeShareCode(accountId, shareCodeId) {
  const cleanId = String(shareCodeId || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(cleanId)) throw chasterStrikeHttpError(400, 'Invalid queued share-code ID.');
  const result = await pool.query(
    `SELECT code.id AS code_id, code.account_id AS code_account_id,
            code.steam_id AS code_steam_id, code.share_code_cipher,
            code.share_code_hint, code.status AS code_status,
            code.analysis_id,
            log.id AS log_id, log.analyzed_at AS log_analyzed_at,
            log.source_type, log.file_name, log.player_query,
            log.player_steam_id, log.player_name, log.map_name, log.preset,
            log.stats, log.planned_actions, log.chaster_lock_id,
            log.action_status, log.applied_actions, log.action_error, log.applied_at
     FROM chasterstrike_share_codes code
     LEFT JOIN chasterstrike_demo_logs log
       ON log.id = code.analysis_id AND log.account_id = code.account_id
     WHERE code.id = $1 AND code.account_id = $2
     LIMIT 1`,
    [cleanId, accountId]
  );
  const row = result.rows[0];
  if (!row) throw chasterStrikeHttpError(404, 'Queued share code not found.');
  return {
    code: {
      id: row.code_id,
      accountId: row.code_account_id,
      steamId: row.code_steam_id,
      hint: row.share_code_hint,
      status: row.code_status,
      analysisId: row.analysis_id
    },
    shareCode: decryptOAuthToken(row.share_code_cipher),
    analysis: row.log_id ? normalizeChasterStrikeLog({
      id: row.log_id,
      analyzed_at: row.log_analyzed_at,
      source_type: row.source_type,
      file_name: row.file_name,
      player_query: row.player_query,
      player_steam_id: row.player_steam_id,
      player_name: row.player_name,
      map_name: row.map_name,
      preset: row.preset,
      stats: row.stats,
      planned_actions: row.planned_actions,
      chaster_lock_id: row.chaster_lock_id,
      action_status: row.action_status,
      applied_actions: row.applied_actions,
      action_error: row.action_error,
      applied_at: row.applied_at
    }) : null
  };
}

async function markChasterStrikeShareCodeAttempt(accountId, shareCodeId, status, analysisId = null, error = null) {
  if (!shareCodeId) return;
  const normalizedStatus = ['queued', 'analyzing', 'analyzed', 'expired', 'failed'].includes(status) ? status : 'failed';
  await pool.query(
    `UPDATE chasterstrike_share_codes
     SET status = $1,
         analysis_id = COALESCE($2, analysis_id),
         analyzed_at = CASE WHEN $1 = 'analyzed' THEN NOW() ELSE analyzed_at END,
         last_attempt_at = NOW(),
         last_error = $3,
         updated_at = NOW()
     WHERE id = $4 AND account_id = $5`,
    [normalizedStatus, analysisId, error ? String(error).slice(0, 240) : null, shareCodeId, accountId]
  );
}

function steamMatchHistoryError(status, payload, retryAfterHeader) {
  const detail = String(payload?.result?.error || payload?.error || payload?.message || '').slice(0, 160);
  if (status === 403) {
    const error = chasterStrikeHttpError(400, 'Steam rejected the game authentication code. Create or copy a current code from your CS2 Personal Game Data page.');
    error.connectionStatus = 'needs_attention';
    return error;
  }
  if (status === 412) {
    const error = chasterStrikeHttpError(400, 'Steam rejected the latest match token. It must be a CS2 sharing code owned by the linked Steam account.');
    error.connectionStatus = 'needs_attention';
    return error;
  }
  if (status === 429 || status === 503) {
    const error = chasterStrikeHttpError(status, 'Steam match history is rate-limited. Chaster-Strike saved your connection and will wait before trying again.');
    error.connectionStatus = 'rate_limited';
    error.retryAfterMs = parseRetryAfterMs(retryAfterHeader) || 15 * 60 * 1000;
    return error;
  }
  const error = chasterStrikeHttpError(502, `Steam match history could not be reached${detail ? `: ${detail}` : '.'}`);
  error.connectionStatus = 'needs_attention';
  return error;
}

async function fetchNextSteamMatchSharingCode(steamId, gameAuthCode, knownCode) {
  if (!STEAM_API_KEY) throw chasterStrikeHttpError(503, 'STEAM_API_KEY is required to sync CS2 match history.');
  const url = new URL('https://api.steampowered.com/ICSGOPlayers_730/GetNextMatchSharingCode/v1');
  url.searchParams.set('key', STEAM_API_KEY);
  url.searchParams.set('steamid', steamId);
  url.searchParams.set('steamidkey', gameAuthCode);
  url.searchParams.set('knowncode', knownCode);
  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'Chaster-Strike/1.0 (+https://illicit.page)' },
      signal: AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined
    });
  } catch (error) {
    throw chasterStrikeHttpError(502, 'Steam match history did not respond. No credentials were exposed to the browser.');
  }
  const payload = await response.json().catch(() => ({}));
  if (response.status === 202 || String(payload?.result?.nextcode || '').toLowerCase() === 'n/a') {
    return { nextCode: null, caughtUp: true };
  }
  if (!response.ok) throw steamMatchHistoryError(response.status, payload, response.headers.get('retry-after'));
  let nextCode;
  try {
    nextCode = normalizeCs2ShareCodeValue(payload?.result?.nextcode);
  } catch {
    throw chasterStrikeHttpError(502, 'Steam match history returned an invalid sharing-code response.');
  }
  return { nextCode, caughtUp: false };
}

async function updateChasterStrikeConnectionFailure(accountId, error) {
  const status = error.connectionStatus || 'needs_attention';
  const retryAt = error.retryAfterMs ? new Date(Date.now() + error.retryAfterMs) : null;
  await pool.query(
    `UPDATE chasterstrike_steam_connections
     SET connection_status = $1, next_sync_at = $2, last_error = $3, updated_at = NOW()
     WHERE account_id = $4`,
    [status, retryAt, String(error.message || 'Steam match-history sync failed.').slice(0, 240), accountId]
  );
}

async function syncChasterStrikeSteamHistory(accountId, options = {}) {
  const loaded = await pool.query(
    `SELECT * FROM chasterstrike_steam_connections
     WHERE account_id = $1
     LIMIT 1`,
    [accountId]
  );
  const connection = loaded.rows[0];
  if (!connection) throw chasterStrikeHttpError(404, 'Connect Steam match history before syncing.');
  if (!options.ignoreCooldown && connection.next_sync_at && new Date(connection.next_sync_at).getTime() > Date.now()) {
    const error = chasterStrikeHttpError(429, 'Steam match-history sync is cooling down. Try again shortly.');
    error.connectionStatus = connection.connection_status;
    error.retryAfterMs = Math.max(1000, new Date(connection.next_sync_at).getTime() - Date.now());
    throw error;
  }

  const gameAuthCode = decryptOAuthToken(connection.game_auth_code_cipher);
  let knownCode = normalizeCs2ShareCode(decryptOAuthToken(connection.current_share_code_cipher));
  const limit = Math.max(1, Math.min(20, Number(options.limit) || 20));
  const discovered = [];
  try {
    await upsertChasterStrikeShareCode(accountId, connection.steam_id, knownCode, 'manual');
    for (let index = 0; index < limit; index += 1) {
      const next = await fetchNextSteamMatchSharingCode(connection.steam_id, gameAuthCode, knownCode);
      if (!next.nextCode) break;
      if (chasterStrikeSecretFingerprint(next.nextCode) === chasterStrikeSecretFingerprint(knownCode)) {
        throw chasterStrikeHttpError(502, 'Steam returned the same match token twice; sync stopped without looping.');
      }
      knownCode = next.nextCode;
      const stored = await upsertChasterStrikeShareCode(accountId, connection.steam_id, knownCode, 'steam_history');
      discovered.push(normalizeChasterStrikeShareCodeRow(stored));
      if (index + 1 < limit) await new Promise(resolve => setTimeout(resolve, 250));
    }
    await pool.query(
      `UPDATE chasterstrike_steam_connections
       SET current_share_code_cipher = $1,
           current_share_code_hash = $2,
           current_share_code_hint = $3,
           connection_status = 'ready',
           last_sync_at = NOW(),
           next_sync_at = NOW() + INTERVAL '60 seconds',
           last_error = NULL,
           updated_at = NOW()
       WHERE account_id = $4`,
      [
        encryptOAuthToken(knownCode),
        chasterStrikeSecretFingerprint(knownCode),
        maskCs2ShareCode(knownCode),
        accountId
      ]
    );
    return { discovered, hasMore: discovered.length === limit };
  } catch (error) {
    await updateChasterStrikeConnectionFailure(accountId, error).catch(() => {});
    throw error;
  }
}

function normalizeChasterStrikeConnection(row) {
  if (!row) return null;
  return {
    connected: true,
    steamId: row.steam_id,
    currentShareCodeHint: row.current_share_code_hint,
    status: row.connection_status,
    lastSyncAt: row.last_sync_at,
    nextSyncAt: row.next_sync_at,
    lastError: row.last_error || null
  };
}

function normalizeChasterStrikeLockProfile(row) {
  return {
    lockId: row.lock_id,
    role: row.connected_role,
    title: row.lock_title || 'Chaster lock',
    status: row.lock_status || 'unknown',
    wearer: row.wearer_profile || {},
    keyholder: row.keyholder_profile || {},
    syncedAt: row.synced_at
  };
}

function receiveChasterStrikeForm(req) {
  // Keep large demos off the JS heap. Railway's temporary disk is discarded
  // after the request and the finally block removes the per-upload directory.
  return fs.promises.mkdtemp(path.join(os.tmpdir(), 'chasterstrike-')).then(async tempDirectory => {
    const demoPath = path.join(tempDirectory, 'match.dem');
    try {
      const parsed = await new Promise((resolve, reject) => {
        let parser;
        try {
          parser = Busboy({
            headers: req.headers,
            limits: { fileSize: MAX_CS2_DEMO_BYTES_VALUE, files: 1, fields: 10, fieldSize: 4096, parts: 12 }
          });
        } catch {
          reject(chasterStrikeHttpError(415, 'Send the analysis as multipart/form-data.'));
          return;
        }

        const fields = {};
        let fileName = null;
        let fileSeen = false;
        let fileBytes = 0;
        let uploadError = null;
        let fileDone = Promise.resolve();
        let finished = false;
        const finish = (error, value) => {
          if (finished) return;
          finished = true;
          if (error) reject(error);
          else resolve(value);
        };

        parser.on('field', (name, value) => {
          if (['sourceType', 'playerQuery', 'preset', 'lockId', 'shareCode', 'shareCodeId'].includes(name)) {
            fields[name] = String(value || '').slice(0, 4096);
          }
        });
        parser.on('file', (name, stream, info = {}) => {
          if (name !== 'demoFile') {
            stream.resume();
            return;
          }
          fileSeen = true;
          fileName = path.basename(String(info.filename || 'match.dem')).slice(0, 255);
          if (!fileName.toLowerCase().endsWith('.dem')) {
            uploadError = chasterStrikeHttpError(415, 'Only decompressed .dem files are supported.');
          }
          const output = fs.createWriteStream(demoPath, { flags: 'wx' });
          fileDone = new Promise((resolveFile, rejectFile) => {
            output.on('finish', resolveFile);
            output.on('error', rejectFile);
            stream.on('error', rejectFile);
          });
          stream.on('data', chunk => { fileBytes += chunk.length; });
          stream.on('limit', () => {
            uploadError = chasterStrikeHttpError(413, `The demo is larger than ${Math.round(MAX_CS2_DEMO_BYTES_VALUE / 1024 / 1024)} MiB.`);
          });
          stream.pipe(output);
        });
        parser.on('filesLimit', () => {
          uploadError = chasterStrikeHttpError(400, 'Upload one demo at a time.');
        });
        parser.on('fieldsLimit', () => {
          uploadError = chasterStrikeHttpError(400, 'Too many analysis fields were sent.');
        });
        parser.on('error', error => finish(chasterStrikeHttpError(400, error.message || 'The upload could not be read.')));
        req.on('aborted', () => finish(chasterStrikeHttpError(400, 'The demo upload was interrupted.')));
        parser.on('close', async () => {
          try {
            await fileDone;
            if (uploadError) throw uploadError;
            finish(null, { fields, fileName, fileSeen, fileBytes, demoPath, tempDirectory });
          } catch (error) {
            finish(error);
          }
        });
        req.pipe(parser);
      });
      return parsed;
    } catch (error) {
      await fs.promises.rm(tempDirectory, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  });
}

function isPrivateCs2Address(value) {
  const host = String(value || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host === '0.0.0.0' || host === '::1') return true;
  if (!isIP(host)) return false;
  return /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
    || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')
    || host.startsWith('::ffff:10.') || host.startsWith('::ffff:127.') || host.startsWith('::ffff:192.168.');
}

async function safePublicCs2DemoUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw chasterStrikeHttpError(502, 'The share-code resolver returned an invalid demo URL.');
  }
  const developmentHttp = process.env.NODE_ENV !== 'production' && url.protocol === 'http:';
  if (url.protocol !== 'https:' && !developmentHttp) throw chasterStrikeHttpError(502, 'The share-code resolver returned an unsafe demo URL.');
  if (isPrivateCs2Address(url.hostname)) throw chasterStrikeHttpError(502, 'The share-code resolver returned a private network address.');
  const addresses = await lookup(url.hostname, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some(item => isPrivateCs2Address(item.address))) {
    throw chasterStrikeHttpError(502, 'The demo download address is not publicly routable.');
  }
  return url;
}

async function fetchPublicCs2Demo(initialUrl) {
  let url = await safePublicCs2DemoUrl(initialUrl);
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout ? AbortSignal.timeout(120000) : undefined
    });
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get('location');
    if (!location) throw chasterStrikeHttpError(502, 'The demo download returned an invalid redirect.');
    url = await safePublicCs2DemoUrl(new URL(location, url));
  }
  throw chasterStrikeHttpError(502, 'The demo download redirected too many times.');
}

async function streamResponseToCs2Demo(response, demoPath) {
  if (!response.ok) throw chasterStrikeHttpError(502, `The demo download returned HTTP ${response.status}; the Valve demo may have expired.`);
  const statedLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(statedLength) && statedLength > MAX_CS2_DEMO_BYTES_VALUE) {
    throw chasterStrikeHttpError(413, 'The downloaded demo is larger than the configured upload limit.');
  }
  if (!response.body) throw chasterStrikeHttpError(502, 'The demo download returned no data.');
  const reader = response.body.getReader();
  const handle = await fs.promises.open(demoPath, 'wx');
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_CS2_DEMO_BYTES_VALUE) {
        await reader.cancel().catch(() => {});
        throw chasterStrikeHttpError(413, 'The downloaded demo is larger than the configured upload limit.');
      }
      await handle.write(Buffer.from(value));
    }
  } finally {
    await handle.close();
  }
  return total;
}

async function downloadCs2DemoForShareCode(shareCode, demoPath) {
  const normalizedCode = normalizeCs2ShareCode(shareCode);
  if (!String(CS2_DEMO_RESOLVER_URL || '').trim()) {
    throw chasterStrikeHttpError(501, 'Share-code downloading is not configured yet. Upload the decompressed .dem file instead.');
  }
  let resolverUrl;
  try {
    resolverUrl = new URL(String(CS2_DEMO_RESOLVER_URL).trim());
  } catch {
    throw chasterStrikeHttpError(500, 'CS2_DEMO_RESOLVER_URL is invalid.');
  }
  if (resolverUrl.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && resolverUrl.protocol === 'http:')) {
    throw chasterStrikeHttpError(500, 'CS2_DEMO_RESOLVER_URL must use HTTPS in production.');
  }
  const response = await fetch(resolverUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json',
      ...(CS2_DEMO_RESOLVER_TOKEN ? { Authorization: `Bearer ${CS2_DEMO_RESOLVER_TOKEN}` } : {})
    },
    body: JSON.stringify({ shareCode: normalizedCode }),
    signal: AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.demoUrl) {
    throw chasterStrikeHttpError(502, String(payload.error || 'The share-code resolver could not find a live Valve demo.').slice(0, 240));
  }
  const demoUrl = await safePublicCs2DemoUrl(payload.demoUrl);
  if (demoUrl.pathname.toLowerCase().endsWith('.bz2')) {
    throw chasterStrikeHttpError(422, 'The resolver returned .bz2 data. Configure it to return a decompressed .dem URL.');
  }
  const demoResponse = await fetchPublicCs2Demo(demoUrl);
  await streamResponseToCs2Demo(demoResponse, demoPath);
  return normalizedCode;
}

async function validateCs2DemoFile(demoPath) {
  const stat = await fs.promises.stat(demoPath).catch(() => null);
  if (!stat || stat.size < 1024) throw chasterStrikeHttpError(400, 'The demo file is empty or incomplete.');
  if (stat.size > MAX_CS2_DEMO_BYTES_VALUE) throw chasterStrikeHttpError(413, 'The demo is larger than the configured upload limit.');
  const handle = await fs.promises.open(demoPath, 'r');
  try {
    const magic = Buffer.alloc(8);
    await handle.read(magic, 0, 8, 0);
    if (!magic.equals(Buffer.from('PBDEMS2\0', 'binary'))) {
      throw chasterStrikeHttpError(400, 'The uploaded file does not have a valid CS2 demo header.');
    }
  } finally {
    await handle.close();
  }
}

async function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return hash.digest('hex');
}

async function analyzeCs2DemoFile(demoPath, playerQuery) {
  await validateCs2DemoFile(demoPath);
  if (activeCs2DemoParsers >= 2) throw chasterStrikeHttpError(503, 'Demo workers are busy. Try again in a moment.');
  const workerPath = path.join(__dirname, 'support', 'chasterstrike', 'parse-demo-worker.cjs');
  activeCs2DemoParsers += 1;
  try {
    // demoparser2 is native code. A short-lived child keeps malformed input
    // from terminating the long-running Express process.
    const { stdout } = await execFileAsync(
      process.execPath,
      [workerPath, demoPath, Buffer.from(playerQuery, 'utf8').toString('base64url')],
      { timeout: 180000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }
    );
    return JSON.parse(String(stdout || '').trim());
  } catch (error) {
    const detail = String(error?.stderr || '');
    const known = detail.split(/\r?\n/).find(line => line.startsWith('CHASTERSTRIKE_ERROR:'));
    console.warn('Chaster-Strike parser failed:', known || error.message);
    throw chasterStrikeHttpError(422, known ? known.replace('CHASTERSTRIKE_ERROR:', '').trim() : 'The file could not be parsed as a current CS2 demo.');
  } finally {
    activeCs2DemoParsers -= 1;
  }
}

function normalizeChasterStrikeLog(row) {
  if (!row) return null;
  return {
    id: row.id,
    analyzedAt: row.analyzed_at,
    sourceType: row.source_type,
    fileName: row.file_name,
    playerQuery: row.player_query,
    playerSteamId: row.player_steam_id,
    playerName: row.player_name,
    mapName: row.map_name,
    preset: row.preset,
    stats: row.stats || {},
    plannedActions: Array.isArray(row.planned_actions) ? row.planned_actions : [],
    chasterLockId: row.chaster_lock_id,
    actionStatus: row.action_status,
    appliedActions: Array.isArray(row.applied_actions) ? row.applied_actions : [],
    actionError: row.action_error,
    appliedAt: row.applied_at
  };
}

async function applyChasterStrikeAction(accountId, lockId, action) {
  const accessToken = await getProviderAccessToken(accountId, 'chaster');
  let endpoint;
  let body;
  if ((action.name === 'add_time' || action.name === 'remove_time') && Number(action.seconds) > 0) {
    endpoint = `/locks/${encodeURIComponent(lockId)}/update-time`;
    body = { duration: action.name === 'remove_time' ? -Math.abs(Number(action.seconds)) : Math.abs(Number(action.seconds)) };
  } else if (action.name === 'freeze' || action.name === 'unfreeze') {
    endpoint = `/locks/${encodeURIComponent(lockId)}/freeze`;
    body = { isFrozen: action.name === 'freeze' };
  } else {
    throw chasterStrikeHttpError(400, 'Unsupported Chaster action.');
  }
  const response = await fetch(`${CHASTER_API_ORIGIN}${endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const detail = String(payload.message || payload.error || `HTTP ${response.status}`).slice(0, 200);
    const hint = response.status === 403 ? ' The connected account may not have permission for this lock action.' : '';
    throw chasterStrikeHttpError(response.status === 401 ? 401 : 502, `Chaster rejected the action: ${detail}.${hint}`);
  }
}

async function upsertPlayerFromIdentity(client, accountId, user, options = {}) {
  const email = cleanEmail(user.email);
  const emailNormalized = normalizeEmail(email);
  try {
    if (!options.deferInactivityTax) {
      await applyInactivityTaxWithoutBlockingAuth(client, accountId, options.req || null, `${user.provider} sign-in`);
    }
    await withSavepoint(client, 'sp_oauth_player_profile', () => client.query(
      `INSERT INTO players (steam_id, username, avatar, email, email_normalized, last_login_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (steam_id) DO UPDATE
       SET username = COALESCE(NULLIF(players.username, ''), EXCLUDED.username),
           avatar = CASE WHEN $6::boolean THEN players.avatar ELSE COALESCE(EXCLUDED.avatar, players.avatar) END,
           email = COALESCE(players.email, EXCLUDED.email),
           email_normalized = COALESCE(players.email_normalized, EXCLUDED.email_normalized),
           last_login_at = CASE WHEN $7::boolean THEN players.last_login_at ELSE NOW() END`,
      [accountId, user.username, user.avatar, email, emailNormalized, options.preserveProfile === true, options.deferInactivityTax === true]
    ));
  } catch (err) {
    if (err.code !== '23505') throw err;
    console.warn(`OAuth profile fields skipped for ${accountId}: ${err.message}`, err.constraint ? `(${err.constraint})` : '');
    await client.query(
      `INSERT INTO players (steam_id, avatar, last_login_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (steam_id) DO UPDATE
       SET avatar = CASE WHEN $3::boolean THEN players.avatar ELSE COALESCE(EXCLUDED.avatar, players.avatar) END,
           last_login_at = CASE WHEN $4::boolean THEN players.last_login_at ELSE NOW() END`,
      [accountId, user.avatar || null, options.preserveProfile === true, options.deferInactivityTax === true]
    );
  }
}

function beginAuth(provider, options = {}) {
  return async (req, res, next) => {
    if (!authProviders.has(provider)) {
      return res.redirect(redirectWithParams(req.query.returnTo || FRONTEND_URL, { error: `${provider}_not_configured` }));
    }
    const safeReturnTo = getSafeReturnTo(req.query.returnTo || req.headers.referer || FRONTEND_URL);
    req.session.authReturnTo = safeReturnTo;
    req.session.authLinkAccountId = null;
    if (req.query.linkTicket) {
      const linkContext = consumeAuthLinkTicket(req.query.linkTicket, provider);
      if (!linkContext) {
        return res.redirect(redirectWithParams(safeReturnTo, { error: 'link_session_expired' }));
      }
      req.session.authLinkAccountId = linkContext.accountId;
    }
    res.cookie('omerta_auth_return_to', safeReturnTo, authReturnCookieOptions());
    passport.authenticate(provider, options)(req, res, next);
  };
}

async function beginSteamOpenId(req, res) {
  if (!STEAM_CALLBACK_URL || !STEAM_REALM) {
    return res.redirect(redirectWithParams(req.query.returnTo || FRONTEND_URL, { error: 'steam_not_configured' }));
  }
  const safeReturnTo = getSafeReturnTo(req.query.returnTo || req.headers.referer || FRONTEND_URL);
  req.session.authReturnTo = safeReturnTo;
  req.session.authLinkAccountId = null;
  const finish = () => {
    res.cookie('omerta_auth_return_to', safeReturnTo, authReturnCookieOptions());
    const params = new URLSearchParams({
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'checkid_setup',
      'openid.return_to': STEAM_CALLBACK_URL,
      'openid.realm': STEAM_REALM,
      'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
      'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select'
    });
    return res.redirect(`https://steamcommunity.com/openid/login?${params.toString()}`);
  };

  if (!req.query.linkTicket) return finish();
  try {
    const linkContext = consumeAuthLinkTicket(req.query.linkTicket, 'steam');
    if (!linkContext) {
      return res.redirect(redirectWithParams(safeReturnTo, { error: 'link_session_expired' }));
    }
    req.session.authLinkAccountId = linkContext.accountId;
    return finish();
  } catch (err) {
    return res.redirect(redirectWithParams(safeReturnTo, { error: 'link_session_expired' }));
  }
}

function firstQueryValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

async function verifySteamOpenId(query) {
  const mode = String(firstQueryValue(query['openid.mode']) || '');
  if (mode !== 'id_res') throw new Error('Invalid Steam OpenID mode');
  const claimedId = String(firstQueryValue(query['openid.claimed_id']) || firstQueryValue(query['openid.identity']) || '');
  const match = claimedId.match(/^https?:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/);
  if (!match) throw new Error('Invalid Steam claimed ID');

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (!key.startsWith('openid.')) continue;
    const normalizedValue = firstQueryValue(value);
    if (normalizedValue !== undefined && normalizedValue !== null) params.set(key, String(normalizedValue));
  }
  params.set('openid.mode', 'check_authentication');

  const verifyUrl = new URL('https://steamcommunity.com/openid/login');
  for (const [key, value] of params.entries()) verifyUrl.searchParams.set(key, value);
  const body = await fetchTextWithTimeout(verifyUrl.toString(), { method: 'GET' }, 10000);
  if (!/^is_valid\s*:\s*true\s*$/mi.test(body)) throw new Error('Steam OpenID validation failed');
  return match[1];
}

function readXmlTag(xml, tagName) {
  const pattern = new RegExp(`<${tagName}>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))<\\/${tagName}>`, 'i');
  const match = String(xml || '').match(pattern);
  return (match?.[1] ?? match?.[2] ?? '').trim() || null;
}

async function getSteamPublicProfile(steamId) {
  try {
    const xml = await fetchTextWithTimeout(`https://steamcommunity.com/profiles/${steamId}?xml=1`, {}, 8000);
    return {
      username: readXmlTag(xml, 'steamID') || 'Steam User',
      avatar: readXmlTag(xml, 'avatarFull') || readXmlTag(xml, 'avatarMedium') || readXmlTag(xml, 'avatarIcon') || null
    };
  } catch (err) {
    return { username: 'Steam User', avatar: null };
  }
}

async function completeSteamOpenId(req, res) {
  const returnTo = getSafeReturnTo(req.session.authReturnTo || readCookie(req, 'omerta_auth_return_to') || FRONTEND_URL);
  if (!dbConnected) {
    res.clearCookie('omerta_auth_return_to', authReturnCookieOptions(false));
    return res.redirect(redirectWithParams(returnTo, { error: 'database_not_connected' }));
  }

  try {
    const steamId = await verifySteamOpenId(req.query);
    const profile = await getSteamPublicProfile(steamId);
    const completion = await saveAuthenticatedUser({
      provider: 'steam',
      providerUserId: steamId,
      accountId: steamId,
      username: profile.username || 'Steam User',
      avatar: profile.avatar || null,
      email: null
    }, { linkAccountId: req.session.authLinkAccountId || null, req });
    req.session.authReturnTo = null;
    req.session.authLinkAccountId = null;
    res.clearCookie('omerta_auth_return_to', authReturnCookieOptions(false));
    if (completion.requiresTwoFactor) {
      return res.redirect(redirectWithParams(returnTo, { twoFactor: completion.challenge, provider: 'steam' }));
    }
    setAuthSessionCookie(res, completion.token);
    return res.redirect(redirectWithParams(returnTo, { signedIn: 1, steamId, provider: 'steam' }));
  } catch (error) {
    req.session.authLinkAccountId = null;
    res.clearCookie('omerta_auth_return_to', authReturnCookieOptions(false));
    console.error('steam openid login failed:', error.message, error.code ? `(${error.code})` : '');
    return res.redirect(redirectWithParams(returnTo, { error: classifyAuthError(error) }));
  }
}

function directOAuthConfig(provider) {
  const normalized = normalizeProvider(provider);
  const config = DIRECT_OAUTH_PROVIDERS[normalized];
  if (!normalized || !config || !config.clientId || (!config.clientSecret && !config.clientSecretOptional) || !config.authorizationUrl || !config.tokenUrl || (!config.userInfoUrl && !config.profileFromToken)) return null;
  return { provider: normalized, ...config };
}

function oauthStateStore(req) {
  if (!req.session.directOAuthStates || typeof req.session.directOAuthStates !== 'object') {
    req.session.directOAuthStates = {};
  }
  return req.session.directOAuthStates;
}

async function beginDirectOAuth(req, res, provider) {
  const config = directOAuthConfig(provider);
  const safeReturnTo = getSafeReturnTo(req.query.returnTo || req.headers.referer || FRONTEND_URL);
  if (!config) return res.redirect(redirectWithParams(safeReturnTo, { error: `${provider}_not_configured` }));

  let linkContext = null;
  if (req.query.linkTicket) {
    linkContext = consumeAuthLinkTicket(req.query.linkTicket, config.provider);
    if (!linkContext) return res.redirect(redirectWithParams(safeReturnTo, { error: 'link_session_expired' }));
  }
  const linkAccountId = linkContext?.accountId || null;

  if (config.linkOnly && !linkAccountId) {
    return res.redirect(redirectWithParams(safeReturnTo, { error: `${config.provider}_link_requires_account` }));
  }

  if (config.provider === 'chaster') {
    if (!linkAccountId) {
      return res.redirect(redirectWithParams(safeReturnTo, { error: 'chaster_link_requires_account' }));
    }
    if (!linkContext.adultVerified || !await accountHasAdultAccess(linkAccountId)) {
      return res.redirect(redirectWithParams(safeReturnTo, { error: 'adult_verification_required' }));
    }
  }

  const state = crypto.randomBytes(24).toString('hex');
  const codeVerifier = config.pkce ? crypto.randomBytes(48).toString('base64url') : null;
  oauthStateStore(req)[state] = {
    provider: config.provider,
    returnTo: safeReturnTo,
    linkAccountId,
    adultVerified: linkContext?.adultVerified === true,
    createdAt: Date.now(),
    codeVerifier
  };
  res.cookie('omerta_auth_return_to', safeReturnTo, authReturnCookieOptions());

  const url = new URL(config.authorizationUrl);
  url.searchParams.set(config.authorizationClientIdParam || 'client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.callbackUrl);
  url.searchParams.set('response_type', 'code');
  if (config.scope) url.searchParams.set('scope', config.scope);
  url.searchParams.set('state', state);
  if (codeVerifier) {
    url.searchParams.set('code_challenge_method', config.pkceMethod || 'S256');
    url.searchParams.set('code_challenge', crypto.createHash('sha256').update(codeVerifier).digest('base64url'));
  }
  for (const [key, value] of Object.entries(config.authParams || {})) url.searchParams.set(key, value);
  return res.redirect(url.toString());
}

async function exchangeDirectOAuthCode(config, code, codeVerifier = null, context = {}) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.callbackUrl
  });
  let tokenUrl = new URL(config.tokenUrl);
  if (config.provider === 'vk') {
    const deviceId = String(context.deviceId || '').trim();
    if (!deviceId) throw new Error('VK ID did not return a device id');
    tokenUrl.searchParams.set('grant_type', 'authorization_code');
    tokenUrl.searchParams.set('redirect_uri', config.callbackUrl);
    tokenUrl.searchParams.set('client_id', config.clientId);
    tokenUrl.searchParams.set('code_verifier', codeVerifier || '');
    tokenUrl.searchParams.set('state', String(context.state || ''));
    tokenUrl.searchParams.set('device_id', deviceId);
    body.delete('grant_type');
    body.delete('redirect_uri');
    body.delete('code_verifier');
  } else if (!config.basicAuth) {
    if (!config.omitTokenClientId) body.set(config.tokenClientIdParam || 'client_id', config.clientId);
    if (!config.omitTokenClientSecret) body.set('client_secret', config.clientSecret);
  }
  if (codeVerifier && config.provider !== 'vk') body.set('code_verifier', codeVerifier);
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Accept': 'application/json',
    'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)'
  };
  if (config.basicAuth) {
    headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`;
  }
  const requestBody = config.tokenRequestJson
    ? JSON.stringify(Object.fromEntries(body.entries()))
    : body;
  if (config.tokenRequestJson) headers['Content-Type'] = 'application/json';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(tokenUrl, {
      method: 'POST',
      headers,
      body: requestBody,
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error_description || data.error || data.message || `OAuth token HTTP ${response.status}`);
    if (config.provider === 'vk' && data.state && data.state !== context.state) throw new Error('VK ID state validation failed');
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

let appleJwksCache = { expiresAt: 0, keys: [] };

function decodeJwtSection(section) {
  return JSON.parse(Buffer.from(String(section || ''), 'base64url').toString('utf8'));
}

async function verifyAppleIdentityToken(tokenSet, config) {
  const compactToken = String(tokenSet?.id_token || '');
  const parts = compactToken.split('.');
  if (parts.length !== 3) throw new Error('Apple did not return a valid identity token');
  const header = decodeJwtSection(parts[0]);
  const payload = decodeJwtSection(parts[1]);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Apple identity token algorithm is invalid');
  if (appleJwksCache.expiresAt <= Date.now()) {
    const response = await fetch('https://appleid.apple.com/auth/keys', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(data.keys)) throw new Error('Apple signing keys are unavailable');
    appleJwksCache = { expiresAt: Date.now() + 60 * 60 * 1000, keys: data.keys };
  }
  const jwk = appleJwksCache.keys.find(key => key.kid === header.kid && key.kty === 'RSA');
  if (!jwk) throw new Error('Apple identity token signing key is unknown');
  const verified = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${parts[0]}.${parts[1]}`),
    crypto.createPublicKey({ key: jwk, format: 'jwk' }),
    Buffer.from(parts[2], 'base64url')
  );
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!verified
    || payload.iss !== 'https://appleid.apple.com'
    || !audiences.includes(config.clientId)
    || Number(payload.exp || 0) * 1000 <= Date.now()
    || !payload.sub) {
    throw new Error('Apple identity token validation failed');
  }
  return payload;
}

function eveProfileFromToken(tokenSet) {
  const compactToken = String(tokenSet?.access_token || '');
  const parts = compactToken.split('.');
  if (parts.length !== 3) throw new Error('EVE SSO did not return a JWT access token');
  const payload = decodeJwtSection(parts[1]);
  if (!payload.sub) throw new Error('EVE SSO did not identify a character');
  return {
    sub: payload.sub,
    name: payload.name || payload.character_name || 'EVE Pilot'
  };
}

async function linearProfileFromToken(tokenSet) {
  const accessToken = String(tokenSet?.access_token || '');
  if (!accessToken) throw new Error('Linear did not return an access token');
  const response = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)'
    },
    body: JSON.stringify({ query: '{ viewer { id name email avatarUrl } }' }),
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.errors?.length || !data.data?.viewer) {
    throw new Error(data.errors?.[0]?.message || `Linear profile HTTP ${response.status}`);
  }
  return data.data.viewer;
}

function notionProfileFromToken(tokenSet) {
  const owner = tokenSet?.owner?.user || {};
  const id = owner.id || tokenSet?.bot_id || tokenSet?.workspace_id;
  if (!id) throw new Error('Notion did not identify the authorized connection');
  return {
    id,
    name: owner.name || tokenSet.workspace_name || 'Notion workspace',
    avatar_url: owner.avatar_url || tokenSet.workspace_icon || null,
    email: owner.person?.email || null
  };
}

async function dropboxProfileFromToken(tokenSet) {
  const accessToken = String(tokenSet?.access_token || '');
  if (!accessToken) throw new Error('Dropbox did not return an access token');
  const response = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)'
    },
    body: 'null',
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.account_id) throw new Error(data.error_summary || `Dropbox profile HTTP ${response.status}`);
  return {
    id: data.account_id,
    name: data.name?.display_name || data.name?.familiar_name || 'Dropbox User',
    avatar_url: data.profile_photo_url || null,
    email: data.email || null
  };
}

async function fetchOAuthUserInfo(config, tokenSet) {
  if (typeof config.profileFromToken === 'function') {
    return config.profileFromToken(tokenSet, config);
  }
  const accessToken = tokenSet.access_token || tokenSet.accessToken;
  if (!accessToken) throw new Error('OAuth provider did not return an access token');
  const extraHeaders = typeof config.userInfoHeaders === 'function'
    ? config.userInfoHeaders(config, tokenSet) || {}
    : config.userInfoHeaders || {};
  if (config.provider === 'vk') {
    const userInfoUrl = new URL(config.userInfoUrl);
    userInfoUrl.searchParams.set('client_id', config.clientId);
    const response = await fetch(userInfoUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)'
      },
      body: new URLSearchParams({ access_token: accessToken }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) throw new Error(data.error_description || data.error || data.message || `OAuth profile HTTP ${response.status}`);
    return data;
  }
  const response = await fetch(config.userInfoUrl, {
    headers: {
      Authorization: `${config.accessTokenScheme || 'Bearer'} ${accessToken}`,
      Accept: 'application/json',
      'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)',
      ...extraHeaders
    },
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
  });
  const data = await response.json().catch(() => ({}));
  const providerError = typeof data.error === 'object'
    ? data.error.message || data.error.code
    : data.error;
  if (!response.ok || (providerError && providerError !== 'ok' && providerError !== 0)) {
    throw new Error(data.error_description || providerError || data.message || `OAuth profile HTTP ${response.status}`);
  }
  return data;
}

function providerDisplayName(provider) {
  return {
    steam: 'Steam',
    google: 'Google',
    discord: 'Discord',
    chaster: 'Chaster',
    reddit: 'Reddit',
    xbox: 'Xbox',
    epic: 'Epic',
    psn: 'PlayStation',
    roblox: 'Roblox',
    facebook: 'Facebook',
    gog: 'GOG',
    x: 'X',
    github: 'GitHub',
    bsky: 'Bluesky',
    wallet: 'Wallet',
    twitch: 'Twitch',
    kick: 'Kick',
    spotify: 'Spotify',
    soundcloud: 'SoundCloud',
    yandex: 'Yandex',
    vk: 'VK',
    battlenet: 'Battle.net',
    osu: 'osu!',
    strava: 'Strava',
    bitbucket: 'Bitbucket',
    patreon: 'Patreon',
    tiktok: 'TikTok',
    riot: 'Riot Games',
    gitlab: 'GitLab',
    digitalocean: 'DigitalOcean',
    heroku: 'Heroku',
    linkedin: 'LinkedIn',
    entra: 'Microsoft Entra ID',
    slack: 'Slack',
    atlassian: 'Atlassian',
    stripe: 'Stripe',
    paypal: 'PayPal',
    coinbase: 'Coinbase',
    pinterest: 'Pinterest',
    line: 'LINE',
    wechat: 'WeChat',
    apple: 'Apple',
    bungie: 'Bungie.net',
    eve: 'EVE Online',
    huggingface: 'Hugging Face',
    netlify: 'Netlify',
    linear: 'Linear',
    school42: '42 School',
    naver: 'Naver',
    kakao: 'Kakao',
    salesforce: 'Salesforce',
    notion: 'Notion',
    box: 'Box',
    dropbox: 'Dropbox',
    etsy: 'Etsy',
    youtube: 'YouTube Music',
    applemusic: 'Apple Music',
    deezer: 'Deezer',
    mixcloud: 'Mixcloud'
  }[provider] || 'OAuth';
}

function normalizeDirectOAuthProfile(provider, profile) {
  const arrayPayload = Array.isArray(profile?.data) && profile.data.length ? profile.data[0] : {};
  const nested = profile?.data && typeof profile.data === 'object' && !Array.isArray(profile.data) ? profile.data : {};
  const accountPayload = profile?.account && typeof profile.account === 'object' ? profile.account : {};
  const responsePayload = profile?.response && typeof profile.response === 'object' ? profile.response : {};
  const kakaoProfile = profile?.kakao_account?.profile && typeof profile.kakao_account.profile === 'object'
    ? profile.kakao_account.profile
    : {};
  const userPayload = profile?.user && typeof profile.user === 'object'
    ? profile.user
    : nested?.user && typeof nested.user === 'object' ? nested.user : {};
  const attributes = nested?.attributes && typeof nested.attributes === 'object' ? nested.attributes : {};
  const payload = { ...(profile || {}), ...nested, ...accountPayload, ...responsePayload, ...attributes, ...kakaoProfile, ...userPayload };
  Object.assign(payload, arrayPayload);
  const id = payload.sub || payload.id || payload.uuid || payload.puuid || payload.open_id || payload.user_id || payload.userId || payload.account_id || payload.accountId || payload.membership_id || payload.name || payload.preferred_username || payload.login || payload.username;
  if (!id) throw new Error('OAuth provider did not return a user id');
  const username = (provider === 'bitbucket' ? payload.nickname : null)
    || (provider === 'riot' && payload.gameName ? `${payload.gameName}${payload.tagLine ? `#${payload.tagLine}` : ''}` : null)
    || payload.preferred_username
    || payload.display_name
    || payload.username
    || payload.nickname
    || payload.battletag
    || payload.login
    || payload.name
    || payload.displayName
    || payload.display_name
    || payload.full_name
    || payload.realname
    || [payload.first_name, payload.last_name].filter(Boolean).join(' ')
    || payload.email?.split('@')[0]
    || `${providerDisplayName(provider)} User`;
  const avatar = payload.picture?.data?.url
    || payload.picture
    || payload.images?.[0]?.url
    || payload.avatar
    || payload.icon_img
    || payload.avatar_url
    || payload.image_url
    || payload.image?.link
    || payload.profile_medium
    || (provider === 'strava' ? payload.profile : null)
    || payload.links?.avatar?.href
    || payload.profile_image_url
    || payload.profile_image
    || payload.profile_picture
    || payload.image_url_75x75
    || (provider === 'yandex' && payload.default_avatar_id
      ? `https://avatars.yandex.net/get-yapic/${encodeURIComponent(payload.default_avatar_id)}/islands-200`
      : null)
    || null;
  // Only providers exposing a standard OIDC `email_verified` claim (or Reddit's
  // `has_verified_email`) get their email trusted for account auto-linking below;
  // everything else defaults to unverified so a claimed-but-unproven email can't
  // be used to sign into an existing, unrelated account.
  const emailVerified = payload.email_verified === true || payload.has_verified_email === true;
  return {
    provider,
    providerUserId: String(id),
    accountId: cleanAccountId(provider, id),
    username,
    avatar,
    email: payload.email || null,
    emailVerified
  };
}

async function completeDirectOAuth(req, res, provider) {
  const config = directOAuthConfig(provider);
  const state = String(firstQueryValue(req.query.state) || '');
  const store = oauthStateStore(req);
  const savedState = store[state];
  const returnTo = getSafeReturnTo(savedState?.returnTo || readCookie(req, 'omerta_auth_return_to') || FRONTEND_URL);
  delete store[state];

  if (!config) return res.redirect(redirectWithParams(returnTo, { error: `${provider}_not_configured` }));
  if (!savedState || savedState.provider !== config.provider || Date.now() - savedState.createdAt > 10 * 60 * 1000) {
    return res.redirect(redirectWithParams(returnTo, { error: 'auth_failed', detail: 'oauth_state_invalid' }));
  }
  if (firstQueryValue(req.query.error)) {
    return res.redirect(redirectWithParams(returnTo, { error: 'auth_failed', detail: String(firstQueryValue(req.query.error)) }));
  }
  if (!dbConnected) return res.redirect(redirectWithParams(returnTo, { error: 'database_not_connected' }));

  try {
    const code = String(firstQueryValue(req.query.code) || '');
    if (!code) throw new Error('Missing OAuth code');
    if (config.provider === 'chaster'
      && (!savedState.linkAccountId
        || savedState.adultVerified !== true
        || !await accountHasAdultAccess(savedState.linkAccountId))) {
      throw new Error('Verified 18+ access is required to finish linking Chaster');
    }
    const tokenSet = await exchangeDirectOAuthCode(config, code, savedState.codeVerifier || null, {
      state,
      deviceId: firstQueryValue(req.query.device_id)
    });
    if (!tokenSet.scope && config.scope) tokenSet.scope = config.scope;
    const providerProfile = await fetchOAuthUserInfo(config, tokenSet);
    const user = normalizeDirectOAuthProfile(config.provider, providerProfile);
    const completion = await saveAuthenticatedUser(user, {
      linkAccountId: savedState.linkAccountId || null,
      tokenSet,
      req
    });
    res.clearCookie('omerta_auth_return_to', authReturnCookieOptions(false));
    if (completion.requiresTwoFactor) {
      return res.redirect(redirectWithParams(returnTo, { twoFactor: completion.challenge, provider: config.provider }));
    }
    setAuthSessionCookie(res, completion.token);
    return res.redirect(redirectWithParams(returnTo, { signedIn: 1, accountId: completion.accountId, provider: config.provider }));
  } catch (error) {
    res.clearCookie('omerta_auth_return_to', authReturnCookieOptions(false));
    console.error(`${provider} oauth login failed:`, error.message);
    return res.redirect(redirectWithParams(returnTo, { error: classifyAuthError(error) || 'auth_failed' }));
  }
}

async function saveAuthenticatedUser(user, options = {}) {
  await ensureAuthSchemaReady();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const accountId = await resolveOAuthAccountId(client, user, options);
    const existingTwoFactor = options.linkAccountId
      ? { enabled: false }
      : await accountTwoFactorState(client, accountId);
    await upsertPlayerFromIdentity(client, accountId, user, {
      preserveProfile: Boolean(options.linkAccountId),
      req: options.req || null,
      deferInactivityTax: existingTwoFactor.enabled
    });
    try {
      await withSavepoint(client, 'sp_oauth_identity', () => saveIdentity(client, accountId, user));
    } catch (identityErr) {
      if (options.linkAccountId) throw identityErr;
      console.warn(`${user.provider} identity save skipped for ${accountId}: ${identityErr.message}`, identityErr.code ? `(${identityErr.code})` : '');
    }
    if (options.tokenSet) {
      await withSavepoint(client, 'sp_oauth_tokens', () => saveOAuthTokenSet(client, accountId, user.provider, options.tokenSet));
    }
    let completion;
    const twoFactor = existingTwoFactor.enabled ? existingTwoFactor : await accountTwoFactorState(client, accountId);
    if (twoFactor.enabled && !options.linkAccountId) {
      completion = {
        accountId,
        provider: normalizeProvider(user.provider) || 'account',
        requiresTwoFactor: true,
        challenge: await createTwoFactorLoginChallenge(client, accountId, user.provider)
      };
    } else {
      completion = {
        accountId,
        provider: normalizeProvider(user.provider) || 'account',
        requiresTwoFactor: false,
        token: await issueSessionToken(accountId, client, options.req || null)
      };
    }
    await client.query('COMMIT');
    if (user.provider === 'steam') {
      await refreshSteamLoginData(accountId, user.providerUserId);
    }
    return completion;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function completeAuth(provider) {
  return (req, res, next) => {
    const returnTo = getSafeReturnTo(req.session.authReturnTo || readCookie(req, 'omerta_auth_return_to') || FRONTEND_URL);
    passport.authenticate(provider, { session: false }, async (err, user) => {
      if (err || !user) {
        res.clearCookie('omerta_auth_return_to', authReturnCookieOptions(false));
        return res.redirect(redirectWithParams(returnTo, { error: 'auth_failed' }));
      }
      if (!dbConnected) {
        res.clearCookie('omerta_auth_return_to', authReturnCookieOptions(false));
        return res.redirect(redirectWithParams(returnTo, { error: 'database_not_connected' }));
      }
      try {
        const linkAccountId = req.session.authLinkAccountId || null;
        const completion = await saveAuthenticatedUser(user, { linkAccountId, req });
        req.session.authReturnTo = null;
        req.session.authLinkAccountId = null;
        res.clearCookie('omerta_auth_return_to', authReturnCookieOptions(false));
        if (completion.requiresTwoFactor) {
          return res.redirect(redirectWithParams(returnTo, { twoFactor: completion.challenge, provider }));
        }
        setAuthSessionCookie(res, completion.token);
        return res.redirect(redirectWithParams(returnTo, { signedIn: 1, accountId: completion.accountId, provider }));
      } catch (error) {
        req.session.authLinkAccountId = null;
        res.clearCookie('omerta_auth_return_to', authReturnCookieOptions(false));
        console.error(`${provider} login save failed: ${error.message}`, error.code ? `(${error.code})` : '');
        return res.redirect(redirectWithParams(returnTo, { error: classifyAuthError(error) }));
      }
    })(req, res, next);
  };
}

app.get('/api/auth/config', (req, res) => {
  setNoStore(res);
  res.json(publicAuthConfigSnapshot());
});

app.get('/api/integrations/catalog', (req, res) => {
  setPublicCache(res, 300);
  res.json({ providers: publicExternalApiCatalog() });
});

app.get('/api/me/api-connections', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    const result = await pool.query(
      `SELECT provider, username, base_url, credential_cipher, settings, display_on_profile,
              sync_status, last_verified_at, last_sync_error, metadata, updated_at
       FROM external_api_connections
       WHERE account_id = $1
       ORDER BY provider ASC`,
      [req.steamId]
    );
    res.json({
      providers: publicExternalApiCatalog(),
      connections: result.rows.map(row => publicExternalConnectionRow(row)).filter(Boolean)
    });
  } catch (err) {
    console.error('API connection list failed:', err.message);
    res.status(500).json({ error: 'Could not load API connections' });
  }
});

app.put('/api/me/api-connections/:provider', requireUser, async (req, res) => {
  setNoStore(res);
  const provider = externalApiProvider(req.params.provider);
  const config = provider ? EXTERNAL_API_CONNECTION_CATALOG[provider] : null;
  if (!config) return res.status(404).json({ error: 'Unknown API provider' });
  if (!config.userConfigurable) return res.status(400).json({ error: `${config.label} is configured by the site operator` });
  if (!rateLimit(`api-connection:save:${req.steamId}`, 60 * 1000, 20)) {
    return res.status(429).json({ error: 'Too many API connection changes. Try again shortly.' });
  }

  const username = sanitizeExternalApiUsername(req.body?.username);
  const requestedBaseUrl = String(req.body?.baseUrl || '').trim();
  const baseUrl = sanitizeExternalApiBaseUrl(requestedBaseUrl, config.defaultBaseUrl);
  const credential = String(req.body?.credential || '').trim();
  const settings = sanitizeExternalApiSettings(req.body?.settings, config.settingsFields || []);
  const displayOnProfile = typeof req.body?.displayOnProfile === 'boolean'
    ? req.body.displayOnProfile
    : config.defaultDisplayOnProfile !== false;

  if (config.needsUsername && !username) return res.status(400).json({ error: `${config.label} username is required` });
  if (config.needsBaseUrl && !baseUrl) return res.status(400).json({ error: `Enter a valid HTTPS ${config.label} server URL` });
  if (credential.length > 4096) return res.status(400).json({ error: `${config.credentialLabel || 'Credential'} is too long` });
  if (!username && !baseUrl && !credential && Object.keys(settings).length === 0) {
    return res.status(400).json({ error: 'Enter at least one connection setting' });
  }

  try {
    const existing = await pool.query(
      `SELECT credential_cipher, metadata, last_verified_at
       FROM external_api_connections
       WHERE account_id = $1 AND provider = $2`,
      [req.steamId, provider]
    );
    const existingRow = existing.rows[0] || {};
    const effectiveCredential = credential || decryptOAuthToken(existingRow.credential_cipher);
    let metadata = existingRow.metadata && typeof existingRow.metadata === 'object' ? existingRow.metadata : {};
    let syncStatus = effectiveCredential || config.method === 'public_username' ? 'saved' : 'profile_only';
    let lastVerifiedAt = existingRow.last_verified_at || null;
    let lastSyncError = null;

    if (config.verify === 'monkeytype') {
      if (!effectiveCredential) return res.status(400).json({ error: 'Monkeytype ApeKey is required' });
      metadata = await verifyMonkeytypeApeKey(effectiveCredential);
      syncStatus = 'verified';
      lastVerifiedAt = new Date();
    }
    if (config.verify === 'openweather') {
      metadata = await verifyOpenWeatherLocation(settings.location);
      syncStatus = 'verified';
      lastVerifiedAt = new Date();
    }

    const result = await pool.query(
      `INSERT INTO external_api_connections (
         account_id, provider, username, base_url, credential_cipher, settings,
         display_on_profile, sync_status, last_verified_at, last_sync_error, metadata, updated_at
       )
       VALUES ($1, $2, NULLIF($3, ''), NULLIF($4, ''), $5, $6::jsonb, $7, $8, $9, $10, $11::jsonb, NOW())
       ON CONFLICT (account_id, provider) DO UPDATE
       SET username = EXCLUDED.username,
           base_url = EXCLUDED.base_url,
           credential_cipher = COALESCE(EXCLUDED.credential_cipher, external_api_connections.credential_cipher),
           settings = EXCLUDED.settings,
           display_on_profile = EXCLUDED.display_on_profile,
           sync_status = EXCLUDED.sync_status,
           last_verified_at = EXCLUDED.last_verified_at,
           last_sync_error = EXCLUDED.last_sync_error,
           metadata = EXCLUDED.metadata,
           updated_at = NOW()
       RETURNING provider, username, base_url, credential_cipher, settings, display_on_profile,
                 sync_status, last_verified_at, last_sync_error, metadata, updated_at`,
      [
        req.steamId,
        provider,
        username,
        baseUrl,
        credential ? encryptOAuthToken(credential) : null,
        JSON.stringify(settings),
        displayOnProfile,
        syncStatus,
        lastVerifiedAt,
        lastSyncError,
        JSON.stringify(metadata)
      ]
    );
    res.json({ connection: publicExternalConnectionRow(result.rows[0]) });
  } catch (err) {
    console.error(`${provider} API connection save failed:`, err.message);
    const verificationLabels = { monkeytype: 'Monkeytype', openweather: 'Weather' };
    const verificationLabel = verificationLabels[config.verify];
    const message = verificationLabel
      ? `${verificationLabel} could not verify that setting: ${String(err.message || 'verification failed').slice(0, 180)}`
      : 'Could not save API connection';
    res.status(verificationLabel ? 400 : 500).json({ error: message });
  }
});

app.post('/api/me/api-connections/:provider/refresh', requireUser, async (req, res) => {
  setNoStore(res);
  const provider = externalApiProvider(req.params.provider);
  const config = provider ? EXTERNAL_API_CONNECTION_CATALOG[provider] : null;
  if (!config?.verify) return res.status(400).json({ error: 'This provider does not have automatic verification yet' });
  if (!rateLimit(`api-connection:refresh:${req.steamId}:${provider}`, 60 * 1000, 4)) {
    return res.status(429).json({ error: 'That connection was refreshed recently. Try again shortly.' });
  }

  try {
    const existing = await pool.query(
      `SELECT credential_cipher, settings
       FROM external_api_connections
       WHERE account_id = $1 AND provider = $2`,
      [req.steamId, provider]
    );
    if (!existing.rows.length) return res.status(404).json({ error: `${config.label} is not connected` });
    const connection = existing.rows[0];
    const credential = decryptOAuthToken(connection.credential_cipher);
    let metadata = {};
    if (config.verify === 'monkeytype') {
      if (!credential) return res.status(400).json({ error: `${config.credentialLabel || 'Credential'} is missing` });
      metadata = await verifyMonkeytypeApeKey(credential);
    } else if (config.verify === 'openweather') {
      metadata = await verifyOpenWeatherLocation(connection.settings?.location);
    }
    const result = await pool.query(
      `UPDATE external_api_connections
       SET metadata = $3::jsonb, sync_status = 'verified', last_verified_at = NOW(),
           last_sync_error = NULL, updated_at = NOW()
       WHERE account_id = $1 AND provider = $2
       RETURNING provider, username, base_url, credential_cipher, settings, display_on_profile,
                 sync_status, last_verified_at, last_sync_error, metadata, updated_at`,
      [req.steamId, provider, JSON.stringify(metadata)]
    );
    res.json({ connection: publicExternalConnectionRow(result.rows[0]) });
  } catch (err) {
    console.error(`${provider} API connection refresh failed:`, err.message);
    await pool.query(
      `UPDATE external_api_connections
       SET sync_status = 'error', last_sync_error = $3, updated_at = NOW()
       WHERE account_id = $1 AND provider = $2`,
      [req.steamId, provider, String(err.message || 'Refresh failed').slice(0, 240)]
    ).catch(updateErr => console.error(`${provider} API connection error-state save failed:`, updateErr.message));
    res.status(400).json({ error: `${config.label} refresh failed: ${String(err.message || '').slice(0, 180)}` });
  }
});

app.delete('/api/me/api-connections/:provider', requireUser, async (req, res) => {
  setNoStore(res);
  const provider = externalApiProvider(req.params.provider);
  if (!provider) return res.status(404).json({ error: 'Unknown API provider' });
  try {
    const result = await pool.query(
      'DELETE FROM external_api_connections WHERE account_id = $1 AND provider = $2',
      [req.steamId, provider]
    );
    res.json({ ok: true, removed: result.rowCount > 0 });
  } catch (err) {
    console.error(`${provider} API connection removal failed:`, err.message);
    res.status(500).json({ error: 'Could not remove API connection' });
  }
});

app.get('/api/ai-opinion/config', (req, res) => {
  setNoStore(res);
  res.json({
    providers: publicAiOpinionProviders(),
    defaultProvider: defaultAiOpinionProviderId()
  });
});

app.post('/api/ai-opinion', async (req, res) => {
  setNoStore(res);
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!rateLimit(`ai-opinion:${ip}`, 10 * 60 * 1000, 4)) {
    return res.status(429).json({ error: 'AI opinion requests are cooling down. Try again shortly.' });
  }
  const providerId = String(req.body?.provider || defaultAiOpinionProviderId()).toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const provider = AI_OPINION_PROVIDER_CONFIG[providerId];
  if (!provider) return res.status(400).json({ error: 'Unknown AI provider' });
  if (!provider.apiKey) return res.status(503).json({ error: `${provider.label} is not configured yet` });
  try {
    const opinion = await generateAiOpinion(provider);
    res.json({
      provider: provider.id,
      label: provider.label,
      vendor: provider.vendor,
      model: provider.model,
      opinion,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error(`AI opinion failed for ${provider.id}:`, error.message, error.body || '');
    const failure = aiOpinionFailure(provider, error);
    res.status(failure.status).json(failure);
  }
});

app.post('/api/me/adult-session', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`adult-session:${req.steamId}`, 10 * 60 * 1000, 12)) return res.status(429).json({ error: '18+ verification is cooling down' });
  const birthdate = String(req.body?.birthdate || '');
  const allowed = adultBirthdateIs18(birthdate);
  try {
    const current = await pool.query('SELECT settings FROM user_settings WHERE steam_id = $1 LIMIT 1', [req.steamId]);
    const settings = sanitizeUserSettings({
      ...(current.rows[0]?.settings || {}),
      adultBirthdate: birthdate,
      adultVerified: allowed,
      adultBlocked: !allowed,
      adultMode: false
    });
    await pool.query(
      `INSERT INTO user_settings (steam_id, settings)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (steam_id) DO UPDATE SET settings = EXCLUDED.settings, updated_at = NOW()`,
      [req.steamId, JSON.stringify(settings)]
    );
    if (!allowed) {
      clearAdultSessionCookie(res);
      return res.status(403).json({ error: '18+ verification was not accepted' });
    }
    const expiresAt = Date.now() + ADULT_SESSION_TTL_MS;
    const adultSession = signAdultSessionProof(req.steamId, req.token, expiresAt);
    setAdultSessionCookie(res, adultSession);
    res.json({ success: true, adultSession, expiresAt: new Date(expiresAt).toISOString() });
  } catch (err) {
    logEndpointError(req, err, 'Adult session verification failed');
    res.status(500).json({ error: 'Could not verify the 18+ session' });
  }
});

app.delete('/api/me/adult-session', requireUser, (req, res) => {
  setNoStore(res);
  clearAdultSessionCookie(res);
  res.json({ success: true });
});

app.post('/api/auth/link-ticket', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`auth-link-ticket:${req.steamId}`, 60 * 1000, 10)) return res.status(429).json({ error: 'Account linking is cooling down' });
  const provider = normalizeProvider(req.body?.provider);
  if (!provider) return res.status(400).json({ error: 'Unknown account provider' });
  const adultVerified = ADULT_AUTH_PROVIDER_NAMES.has(provider)
    ? await requestHasAdultAccess(req, req.steamId, pool, req.token)
    : false;
  if (ADULT_AUTH_PROVIDER_NAMES.has(provider) && !adultVerified) {
    return res.status(403).json({ error: 'Fresh 18+ session verification is required for this connection' });
  }
  res.json({ ticket: issueAuthLinkTicket(req.steamId, provider, adultVerified), expiresInSeconds: AUTH_LINK_TICKET_TTL_MS / 1000 });
});

app.get('/api/auth/session-token', async (req, res) => {
  setNoStore(res);
  const token = getRequestAuthToken(req);
  if (!token || !dbConnected) return res.status(401).json({ error: 'No session token' });
  const accountId = await getUserFromToken(token, req);
  if (!accountId) return res.status(401).json({ error: 'Invalid session token' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tax = await applyInactivityTaxWithoutBlockingAuth(client, accountId, req, 'session refresh');
    await client.query('UPDATE players SET last_login_at = NOW() WHERE steam_id = $1', [accountId]);
    await client.query('COMMIT');
    res.json({ success: true, token, inactivityTax: tax });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Session token refresh failed');
    res.status(500).json(authErrorResponse(err));
  } finally {
    client.release();
  }
});

app.post('/api/auth/register', async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    await ensureAuthSchemaReady();
  } catch (err) {
    return res.status(503).json(authErrorResponse(err));
  }
  if (!rateLimit(`local-register:${req.ip || req.socket.remoteAddress}`, 15 * 60 * 1000, 8)) {
    return res.status(429).json({ error: 'Too many registration attempts' });
  }

  const loginUsername = cleanLoginUsername(req.body.username);
  const email = cleanEmail(req.body.email);
  if (!loginUsername) return res.status(400).json({ error: 'Username must be 3-32 letters, numbers, dots, dashes, or underscores' });
  if (!email) return res.status(400).json({ error: 'Enter a valid email address' });

  let passwordHash;
  try {
    passwordHash = hashPassword(req.body.password);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const accountId = `local:${crypto.randomUUID()}`;
  const emailNormalized = normalizeEmail(email);
  const loginNormalized = normalizeLoginUsername(loginUsername);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const emailAccount = await findAccountByNormalizedEmail(client, emailNormalized, email);
    if (emailAccount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'That email is already tied to an account. Sign in with that account first.' });
    }
    await client.query(
      `INSERT INTO players (steam_id, username, login_username, login_username_normalized, email, email_normalized, password_hash, password_updated_at, last_login_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())`,
      [accountId, loginUsername, loginUsername, loginNormalized, email, emailNormalized, passwordHash]
    );
    await saveIdentity(client, accountId, {
      provider: 'local',
      providerUserId: accountId.slice('local:'.length),
      username: loginUsername,
      avatar: null,
      email
    });
    const token = await issueSessionToken(accountId, client, req);
    await client.query('COMMIT');
    setAuthSessionCookie(res, token);
    res.json({ success: true, token });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ error: 'That username or email is already in use' });
    logEndpointError(req, err, 'Account registration failed');
    res.status(500).json(authErrorResponse(err));
  } finally {
    client.release();
  }
});

app.post('/api/auth/local', async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    await ensureAuthSchemaReady();
  } catch (err) {
    return res.status(503).json(authErrorResponse(err));
  }
  if (!rateLimit(`local-login:${req.ip || req.socket.remoteAddress}`, 15 * 60 * 1000, 20)) {
    return res.status(429).json({ error: 'Too many login attempts' });
  }

  const login = String(req.body.login || req.body.username || req.body.email || '').trim();
  const password = String(req.body.password || '');
  if (!login || !password) return res.status(400).json({ error: 'Missing login or password' });

  const loginNormalized = normalizeLoginUsername(login);
  const emailNormalized = normalizeEmail(login);
  const client = await pool.connect();
  let failureStage = 'account lookup';
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT steam_id, password_hash
       FROM players
       WHERE deleted_at IS NULL
         AND (
           login_username_normalized = $1
           OR lower(login_username) = $1
           OR email_normalized = $2
           OR lower(email) = $3
         )
       LIMIT 1`,
      [loginNormalized, emailNormalized, login.toLowerCase()]
    );
    const row = result.rows[0];
    if (!row?.password_hash || !verifyPassword(password, row.password_hash)) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'Invalid login or password' });
    }
    failureStage = 'two-factor check';
    const twoFactor = await accountTwoFactorState(client, row.steam_id);
    let token = null;
    let challenge = null;
    if (twoFactor.enabled) {
      challenge = await createTwoFactorLoginChallenge(client, row.steam_id, 'local');
    } else {
      failureStage = 'inactivity check';
      await applyInactivityTaxWithoutBlockingAuth(client, row.steam_id, req, 'local sign-in');
      failureStage = 'account update';
      await client.query('UPDATE players SET last_login_at = NOW() WHERE steam_id = $1', [row.steam_id]);
      failureStage = 'session creation';
      token = await issueSessionToken(row.steam_id, client, req);
    }
    failureStage = 'commit';
    await client.query('COMMIT');
    if (challenge) return res.json({ success: true, requiresTwoFactor: true, challenge });
    setAuthSessionCookie(res, token);
    res.json({ success: true, token });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, `Local sign-in failed during ${failureStage}`);
    const response = authErrorResponse(err);
    response.stage = failureStage;
    if (failureStage !== 'account lookup' && response.code === 'login_failed') {
      response.error = 'Your credentials were accepted, but the session could not be finished. Please try again.';
    }
    res.status(500).json(response);
  } finally {
    client.release();
  }
});

app.post('/api/auth/2fa/verify', async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    await ensureAuthSchemaReady();
  } catch (err) {
    return res.status(503).json(authErrorResponse(err));
  }
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const challenge = String(req.body?.challenge || '').trim();
  const code = String(req.body?.code || '').trim();
  if (!challenge || !code) return res.status(400).json({ error: 'Enter your authenticator code or recovery key' });
  if (!rateLimit(`two-factor-verify:${ip}:${challenge.slice(0, 12)}`, 15 * 60 * 1000, 12)) {
    return res.status(429).json({ error: 'Too many two-factor attempts. Start sign-in again.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT c.id, c.account_id, c.attempts, c.provider,
              p.totp_secret_cipher, p.totp_enabled_at, p.totp_last_counter
       FROM auth_two_factor_challenges c
       JOIN players p ON p.steam_id = c.account_id
       WHERE c.challenge_hash = $1
         AND c.used_at IS NULL
         AND c.expires_at > NOW()
         AND p.deleted_at IS NULL
       LIMIT 1
       FOR UPDATE OF c, p`,
      [twoFactorChallengeHash(challenge)]
    );
    const row = result.rows[0];
    if (!row || row.attempts >= TWO_FACTOR_MAX_ATTEMPTS || !row.totp_secret_cipher || !row.totp_enabled_at) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'This two-factor challenge is invalid or expired. Sign in again.' });
    }

    let verifiedCounter = null;
    let usedRecoveryKey = false;
    if (/^\d{6}$/.test(code.replace(/\s/g, ''))) {
      const secret = decryptTotpSecret(row.totp_secret_cipher);
      verifiedCounter = verifyTotpCode(secret, code, {
        window: 1,
        lastCounter: row.totp_last_counter === null ? null : Number(row.totp_last_counter)
      });
    } else {
      usedRecoveryKey = await consumeRecoveryKeyForAccount(client, row.account_id, code);
    }

    if (verifiedCounter === null && !usedRecoveryKey) {
      await client.query(
        `UPDATE auth_two_factor_challenges
         SET attempts = attempts + 1,
             used_at = CASE WHEN attempts + 1 >= $2 THEN NOW() ELSE used_at END
         WHERE id = $1`,
        [row.id, TWO_FACTOR_MAX_ATTEMPTS]
      );
      await client.query('COMMIT');
      return res.status(401).json({ error: 'Invalid authenticator code or recovery key' });
    }

    await client.query('UPDATE auth_two_factor_challenges SET used_at = NOW() WHERE id = $1', [row.id]);
    await applyInactivityTaxWithoutBlockingAuth(client, row.account_id, req, 'two-factor sign-in');
    if (verifiedCounter !== null) {
      await client.query('UPDATE players SET totp_last_counter = $1, last_login_at = NOW() WHERE steam_id = $2', [verifiedCounter, row.account_id]);
    } else {
      await client.query('UPDATE players SET last_login_at = NOW() WHERE steam_id = $1', [row.account_id]);
    }
    const token = await issueSessionToken(row.account_id, client, req);
    await client.query('COMMIT');
    setAuthSessionCookie(res, token);
    res.json({ success: true, token, recoveryKeyUsed: usedRecoveryKey });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Two-factor sign-in failed');
    res.status(500).json({ error: 'Could not finish two-factor sign-in' });
  } finally {
    client.release();
  }
});

app.post('/api/auth/recovery/request', async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    await ensureAuthSchemaReady();
  } catch (err) {
    return res.status(503).json(authErrorResponse(err));
  }
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!rateLimit(`recovery-request:${ip}`, 15 * 60 * 1000, 8)) {
    return res.status(429).json({ error: 'Too many recovery attempts. Try again later.' });
  }
  const method = String(req.body.method || '').trim().toLowerCase();
  const identifier = String(req.body.identifier || '').trim();
  const genericMessage = 'If that verified account detail exists, recovery instructions have been sent.';
  if (!['email', 'sms'].includes(method)) return res.status(400).json({ error: 'Choose email or SMS recovery' });
  if (method === 'email' && !EMAIL_RECOVERY_ENABLED) return res.status(503).json({ error: 'Email recovery is not configured yet' });
  if (method === 'sms' && !SMS_RECOVERY_ENABLED) return res.status(503).json({ error: 'SMS recovery is not configured yet' });

  try {
    let accountId = null;
    let target = null;
    if (method === 'email') {
      const email = cleanEmail(identifier);
      if (!email) return res.status(400).json({ error: 'Enter a valid email address' });
      accountId = await findAccountByNormalizedEmail(pool, normalizeEmail(email), email);
      target = email;
    } else {
      const phone = cleanPhoneE164(identifier);
      if (!phone) return res.status(400).json({ error: 'Enter a phone number in international format, such as +13065550123' });
      const result = await pool.query(
        `SELECT steam_id FROM players
         WHERE phone_e164 = $1 AND phone_verified_at IS NOT NULL AND deleted_at IS NULL
         LIMIT 1`,
        [phone]
      );
      accountId = result.rows[0]?.steam_id || null;
      target = phone;
    }

    let publicChallengeId = method === 'sms' ? crypto.randomUUID() : null;
    if (accountId) {
      const secret = method === 'email'
        ? crypto.randomBytes(32).toString('base64url')
        : String(crypto.randomInt(100000, 1000000));
      const challengeId = await createRecoveryChallenge(
        pool,
        accountId,
        method,
        secret,
        target,
        RECOVERY_CHALLENGE_MINUTES
      );
      publicChallengeId = method === 'sms' ? challengeId : null;
      try {
        if (method === 'email') {
          const token = `${challengeId}.${secret}`;
          const resetUrl = new URL(PASSWORD_RESET_PUBLIC_ORIGIN);
          resetUrl.searchParams.set('reset', token);
          await sendRecoveryEmail(target, resetUrl.toString());
        } else {
          await sendRecoverySms(target, `Your OMERTA password reset code is ${secret}. It expires in ${RECOVERY_CHALLENGE_MINUTES} minutes.`);
        }
      } catch (deliveryError) {
        await pool.query('DELETE FROM account_recovery_challenges WHERE id = $1', [challengeId]).catch(() => {});
        logEndpointError(req, deliveryError, `${method.toUpperCase()} recovery delivery failed`);
      }
    }
    res.json({ success: true, message: genericMessage, challengeId: publicChallengeId });
  } catch (err) {
    logEndpointError(req, err, 'Recovery request failed');
    // Do not reveal whether an account exists, even if its lookup or delivery failed.
    res.json({ success: true, message: genericMessage, challengeId: method === 'sms' ? crypto.randomUUID() : null });
  }
});

app.post('/api/auth/recovery/reset', async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    await ensureAuthSchemaReady();
  } catch (err) {
    return res.status(503).json(authErrorResponse(err));
  }
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!rateLimit(`recovery-reset:${ip}`, 15 * 60 * 1000, 12)) {
    return res.status(429).json({ error: 'Too many recovery attempts. Try again later.' });
  }
  const method = String(req.body.method || '').trim().toLowerCase();
  const secret = String(req.body.secret || '').trim();
  const token = String(req.body.token || '').trim();
  let passwordHash;
  try {
    passwordHash = hashPassword(req.body.password);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  if (!['recovery_key', 'email', 'sms'].includes(method)) return res.status(400).json({ error: 'Invalid recovery method' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let accountId = null;
    let recoveryCodeId = null;
    let challengeId = null;
    if (method === 'recovery_key') {
      const normalizedCode = normalizeRecoveryCode(secret);
      if (normalizedCode.length < 20) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Invalid or already-used recovery key' });
      }
      const result = await client.query(
        `SELECT rc.id, rc.account_id
         FROM account_recovery_codes rc
         JOIN players p ON p.steam_id = rc.account_id
         WHERE rc.code_hash = $1 AND rc.used_at IS NULL AND p.deleted_at IS NULL
         LIMIT 1
         FOR UPDATE OF rc`,
        [recoveryCodeHash(normalizedCode)]
      );
      recoveryCodeId = result.rows[0]?.id || null;
      accountId = result.rows[0]?.account_id || null;
    } else {
      const suppliedToken = method === 'email' ? token : `${req.body.challengeId || ''}.${secret}`;
      const separator = suppliedToken.indexOf('.');
      const id = separator > 0 ? suppliedToken.slice(0, separator) : '';
      const challengeSecret = separator > 0 ? suppliedToken.slice(separator + 1) : '';
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) || !challengeSecret) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Invalid or expired recovery request' });
      }
      const result = await client.query(
        `SELECT id, account_id, secret_hash, attempts
         FROM account_recovery_challenges
         WHERE id = $1 AND method = $2 AND used_at IS NULL AND expires_at > NOW()
         LIMIT 1
         FOR UPDATE`,
        [id, method]
      );
      const row = result.rows[0];
      const actualHash = recoverySecretHash(`${method}:${challengeSecret}`);
      const hashesMatch = row?.secret_hash
        && Buffer.byteLength(row.secret_hash) === Buffer.byteLength(actualHash)
        && crypto.timingSafeEqual(Buffer.from(row.secret_hash), Buffer.from(actualHash));
      if (!row || row.attempts >= 5 || !hashesMatch) {
        if (row) await client.query('UPDATE account_recovery_challenges SET attempts = attempts + 1 WHERE id = $1', [row.id]);
        await client.query('COMMIT');
        return res.status(400).json({ error: 'Invalid or expired recovery request' });
      }
      challengeId = row.id;
      accountId = row.account_id;
    }
    if (!accountId) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: method === 'recovery_key' ? 'Invalid or already-used recovery key' : 'Invalid or expired recovery request' });
    }

    await client.query(
      'UPDATE players SET password_hash = $1, password_updated_at = NOW(), last_login_at = NOW() WHERE steam_id = $2',
      [passwordHash, accountId]
    );
    if (recoveryCodeId) await client.query('UPDATE account_recovery_codes SET used_at = NOW() WHERE id = $1', [recoveryCodeId]);
    if (challengeId) await client.query('UPDATE account_recovery_challenges SET used_at = NOW() WHERE id = $1', [challengeId]);
    await client.query(
      `UPDATE account_recovery_challenges
       SET used_at = COALESCE(used_at, NOW())
       WHERE account_id = $1 AND used_at IS NULL`,
      [accountId]
    );
    await client.query('DELETE FROM web_sessions WHERE steam_id = $1', [accountId]);
    const sessionToken = await issueSessionToken(accountId, client, req);
    await client.query('COMMIT');
    setAuthSessionCookie(res, sessionToken);
    res.json({ success: true, token: sessionToken });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Password recovery reset failed');
    res.status(500).json({ error: 'Could not reset the password' });
  } finally {
    client.release();
  }
});

app.get('/api/me/2fa', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    await ensureAuthSchemaReady();
    const result = await pool.query(
      `SELECT totp_enabled_at,
              (SELECT COUNT(*)::int FROM account_recovery_codes rc
               WHERE rc.account_id = p.steam_id AND rc.used_at IS NULL) AS unused_codes
       FROM players p
       WHERE steam_id = $1
       LIMIT 1`,
      [req.steamId]
    );
    const row = result.rows[0] || {};
    res.json({
      enabled: Boolean(row.totp_enabled_at),
      enabledAt: row.totp_enabled_at || null,
      unusedRecoveryKeys: Number(row.unused_codes) || 0,
      standard: 'TOTP (RFC 6238)',
      compatibleApps: ['Google Authenticator', 'Authy', 'Microsoft Authenticator', '1Password']
    });
  } catch (err) {
    logEndpointError(req, err, 'Two-factor status failed');
    res.status(500).json({ error: 'Could not load two-factor settings' });
  }
});

app.post('/api/me/2fa/setup', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`two-factor-setup:${req.steamId}`, 60 * 60 * 1000, 6)) {
    return res.status(429).json({ error: 'Two-factor setup is cooling down' });
  }
  try {
    await ensureAuthSchemaReady();
    const player = await pool.query(
      'SELECT username, login_username, totp_enabled_at FROM players WHERE steam_id = $1 LIMIT 1',
      [req.steamId]
    );
    if (player.rows[0]?.totp_enabled_at) return res.status(409).json({ error: 'Two-factor authentication is already enabled' });
    const secret = generateTotpSecret();
    const accountName = player.rows[0]?.login_username || player.rows[0]?.username || `UID ${req.steamId}`;
    const otpAuthUri = buildOtpAuthUri(secret, String(accountName).slice(0, 80), { issuer: 'OMERTA' });
    const qrDataUrl = await QRCode.toDataURL(otpAuthUri, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 240,
      color: { dark: '#160b09', light: '#fffaf6' }
    });
    await pool.query(
      `INSERT INTO auth_totp_setups (account_id, secret_cipher, created_at, expires_at)
       VALUES ($1, $2, NOW(), NOW() + ($3::int * INTERVAL '1 minute'))
       ON CONFLICT (account_id) DO UPDATE
       SET secret_cipher = EXCLUDED.secret_cipher,
           created_at = NOW(),
           expires_at = EXCLUDED.expires_at`,
      [req.steamId, encryptTotpSecret(secret), TWO_FACTOR_SETUP_MINUTES]
    );
    res.json({ success: true, secret, otpAuthUri, qrDataUrl, expiresInMinutes: TWO_FACTOR_SETUP_MINUTES });
  } catch (err) {
    logEndpointError(req, err, 'Two-factor setup failed');
    res.status(500).json({ error: 'Could not start two-factor setup' });
  }
});

app.post('/api/me/2fa/enable', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`two-factor-enable:${req.steamId}`, 15 * 60 * 1000, 10)) {
    return res.status(429).json({ error: 'Too many two-factor setup attempts' });
  }
  const code = String(req.body?.code || '').trim();
  if (!/^\d{6}$/.test(code.replace(/\s/g, ''))) return res.status(400).json({ error: 'Enter the six-digit authenticator code' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT s.secret_cipher
       FROM auth_totp_setups s
       JOIN players p ON p.steam_id = s.account_id
       WHERE s.account_id = $1 AND s.expires_at > NOW() AND p.totp_enabled_at IS NULL
       LIMIT 1
       FOR UPDATE OF s, p`,
      [req.steamId]
    );
    const secretCipher = result.rows[0]?.secret_cipher;
    if (!secretCipher) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Two-factor setup expired. Start again.' });
    }
    const secret = decryptTotpSecret(secretCipher);
    const counter = verifyTotpCode(secret, code, { window: 1 });
    if (counter === null) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'That authenticator code is not valid' });
    }
    await client.query(
      `UPDATE players
       SET totp_secret_cipher = $1, totp_enabled_at = NOW(), totp_last_counter = NULL
       WHERE steam_id = $2`,
      [secretCipher, req.steamId]
    );
    await client.query('DELETE FROM auth_totp_setups WHERE account_id = $1', [req.steamId]);
    await client.query('COMMIT');
    res.json({ success: true, enabled: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Two-factor enable failed');
    res.status(500).json({ error: 'Could not enable two-factor authentication' });
  } finally {
    client.release();
  }
});

app.delete('/api/me/2fa', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`two-factor-disable:${req.steamId}`, 15 * 60 * 1000, 10)) {
    return res.status(429).json({ error: 'Too many two-factor attempts' });
  }
  const code = String(req.body?.code || '').trim();
  if (!code) return res.status(400).json({ error: 'Enter an authenticator code or recovery key' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT totp_secret_cipher, totp_enabled_at
       FROM players
       WHERE steam_id = $1 AND deleted_at IS NULL
       LIMIT 1
       FOR UPDATE`,
      [req.steamId]
    );
    const row = result.rows[0] || {};
    if (!row.totp_secret_cipher || !row.totp_enabled_at) {
      await client.query('ROLLBACK');
      return res.json({ success: true, enabled: false });
    }
    let verified = false;
    if (/^\d{6}$/.test(code.replace(/\s/g, ''))) {
      verified = verifyTotpCode(decryptTotpSecret(row.totp_secret_cipher), code, { window: 1 }) !== null;
    } else {
      verified = await consumeRecoveryKeyForAccount(client, req.steamId, code);
    }
    if (!verified) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'Invalid authenticator code or recovery key' });
    }
    await client.query(
      `UPDATE players
       SET totp_secret_cipher = NULL, totp_enabled_at = NULL, totp_last_counter = NULL
       WHERE steam_id = $1`,
      [req.steamId]
    );
    await client.query('DELETE FROM auth_totp_setups WHERE account_id = $1', [req.steamId]);
    await client.query('DELETE FROM auth_two_factor_challenges WHERE account_id = $1', [req.steamId]);
    await client.query('COMMIT');
    res.json({ success: true, enabled: false });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Two-factor disable failed');
    res.status(500).json({ error: 'Could not disable two-factor authentication' });
  } finally {
    client.release();
  }
});

app.get('/api/me/recovery', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    await ensureAuthSchemaReady();
    const result = await pool.query(
      `SELECT p.email, p.phone_e164, p.phone_verified_at,
              (SELECT COUNT(*)::int FROM account_recovery_codes rc WHERE rc.account_id = p.steam_id AND rc.used_at IS NULL) AS unused_codes,
              (SELECT MAX(created_at) FROM account_recovery_codes rc WHERE rc.account_id = p.steam_id) AS codes_created_at
       FROM players p WHERE p.steam_id = $1 LIMIT 1`,
      [req.steamId]
    );
    const row = result.rows[0] || {};
    res.json({
      recoveryKeys: true,
      unusedCodes: Number(row.unused_codes) || 0,
      codesCreatedAt: row.codes_created_at || null,
      emailEnabled: EMAIL_RECOVERY_ENABLED,
      email: maskEmail(row.email),
      smsEnabled: SMS_RECOVERY_ENABLED,
      phone: row.phone_verified_at ? maskPhone(row.phone_e164) : '',
      phoneVerified: Boolean(row.phone_verified_at)
    });
  } catch (err) {
    logEndpointError(req, err, 'Recovery status failed');
    res.status(500).json({ error: 'Could not load recovery settings' });
  }
});

app.post('/api/me/recovery-codes', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`recovery-codes:${req.steamId}`, 60 * 60 * 1000, 4)) {
    return res.status(429).json({ error: 'Recovery keys were regenerated too recently' });
  }
  try {
    await ensureAuthSchemaReady();
  } catch (err) {
    return res.status(503).json(authErrorResponse(err));
  }
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'UPDATE account_recovery_codes SET used_at = NOW() WHERE account_id = $1 AND used_at IS NULL',
      [req.steamId]
    );
    for (const code of codes) {
      await client.query(
        'INSERT INTO account_recovery_codes (account_id, code_hash) VALUES ($1, $2)',
        [req.steamId, recoveryCodeHash(code)]
      );
    }
    await client.query('COMMIT');
    res.json({ success: true, codes, unusedCodes: codes.length, createdAt: new Date().toISOString() });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Recovery key generation failed');
    res.status(500).json({ error: 'Could not generate recovery keys' });
  } finally {
    client.release();
  }
});

app.post('/api/me/phone/request', requireUser, async (req, res) => {
  setNoStore(res);
  if (!SMS_RECOVERY_ENABLED) return res.status(503).json({ error: 'SMS recovery is not configured yet' });
  if (!rateLimit(`phone-verify:${req.steamId}`, 15 * 60 * 1000, 4)) {
    return res.status(429).json({ error: 'Too many phone verification requests' });
  }
  const phone = cleanPhoneE164(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'Use international format, such as +13065550123' });
  try {
    await ensureAuthSchemaReady();
    const duplicate = await pool.query(
      'SELECT steam_id FROM players WHERE phone_e164 = $1 AND phone_verified_at IS NOT NULL AND steam_id <> $2 LIMIT 1',
      [phone, req.steamId]
    );
    if (duplicate.rows.length) return res.status(409).json({ error: 'That verified phone is already used by another account' });
    const secret = String(crypto.randomInt(100000, 1000000));
    const challengeId = await createRecoveryChallenge(pool, req.steamId, 'phone_verify', secret, phone, PHONE_VERIFICATION_MINUTES);
    try {
      await sendRecoverySms(phone, `Your OMERTA phone verification code is ${secret}. It expires in ${PHONE_VERIFICATION_MINUTES} minutes.`);
    } catch (deliveryError) {
      await pool.query('DELETE FROM account_recovery_challenges WHERE id = $1', [challengeId]).catch(() => {});
      throw deliveryError;
    }
    res.json({ success: true, challengeId });
  } catch (err) {
    logEndpointError(req, err, 'Phone verification request failed');
    res.status(502).json({ error: 'Could not send the phone verification code' });
  }
});

app.post('/api/me/phone/verify', requireUser, async (req, res) => {
  setNoStore(res);
  const challengeId = String(req.body.challengeId || '').trim();
  const secret = String(req.body.code || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(challengeId) || !/^\d{6}$/.test(secret)) {
    return res.status(400).json({ error: 'Enter the six-digit verification code' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT id, secret_hash, delivery_target, attempts
       FROM account_recovery_challenges
       WHERE id = $1 AND account_id = $2 AND method = 'phone_verify'
         AND used_at IS NULL AND expires_at > NOW()
       LIMIT 1 FOR UPDATE`,
      [challengeId, req.steamId]
    );
    const row = result.rows[0];
    const actualHash = recoverySecretHash(`phone_verify:${secret}`);
    const matches = row?.secret_hash
      && Buffer.byteLength(row.secret_hash) === Buffer.byteLength(actualHash)
      && crypto.timingSafeEqual(Buffer.from(row.secret_hash), Buffer.from(actualHash));
    if (!row || row.attempts >= 5 || !matches) {
      if (row) await client.query('UPDATE account_recovery_challenges SET attempts = attempts + 1 WHERE id = $1', [row.id]);
      await client.query('COMMIT');
      return res.status(400).json({ error: 'Invalid or expired verification code' });
    }
    await client.query(
      'UPDATE players SET phone_e164 = $1, phone_verified_at = NOW() WHERE steam_id = $2',
      [row.delivery_target, req.steamId]
    );
    await client.query('UPDATE account_recovery_challenges SET used_at = NOW() WHERE id = $1', [row.id]);
    await client.query('COMMIT');
    res.json({ success: true, phone: maskPhone(row.delivery_target) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') return res.status(409).json({ error: 'That verified phone is already used by another account' });
    logEndpointError(req, err, 'Phone verification failed');
    res.status(500).json({ error: 'Could not verify the phone number' });
  } finally {
    client.release();
  }
});

app.post('/api/me/credentials', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    await ensureAuthSchemaReady();
  } catch (err) {
    return res.status(503).json(authErrorResponse(err));
  }
  const updates = {};
  if (Object.prototype.hasOwnProperty.call(req.body, 'username')) {
    const username = cleanLoginUsername(req.body.username);
    if (!username) return res.status(400).json({ error: 'Username must be 3-32 letters, numbers, dots, dashes, or underscores' });
    updates.loginUsername = username;
    updates.loginUsernameNormalized = normalizeLoginUsername(username);
  }
  if (Object.prototype.hasOwnProperty.call(req.body, 'email')) {
    const email = cleanEmail(req.body.email);
    if (!email) return res.status(400).json({ error: 'Enter a valid email address' });
    updates.email = email;
    updates.emailNormalized = normalizeEmail(email);
  }
  if (Object.prototype.hasOwnProperty.call(req.body, 'password') && String(req.body.password || '').length > 0) {
    try {
      updates.passwordHash = hashPassword(req.body.password);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }
  if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'Nothing to update' });

  const assignments = [];
  const values = [];
  const push = (column, value) => {
    values.push(value);
    assignments.push(`${column} = $${values.length}`);
  };
  if (updates.loginUsername) {
    push('login_username', updates.loginUsername);
    push('login_username_normalized', updates.loginUsernameNormalized);
  }
  if (updates.email) {
    push('email', updates.email);
    push('email_normalized', updates.emailNormalized);
  }
  if (updates.passwordHash) {
    push('password_hash', updates.passwordHash);
    assignments.push('password_updated_at = NOW()');
  }
  values.push(req.steamId);

  try {
    if (updates.loginUsername || updates.email || updates.passwordHash) {
      const authRow = await pool.query('SELECT password_hash FROM players WHERE steam_id = $1 LIMIT 1', [req.steamId]);
      const existingPasswordHash = authRow.rows[0]?.password_hash || null;
      if (existingPasswordHash) {
        const currentPassword = String(req.body.currentPassword || '');
        if (!currentPassword) return res.status(401).json({ error: 'Enter your current password before changing login credentials.' });
        if (!verifyPassword(currentPassword, existingPasswordHash)) {
          return res.status(401).json({ error: 'Current password is incorrect.' });
        }
      }
    }
    if (updates.email) {
      const emailAccount = await findAccountByNormalizedEmail(pool, updates.emailNormalized, updates.email);
      if (emailAccount && emailAccount !== req.steamId) {
        return res.status(409).json({ error: 'That email is already tied to another account' });
      }
    }
    await pool.query(`UPDATE players SET ${assignments.join(', ')} WHERE steam_id = $${values.length}`, values);
    if ((updates.loginUsername || updates.email || updates.passwordHash)) {
      await pool.query(
        `INSERT INTO auth_identities (provider, provider_user_id, account_id, username, email, email_normalized, display_on_profile, linked_at, last_login_at)
         VALUES ('local', $1, $2, $3, $4, $5, true, NOW(), NOW())
         ON CONFLICT (provider, provider_user_id) DO UPDATE
         SET account_id = EXCLUDED.account_id,
             username = COALESCE(EXCLUDED.username, auth_identities.username),
             email = COALESCE(EXCLUDED.email, auth_identities.email),
             email_normalized = COALESCE(EXCLUDED.email_normalized, auth_identities.email_normalized),
             last_login_at = NOW()`,
        [
          isValidPlayerId(req.steamId) && req.steamId.startsWith('local:') ? req.steamId.slice('local:'.length) : req.steamId,
          req.steamId,
          updates.loginUsername || null,
          updates.email || null,
          updates.emailNormalized || null
        ]
      );
    }
    if (updates.loginUsername || updates.email) {
      await pool.query(
        `UPDATE auth_identities
         SET username = COALESCE($1, username),
             email = COALESCE($2, email),
             email_normalized = COALESCE($3, email_normalized)
         WHERE account_id = $4 AND provider = 'local'`,
        [updates.loginUsername || null, updates.email || null, updates.emailNormalized || null, req.steamId]
      );
    }
    clearPublicProfileCache(req.steamId);
    res.json({ success: true });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'That username is already taken' });
    console.error('/api/me/credentials failed:', err.message, err.code ? `(${err.code})` : '');
    res.status(500).json({ error: 'Could not update account', code: classifyAuthError(err) });
  }
});

app.get('/api/me/identities', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    const hasAdultAccess = await requestHasAdultAccess(req, req.steamId, pool, req.token);
    const identities = (await getAccountIdentities(req.steamId))
      .filter(identity => hasAdultAccess || !ADULT_AUTH_PROVIDER_NAMES.has(identity.provider));
    res.json({ identities });
  } catch (err) {
    logEndpointError(req, err, 'Linked account list failed');
    res.status(500).json({ error: 'Could not load linked accounts' });
  }
});

app.patch('/api/me/identity-display', requireUser, async (req, res) => {
  setNoStore(res);
  const provider = normalizeProvider(req.body.provider);
  const providerUserId = String(req.body.providerUserId || '').trim();
  if (!provider || !providerUserId) return res.status(400).json({ error: 'Invalid linked account' });
  if (provider === 'google') return res.status(400).json({ error: 'Google sign-in is private; choose a Google service below it instead' });
  if (ADULT_AUTH_PROVIDER_NAMES.has(provider) && !(await requestHasAdultAccess(req, req.steamId, pool, req.token))) {
    return res.status(403).json({ error: 'Fresh 18+ session verification is required for this integration' });
  }
  const display = req.body.display !== false;
  try {
    const result = await pool.query(
      `UPDATE auth_identities
       SET display_on_profile = $1
       WHERE account_id = $2 AND provider = $3 AND provider_user_id = $4
       RETURNING provider`,
      [display, req.steamId, provider, providerUserId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Linked account not found' });
    clearPublicProfileCache(req.steamId);
    invalidatePublicEconomyCache();
    res.json({ success: true });
  } catch (err) {
    logEndpointError(req, err, 'Linked account visibility update failed');
    res.status(500).json({ error: 'Could not update linked account visibility' });
  }
});

app.patch('/api/me/google-profile-display', requireUser, async (req, res) => {
  setNoStore(res);
  const service = String(req.body.service || '').trim().toLowerCase();
  if (!GOOGLE_PROFILE_CONNECTION_SERVICES.includes(service)) {
    return res.status(400).json({ error: 'Invalid Google profile service' });
  }
  const display = req.body.display !== false;
  try {
    const result = await pool.query(
      `UPDATE auth_identities
       SET metadata = jsonb_set(
         COALESCE(metadata, '{}'::jsonb),
         ARRAY['profileConnections'::text, $1::text, 'displayOnProfile'::text],
         to_jsonb($2::boolean),
         true
       ),
       display_on_profile = false
       WHERE account_id = $3
         AND provider = 'google'
         AND metadata #>> ARRAY['profileConnections'::text, $1::text, 'available'::text] = 'true'
       RETURNING metadata`,
      [service, display, req.steamId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Google profile is not available on this account' });
    clearPublicProfileCache(req.steamId);
    invalidatePublicEconomyCache();
    res.json({
      success: true,
      profileConnections: normalizeGoogleProfileConnections(result.rows[0].metadata)
    });
  } catch (err) {
    logEndpointError(req, err, 'Google profile visibility update failed');
    res.status(500).json({ error: 'Could not update Google profile visibility' });
  }
});

app.get('/auth/steam', beginSteamOpenId);
app.get('/auth/steam/callback', completeSteamOpenId);
app.get('/auth/google', beginAuth('google', { scope: GOOGLE_PROFILE_SCOPES }));
app.get('/auth/google/callback', completeAuth('google'));
app.get('/auth/discord', beginAuth('discord'));
app.get('/auth/discord/callback', completeAuth('discord'));
app.get('/auth/chaster', (req, res) => beginDirectOAuth(req, res, 'chaster'));
app.get('/auth/chaster/callback', (req, res) => completeDirectOAuth(req, res, 'chaster'));
app.get('/auth/reddit', (req, res) => beginDirectOAuth(req, res, 'reddit'));
app.get('/auth/reddit/callback', (req, res) => completeDirectOAuth(req, res, 'reddit'));
app.get('/auth/twitch', (req, res) => beginDirectOAuth(req, res, 'twitch'));
app.get('/auth/twitch/callback', (req, res) => completeDirectOAuth(req, res, 'twitch'));
app.get('/auth/kick', (req, res) => beginDirectOAuth(req, res, 'kick'));
app.get('/auth/kick/callback', (req, res) => completeDirectOAuth(req, res, 'kick'));
app.get('/auth/xbox', (req, res) => beginDirectOAuth(req, res, 'xbox'));
app.get('/auth/xbox/callback', (req, res) => completeDirectOAuth(req, res, 'xbox'));
app.get('/auth/epic', (req, res) => beginDirectOAuth(req, res, 'epic'));
app.get('/auth/epic/callback', (req, res) => completeDirectOAuth(req, res, 'epic'));
app.get('/auth/roblox', (req, res) => beginDirectOAuth(req, res, 'roblox'));
app.get('/auth/roblox/callback', (req, res) => completeDirectOAuth(req, res, 'roblox'));
app.get('/auth/facebook', (req, res) => beginDirectOAuth(req, res, 'facebook'));
app.get('/auth/facebook/callback', (req, res) => completeDirectOAuth(req, res, 'facebook'));
app.get('/auth/gog', (req, res) => beginDirectOAuth(req, res, 'gog'));
app.get('/auth/gog/callback', (req, res) => completeDirectOAuth(req, res, 'gog'));
app.get('/auth/x', (req, res) => beginDirectOAuth(req, res, 'x'));
app.get('/auth/x/callback', (req, res) => completeDirectOAuth(req, res, 'x'));
app.get('/auth/github', (req, res) => beginDirectOAuth(req, res, 'github'));
app.get('/auth/github/callback', (req, res) => completeDirectOAuth(req, res, 'github'));
app.get('/auth/spotify', (req, res) => beginDirectOAuth(req, res, 'spotify'));
app.get('/auth/spotify/callback', (req, res) => completeDirectOAuth(req, res, 'spotify'));
app.get('/auth/soundcloud', (req, res) => beginDirectOAuth(req, res, 'soundcloud'));
app.get('/auth/soundcloud/callback', (req, res) => completeDirectOAuth(req, res, 'soundcloud'));
app.get('/auth/yandex', (req, res) => beginDirectOAuth(req, res, 'yandex'));
app.get('/auth/yandex/callback', (req, res) => completeDirectOAuth(req, res, 'yandex'));
app.get('/auth/vk', (req, res) => beginDirectOAuth(req, res, 'vk'));
app.get('/auth/vk/callback', (req, res) => completeDirectOAuth(req, res, 'vk'));
app.get('/auth/battlenet', (req, res) => beginDirectOAuth(req, res, 'battlenet'));
app.get('/auth/battlenet/callback', (req, res) => completeDirectOAuth(req, res, 'battlenet'));
app.get('/auth/osu', (req, res) => beginDirectOAuth(req, res, 'osu'));
app.get('/auth/osu/callback', (req, res) => completeDirectOAuth(req, res, 'osu'));
app.get('/auth/strava', (req, res) => beginDirectOAuth(req, res, 'strava'));
app.get('/auth/strava/callback', (req, res) => completeDirectOAuth(req, res, 'strava'));
app.get('/auth/bitbucket', (req, res) => beginDirectOAuth(req, res, 'bitbucket'));
app.get('/auth/bitbucket/callback', (req, res) => completeDirectOAuth(req, res, 'bitbucket'));
app.get('/auth/patreon', (req, res) => beginDirectOAuth(req, res, 'patreon'));
app.get('/auth/patreon/callback', (req, res) => completeDirectOAuth(req, res, 'patreon'));
app.get('/auth/tiktok', (req, res) => beginDirectOAuth(req, res, 'tiktok'));
app.get('/auth/tiktok/callback', (req, res) => completeDirectOAuth(req, res, 'tiktok'));
for (const provider of EXPANDED_DIRECT_OAUTH_PROVIDERS) {
  app.get(`/auth/${provider}`, (req, res) => beginDirectOAuth(req, res, provider));
  app.get(`/auth/${provider}/callback`, (req, res) => completeDirectOAuth(req, res, provider));
}

app.get('/api/me', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    await ensureAuthSchemaReady();
    const steamId = req.steamId;

    const player = await pool.query(`
      SELECT uid, username, balance, avatar, is_admin, created_at,
             login_username, email, password_hash, totp_enabled_at, b1_count, b1_last_synced, vanity_slug,
             sar_level, sar_level_synced_at, sar_level_sync_status, sar_level_source,
             e621_username, e621_user_id, e621_profile_url, e621_linked_at, e621_display_on_profile,
             lovense_username, lovense_profile_url, lovense_linked_at, lovense_display_on_profile,
             pishock_username, pishock_profile_url, pishock_linked_at, pishock_display_on_profile
      FROM players
      WHERE steam_id = $1
    `, [steamId]);
    const provider = providerFromAccountId(steamId);
    const hasAdultAccess = await requestHasAdultAccess(req, steamId, pool, req.token);
    const identities = (await getAccountIdentities(steamId))
      .filter(identity => hasAdultAccess || !ADULT_AUTH_PROVIDER_NAMES.has(identity.provider));
    const steamLinkedId = await getLinkedSteamId(steamId);
    if (steamLinkedId) refreshSarLevel(steamId, steamLinkedId).catch(() => {});
    const b1Multiplier = b1MultiplierFromCount(player.rows[0]?.b1_count);
    const sarMultiplier = sarLevelMultiplier(
      player.rows[0]?.sar_level,
      SAR_LEVEL_BONUS_PER_LEVEL_VALUE,
      SAR_LEVEL_BONUS_MAX_VALUE
    );
    res.json({
      steamId: steamId,
      username: player.rows[0]?.username || 'User',
      balance: parseFloat(player.rows[0]?.balance) || 0,
      avatar: player.rows[0]?.avatar || null,
      isAdmin: player.rows[0]?.is_admin || false,
      uid: Number(player.rows[0]?.uid) || null,
      joinedAt: player.rows[0]?.created_at || null,
      loginUsername: player.rows[0]?.login_username || null,
      profileUsername: player.rows[0]?.login_username || player.rows[0]?.username || null,
      vanityUrl: player.rows[0]?.vanity_slug || '',
      email: player.rows[0]?.email || null,
      hasPassword: !!player.rows[0]?.password_hash,
      twoFactorEnabled: Boolean(player.rows[0]?.totp_enabled_at),
      b1Count: Math.max(0, Number(player.rows[0]?.b1_count) || 0),
      b1BonusPercent: Number((Math.max(0, Number(player.rows[0]?.b1_count) || 0) * B1_BONUS_PER_EMOTE * 100).toFixed(3)),
      b1LastSynced: player.rows[0]?.b1_last_synced || null,
      sarLevel: Math.max(0, Number(player.rows[0]?.sar_level) || 0),
      sarBonusPercent: bonusPercentFromMultiplier(sarMultiplier),
      sarLevelLastSynced: player.rows[0]?.sar_level_synced_at || null,
      sarLevelStatus: player.rows[0]?.sar_level_sync_status || 'pending',
      sarLevelSource: player.rows[0]?.sar_level_source || 'royale.pet',
      arcadeBonusPercent: bonusPercentFromMultiplier(b1Multiplier + sarMultiplier - 1),
      identities,
      steamLinkedId,
      ...(hasAdultAccess ? {
        e621: {
          username: player.rows[0]?.e621_username || null,
          userId: player.rows[0]?.e621_user_id || null,
          profileUrl: player.rows[0]?.e621_profile_url || null,
          displayOnProfile: player.rows[0]?.e621_display_on_profile !== false,
          linkedAt: player.rows[0]?.e621_linked_at || null
        },
        lovense: {
          username: player.rows[0]?.lovense_username || null,
          profileUrl: player.rows[0]?.lovense_profile_url || null,
          displayOnProfile: player.rows[0]?.lovense_display_on_profile !== false,
          linkedAt: player.rows[0]?.lovense_linked_at || null
        },
        pishock: {
          username: player.rows[0]?.pishock_username || null,
          profileUrl: player.rows[0]?.pishock_profile_url || null,
          displayOnProfile: player.rows[0]?.pishock_display_on_profile !== false,
          linkedAt: player.rows[0]?.pishock_linked_at || null
        }
      } : {}),
      provider,
      isSteam: !!steamLinkedId
    });
    // Opportunistically self-heal a stale B1/emote count on the account
    // owner's own page load, rather than only ever refreshing via explicit
    // "Refresh" clicks, login, or the 4-hourly background batch (which a
    // hidden-from-leaderboard account previously never took part in at all).
    if (isValidSteamId(steamLinkedId)) {
      const lastSyncedMs = player.rows[0]?.b1_last_synced ? new Date(player.rows[0].b1_last_synced).getTime() : 0;
      if (Date.now() - lastSyncedMs > 24 * 60 * 60 * 1000) refreshAllEmotes(steamId, steamLinkedId);
    }
  } catch (err) {
    console.error('/api/me failed:', err.message, err.code ? `(${err.code})` : '');
    res.status(500).json({ error: 'Could not load account', code: classifyAuthError(err) });
  }
});

app.post('/api/me/refresh-b1', requireUser, async (req, res) => {
  setNoStore(res);
  const steamInventoryId = await getLinkedSteamId(req.steamId);
  if (!isValidSteamId(steamInventoryId)) return res.status(400).json({ error: 'Link Steam before refreshing B1 inventory' });
  if (!rateLimit(`manual-b1:${req.steamId}`, 10 * 60 * 1000, 1)) {
    return res.status(429).json({ error: 'B1 refresh is cooling down. Try again in a few minutes.' });
  }

  try {
    const result = await refreshAllEmotes(req.steamId, steamInventoryId);
    const count = result?.b1Count ?? await refreshB1Count(req.steamId, steamInventoryId);
    const sar = await refreshSarLevel(req.steamId, steamInventoryId, { force: true });
    clearB1CacheFor(req.steamId, steamInventoryId);
    res.json({
      success: true,
      count: parseInt(count) || 0,
      sarLevel: sar.level,
      sarBonusPercent: bonusPercentFromMultiplier(
        sarLevelMultiplier(sar.level, SAR_LEVEL_BONUS_PER_LEVEL_VALUE, SAR_LEVEL_BONUS_MAX_VALUE)
      ),
      sarStatus: sar.status
    });
  } catch (err) {
    logEndpointError(req, err, 'B1 refresh failed');
    res.status(500).json({ error: 'Failed to refresh B1 count' });
  }
});

app.post('/api/me/refresh-sar', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    const steamInventoryId = await getLinkedSteamId(req.steamId);
    if (!isValidSteamId(steamInventoryId)) {
      return res.status(400).json({ error: 'Link Steam before refreshing Super Animal Royale level' });
    }
    if (!rateLimit(`manual-sar:${req.steamId}`, 10 * 60 * 1000, 1)) {
      return res.status(429).json({ error: 'Super Animal Royale level refresh is cooling down. Try again in a few minutes.' });
    }
    const sar = await refreshSarLevel(req.steamId, steamInventoryId, { force: true });
    res.status(sar.status === 'error' ? 502 : 200).json({
      success: sar.status !== 'error',
      level: sar.level,
      bonusPercent: bonusPercentFromMultiplier(
        sarLevelMultiplier(sar.level, SAR_LEVEL_BONUS_PER_LEVEL_VALUE, SAR_LEVEL_BONUS_MAX_VALUE)
      ),
      status: sar.status,
      source: sar.source,
      lastSynced: sar.syncedAt,
      ...(sar.error ? { error: sar.error } : {})
    });
  } catch (err) {
    logEndpointError(req, err, 'SAR level refresh failed');
    res.status(500).json({ error: 'Failed to refresh Super Animal Royale level' });
  }
});

app.get('/api/me/webfishing/profile', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    res.json(await webfishingProfilePayload(req.steamId));
  } catch (err) {
    console.error('/api/me/webfishing/profile failed:', err.message);
    res.status(500).json({ error: 'Could not load WEBFISHING profile' });
  }
});

app.patch('/api/me/webfishing/profile', requireUser, async (req, res) => {
  setNoStore(res);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const steamIdentity = await getLinkedSteamId(req.steamId);
    const integration = {
      accountId: req.steamId,
      providerUserId: isValidSteamId(steamIdentity) ? steamIdentity : req.steamId
    };
    await ensureWebfishingProfile(client, integration, { create: true, metadata: { omerta_editor: true } });
    await ensureWebfishingDefaultItems(client, req.steamId);
    await saveWebfishingAvatarLoadout(client, integration, req.body || {});
    await client.query('COMMIT');
    res.json(await webfishingProfilePayload(req.steamId));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'WEBFISHING profile settings update failed');
    res.status(400).json({ error: err.message || 'Could not save WEBFISHING profile' });
  } finally {
    client.release();
  }
});

function parseAdultProfileLink(provider, rawValue) {
  const raw = String(rawValue || '').trim().slice(0, 240);
  if (!raw) {
    const err = new Error(`Enter a ${provider} username or profile URL`);
    err.statusCode = 400;
    throw err;
  }

  const config = {
    lovense: { domain: 'lovense.com', baseUrl: 'https://www.lovense.com/' },
    pishock: { domain: 'pishock.com', baseUrl: 'https://pishock.com/' }
  }[provider];
  if (!config) {
    const err = new Error('Unsupported profile connection');
    err.statusCode = 400;
    throw err;
  }

  let username = raw.replace(/^@+/, '');
  let profileUrl = '';
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.toLowerCase();
      if (host !== config.domain && !host.endsWith(`.${config.domain}`)) throw new Error();
      const segments = parsed.pathname.split('/').filter(Boolean);
      username = decodeURIComponent(segments[segments.length - 1] || username).replace(/^@+/, '');
      profileUrl = parsed.toString();
    } catch (err) {
      const friendly = provider === 'pishock' ? 'PiShock' : 'Lovense';
      const error = new Error(`Invalid ${friendly} profile URL`);
      error.statusCode = 400;
      throw error;
    }
  }

  username = username.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 80);
  if (username.length < 2) {
    const friendly = provider === 'pishock' ? 'PiShock' : 'Lovense';
    const err = new Error(`Invalid ${friendly} username`);
    err.statusCode = 400;
    throw err;
  }

  if (!profileUrl) {
    profileUrl = config.baseUrl;
  }
  return { username, profileUrl };
}

app.post('/api/me/e621-link', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`e621-link:${req.steamId}`, 15 * 60 * 1000, 5)) {
    return res.status(429).json({ error: 'e621 link attempts are cooling down. Try again later.' });
  }

  const username = String(req.body.username || '').trim().replace(/^@+/, '').slice(0, 80);
  const apiKey = String(req.body.apiKey || req.body.key || '').trim();
  if (!/^[a-zA-Z0-9_-]{2,80}$/.test(username)) return res.status(400).json({ error: 'Enter a valid e621 username' });
  if (apiKey.length < 12 || apiKey.length > 200) return res.status(400).json({ error: 'Enter a valid e621 API key' });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const auth = Buffer.from(`${username}:${apiKey}`).toString('base64');
    const verifyRes = await fetch('https://e621.net/users/me.json', {
      signal: controller.signal,
      headers: {
        Authorization: `Basic ${auth}`,
        'User-Agent': 'IllicitPage/1.0 (by mobs2r on e621)'
      }
    });
    const data = await verifyRes.json().catch(() => ({}));
    if (!verifyRes.ok) throw new Error(data.message || `e621 returned HTTP ${verifyRes.status}`);

    const identity = data.user || data;
    const verifiedId = identity?.id ? String(identity.id) : '';
    const verifiedName = String(identity?.name || '').trim();
    if (!verifiedId || !verifiedName || verifiedName.toLowerCase() === 'anonymous') {
      return res.status(400).json({ error: 'e621 did not verify that account' });
    }

    const profileUrl = `https://e621.net/users/${encodeURIComponent(verifiedId)}`;
    await pool.query(
      'UPDATE players SET e621_username = $1, e621_user_id = $2, e621_profile_url = $3, e621_linked_at = NOW(), e621_display_on_profile = true WHERE steam_id = $4',
      [verifiedName, verifiedId, profileUrl, req.steamId]
    );
    clearPublicProfileCache(req.steamId);
    res.json({ success: true, e621: { username: verifiedName, userId: verifiedId, profileUrl, displayOnProfile: true, linkedAt: new Date().toISOString() } });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not verify e621 account' });
  } finally {
    clearTimeout(timeout);
  }
});

app.delete('/api/me/e621-link', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    await pool.query(
      'UPDATE players SET e621_username = NULL, e621_user_id = NULL, e621_profile_url = NULL, e621_linked_at = NULL WHERE steam_id = $1',
      [req.steamId]
    );
    clearPublicProfileCache(req.steamId);
    res.json({ success: true });
  } catch (err) {
    logEndpointError(req, err, 'e621 account unlink failed');
    res.status(500).json({ error: 'Failed to unlink e621 profile' });
  }
});

function adultConnectionResponse(provider, username, profileUrl) {
  return {
    [provider]: {
      username,
      profileUrl,
      displayOnProfile: true,
      linkedAt: new Date().toISOString()
    }
  };
}

app.post('/api/me/lovense-link', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  try {
    const { username, profileUrl } = parseAdultProfileLink('lovense', req.body.profileUrl || req.body.username);
    await pool.query(
      'UPDATE players SET lovense_username = $1, lovense_profile_url = $2, lovense_linked_at = NOW(), lovense_display_on_profile = true WHERE steam_id = $3',
      [username, profileUrl, req.steamId]
    );
    clearPublicProfileCache(req.steamId);
    res.json({ success: true, ...adultConnectionResponse('lovense', username, profileUrl) });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Failed to link Lovense profile' });
  }
});

app.delete('/api/me/lovense-link', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    await pool.query(
      'UPDATE players SET lovense_username = NULL, lovense_profile_url = NULL, lovense_linked_at = NULL WHERE steam_id = $1',
      [req.steamId]
    );
    clearPublicProfileCache(req.steamId);
    res.json({ success: true });
  } catch (err) {
    logEndpointError(req, err, 'Lovense account unlink failed');
    res.status(500).json({ error: 'Failed to unlink Lovense profile' });
  }
});

app.post('/api/me/pishock-link', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  try {
    const { username, profileUrl } = parseAdultProfileLink('pishock', req.body.profileUrl || req.body.username);
    await pool.query(
      'UPDATE players SET pishock_username = $1, pishock_profile_url = $2, pishock_linked_at = NOW(), pishock_display_on_profile = true WHERE steam_id = $3',
      [username, profileUrl, req.steamId]
    );
    clearPublicProfileCache(req.steamId);
    res.json({ success: true, ...adultConnectionResponse('pishock', username, profileUrl) });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Failed to link PiShock profile' });
  }
});

app.delete('/api/me/pishock-link', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    await pool.query(
      'UPDATE players SET pishock_username = NULL, pishock_profile_url = NULL, pishock_linked_at = NULL WHERE steam_id = $1',
      [req.steamId]
    );
    clearPublicProfileCache(req.steamId);
    res.json({ success: true });
  } catch (err) {
    logEndpointError(req, err, 'PiShock account unlink failed');
    res.status(500).json({ error: 'Failed to unlink PiShock profile' });
  }
});

app.patch('/api/me/adult-connection-display', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  const provider = normalizeAdultConnectionProvider(req.body.provider);
  const column = ADULT_CONNECTION_DISPLAY_COLUMNS[provider];
  if (!provider || !column) return res.status(400).json({ error: 'Invalid adult profile connection' });
  const display = req.body.display !== false;
  try {
    const result = await pool.query(
      `UPDATE players SET ${column} = $1 WHERE steam_id = $2 RETURNING steam_id`,
      [display, req.steamId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Profile not found' });
    clearPublicProfileCache(req.steamId);
    invalidatePublicEconomyCache();
    res.json({ success: true, provider, displayOnProfile: display });
  } catch (err) {
    logEndpointError(req, err, 'Adult connection visibility update failed');
    res.status(500).json({ error: 'Could not update profile connection visibility' });
  }
});

async function chasterStrikeDashboardPayload(accountId) {
  const [identities, connectionResult, codeResult, profileResult, chasterOauth] = await Promise.all([
    getAccountIdentities(accountId),
    pool.query(
      `SELECT * FROM chasterstrike_steam_connections
       WHERE account_id = $1
       LIMIT 1`,
      [accountId]
    ),
    pool.query(
      `SELECT id, steam_id, share_code_hint, source, status, analysis_id,
              discovered_at, analyzed_at, last_attempt_at, last_error
       FROM chasterstrike_share_codes
       WHERE account_id = $1
       ORDER BY discovered_at DESC
       LIMIT 100`,
      [accountId]
    ),
    pool.query(
      `SELECT * FROM chasterstrike_lock_profiles
       WHERE account_id = $1
       ORDER BY synced_at DESC
       LIMIT 100`,
      [accountId]
    ),
    getChasterOAuthMetadata(accountId)
  ]);
  const publicIdentity = provider => {
    const identity = identities.find(item => item.provider === provider);
    if (!identity) return null;
    return {
      provider: identity.provider,
      providerUserId: identity.providerUserId,
      username: identity.username,
      avatar: identity.avatar,
      profileUrl: identity.profileUrl,
      linkedAt: identity.linkedAt
    };
  };
  return {
    appName: 'Chaster-Strike',
    steam: {
      identity: publicIdentity('steam'),
      historyApiConfigured: Boolean(STEAM_API_KEY),
      connection: normalizeChasterStrikeConnection(connectionResult.rows[0])
    },
    chaster: {
      identity: publicIdentity('chaster'),
      apiConnected: chasterOauth.connected,
      scopes: chasterOauth.scopes,
      keyholderEnabled: chasterOauth.keyholderEnabled,
      reauthorizeRequired: chasterOauth.connected && !chasterOauth.keyholderEnabled
    },
    resolverConfigured: Boolean(String(CS2_DEMO_RESOLVER_URL || '').trim()),
    shareCodes: codeResult.rows.map(normalizeChasterStrikeShareCodeRow),
    lockProfiles: profileResult.rows.map(normalizeChasterStrikeLockProfile)
  };
}

app.get('/api/chasterstrike/dashboard', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  try {
    res.json(await chasterStrikeDashboardPayload(req.steamId));
  } catch (error) {
    console.error('Chaster-Strike dashboard failed:', error.message);
    res.status(500).json({ error: 'Could not load the Chaster-Strike dashboard.' });
  }
});

app.post('/api/chasterstrike/steam-connection', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`chasterstrike-connect:${req.steamId}`, 10 * 60 * 1000, 8)) {
    return res.status(429).json({ error: 'Steam match-history connection attempts are cooling down.' });
  }
  try {
    const steamId = await getLinkedSteamId(req.steamId);
    if (!isValidSteamId(steamId)) throw chasterStrikeHttpError(400, 'Link or sign in with Steam before connecting CS2 match history.');
    if (!STEAM_API_KEY) throw chasterStrikeHttpError(503, 'STEAM_API_KEY is not configured for CS2 match-history sync.');
    const gameAuthCode = normalizeSteamGameAuthCodeForRequest(req.body?.gameAuthCode);
    const latestShareCode = normalizeCs2ShareCode(req.body?.latestShareCode);
    await pool.query(
      `INSERT INTO chasterstrike_steam_connections (
         account_id, steam_id, game_auth_code_cipher, current_share_code_cipher,
         current_share_code_hash, current_share_code_hint, connection_status,
         last_error, next_sync_at, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, 'ready', NULL, NULL, NOW(), NOW())
       ON CONFLICT (account_id) DO UPDATE
       SET steam_id = EXCLUDED.steam_id,
           game_auth_code_cipher = EXCLUDED.game_auth_code_cipher,
           current_share_code_cipher = EXCLUDED.current_share_code_cipher,
           current_share_code_hash = EXCLUDED.current_share_code_hash,
           current_share_code_hint = EXCLUDED.current_share_code_hint,
           connection_status = 'ready',
           last_error = NULL,
           next_sync_at = NULL,
           updated_at = NOW()`,
      [
        req.steamId,
        steamId,
        encryptOAuthToken(gameAuthCode),
        encryptOAuthToken(latestShareCode),
        chasterStrikeSecretFingerprint(latestShareCode),
        maskCs2ShareCode(latestShareCode)
      ]
    );
    await upsertChasterStrikeShareCode(req.steamId, steamId, latestShareCode, 'manual');
    const sync = await syncChasterStrikeSteamHistory(req.steamId, { ignoreCooldown: true, limit: 20 });
    res.json({
      success: true,
      discovered: sync.discovered.length,
      hasMore: sync.hasMore,
      dashboard: await chasterStrikeDashboardPayload(req.steamId)
    });
  } catch (error) {
    const status = Number(error.statusCode) || 500;
    if (status >= 500 && status !== 503) console.error('Chaster-Strike Steam connection failed:', error.message);
    const dashboard = status < 500 || error.connectionStatus
      ? await chasterStrikeDashboardPayload(req.steamId).catch(() => null)
      : null;
    res.status(status).json({
      error: status >= 500 && !error.statusCode ? 'Could not save the Steam match-history connection.' : error.message,
      retryAfterSeconds: error.retryAfterMs ? Math.ceil(error.retryAfterMs / 1000) : undefined,
      dashboard
    });
  }
});

app.post('/api/chasterstrike/sync', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`chasterstrike-sync:${req.steamId}`, 10 * 60 * 1000, 8)) {
    return res.status(429).json({ error: 'Steam match-history sync is cooling down.' });
  }
  try {
    const sync = await syncChasterStrikeSteamHistory(req.steamId);
    res.json({
      success: true,
      discovered: sync.discovered.length,
      hasMore: sync.hasMore,
      dashboard: await chasterStrikeDashboardPayload(req.steamId)
    });
  } catch (error) {
    const status = Number(error.statusCode) || 500;
    if (status >= 500 && status !== 503) console.error('Chaster-Strike Steam sync failed:', error.message);
    res.status(status).json({
      error: status >= 500 && !error.statusCode ? 'Could not sync Steam match history.' : error.message,
      retryAfterSeconds: error.retryAfterMs ? Math.ceil(error.retryAfterMs / 1000) : undefined,
      dashboard: await chasterStrikeDashboardPayload(req.steamId).catch(() => null)
    });
  }
});

app.delete('/api/chasterstrike/steam-connection', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const codes = await client.query(
      'DELETE FROM chasterstrike_share_codes WHERE account_id = $1',
      [req.steamId]
    );
    const connection = await client.query(
      'DELETE FROM chasterstrike_steam_connections WHERE account_id = $1',
      [req.steamId]
    );
    await client.query('COMMIT');
    res.json({
      success: true,
      removedConnection: connection.rowCount > 0,
      removedShareCodes: Number(codes.rowCount) || 0
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Chaster-Strike Steam disconnect failed:', error.message);
    res.status(500).json({ error: 'Could not disconnect Steam match history.' });
  } finally {
    client.release();
  }
});

app.get('/api/chaster/locks', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`chaster-locks:${req.steamId}`, 15000, 6)) return res.status(429).json({ error: 'Chaster locks are being refreshed too quickly' });
  try {
    const locks = await fetchChasterLocks(req.steamId);
    const activeLocks = locks.filter(lock => lock.active);
    res.json({ locks, activeLocks, activeLockCount: activeLocks.length, syncedAt: new Date().toISOString() });
  } catch (err) {
    const relink = /expired|refresh failed|not linked/i.test(err.message);
    if (!relink) logEndpointError(req, err, 'Chaster lock list failed');
    res.status(relink ? 401 : 502).json({ error: err.message || 'Could not load Chaster locks', relink });
  }
});

app.post('/api/chasterstrike/analyze', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`chasterstrike-analyze:${req.steamId}`, 10 * 60 * 1000, 5)) {
    return res.status(429).json({ error: 'Too many demos are being analyzed. Try again in a few minutes.' });
  }
  let upload = null;
  let shareCodeRecordId = null;
  try {
    upload = await receiveChasterStrikeForm(req);
    const sourceType = upload.fields.sourceType === 'share_code' ? 'share_code' : 'upload';
    const playerQuery = String(upload.fields.playerQuery || '').trim().slice(0, 120);
    const preset = String(upload.fields.preset || 'balanced').trim();
    const lockId = cleanChasterStrikeLockId(upload.fields.lockId) || null;
    if (!playerQuery) throw chasterStrikeHttpError(400, 'Enter the player Steam ID or exact in-game name.');
    if (!isPunishmentPreset(preset)) throw chasterStrikeHttpError(400, 'Choose a valid punishment preset.');

    let fileName = null;
    if (sourceType === 'share_code') {
      if (upload.fileSeen) throw chasterStrikeHttpError(400, 'Choose either a share code or a demo upload, not both.');
      let shareCode = '';
      if (upload.fields.shareCodeId) {
        const queued = await loadChasterStrikeShareCode(req.steamId, upload.fields.shareCodeId);
        shareCodeRecordId = queued.code.id;
        if (queued.analysis) {
          const plan = buildPunishmentPlan(queued.analysis.stats, queued.analysis.preset);
          plan.actions = queued.analysis.plannedActions;
          return res.json({ analysis: queued.analysis, plan, reused: true });
        }
        shareCode = queued.shareCode;
      } else {
        shareCode = normalizeCs2ShareCode(upload.fields.shareCode);
        const steamId = await getLinkedSteamId(req.steamId);
        if (isValidSteamId(steamId)) {
          const stored = await upsertChasterStrikeShareCode(req.steamId, steamId, shareCode, 'manual');
          shareCodeRecordId = stored.id;
          if (stored.analysis_id) {
            const queued = await loadChasterStrikeShareCode(req.steamId, stored.id);
            if (queued.analysis) {
              const plan = buildPunishmentPlan(queued.analysis.stats, queued.analysis.preset);
              plan.actions = queued.analysis.plannedActions;
              return res.json({ analysis: queued.analysis, plan, reused: true });
            }
          }
        }
      }
      if (shareCodeRecordId) await markChasterStrikeShareCodeAttempt(req.steamId, shareCodeRecordId, 'analyzing');
      await downloadCs2DemoForShareCode(shareCode, upload.demoPath);
    } else {
      if (!upload.fileSeen || upload.fileBytes <= 0) throw chasterStrikeHttpError(400, 'Choose a decompressed .dem file to analyze.');
      fileName = upload.fileName;
    }

    const stats = await analyzeCs2DemoFile(upload.demoPath, playerQuery);
    const demoSha256 = await sha256File(upload.demoPath);
    const existing = await pool.query(
      `SELECT * FROM chasterstrike_demo_logs
       WHERE account_id = $1 AND demo_sha256 = $2 AND player_steam_id = $3
       LIMIT 1`,
      [req.steamId, demoSha256, stats.playerSteamId]
    );
    if (existing.rows[0]) {
      const analysis = normalizeChasterStrikeLog(existing.rows[0]);
      const plan = buildPunishmentPlan(analysis.stats, analysis.preset);
      plan.actions = analysis.plannedActions;
      if (shareCodeRecordId) await markChasterStrikeShareCodeAttempt(req.steamId, shareCodeRecordId, 'analyzed', analysis.id);
      return res.json({ analysis, plan, reused: true });
    }

    const plan = buildPunishmentPlan(stats, preset);
    const inserted = await pool.query(
      `INSERT INTO chasterstrike_demo_logs (
         id, account_id, source_type, file_name, demo_sha256, player_query,
         player_steam_id, player_name, map_name, preset, stats, planned_actions,
         chaster_lock_id, action_status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING *`,
      [
        crypto.randomUUID(), req.steamId, sourceType, fileName, demoSha256, playerQuery,
        stats.playerSteamId, stats.playerName, stats.mapName, preset, JSON.stringify(stats), JSON.stringify(plan.actions),
        lockId, plan.actions.length ? 'pending' : 'skipped'
      ]
    );
    const analysis = normalizeChasterStrikeLog(inserted.rows[0]);
    if (shareCodeRecordId) await markChasterStrikeShareCodeAttempt(req.steamId, shareCodeRecordId, 'analyzed', analysis.id);
    res.status(201).json({ analysis, plan, reused: false });
  } catch (error) {
    const status = Number(error.statusCode) || (error.code === '23505' ? 409 : 500);
    if (shareCodeRecordId) {
      const shareStatus = /expired|could not find a live Valve demo/i.test(error.message) ? 'expired' : 'failed';
      await markChasterStrikeShareCodeAttempt(req.steamId, shareCodeRecordId, shareStatus, null, error.message).catch(() => {});
    }
    if (status >= 500) console.error('Chaster-Strike analysis failed:', error.message);
    res.status(status).json({ error: status >= 500 && !error.statusCode ? 'The demo analysis could not be completed.' : error.message });
  } finally {
    if (upload?.tempDirectory) {
      await fs.promises.rm(upload.tempDirectory, { recursive: true, force: true }).catch(() => {});
    }
  }
});

app.get('/api/chasterstrike/history', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  try {
    const result = await pool.query(
      `SELECT * FROM chasterstrike_demo_logs
       WHERE account_id = $1
       ORDER BY analyzed_at DESC
       LIMIT 100`,
      [req.steamId]
    );
    res.json({ analyses: result.rows.map(normalizeChasterStrikeLog) });
  } catch (error) {
    console.error('Chaster-Strike history failed:', error.message);
    res.status(500).json({ error: 'Could not load Chaster-Strike history.' });
  }
});

app.post('/api/chasterstrike/:analysisId/apply', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`chasterstrike-apply:${req.steamId}`, 60000, 8)) {
    return res.status(429).json({ error: 'Chaster actions are being applied too quickly.' });
  }
  const analysisId = String(req.params.analysisId || '').trim();
  const requestedLockId = cleanChasterStrikeLockId(req.body.lockId);
  if (!/^[0-9a-f-]{36}$/i.test(analysisId)) return res.status(400).json({ error: 'Invalid analysis ID.' });

  try {
    const loaded = await pool.query(
      'SELECT * FROM chasterstrike_demo_logs WHERE id = $1 AND account_id = $2 LIMIT 1',
      [analysisId, req.steamId]
    );
    const log = loaded.rows[0];
    if (!log) return res.status(404).json({ error: 'Analysis not found.' });
    if (log.action_status !== 'pending') {
      return res.status(409).json({
        error: 'This result is no longer pending. Failed or uncertain actions are never retried automatically, preventing duplicate lock changes.',
        analysis: normalizeChasterStrikeLog(log)
      });
    }
    const actions = Array.isArray(log.planned_actions) ? log.planned_actions : [];
    if (!actions.length) {
      const skipped = await pool.query(
        `UPDATE chasterstrike_demo_logs SET action_status = 'skipped'
         WHERE id = $1 AND account_id = $2 AND action_status = 'pending' RETURNING *`,
        [analysisId, req.steamId]
      );
      return res.json({ status: 'skipped', applied: [], analysis: normalizeChasterStrikeLog(skipped.rows[0] || log) });
    }

    const lockId = requestedLockId || cleanChasterStrikeLockId(log.chaster_lock_id);
    if (!lockId) return res.status(400).json({ error: 'Choose a Chaster lock before applying the result.' });
    let locks;
    try {
      locks = await fetchChasterLocks(req.steamId);
    } catch (error) {
      const relink = /expired|refresh failed|not linked/i.test(error.message);
      return res.status(relink ? 401 : 502).json({ error: error.message || 'Could not load Chaster locks.', relink });
    }
    const lock = locks.find(item => item.id === lockId && item.active);
    if (!lock) return res.status(404).json({ error: 'The selected Chaster lock is no longer active or accessible.' });
    for (const action of actions) {
      if (action.name === 'add_time' && !lock.canAddTime) return res.status(403).json({ error: 'This Chaster account cannot add time to the selected lock.' });
      if (action.name === 'remove_time' && !lock.canRemoveTime) return res.status(403).json({ error: 'This Chaster account does not have permission to remove time from the selected lock.' });
      if (action.name === 'freeze' && !lock.canFreeze) return res.status(403).json({ error: 'This Chaster account does not have permission to freeze the selected lock.' });
      if (action.name === 'unfreeze' && !lock.canUnfreeze) return res.status(403).json({ error: 'This Chaster account does not have permission to unfreeze the selected lock.' });
    }

    // Claim before contacting Chaster. Any uncertain network result becomes a
    // terminal history state instead of risking a duplicate remote mutation.
    const claimed = await pool.query(
      `UPDATE chasterstrike_demo_logs
       SET action_status = 'processing', chaster_lock_id = $1, action_error = NULL
       WHERE id = $2 AND account_id = $3 AND action_status = 'pending'
       RETURNING *`,
      [lockId, analysisId, req.steamId]
    );
    if (!claimed.rows[0]) return res.status(409).json({ error: 'Another request already claimed this result.' });

    const applied = [];
    let failure = null;
    for (const action of actions) {
      try {
        await applyChasterStrikeAction(req.steamId, lockId, action);
        applied.push(action);
      } catch (error) {
        failure = error.message || 'Chaster rejected an action.';
        break;
      }
    }
    const status = failure ? (applied.length ? 'partial' : 'failed') : 'applied';
    const updated = await pool.query(
      `UPDATE chasterstrike_demo_logs
       SET action_status = $1, applied_actions = $2, action_error = $3,
           applied_at = CASE WHEN $4::boolean THEN NOW() ELSE applied_at END
       WHERE id = $5 AND account_id = $6
       RETURNING *`,
      [status, JSON.stringify(applied), failure, applied.length > 0, analysisId, req.steamId]
    );
    const payload = { status, applied, analysis: normalizeChasterStrikeLog(updated.rows[0]) };
    if (failure) return res.status(502).json({ ...payload, error: failure });
    res.json(payload);
  } catch (error) {
    console.error('Chaster-Strike apply failed:', error.message);
    res.status(Number(error.statusCode) || 500).json({ error: error.statusCode ? error.message : 'Could not apply the Chaster-Strike result.' });
  }
});

app.delete('/api/me/identity', requireUser, async (req, res) => {
  setNoStore(res);
  const provider = normalizeProvider(req.body.provider);
  const providerUserId = String(req.body.providerUserId || '').trim();
  if (!provider || provider === 'local' || !providerUserId) return res.status(400).json({ error: 'That identity cannot be unlinked here' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const account = await client.query('SELECT password_hash FROM players WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
    const identity = await client.query(
      `SELECT provider FROM auth_identities
       WHERE account_id = $1 AND provider = $2 AND provider_user_id = $3 FOR UPDATE`,
      [req.steamId, provider, providerUserId]
    );
    if (!identity.rows.length) throw new Error('Linked account not found');
    const remaining = await client.query(
      `SELECT count(*)::int AS count FROM auth_identities
       WHERE account_id = $1
         AND NOT (provider = $2 AND provider_user_id = $3)
         AND NOT (provider = ANY($4::text[]))`,
      [req.steamId, provider, providerUserId, Array.from(LINK_ONLY_AUTH_PROVIDER_NAMES)]
    );
    if ((Number(remaining.rows[0]?.count) || 0) === 0 && !account.rows[0]?.password_hash) {
      throw new Error('Add another sign-in method or password before unlinking your only login');
    }
    await client.query(
      'DELETE FROM auth_identities WHERE account_id = $1 AND provider = $2 AND provider_user_id = $3',
      [req.steamId, provider, providerUserId]
    );
    const sameProvider = await client.query(
      'SELECT 1 FROM auth_identities WHERE account_id = $1 AND provider = $2 LIMIT 1',
      [req.steamId, provider]
    );
    if (!sameProvider.rows.length) await client.query('DELETE FROM oauth_tokens WHERE account_id = $1 AND provider = $2', [req.steamId, provider]);
    await client.query('COMMIT');
    clearPublicProfileCache(req.steamId);
    invalidatePublicEconomyCache();
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(/not found/i.test(err.message) ? 404 : 400).json({ error: err.message || 'Could not unlink account' });
  } finally {
    client.release();
  }
});

app.delete('/api/me/connections', requireUser, async (req, res) => {
  setNoStore(res);
  const client = await pool.connect();
  try {
    await ensureAuthSchemaReady();
    await client.query('BEGIN');
    const account = await client.query('SELECT password_hash FROM players WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
    if (!account.rows[0]?.password_hash) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Add a password before deleting all external sign-in connections.' });
    }
    const identities = await client.query(
      `DELETE FROM auth_identities
       WHERE account_id = $1 AND provider <> 'local'
       RETURNING provider`,
      [req.steamId]
    );
    const tokens = await client.query('DELETE FROM oauth_tokens WHERE account_id = $1', [req.steamId]);
    await client.query(
      `UPDATE players
       SET chaster_username = NULL,
           chaster_profile_url = NULL,
           chaster_linked_at = NULL,
           e621_username = NULL,
           e621_user_id = NULL,
           e621_profile_url = NULL,
           e621_linked_at = NULL,
           lovense_username = NULL,
           lovense_profile_url = NULL,
           lovense_linked_at = NULL,
           pishock_username = NULL,
           pishock_profile_url = NULL,
           pishock_linked_at = NULL
       WHERE steam_id = $1`,
      [req.steamId]
    );
    const configs = await client.query('DELETE FROM locked_launch_configs WHERE account_id = $1', [req.steamId]);
    const integrationTokens = await client.query(
      `UPDATE integration_access_tokens
       SET revoked_at = COALESCE(revoked_at, NOW()),
           updated_at = NOW()
       WHERE account_id = $1
         AND revoked_at IS NULL
       RETURNING id`,
      [req.steamId]
    );
    const sessions = await client.query(
      `UPDATE locked_launch_sessions
       SET status = 'ended',
           ended_at = COALESCE(ended_at, NOW()),
           sync_state = 'disconnected',
           last_sync_error = 'API connections deleted by account owner'
       WHERE account_id = $1
         AND status IN ('created', 'active')
       RETURNING id`,
      [req.steamId]
    );
    await client.query('COMMIT');
    clearPublicProfileCache(req.steamId);
    invalidatePublicEconomyCache();
    res.json({
      success: true,
      removedIdentities: identities.rows.length,
      removedTokens: Number(tokens.rowCount) || 0,
      revokedIntegrationTokens: integrationTokens.rows.length,
      removedLockedLaunchConfigs: Number(configs.rowCount) || 0,
      endedLockedLaunchSessions: sessions.rows.length
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Connection deletion failed');
    res.status(500).json({ error: 'Could not delete account connections' });
  } finally {
    client.release();
  }
});

app.delete('/api/me/socials', requireUser, async (req, res) => {
  setNoStore(res);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const friends = await client.query(
      'DELETE FROM friends WHERE steam_id = $1 OR friend_steam_id = $1',
      [req.steamId]
    );
    const follows = await client.query(
      'DELETE FROM trade_follows WHERE follower_steam_id = $1 OR followed_steam_id = $1',
      [req.steamId]
    );
    const hidden = await client.query(
      'DELETE FROM trade_candidate_hides WHERE steam_id = $1 OR hidden_steam_id = $1',
      [req.steamId]
    );
    await client.query('COMMIT');
    res.json({
      success: true,
      removedFriendRows: Number(friends.rowCount) || 0,
      removedFollowRows: Number(follows.rowCount) || 0,
      removedHiddenRows: Number(hidden.rowCount) || 0
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Social data deletion failed');
    res.status(500).json({ error: 'Could not delete socials' });
  } finally {
    client.release();
  }
});

app.delete('/api/me/account', requireUser, async (req, res) => {
  setNoStore(res);
  const confirmation = String(req.body?.confirm || '').trim();
  if (confirmation !== 'DELETE ACCOUNT') {
    return res.status(400).json({ error: 'Type DELETE ACCOUNT to confirm account deletion.' });
  }
  const accountId = req.steamId;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const account = await client.query(
      `SELECT uid, balance, deleted_at
       FROM players
       WHERE steam_id = $1
       FOR UPDATE`,
      [accountId]
    );
    if (!account.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Account not found' });
    }
    if (account.rows[0]?.deleted_at) {
      await client.query('ROLLBACK');
      return res.status(410).json({ error: 'Account is already deleted' });
    }
    const inventoryCount = await client.query(
      `SELECT COALESCE(SUM(quantity), 0)::int AS count
       FROM user_inventory
       WHERE steam_id = $1 AND status = 'active' AND quantity > 0`,
      [accountId]
    );
    const burnedBalance = normalizeCoinAmount(account.rows[0]?.balance || 0, 0);
    const burnedItems = Number(inventoryCount.rows[0]?.count) || 0;
    const removedReferences = await deleteAccountReferences(client, accountId);
    const tombstoneNotice = 'This UID belongs to a deleted account. Coins/items still inside this account were permanently burned; mints transferred to other users remain with those users.';
    const deleted = await client.query(
      `UPDATE players
       SET username = 'Deleted Account',
           avatar = NULL,
           balance = 0,
           b1_count = 0,
           b1_last_synced = NULL,
           b1_sync_status = 'deleted',
           sar_level = 0,
           sar_level_synced_at = NULL,
           sar_level_sync_status = 'deleted',
           sar_level_source = NULL,
           pool_elo = 1000,
           login_username = NULL,
           login_username_normalized = NULL,
           email = NULL,
           email_normalized = NULL,
           password_hash = NULL,
           password_updated_at = NULL,
           phone_e164 = NULL,
           phone_verified_at = NULL,
           totp_secret_cipher = NULL,
           totp_enabled_at = NULL,
           totp_last_counter = NULL,
           last_login_at = NULL,
           inactivity_tax_last_at = NULL,
           inactivity_tax_total = 0,
           inactivity_tax_days = 0,
           vanity_slug = NULL,
           profile_bio = NULL,
           profile_showcase_item = NULL,
           hide_from_leaderboard = true,
           is_admin = false,
           chaster_username = NULL,
           chaster_profile_url = NULL,
           chaster_linked_at = NULL,
           chaster_display_on_profile = false,
           e621_username = NULL,
           e621_user_id = NULL,
           e621_profile_url = NULL,
           e621_linked_at = NULL,
           e621_display_on_profile = false,
           lovense_username = NULL,
           lovense_profile_url = NULL,
           lovense_linked_at = NULL,
           lovense_display_on_profile = false,
           pishock_username = NULL,
           pishock_profile_url = NULL,
           pishock_linked_at = NULL,
           pishock_display_on_profile = false,
           deletion_notice = $2,
           deleted_at = NOW()
       WHERE steam_id = $1 AND deleted_at IS NULL
       RETURNING uid, deleted_at`,
      [accountId, tombstoneNotice]
    );
    await client.query('COMMIT');
    clearPublicProfileCache(accountId);
    invalidatePublicEconomyCache();
    clearAuthSessionCookie(res);
    res.json({
      success: true,
      uid: Number(deleted.rows[0]?.uid) || Number(account.rows[0]?.uid) || null,
      deletedAt: deleted.rows[0]?.deleted_at || null,
      removedReferences,
      burnedBalance,
      burnedItems,
      retainedUid: true
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('/api/me/account deletion failed:', err.message, err.code ? `(${err.code})` : '');
    res.status(500).json({ error: 'Could not delete account' });
  } finally {
    client.release();
  }
});

app.delete('/api/chaster/disconnect', requireUser, async (req, res) => {
  setNoStore(res);
  let client = null;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const ended = await client.query(
      `UPDATE locked_launch_sessions
       SET status = 'ended', ended_at = NOW(), sync_state = 'disconnected',
           last_sync_error = 'Chaster API access disconnected by account owner'
       WHERE account_id = $1 AND chaster_lock_id IS NOT NULL AND status IN ('created', 'active')
       RETURNING id`,
      [req.steamId]
    );
    for (const row of ended.rows) {
      await recordLockedLaunchEvent(client, row.id, 'chaster_disconnected', { remoteLockChanged: false });
    }
    await client.query('DELETE FROM oauth_tokens WHERE provider = $1 AND account_id = $2', ['chaster', req.steamId]);
    await client.query('COMMIT');
    res.json({ success: true, endedSessionCount: ended.rows.length, remoteLockChanged: false });
  } catch (err) {
    try { if (client) await client.query('ROLLBACK'); } catch {}
    logEndpointError(req, err, 'Chaster disconnect failed');
    res.status(500).json({ error: 'Could not disconnect Chaster API access' });
  } finally {
    client?.release();
  }
});

app.get('/api/locked-launch/status', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  try {
    await pool.query(
      `UPDATE locked_launch_sessions
       SET status = 'completed', ended_at = COALESCE(ended_at, NOW())
       WHERE account_id = $1 AND status IN ('created', 'active') AND chaster_required = false
         AND ends_at IS NOT NULL AND ends_at <= NOW()`,
      [req.steamId]
    );
    const [configs, identities, tokenRows, playerRows, sessionRows] = await Promise.all([
      pool.query(
        `SELECT game_id, steam_app_id, chaster_lock_id, chaster_required, cs2_share_code_cipher IS NOT NULL AS has_cs2_share_code,
                pishock_zeus_enabled, lovense_enabled, updated_at
         FROM locked_launch_configs
         WHERE account_id = $1`,
        [req.steamId]
      ),
      getAccountIdentities(req.steamId),
      pool.query('SELECT provider, expires_at, scopes, refresh_token_cipher IS NOT NULL AS refreshable, updated_at FROM oauth_tokens WHERE account_id = $1', [req.steamId]),
      pool.query(
        `SELECT pishock_username, pishock_linked_at, lovense_username, lovense_linked_at
         FROM players
         WHERE steam_id = $1`,
        [req.steamId]
      ),
      pool.query(
        `SELECT id, game_id, status, chaster_lock_id, chaster_required, duration_seconds,
                requested_ends_at, chaster_ends_at, ends_at, remote_status, sync_state,
                last_sync_at, last_sync_error, sync_failures, started_at, ended_at
         FROM locked_launch_sessions
         WHERE account_id = $1
         ORDER BY created_at DESC LIMIT 12`,
        [req.steamId]
      )
    ]);
    const linkedProviders = new Set(identities.map(identity => identity.provider));
    const tokenProviders = new Set(tokenRows.rows.map(row => row.provider));
    const player = playerRows.rows[0] || {};
    res.json({
      supportedGames: Object.values(LOCKED_LAUNCH_GAMES),
      linked: {
        steam: linkedProviders.has('steam') || isValidSteamId(req.steamId),
        chaster: linkedProviders.has('chaster'),
        chasterToken: tokenProviders.has('chaster'),
        pishock: Boolean(player.pishock_username || player.pishock_linked_at),
        lovense: Boolean(player.lovense_username || player.lovense_linked_at)
      },
      capabilities: {
        chaster: {
          apiSync: tokenProviders.has('chaster'),
          mode: 'read-only lock verification',
          controlsRemoteLock: false
        },
        pishock: {
          apiSync: false,
          mode: 'profile link and audited bridge events only',
          controlsDevice: false
        },
        lovense: {
          apiSync: false,
          mode: 'profile link only',
          controlsDevice: false
        }
      },
      oauthTokens: tokenRows.rows.map(row => ({
        provider: row.provider,
        expiresAt: row.expires_at,
        scopes: row.scopes || '',
        refreshable: !!row.refreshable,
        updatedAt: row.updated_at
      })),
      configs: configs.rows.map(row => ({
        gameId: row.game_id,
        steamAppId: row.steam_app_id,
        chasterLockId: row.chaster_lock_id || '',
        chasterRequired: row.chaster_required !== false,
        hasCs2ShareCode: !!row.has_cs2_share_code,
        pishockZeusEnabled: !!row.pishock_zeus_enabled,
        lovenseEnabled: !!row.lovense_enabled,
        updatedAt: row.updated_at
      })),
      sessions: sessionRows.rows.map(row => ({
        id: row.id,
        gameId: row.game_id,
        status: row.status,
        chasterLockId: row.chaster_lock_id || '',
        chasterRequired: row.chaster_required !== false,
        durationSeconds: Number(row.duration_seconds) || 0,
        requestedEndsAt: row.requested_ends_at,
        chasterEndsAt: row.chaster_ends_at,
        endsAt: row.ends_at,
        remoteStatus: row.remote_status || '',
        syncState: row.sync_state || 'local',
        lastSyncAt: row.last_sync_at,
        lastSyncError: row.last_sync_error || '',
        syncFailures: Number(row.sync_failures) || 0,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        remainingSeconds: row.ends_at ? Math.max(0, Math.ceil((new Date(row.ends_at).getTime() - Date.now()) / 1000)) : null
      }))
    });
  } catch (err) {
    console.error('/api/locked-launch/status failed:', err.message);
    res.status(500).json({ error: 'Failed to load Locked Launch status' });
  }
});

app.post('/api/locked-launch/config', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  const gameId = cleanLockedLaunchGameId(req.body.gameId);
  const game = gameId ? LOCKED_LAUNCH_GAMES[gameId] : null;
  if (!game) return res.status(400).json({ error: 'Unsupported Locked Launch game' });
  const chasterLockId = String(req.body.chasterLockId || '').trim().replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 160) || null;
  const chasterRequired = req.body.chasterRequired !== false;
  const cs2ShareCode = game.supportsDemoShareCode ? String(req.body.cs2ShareCode || '').trim().slice(0, 600) : '';
  try {
    await pool.query(
      `INSERT INTO locked_launch_configs (
         account_id, game_id, steam_app_id, chaster_lock_id, chaster_required, cs2_share_code_cipher,
         pishock_zeus_enabled, lovense_enabled, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (account_id, game_id) DO UPDATE
       SET steam_app_id = EXCLUDED.steam_app_id,
           chaster_lock_id = EXCLUDED.chaster_lock_id,
           chaster_required = EXCLUDED.chaster_required,
           cs2_share_code_cipher = COALESCE(EXCLUDED.cs2_share_code_cipher, locked_launch_configs.cs2_share_code_cipher),
           pishock_zeus_enabled = EXCLUDED.pishock_zeus_enabled,
           lovense_enabled = EXCLUDED.lovense_enabled,
           updated_at = NOW()`,
      [
        req.steamId,
        game.id,
        game.steamAppId,
        chasterLockId,
        chasterRequired,
        cs2ShareCode ? encryptOAuthToken(cs2ShareCode) : null,
        req.body.pishockZeusEnabled === true,
        req.body.lovenseEnabled === true
      ]
    );
    res.json({ success: true, gameId: game.id, chasterRequired });
  } catch (err) {
    console.error('/api/locked-launch/config failed:', err.message);
    res.status(500).json({ error: 'Failed to save Locked Launch config' });
  }
});

app.post('/api/locked-launch/session', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  const gameId = cleanLockedLaunchGameId(req.body.gameId);
  const game = gameId ? LOCKED_LAUNCH_GAMES[gameId] : null;
  if (!game) return res.status(400).json({ error: 'Unsupported Locked Launch game' });
  const durationMinutes = Math.max(5, Math.min(1440, Math.floor(Number(req.body.durationMinutes) || 30)));
  let client = null;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`locked-launch:${req.steamId}:${game.id}`]);
    await client.query(
      `UPDATE locked_launch_sessions
       SET status = 'completed', ended_at = COALESCE(ended_at, NOW())
       WHERE account_id = $1 AND game_id = $2 AND chaster_required = false
         AND status IN ('created', 'active') AND ends_at IS NOT NULL AND ends_at <= NOW()`,
      [req.steamId, game.id]
    );
    const existing = await client.query(
      `SELECT id FROM locked_launch_sessions
       WHERE account_id = $1 AND game_id = $2 AND status IN ('created', 'active')
       LIMIT 1`,
      [req.steamId, game.id]
    );
    if (existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This game already has an active tracked session' });
    }
    const config = await client.query(
      `SELECT chaster_lock_id, chaster_required, pishock_zeus_enabled, lovense_enabled
       FROM locked_launch_configs
       WHERE account_id = $1 AND game_id = $2
       LIMIT 1`,
      [req.steamId, game.id]
    );
    const row = config.rows[0] || {};
    const chasterRequired = row.chaster_required !== false;
    if (chasterRequired && !row.chaster_lock_id) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Select an active Chaster lock before starting this session' });
    }
    const sessionId = crypto.randomUUID();
    const bridgeToken = crypto.randomBytes(24).toString('base64url');
    const bridgeTokenHash = crypto.createHash('sha256').update(bridgeToken).digest('hex');
    let chasterLock = null;
    if (row.chaster_lock_id) {
      try {
        chasterLock = await fetchChasterLock(req.steamId, row.chaster_lock_id);
      } catch (err) {
        await client.query('ROLLBACK');
        return res.status(502).json({ error: `Chaster could not verify this lock: ${String(err.message || 'sync failed').slice(0, 140)}` });
      }
    }
    if (chasterRequired && !chasterLock?.active) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'The selected Chaster lock is not currently active' });
    }
    const requestedEndsAt = new Date(Date.now() + durationMinutes * 60 * 1000);
    const chasterEndsAt = chasterLock?.endsAt ? new Date(chasterLock.endsAt) : null;
    const endsAt = chasterRequired ? chasterEndsAt : requestedEndsAt;
    await client.query(
      `INSERT INTO locked_launch_sessions (
         id, account_id, game_id, steam_app_id, status, chaster_lock_id, chaster_required,
         duration_seconds, requested_ends_at, chaster_ends_at, ends_at, last_sync_at,
         remote_status, sync_state, bridge_token_hash, metadata
       ) VALUES ($1, $2, $3, $4, 'active', $5, $6, $7, $8, $9, $10, NOW(), $11, $12, $13, $14::jsonb)`,
      [
        sessionId,
        req.steamId,
        game.id,
        game.steamAppId,
        row.chaster_lock_id || null,
        chasterRequired,
        durationMinutes * 60,
        requestedEndsAt,
        chasterEndsAt,
        endsAt,
        chasterLock?.status || null,
        chasterLock ? 'synced' : 'local',
        bridgeTokenHash,
        JSON.stringify({ chaster: chasterLock, source: game.source, remoteLockControlled: false })
      ]
    );
    await recordLockedLaunchEvent(client, sessionId, 'session_started', {
      gameId: game.id,
      chasterRequired,
      requestedEndsAt: requestedEndsAt.toISOString(),
      chasterEndsAt: chasterEndsAt?.toISOString() || null
    });
    await client.query('COMMIT');
    res.json({
      success: true,
      sessionId,
      game,
      steamUrl: `steam://run/${game.steamAppId}`,
      status: 'active',
      durationSeconds: durationMinutes * 60,
      chasterRequired,
      requestedEndsAt: requestedEndsAt.toISOString(),
      chasterEndsAt: chasterEndsAt?.toISOString() || null,
      endsAt: endsAt?.toISOString() || null,
      remainingSeconds: endsAt ? Math.max(0, Math.ceil((endsAt.getTime() - Date.now()) / 1000)) : null,
      chasterLock,
      bridgeToken: game.supportsAddon ? bridgeToken : null,
      bridgeStatusUrl: game.supportsAddon ? `${API_ORIGIN}/api/locked-launch/bridge/${sessionId}` : null,
      notes: 'This integration verifies and tracks Chaster state. It never unlocks, extends, or otherwise changes the remote lock.'
    });
  } catch (err) {
    try { if (client) await client.query('ROLLBACK'); } catch {}
    console.error('/api/locked-launch/session failed:', err.message);
    res.status(500).json({ error: 'Failed to start Locked Launch session' });
  } finally {
    client?.release();
  }
});

async function recordLockedLaunchEvent(db, sessionId, eventType, payload = {}) {
  const payloadText = JSON.stringify(payload && typeof payload === 'object' ? payload : {});
  const storedPayload = payloadText.length <= 12000 ? payloadText : JSON.stringify({ truncated: true });
  await db.query(
    `INSERT INTO locked_launch_events (session_id, event_type, payload) VALUES ($1, $2, $3::jsonb)`,
    [sessionId, String(eventType || 'event').slice(0, 60), storedPayload]
  );
}

function lockedLaunchSessionJson(row, chasterLock = null) {
  const endsAt = row.ends_at ? new Date(row.ends_at) : null;
  const requestedEndsAt = row.requested_ends_at ? new Date(row.requested_ends_at) : null;
  const chasterEndsAt = row.chaster_ends_at ? new Date(row.chaster_ends_at) : null;
  const chasterRequired = row.chaster_required !== false;
  const localExpired = !chasterRequired && endsAt && endsAt.getTime() <= Date.now();
  const status = localExpired && ['created', 'active'].includes(row.status) ? 'completed' : row.status;
  return {
    id: row.id,
    gameId: row.game_id,
    status,
    active: status === 'active' && !localExpired,
    chasterLockId: row.chaster_lock_id || '',
    chasterRequired,
    durationSeconds: Number(row.duration_seconds) || 0,
    requestedEndsAt: requestedEndsAt?.toISOString() || null,
    requestedRemainingSeconds: requestedEndsAt ? Math.max(0, Math.ceil((requestedEndsAt.getTime() - Date.now()) / 1000)) : null,
    chasterEndsAt: chasterEndsAt?.toISOString() || null,
    chasterRemainingSeconds: chasterEndsAt ? Math.max(0, Math.ceil((chasterEndsAt.getTime() - Date.now()) / 1000)) : null,
    endsAt: endsAt?.toISOString() || null,
    remainingSeconds: endsAt ? Math.max(0, Math.ceil((endsAt.getTime() - Date.now()) / 1000)) : null,
    remoteStatus: chasterLock?.status || row.remote_status || '',
    syncState: row.sync_state || (row.chaster_lock_id ? 'pending' : 'local'),
    lastSyncAt: row.last_sync_at || null,
    lastSyncError: row.last_sync_error || '',
    syncFailures: Number(row.sync_failures) || 0,
    chasterLock,
    startedAt: row.started_at,
    endedAt: row.ended_at
  };
}

async function loadLockedLaunchSession(sessionId, accountId = null) {
  const params = [sessionId];
  const accountClause = accountId ? ' AND account_id = $2' : '';
  if (accountId) params.push(accountId);
  const result = await pool.query(
    `SELECT * FROM locked_launch_sessions WHERE id = $1${accountClause} LIMIT 1`,
    params
  );
  return result.rows[0] || null;
}

async function refreshLockedLaunchSession(row) {
  if (!row) return { row: null, chasterLock: null };
  let chasterLock = null;
  const syncAge = row.last_sync_at ? Date.now() - new Date(row.last_sync_at).getTime() : Infinity;
  if (row.chaster_lock_id && syncAge > 15000 && ['created', 'active'].includes(row.status)) {
    try {
      chasterLock = await fetchChasterLock(row.account_id, row.chaster_lock_id);
      const remoteEnd = chasterLock?.endsAt ? new Date(chasterLock.endsAt) : null;
      const chasterRequired = row.chaster_required !== false;
      const nextEnd = chasterRequired ? remoteEnd : (row.requested_ends_at || row.ends_at || null);
      const nextStatus = chasterLock?.inactive === true ? 'completed' : row.status;
      const syncState = chasterLock?.verified ? 'synced' : 'unverified';
      const syncChanged = nextStatus !== row.status || String(row.chaster_ends_at || '') !== String(remoteEnd || '')
        || String(row.remote_status || '') !== String(chasterLock?.status || '');
      const updated = await pool.query(
        `UPDATE locked_launch_sessions
         SET chaster_ends_at = $2, ends_at = $3, remote_status = $4, last_sync_at = NOW(), status = $5,
             sync_state = $6, last_sync_error = NULL, sync_failures = 0,
             ended_at = CASE WHEN $5 = 'completed' THEN COALESCE(ended_at, NOW()) ELSE ended_at END
         WHERE id = $1 RETURNING *`,
        [row.id, remoteEnd, nextEnd, chasterLock?.status || null, nextStatus, syncState]
      );
      row = updated.rows[0] || row;
      if (syncChanged) {
        await recordLockedLaunchEvent(pool, row.id, 'chaster_sync', {
          status: chasterLock?.status || null,
          active: chasterLock?.active === true,
          endsAt: chasterLock?.endsAt || null
        });
      }
    } catch (err) {
      const syncError = String(err.message || 'Chaster sync failed').slice(0, 180);
      const updated = await pool.query(
        `UPDATE locked_launch_sessions
         SET last_sync_at = NOW(), sync_state = 'degraded', last_sync_error = $2,
             sync_failures = COALESCE(sync_failures, 0) + 1
         WHERE id = $1 RETURNING *`,
        [row.id, syncError]
      );
      row = updated.rows[0] || { ...row, last_sync_at: new Date(), sync_state: 'degraded', last_sync_error: syncError };
      await recordLockedLaunchEvent(pool, row.id, 'chaster_sync_failed', { error: syncError });
    }
  }
  if (row.chaster_required === false && row.ends_at && new Date(row.ends_at).getTime() <= Date.now()
      && ['created', 'active'].includes(row.status)) {
    const updated = await pool.query(
      `UPDATE locked_launch_sessions SET status = 'completed', ended_at = COALESCE(ended_at, NOW())
       WHERE id = $1 RETURNING *`,
      [row.id]
    );
    row = updated.rows[0] || row;
  }
  return { row, chasterLock };
}

app.get('/api/locked-launch/session/:id', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  const sessionId = String(req.params.id || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 80);
  try {
    const existing = await loadLockedLaunchSession(sessionId, req.steamId);
    if (!existing) return res.status(404).json({ error: 'Locked Launch session not found' });
    const refreshed = await refreshLockedLaunchSession(existing);
    res.json({ session: lockedLaunchSessionJson(refreshed.row, refreshed.chasterLock) });
  } catch (err) {
    logEndpointError(req, err, 'Locked Launch session refresh failed');
    res.status(500).json({ error: 'Could not refresh Locked Launch timer' });
  }
});

app.post('/api/locked-launch/session/:id/end', requireUser, requireAdultAccess, async (req, res) => {
  setNoStore(res);
  const sessionId = String(req.params.id || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 80);
  try {
    const result = await pool.query(
      `UPDATE locked_launch_sessions
       SET status = 'ended', ended_at = NOW(), sync_state = 'tracking_ended'
       WHERE id = $1 AND account_id = $2 AND status IN ('created', 'active')
       RETURNING *`,
      [sessionId, req.steamId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Active Locked Launch session not found' });
    await recordLockedLaunchEvent(pool, sessionId, 'tracking_ended_by_user', { remoteLockChanged: false });
    res.json({
      success: true,
      remoteLockChanged: false,
      message: 'Tracking ended. The Chaster lock was not changed.',
      session: lockedLaunchSessionJson(result.rows[0])
    });
  } catch (err) {
    logEndpointError(req, err, 'Locked Launch session end failed');
    res.status(500).json({ error: 'Could not end Locked Launch session' });
  }
});

function lockedLaunchBridgeToken(req) {
  return getRequestAuthToken(req, {
    headerNames: ['x-garrys-lock-token'],
    cookieName: SESSION_TOKEN_COOKIE,
    allowQuery: true,
    queryNames: ['token']
  }).slice(0, 200);
}

async function authenticateLockedLaunchBridge(req) {
  const sessionId = String(req.params.id || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 80);
  const token = lockedLaunchBridgeToken(req);
  if (!sessionId || !token) return null;
  const row = await loadLockedLaunchSession(sessionId);
  if (!row?.bridge_token_hash) return null;
  const supplied = Buffer.from(crypto.createHash('sha256').update(token).digest('hex'));
  const expected = Buffer.from(String(row.bridge_token_hash));
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
  return row;
}

app.get('/api/locked-launch/bridge/:id', async (req, res) => {
  setNoStore(res);
  try {
    const row = await authenticateLockedLaunchBridge(req);
    if (!row) return res.status(401).json({ error: 'Invalid Garry\'s Lock bridge token' });
    const refreshed = await refreshLockedLaunchSession(row);
    res.json({ session: lockedLaunchSessionJson(refreshed.row, refreshed.chasterLock), serverTime: new Date().toISOString() });
  } catch (err) {
    logEndpointError(req, err, 'Garrys Lock bridge refresh failed');
    res.status(500).json({ error: 'Garry\'s Lock bridge unavailable' });
  }
});

app.post('/api/locked-launch/bridge/:id/events', async (req, res) => {
  setNoStore(res);
  try {
    const row = await authenticateLockedLaunchBridge(req);
    if (!row) return res.status(401).json({ error: 'Invalid Garry\'s Lock bridge token' });
    if (!rateLimit(`garrys-lock:${row.id}`, 1000, 20)) return res.status(429).json({ error: 'Too many bridge events' });
    const refreshed = await refreshLockedLaunchSession(row);
    if (!lockedLaunchSessionJson(refreshed.row, refreshed.chasterLock).active) {
      return res.status(409).json({ error: 'This Locked Launch session is no longer active' });
    }
    const eventType = String(req.body.eventType || 'event').toLowerCase().replace(/[^a-z0-9_.:-]/g, '').slice(0, 60) || 'event';
    const payload = req.body.payload && typeof req.body.payload === 'object' ? req.body.payload : {};
    await recordLockedLaunchEvent(pool, row.id, eventType, payload);
    res.json({ success: true });
  } catch (err) {
    logEndpointError(req, err, 'Garrys Lock bridge event failed');
    res.status(500).json({ error: 'Could not record Garry\'s Lock event' });
  }
});

app.post('/api/logout', async (req, res) => {
  setNoStore(res);
  const token = getBearerToken(req);
  if (token && dbConnected) await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  clearAuthSessionCookie(res);
  res.json({ success: true });
});

app.get('/api/sessions', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    await ensureAuthSchemaReady();
    const currentToken = getBearerToken(req) || '';
    const currentMetadata = sessionMetadataFromRequest(req);
    const result = await pool.query(
      `SELECT token, created_at, last_seen_at, expires_at, user_agent, browser_name, device_name
       FROM web_sessions
       WHERE steam_id = $1
         AND COALESCE(expires_at, created_at + ($3::int * INTERVAL '1 day')) > NOW()
       ORDER BY (token = $2) DESC, COALESCE(last_seen_at, created_at) DESC
       LIMIT 20`,
      [req.steamId, currentToken, SESSION_TTL_DAYS]
    );
    const now = Date.now();
    res.json({
      currentBrowserName: currentMetadata.browserName || null,
      currentDeviceName: currentMetadata.deviceName || null,
      sessions: result.rows.map(row => ({
        id: crypto.createHash('sha256').update(String(row.token || '')).digest('hex').slice(0, 12),
        current: Boolean(currentToken && row.token === currentToken),
        browserName: row.browser_name || browserNameFromUserAgent(row.user_agent),
        deviceName: row.device_name || deviceNameFromUserAgent(row.user_agent),
        deviceMatchesCurrent: Boolean(currentMetadata.deviceName && row.device_name && row.device_name === currentMetadata.deviceName),
        createdAt: row.created_at || null,
        lastSeenAt: row.last_seen_at || null,
        expiresAt: row.expires_at || null,
        expiresInSeconds: row.expires_at ? Math.max(0, Math.floor((new Date(row.expires_at).getTime() - now) / 1000)) : null
      }))
    });
  } catch (err) {
    logEndpointError(req, err, 'Session list failed');
    res.status(500).json({ error: 'Failed to load sessions' });
  }
});

app.post('/api/logout-all', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    const result = await pool.query('DELETE FROM web_sessions WHERE steam_id = $1', [req.steamId]);
    clearAuthSessionCookie(res);
    res.json({ success: true, deleted: result.rowCount || 0 });
  } catch (err) {
    logEndpointError(req, err, 'Global logout failed');
    res.status(500).json({ error: 'Failed to clear sessions' });
  }
});

function cleanPresenceText(value, maxLength = 160) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function cleanHttpUrl(value, maxLength = 1000) {
  const raw = String(value || '').trim().slice(0, maxLength);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.toString() : '';
  } catch (err) {
    return '';
  }
}

function resolveMusicMediaUrl(value) {
  const externalUrl = cleanHttpUrl(value);
  if (!externalUrl) return null;
  const parsed = new URL(externalUrl);
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (host === 'open.spotify.com' && ['track', 'album', 'playlist', 'episode', 'show'].includes(parts[0]) && /^[A-Za-z0-9]+$/.test(parts[1] || '')) {
    const type = parts[0];
    const id = parts[1];
    return {
      provider: 'spotify',
      mediaId: `${type}:${id}`,
      externalUrl: `https://open.spotify.com/${type}/${id}`,
      embedUrl: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator`
    };
  }
  if (host === 'soundcloud.com' && parts.length >= 2) {
    parsed.search = '';
    parsed.hash = '';
    parsed.hostname = 'soundcloud.com';
    return {
      provider: 'soundcloud',
      mediaId: parsed.pathname.slice(0, 240),
      externalUrl: parsed.toString(),
      embedUrl: `https://w.soundcloud.com/player/?url=${encodeURIComponent(parsed.toString())}&color=%23ff0000&auto_play=false&hide_related=true&show_comments=false&show_user=true&show_reposts=false`
    };
  }
  if ((host === 'music.yandex.ru' || host === 'music.yandex.com') && parts[0] === 'album' && /^\d+$/.test(parts[1] || '')) {
    const albumId = parts[1];
    const trackIndex = parts.indexOf('track');
    const trackId = trackIndex >= 0 && /^\d+$/.test(parts[trackIndex + 1] || '') ? parts[trackIndex + 1] : '';
    return {
      provider: 'yandex',
      mediaId: trackId ? `track:${trackId}:${albumId}` : `album:${albumId}`,
      externalUrl: `https://${host}/album/${albumId}${trackId ? `/track/${trackId}` : ''}`,
      embedUrl: trackId
        ? `https://music.yandex.ru/iframe/#track/${trackId}/${albumId}`
        : `https://music.yandex.ru/iframe/#album/${albumId}`
    };
  }
  if (['youtube.com', 'music.youtube.com', 'youtu.be'].includes(host)) {
    const candidateVideoId = host === 'youtu.be'
      ? parts[0]
      : (parts[0] === 'shorts' || parts[0] === 'embed') ? parts[1] : parsed.searchParams.get('v');
    const videoId = /^[A-Za-z0-9_-]{11}$/.test(candidateVideoId || '') ? candidateVideoId : '';
    const listId = /^[A-Za-z0-9_-]{8,80}$/.test(parsed.searchParams.get('list') || '') ? parsed.searchParams.get('list') : '';
    if (videoId || listId) {
      const embed = videoId
        ? new URL(`https://www.youtube-nocookie.com/embed/${videoId}`)
        : new URL('https://www.youtube-nocookie.com/embed/videoseries');
      if (listId) embed.searchParams.set('list', listId);
      embed.searchParams.set('playsinline', '1');
      const external = videoId
        ? `https://www.youtube.com/watch?v=${videoId}${listId ? `&list=${encodeURIComponent(listId)}` : ''}`
        : `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`;
      return {
        provider: 'youtube',
        mediaId: videoId ? `video:${videoId}` : `playlist:${listId}`,
        externalUrl: external,
        embedUrl: embed.toString()
      };
    }
  }
  if (host === 'music.apple.com' && parts.length >= 3) {
    parsed.hash = '';
    const trackId = /^\d+$/.test(parsed.searchParams.get('i') || '') ? parsed.searchParams.get('i') : '';
    return {
      provider: 'applemusic',
      mediaId: trackId ? `track:${trackId}` : parsed.pathname.slice(0, 240),
      externalUrl: `https://music.apple.com${parsed.pathname}${trackId ? `?i=${trackId}` : ''}`,
      embedUrl: `https://embed.music.apple.com${parsed.pathname}${trackId ? `?i=${trackId}` : ''}`
    };
  }
  if (host === 'deezer.com') {
    const typeIndex = ['track', 'album', 'playlist'].includes(parts[0]) ? 0 : 1;
    const type = parts[typeIndex];
    const id = parts[typeIndex + 1];
    if (['track', 'album', 'playlist'].includes(type) && /^\d+$/.test(id || '')) {
      return {
        provider: 'deezer',
        mediaId: `${type}:${id}`,
        externalUrl: `https://www.deezer.com/${type}/${id}`,
        embedUrl: `https://widget.deezer.com/widget/dark/${type}/${id}`
      };
    }
  }
  if (host === 'mixcloud.com' && parts.length >= 2 && parts[0] !== 'live') {
    const feed = `/${parts.map(part => encodeURIComponent(part)).join('/')}/`;
    return {
      provider: 'mixcloud',
      mediaId: feed.slice(0, 240),
      externalUrl: `https://www.mixcloud.com${feed}`,
      embedUrl: `https://www.mixcloud.com/widget/iframe/?hide_cover=1&mini=1&feed=${encodeURIComponent(feed)}`
    };
  }
  return null;
}

const ARCADE_COIN_PRESENCE_IDS = new Set(['pool', 'typing', 'pachinko', 'roulette', 'crash']);
const STEAM_COIN_PRESENCE_APP_IDS = new Set(['4000', '730', '271590', '1174180', '3146520', '108600']);

function steamGameIconUrl(gameId) {
  const normalized = String(gameId || '').trim();
  return /^\d{1,12}$/.test(normalized)
    ? `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${normalized}/header.jpg`
    : '';
}

function publicPresencePayload(row, { includePrivate = false } = {}) {
  if (!row) return { game: null, music: null };
  const gameFresh = row.game_updated_at && Date.now() - new Date(row.game_updated_at).getTime() < 3 * 60 * 1000;
  const musicFresh = row.music_updated_at && Date.now() - new Date(row.music_updated_at).getTime() < 3 * 60 * 1000;
  const gameStartedAt = row.game_started_at || row.game_updated_at || null;
  const game = gameFresh && row.game_name ? {
    provider: row.game_provider || 'steam',
    id: row.game_id || null,
    name: row.game_name,
    url: cleanHttpUrl(row.game_url),
    iconUrl: cleanHttpUrl(row.game_icon_url) || (row.game_provider === 'steam' ? steamGameIconUrl(row.game_id) : ''),
    startedAt: gameStartedAt,
    elapsedSeconds: gameStartedAt ? Math.max(0, Math.floor((Date.now() - new Date(gameStartedAt).getTime()) / 1000)) : 0,
    canEarnCoins: row.game_earnings_enabled === true,
    sessionCoinDelta: row.game_earnings_enabled === true ? Number(row.game_session_coin_delta) || 0 : null,
    isPlaying: true,
    updatedAt: row.game_updated_at
  } : null;
  const music = musicFresh && row.music_provider && (row.music_title || row.radio_station_name) ? {
    provider: row.music_provider,
    mediaId: row.music_media_id || null,
    title: row.music_title || row.radio_station_name || 'Live radio',
    artist: row.music_artist || '',
    album: row.music_album || '',
    artworkUrl: cleanHttpUrl(row.music_artwork_url || row.radio_favicon_url),
    externalUrl: cleanHttpUrl(row.music_external_url || row.radio_homepage_url),
    embedUrl: includePrivate ? cleanHttpUrl(row.music_embed_url) : '',
    durationMs: Math.max(0, Number(row.music_duration_ms) || 0),
    positionMs: Math.max(0, Number(row.music_position_ms) || 0),
    isPlaying: row.music_is_playing === true,
    stationUuid: row.radio_station_uuid || null,
    stationName: row.radio_station_name || null,
    streamUrl: includePrivate ? cleanHttpUrl(row.radio_stream_url) : '',
    updatedAt: row.music_updated_at
  } : null;
  return { game, music };
}

async function loadUserPresence(accountId, options = {}) {
  try {
    const result = await pool.query(
      `SELECT presence.*,
              CASE
                WHEN presence.game_earnings_enabled = true AND presence.game_started_at IS NOT NULL
                  THEN COALESCE((
                    SELECT SUM(t.amount)
                    FROM transactions t
                    WHERE t.steam_id = presence.account_id
                      AND t.created_at >= presence.game_started_at
                  ), 0)
                ELSE NULL
              END AS game_session_coin_delta
       FROM user_presence presence
       WHERE presence.account_id = $1
       LIMIT 1`,
      [accountId]
    );
    return publicPresencePayload(result.rows[0], options);
  } catch (err) {
    console.error(`Presence load failed for ${accountId}:`, err.message || err);
    return { game: null, music: null };
  }
}

async function writeMusicPresence(accountId, input = {}) {
  const provider = cleanPresenceText(input.provider, 20).toLowerCase();
  if (!['spotify', 'soundcloud', 'yandex', 'youtube', 'applemusic', 'deezer', 'mixcloud', 'radio'].includes(provider)) {
    const err = new Error('Unsupported music provider');
    err.statusCode = 400;
    throw err;
  }
  let resolved = null;
  if (provider !== 'radio') {
    resolved = resolveMusicMediaUrl(input.externalUrl || input.url);
    if (!resolved || resolved.provider !== provider) {
      const err = new Error(`Enter a valid ${providerDisplayName(provider)} URL`);
      err.statusCode = 400;
      throw err;
    }
  }
  const stationStreamUrl = provider === 'radio' ? cleanHttpUrl(input.streamUrl) : '';
  if (provider === 'radio' && !stationStreamUrl.startsWith('https://')) {
    const err = new Error('This radio stream is not available over HTTPS');
    err.statusCode = 400;
    throw err;
  }
  const durationMs = Math.min(24 * 60 * 60 * 1000, Math.max(0, Math.round(Number(input.durationMs) || 0)));
  const positionMs = Math.min(durationMs || 24 * 60 * 60 * 1000, Math.max(0, Math.round(Number(input.positionMs) || 0)));
  const title = cleanPresenceText(input.title || input.stationName || (provider === 'radio' ? 'Live radio' : providerDisplayName(provider)), 180);
  const artist = cleanPresenceText(input.artist, 160);
  const album = cleanPresenceText(input.album, 160);
  const artworkUrl = cleanHttpUrl(input.artworkUrl);
  const externalUrl = provider === 'radio' ? cleanHttpUrl(input.homepageUrl) : resolved.externalUrl;
  const embedUrl = provider === 'radio' ? '' : resolved.embedUrl;
  const mediaId = provider === 'radio'
    ? cleanPresenceText(input.stationUuid, 80)
    : resolved.mediaId;
  await pool.query(
    `INSERT INTO user_presence (
       account_id, music_provider, music_media_id, music_title, music_artist, music_album,
       music_artwork_url, music_external_url, music_embed_url, music_duration_ms,
       music_position_ms, music_is_playing, radio_station_uuid, radio_station_name,
       radio_stream_url, radio_homepage_url, radio_favicon_url, music_updated_at, updated_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,NOW(),NOW())
     ON CONFLICT (account_id) DO UPDATE SET
       music_provider = EXCLUDED.music_provider,
       music_media_id = EXCLUDED.music_media_id,
       music_title = EXCLUDED.music_title,
       music_artist = EXCLUDED.music_artist,
       music_album = EXCLUDED.music_album,
       music_artwork_url = EXCLUDED.music_artwork_url,
       music_external_url = EXCLUDED.music_external_url,
       music_embed_url = EXCLUDED.music_embed_url,
       music_duration_ms = EXCLUDED.music_duration_ms,
       music_position_ms = EXCLUDED.music_position_ms,
       music_is_playing = EXCLUDED.music_is_playing,
       radio_station_uuid = EXCLUDED.radio_station_uuid,
       radio_station_name = EXCLUDED.radio_station_name,
       radio_stream_url = EXCLUDED.radio_stream_url,
       radio_homepage_url = EXCLUDED.radio_homepage_url,
       radio_favicon_url = EXCLUDED.radio_favicon_url,
       music_updated_at = NOW(),
       updated_at = NOW()`,
    [
      accountId, provider, mediaId || null, title || null, artist || null, album || null,
      artworkUrl || null, externalUrl || null, embedUrl || null, durationMs || null,
      positionMs, input.isPlaying === true, provider === 'radio' ? mediaId || null : null,
      provider === 'radio' ? cleanPresenceText(input.stationName || title, 180) || null : null,
      stationStreamUrl || null, provider === 'radio' ? externalUrl || null : null,
      provider === 'radio' ? artworkUrl || null : null
    ]
  );
  clearPublicProfileCache(accountId);
  invalidatePublicEconomyCache();
  const presence = await loadUserPresence(accountId, { includePrivate: true });
  broadcastToUser(accountId, { type: 'presence_update', presence });
  return presence;
}

app.post('/api/music/resolve', requireUser, (req, res) => {
  setNoStore(res);
  const resolved = resolveMusicMediaUrl(req.body?.url);
  if (!resolved) return res.status(400).json({ error: 'That music link is not supported yet' });
  res.json(resolved);
});

app.get('/api/music/presence', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  res.json(await loadUserPresence(req.steamId, { includePrivate: true }));
});

app.put('/api/music/presence', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  if (!rateLimit(`music-presence:${req.steamId}`, 60 * 1000, 90)) return res.status(429).json({ error: 'Presence updates are cooling down' });
  try {
    res.json(await writeMusicPresence(req.steamId, req.body || {}));
  } catch (err) {
    logEndpointError(req, err, 'Music presence update failed');
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Could not update music presence' });
  }
});

app.delete('/api/music/presence', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    await pool.query(
      `UPDATE user_presence SET
         music_provider = NULL, music_media_id = NULL, music_title = NULL, music_artist = NULL,
         music_album = NULL, music_artwork_url = NULL, music_external_url = NULL,
         music_embed_url = NULL, music_duration_ms = NULL, music_position_ms = NULL,
         music_is_playing = false, radio_station_uuid = NULL, radio_station_name = NULL,
         radio_stream_url = NULL, radio_homepage_url = NULL, radio_favicon_url = NULL,
         music_updated_at = NOW(), updated_at = NOW()
       WHERE account_id = $1`,
      [req.steamId]
    );
    clearPublicProfileCache(req.steamId);
    invalidatePublicEconomyCache();
    broadcastToUser(req.steamId, { type: 'presence_update', presence: { music: null } });
    res.json({ success: true });
  } catch (err) {
    logEndpointError(req, err, 'Music presence clear failed');
    res.status(500).json({ error: 'Could not clear music presence' });
  }
});

app.put('/api/game/presence', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  if (!rateLimit(`game-presence:${req.steamId}`, 60 * 1000, 90)) return res.status(429).json({ error: 'Presence updates are cooling down' });
  const provider = cleanPresenceText(req.body?.provider || 'arcade', 20).toLowerCase();
  const gameId = cleanPresenceText(req.body?.gameId, 80);
  const gameName = cleanPresenceText(req.body?.gameName, 120);
  const gameUrl = cleanHttpUrl(req.body?.gameUrl);
  const gameIconUrl = cleanHttpUrl(req.body?.gameIconUrl);
  const earningsEnabled = ARCADE_COIN_PRESENCE_IDS.has(gameId);
  if (provider !== 'arcade' || !gameId || !gameName) return res.status(400).json({ error: 'Invalid Arcade presence' });
  try {
    await pool.query(
      `INSERT INTO user_presence (
         account_id, game_provider, game_id, game_name, game_url, game_icon_url,
         game_started_at, game_earnings_enabled, game_updated_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, NOW(), NOW())
       ON CONFLICT (account_id) DO UPDATE
       SET game_provider = EXCLUDED.game_provider,
           game_id = EXCLUDED.game_id,
           game_name = EXCLUDED.game_name,
           game_url = EXCLUDED.game_url,
           game_icon_url = EXCLUDED.game_icon_url,
           game_started_at = CASE
             WHEN user_presence.game_provider IS DISTINCT FROM EXCLUDED.game_provider
               OR user_presence.game_id IS DISTINCT FROM EXCLUDED.game_id
             THEN NOW()
             ELSE COALESCE(user_presence.game_started_at, NOW())
           END,
           game_earnings_enabled = EXCLUDED.game_earnings_enabled,
           game_updated_at = NOW(),
           updated_at = NOW()`,
      [req.steamId, provider, gameId, gameName, gameUrl || null, gameIconUrl || null, earningsEnabled]
    );
    clearPublicProfileCache(req.steamId);
    invalidatePublicEconomyCache();
    const presence = await loadUserPresence(req.steamId, { includePrivate: true });
    broadcastToUser(req.steamId, { type: 'presence_update', presence });
    res.json(presence);
  } catch (err) {
    logEndpointError(req, err, 'Game presence update failed');
    res.status(500).json({ error: 'Could not update game presence' });
  }
});

app.delete('/api/game/presence', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    await pool.query(
      `UPDATE user_presence
       SET game_provider = NULL, game_id = NULL, game_name = NULL, game_url = NULL,
           game_icon_url = NULL, game_started_at = NULL, game_earnings_enabled = false,
           game_updated_at = NOW(), updated_at = NOW()
       WHERE account_id = $1 AND game_provider = 'arcade'`,
      [req.steamId]
    );
    clearPublicProfileCache(req.steamId);
    invalidatePublicEconomyCache();
    broadcastToUser(req.steamId, { type: 'presence_update', presence: { game: null } });
    res.json({ success: true });
  } catch (err) {
    logEndpointError(req, err, 'Game presence clear failed');
    res.status(500).json({ error: 'Could not clear game presence' });
  }
});

app.get('/api/music/spotify/current', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const accessToken = await getProviderAccessToken(req.steamId, 'spotify');
    const response = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
    });
    if (response.status === 204) {
      const existing = await loadUserPresence(req.steamId, { includePrivate: true });
      if (existing.music?.provider === 'spotify') {
        await pool.query(
          `UPDATE user_presence SET music_is_playing = false, music_updated_at = NOW(), updated_at = NOW() WHERE account_id = $1`,
          [req.steamId]
        );
        existing.music.isPlaying = false;
      }
      return res.json({ music: existing.music || null });
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error?.message || `Spotify HTTP ${response.status}`);
    const item = data.item;
    if (!item?.external_urls?.spotify) return res.json({ music: null });
    const artists = Array.isArray(item.artists) ? item.artists.map(artist => artist.name).filter(Boolean).join(', ') : (item.show?.name || '');
    const presence = await writeMusicPresence(req.steamId, {
      provider: 'spotify',
      url: item.external_urls.spotify,
      title: item.name,
      artist: artists,
      album: item.album?.name || item.show?.name || '',
      artworkUrl: item.album?.images?.[0]?.url || item.images?.[0]?.url || '',
      durationMs: item.duration_ms,
      positionMs: data.progress_ms,
      isPlaying: data.is_playing === true
    });
    res.json({ music: presence.music });
  } catch (err) {
    logEndpointError(req, err, 'Spotify now-playing refresh failed');
    res.status(502).json({ error: err.message || 'Spotify now-playing is unavailable' });
  }
});

app.get('/api/radio/stations', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`radio-search:${req.steamId}`, 60 * 1000, 30)) return res.status(429).json({ error: 'Radio search is cooling down' });
  const params = new URLSearchParams({
    hidebroken: 'true',
    order: 'clickcount',
    reverse: 'true',
    limit: String(parseLimit(req.query.limit, 30, 50))
  });
  const name = cleanPresenceText(req.query.q || req.query.name, 80);
  const state = cleanPresenceText(req.query.state, 80);
  const countryCode = String(req.query.countrycode || '').trim().toUpperCase();
  if (name) params.set('name', name);
  if (state) params.set('state', state);
  if (/^[A-Z]{2}$/.test(countryCode)) params.set('countrycode', countryCode);
  try {
    const data = await fetchJsonWithTimeout(`${RADIO_BROWSER_API_ORIGIN}/json/stations/search?${params}`, 10000);
    const stations = (Array.isArray(data) ? data : [])
      .filter(station => station.lastcheckok !== 0 && station.lastcheckok !== false)
      .map(station => ({
        uuid: cleanPresenceText(station.stationuuid, 80),
        name: cleanPresenceText(station.name, 180) || 'Unnamed station',
        streamUrl: cleanHttpUrl(station.url_resolved || station.url),
        homepageUrl: cleanHttpUrl(station.homepage),
        faviconUrl: cleanHttpUrl(station.favicon),
        country: cleanPresenceText(station.country, 80),
        countryCode: cleanPresenceText(station.countrycode, 3),
        state: cleanPresenceText(station.state, 80),
        language: cleanPresenceText(station.language, 100),
        tags: cleanPresenceText(station.tags, 180),
        codec: cleanPresenceText(station.codec, 20),
        bitrate: Math.max(0, Number(station.bitrate) || 0)
      }))
      .filter(station => station.uuid && station.streamUrl.startsWith('https://'))
      .slice(0, 50);
    res.json({ stations, httpsOnly: true });
  } catch (err) {
    logEndpointError(req, err, 'Radio station search failed');
    res.status(502).json({ error: 'Radio directory is unavailable right now' });
  }
});

app.get('/api/public/players/search', requireUser, async (req, res) => {
  setNoStore(res);
  const query = String(req.query.q || '').trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80);
  if (!query) return res.json({ players: [] });
  if (!rateLimit(`player-search:${req.steamId}`, 60 * 1000, 45)) {
    return res.status(429).json({ error: 'Player search is cooling down briefly' });
  }
  const normalized = query.toLocaleLowerCase('en-US');
  const uid = /^\d{1,10}$/.test(query) ? Number(query) : null;
  try {
    const result = await pool.query(
      `SELECT uid, username, avatar, vanity_slug, login_username
       FROM players
       WHERE deleted_at IS NULL
         AND hide_from_leaderboard = false
         AND uid IS NOT NULL
         AND steam_id <> $1
         AND (
           ($2::bigint IS NOT NULL AND uid = $2::bigint)
           OR lower(username) = $3
           OR lower(COALESCE(login_username, '')) = $3
           OR lower(COALESCE(vanity_slug, '')) = $3
           OR left(lower(username), length($3)) = $3
           OR left(lower(COALESCE(login_username, '')), length($3)) = $3
           OR left(lower(COALESCE(vanity_slug, '')), length($3)) = $3
         )
       ORDER BY
         CASE
           WHEN $2::bigint IS NOT NULL AND uid = $2::bigint THEN 0
           WHEN lower(COALESCE(vanity_slug, '')) = $3 THEN 1
           WHEN lower(COALESCE(login_username, '')) = $3 THEN 2
           WHEN lower(username) = $3 THEN 3
           ELSE 4
         END,
         lower(username) ASC,
         uid ASC
       LIMIT 8`,
      [req.steamId, uid, normalized]
    );
    res.json({
      players: result.rows.map(row => ({
        uid: Number(row.uid),
        username: row.username || row.login_username || `UID ${row.uid}`,
        profileUsername: row.vanity_slug || row.login_username || row.username || '',
        avatar: row.avatar || null
      }))
    });
  } catch (err) {
    logEndpointError(req, err, 'Player recipient search failed');
    res.status(500).json({ error: 'Could not search players' });
  }
});

app.get('/api/public/leaderboard', async (req, res) => {
  setPublicCache(res, 45);
  if (!dbConnected) return res.json([]);
  const limit = parseLimit(req.query.limit, 100, 250);
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const includeAdultConnections = await allowsAdultPublicConnections(req);
  const cacheKey = `leaderboard:${limit}:${offset}:${includeAdultConnections ? 'adult' : 'sfw'}`;
  const cached = cacheKey ? getCachedValue(cacheKey) : null;
  if (cached) return res.json(cached);
  try {
    let result;
    try {
      result = await pool.query(`
        SELECT p.steam_id, p.uid, p.username, p.login_username, p.vanity_slug, p.avatar, p.balance,
               p.b1_count, p.b1_last_synced, p.sar_level, p.sar_level_synced_at,
               ul.ball_item_id AS equipped_ball_item_id,
               COALESCE(inventory_counts.item_count, 0) AS item_count,
               COALESCE(s.pachinko_drops, 0) AS pachinko_drops,
             COALESCE(s.pachinko_wagered, 0) AS pachinko_wagered,
             COALESCE(s.pachinko_winnings, 0) AS pachinko_winnings,
             (COALESCE(s.pachinko_winnings, 0) - COALESCE(s.pachinko_wagered, 0)) AS pachinko_profit,
             COALESCE(s.roulette_wagered, 0) AS season_roulette_wagered,
             COALESCE(s.roulette_winnings, 0) AS season_roulette_winnings,
             COALESCE(s.mines_wagered, 0) AS season_mines_wagered,
             COALESCE(s.mines_winnings, 0) AS season_mines_winnings,
             COALESCE(s.crash_wagered, 0) AS season_crash_wagered,
             COALESCE(s.crash_winnings, 0) AS season_crash_winnings,
             (COALESCE(s.pachinko_wagered, 0) + COALESCE(s.roulette_wagered, 0) + COALESCE(s.mines_wagered, 0) + COALESCE(s.crash_wagered, 0)) AS bets_wagered,
             (COALESCE(s.pachinko_winnings, 0) + COALESCE(s.roulette_winnings, 0) + COALESCE(s.mines_winnings, 0) + COALESCE(s.crash_winnings, 0)
               - COALESCE(s.pachinko_wagered, 0) - COALESCE(s.roulette_wagered, 0) - COALESCE(s.mines_wagered, 0) - COALESCE(s.crash_wagered, 0)) AS bets_profit,
             COALESCE(pool_modes.pool_8_games, 0) AS pool_8_games,
             COALESCE(pool_modes.pool_8_wins, 0) AS pool_8_wins,
             COALESCE(pool_modes.pool_9_games, 0) AS pool_9_games,
             COALESCE(pool_modes.pool_9_wins, 0) AS pool_9_wins,
             COALESCE(chaster_stats.chaster_sessions, 0) AS chaster_sessions,
             COALESCE(chaster_stats.chaster_active_sessions, 0) AS chaster_active_sessions,
             COALESCE(chaster_stats.chaster_sync_failures, 0) AS chaster_sync_failures,
             COALESCE(wfs.last_seen_at, wp.last_synced_at) AS webfishing_last_seen_at,
             COALESCE(wfs.completed, false) AS webfishing_completed,
             COALESCE(wfs.species_discovered, 0) AS webfishing_species_discovered,
             COALESCE(typing_stats.typing_runs, 0) AS typing_runs,
             COALESCE(typing_stats.typing_ranked_runs, 0) AS typing_ranked_runs,
             COALESCE(typing_stats.typing_best_wpm, 0) AS typing_best_wpm,
             COALESCE(typing_stats.typing_average_accuracy, 0) AS typing_average_accuracy,
             presence.game_provider, presence.game_id, presence.game_name, presence.game_url,
             presence.game_icon_url, presence.game_started_at, presence.game_earnings_enabled,
             CASE
               WHEN presence.game_earnings_enabled = true AND presence.game_started_at IS NOT NULL
                 THEN COALESCE((
                   SELECT SUM(presence_tx.amount)
                   FROM transactions presence_tx
                   WHERE presence_tx.steam_id = presence.account_id
                     AND presence_tx.created_at >= presence.game_started_at
                 ), 0)
               ELSE NULL
             END AS game_session_coin_delta,
             presence.game_updated_at,
             presence.music_provider, presence.music_media_id, presence.music_title, presence.music_artist,
             presence.music_album, presence.music_artwork_url, presence.music_external_url,
             presence.music_duration_ms, presence.music_position_ms, presence.music_is_playing,
             presence.radio_station_uuid, presence.radio_station_name, presence.radio_homepage_url,
             presence.radio_favicon_url, presence.music_updated_at,
             COALESCE((us.settings->>'show8Ball')::boolean, true) AS show_8ball,
             COALESCE((us.settings->>'show9Ball')::boolean, true) AS show_9ball,
             COALESCE((us.settings->>'showBets')::boolean, true) AS show_bets,
             (COALESCE((us.settings->>'publicInventory')::boolean, true)
               AND COALESCE((us.settings->>'showBackpack')::boolean, true)) AS public_inventory,
             COALESCE((us.settings->>'publicActivity')::boolean, true) AS public_activity,
             us.settings->>'profileWebsite' AS profile_website,
             us.settings->>'profileGuns' AS profile_guns,
             us.settings->>'profileNameColor' AS profile_name_color,
             us.settings->>'profileNameFont' AS profile_name_font,
             ROUND(
               (COALESCE(p.balance, 0) * 0.55)
               + (COALESCE(p.b1_count, 0) * 18)
               + (COALESCE(s.pachinko_drops, 0) * 2)
               + ((COALESCE(s.pachinko_winnings, 0) - COALESCE(s.pachinko_wagered, 0)) * 0.35)
               + (COALESCE(s.roulette_winnings, 0) * 0.25)
               + (COALESCE(s.mines_winnings, 0) * 0.25)
               + (COALESCE(s.crash_winnings, 0) * 0.25)
               + (COALESCE(pool_modes.pool_8_wins, 0) * 75)
               + (COALESCE(pool_modes.pool_9_wins, 0) * 90)
               + (COALESCE(pool_modes.pool_8_games, 0) * 10)
               + (COALESCE(pool_modes.pool_9_games, 0) * 12)
               + GREATEST(0, 250 - LEAST(250, COALESCE(p.uid, 250)))
             ) AS season_score,
             (p.balance * (
               1
               + COALESCE(p.b1_count, 0) * ${B1_BONUS_PER_EMOTE}
               + LEAST(COALESCE(p.sar_level, 0) * ${SAR_LEVEL_BONUS_PER_LEVEL_VALUE}, ${SAR_LEVEL_BONUS_MAX_VALUE})
             )) AS effective_balance
        FROM players p
        LEFT JOIN user_loadout ul ON ul.steam_id = p.steam_id
        LEFT JOIN season_arcade_stats s ON s.season_id = 'season-0' AND s.steam_id = p.steam_id
        LEFT JOIN webfishing_profiles wp ON wp.account_id = p.steam_id
        LEFT JOIN webfishing_season_stats wfs ON wfs.season_id = 'season-0' AND wfs.steam_id = p.steam_id
        LEFT JOIN user_settings us ON us.steam_id = p.steam_id
        LEFT JOIN user_presence presence ON presence.account_id = p.steam_id
        LEFT JOIN (
          SELECT steam_id, COALESCE(SUM(quantity), 0)::int AS item_count
          FROM user_inventory
          WHERE status = 'active' AND quantity > 0 AND item_id = ANY($3::text[])
          GROUP BY steam_id
        ) inventory_counts ON inventory_counts.steam_id = p.steam_id
        LEFT JOIN (
          SELECT steam_id,
                 COUNT(*) FILTER (WHERE mode ILIKE '8%') AS pool_8_games,
                 COUNT(*) FILTER (WHERE mode ILIKE '8%' AND won = true) AS pool_8_wins,
                 COUNT(*) FILTER (WHERE mode ILIKE '9%') AS pool_9_games,
                 COUNT(*) FILTER (WHERE mode ILIKE '9%' AND won = true) AS pool_9_wins
          FROM pool_matches
          GROUP BY steam_id
        ) pool_modes ON pool_modes.steam_id = p.steam_id
        LEFT JOIN (
          SELECT steam_id,
                 COUNT(*) AS typing_runs,
                 COUNT(*) FILTER (WHERE ranked = true) AS typing_ranked_runs,
                 COALESCE(MAX(wpm) FILTER (WHERE ranked = true), 0) AS typing_best_wpm,
                 COALESCE(AVG(accuracy) FILTER (WHERE ranked = true), 0) AS typing_average_accuracy
          FROM arcade_typing_results
          GROUP BY steam_id
        ) typing_stats ON typing_stats.steam_id = p.steam_id
        LEFT JOIN (
          SELECT account_id,
                 COUNT(*) FILTER (WHERE chaster_lock_id IS NOT NULL) AS chaster_sessions,
                 COUNT(*) FILTER (WHERE chaster_lock_id IS NOT NULL AND status IN ('created', 'active')) AS chaster_active_sessions,
                 COALESCE(SUM(sync_failures), 0) AS chaster_sync_failures
          FROM locked_launch_sessions
          GROUP BY account_id
        ) chaster_stats ON chaster_stats.account_id = p.steam_id
        WHERE p.hide_from_leaderboard = false
          AND p.deleted_at IS NULL
        ORDER BY p.uid ASC NULLS LAST, p.created_at ASC NULLS LAST, p.steam_id ASC LIMIT $1 OFFSET $2
      `, [limit, offset, ECONOMY_INVENTORY_ITEM_IDS]);
    } catch (err) {
      console.warn('Public leaderboard stat joins skipped:', err.message);
      result = await pool.query(`
        SELECT p.steam_id, p.uid, p.username, p.login_username, p.vanity_slug, p.avatar, p.balance,
               p.b1_count, p.b1_last_synced, p.sar_level, p.sar_level_synced_at,
               'clash'::text AS equipped_ball_item_id,
               0::int AS item_count,
               0::numeric AS pachinko_drops,
               0::numeric AS pachinko_wagered,
               0::numeric AS pachinko_winnings,
               0::numeric AS pachinko_profit,
               0::numeric AS season_roulette_wagered,
               0::numeric AS season_roulette_winnings,
               0::numeric AS season_mines_wagered,
               0::numeric AS season_mines_winnings,
               0::numeric AS season_crash_wagered,
               0::numeric AS season_crash_winnings,
               0::numeric AS bets_wagered,
               0::numeric AS bets_profit,
               0::numeric AS pool_8_games,
               0::numeric AS pool_8_wins,
               0::numeric AS pool_9_games,
               0::numeric AS pool_9_wins,
               0::numeric AS chaster_sessions,
               0::numeric AS chaster_active_sessions,
               0::numeric AS chaster_sync_failures,
               NULL::timestamptz AS webfishing_last_seen_at,
               false AS webfishing_completed,
               0::int AS webfishing_species_discovered,
               0::bigint AS typing_runs,
               0::bigint AS typing_ranked_runs,
               0::numeric AS typing_best_wpm,
               0::numeric AS typing_average_accuracy,
               NULL::text AS game_provider,
               NULL::text AS game_id,
               NULL::text AS game_name,
               NULL::text AS game_url,
               NULL::text AS game_icon_url,
               NULL::timestamptz AS game_started_at,
               false AS game_earnings_enabled,
               NULL::numeric AS game_session_coin_delta,
               NULL::timestamptz AS game_updated_at,
               NULL::text AS music_provider,
               NULL::text AS music_media_id,
               NULL::text AS music_title,
               NULL::text AS music_artist,
               NULL::text AS music_album,
               NULL::text AS music_artwork_url,
               NULL::text AS music_external_url,
               NULL::integer AS music_duration_ms,
               NULL::integer AS music_position_ms,
               false AS music_is_playing,
               NULL::text AS radio_station_uuid,
               NULL::text AS radio_station_name,
               NULL::text AS radio_homepage_url,
               NULL::text AS radio_favicon_url,
               NULL::timestamptz AS music_updated_at,
               true AS show_8ball,
               true AS show_9ball,
               true AS show_bets,
               true AS public_inventory,
               true AS public_activity,
               ''::text AS profile_website,
               ''::text AS profile_guns,
               ''::text AS profile_name_color,
               ''::text AS profile_name_font,
               ROUND((COALESCE(p.balance, 0) * 0.55) + (COALESCE(p.b1_count, 0) * 18) + GREATEST(0, 250 - LEAST(250, COALESCE(p.uid, 250)))) AS season_score
        FROM players p
        WHERE p.hide_from_leaderboard = false
          AND p.deleted_at IS NULL
        ORDER BY p.uid ASC NULLS LAST, p.created_at ASC NULLS LAST, p.steam_id ASC LIMIT $1 OFFSET $2
      `, [limit, offset]);
    }
    const identitiesByAccount = await loadPublicIdentitiesByAccountIds(result.rows.map(row => row.steam_id), includeAdultConnections);
    const formattedRows = result.rows.map(row => {
      const show8Ball = row.show_8ball !== false && String(row.show_8ball) !== 'false';
      const show9Ball = row.show_9ball !== false && String(row.show_9ball) !== 'false';
      const showBets = row.show_bets !== false && String(row.show_bets) !== 'false';
      const publicInventory = row.public_inventory !== false && String(row.public_inventory) !== 'false';
      const publicActivity = row.public_activity !== false && String(row.public_activity) !== 'false';
      const presence = publicActivity ? publicPresencePayload(row) : { game: null, music: null };
      if (publicActivity && !presence.game && row.webfishing_last_seen_at
          && Date.now() - new Date(row.webfishing_last_seen_at).getTime() < 5 * 60 * 1000) {
        presence.game = {
          provider: 'steam',
          id: WEBFISHING_STEAM_APP_ID_VALUE,
          name: 'WEBFISHING',
          url: `https://store.steampowered.com/app/${WEBFISHING_STEAM_APP_ID_VALUE}/`,
          iconUrl: steamGameIconUrl(WEBFISHING_STEAM_APP_ID_VALUE),
          startedAt: row.webfishing_last_seen_at,
          elapsedSeconds: Math.max(0, Math.floor((Date.now() - new Date(row.webfishing_last_seen_at).getTime()) / 1000)),
          canEarnCoins: false,
          sessionCoinDelta: null,
          isPlaying: true,
          updatedAt: row.webfishing_last_seen_at
        };
      }
      return {
        steam_id: row.steam_id,
        uid: Number(row.uid) || null,
        username: row.username || 'Anonymous',
        profile_username: row.vanity_slug || row.login_username || row.username || 'Anonymous',
        vanity_url: row.vanity_slug || '',
        profile_website: sanitizeProfileUrl(row.profile_website),
        profile_guns: sanitizeGunsLolUrl(row.profile_guns),
        profile_name_color: sanitizeProfileNameColor(row.profile_name_color),
        profile_name_font: sanitizeProfileNameFont(row.profile_name_font),
        avatar: row.avatar || null,
        balance: parseFloat(row.balance) || 0,
        b1_count: parseInt(row.b1_count) || 0,
        b1_last_synced: row.b1_last_synced || null,
        b1_bonus_percent: b1BonusPercentFromMultiplier(b1MultiplierFromCount(row.b1_count)),
        sar_level: Math.max(0, parseInt(row.sar_level, 10) || 0),
        sar_level_synced_at: row.sar_level_synced_at || null,
        sar_bonus_percent: bonusPercentFromMultiplier(
          sarLevelMultiplier(row.sar_level, SAR_LEVEL_BONUS_PER_LEVEL_VALUE, SAR_LEVEL_BONUS_MAX_VALUE)
        ),
        coin_bonus_percent: bonusPercentFromMultiplier(
          b1MultiplierFromCount(row.b1_count)
          + sarLevelMultiplier(row.sar_level, SAR_LEVEL_BONUS_PER_LEVEL_VALUE, SAR_LEVEL_BONUS_MAX_VALUE)
          - 1
        ),
        item_count: publicInventory ? Number(row.item_count) || 0 : null,
        equipped_ball_item_id: publicInventory ? (row.equipped_ball_item_id || 'clash') : 'clash',
        pachinko_drops: showBets ? Number(row.pachinko_drops) || 0 : 0,
        pachinko_wagered: showBets ? Number(row.pachinko_wagered) || 0 : 0,
        pachinko_winnings: showBets ? Number(row.pachinko_winnings) || 0 : 0,
        pachinko_profit: showBets ? Number(row.pachinko_profit) || 0 : 0,
        season_roulette_wagered: showBets ? Number(row.season_roulette_wagered) || 0 : 0,
        season_roulette_winnings: showBets ? Number(row.season_roulette_winnings) || 0 : 0,
        season_mines_wagered: showBets ? Number(row.season_mines_wagered) || 0 : 0,
        season_mines_winnings: showBets ? Number(row.season_mines_winnings) || 0 : 0,
        season_crash_wagered: showBets ? Number(row.season_crash_wagered) || 0 : 0,
        season_crash_winnings: showBets ? Number(row.season_crash_winnings) || 0 : 0,
        bets_wagered: showBets ? Number(row.bets_wagered) || 0 : 0,
        bets_profit: showBets ? Number(row.bets_profit) || 0 : 0,
        pool_8_games: show8Ball ? Number(row.pool_8_games) || 0 : 0,
        pool_8_wins: show8Ball ? Number(row.pool_8_wins) || 0 : 0,
        pool_9_games: show9Ball ? Number(row.pool_9_games) || 0 : 0,
        pool_9_wins: show9Ball ? Number(row.pool_9_wins) || 0 : 0,
        ...(includeAdultConnections ? {
          chaster_sessions: Number(row.chaster_sessions) || 0,
          chaster_active_sessions: Number(row.chaster_active_sessions) || 0,
          chaster_sync_failures: Number(row.chaster_sync_failures) || 0
        } : {}),
        webfishing_last_seen_at: row.webfishing_last_seen_at || null,
        webfishing_in_game: row.webfishing_last_seen_at ? Date.now() - new Date(row.webfishing_last_seen_at).getTime() < 5 * 60 * 1000 : false,
        webfishing_completed: row.webfishing_completed === true || String(row.webfishing_completed) === 'true',
        webfishing_species_discovered: Number(row.webfishing_species_discovered) || 0,
        typing_runs: publicActivity ? Number(row.typing_runs) || 0 : 0,
        typing_ranked_runs: publicActivity ? Number(row.typing_ranked_runs) || 0 : 0,
        typing_best_wpm: publicActivity ? Number(row.typing_best_wpm) || 0 : 0,
        typing_average_accuracy: publicActivity ? Number(row.typing_average_accuracy) || 0 : 0,
        presence,
        show_8ball: show8Ball,
        show_9ball: show9Ball,
        show_bets: showBets,
        public_inventory: publicInventory,
        public_activity: publicActivity,
        season_score: Number(row.season_score) || 0,
        identities: identitiesByAccount.get(row.steam_id) || []
      };
    });
    res.json(setCachedValue(cacheKey, formattedRows, 45 * 1000));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/public/pachinko-leaderboard', async (req, res) => {
  setPublicCache(res, 30);
  if (!dbConnected) return res.json([]);
  const limit = parseLimit(req.query.limit, 20, 100);
  try {
    const result = await pool.query(
      `SELECT s.steam_id, COALESCE(p.username, 'Anonymous') AS username, p.avatar,
              s.pachinko_drops, s.pachinko_wagered, s.pachinko_winnings,
              (s.pachinko_winnings - s.pachinko_wagered) AS profit
       FROM season_arcade_stats s
       JOIN players p ON p.steam_id = s.steam_id
       WHERE s.season_id = 'season-0' AND p.hide_from_leaderboard = false AND p.deleted_at IS NULL
       ORDER BY profit DESC, s.pachinko_winnings DESC, s.pachinko_drops DESC
       LIMIT $1`,
      [limit]
    );
    res.json(result.rows.map(row => ({
      ...row,
      pachinko_wagered: Number(row.pachinko_wagered) || 0,
      pachinko_winnings: Number(row.pachinko_winnings) || 0,
      profit: Number(row.profit) || 0,
      pachinko_drops: Number(row.pachinko_drops) || 0
    })));
  } catch (err) {
    res.status(500).json({ error: 'Pachinko leaderboard unavailable' });
  }
});

app.get('/api/public/profile/username/:username', async (req, res) => {
  setPublicCache(res, 45);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const steamId = await resolvePublicPlayerIdByUsername(req.params.username);
    const suffix = await allowsAdultPublicConnections(req) ? '?adult=true' : '';
    return res.redirect(302, `/api/public/profile/${encodeURIComponent(steamId)}${suffix}`);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || 'Failed to resolve profile' });
  }
});

app.get('/api/public/profile/id/:id', async (req, res) => {
  setPublicCache(res, 45);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const steamId = await resolvePublicPlayerIdByUsername(req.params.id);
    const suffix = await allowsAdultPublicConnections(req) ? '?adult=true' : '';
    return res.redirect(302, `/api/public/profile/${encodeURIComponent(steamId)}${suffix}`);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || 'Failed to resolve profile' });
  }
});

app.get('/api/public/profile/uid/:uid', async (req, res) => {
  setPublicCache(res, 45);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const steamId = await resolvePublicPlayerIdByUid(req.params.uid);
    const suffix = await allowsAdultPublicConnections(req) ? '?adult=true' : '';
    return res.redirect(302, `/api/public/profile/${encodeURIComponent(steamId)}${suffix}`);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || 'Failed to resolve profile' });
  }
});

app.get('/api/public/profile/:steamId', async (req, res) => {
  setPublicCache(res, 45);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const steamId = String(req.params.steamId || '').slice(0, 180);
  if (!isValidPlayerId(steamId)) return res.status(400).json({ error: 'Invalid profile id' });
  const includeAdultConnections = await allowsAdultPublicConnections(req);
  const requesterId = await getUserFromToken(getBearerToken(req)).catch(() => null);
  const isSelfRequest = requesterId === steamId;
  const cacheKey = isSelfRequest ? null : `profile:${steamId}:${includeAdultConnections ? 'adult' : 'sfw'}`;
  const cached = cacheKey ? getCachedValue(cacheKey) : null;
  if (cached) return res.json(cached);

  try {
    let playerResult;
    try {
      playerResult = await pool.query(`
        SELECT steam_id, uid, username, login_username, vanity_slug, balance, avatar, b1_count, b1_last_synced,
               sar_level, sar_level_synced_at, pool_elo, created_at,
               deleted_at, deletion_notice,
               profile_bio, profile_showcase_item, chaotic_integrations
        FROM players
        WHERE steam_id = $1
        LIMIT 1
      `, [steamId]);
    } catch (err) {
      console.warn(`Public profile core fields fallback for ${steamId}: ${err.message}`);
      playerResult = await pool.query(`
        SELECT steam_id, uid, username, balance, avatar, b1_count, b1_last_synced,
               sar_level, sar_level_synced_at, created_at,
               deleted_at, deletion_notice
        FROM players
        WHERE steam_id = $1
        LIMIT 1
      `, [steamId]);
    }
    if (playerResult.rows.length === 0) return res.status(404).json({ error: 'Profile not found' });
    const player = playerResult.rows[0];
    if (player.deleted_at) {
      const payload = {
        player: {
          steam_id: player.steam_id,
          uid: Number(player.uid) || null,
          username: 'Deleted Account',
          login_username: null,
          profile_username: player.uid ? `UID ${player.uid}` : 'Deleted Account',
          vanity_url: '',
          balance: 0,
          avatar: null,
          b1_count: 0,
          b1_bonus_percent: 0,
          b1_last_synced: null,
          sar_level: 0,
          sar_bonus_percent: 0,
          sar_level_synced_at: null,
          coin_bonus_percent: 0,
          pool_elo: 1000,
          joined_at: player.created_at || null,
          deleted_at: player.deleted_at,
          account_deleted: true,
          deletion_notice: player.deletion_notice || 'This UID belongs to a deleted account. Coins/items still inside this account were permanently burned; mints transferred to other users remain with those users.'
        },
        identities: [],
        inventory: [],
        loadout: {},
        stats: {},
        chaoticIntegrations: {},
        privacy: {
          publicProfile: true,
          publicInventory: false,
          publicActivity: false,
          show8Ball: false,
          show9Ball: false,
          showBets: false,
          showBackpack: false
        }
      };
      return res.json(cacheKey ? setCachedValue(cacheKey, payload, 45 * 1000) : payload);
    }

    const optionalRows = async (label, sql, params, fallback = []) => {
      try {
        const result = await pool.query(sql, params);
        return result.rows;
      } catch (err) {
        console.warn(`Public profile ${label} skipped for ${steamId}: ${err.message}`);
        return fallback;
      }
    };

    const linkedSteamId = await getLinkedSteamId(steamId).catch(() => null);
    if (isValidSteamId(linkedSteamId) && rateLimit(`steam-presence:${steamId}`, 45 * 1000, 1)) {
      await refreshSteamGamePresence(steamId, linkedSteamId);
    }

    let [inventoryRows, loadoutRows, statsRows, identityRows, privacyRows, typingRows, presenceRows, externalConnectionRows] = await Promise.all([
      optionalRows('inventory', `
        SELECT instance_id, item_id, quantity, status, source, wear_float, acquisition_float,
               wear_class, repair_count, item_quality, paint_index, paint_seed, acquisition_season, acquired_at, updated_at,
               favorite, nickname, mastery_xp, mastery_level, use_count, last_used_at
        FROM user_inventory
        WHERE steam_id = $1 AND status = 'active' AND quantity > 0
        ORDER BY updated_at DESC
        LIMIT 120
      `, [steamId]),
      optionalRows('loadout', `
        SELECT ball_item_id, trail_item_id, cue_item_id, cue_ball_item_id, felt_item_id, updated_at
        FROM user_loadout
        WHERE steam_id = $1
        LIMIT 1
      `, [steamId]),
      optionalRows('stats', `
        SELECT
          COALESCE((SELECT SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) FROM transactions WHERE steam_id = $1), 0) AS lifetime_credits,
          COALESCE((SELECT SUM(CASE WHEN reason IN ('pachinko_win', 'pachinko_loss') THEN amount ELSE 0 END) FROM transactions WHERE steam_id = $1), 0)
            - COALESCE((SELECT SUM(CASE WHEN reason = 'pachinko_bet' THEN ABS(amount) ELSE 0 END) FROM transactions WHERE steam_id = $1), 0) AS pachinko_profit,
          COALESCE((SELECT SUM(CASE WHEN reason = 'pachinko_bet' THEN ABS(amount) ELSE 0 END) FROM transactions WHERE steam_id = $1), 0) AS pachinko_wagered,
          COALESCE((SELECT SUM(CASE WHEN reason IN ('mines_win', 'crash_win', 'roulette_win', 'pachinko_win', 'pool_win') THEN amount ELSE 0 END) FROM transactions WHERE steam_id = $1), 0) AS arcade_winnings,
          COALESCE((SELECT COUNT(*) FROM pool_matches WHERE steam_id = $1), 0) AS pool_games,
          COALESCE((SELECT SUM(CASE WHEN won THEN 1 ELSE 0 END) FROM pool_matches WHERE steam_id = $1), 0) AS pool_wins,
          COALESCE((SELECT COUNT(*) FROM pool_matches WHERE steam_id = $1 AND mode ILIKE '8%'), 0) AS pool_8_games,
          COALESCE((SELECT SUM(CASE WHEN won THEN 1 ELSE 0 END) FROM pool_matches WHERE steam_id = $1 AND mode ILIKE '8%'), 0) AS pool_8_wins,
          COALESCE((SELECT COUNT(*) FROM pool_matches WHERE steam_id = $1 AND mode ILIKE '9%'), 0) AS pool_9_games,
          COALESCE((SELECT SUM(CASE WHEN won THEN 1 ELSE 0 END) FROM pool_matches WHERE steam_id = $1 AND mode ILIKE '9%'), 0) AS pool_9_wins,
          COALESCE((SELECT pachinko_drops FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_pachinko_drops,
          COALESCE((SELECT pachinko_wagered FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_pachinko_wagered,
          COALESCE((SELECT pachinko_winnings FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_pachinko_winnings,
          COALESCE((SELECT roulette_bets FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_roulette_bets,
          COALESCE((SELECT roulette_wagered FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_roulette_wagered,
          COALESCE((SELECT roulette_winnings FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_roulette_winnings,
          COALESCE((SELECT mines_games FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_mines_games,
          COALESCE((SELECT mines_wagered FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_mines_wagered,
          COALESCE((SELECT mines_winnings FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_mines_winnings,
          COALESCE((SELECT crash_games FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_crash_games,
          COALESCE((SELECT crash_wagered FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_crash_wagered,
          COALESCE((SELECT crash_winnings FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_crash_winnings,
          COALESCE((SELECT trade_ups FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_trade_ups,
          COALESCE((SELECT promo_redemptions FROM season_arcade_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS season_promo_redemptions,
          COALESCE((SELECT fish_caught FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS webfishing_fish_caught,
          COALESCE((SELECT fish_sold FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS webfishing_fish_sold,
          COALESCE((SELECT total_sales FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS webfishing_total_sales,
          COALESCE((SELECT shop_purchases FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS webfishing_shop_purchases,
          COALESCE((SELECT shop_spent FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS webfishing_shop_spent,
          COALESCE((SELECT quests_completed FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS webfishing_quests_completed,
          COALESCE((SELECT species_discovered FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS webfishing_species_discovered,
          COALESCE((SELECT titles_unlocked FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS webfishing_titles_unlocked,
          COALESCE((SELECT cosmetics_owned FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1), 0) AS webfishing_cosmetics_owned,
          COALESCE((SELECT completed FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1), false) AS webfishing_completed,
          (SELECT last_seen_at FROM webfishing_season_stats WHERE season_id = 'season-0' AND steam_id = $1) AS webfishing_last_seen_at
        FROM players p
        WHERE p.steam_id = $1
      `, [steamId], [{
        lifetime_credits: 0,
        pachinko_profit: 0,
        pachinko_wagered: 0,
        arcade_winnings: 0,
        idler_clicks: 0,
        idler_prestige: 0,
        idler_mastery: 0,
        pool_games: 0,
        pool_wins: 0,
        pool_8_games: 0,
        pool_8_wins: 0,
        pool_9_games: 0,
        pool_9_wins: 0
      }]),
      optionalRows('identities', `
        SELECT provider, provider_user_id, username, avatar, display_on_profile, metadata, linked_at, last_login_at
        FROM auth_identities
        WHERE account_id = $1
          AND provider <> 'local'
          AND (display_on_profile = true OR provider = 'google')
        ORDER BY provider = 'steam' DESC, provider ASC, last_login_at DESC
      `, [steamId]),
      optionalRows('settings', `
        SELECT settings
        FROM user_settings
        WHERE steam_id = $1
        LIMIT 1
      `, [steamId]),
      optionalRows('typing stats', `
        SELECT
          COUNT(*)::integer AS typing_runs,
          COUNT(*) FILTER (WHERE ranked = true)::integer AS typing_ranked_runs,
          COALESCE(MAX(wpm) FILTER (WHERE ranked = true), 0)::numeric AS typing_best_wpm,
          COALESCE(AVG(accuracy) FILTER (WHERE ranked = true), 0)::numeric AS typing_average_accuracy,
          COALESCE(SUM(reward), 0)::numeric AS typing_lifetime_reward,
          MAX(created_at) AS typing_last_run_at
        FROM arcade_typing_results
        WHERE steam_id = $1
      `, [steamId], [{
        typing_runs: 0,
        typing_ranked_runs: 0,
        typing_best_wpm: 0,
        typing_average_accuracy: 0,
        typing_lifetime_reward: 0,
        typing_last_run_at: null
      }]),
      optionalRows('presence', `
        SELECT presence.*,
               CASE
                 WHEN presence.game_earnings_enabled = true AND presence.game_started_at IS NOT NULL
                   THEN COALESCE((
                     SELECT SUM(t.amount)
                     FROM transactions t
                     WHERE t.steam_id = presence.account_id
                       AND t.created_at >= presence.game_started_at
                   ), 0)
                 ELSE NULL
               END AS game_session_coin_delta
        FROM user_presence presence
        WHERE presence.account_id = $1
        LIMIT 1
      `, [steamId]),
      optionalRows('API connections', `
        SELECT provider, username, base_url, credential_cipher, settings, display_on_profile,
               sync_status, last_verified_at, last_sync_error, metadata, updated_at
        FROM external_api_connections
        WHERE account_id = $1 AND display_on_profile = true
        ORDER BY provider ASC
      `, [steamId])
    ]);
    const profileSettings = privacyRows[0]?.settings && typeof privacyRows[0].settings === 'object' ? privacyRows[0].settings : {};
    const privacy = {
      publicProfile: profileSettings.publicProfile !== false,
      publicInventory: profileSettings.publicInventory !== false && profileSettings.showBackpack !== false,
      publicActivity: profileSettings.publicActivity !== false,
      show8Ball: profileSettings.show8Ball !== false,
      show9Ball: profileSettings.show9Ball !== false,
      showBets: profileSettings.showBets !== false,
      showBackpack: profileSettings.showBackpack !== false
    };
    if (!privacy.publicProfile && !isSelfRequest) {
      return res.status(403).json({ error: 'This profile is private' });
    }
    if (!privacy.publicInventory && !isSelfRequest) {
      inventoryRows = [];
      loadoutRows = [];
    }
    if (!privacy.publicActivity && !isSelfRequest) {
      statsRows = [{}];
      typingRows = [{}];
      presenceRows = [];
    }

    let identityPayloads = identityRows
      .filter(row => includeAdultConnections || !ADULT_AUTH_PROVIDER_NAMES.has(row.provider))
      .flatMap(publicIdentityPayloads);
    if (includeAdultConnections) {
      const adultByAccount = await loadPublicAdultConnectionsByAccountIds([steamId]);
      identityPayloads = identityPayloads.concat(adultByAccount.get(steamId) || []);
    }

    const statsPayload = { ...(statsRows[0] || {}), ...(typingRows[0] || {}) };
    statsPayload.webfishing_in_game = statsPayload.webfishing_last_seen_at
      ? Date.now() - new Date(statsPayload.webfishing_last_seen_at).getTime() < 5 * 60 * 1000
      : false;
    const playerB1Count = parseInt(player.b1_count, 10) || 0;
    const playerSarLevel = Math.max(0, parseInt(player.sar_level, 10) || 0);
    const playerSarMultiplier = sarLevelMultiplier(
      playerSarLevel,
      SAR_LEVEL_BONUS_PER_LEVEL_VALUE,
      SAR_LEVEL_BONUS_MAX_VALUE
    );
    const seasonPachinkoDrops = Number(statsPayload.season_pachinko_drops) || 0;
    const seasonPachinkoWagered = Number(statsPayload.season_pachinko_wagered) || 0;
    const seasonPachinkoWinnings = Number(statsPayload.season_pachinko_winnings) || 0;
    const betsWagered = seasonPachinkoWagered
      + (Number(statsPayload.season_roulette_wagered) || 0)
      + (Number(statsPayload.season_mines_wagered) || 0)
      + (Number(statsPayload.season_crash_wagered) || 0);
    const betsWinnings = seasonPachinkoWinnings
      + (Number(statsPayload.season_roulette_winnings) || 0)
      + (Number(statsPayload.season_mines_winnings) || 0)
      + (Number(statsPayload.season_crash_winnings) || 0);
    statsPayload.pachinko_drops = seasonPachinkoDrops;
    statsPayload.pachinko_wagered = seasonPachinkoWagered;
    statsPayload.pachinko_winnings = seasonPachinkoWinnings;
    statsPayload.pachinko_profit = Number((seasonPachinkoWinnings - seasonPachinkoWagered).toFixed(3));
    statsPayload.bets_wagered = Number(betsWagered.toFixed(3));
    statsPayload.bets_profit = Number((betsWinnings - betsWagered).toFixed(3));
    statsPayload.typing_runs = Math.max(0, Number(statsPayload.typing_runs) || 0);
    statsPayload.typing_ranked_runs = Math.max(0, Number(statsPayload.typing_ranked_runs) || 0);
    statsPayload.typing_best_wpm = Math.max(0, Number(statsPayload.typing_best_wpm) || 0);
    statsPayload.typing_average_accuracy = Math.max(0, Number(statsPayload.typing_average_accuracy) || 0);
    statsPayload.typing_lifetime_reward = Math.max(0, Number(statsPayload.typing_lifetime_reward) || 0);
    statsPayload.typing_last_run_at = statsPayload.typing_last_run_at || null;
    if (!isSelfRequest && !privacy.show8Ball) {
      statsPayload.pool_8_games = 0;
      statsPayload.pool_8_wins = 0;
    }
    if (!isSelfRequest && !privacy.show9Ball) {
      statsPayload.pool_9_games = 0;
      statsPayload.pool_9_wins = 0;
    }
    if (!isSelfRequest && !privacy.showBets) {
      [
        'pachinko_drops', 'pachinko_wagered', 'pachinko_winnings', 'pachinko_profit',
        'season_pachinko_drops', 'season_pachinko_wagered', 'season_pachinko_winnings',
        'season_roulette_bets', 'season_roulette_wagered', 'season_roulette_winnings',
        'season_mines_games', 'season_mines_wagered', 'season_mines_winnings',
        'season_crash_games', 'season_crash_wagered', 'season_crash_winnings',
        'bets_wagered', 'bets_profit'
      ].forEach(key => { statsPayload[key] = 0; });
    }

    const presencePayload = publicPresencePayload(presenceRows[0], { includePrivate: isSelfRequest });
    if (!presencePayload.game && statsPayload.webfishing_in_game) {
      presencePayload.game = {
        provider: 'steam',
        id: WEBFISHING_STEAM_APP_ID_VALUE,
        name: 'WEBFISHING',
        url: `https://store.steampowered.com/app/${WEBFISHING_STEAM_APP_ID_VALUE}/`,
        iconUrl: steamGameIconUrl(WEBFISHING_STEAM_APP_ID_VALUE),
        startedAt: statsPayload.webfishing_last_seen_at,
        elapsedSeconds: Math.max(0, Math.floor((Date.now() - new Date(statsPayload.webfishing_last_seen_at).getTime()) / 1000)),
        canEarnCoins: false,
        sessionCoinDelta: null,
        isPlaying: true,
        updatedAt: statsPayload.webfishing_last_seen_at
      };
    }

    const payload = {
      player: {
        steam_id: player.steam_id,
        uid: Number(player.uid) || null,
        username: player.username || 'Anonymous',
        login_username: player.login_username || null,
        profile_username: player.vanity_slug || player.login_username || player.username || 'Anonymous',
        vanity_url: player.vanity_slug || '',
        balance: parseFloat(player.balance) || 0,
        avatar: player.avatar || null,
        b1_count: playerB1Count,
        b1_bonus_percent: b1BonusPercentFromMultiplier(b1MultiplierFromCount(playerB1Count)),
        b1_last_synced: player.b1_last_synced || null,
        sar_level: playerSarLevel,
        sar_bonus_percent: bonusPercentFromMultiplier(playerSarMultiplier),
        sar_level_synced_at: player.sar_level_synced_at || null,
        coin_bonus_percent: bonusPercentFromMultiplier(
          b1MultiplierFromCount(playerB1Count) + playerSarMultiplier - 1
        ),
        pool_elo: parseInt(player.pool_elo, 10) || 1000,
        joined_at: player.created_at || null,
        profile_bio: player.profile_bio || '',
        profile_showcase_item: player.profile_showcase_item || null,
        profile_website: sanitizeProfileUrl(profileSettings.profileWebsite),
        profile_guns: sanitizeGunsLolUrl(profileSettings.profileGuns),
        profile_name_color: sanitizeProfileNameColor(profileSettings.profileNameColor),
        profile_name_font: sanitizeProfileNameFont(profileSettings.profileNameFont),
        avatar_shape: profileSettings.avatarShape === 'square' ? 'square' : 'circle'
      },
      identities: identityPayloads,
      inventory: inventoryRows,
      loadout: loadoutRows[0] || {
        ball_item_id: 'clash',
        trail_item_id: 'none',
        cue_item_id: 'defaultCue',
        cue_ball_item_id: 'defaultCueBall',
        felt_item_id: 'greenFelt'
      },
      stats: statsPayload,
      presence: presencePayload,
      chaoticIntegrations: (privacy.publicActivity || isSelfRequest)
        ? sanitizeChaoticIntegrations(player.chaotic_integrations)
        : {},
      apiConnections: externalConnectionRows.map(row => publicExternalConnectionRow(row, { includePrivate: false })).filter(Boolean),
      privacy
    };
    res.json(cacheKey ? setCachedValue(cacheKey, payload, 45 * 1000) : payload);
  } catch (err) {
    console.error('Public profile failed:', err.message);
    res.status(500).json({ error: 'Failed to load profile' });
  }
});

app.get('/api/public/weekly-leaderboard', async (req, res) => {
  setPublicCache(res, 120);
  if (!dbConnected) return res.json([]);
  const limit = parseLimit(req.query.limit, 50, 100);
  try {
    const result = await pool.query(`
      SELECT wl.rank, wl.prize, wl.balance_snapshot, wl.week_start, p.steam_id, p.username, p.avatar
      FROM weekly_leaderboard wl
      JOIN players p ON p.steam_id = wl.steam_id
      WHERE wl.week_start = (SELECT MAX(week_start) FROM weekly_leaderboard)
        AND p.hide_from_leaderboard = false
        AND p.deleted_at IS NULL
      ORDER BY wl.rank ASC
      LIMIT $1
    `, [limit]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch weekly leaderboard' });
  }
});

app.get('/api/public/global-stats', async (req, res) => {
  setPublicCache(res, 60);
  if (!dbConnected) return res.json({ total_coins: 0, total_b1: 0, total_items_minted: 0, total_donations: 0, total_lottery: 0, total_users: 0 });
  const cached = getCachedValue('global-stats');
  if (cached) return res.json(cached);
  try {
    const result = await pool.query(`
      SELECT
        COALESCE((SELECT SUM(balance) FROM players WHERE hide_from_leaderboard = false AND deleted_at IS NULL), 0) AS total_coins,
        COALESCE((SELECT SUM(b1_count) FROM players WHERE hide_from_leaderboard = false AND deleted_at IS NULL), 0) AS total_b1,
        COALESCE((SELECT SUM(quantity) FROM user_inventory WHERE item_id = ANY($1::text[])), 0) AS total_items_minted,
        COALESCE((
          SELECT SUM(ABS(amount))
          FROM transactions
          WHERE amount <> 0
            AND (reason ILIKE '%donation%' OR reason ILIKE '%donate%' OR reason ILIKE '%tip%')
        ), 0) AS total_donations,
        COALESCE((
          SELECT jackpot
          FROM lottery_draws
          WHERE status = 'active' AND (draw_date IS NULL OR draw_date > NOW())
          ORDER BY draw_date ASC NULLS LAST, id ASC
          LIMIT 1
        ), 0) AS total_lottery,
        COALESCE((SELECT COUNT(*) FROM players), 0) AS total_users
    `, [ECONOMY_INVENTORY_ITEM_IDS]);
    res.json(setCachedValue('global-stats', {
      total_coins: parseFloat(result.rows[0].total_coins) || 0,
      total_b1: parseInt(result.rows[0].total_b1) || 0,
      total_items_minted: parseInt(result.rows[0].total_items_minted, 10) || 0,
      total_donations: parseFloat(result.rows[0].total_donations) || 0,
      total_lottery: parseFloat(result.rows[0].total_lottery) || 0,
      total_users: parseInt(result.rows[0].total_users, 10) || 0
    }, 60 * 1000));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/public/b1count/:steamId', async (req, res) => {
  const steamId = req.params.steamId;
  if (!isValidSteamId(steamId)) return res.status(400).json({ error: 'Invalid steamId' });
  setNoStore(res);

  const forceRefresh = req.query.refresh === 'true';

  try {
    if (!forceRefresh && dbConnected) {
      const cachedResult = await pool.query(
        `SELECT b1_count, synced_at AS b1_last_synced, true AS from_inventory_cache
         FROM b1_inventory_cache
         WHERE steam_inventory_id = $1
         UNION ALL
         SELECT b1_count, b1_last_synced, false AS from_inventory_cache
         FROM players
         WHERE steam_id = $1
            OR steam_id IN (
              SELECT account_id
              FROM auth_identities
              WHERE provider = 'steam' AND provider_user_id = $1
            )
         ORDER BY from_inventory_cache DESC, b1_last_synced DESC NULLS LAST
         LIMIT 1`,
        [steamId]
      );
      const now = new Date();
      const cacheAge = cachedResult.rows[0]?.b1_last_synced
        ? now - new Date(cachedResult.rows[0].b1_last_synced)
        : Infinity;
      if (cachedResult.rows.length > 0 && cacheAge < 4 * 60 * 60 * 1000) {
        return res.json({
          count: parseInt(cachedResult.rows[0].b1_count) || 0,
          steamId: steamId,
          syncedAt: cachedResult.rows[0].b1_last_synced || null,
          cached: true
        });
      }
    }

    const count = await countB1Emote(steamId);

    if (dbConnected) {
      const accountId = await getAccountIdForSteamInventory(steamId);
      await persistB1CountForSteamInventory(accountId, steamId, count);
    }

    res.json({ count: count, steamId: steamId, cached: false });
  } catch (err) {
    if (dbConnected) {
      const cached = await pool.query(
        `SELECT b1_count, synced_at AS b1_last_synced
         FROM b1_inventory_cache
         WHERE steam_inventory_id = $1 OR account_id = $1
         UNION ALL
         SELECT b1_count, b1_last_synced
         FROM players
         WHERE steam_id = $1
            OR steam_id IN (
              SELECT account_id
              FROM auth_identities
              WHERE provider = 'steam' AND provider_user_id = $1
            )
         ORDER BY b1_last_synced DESC NULLS LAST
         LIMIT 1`,
        [steamId]
      );
      return res.json({ count: parseInt(cached.rows[0]?.b1_count) || 0, steamId: steamId, cached: true });
    }
    res.status(200).json({ count: 0, steamId: steamId, error: err.message });
  }
});

app.get('/api/public/player-emotes/:steamId', async (req, res) => {
  const steamId = req.params.steamId;
  if (!isValidSteamId(steamId)) return res.status(400).json({ error: 'Invalid steamId' });
  const forceRefresh = req.query.refresh === 'true';
  if (forceRefresh) setNoStore(res);
  else setPublicCache(res, 300);
  let accountId = steamId;

  try {
    if (dbConnected) accountId = await getAccountIdForSteamInventory(steamId);
    if (!forceRefresh && dbConnected) {
      const cachedResult = await pool.query(
        'SELECT b1_last_synced FROM players WHERE steam_id = $1',
        [accountId]
      );
      const now = new Date();
      const cacheAge = cachedResult.rows[0]?.b1_last_synced
        ? now - new Date(cachedResult.rows[0].b1_last_synced)
        : Infinity;
      
      if (cachedResult.rows.length > 0 && cacheAge < 24 * 60 * 60 * 1000) {
        const emotesResult = await pool.query(
          'SELECT emote_name, count, icon_url, market_hash_name FROM player_emotes WHERE steam_id = $1 ORDER BY emote_name ASC',
          [accountId]
        );
        
        if (emotesResult.rows.length > 0) {
          return res.json({
            steamId: steamId,
            emotes: emotesResult.rows.map(publicSteamEmotePayload).filter(Boolean),
            cached: true
          });
        }
      }
    }

    if (dbConnected) {
      const syncResult = await refreshAllEmotes(accountId, steamId);
      const emotes = await loadChatEmoteRows(accountId);
      return res.json({
        steamId: steamId,
        emotes,
        cached: !!syncResult?.retainedCache,
        ownedCount: emotes.length,
        syncError: syncResult ? null : 'Steam inventory sync failed or returned no data.'
      });
    }

    const detailedEmotes = await getDetailedSteamEmotesFromInventory(steamId);
    const emotesArray = Array.from(detailedEmotes.values()).map(emote => ({
      emote_name: emote.emote_name,
      count: emote.count,
      icon_url: emote.icon_url || '',
      market_hash_name: emote.market_hash_name || ''
    }));
    
    emotesArray.sort((a, b) => String(a.emote_name || '').localeCompare(String(b.emote_name || ''), undefined, { sensitivity: 'base' }));

    res.json({
      steamId: steamId,
      emotes: emotesArray.map(publicSteamEmotePayload).filter(Boolean),
      cached: false
    });
  } catch (err) {
    if (dbConnected) {
      const emotesResult = await pool.query(
        'SELECT emote_name, count, icon_url, market_hash_name FROM player_emotes WHERE steam_id = $1 ORDER BY emote_name ASC',
        [accountId]
      );
      if (emotesResult.rows.length > 0) {
        return res.json({
          steamId: steamId,
          emotes: emotesResult.rows.map(publicSteamEmotePayload).filter(Boolean),
          cached: true,
          error: err.message
        });
      }
    }
    res.status(500).json({ error: err.message, steamId: steamId, emotes: [] });
  }
});

app.get('/api/public/top-emotes', async (req, res) => {
  setPublicCache(res, 120);
  if (!dbConnected) return res.json([]);
  const limit = parseLimit(req.query.limit, 20, 100);
  const cacheKey = `top-emotes:${limit}`;
  const cached = getCachedValue(cacheKey);
  if (cached) return res.json(cached);
  
  try {
    const result = await pool.query(`
      SELECT emote_name, SUM(count) as total_count, COUNT(DISTINCT steam_id) as owners
      FROM player_emotes
      GROUP BY emote_name
      ORDER BY total_count DESC
      LIMIT $1
    `, [limit]);
    
    res.json(setCachedValue(cacheKey, result.rows, 120 * 1000));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/chat/history', async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const limit = parseLimit(req.query.limit, CHAT_HISTORY_LIMIT, CHAT_HISTORY_LIMIT);
    const token = getBearerToken(req);
    const viewerId = token ? await getUserFromToken(token, req).catch(() => null) : null;
    const thread = chatThreadFromInput(req.query, viewerId);
    if (thread.isDm && !viewerId) return res.status(401).json({ error: 'Sign in to view DMs' });
    if (thread.channel === CHAT_NSFW_CHANNEL && !(await requestHasAdultAccess(req, viewerId, pool, token))) return res.status(403).json({ error: 'Fresh 18+ session verification is required for #nsfw' });
    const messages = await loadChatMessages(limit, req.query.before, pool, viewerId, thread);
    res.json({ messages });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Chat history unavailable' });
  }
});

app.get('/api/chat/emotes', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const [available, syncResult] = await Promise.all([
      loadAvailableChatEmotes(req.steamId),
      pool.query(
        `SELECT b1_sync_status, b1_last_synced
         FROM players
         WHERE steam_id = $1
         LIMIT 1`,
        [req.steamId]
      )
    ]);
    const syncStatus = syncResult.rows[0]?.b1_sync_status || 'pending';
    const lastSyncedAt = syncResult.rows[0]?.b1_last_synced || null;
    const steamSyncError = available.steamLinked && syncStatus === 'error'
      ? 'Steam inventory refresh failed. Make the Steam inventory public, then sign out and back in with Steam.'
      : '';
    const ownedCount = available.steamOwnedCount + available.twitch.ownedCount + available.kick.ownedCount;
    res.json({
      emotes: available.emotes,
      steamId: available.steamInventoryId,
      cached: true,
      ownedCount,
      availableCount: available.emotes.length,
      syncStatus,
      lastSyncedAt,
      needsSteam: !available.steamLinked,
      syncError: steamSyncError || null,
      emoteProviders: chatEmoteProviderSummary({
        steamLinked: available.steamLinked,
        steamOwnedCount: available.steamOwnedCount,
        steamAvailableCount: available.steamAvailableCount,
        syncError: steamSyncError,
        twitch: available.twitch,
        kick: available.kick
      })
    });
  } catch (err) {
    console.error('Chat emote entitlement load failed:', err.message || err);
    res.json({
      emotes: [],
      cached: true,
      ownedCount: 0,
      availableCount: 0,
      error: err.message || 'Connected emotes are unavailable',
      emoteProviders: chatEmoteProviderSummary({
        steamLinked: false,
        syncError: err.message || 'Connected emotes are unavailable'
      })
    });
  }
});

app.get('/api/chat/resolve-user', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const query = String(req.query.q || req.query.username || req.query.steamId || '').trim();
    const steamId = isValidPlayerId(query) ? query : await resolvePublicPlayerIdByUsername(query);
    if (steamId === req.steamId) return res.status(400).json({ error: 'Choose another user' });
    const result = await pool.query(
      `SELECT steam_id, username, login_username, vanity_slug, avatar, uid
       FROM players
       WHERE steam_id = $1
       LIMIT 1`,
      [steamId]
    );
    const player = result.rows[0];
    if (!player) return res.status(404).json({ error: 'User not found' });
    res.json({
      user: {
        steamId: player.steam_id,
        username: player.username || player.login_username || 'Steam User',
        profileUsername: player.vanity_slug || player.login_username || player.username || 'Steam User',
        avatar: player.avatar || null,
        uid: player.uid || null
      }
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'User lookup failed' });
  }
});

app.get('/api/chat/gifs/search', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`chat:gifs:${req.steamId}`, 3000, 8)) return res.status(429).json({ error: 'Slow down a little.' });
  try {
    const result = await searchChatGifs(req.query.q);
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err.message || 'GIF search unavailable', gifs: [] });
  }
});

app.post('/api/chat/message', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  if (!rateLimit(`chat:send:${req.steamId}`, 5000, 5)) return res.status(429).json({ error: 'Slow down a little.' });
  try {
    const adultAccess = await requestHasAdultAccess(req, req.steamId, pool, req.token);
    const message = await insertChatMessage(req.steamId, req.body?.body, pool, {
      channel: req.body?.channel,
      recipientSteamId: req.body?.recipientSteamId || req.body?.recipient_steam_id,
      gifUrl: req.body?.gifUrl || req.body?.gif_url,
      adultAccess
    });
    broadcastChatForMessage('chat_message', message);
    res.json({ message });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Message failed' });
  }
});

app.patch('/api/chat/message/:id', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  if (!rateLimit(`chat:edit:${req.steamId}`, 5000, 8)) return res.status(429).json({ error: 'Slow down a little.' });
  try {
    const messageId = Number(req.params.id);
    if (!Number.isFinite(messageId) || messageId <= 0) return res.status(400).json({ error: 'Invalid message id' });
    const adultAccess = await requestHasAdultAccess(req, req.steamId, pool, req.token);
    const message = await updateChatMessage(req.steamId, messageId, req.body?.body, pool, { gifUrl: req.body?.gifUrl || req.body?.gif_url, adultAccess });
    broadcastChatForMessage('chat_message_update', message);
    res.json({ message });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Message edit failed' });
  }
});

app.delete('/api/chat/message/:id', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  if (!rateLimit(`chat:delete:${req.steamId}`, 5000, 8)) return res.status(429).json({ error: 'Slow down a little.' });
  try {
    const messageId = Number(req.params.id);
    if (!Number.isFinite(messageId) || messageId <= 0) return res.status(400).json({ error: 'Invalid message id' });
    const adultAccess = await requestHasAdultAccess(req, req.steamId, pool, req.token);
    const deletedMessage = await deleteChatMessage(req.steamId, messageId, pool, { adultAccess });
    broadcastChatDelete(deletedMessage);
    res.json({ id: deletedMessage.id });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Message delete failed' });
  }
});

app.post('/api/chat/message/:id/reaction', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  if (!rateLimit(`chat:react:${req.steamId}`, 2500, 12)) return res.status(429).json({ error: 'Slow down a little.' });
  try {
    const messageId = Number(req.params.id);
    if (!Number.isFinite(messageId) || messageId <= 0) return res.status(400).json({ error: 'Invalid message id' });
    const adultAccess = await requestHasAdultAccess(req, req.steamId, pool, req.token);
    const result = await toggleChatReaction(req.steamId, messageId, req.body?.emote || req.body?.name, pool, { adultAccess });
    broadcastChatForMessage('chat_message_update', result.message);
    res.json(result);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Reaction failed' });
  }
});

app.post('/api/chat/moderation/message/:id/hide', requireUser, requireChatModerator, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const messageId = Number(req.params.id);
    if (!Number.isFinite(messageId) || messageId <= 0) return res.status(400).json({ error: 'Invalid message id' });
    const result = await pool.query(
      `UPDATE chat_messages
       SET moderation_status = 'hidden',
           moderation_reason = $2,
           moderated_by = $3,
           moderated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, steam_id, channel, recipient_steam_id`,
      [messageId, String(req.body?.reason || 'moderated').slice(0, 160), req.steamId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Message not found' });
    broadcastChatDelete({
      id: Number(result.rows[0].id),
      steamId: String(result.rows[0].steam_id || ''),
      channel: result.rows[0].recipient_steam_id ? 'dm' : normalizeChatChannel(result.rows[0].channel),
      recipientSteamId: String(result.rows[0].recipient_steam_id || '')
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Could not moderate message' });
  }
});

app.post('/api/chat/moderation/ban', requireUser, requireChatModerator, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  if (!(await isChatModerator(req.steamId, 'can_ban'))) return res.status(403).json({ error: 'Chat ban permission required' });
  try {
    const steamId = String(req.body?.steamId || req.body?.steam_id || '').trim();
    if (!isValidPlayerId(steamId) || steamId === req.steamId) return res.status(400).json({ error: 'Invalid user' });
    const hours = Math.max(0, Math.min(24 * 365, Number(req.body?.hours) || 0));
    const reason = String(req.body?.reason || 'chat moderation').slice(0, 160);
    await pool.query(
      `INSERT INTO chat_bans (steam_id, banned_by, reason, expires_at, created_at)
       VALUES ($1, $2, $3, CASE WHEN $4::numeric > 0 THEN NOW() + ($4::numeric * INTERVAL '1 hour') ELSE NULL END, NOW())
       ON CONFLICT (steam_id) DO UPDATE
         SET banned_by = EXCLUDED.banned_by,
             reason = EXCLUDED.reason,
             expires_at = EXCLUDED.expires_at,
             created_at = NOW()`,
      [steamId, req.steamId, reason, hours]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Could not ban user' });
  }
});

app.post('/api/game/deduct-coins', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`deduct:${req.steamId}`, 1000, 10)) {
    return res.status(429).json({ error: 'Too many requests' });
  }
  const steamId = req.steamId;
  
  const reason = String(req.body.reason || 'game_bet').slice(0, 80);
  if (reason === 'mines_bet') return res.status(410).json({ error: 'Mines is paused for Season 0.' });
  if (reason === 'pool_wager_entry') return res.status(410).json({ error: 'Pool wagers are paused for Season 0.' });
  const gameBet = ['pachinko_bet', 'roulette_bet', 'crash_bet', 'pool_bot_easy', 'pool_bot_normal', 'pool_bot_hard', 'game_bet'].includes(reason);
  let amount;
  try {
    amount = requestedCoinAmount(req.body.amount, { maximum: gameBet ? GAME_MAX_BET : 1000000, label: gameBet ? 'Bet' : 'Amount' });
    poolSessionSpecFromSpend(reason, amount);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid amount' });
  }
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    if (gameBet) ensureWagerAllowed(currentBalance, amount);
    else ensureBalanceReserve(currentBalance, amount);
    const newBalance = currentBalance - amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, -amount, reason]);
    const poolSession = await createArcadePoolSession(client, steamId, poolSessionSpecFromSpend(reason, amount));
    if (['pachinko_bet', 'roulette_bet', 'crash_bet'].includes(reason)) {
      await addLotteryContribution(client, amount, reason, steamId);
    }
    if (reason === 'crash_bet') {
      await applyEquippedWear(client, steamId, ['felt'], 0.0015);
      await incrementSeasonStats(client, steamId, { crash_games: 1, crash_wagered: amount });
    }
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    clearPublicProfileCache(steamId);
    res.json({
      success: true,
      new_balance: newBalance,
      pool_session_id: poolSession?.id || null,
      pool_reward: poolSession ? Number(poolSession.reward) || 0 : null,
      pool_stake: poolSession ? Number(poolSession.stake) || 0 : null
    });
  } catch (err) {
    await client.query('ROLLBACK');
    if (/Insufficient balance|Balance cannot|balance is negative/.test(err.message)) return res.status(400).json({ error: err.message });
    logEndpointError(req, err, 'Coin deduction failed');
    res.status(500).json({ error: 'Failed to deduct coins' });
  } finally {
    client.release();
  }
});

app.post('/api/game/pachinko-score', async (req, res) => {
  setNoStore(res);
  res.status(410).json({ error: 'Pachinko payouts are server-settled.' });
});

app.post('/api/game/send', requireUser, async (req, res) => {
  setNoStore(res);
  const senderSteamId = req.steamId;

  const recipientUid = req.body?.recipientUid ?? req.body?.recipient_uid ?? null;
  const recipientInput = String(req.body.username || req.body.recipientUsername || req.body.recipientSteamId || '').trim();
  let amount;
  try {
    amount = requestedCoinAmount(req.body.amount, { label: 'Send amount' });
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid username or amount' });
  }
  if (!recipientUid && !recipientInput) return res.status(400).json({ error: 'Invalid username or amount' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const recipientSteamId = recipientUid
      ? await resolvePublicPlayerIdByUid(recipientUid, client)
      : isValidPlayerId(recipientInput)
        ? recipientInput
        : await resolvePublicPlayerIdByUsername(recipientInput, client);
    if (recipientSteamId === senderSteamId) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Cannot send coins to yourself' });
    }
    
    const sender = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [senderSteamId]);
    if (sender.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [senderSteamId]);
      sender.rows.push({ balance: 0 });
    }
    
    ensureBalanceReserve(sender.rows[0].balance, amount);
    const senderNewBalance = parseFloat(sender.rows[0].balance) - amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [senderNewBalance, senderSteamId]);
    
    const recipient = await client.query('SELECT balance, uid, username, login_username FROM players WHERE steam_id = $1 AND deleted_at IS NULL FOR UPDATE', [recipientSteamId]);
    if (recipient.rows.length === 0) throw new Error('Recipient not found');
    const recipientNewBalance = parseFloat(recipient.rows[0].balance) + amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [recipientNewBalance, recipientSteamId]);
    
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [senderSteamId, -amount, 'user_transfer']);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [recipientSteamId, amount, 'user_transfer']);
    
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({
      success: true,
      new_balance: senderNewBalance,
      recipient: {
        uid: Number(recipient.rows[0].uid),
        username: recipient.rows[0].username || recipient.rows[0].login_username || `UID ${recipient.rows[0].uid}`
      }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    if (/Insufficient balance|Balance cannot/.test(err.message)) return res.status(400).json({ error: err.message });
    if (err.message === 'Recipient not found') return res.status(404).json({ error: 'Recipient must have signed in at least once' });
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    logEndpointError(req, err, 'Coin transfer failed');
    res.status(500).json({ error: 'Failed to send coins' });
  } finally {
    client.release();
  }
});

app.get('/api/game/daily-spin', requireUser, async (req, res) => {
  const steamId = req.steamId;
  try {
    const slot = reginaSlotInfo('day');
    const spinRecord = await pool.query(
      'SELECT last_spin, streak FROM daily_spins WHERE steam_id = $1 AND spin_type = $2',
      [steamId, 'day']
    );
    const lastSpin = spinRecord.rows[0]?.last_spin ? new Date(spinRecord.rows[0].last_spin) : null;
    const canSpin = slot.allowed && (!lastSpin || lastSpin < slot.slotStart);
    res.json({ canSpin, lastSpin, nextSpinAt: canSpin ? null : slot.nextStart.toISOString(), streak: spinRecord.rows[0]?.streak || 0 });
  } catch (err) {
    logEndpointError(req, err, 'Daily spin status failed');
    res.status(500).json({ error: 'Failed to check spin status' });
  }
});

async function processSpin(req, res, spinType) {
  if (!rateLimit(`${spinType}-spin:${req.steamId}`, 10000, 6)) {
    return res.status(429).json({ error: 'Spin requests are cooling down. Please wait a moment.' });
  }
  const steamId = req.steamId;
  const slot = reginaSlotInfo(spinType);
  if (!slot.allowed) return res.status(403).json({ error: `${spinType === 'day' ? 'Daily' : 'Nightly'} spin is not open right now.`, canSpin: false, nextSpinAt: slot.nextStart.toISOString() });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const spinRecord = await client.query(
      'SELECT last_spin, spin_count, total_won, streak FROM daily_spins WHERE steam_id = $1 AND spin_type = $2 FOR UPDATE',
      [steamId, spinType]
    );
    
    const now = new Date();
    const lastSpin = spinRecord.rows[0]?.last_spin ? new Date(spinRecord.rows[0].last_spin) : null;
    const canSpin = !lastSpin || lastSpin < slot.slotStart;
    
    if (!canSpin) {
      await client.query('ROLLBACK');
      return res.status(429).json({ 
        error: `Already used this ${spinType === 'day' ? 'daily' : 'nightly'} spin`, 
        nextSpinAt: slot.nextStart.toISOString(),
        canSpin: false
      });
    }
    
    const prevStreak = parseInt(spinRecord.rows[0]?.streak, 10) || 0;
    const expectedPreviousSlot = new Date(slot.slotStart.getTime() - 24 * 60 * 60 * 1000);
    const streak = lastSpin && lastSpin >= expectedPreviousSlot ? prevStreak + 1 : 1;
    const prize = choosePrize(spinType, streak);
    
    const player = await ensurePlayer(client, steamId);
    
    const b1Bonus = await getB1BonusForSteamId(steamId, client);
    let newBalance = parseFloat(player.balance) || 0;
    let reward = 0;
    if (prize.type === 'coin') {
      reward = applyB1BonusAmount(prize.amount, b1Bonus);
      newBalance += reward;
      await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
      await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, reward, `${spinType}_spin`]);
    } else {
      const events = shopEventState(now);
      const haunted = (spinType === 'night' && events.fullMoonEvent) || (spinType === 'day' && events.halloweenDay);
      const prizeItem = getArcadeItem(prize.itemId);
      const wearablePrize = prizeItem
        && prizeItem.repairable !== false
        && !['utility', 'idler_utility', 'lottery_ticket', 'scratcher'].includes(prizeItem.type);
      const grantOptions = wearablePrize
        ? { haunted, quality: 'standard', wearClass: 'wear', wearFloat: 0, acquisitionFloat: 0, repairCount: 0 }
        : { haunted, wearClass: prizeItem?.repairable === false ? 'none' : undefined };
      await grantInventoryItem(client, steamId, prize.itemId, 1, `${spinType}_spin`, grantOptions);
      await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, 0, `${spinType}_spin_item:${prize.itemId}`]);
    }
    
    const newSpinCount = (spinRecord.rows[0]?.spin_count || 0) + 1;
    const newTotalWon = (parseFloat(spinRecord.rows[0]?.total_won) || 0) + reward;
    
    await client.query(`
      INSERT INTO daily_spins (steam_id, spin_type, last_spin, spin_count, total_won, streak)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (steam_id, spin_type) DO UPDATE SET
        last_spin = EXCLUDED.last_spin,
        spin_count = EXCLUDED.spin_count,
        total_won = EXCLUDED.total_won,
        streak = EXCLUDED.streak
    `, [steamId, spinType, now, newSpinCount, newTotalWon, streak]);
    
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    
    res.json({ 
      success: true, 
      spinType,
      reward,
      award: prize,
      streak,
      ...coinGainBonusFields(b1Bonus),
      newBalance: newBalance,
      nextSpinAt: slot.nextStart.toISOString(),
      message: prize.type === 'coin' ? `You won ${reward} coins!` : `You won ${prize.itemId}!`
    });
    
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, `${spinType} spin failed`);
    res.status(500).json({ error: 'Failed to process spin' });
  } finally {
    client.release();
  }
}

app.post('/api/game/daily-spin', requireUser, async (req, res) => {
  return processSpin(req, res, 'day');
});

app.post('/api/game/nightly-spin', requireUser, async (req, res) => {
  return processSpin(req, res, 'night');
});

app.use(/^\/api\/game\/(?:click$|clicker(?:-|$))/, requireUser, (req, res) => {
  setNoStore(res);
  res.status(410).json({ error: 'Idler is temporarily retired.' });
});

app.post('/api/game/mines/start', requireUser, async (req, res) => {
  setNoStore(res);
  res.status(410).json({ error: 'Mines is paused for Season 0.' });
});

app.post('/api/game/mines/reveal', requireUser, async (req, res) => {
  setNoStore(res);
  res.status(410).json({ error: 'Mines is paused for Season 0.' });
});

app.post('/api/game/mines/cashout', requireUser, async (req, res) => {
  setNoStore(res);
  res.status(410).json({ error: 'Mines is paused for Season 0.' });
});

const LIVE_CRASH_BETTING_MS = 7000;
const LIVE_CRASH_REVEAL_MS = 3500;

function randomCrashPoint() {
  const roll = crypto.randomInt(1, 1000000) / 1000000;
  return Number(Math.max(1.08, Math.min(25, Math.floor((0.99 / roll) * 100) / 100)).toFixed(2));
}

function createLiveCrashRound(now = Date.now(), lastCrashPoint = null) {
  return {
    roundId: `cr-${now.toString(36)}-${crypto.randomInt(1000, 9999)}`,
    phase: 'betting',
    bettingEndsAt: now + LIVE_CRASH_BETTING_MS,
    startedAt: null,
    crashedAt: null,
    crashPoint: randomCrashPoint(),
    lastCrashPoint,
    bets: new Map()
  };
}

let liveCrashState = createLiveCrashRound();

function currentCrashMultiplier(startedAt) {
  const elapsedMs = Math.max(0, Date.now() - new Date(startedAt).getTime());
  return Number(Math.max(1, Math.exp(elapsedMs / 6000)).toFixed(3));
}

function refreshLiveCrashState(now = Date.now()) {
  if (liveCrashState.phase === 'betting' && now >= liveCrashState.bettingEndsAt) {
    liveCrashState.phase = 'running';
    liveCrashState.startedAt = now;
  }
  if (liveCrashState.phase === 'running') {
    const multiplier = currentCrashMultiplier(liveCrashState.startedAt);
    if (multiplier >= Number(liveCrashState.crashPoint)) {
      liveCrashState.phase = 'crashed';
      liveCrashState.crashedAt = now;
      liveCrashState.bets.forEach(bet => {
        if (bet.status === 'active') bet.status = 'crashed';
      });
    }
  }
  if (liveCrashState.phase === 'crashed' && now - (liveCrashState.crashedAt || now) >= LIVE_CRASH_REVEAL_MS) {
    liveCrashState = createLiveCrashRound(now, Number(liveCrashState.crashPoint));
  }
  return liveCrashState;
}

function liveCrashSnapshot(steamId = null) {
  const state = refreshLiveCrashState();
  const multiplier = state.phase === 'running'
    ? Math.min(Number(state.crashPoint), currentCrashMultiplier(state.startedAt))
    : state.phase === 'crashed'
      ? Number(state.crashPoint)
      : 1;
  const mine = steamId ? state.bets.get(String(steamId)) : null;
  return {
    success: true,
    roundId: state.roundId,
    phase: state.phase,
    multiplier,
    crashPoint: state.phase === 'crashed' ? Number(state.crashPoint) : null,
    lastCrashPoint: state.lastCrashPoint,
    bettingEndsAt: state.bettingEndsAt,
    startedAt: state.startedAt,
    nextRoundAt: state.phase === 'crashed' ? (state.crashedAt || Date.now()) + LIVE_CRASH_REVEAL_MS : null,
    players: Array.from(state.bets.values()).map(bet => ({
      player: bet.ownerName,
      amount: bet.amount,
      status: bet.status,
      cashoutMultiplier: bet.cashoutMultiplier || null,
      payout: bet.payout || 0
    })),
    mine: mine ? {
      amount: mine.amount,
      status: mine.status,
      cashoutMultiplier: mine.cashoutMultiplier || null,
      payout: mine.payout || 0
    } : null
  };
}

app.get('/api/game/crash/live', requireUser, (req, res) => {
  setNoStore(res);
  res.json(liveCrashSnapshot(req.steamId));
});

app.post('/api/game/crash/bet', requireUser, async (req, res) => {
  setNoStore(res);
  let bet;
  try {
    bet = requestedCoinAmount(req.body.bet, { maximum: GAME_MAX_BET, label: 'Bet' });
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid Crash bet' });
  }
  if (!bet || !rateLimit(`crash-bet:${req.steamId}`, 1000, 3)) return res.status(400).json({ error: 'Invalid Crash bet' });
  const state = refreshLiveCrashState();
  if (state.phase !== 'betting') return res.status(400).json({ error: 'Betting is closed for this Crash round' });
  if (state.bets.has(req.steamId)) return res.status(400).json({ error: 'You already bet this Crash round' });
  try {
    const newBalance = await debitPlayerBalance(req.steamId, bet, 'crash_bet');
    await incrementSeasonStats(pool, req.steamId, { crash_wagered: bet, crash_games: 1 });
    state.bets.set(req.steamId, {
      steamId: req.steamId,
      ownerName: String(req.user?.username || req.steamId).slice(0, 80),
      amount: bet,
      status: 'active',
      payout: 0,
      cashoutMultiplier: null
    });
    res.json({ ...liveCrashSnapshot(req.steamId), new_balance: newBalance });
  } catch (err) {
    if (!/Insufficient balance|Balance cannot|balance is negative/.test(err.message)) logEndpointError(req, err, 'Crash bet failed');
    res.status(/Insufficient balance|Balance cannot|balance is negative/.test(err.message) ? 400 : 500).json({ error: err.message || 'Could not place Crash bet' });
  }
});

async function cashoutLiveCrash(req, res) {
  const state = refreshLiveCrashState();
  const bet = state.bets.get(req.steamId);
  if (!bet || bet.status !== 'active') return res.status(400).json({ error: 'No active Crash bet to cash out' });
  if (state.phase !== 'running') return res.status(400).json({ error: state.phase === 'betting' ? 'Crash has not launched yet' : 'The round already crashed' });
  const multiplier = currentCrashMultiplier(state.startedAt);
  if (multiplier >= Number(state.crashPoint)) {
    refreshLiveCrashState();
    return res.status(409).json({ error: 'The round already crashed', crashed: true, crashPoint: Number(state.crashPoint), state: liveCrashSnapshot(req.steamId) });
  }
  const basePayout = Number((Number(bet.amount) * multiplier).toFixed(3));
  try {
    const paid = await creditPlayerBalance(req.steamId, basePayout, 'crash_win');
    if (!paid) throw new Error('Payout failed');
    await incrementSeasonStats(pool, req.steamId, { crash_winnings: paid.amount });
    bet.status = 'cashed_out';
    bet.cashoutMultiplier = multiplier;
    bet.payout = paid.amount;
    res.json({
      ...liveCrashSnapshot(req.steamId),
      multiplier,
      payout: paid.amount,
      new_balance: paid.newBalance,
      ...coinGainBonusFields(paid.b1Bonus)
    });
  } catch (err) {
    logEndpointError(req, err, 'Live Crash cashout failed');
    res.status(500).json({ error: err.message || 'Could not cash out Crash' });
  }
}

app.post('/api/game/crash/start', requireUser, (req, res) => {
  setNoStore(res);
  res.status(410).json({ error: 'Crash runs automatically. Place a bet on the live round.' });
});

app.get('/api/game/crash/:id', requireUser, async (req, res) => {
  setNoStore(res);
  const sessionId = cleanAuctionId(req.params.id);
  if (!sessionId) return res.status(400).json({ error: 'Invalid Crash round' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query('SELECT * FROM arcade_crash_sessions WHERE id = $1 AND steam_id = $2 FOR UPDATE', [sessionId, req.steamId]);
    const round = result.rows[0];
    if (!round) throw new Error('Crash round not found');
    let status = round.status;
    let multiplier = status === 'active' ? currentCrashMultiplier(round.started_at) : Number(round.cashout_multiplier || round.crash_point);
    if (status === 'active' && multiplier >= Number(round.crash_point)) {
      status = 'crashed';
      multiplier = Number(round.crash_point);
      await client.query("UPDATE arcade_crash_sessions SET status = 'crashed', ended_at = now() WHERE id = $1", [sessionId]);
    }
    await client.query('COMMIT');
    res.json({ success: true, status, multiplier, crashPoint: status === 'crashed' ? Number(round.crash_point) : undefined });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Stored Crash round read failed');
    res.status(404).json({ error: err.message || 'Crash round not found' });
  } finally { client.release(); }
});

app.post('/api/game/crash/cashout', requireUser, async (req, res) => {
  setNoStore(res);
  const sessionId = cleanAuctionId(req.body.sessionId);
  if (!req.body.sessionId) return cashoutLiveCrash(req, res);
  if (!sessionId) return res.status(400).json({ error: 'Invalid Crash round' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query("SELECT * FROM arcade_crash_sessions WHERE id = $1 AND steam_id = $2 AND status = 'active' FOR UPDATE", [sessionId, req.steamId]);
    const round = result.rows[0];
    if (!round) throw new Error('Crash round is no longer active');
    const multiplier = currentCrashMultiplier(round.started_at);
    if (multiplier >= Number(round.crash_point)) {
      await client.query("UPDATE arcade_crash_sessions SET status = 'crashed', ended_at = now() WHERE id = $1", [sessionId]);
      await client.query('COMMIT');
      return res.status(409).json({ error: 'The round already crashed', crashed: true, crashPoint: Number(round.crash_point) });
    }
    const basePayout = Number((Number(round.bet) * multiplier).toFixed(3));
    const b1Bonus = await getB1BonusForSteamId(req.steamId, client);
    const payout = applyB1BonusAmount(basePayout, b1Bonus);
    const player = await ensurePlayer(client, req.steamId);
    const newBalance = (Number(player.balance) || 0) + payout;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
    await client.query("UPDATE arcade_crash_sessions SET status = 'cashed_out', cashout_multiplier = $2, payout = $3, ended_at = now() WHERE id = $1", [sessionId, multiplier, payout]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, payout, 'crash_win']);
    await incrementSeasonStats(client, req.steamId, { crash_winnings: payout });
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, multiplier, payout, new_balance: newBalance, ...coinGainBonusFields(b1Bonus) });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Stored Crash cashout failed');
    res.status(400).json({ error: err.message || 'Could not cash out Crash' });
  } finally { client.release(); }
});

app.post('/api/game/arcade-credit', requireUser, async (req, res) => {
  setNoStore(res);
  res.status(410).json({ error: 'Arcade payouts are server-settled.' });
});

function normalizeTypingRaceCode(value) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 6);
}

function createTypingRaceCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 40; attempt += 1) {
    let code = '';
    for (let index = 0; index < 6; index += 1) code += alphabet[crypto.randomInt(0, alphabet.length)];
    if (!typingRaceLobbies.has(code)) return code;
  }
  throw new Error('Could not allocate a race code');
}

function typingRaceConfigKey(config = {}) {
  return JSON.stringify([
    config.mode, String(config.length), config.difficulty,
    config.punctuation === true, config.numbers === true
  ]);
}

const TYPING_RACE_BOT_NAMES = ['Martha', 'Pip', 'Juno', 'Nova', 'Byte', 'Rook', 'Mika', 'Dash'];

function makeTypingRaceBot(lobby, botIndex) {
  const digest = crypto.createHash('sha256').update(`typing-bot:${lobby.id}:${botIndex}`).digest();
  const targetWpm = 46 + (digest.readUInt16BE(0) % 67);
  const targetAccuracy = Number((91.5 + (digest.readUInt16BE(2) % 76) / 10).toFixed(1));
  const targetDurationMs = lobby.config.mode === 'time'
    ? Number(lobby.config.length) * 1000
    : Math.max(8000, Math.round(((Math.max(20, lobby.text.length) / 5) / targetWpm) * 60000));
  return {
    accountId: `bot:${lobby.code}:${botIndex}`,
    username: TYPING_RACE_BOT_NAMES[botIndex % TYPING_RACE_BOT_NAMES.length],
    ballItemId: 'clash',
    trailItemId: 'none',
    progress: 0,
    wpm: 0,
    accuracy: targetAccuracy,
    status: 'ready',
    joinedAt: Date.now() + botIndex,
    finishedAt: null,
    isBot: true,
    targetWpm,
    targetAccuracy,
    targetDurationMs
  };
}

function fillTypingRaceBots(lobby, fieldSize = TYPING_RACE_BOT_FIELD_SIZE) {
  if (!lobby?.allowBots || lobby.status !== 'waiting') return lobby;
  const targetSize = Math.max(1, Math.min(TYPING_RACE_MAX_PLAYERS, Number(fieldSize) || TYPING_RACE_BOT_FIELD_SIZE));
  let botIndex = 0;
  while (lobby.participants.size < targetSize) {
    let bot = makeTypingRaceBot(lobby, botIndex++);
    while (lobby.participants.has(bot.accountId)) bot = makeTypingRaceBot(lobby, botIndex++);
    lobby.participants.set(bot.accountId, bot);
  }
  return lobby;
}

function updateTypingRaceBots(lobby, now) {
  if (!lobby?.startsAt || now < lobby.startsAt) return;
  const elapsed = Math.max(0, now - lobby.startsAt);
  for (const participant of lobby.participants.values()) {
    if (!participant.isBot || participant.status === 'left' || participant.status === 'finished') continue;
    const duration = Math.max(1000, Number(participant.targetDurationMs) || 30000);
    participant.progress = Math.max(0, Math.min(1, elapsed / duration));
    participant.wpm = Number(participant.targetWpm) || 0;
    participant.accuracy = Number(participant.targetAccuracy) || 100;
    participant.status = participant.progress >= 1 ? 'finished' : 'racing';
    if (participant.status === 'finished') participant.finishedAt = lobby.startsAt + duration;
  }
}

function refreshTypingRace(lobby, now = Date.now()) {
  if (!lobby) return null;
  if (lobby.status === 'countdown' && now >= lobby.startsAt) {
    lobby.status = 'running';
    for (const participant of lobby.participants.values()) {
      if (participant.status !== 'finished' && participant.status !== 'left') participant.status = 'racing';
    }
  }
  if (lobby.status === 'running') updateTypingRaceBots(lobby, now);
  if (lobby.status === 'running') {
    const active = Array.from(lobby.participants.values()).filter(participant => participant.status !== 'left');
    if ((active.length && active.every(participant => participant.status === 'finished'))
        || now > lobby.startsAt + TYPING_CHALLENGE_TTL_MS) {
      lobby.status = 'finished';
      lobby.finishedAt = now;
      lobby.expiresAt = Math.min(lobby.expiresAt, now + 2 * 60 * 1000);
    }
  }
  if (now >= lobby.expiresAt) {
    typingRaceLobbies.delete(lobby.code);
    return null;
  }
  return lobby;
}

function getTypingRace(code) {
  return refreshTypingRace(typingRaceLobbies.get(normalizeTypingRaceCode(code)) || null);
}

async function typingRaceParticipant(accountId) {
  const result = await pool.query(
    `SELECT p.username, ul.ball_item_id, ul.trail_item_id
     FROM players p
     LEFT JOIN user_loadout ul ON ul.steam_id = p.steam_id
     WHERE p.steam_id = $1 AND p.deleted_at IS NULL
     LIMIT 1`,
    [accountId]
  );
  if (!result.rows.length) throw new Error('Player not found');
  const row = result.rows[0];
  return {
    accountId,
    username: String(row.username || 'Player').slice(0, 80),
    ballItemId: row.ball_item_id || 'clash',
    trailItemId: row.trail_item_id || 'none',
    progress: 0,
    wpm: 0,
    accuracy: 100,
    status: 'ready',
    joinedAt: Date.now(),
    finishedAt: null
  };
}

async function joinTypingRace(lobby, accountId) {
  const existing = lobby.participants.get(accountId);
  if (existing) return existing;
  if (lobby.status !== 'waiting') throw new Error('This race has already started');
  if (lobby.participants.size >= TYPING_RACE_MAX_PLAYERS) throw new Error('This race is full');
  const participant = await typingRaceParticipant(accountId);
  lobby.participants.set(accountId, participant);
  return participant;
}

function startTypingRace(lobby) {
  if (lobby.status !== 'waiting') return lobby;
  fillTypingRaceBots(lobby);
  lobby.status = 'countdown';
  lobby.startsAt = Date.now() + TYPING_RACE_START_DELAY_MS;
  for (const participant of lobby.participants.values()) participant.status = 'ready';
  return lobby;
}

function typingRaceSnapshot(lobby, viewerId) {
  refreshTypingRace(lobby);
  const participants = Array.from(lobby.participants.values())
    .sort((left, right) => {
      if (left.status === 'finished' && right.status !== 'finished') return -1;
      if (right.status === 'finished' && left.status !== 'finished') return 1;
      if (left.finishedAt && right.finishedAt) {
        if (lobby.config.mode === 'time') return right.wpm - left.wpm || right.accuracy - left.accuracy || left.finishedAt - right.finishedAt;
        return left.finishedAt - right.finishedAt || right.accuracy - left.accuracy;
      }
      return right.progress - left.progress || right.wpm - left.wpm || left.joinedAt - right.joinedAt;
    })
    .map((participant, index) => ({
      username: participant.username,
      ballItemId: participant.ballItemId,
      trailItemId: participant.trailItemId,
      progress: participant.progress,
      wpm: participant.wpm,
      accuracy: participant.accuracy,
      status: participant.status,
      place: index + 1,
      isSelf: participant.accountId === viewerId,
      isHost: participant.accountId === lobby.hostAccountId,
      isBot: participant.isBot === true
    }));
  return {
    code: lobby.code,
    visibility: lobby.visibility,
    status: lobby.status,
    startsAt: lobby.startsAt ? new Date(lobby.startsAt).toISOString() : null,
    createdAt: new Date(lobby.createdAt).toISOString(),
    canStart: viewerId === lobby.hostAccountId && lobby.status === 'waiting' && participants.length >= 1,
    allowBots: lobby.allowBots === true,
    maxPlayers: TYPING_RACE_MAX_PLAYERS,
    settings: lobby.config,
    participants
  };
}

function createTypingRaceLobby(accountId, visibility, rawConfig) {
  const config = cleanTypingChallengeConfig(rawConfig || {});
  const content = createTypingContent(config);
  if (content.seed) config.seed = content.seed;
  if (content.quote?.id) config.quoteId = content.quote.id;
  const code = createTypingRaceCode();
  const now = Date.now();
  const lobby = {
    id: crypto.randomUUID(),
    code,
    visibility,
    allowBots: visibility === 'quickplay' || rawConfig?.allowBots === true,
    hostAccountId: accountId,
    status: 'waiting',
    config,
    configKey: typingRaceConfigKey(config),
    text: content.text,
    content,
    participants: new Map(),
    createdAt: now,
    startsAt: null,
    finishedAt: null,
    expiresAt: now + TYPING_RACE_TTL_MS
  };
  typingRaceLobbies.set(code, lobby);
  return lobby;
}

function activeTypingRaceFor(accountId) {
  for (const lobby of typingRaceLobbies.values()) {
    if (!refreshTypingRace(lobby)) continue;
    if (lobby.status !== 'finished' && lobby.participants.has(accountId)) return lobby;
  }
  return null;
}

app.post('/api/game/typing/races', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`typing:race-create:${req.steamId}`, 60 * 1000, 12)) return res.status(429).json({ error: 'Too many typing lobbies created' });
  try {
    const existing = activeTypingRaceFor(req.steamId);
    const lobby = existing || createTypingRaceLobby(req.steamId, 'private', req.body || {});
    await joinTypingRace(lobby, req.steamId);
    res.json({ success: true, race: typingRaceSnapshot(lobby, req.steamId) });
  } catch (err) {
    logEndpointError(req, err, 'Typing private race creation failed');
    res.status(400).json({ error: err.message || 'Could not create a typing lobby' });
  }
});

app.post('/api/game/typing/races/quickplay', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`typing:race-quickplay:${req.steamId}`, 60 * 1000, 20)) return res.status(429).json({ error: 'Too many quickplay requests' });
  try {
    const existing = activeTypingRaceFor(req.steamId);
    if (existing) return res.json({ success: true, race: typingRaceSnapshot(existing, req.steamId) });
    const config = cleanTypingChallengeConfig(req.body || {});
    const configKey = typingRaceConfigKey(config);
    let lobby = Array.from(typingRaceLobbies.values()).find(candidate => {
      return !!refreshTypingRace(candidate)
        && candidate.visibility === 'quickplay'
        && candidate.status === 'waiting'
        && candidate.configKey === configKey
        && candidate.participants.size < TYPING_RACE_MAX_PLAYERS;
    });
    if (!lobby) lobby = createTypingRaceLobby(req.steamId, 'quickplay', config);
    await joinTypingRace(lobby, req.steamId);
    startTypingRace(lobby);
    res.json({ success: true, race: typingRaceSnapshot(lobby, req.steamId) });
  } catch (err) {
    logEndpointError(req, err, 'Typing quickplay matchmaking failed');
    res.status(400).json({ error: err.message || 'Could not join quickplay' });
  }
});

app.post('/api/game/typing/races/:code/join', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`typing:race-join:${req.steamId}`, 60 * 1000, 20)) return res.status(429).json({ error: 'Too many lobby join attempts' });
  try {
    const lobby = getTypingRace(req.params.code);
    if (!lobby || lobby.visibility !== 'private') return res.status(404).json({ error: 'Typing lobby not found' });
    const active = activeTypingRaceFor(req.steamId);
    if (active && active !== lobby) return res.status(409).json({ error: 'Leave your current race first' });
    await joinTypingRace(lobby, req.steamId);
    res.json({ success: true, race: typingRaceSnapshot(lobby, req.steamId) });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not join the typing lobby' });
  }
});

app.post('/api/game/typing/races/:code/start', requireUser, (req, res) => {
  setNoStore(res);
  const lobby = getTypingRace(req.params.code);
  if (!lobby || !lobby.participants.has(req.steamId)) return res.status(404).json({ error: 'Typing lobby not found' });
  if (lobby.hostAccountId !== req.steamId) return res.status(403).json({ error: 'Only the lobby host can start the race' });
  startTypingRace(lobby);
  res.json({ success: true, race: typingRaceSnapshot(lobby, req.steamId) });
});

app.get('/api/game/typing/races/:code', requireUser, (req, res) => {
  setNoStore(res);
  const lobby = getTypingRace(req.params.code);
  if (!lobby || !lobby.participants.has(req.steamId)) return res.status(404).json({ error: 'Typing lobby not found' });
  res.json({ success: true, race: typingRaceSnapshot(lobby, req.steamId) });
});

app.post('/api/game/typing/races/:code/progress', requireUser, (req, res) => {
  setNoStore(res);
  if (!rateLimit(`typing:race-progress:${req.steamId}`, 1000, 8)) return res.status(429).json({ error: 'Race progress is updating too quickly' });
  const lobby = getTypingRace(req.params.code);
  const participant = lobby?.participants.get(req.steamId);
  if (!lobby || !participant) return res.status(404).json({ error: 'Typing lobby not found' });
  if (lobby.status !== 'running' && lobby.status !== 'countdown') return res.status(409).json({ error: 'This race is not running' });
  participant.progress = Math.max(participant.progress, Math.min(1, Number(req.body?.progress) || 0));
  participant.wpm = Math.max(0, Math.min(TYPING_MAX_RANKED_WPM, Number(req.body?.wpm) || 0));
  participant.accuracy = Math.max(0, Math.min(100, Number(req.body?.accuracy) || 0));
  res.json({ success: true });
});

app.post('/api/game/typing/races/:code/leave', requireUser, (req, res) => {
  setNoStore(res);
  const lobby = getTypingRace(req.params.code);
  const participant = lobby?.participants.get(req.steamId);
  if (!lobby || !participant) return res.json({ success: true });
  if (lobby.status === 'waiting' || lobby.status === 'countdown') lobby.participants.delete(req.steamId);
  else participant.status = 'left';
  if (!lobby.participants.size) typingRaceLobbies.delete(lobby.code);
  else if (lobby.hostAccountId === req.steamId) lobby.hostAccountId = lobby.participants.keys().next().value;
  res.json({ success: true });
});

const typingRaceCleanupTimer = setInterval(() => {
  for (const lobby of typingRaceLobbies.values()) refreshTypingRace(lobby);
}, 60 * 1000);
typingRaceCleanupTimer.unref?.();

function typingPlacementLabel(place) {
  const value = Math.max(1, Math.floor(Number(place) || 1));
  const tens = value % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[value % 10] || 'th');
  return `${value}${suffix} place`;
}

function typingRaceResultContext(challenge, result) {
  if (!challenge?.raceCode) return null;
  const lobby = getTypingRace(challenge.raceCode);
  const participant = lobby?.participants.get(challenge.steamId);
  if (!lobby || !participant) return null;
  const entrants = Array.from(lobby.participants.values()).filter(entry => entry.status !== 'left');
  const startsAt = Number(lobby.startsAt) || Number(challenge.issuedAt) || Date.now();
  const ranked = entrants.map(entry => {
    const isSelf = entry.accountId === challenge.steamId;
    const durationMs = isSelf
      ? result.durationMs
      : entry.isBot
        ? Number(entry.targetDurationMs) || Number.POSITIVE_INFINITY
        : entry.finishedAt
          ? Math.max(1000, Number(entry.finishedAt) - startsAt)
          : Number.POSITIVE_INFINITY;
    return {
      accountId: entry.accountId,
      durationMs,
      wpm: isSelf ? result.wpm : Number(entry.wpm || entry.targetWpm) || 0,
      accuracy: isSelf ? result.accuracy : Number(entry.accuracy || entry.targetAccuracy) || 0,
      joinedAt: entry.joinedAt
    };
  }).sort((left, right) => lobby.config.mode === 'time'
    ? right.wpm - left.wpm || right.accuracy - left.accuracy || left.joinedAt - right.joinedAt
    : left.durationMs - right.durationMs || right.accuracy - left.accuracy || left.joinedAt - right.joinedAt);
  const place = Math.max(1, ranked.findIndex(entry => entry.accountId === challenge.steamId) + 1);
  const opponentCount = Math.max(0, entrants.length - 1);
  const placementRewards = [28, 18, 10, 6];
  return {
    code: lobby.code,
    place,
    label: typingPlacementLabel(place),
    opponentCount,
    botCount: entrants.filter(entry => entry.isBot).length,
    placementReward: result.ranked && opponentCount > 0 ? (placementRewards[place - 1] || 4) : 0
  };
}

function typingEarningsBase(result, raceContext, runsToday = 0) {
  const coin = value => Number((Number(value) || 0).toFixed(3));
  if (!result.ranked) {
    return {
      baseReward: 0,
      items: [{ key: 'ranked', label: 'Ranked completion', detail: 'Finish with 85% accuracy', amount: 0 }]
    };
  }
  const durationMinutes = Math.max(0, result.durationMs / 60000);
  const items = [
    { key: 'completion', label: 'Ranked completion', detail: 'Run completed', amount: 12 },
    { key: 'speed', label: 'Typing speed', detail: `${Math.round(result.wpm)} WPM`, amount: coin(Math.min(72, result.wpm * durationMinutes * 0.8)) },
    { key: 'accuracy', label: 'Accuracy', detail: `${result.accuracy.toFixed(1)}%`, amount: coin(Math.max(0, Math.min(27, (result.accuracy - 85) * 1.8))) },
    { key: 'consistency', label: 'Consistency', detail: `${result.consistency.toFixed(1)}%`, amount: coin(Math.max(0, Math.min(12, (result.consistency - 45) * 0.22))) },
    { key: 'session', label: 'Session races', detail: `Race ${Math.max(1, Number(runsToday) + 1)}`, amount: coin(Math.min(12, (Number(runsToday) + 1) * 2)) }
  ];
  if (raceContext?.opponentCount > 0) {
    items.push({
      key: 'placement',
      label: raceContext.label,
      detail: `${raceContext.opponentCount} opponent${raceContext.opponentCount === 1 ? '' : 's'}`,
      amount: coin(raceContext.placementReward)
    });
  }
  const rawReward = coin(items.reduce((total, item) => total + item.amount, 0));
  const baseReward = normalizeCoinAmount(Math.min(rawReward, TYPING_MAX_BASE_RESULT_REWARD), 0, TYPING_MAX_BASE_RESULT_REWARD);
  if (rawReward > baseReward) {
    items.push({ key: 'result_cap', label: 'Base earnings cap', detail: `${TYPING_MAX_BASE_RESULT_REWARD} before bonuses`, amount: coin(baseReward - rawReward) });
  }
  return { baseReward, items };
}

function typingBoostedReward(baseReward, bonus) {
  // Performance is capped before account multipliers. Capping again after the
  // multiplier made strong B1/SAR accounts receive the same flat 150 payout.
  return normalizeCoinAmount(
    applyB1BonusAmount(baseReward, bonus),
    0,
    TYPING_DAILY_CREDIT_CAP
  );
}

app.post('/api/game/typing/start', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`typing:start:${req.steamId}`, 60 * 1000, 12)) {
    return res.status(429).json({ error: 'Too many typing runs started. Take a short break.' });
  }
  try {
    const raceCode = normalizeTypingRaceCode(req.body?.raceCode);
    const race = raceCode ? getTypingRace(raceCode) : null;
    if (raceCode && (!race || !race.participants.has(req.steamId))) {
      return res.status(404).json({ error: 'Typing race not found' });
    }
    if (race && !['countdown', 'running'].includes(race.status)) {
      return res.status(409).json({ error: 'The typing race has not started yet' });
    }
    const config = race ? race.config : cleanTypingChallengeConfig(req.body || {});
    const content = race
      ? (race.content || { text: race.text, quote: null, seed: config.seed || '' })
      : createTypingContent(config, { excludeQuoteId: req.body?.excludeQuoteId });
    const issuedAt = Date.now();
    const challenge = {
      v: 1,
      id: crypto.randomUUID(),
      steamId: req.steamId,
      ...config,
      text: content.text,
      seed: content.seed || '',
      quoteId: content.quote?.id || '',
      quote: content.quote || null,
      ...(race ? { raceCode: race.code, raceId: race.id } : {}),
      issuedAt,
      expiresAt: issuedAt + TYPING_CHALLENGE_TTL_MS
    };
    res.json({
      success: true,
      challengeToken: signTypingChallenge(challenge),
      challenge: {
        id: challenge.id,
        mode: challenge.mode,
        difficulty: challenge.difficulty,
        length: challenge.length,
        punctuation: challenge.punctuation,
        numbers: challenge.numbers,
        seed: challenge.seed || null,
        quoteId: challenge.quoteId || null,
        quote: challenge.quote || null,
        text: challenge.text,
        issuedAt: new Date(challenge.issuedAt).toISOString(),
        expiresAt: new Date(challenge.expiresAt).toISOString(),
        raceCode: challenge.raceCode || null
      }
    });
  } catch (err) {
    logEndpointError(req, err, 'Typing challenge creation failed');
    res.status(500).json({ error: 'Could not prepare a typing run' });
  }
});

app.get('/api/game/typing/stats', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    const [summary, recent, monkeytype] = await Promise.all([
      pool.query(
        `SELECT
           COUNT(*)::integer AS runs,
           COUNT(*) FILTER (WHERE ranked = true)::integer AS ranked_runs,
           COALESCE(MAX(wpm) FILTER (WHERE ranked = true), 0)::numeric AS best_wpm,
           COALESCE(AVG(accuracy) FILTER (WHERE ranked = true), 0)::numeric AS average_accuracy,
           COALESCE(SUM(reward) FILTER (WHERE created_at >= CURRENT_DATE), 0)::numeric AS daily_reward
         FROM arcade_typing_results
         WHERE steam_id = $1`,
        [req.steamId]
      ),
      pool.query(
        `SELECT mode, difficulty, duration_ms, wpm, raw_wpm, accuracy, consistency,
                completed, ranked, reward, created_at
         FROM arcade_typing_results
         WHERE steam_id = $1
         ORDER BY created_at DESC
         LIMIT 8`,
        [req.steamId]
      ),
      pool.query(
        `SELECT username, metadata, sync_status, last_verified_at
         FROM external_api_connections
         WHERE account_id = $1 AND provider = 'monkeytype'
         LIMIT 1`,
        [req.steamId]
      )
    ]);
    const row = summary.rows[0] || {};
    const dailyReward = normalizeCoinAmount(row.daily_reward, 0, TYPING_DAILY_CREDIT_CAP);
    res.json({
      runs: Number(row.runs) || 0,
      rankedRuns: Number(row.ranked_runs) || 0,
      bestWpm: Number(row.best_wpm) || 0,
      averageAccuracy: Number(row.average_accuracy) || 0,
      dailyReward,
      dailyRemaining: normalizeCoinAmount(TYPING_DAILY_CREDIT_CAP - dailyReward, 0, TYPING_DAILY_CREDIT_CAP),
      dailyCap: TYPING_DAILY_CREDIT_CAP,
      monkeytype: monkeytype.rows.length ? {
        username: monkeytype.rows[0].username || null,
        syncStatus: monkeytype.rows[0].sync_status || 'saved',
        lastVerifiedAt: monkeytype.rows[0].last_verified_at || null,
        ...(monkeytype.rows[0].metadata && typeof monkeytype.rows[0].metadata === 'object'
          ? monkeytype.rows[0].metadata
          : {})
      } : null,
      recent: recent.rows.map(result => ({
        mode: result.mode,
        difficulty: result.difficulty,
        durationMs: Number(result.duration_ms) || 0,
        wpm: Number(result.wpm) || 0,
        rawWpm: Number(result.raw_wpm) || 0,
        accuracy: Number(result.accuracy) || 0,
        consistency: Number(result.consistency) || 0,
        completed: result.completed === true,
        ranked: result.ranked === true,
        reward: Number(result.reward) || 0,
        createdAt: result.created_at
      }))
    });
  } catch (err) {
    logEndpointError(req, err, 'Typing stats lookup failed');
    res.status(500).json({ error: 'Could not load typing stats' });
  }
});

app.post('/api/game/typing/submit', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`typing:submit:${req.steamId}`, 60 * 1000, 20)) {
    return res.status(429).json({ error: 'Too many typing results submitted. Take a short break.' });
  }
  const challenge = readTypingChallenge(req.body?.challengeToken, req.steamId);
  if (!challenge) return res.status(400).json({ error: 'Typing challenge expired or was changed' });

  let result;
  try {
    result = calculateTypingResult(challenge, req.body || {});
  } catch (err) {
    return res.status(err.statusCode || 400).json({ error: err.message || 'Typing result was invalid' });
  }
  const raceContext = typingRaceResultContext(challenge, result);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query(
      'SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE',
      [req.steamId]
    );
    if (!player.rows.length) throw new Error('Player not found');

    const earnedTodayResult = await client.query(
      `SELECT COALESCE(SUM(reward), 0)::numeric AS total,
              COUNT(*) FILTER (WHERE ranked = true)::integer AS runs
       FROM arcade_typing_results
       WHERE steam_id = $1 AND created_at >= CURRENT_DATE`,
      [req.steamId]
    );
    const earnedToday = normalizeCoinAmount(earnedTodayResult.rows[0]?.total, 0, TYPING_DAILY_CREDIT_CAP);
    const runsToday = Math.max(0, Number(earnedTodayResult.rows[0]?.runs) || 0);
    const dailyRemainingBefore = normalizeCoinAmount(TYPING_DAILY_CREDIT_CAP - earnedToday, 0, TYPING_DAILY_CREDIT_CAP);
    const earningsBase = typingEarningsBase(result, raceContext, runsToday);
    const baseReward = earningsBase.baseReward;
    const b1Bonus = await getB1BonusForSteamId(req.steamId, client);
    const boostedReward = typingBoostedReward(baseReward, b1Bonus);
    const reward = normalizeCoinAmount(
      Math.min(boostedReward, dailyRemainingBefore),
      0,
      TYPING_DAILY_CREDIT_CAP
    );
    const earningsItems = [...earningsBase.items];
    const accountBonusReward = Number((boostedReward - baseReward).toFixed(3));
    if (accountBonusReward > 0) {
      earningsItems.push({
        key: 'account_bonus',
        label: 'Account bonus',
        detail: `+${Number(b1Bonus.totalBonusPercent || 0).toFixed(2)}%`,
        amount: accountBonusReward
      });
    }
    if (reward < boostedReward) {
      earningsItems.push({
        key: 'daily_cap',
        label: 'Daily cap',
        detail: `${TYPING_DAILY_CREDIT_CAP} per day`,
        amount: Number((reward - boostedReward).toFixed(3))
      });
    }

    await client.query(
      `INSERT INTO arcade_typing_results (
         challenge_id, steam_id, mode, difficulty, duration_ms, chars_typed,
         correct_chars, errors, wpm, raw_wpm, accuracy, consistency,
         completed, ranked, reward
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10, $11, $12,
         $13, $14, $15
       )`,
      [
        challenge.id,
        req.steamId,
        challenge.mode,
        challenge.difficulty,
        result.durationMs,
        result.charsTyped,
        result.correctChars,
        result.errors,
        result.wpm,
        result.rawWpm,
        result.accuracy,
        result.consistency,
        result.completed,
        result.ranked,
        reward
      ]
    );

    let newBalance = Number(player.rows[0].balance) || 0;
    if (reward > 0) {
      newBalance = normalizeCoinAmount(newBalance + reward, -1000000, 1000000);
      await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
      await client.query(
        'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
        [req.steamId, reward, 'typing_reward']
      );
    }
    const personalBestResult = await client.query(
      `SELECT COALESCE(MAX(wpm) FILTER (WHERE ranked = true), 0)::numeric AS best_wpm
       FROM arcade_typing_results
       WHERE steam_id = $1`,
      [req.steamId]
    );
    await client.query('COMMIT');
    if (challenge.raceCode) {
      const race = getTypingRace(challenge.raceCode);
      const participant = race?.participants.get(req.steamId);
      if (participant) {
        participant.progress = result.completed ? 1 : Math.max(participant.progress, result.charsTyped / Math.max(1, challenge.text.length));
        participant.wpm = result.wpm;
        participant.accuracy = result.accuracy;
        participant.status = 'finished';
        participant.finishedAt = Date.now();
        refreshTypingRace(race);
      }
    }
    invalidatePublicEconomyCache();
    clearPublicProfileCache(req.steamId);
    res.json({
      success: true,
      mode: challenge.mode,
      difficulty: challenge.difficulty,
      durationMs: result.durationMs,
      charsTyped: result.charsTyped,
      correctChars: result.correctChars,
      errors: result.errors,
      wpm: result.wpm,
      rawWpm: result.rawWpm,
      accuracy: result.accuracy,
      consistency: result.consistency,
      completed: result.completed,
      ranked: result.ranked,
      baseReward,
      reward,
      new_balance: newBalance,
      personalBest: Number(personalBestResult.rows[0]?.best_wpm) || 0,
      dailyRemaining: normalizeCoinAmount(dailyRemainingBefore - reward, 0, TYPING_DAILY_CREDIT_CAP),
      dailyCap: TYPING_DAILY_CREDIT_CAP,
      race: raceContext,
      earnings: {
        items: earningsItems,
        baseReward,
        accountBonus: Math.max(0, accountBonusReward),
        total: reward
      },
      ...coinGainBonusFields(b1Bonus)
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') return res.status(409).json({ error: 'This typing run was already submitted' });
    logEndpointError(req, err, 'Typing result settlement failed');
    res.status(500).json({ error: 'Could not record the typing result' });
  } finally {
    client.release();
  }
});

app.post('/api/game/pool-result', requireUser, async (req, res) => {
  setNoStore(res);
  const won = !!req.body.won;
  let mode = String(req.body.mode || '8-ball').replace(/[^a-zA-Z0-9 -]/g, '').slice(0, 20) || '8-ball';
  let opponent = String(req.body.opponent || 'practice').replace(/[^\w: -]/g, '').slice(0, 80);
  let stake = 0;
  let reward = 0;
  const requestedStake = normalizeCoinAmount(req.body.stake, 0);
  const requestedReward = normalizeCoinAmount(req.body.reward, 0);
  const sessionId = req.body.sessionId ? cleanAuctionId(req.body.sessionId) : null;
  if (req.body.sessionId && !sessionId) return res.status(400).json({ error: 'Invalid Pool session' });
  if (!sessionId && (requestedStake > 0 || requestedReward > 0)) {
    return res.status(400).json({ error: 'Pool payouts require a server session' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let session = null;
    if (sessionId) {
      const sessionResult = await client.query(
        `SELECT *
         FROM arcade_pool_sessions
         WHERE id = $1 AND steam_id = $2
         FOR UPDATE`,
        [sessionId, req.steamId]
      );
      session = sessionResult.rows[0] || null;
      if (!session) throw new Error('Pool session not found');
      if (session.status !== 'active') throw new Error('Pool session already settled');
      if (new Date(session.created_at).getTime() < Date.now() - 3 * 60 * 60 * 1000) {
        await client.query("UPDATE arcade_pool_sessions SET status = 'expired', settled_at = NOW() WHERE id = $1", [sessionId]);
        throw new Error('Pool session expired');
      }
      mode = session.mode || mode;
      opponent = session.opponent || opponent;
      stake = normalizeCoinAmount(session.stake, 0);
      reward = won ? normalizeCoinAmount(session.reward, 0) : 0;
    }
    const b1Bonus = await getB1BonusForSteamId(req.steamId, client);
    const boostedReward = applyB1BonusAmount(reward, b1Bonus);
    await client.query(
      'INSERT INTO pool_matches (steam_id, opponent, mode, won, stake, reward) VALUES ($1, $2, $3, $4, $5, $6)',
      [req.steamId, opponent, mode, won, stake, boostedReward]
    );
    if (sessionId) {
      await client.query(
        `UPDATE arcade_pool_sessions
         SET status = $2, settled_at = NOW()
         WHERE id = $1`,
        [sessionId, won ? 'won' : 'lost']
      );
    }
    let newBalance = null;
    if (boostedReward > 0) {
      const player = await ensurePlayer(client, req.steamId);
      newBalance = (parseFloat(player.balance) || 0) + boostedReward;
      await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
      await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, boostedReward, 'pool_win']);
    }
    await applyEquippedWear(client, req.steamId, ['cue', 'cue_ball', 'felt'], 0.004);
    await incrementSeasonStats(client, req.steamId, {
      pool_games: 1,
      pool_wins: won ? 1 : 0,
      pool_wagered: stake,
      pool_winnings: boostedReward
    });
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    clearPublicProfileCache(req.steamId);
    res.json({
      success: true,
      reward: boostedReward,
      base_reward: reward,
      new_balance: newBalance,
      ...coinGainBonusFields(b1Bonus)
    });
  } catch (err) {
    await client.query('ROLLBACK');
    if (/Pool session|payouts require/i.test(err.message)) return res.status(400).json({ error: err.message });
    logEndpointError(req, err, 'Pool match settlement failed');
    res.status(500).json({ error: 'Could not record pool match' });
  } finally {
    client.release();
  }
});

function arcadeShopPayload() {
  return { week: currentWeekNumber(), ...currentArcadeShopItems() };
}

app.get('/api/arcade/shop', (req, res) => {
  setNoStore(res);
  res.json(arcadeShopPayload());
});

async function purchaseArcadeShopItem(req, res) {
  setNoStore(res);
  const itemId = cleanItemId(req.body?.itemId || req.body?.item_id || req.body?.shop_item_id);
  const item = getArcadeItem(itemId);
  const shopSnapshot = currentArcadeShopItems();
  const buyableShopItems = [
    ...(shopSnapshot.showDaily ? (shopSnapshot.dailyItems || []) : []),
    ...(shopSnapshot.showNightly ? (shopSnapshot.nightlyItems || []) : []),
    ...(shopSnapshot.weeklyItems || []),
    ...(shopSnapshot.utilityItems || [])
  ];
  const inCurrentShop = buyableShopItems.some(shopItem => shopItem.id === itemId);
  const rarityBlocked = STORE_BLOCKED_RARITIES.has(item?.rarity) && !isNightShopItem(item) && item?.type !== 'scratcher';
  const utilityShopItem = isUtilityShopItem(item);
  const lotteryTicket = item?.type === 'lottery_ticket';
  if (!item || item.storeHidden === true || item.spinnerOnly === true || item.retired === true
      || isCryptoDonationItem(item.id) || item.price <= 0 || !inCurrentShop
      || (!utilityShopItem && (item.marketable === false || item.tradable === false || rarityBlocked))) {
    return res.status(400).json({ error: 'Item is not purchasable' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await ensurePlayer(client, req.steamId);
    const balance = parseFloat(player.balance) || 0;
    ensureBalanceReserve(balance, item.price);
    const newBalance = balance - item.price;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, -item.price, `arcade_buy:${item.id}`]);
    if (lotteryTicket) {
      const ticket = await issueLotteryTicket(client, req.steamId, 'shop_ticket');
      const contribution = await addLotteryContribution(client, normalizeCoinAmount(item.price * LOTTERY_TICKET_POOL_SHARE, ECONOMY_MIN_AMOUNT), 'lottery_ticket_sale', req.steamId, { itemId: item.id });
      await client.query('COMMIT');
      invalidatePublicEconomyCache();
      return res.json({
        success: true,
        item_id: item.id,
        price: item.price,
        new_balance: newBalance,
        lottery: {
          draw_id: ticket.draw.id,
          numbers: ticket.numbers,
          contribution: contribution?.amount || 0,
          jackpot: normalizeCoinAmount(Number(ticket.draw.jackpot || 0) + Number(contribution?.amount || 0))
        }
      });
    }
    const quality = utilityShopItem
      ? 'standard'
      : shopPurchaseQualityForItem(shopSnapshot, item.id, Math.random() < SHOP_GENUINE_MINT_CHANCE ? 'genuine' : 'standard');
    const [granted] = await grantInventoryItem(client, req.steamId, item.id, 1, 'arcade_shop', {
      quality,
      wearFloat: 0,
      acquisitionFloat: 0
    });
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, item_id: item.id, price: item.price, new_balance: newBalance, instance: granted });
  } catch (err) {
    await client.query('ROLLBACK');
    if (/Insufficient balance|Balance cannot/.test(err.message)) return res.status(400).json({ error: err.message });
    logEndpointError(req, err, `Shop purchase failed for ${itemId || 'unknown item'}`);
    res.status(500).json({ error: 'Purchase failed' });
  } finally {
    client.release();
  }
}

app.post('/api/arcade/buy', requireUser, purchaseArcadeShopItem);

function normalizedMaterialBalances(rows = []) {
  const balances = Object.fromEntries(Object.keys(INVENTORY_MATERIAL_DEFINITIONS).map(id => [id, 0]));
  for (const row of rows) {
    if (Object.hasOwn(balances, row.material_id)) balances[row.material_id] = Math.max(0, Number(row.quantity) || 0);
  }
  return balances;
}

function normalizedSalvageTotals(entries = []) {
  const totals = Object.fromEntries(Object.keys(INVENTORY_MATERIAL_DEFINITIONS).map(id => [id, 0]));
  for (const entry of entries) {
    for (const [materialId, quantity] of Object.entries(entry.yield || {})) {
      if (Object.hasOwn(totals, materialId)) totals[materialId] += Math.max(0, Number(quantity) || 0);
    }
  }
  return Object.fromEntries(Object.entries(totals).filter(([, quantity]) => quantity > 0));
}

async function inventorySalvageRows(client, steamId, instanceIds, { lock = false } = {}) {
  const inventory = await client.query(
    `SELECT id, instance_id, item_id, status, source, wear_float, wear_class, item_quality,
            favorite, protected, binding, mastery_level
     FROM user_inventory
     WHERE steam_id = $1 AND instance_id = ANY($2::uuid[]) AND status = 'active' AND quantity = 1
     ${lock ? 'FOR UPDATE' : ''}`,
    [steamId, instanceIds]
  );
  if (inventory.rows.length !== instanceIds.length) throw new Error('One or more items are no longer available');
  const loadout = await client.query(
    `SELECT ball_item_id, trail_item_id, cue_item_id, cue_ball_item_id, felt_item_id
     FROM user_loadout WHERE steam_id = $1`,
    [steamId]
  );
  const equipped = new Set(Object.values(loadout.rows[0] || {}).filter(Boolean));
  return inventory.rows.map(row => {
    const item = getArcadeItem(row.item_id);
    if (!item || !isEconomyInventoryItem(row.item_id)) throw new Error('Only durable Arcade and connected-game items can be salvaged');
    if (equipped.has(row.item_id)) throw new Error(`${inventoryItemName(item)} is equipped; unequip it first`);
    if (row.favorite || row.protected) throw new Error(`${inventoryItemName(item)} is favorite or protected`);
    if (row.binding !== 'unbound') throw new Error(`${inventoryItemName(item)} is bound and cannot be salvaged`);
    if (isPermanentQuality(row.item_quality)) throw new Error('Genuine and Vintage artifacts are preserved from salvage');
    return {
      instanceId: row.instance_id,
      itemId: row.item_id,
      name: inventoryItemName(item),
      rarity: item.rarity || 'Common',
      yield: inventorySalvageYield(item, row)
    };
  }).sort((a, b) => String(a.instanceId).localeCompare(String(b.instanceId)));
}

app.get('/api/inventory/overview', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    const [materialsResult, discoveriesResult, workshopResult, eventsResult] = await Promise.all([
      pool.query('SELECT material_id, quantity FROM inventory_materials WHERE steam_id = $1', [req.steamId]),
      pool.query(
        `SELECT item_id, first_acquired_at, last_acquired_at, acquisition_count, crafted_count, salvaged_count, mastery_peak
         FROM inventory_discoveries WHERE steam_id = $1 ORDER BY last_acquired_at DESC`,
        [req.steamId]
      ),
      pool.query(
        `SELECT xp, level, total_salvaged, total_crafted, updated_at
         FROM inventory_workshop_progress WHERE steam_id = $1`,
        [req.steamId]
      ),
      pool.query(
        `SELECT instance_id, item_id, event_type, event_data, created_at
         FROM inventory_events WHERE steam_id = $1 ORDER BY created_at DESC LIMIT 20`,
        [req.steamId]
      )
    ]);
    const discovered = new Map(discoveriesResult.rows.map(row => [row.item_id, row]));
    const catalog = ARCADE_CATALOG.filter(item => !DEFAULT_ARCADE_ITEM_IDS.has(item.id) && item.storeHidden !== true && item.cryptoDonationOnly !== true);
    const collectionMap = new Map();
    for (const item of catalog) {
      const domain = inventoryDomain(item);
      const collection = collectionMap.get(domain) || { id: domain.toLowerCase(), name: domain, discovered: 0, mastered: 0, total: 0 };
      const discovery = discovered.get(item.id);
      collection.total += 1;
      if (discovery) collection.discovered += 1;
      if (Number(discovery?.mastery_peak) >= 10) collection.mastered += 1;
      collectionMap.set(domain, collection);
    }
    const materials = normalizedMaterialBalances(materialsResult.rows);
    const workshop = workshopResult.rows[0] || { xp: 0, level: 1, total_salvaged: 0, total_crafted: 0, updated_at: null };
    res.json({
      materials: Object.values(INVENTORY_MATERIAL_DEFINITIONS).map(definition => ({ ...definition, quantity: materials[definition.id] || 0 })),
      recipes: INVENTORY_RECIPES.map(recipe => ({
        ...recipe,
        output: { ...recipe.output, name: inventoryItemName(getArcadeItem(recipe.output.itemId) || { id: recipe.output.itemId }) }
      })),
      workshop: { ...workshop, level: inventoryWorkshopLevel(workshop.xp) },
      codex: {
        discovered: discovered.size,
        total: catalog.length,
        collections: [...collectionMap.values()],
        entries: discoveriesResult.rows
      },
      recentEvents: eventsResult.rows
    });
  } catch (err) {
    logEndpointError(req, err, 'Inventory overview failed');
    res.status(500).json({ error: 'Failed to fetch inventory overview' });
  }
});

app.patch('/api/inventory/:instanceId/preferences', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`inventory-preferences:${req.steamId}`, 60 * 1000, 60)) return res.status(429).json({ error: 'Inventory preferences are updating too quickly' });
  const instanceId = cleanAuctionId(req.params.instanceId);
  if (!instanceId) return res.status(400).json({ error: 'Invalid inventory instance' });
  const updates = [];
  const values = [req.steamId, instanceId];
  if (typeof req.body?.favorite === 'boolean') {
    values.push(req.body.favorite);
    updates.push(`favorite = $${values.length}`);
  }
  if (typeof req.body?.protected === 'boolean') {
    values.push(req.body.protected);
    updates.push(`protected = $${values.length}`);
  }
  if (Object.hasOwn(req.body || {}, 'nickname')) {
    const nickname = String(req.body.nickname || '').trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 32) || null;
    values.push(nickname);
    updates.push(`nickname = $${values.length}`);
  }
  if (!updates.length) return res.status(400).json({ error: 'Choose a preference to update' });
  try {
    const result = await pool.query(
      `UPDATE user_inventory SET ${updates.join(', ')}, updated_at = NOW()
       WHERE steam_id = $1 AND instance_id = $2 AND status = 'active'
       RETURNING *`,
      values
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Inventory item not found' });
    res.json({ success: true, item: inventoryState(result.rows[0]) });
  } catch (err) {
    logEndpointError(req, err, 'Inventory preference update failed');
    res.status(500).json({ error: 'Failed to update inventory preferences' });
  }
});

app.post('/api/inventory/salvage/quote', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`inventory-salvage-quote:${req.steamId}`, 60 * 1000, 20)) return res.status(429).json({ error: 'Salvage quotes are being requested too quickly' });
  const instanceIds = [...new Set((Array.isArray(req.body?.instanceIds) ? req.body.instanceIds : [])
    .map(cleanAuctionId).filter(Boolean))].slice(0, 25);
  if (!instanceIds.length) return res.status(400).json({ error: 'Choose at least one item to salvage' });
  try {
    const entries = await inventorySalvageRows(pool, req.steamId, instanceIds);
    const totals = normalizedSalvageTotals(entries);
    const expiresAt = Date.now() + 5 * 60 * 1000;
    const quote = { steamId: req.steamId, expiresAt, entries, totals };
    res.json({ entries, totals, expiresAt, confirmation: 'SALVAGE', quoteToken: signInventoryQuote(quote) });
  } catch (err) {
    logEndpointError(req, err, 'Inventory salvage quote failed');
    res.status(400).json({ error: err.message || 'Could not quote salvage' });
  }
});

app.post('/api/inventory/salvage/commit', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`inventory-salvage-commit:${req.steamId}`, 60 * 1000, 10)) return res.status(429).json({ error: 'Salvage is being committed too quickly' });
  if (String(req.body?.confirmation || '').trim().toUpperCase() !== 'SALVAGE') return res.status(400).json({ error: 'Type SALVAGE to confirm' });
  const quote = readInventoryQuote(req.body?.quoteToken, req.steamId);
  if (!quote || !Array.isArray(quote.entries) || !quote.entries.length) return res.status(400).json({ error: 'Salvage quote is invalid or expired' });
  const instanceIds = quote.entries.map(entry => cleanAuctionId(entry.instanceId)).filter(Boolean);
  if (instanceIds.length !== quote.entries.length) return res.status(400).json({ error: 'Salvage quote is invalid' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [`inventory-workshop:${req.steamId}`]);
    if (!lock.rows[0]?.locked) throw new Error('Workshop update already in progress');
    const entries = await inventorySalvageRows(client, req.steamId, instanceIds, { lock: true });
    const totals = normalizedSalvageTotals(entries);
    if (JSON.stringify(entries) !== JSON.stringify(quote.entries) || JSON.stringify(totals) !== JSON.stringify(quote.totals)) {
      throw new Error('Items changed after the quote; request a new quote');
    }
    await client.query('DELETE FROM user_inventory WHERE steam_id = $1 AND instance_id = ANY($2::uuid[])', [req.steamId, instanceIds]);
    for (const [materialId, quantity] of Object.entries(totals)) {
      await client.query(
        `INSERT INTO inventory_materials (steam_id, material_id, quantity)
         VALUES ($1, $2, $3)
         ON CONFLICT (steam_id, material_id) DO UPDATE
         SET quantity = inventory_materials.quantity + EXCLUDED.quantity, updated_at = NOW()`,
        [req.steamId, materialId, quantity]
      );
    }
    for (const entry of entries) {
      await client.query(
        `UPDATE inventory_discoveries SET salvaged_count = salvaged_count + 1
         WHERE steam_id = $1 AND item_id = $2`,
        [req.steamId, entry.itemId]
      );
      await client.query(
        `INSERT INTO inventory_events (steam_id, instance_id, item_id, event_type, event_data)
         VALUES ($1, $2, $3, 'salvaged', $4::jsonb)`,
        [req.steamId, entry.instanceId, entry.itemId, JSON.stringify({ yield: entry.yield })]
      );
    }
    const xpGain = entries.reduce((sum, entry) => sum + Math.max(1, INVENTORY_RARITY_VALUE.get(entry.rarity) || 1), 0);
    await client.query(
      `INSERT INTO inventory_workshop_progress (steam_id, xp, level, total_salvaged)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (steam_id) DO UPDATE
       SET xp = inventory_workshop_progress.xp + EXCLUDED.xp,
           level = LEAST(100, 1 + FLOOR(SQRT((inventory_workshop_progress.xp + EXCLUDED.xp) / 20.0)))::integer,
           total_salvaged = inventory_workshop_progress.total_salvaged + EXCLUDED.total_salvaged,
           updated_at = NOW()`,
      [req.steamId, xpGain, inventoryWorkshopLevel(xpGain), entries.length]
    );
    const balancesResult = await client.query('SELECT material_id, quantity FROM inventory_materials WHERE steam_id = $1', [req.steamId]);
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    clearPublicProfileCache(req.steamId);
    res.json({ success: true, salvaged: entries.length, materials: normalizedMaterialBalances(balancesResult.rows), gained: totals });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Inventory salvage commit failed');
    res.status(err.message === 'Workshop update already in progress' ? 409 : 400).json({ error: err.message || 'Salvage failed' });
  } finally {
    client.release();
  }
});

app.post('/api/inventory/workshop/craft', requireUser, async (req, res) => {
  setNoStore(res);
  if (!rateLimit(`inventory-craft:${req.steamId}`, 60 * 1000, 20)) return res.status(429).json({ error: 'Workshop crafting is cooling down' });
  const recipe = INVENTORY_RECIPES.find(candidate => candidate.id === String(req.body?.recipeId || ''));
  const quantity = Math.max(1, Math.min(10, Math.floor(Number(req.body?.quantity) || 1)));
  if (!recipe) return res.status(400).json({ error: 'Unknown workshop recipe' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [`inventory-workshop:${req.steamId}`]);
    if (!lock.rows[0]?.locked) throw new Error('Workshop update already in progress');
    const progressResult = await client.query(
      `SELECT xp, level FROM inventory_workshop_progress WHERE steam_id = $1 FOR UPDATE`,
      [req.steamId]
    );
    const workshopLevel = inventoryWorkshopLevel(progressResult.rows[0]?.xp || 0);
    if (workshopLevel < recipe.level) throw new Error(`Workshop level ${recipe.level} is required`);
    const materialsResult = await client.query(
      `SELECT material_id, quantity FROM inventory_materials WHERE steam_id = $1 FOR UPDATE`,
      [req.steamId]
    );
    const balances = normalizedMaterialBalances(materialsResult.rows);
    for (const [materialId, cost] of Object.entries(recipe.costs)) {
      const totalCost = cost * quantity;
      if ((balances[materialId] || 0) < totalCost) throw new Error(`Not enough ${INVENTORY_MATERIAL_DEFINITIONS[materialId].name}`);
    }
    for (const [materialId, cost] of Object.entries(recipe.costs)) {
      await client.query(
        `UPDATE inventory_materials SET quantity = quantity - $3, updated_at = NOW()
         WHERE steam_id = $1 AND material_id = $2`,
        [req.steamId, materialId, cost * quantity]
      );
    }
    const outputQuantity = recipe.output.quantity * quantity;
    const granted = await grantInventoryItem(client, req.steamId, recipe.output.itemId, outputQuantity, `workshop:${recipe.id}`, {
      quality: 'genuine', wearClass: 'none', acquisitionSeason: 'Workshop Era',
      provenance: { origin: 'workshop', recipeId: recipe.id, crafter: req.steamId }
    });
    await client.query(
      `UPDATE inventory_discoveries SET crafted_count = crafted_count + $3
       WHERE steam_id = $1 AND item_id = $2`,
      [req.steamId, recipe.output.itemId, outputQuantity]
    );
    const xpGain = 5 * quantity + Object.values(recipe.costs).reduce((sum, cost) => sum + cost, 0) * quantity;
    await client.query(
      `INSERT INTO inventory_workshop_progress (steam_id, xp, level, total_crafted)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (steam_id) DO UPDATE
       SET xp = inventory_workshop_progress.xp + EXCLUDED.xp,
           level = LEAST(100, 1 + FLOOR(SQRT((inventory_workshop_progress.xp + EXCLUDED.xp) / 20.0)))::integer,
           total_crafted = inventory_workshop_progress.total_crafted + EXCLUDED.total_crafted,
           updated_at = NOW()`,
      [req.steamId, xpGain, inventoryWorkshopLevel(xpGain), outputQuantity]
    );
    await client.query(
      `INSERT INTO inventory_events (steam_id, item_id, event_type, event_data)
       VALUES ($1, $2, 'crafted', $3::jsonb)`,
      [req.steamId, recipe.output.itemId, JSON.stringify({ recipeId: recipe.id, quantity: outputQuantity })]
    );
    const updatedMaterials = await client.query('SELECT material_id, quantity FROM inventory_materials WHERE steam_id = $1', [req.steamId]);
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    clearPublicProfileCache(req.steamId);
    res.json({
      success: true,
      recipeId: recipe.id,
      output: { itemId: recipe.output.itemId, quantity: outputQuantity, instances: granted },
      materials: normalizedMaterialBalances(updatedMaterials.rows)
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Inventory workshop craft failed');
    res.status(err.message === 'Workshop update already in progress' ? 409 : 400).json({ error: err.message || 'Crafting failed' });
  } finally {
    client.release();
  }
});

app.get('/api/inventory', requireUser, async (req, res) => {
  const steamId = req.steamId;
  try {
    const result = await pool.query(`
      SELECT id, instance_id, item_id, quantity, status, source, wear_float, acquisition_float,
             wear_class, repair_count, item_quality, paint_index, paint_seed, acquisition_season, acquired_at, updated_at,
             favorite, protected, nickname, binding, mastery_xp, mastery_level, use_count, traits, provenance, last_used_at, broken_at
      FROM user_inventory
      WHERE steam_id = $1 AND status = 'active' AND quantity > 0 AND item_id NOT IN ('clash', 'defaultCue', 'defaultCueBall', 'greenFelt')
      ORDER BY acquired_at DESC
    `, [steamId]);
    const loadout = await pool.query(
      'SELECT ball_item_id, trail_item_id, cue_item_id, cue_ball_item_id, felt_item_id FROM user_loadout WHERE steam_id = $1',
      [steamId]
    );
    
    res.json({ inventory: result.rows, loadout: loadout.rows[0] || { ball_item_id: 'clash', trail_item_id: 'none', cue_item_id: 'defaultCue', cue_ball_item_id: 'defaultCueBall', felt_item_id: 'greenFelt' } });
  } catch (err) {
    logEndpointError(req, err, 'Inventory list failed');
    res.status(500).json({ error: 'Failed to fetch inventory' });
  }
});

app.post('/api/inventory/equip', requireUser, async (req, res) => {
  const steamId = req.steamId;
  const itemId = cleanItemId(req.body.itemId);
  const slot = String(req.body.slot || '').replace(/[^a-z_]/g, '').slice(0, 20);
  if (!itemId) return res.status(400).json({ error: 'Missing item ID' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const slotColumns = {
      ball: 'ball_item_id',
      trail: 'trail_item_id',
      cue: 'cue_item_id',
      cue_ball: 'cue_ball_item_id',
      felt: 'felt_item_id'
    };
    if (!slotColumns[slot]) throw new Error('Invalid loadout slot');
    const normalizedSlot = slot;
    const defaultSlotItems = {
      ball: 'clash',
      trail: 'none',
      cue: 'defaultCue',
      cue_ball: 'defaultCueBall',
      felt: 'greenFelt'
    };
    if (itemId !== 'none' && !isItemAllowedForSlot(itemId, normalizedSlot)) {
      throw new Error('Item does not fit that loadout slot');
    }
    const defaultAllowed = itemId === defaultSlotItems[normalizedSlot];
    const ownsItem = defaultAllowed ? { rows: [{ item_id: itemId }] } : await client.query(
      `SELECT item_id FROM user_inventory
       WHERE steam_id = $1 AND item_id = $2 AND status = $3 AND quantity > 0
         AND (wear_class <> 'wear' OR wear_float < 1)
       FOR UPDATE`,
      [steamId, itemId, 'active']
    );
    if (ownsItem.rows.length === 0) {
      throw new Error('Item not found in inventory');
    }
    const column = slotColumns[normalizedSlot];
    await client.query(`
      INSERT INTO user_loadout (steam_id, ${column})
      VALUES ($1, $2)
      ON CONFLICT (steam_id) DO UPDATE SET ${column} = EXCLUDED.${column}, updated_at = NOW()
    `, [steamId, itemId]);
    
    await client.query('COMMIT');
    const loadout = await pool.query('SELECT ball_item_id, trail_item_id, cue_item_id, cue_ball_item_id, felt_item_id FROM user_loadout WHERE steam_id = $1', [steamId]);
    res.json({ success: true, equipped: itemId, loadout: loadout.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    const invalidRequest = /Invalid loadout slot|does not fit|not found in inventory/.test(err.message);
    if (!invalidRequest) logEndpointError(req, err, 'Inventory equip failed');
    res.status(invalidRequest ? 400 : 500).json({ error: invalidRequest ? err.message : 'Failed to equip item' });
  } finally {
    client.release();
  }
});

app.post('/api/inventory/repair', requireUser, async (req, res) => {
  setNoStore(res);
  const itemId = cleanItemId(req.body.itemId);
  const useKit = req.body.useKit === true;
  const instanceId = req.body.instanceId ? cleanAuctionId(req.body.instanceId) : null;
  if (req.body.instanceId && !instanceId) return res.status(400).json({ error: 'Invalid inventory instance' });
  const item = getArcadeItem(itemId);
  if (!item || item.repairable === false || ['utility', 'idler_utility', 'scratcher', 'lottery_ticket'].includes(item.type) || DEFAULT_ARCADE_ITEM_IDS.has(itemId)) {
    return res.status(400).json({ error: 'That item does not need repairs' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [req.steamId]);
    if (!lock.rows[0]?.locked) throw new Error('Inventory update already in progress');
    const inventory = await client.query(
      `SELECT id, instance_id, wear_float, acquisition_float, wear_class, repair_count, item_quality, broken_at FROM user_inventory
       WHERE steam_id = $1 AND item_id = $2 AND status = 'active' AND quantity > 0
         AND ($3::uuid IS NULL OR instance_id = $3::uuid)
       ORDER BY acquired_at ASC
       LIMIT 1
       FOR UPDATE`,
      [req.steamId, itemId, instanceId]
    );
    if (!inventory.rows.length) throw new Error('Item not found in inventory');
    const wearFloat = Math.max(0, Math.min(1, Number(inventory.rows[0].wear_float) || 0));
    if (inventory.rows[0].wear_class !== 'wear' || !isStandardWearQuality(inventory.rows[0].item_quality)) throw new Error('Genuine, Vintage, and default items do not use repairs');
    if (wearFloat <= 0) throw new Error('That item is already Factory New');
    let cost = 0;
    let kitsRemaining = null;
    if (useKit) {
      await consumeInventoryItem(client, req.steamId, 'repairKit', 'active');
      const kits = await client.query(
        `SELECT COALESCE(SUM(quantity), 0) AS quantity FROM user_inventory
         WHERE steam_id = $1 AND item_id = 'repairKit' AND status = 'active'`,
        [req.steamId]
      );
      kitsRemaining = Number(kits.rows[0]?.quantity) || 0;
    } else {
      cost = repairCostForWear(item, wearFloat);
      const player = await ensurePlayer(client, req.steamId);
      const balance = Number(player.balance) || 0;
      ensureBalanceReserve(balance, cost, 'Insufficient balance for repair');
      await client.query('UPDATE players SET balance = balance - $1 WHERE steam_id = $2', [cost, req.steamId]);
      await client.query(
        'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
        [req.steamId, -cost, `arcade_repair:${itemId}`]
      );
    }
    const refurbishedFloat = 0.06;
    await client.query(
      'UPDATE user_inventory SET wear_float = $2, broken_at = NULL, repair_count = repair_count + 1, updated_at = NOW() WHERE id = $1',
      [inventory.rows[0].id, refurbishedFloat]
    );
    const balanceRow = await client.query('SELECT balance FROM players WHERE steam_id = $1', [req.steamId]);
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({
      success: true,
      itemId,
      instanceId: inventory.rows[0].instance_id,
      wearFloat: refurbishedFloat,
      repairCount: (Number(inventory.rows[0].repair_count) || 0) + 1,
      cost,
      usedKit: useKit,
      kitsRemaining,
      new_balance: Number(balanceRow.rows[0]?.balance) || 0
    });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Inventory repair failed');
    res.status(err.message === 'Inventory update already in progress' ? 409 : 400).json({ error: err.message || 'Repair failed' });
  } finally {
    client.release();
  }
});

function tradeUpCondition(row) {
  const quality = qualityParts(row.item_quality || 'standard');
  if (quality.base === 'vintage' || quality.base === 'genuine') return 'Factory New';
  const value = Math.max(0, Math.min(1, Number(row.wear_float) || 0));
  if (value >= 1) return 'Broken';
  if ((Number(row.repair_count) || 0) > 0 && value < 0.15) return 'Refurbished';
  if (value < 0.07) return 'Factory New';
  if (value < 0.15) return 'Minimal Wear';
  if (value < 0.38) return 'Field Tested';
  if (value < 0.45) return 'Well Worn';
  return 'Battle Scarred';
}

function randomFloatForCondition(condition) {
  const ranges = {
    'Factory New': [0.001, 0.06999],
    'Refurbished': [0.06, 0.06999],
    'Minimal Wear': [0.07, 0.14999],
    'Field Tested': [0.15, 0.37999],
    'Well Worn': [0.38, 0.44999],
    'Battle Scarred': [0.45, 0.99999],
    Broken: [1, 1]
  };
  const [minimum, maximum] = ranges[condition] || ranges['Field Tested'];
  return Number((minimum + Math.random() * (maximum - minimum)).toFixed(5));
}

app.post('/api/inventory/trade-up', requireUser, async (req, res) => {
  setNoStore(res);
  const signature = String(req.body.signature || '').trim();
  if (req.body.consent !== true || !signature) return res.status(400).json({ error: 'Accept and sign the Trade Up Contract' });
  const instanceIds = [...new Set((Array.isArray(req.body.instanceIds) ? req.body.instanceIds : [])
    .map(cleanAuctionId).filter(Boolean))];
  if (instanceIds.length !== 5) return res.status(400).json({ error: 'Select exactly five unique inventory items' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [`trade-up:${req.steamId}`]);
    if (!lock.rows[0]?.locked) throw new Error('A trade-up is already in progress');
    const signer = await client.query('SELECT username FROM players WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
    const username = String(signer.rows[0]?.username || '').trim();
    if (!username || signature.toLocaleLowerCase() !== username.toLocaleLowerCase()) throw new Error('Contract signature must match your username');
    const inventory = await client.query(
      `SELECT id, instance_id, item_id, wear_float, acquisition_float, wear_class,
              repair_count, item_quality, paint_index, paint_seed
       FROM user_inventory
       WHERE steam_id = $1 AND status = 'active' AND quantity = 1
         AND instance_id = ANY($2::uuid[])
       FOR UPDATE`,
      [req.steamId, instanceIds]
    );
    if (inventory.rows.length !== 5) throw new Error('One or more selected items are no longer available');
    const items = inventory.rows.map(row => getArcadeItem(row.item_id));
    if (items.some((item, index) => !item || ['utility', 'idler_utility', 'scratcher', 'lottery_ticket'].includes(item.type) || !isTradeableArcadeItem(inventory.rows[index].item_id))) {
      throw new Error('Defaults, utilities, and non-tradeable items cannot be traded up');
    }
    const tiers = items.map(item => TRADE_UP_RARITY_TIERS.get(item.rarity));
    if (tiers.some(tier => !Number.isInteger(tier)) || !tiers.every(tier => tier === tiers[0])) {
      throw new Error('All five items must share the same rarity tier');
    }
    const nextTier = [...TRADE_UP_RARITY_TIERS.values()].filter(tier => tier > tiers[0]).sort((a, b) => a - b)[0];
    if (!Number.isInteger(nextTier)) throw new Error('Twilight items are already the highest trade-up tier');
    const candidates = ARCADE_CATALOG.filter(item =>
      TRADE_UP_RARITY_TIERS.get(item.rarity) === nextTier
      && !['utility', 'idler_utility', 'scratcher', 'lottery_ticket'].includes(item.type)
      && isTradeableArcadeItem(item.id)
    );
    if (!candidates.length) throw new Error('No catalog item exists in the next rarity tier');
    const outputItem = candidates[Math.floor(Math.random() * candidates.length)];
    const conditions = inventory.rows.map(tradeUpCondition);
    const allSameCondition = conditions.every(condition => condition === conditions[0]);
    const allVintage = inventory.rows.every(row => qualityParts(row.item_quality).base === 'vintage');
    const allGenuine = inventory.rows.every(row => qualityParts(row.item_quality).base === 'genuine');
    const allHaunted = inventory.rows.every(row => qualityParts(row.item_quality).haunted);
    const outputQuality = composeQuality(allVintage ? 'vintage' : allGenuine ? 'genuine' : 'standard', allHaunted);
    let outputFloat = 0;
    let repairCount = 0;
    if (qualityParts(outputQuality).base === 'standard') {
      if (allSameCondition && conditions[0] === 'Factory New') {
        outputFloat = 0;
      } else if (allSameCondition && !['Vintage', 'Genuine'].includes(conditions[0])) {
        outputFloat = randomFloatForCondition(conditions[0]);
        repairCount = conditions[0] === 'Refurbished' ? 1 : 0;
      } else {
        const floats = inventory.rows.map(row => isPermanentQuality(row.item_quality)
          ? Math.max(0, Math.min(1, Number(row.acquisition_float) || 0))
          : Math.max(0, Math.min(1, Number(row.wear_float) || 0)));
        const average = floats.reduce((sum, value) => sum + value, 0) / floats.length;
        const spread = Math.max(...floats) - Math.min(...floats);
        outputFloat = Number(Math.max(0.001, Math.min(1, average + Math.random() * spread * 0.2)).toFixed(5));
      }
    }
    await client.query('DELETE FROM user_inventory WHERE id = ANY($1::bigint[])', [inventory.rows.map(row => row.id)]);
    const [output] = await grantInventoryItem(client, req.steamId, outputItem.id, 1, 'inventory_trade_up', {
      quality: outputQuality,
      wearFloat: outputFloat,
      acquisitionFloat: outputFloat,
      repairCount
    });
    await client.query(
      `INSERT INTO inventory_trade_up_contracts
       (steam_id, signer_username, input_instance_ids, input_snapshot, output_instance_id, output_snapshot)
       VALUES ($1, $2, $3::uuid[], $4::jsonb, $5::uuid, $6::jsonb)`,
      [req.steamId, username, instanceIds, JSON.stringify(inventory.rows), output?.instanceId || null,
        JSON.stringify({ itemId: outputItem.id, rarity: outputItem.rarity, quality: outputQuality,
          condition: tradeUpCondition({ item_quality: outputQuality, wear_float: outputFloat, repair_count: repairCount }) })]
    );
    await incrementSeasonStats(client, req.steamId, { trade_ups: 1 });
    await client.query('COMMIT');
    clearPublicProfileCache(req.steamId);
    res.json({ success: true, item: outputItem, instance: output, consumed: instanceIds, inputConditions: conditions });
  } catch (err) {
    await client.query('ROLLBACK');
    const status = /already in progress/i.test(err.message) ? 409 : 400;
    logEndpointError(req, err, 'Inventory trade-up failed');
    res.status(status).json({ error: err.message || 'Trade-up failed' });
  } finally {
    client.release();
  }
});

app.get('/api/promos/redemptions', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    const result = await pool.query(
      `SELECT code, reward_snapshot, redeemed_at
       FROM promo_code_redemptions
       WHERE steam_id = $1
       ORDER BY redeemed_at DESC
       LIMIT 50`,
      [req.steamId]
    );
    res.json({ redemptions: result.rows });
  } catch (err) {
    logEndpointError(req, err, 'Promo redemption history failed');
    res.status(500).json({ error: 'Could not load promo history' });
  }
});

app.post('/api/promos/redeem', requireUser, async (req, res) => {
  setNoStore(res);
  const code = String(req.body.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,40}$/.test(code)) return res.status(400).json({ error: 'Invalid promo code' });
  const codeHash = hashPromoCode(code);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [`promo:${req.steamId}:${codeHash}`]);
    if (!lock.rows[0]?.locked) throw new Error('Promo redemption is already in progress');
    const promoResult = await client.query(
      `SELECT *
       FROM promo_codes
       WHERE code_hash = $1 OR (code_hash IS NULL AND code = $2)
       ORDER BY CASE WHEN code_hash = $1 THEN 0 ELSE 1 END
       LIMIT 1
       FOR UPDATE`,
      [codeHash, code]
    );
    if (!promoResult.rows.length) throw new Error('Promo code not found');
    const promo = promoResult.rows[0];
    const promoCodeKey = String(promo.code || code).trim() || codeHash;
    const now = Date.now();
    if (!promo.active) throw new Error('Promo code is inactive');
    if (promo.starts_at && new Date(promo.starts_at).getTime() > now) throw new Error('Promo code is not active yet');
    if (promo.ends_at && new Date(promo.ends_at).getTime() <= now) throw new Error('Promo code has expired');
    const accountCountResult = await client.query(
      'SELECT COUNT(*)::integer AS count FROM promo_code_redemptions WHERE code = $1 AND steam_id = $2',
      [promoCodeKey, req.steamId]
    );
    const accountCount = Number(accountCountResult.rows[0]?.count) || 0;
    const perAccountLimit = Number(promo.per_account_limit);
    if (Number.isFinite(perAccountLimit) && perAccountLimit > 0 && accountCount >= perAccountLimit) {
      throw new Error('Promo code already redeemed on this account');
    }
    if (promo.max_redemptions !== null) {
      const globalCountResult = await client.query('SELECT COUNT(*)::integer AS count FROM promo_code_redemptions WHERE code = $1', [promoCodeKey]);
      if ((Number(globalCountResult.rows[0]?.count) || 0) >= Number(promo.max_redemptions)) throw new Error('Promo code redemption limit reached');
    }
    const rewardCoins = Math.max(0, Number(promo.reward_coins) || 0);
    const rewardItemId = promo.reward_item_id ? cleanItemId(promo.reward_item_id) : null;
    const rewardQuantity = rewardItemId ? Math.max(1, Math.min(100, Number(promo.reward_quantity) || 1)) : 0;
    const rewardQuality = normalizeItemQuality(promo.reward_quality, 'genuine');
    const configuredBundle = Array.isArray(promo.reward_items) ? promo.reward_items : [];
    const rewardItems = configuredBundle.map((entry) => {
      const itemId = cleanItemId(typeof entry === 'string' ? entry : entry?.itemId || entry?.id);
      return itemId ? {
        itemId,
        quantity: Math.max(1, Math.min(10, Number(entry?.quantity) || 1)),
        quality: normalizeItemQuality(entry?.quality, rewardQuality)
      } : null;
    }).filter(Boolean).slice(0, 150);
    if (!rewardCoins && !rewardItemId && !rewardItems.length) throw new Error('Promo code has no configured reward');
    if (rewardItemId && !getArcadeItem(rewardItemId)) throw new Error('Promo item is not in the Arcade catalog');
    if (rewardItems.some(reward => !getArcadeItem(reward.itemId) || DEFAULT_ARCADE_ITEM_IDS.has(reward.itemId))) {
      throw new Error('Promo bundle contains an unavailable Arcade item');
    }
    const rewardSnapshot = {
      coins: rewardCoins,
      itemId: rewardItemId,
      quantity: rewardQuantity,
      quality: rewardItemId ? rewardQuality : null,
      items: rewardItems
    };
    await client.query(
      `INSERT INTO promo_code_redemptions (code, steam_id, redemption_number, reward_snapshot)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [promoCodeKey, req.steamId, accountCount + 1, JSON.stringify(rewardSnapshot)]
    );
    let newBalance = null;
    if (rewardCoins > 0) {
      const player = await ensurePlayer(client, req.steamId);
      newBalance = (Number(player.balance) || 0) + rewardCoins;
      await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
      await client.query(
        'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
        [req.steamId, rewardCoins, `promo:${promoCodeKey}`]
      );
    }
    let grantedItems = [];
    if (rewardItemId) {
      grantedItems = await grantInventoryItem(client, req.steamId, rewardItemId, rewardQuantity, `promo:${promoCodeKey}`, { quality: rewardQuality });
    }
    for (const reward of rewardItems) {
      const granted = await grantInventoryItem(client, req.steamId, reward.itemId, reward.quantity, `promo:${promoCodeKey}`, { quality: reward.quality });
      grantedItems.push(...granted.map(instance => ({ ...instance, itemId: reward.itemId })));
    }
    await incrementSeasonStats(client, req.steamId, { promo_redemptions: 1 });
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    clearPublicProfileCache(req.steamId);
    res.json({ success: true, code: promoCodeKey, reward: rewardSnapshot, new_balance: newBalance, items: grantedItems });
  } catch (err) {
    await client.query('ROLLBACK');
    const busy = /already in progress/i.test(err.message);
    const knownError = busy || /not found|inactive|expired|not active yet|already redeemed|limit reached|no configured reward|not in the Arcade catalog|bundle contains/i.test(err.message);
    if (!knownError) logEndpointError(req, err, 'Promo redemption failed');
    res.status(busy ? 409 : knownError ? 400 : 500).json({ error: knownError ? err.message : 'Promo redemption failed' });
  } finally {
    client.release();
  }
});

app.get('/api/auction', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const [listings, orders] = await Promise.all([
      pool.query(`
        SELECT al.id, al.seller_steam_id, al.item_id, al.inventory_instance_id, al.price, al.status, al.created_at,
               COALESCE(ui.wear_float, 0) AS wear_float,
               ui.acquisition_float, COALESCE(ui.wear_class, 'vintage') AS wear_class,
               COALESCE(ui.repair_count, 0) AS repair_count,
               COALESCE(ui.item_quality, 'vintage') AS item_quality,
               COALESCE(ui.paint_index, 0) AS paint_index,
               COALESCE(ui.paint_seed, 0) AS paint_seed,
               COALESCE(ui.mastery_xp, 0) AS mastery_xp,
               COALESCE(ui.mastery_level, 1) AS mastery_level,
               COALESCE(ui.use_count, 0) AS use_count,
               ui.nickname, ui.provenance, ui.last_used_at
        FROM auction_listings al
        LEFT JOIN LATERAL (
          SELECT candidate.* FROM user_inventory candidate
          WHERE candidate.steam_id = al.seller_steam_id
            AND candidate.item_id = al.item_id
            AND candidate.status = 'listed'
            AND (al.inventory_instance_id IS NULL OR candidate.instance_id = al.inventory_instance_id)
          ORDER BY candidate.updated_at DESC LIMIT 1
        ) ui ON true
        WHERE al.status = 'active'
        ORDER BY al.created_at DESC LIMIT 200
      `),
      pool.query(`SELECT id, buyer_steam_id, item_id, price, status, escrowed, created_at FROM buy_orders WHERE status = 'active' ORDER BY created_at DESC LIMIT 200`)
    ]);
    res.json({ listings: listings.rows, orders: orders.rows });
  } catch (err) {
    logEndpointError(req, err, 'Auction house load failed');
    res.status(500).json({ error: 'Failed to fetch auction house' });
  }
});

app.post('/api/auction/list', requireUser, async (req, res) => {
  setNoStore(res);
  const itemId = cleanItemId(req.body.itemId);
  let price;
  try {
    price = requestedCoinAmount(req.body.price, { label: 'Listing price' });
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid item or price' });
  }
  const inventoryInstanceId = req.body.inventoryInstanceId ? cleanAuctionId(req.body.inventoryInstanceId) : null;
  if (req.body.inventoryInstanceId && !inventoryInstanceId) return res.status(400).json({ error: 'Invalid inventory instance' });
  if (!itemId || !Number.isFinite(price) || price <= 0 || price > 1000000) return res.status(400).json({ error: 'Invalid item or price' });
  if (!isAuctionableArcadeItem(itemId)) return res.status(400).json({ error: 'That Arcade item cannot be listed' });
  const fee = normalizeCoinAmount(price * 0.05, ECONOMY_MIN_AMOUNT);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [req.steamId]);
    if (!lock.rows[0]?.locked) throw new Error('Busy');
    const player = await ensurePlayer(client, req.steamId);
    const balance = parseFloat(player.balance) || 0;
    ensureBalanceReserve(balance, fee, 'Insufficient balance for listing fee');
    await client.query('UPDATE players SET balance = balance - $1 WHERE steam_id = $2', [fee, req.steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, -fee, 'auction_listing_fee']);
    const moved = await moveInventoryItem(client, req.steamId, itemId, 'active', 'listed', 'auction_escrow', inventoryInstanceId);
    const listing = await client.query(
      `INSERT INTO auction_listings (seller_steam_id, item_id, inventory_instance_id, price) VALUES ($1, $2, $3, $4) RETURNING *`,
      [req.steamId, itemId, moved.instanceId, price]
    );
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, listing: listing.rows[0], fee, new_balance: balance - fee });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Auction listing creation failed');
    res.status(err.message === 'Busy' ? 409 : 400).json({ error: err.message || 'Failed to create listing' });
  } finally {
    client.release();
  }
});

app.post('/api/auction/cancel-listing', requireUser, async (req, res) => {
  setNoStore(res);
  const listingId = cleanAuctionId(req.body.id);
  if (!listingId) return res.status(400).json({ error: 'Invalid listing id' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const listing = await client.query(`SELECT * FROM auction_listings WHERE id = $1 AND seller_steam_id = $2 AND status = 'active' FOR UPDATE`, [listingId, req.steamId]);
    if (listing.rows.length === 0) throw new Error('Listing not found');
    await client.query(`UPDATE auction_listings SET status = 'cancelled', updated_at = NOW() WHERE id = $1`, [listingId]);
    await moveInventoryItem(client, req.steamId, listing.rows[0].item_id, 'listed', 'active', 'auction_cancel', listing.rows[0].inventory_instance_id);
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Auction listing cancellation failed');
    res.status(400).json({ error: err.message || 'Failed to cancel listing' });
  } finally {
    client.release();
  }
});

app.post('/api/auction/buy', requireUser, async (req, res) => {
  setNoStore(res);
  const listingId = cleanAuctionId(req.body.id);
  if (!listingId) return res.status(400).json({ error: 'Invalid listing id' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const listing = await client.query(`SELECT * FROM auction_listings WHERE id = $1 AND status = 'active' FOR UPDATE`, [listingId]);
    if (listing.rows.length === 0) throw new Error('Listing not found');
    const row = listing.rows[0];
    if (row.seller_steam_id === req.steamId) throw new Error('Cannot buy your own listing');
    if (!isAuctionableArcadeItem(row.item_id)) throw new Error('That Arcade item cannot be traded');
    const buyer = await ensurePlayer(client, req.steamId);
    const price = parseFloat(row.price);
    ensureBalanceReserve(buyer.balance, price);
    await client.query('UPDATE players SET balance = balance - $1 WHERE steam_id = $2', [price, req.steamId]);
    await client.query('UPDATE players SET balance = balance + $1 WHERE steam_id = $2', [price, row.seller_steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, -price, 'auction_buy']);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [row.seller_steam_id, price, 'auction_sale']);
    await client.query(`UPDATE auction_listings SET status = 'sold', buyer_steam_id = $2, sold_at = NOW(), updated_at = NOW() WHERE id = $1`, [listingId, req.steamId]);
    const wear = await consumeInventoryItem(client, row.seller_steam_id, row.item_id, 'listed', row.inventory_instance_id);
    await grantInventoryItem(client, req.steamId, row.item_id, 1, 'auction_buy', { ...wear, favorite: false, protected: false });
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, item_id: row.item_id, new_balance: (parseFloat(buyer.balance) || 0) - price });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Auction purchase failed');
    res.status(400).json({ error: err.message || 'Failed to buy listing' });
  } finally {
    client.release();
  }
});

app.post('/api/auction/buy-order', requireUser, async (req, res) => {
  setNoStore(res);
  const itemId = cleanItemId(req.body.itemId);
  let price;
  try {
    price = requestedCoinAmount(req.body.price, { label: 'Buy order' });
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid item or price' });
  }
  if (!itemId || !Number.isFinite(price) || price <= 0 || price > 1000000) return res.status(400).json({ error: 'Invalid item or price' });
  if (!isAuctionableArcadeItem(itemId)) return res.status(400).json({ error: 'That Arcade item cannot be ordered' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await ensurePlayer(client, req.steamId);
    const balance = parseFloat(player.balance) || 0;
    ensureBalanceReserve(balance, price, 'Buy order must be backed by wallet balance');
    const newBalance = balance - price;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, -price, 'buy_order_escrow']);
    const order = await client.query(`INSERT INTO buy_orders (buyer_steam_id, item_id, price, escrowed) VALUES ($1, $2, $3, true) RETURNING *`, [req.steamId, itemId, price]);
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, order: order.rows[0], new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Auction buy order creation failed');
    res.status(400).json({ error: err.message || 'Failed to create buy order' });
  } finally {
    client.release();
  }
});

app.post('/api/auction/cancel-order', requireUser, async (req, res) => {
  setNoStore(res);
  const orderId = cleanAuctionId(req.body.id);
  if (!orderId) return res.status(400).json({ error: 'Invalid order id' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await client.query(`SELECT * FROM buy_orders WHERE id = $1 AND buyer_steam_id = $2 AND status = 'active' FOR UPDATE`, [orderId, req.steamId]);
    if (order.rows.length === 0) throw new Error('Buy order not found');
    const row = order.rows[0];
    let newBalance = null;
    if (row.escrowed) {
      const player = await ensurePlayer(client, req.steamId);
      newBalance = (parseFloat(player.balance) || 0) + parseFloat(row.price);
      await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
      await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, row.price, 'buy_order_refund']);
    }
    await client.query(`UPDATE buy_orders SET status = 'cancelled', updated_at = NOW() WHERE id = $1`, [orderId]);
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message !== 'Buy order not found') logEndpointError(req, err, 'Auction buy order cancellation failed');
    res.status(err.message === 'Buy order not found' ? 404 : 500).json({ error: err.message || 'Failed to cancel buy order' });
  } finally {
    client.release();
  }
});

app.post('/api/auction/fill-order', requireUser, async (req, res) => {
  setNoStore(res);
  const orderId = cleanAuctionId(req.body.id);
  if (!orderId) return res.status(400).json({ error: 'Invalid order id' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await client.query(`SELECT * FROM buy_orders WHERE id = $1 AND status = 'active' FOR UPDATE`, [orderId]);
    if (order.rows.length === 0) throw new Error('Buy order not found');
    const row = order.rows[0];
    if (row.buyer_steam_id === req.steamId) throw new Error('Cannot fill your own buy order');
    if (!isAuctionableArcadeItem(row.item_id)) throw new Error('That Arcade item cannot be traded');
    const price = parseFloat(row.price);

    if (!row.escrowed) {
      const buyer = await ensurePlayer(client, row.buyer_steam_id);
      const buyerBalance = parseFloat(buyer.balance) || 0;
      ensureBalanceReserve(buyerBalance, price, 'Buyer no longer has enough balance');
      await client.query('UPDATE players SET balance = balance - $1 WHERE steam_id = $2', [price, row.buyer_steam_id]);
      await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [row.buyer_steam_id, -price, 'buy_order_fill']);
    }

    const wear = await consumeInventoryItem(client, req.steamId, row.item_id, 'active');
    await grantInventoryItem(client, row.buyer_steam_id, row.item_id, 1, 'buy_order_fill', { ...wear, favorite: false, protected: false });
    const seller = await ensurePlayer(client, req.steamId);
    const newBalance = (parseFloat(seller.balance) || 0) + price;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, price, 'buy_order_sale']);
    await client.query(`UPDATE buy_orders SET status = 'filled', seller_steam_id = $2, filled_at = NOW(), updated_at = NOW() WHERE id = $1`, [orderId, req.steamId]);
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, item_id: row.item_id, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Auction buy order fill failed');
    res.status(400).json({ error: err.message || 'Failed to fill buy order' });
  } finally {
    client.release();
  }
});

function normalizeTradeItems(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map(entry => ({
      itemId: cleanItemId(entry.itemId || entry.item_id || entry.id),
      instanceId: entry.instanceId || entry.instance_id ? cleanAuctionId(entry.instanceId || entry.instance_id) : null,
      qty: Math.max(1, Math.floor(Number(entry.qty || entry.quantity || 1)))
    }))
    .filter(entry => entry.itemId && entry.qty > 0)
    .slice(0, 4);
}

app.get('/api/trades', requireUser, async (req, res) => {
  setNoStore(res);
  try {
    const result = await pool.query(
      `SELECT id, from_user, to_user, from_items_json, to_items_json, status, created_at, updated_at
       FROM trade_offers
       WHERE from_user = $1 OR to_user = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.steamId]
    );
    res.json({ trades: result.rows });
  } catch (err) {
    logEndpointError(req, err, 'Trade list failed');
    res.status(500).json({ error: 'Failed to fetch trades' });
  }
});

app.post('/api/trades/create', requireUser, async (req, res) => {
  setNoStore(res);
  const toUser = String(req.body.toUser || req.body.to_user || '').trim();
  const fromItems = normalizeTradeItems(req.body.fromItems || [{ itemId: req.body.offerItemId, instanceId: req.body.offerInstanceId, qty: 1 }]);
  const toItems = normalizeTradeItems(req.body.toItems || (req.body.requestItemId ? [{ itemId: req.body.requestItemId, qty: 1 }] : []));
  if (!isValidPlayerId(toUser) || toUser === req.steamId) return res.status(400).json({ error: 'Invalid trade recipient' });
  if (fromItems.length !== 1 || fromItems[0].qty !== 1) return res.status(400).json({ error: 'Choose one tradeable item to offer' });
  if (toItems.length > 1 || (toItems[0] && toItems[0].qty !== 1)) return res.status(400).json({ error: 'Choose at most one requested item' });
  if (!isTradeableArcadeItem(fromItems[0].itemId) || (toItems[0] && !isTradeableArcadeItem(toItems[0].itemId))) {
    return res.status(400).json({ error: 'That item cannot be traded' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const recipient = await client.query('SELECT steam_id FROM players WHERE steam_id = $1 FOR UPDATE', [toUser]);
    if (recipient.rows.length === 0) throw new Error('Recipient not found');
    const moved = await moveInventoryItem(client, req.steamId, fromItems[0].itemId, 'active', 'trade_locked', 'trade_offer', fromItems[0].instanceId);
    fromItems[0].instanceId = moved.instanceId;
    const trade = await client.query(
      `INSERT INTO trade_offers (from_user, to_user, from_items_json, to_items_json)
       VALUES ($1, $2, $3::jsonb, $4::jsonb)
       RETURNING *`,
      [req.steamId, toUser, JSON.stringify(fromItems), JSON.stringify(toItems)]
    );
    await client.query('COMMIT');
    insertChatMessage(req.steamId, 'Trade offer sent.', pool, {
      recipientSteamId: toUser,
      messageKind: 'trade_offer'
    }).then(message => broadcastChatForMessage('chat_message', message)).catch(() => {});
    res.json({ success: true, trade: trade.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Trade creation failed');
    res.status(err.message === 'Recipient not found' ? 404 : 400).json({ error: err.message || 'Failed to create trade' });
  } finally {
    client.release();
  }
});

app.post('/api/trades/respond', requireUser, async (req, res) => {
  setNoStore(res);
  const tradeId = cleanAuctionId(req.body.id);
  const action = String(req.body.action || '').toLowerCase();
  if (!tradeId || !['accept', 'decline', 'cancel'].includes(action)) return res.status(400).json({ error: 'Invalid trade action' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(`SELECT * FROM trade_offers WHERE id = $1 AND status = 'pending' FOR UPDATE`, [tradeId]);
    if (result.rows.length === 0) throw new Error('Trade not found');
    const trade = result.rows[0];
    const fromItems = normalizeTradeItems(trade.from_items_json);
    const toItems = normalizeTradeItems(trade.to_items_json);
    const offered = fromItems[0];
    const requested = toItems[0] || null;
    if (!offered) throw new Error('Trade has no offered item');

    if (action === 'cancel') {
      if (trade.from_user !== req.steamId) throw new Error('Only the sender can cancel this trade');
      await moveInventoryItem(client, trade.from_user, offered.itemId, 'trade_locked', 'active', 'trade_cancel', offered.instanceId);
      await client.query(`UPDATE trade_offers SET status = 'cancelled', updated_at = NOW() WHERE id = $1`, [tradeId]);
    } else if (action === 'decline') {
      if (trade.to_user !== req.steamId) throw new Error('Only the recipient can decline this trade');
      await moveInventoryItem(client, trade.from_user, offered.itemId, 'trade_locked', 'active', 'trade_decline', offered.instanceId);
      await client.query(`UPDATE trade_offers SET status = 'declined', updated_at = NOW() WHERE id = $1`, [tradeId]);
    } else {
      if (trade.to_user !== req.steamId) throw new Error('Only the recipient can accept this trade');
      if (requested) await moveInventoryItem(client, trade.to_user, requested.itemId, 'active', 'trade_locked', 'trade_accept');
      const offeredWear = await consumeInventoryItem(client, trade.from_user, offered.itemId, 'trade_locked', offered.instanceId);
      await grantInventoryItem(client, trade.to_user, offered.itemId, 1, 'trade_receive', { ...offeredWear, favorite: false, protected: false });
      if (requested) {
        const requestedWear = await consumeInventoryItem(client, trade.to_user, requested.itemId, 'trade_locked');
        await grantInventoryItem(client, trade.from_user, requested.itemId, 1, 'trade_receive', { ...requestedWear, favorite: false, protected: false });
      }
      await client.query(`UPDATE trade_offers SET status = 'accepted', updated_at = NOW() WHERE id = $1`, [tradeId]);
    }

    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Trade response failed');
    res.status(400).json({ error: err.message || 'Failed to update trade' });
  } finally {
    client.release();
  }
});

app.get('/api/trade-candidates', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const result = await pool.query(`
      WITH candidates AS (
        SELECT followed_steam_id AS steam_id, 'followed'::text AS source, created_at AS source_at
        FROM trade_follows
        WHERE follower_steam_id = $1
        UNION ALL
        SELECT f.friend_steam_id AS steam_id, 'friend'::text AS source, f.updated_at AS source_at
        FROM friends f
        WHERE f.steam_id = $1 AND f.status = 'accepted'
        UNION ALL
        SELECT f.steam_id AS steam_id, 'friend'::text AS source, f.updated_at AS source_at
        FROM friends f
        WHERE f.friend_steam_id = $1 AND f.status = 'accepted'
        UNION ALL
        SELECT CASE WHEN t.from_user = $1 THEN t.to_user ELSE t.from_user END AS steam_id,
               'recent'::text AS source,
               MAX(t.updated_at) AS source_at
        FROM trade_offers t
        WHERE (t.from_user = $1 OR t.to_user = $1)
          AND t.status IN ('pending', 'accepted', 'declined', 'cancelled')
        GROUP BY CASE WHEN t.from_user = $1 THEN t.to_user ELSE t.from_user END
      )
      SELECT c.steam_id, c.source, c.source_at, p.username, p.avatar, p.b1_count,
             (EXISTS (
                SELECT 1 FROM auth_identities ai
                WHERE ai.account_id = c.steam_id AND ai.provider = 'steam'
              ) OR c.steam_id ~ '^7656119[0-9]{10}$') AS steam_linked
      FROM candidates c
      JOIN players p ON p.steam_id = c.steam_id
      LEFT JOIN trade_candidate_hides h
        ON h.steam_id = $1 AND h.hidden_steam_id = c.steam_id
      WHERE c.steam_id <> $1 AND h.hidden_steam_id IS NULL
      ORDER BY c.source_at DESC NULLS LAST
      LIMIT 120
    `, [req.steamId]);
    const candidates = new Map();
    for (const row of result.rows) {
      const current = candidates.get(row.steam_id) || {
        steam_id: row.steam_id,
        username: row.username || 'Anonymous',
        avatar: row.avatar || null,
        b1_count: Number(row.b1_count) || 0,
        steam_linked: !!row.steam_linked,
        is_followed: false,
        is_friend: false,
        is_recent: false,
        followed_at: null,
        friends_since: null,
        last_traded_at: null
      };
      if (row.source === 'followed') {
        current.is_followed = true;
        current.followed_at = current.followed_at || row.source_at;
      } else if (row.source === 'friend') {
        current.is_friend = true;
        current.friends_since = current.friends_since || row.source_at;
      } else if (row.source === 'recent') {
        current.is_recent = true;
        current.last_traded_at = current.last_traded_at || row.source_at;
      }
      candidates.set(row.steam_id, current);
    }
    const sorted = [...candidates.values()].sort((a, b) => {
      const rank = value => (value.is_followed ? 0 : value.is_friend ? 1 : 2);
      const rankDiff = rank(a) - rank(b);
      if (rankDiff) return rankDiff;
      const dateA = new Date(a.followed_at || a.friends_since || a.last_traded_at || 0).getTime();
      const dateB = new Date(b.followed_at || b.friends_since || b.last_traded_at || 0).getTime();
      return dateB - dateA;
    });
    res.json({ candidates: sorted });
  } catch (err) {
    logEndpointError(req, err, 'Trade candidate load failed');
    res.status(500).json({ error: 'Failed to fetch trade candidates' });
  }
});

app.post('/api/follows/add', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const targetSteamId = String(req.body.targetSteamId || req.body.steamId || req.body.friendSteamId || '').trim();
  if (!isValidPlayerId(targetSteamId) || targetSteamId === req.steamId) return res.status(400).json({ error: 'Invalid follow target' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const target = await client.query('SELECT steam_id FROM players WHERE steam_id = $1 LIMIT 1', [targetSteamId]);
    if (!target.rows.length) throw new Error('Player not found');
    await client.query('DELETE FROM trade_candidate_hides WHERE steam_id = $1 AND hidden_steam_id = $2', [req.steamId, targetSteamId]);
    await client.query(
      `INSERT INTO trade_follows (follower_steam_id, followed_steam_id)
       VALUES ($1, $2)
       ON CONFLICT (follower_steam_id, followed_steam_id)
       DO UPDATE SET updated_at = NOW()`,
      [req.steamId, targetSteamId]
    );
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message !== 'Player not found') logEndpointError(req, err, 'Trade follow failed');
    res.status(err.message === 'Player not found' ? 404 : 500).json({ error: err.message || 'Could not follow player' });
  } finally {
    client.release();
  }
});

app.post('/api/trade-candidates/hide', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const targetSteamId = String(req.body.targetSteamId || req.body.steamId || '').trim();
  if (!isValidPlayerId(targetSteamId) || targetSteamId === req.steamId) return res.status(400).json({ error: 'Invalid candidate' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM trade_follows WHERE follower_steam_id = $1 AND followed_steam_id = $2', [req.steamId, targetSteamId]);
    await client.query(
      `INSERT INTO trade_candidate_hides (steam_id, hidden_steam_id)
       VALUES ($1, $2)
       ON CONFLICT (steam_id, hidden_steam_id)
       DO UPDATE SET updated_at = NOW()`,
      [req.steamId, targetSteamId]
    );
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Trade candidate hide failed');
    res.status(500).json({ error: 'Could not hide trade candidate' });
  } finally {
    client.release();
  }
});

app.get('/api/transactions', requireUser, async (req, res) => {
  setNoStore(res);
  const limit = parseLimit(req.query.limit, 50, 100);
  try {
    const result = await pool.query(
      'SELECT amount, reason, created_at FROM transactions WHERE steam_id = $1 ORDER BY created_at DESC LIMIT $2',
      [req.steamId, limit]
    );
    res.json({ transactions: result.rows });
  } catch (err) {
    logEndpointError(req, err, 'Transaction history failed');
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

app.post('/api/inventory/use', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const itemId = cleanItemId(req.body.itemId);
  const instanceId = req.body.instanceId ? cleanAuctionId(req.body.instanceId) : null;
  if (req.body.instanceId && !instanceId) return res.status(400).json({ error: 'Invalid inventory instance' });
  const item = getArcadeItem(itemId);
  if (!item || !['utility', 'scratcher'].includes(item.type)) return res.status(400).json({ error: 'Unknown utility item' });
  if (item.type === 'scratcher') {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await consumeInventoryItem(client, req.steamId, itemId, 'active', instanceId);
      const result = buildScratcherResult(item);
      const player = await ensurePlayer(client, req.steamId);
      let newBalance = normalizeCoinAmount(Number(player.balance) || 0, -1000000, 1000000);
      let grantedItems = [];
      if (result.prize.type === 'coins') {
        newBalance = normalizeCoinAmount(newBalance + Number(result.prize.amount || 0), -1000000, 1000000);
        await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
        await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, result.prize.amount, `scratcher:${itemId}`]);
      } else if (result.prize.type === 'item') {
        grantedItems = await grantInventoryItem(client, req.steamId, result.prize.itemId, result.prize.quantity || 1, `scratcher:${itemId}`, { quality: 'standard', wearFloat: 0, acquisitionFloat: 0 });
      }
      await client.query('COMMIT');
      invalidatePublicEconomyCache();
      clearPublicProfileCache(req.steamId);
      return res.json({
        success: true,
        used: itemId,
        scratcher: true,
        symbols: result.symbols,
        won: result.won,
        prize: result.prize,
        items: grantedItems,
        new_balance: newBalance,
        message: result.won ? 'Scratcher winner.' : 'No prize this time.'
      });
    } catch (err) {
      await client.query('ROLLBACK');
      logEndpointError(req, err, 'Scratcher settlement failed');
      return res.status(400).json({ error: err.message || 'Scratcher failed' });
    } finally {
      client.release();
    }
  }
  if (item.type !== 'utility') return res.status(400).json({ error: 'Unknown utility item' });
  if (itemId === 'repairKit') return res.status(400).json({ error: 'Use repair kits from a broken item repair action' });
  if (item.profileUtility !== true) return res.status(400).json({ error: 'Repair Kits are the only repair utility' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await consumeInventoryItem(client, req.steamId, itemId, 'active');
    let message = `${itemId} used.`;
    const payload = { success: true, used: itemId };

    if (itemId === 'displayNameChange') {
      const displayName = cleanPublicUsername(req.body.value);
      if (!displayName) throw new Error('Display name must be 2-80 letters, numbers, spaces, dots, dashes, or underscores');
      await client.query('UPDATE players SET username = $1 WHERE steam_id = $2', [displayName, req.steamId]);
      message = 'Display name changed.';
      payload.username = displayName;
    } else if (itemId === 'vanityUrlChange') {
      const vanitySlug = cleanVanitySlug(req.body.value, { allowEmpty: false });
      if (!vanitySlug) throw new Error('Vanity URL must contain 3 characters, one letter, one number, and cannot be a reserved page name');
      await client.query('UPDATE players SET vanity_slug = $1 WHERE steam_id = $2', [vanitySlug, req.steamId]);
      message = 'Vanity URL changed.';
      payload.vanityUrl = vanitySlug;
    } else if (itemId === 'nameColorChange') {
      const color = sanitizeProfileNameColor(req.body.value || req.body.color);
      if (!color) throw new Error('Choose a valid name color');
      const current = await client.query('SELECT settings FROM user_settings WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
      const merged = sanitizeUserSettings({ ...(current.rows[0]?.settings || {}), profileNameColor: color });
      await client.query(
        `INSERT INTO user_settings (steam_id, settings)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (steam_id) DO UPDATE SET settings = $2::jsonb, updated_at = NOW()`,
        [req.steamId, JSON.stringify(merged)]
      );
      message = 'Name color changed.';
      payload.settings = { profileNameColor: color };
    } else if (itemId === 'nameFontChange') {
      const font = sanitizeProfileNameFont(req.body.value || req.body.font);
      if (!font) throw new Error('Choose a valid name font');
      const current = await client.query('SELECT settings FROM user_settings WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
      const merged = sanitizeUserSettings({ ...(current.rows[0]?.settings || {}), profileNameFont: font });
      await client.query(
        `INSERT INTO user_settings (steam_id, settings)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (steam_id) DO UPDATE SET settings = $2::jsonb, updated_at = NOW()`,
        [req.steamId, JSON.stringify(merged)]
      );
      message = 'Name font changed.';
      payload.settings = { profileNameFont: font };
    }

    await client.query('COMMIT');
    clearPublicProfileCache(req.steamId);
    if (['displayNameChange', 'vanityUrlChange', 'nameColorChange', 'nameFontChange'].includes(itemId)) invalidatePublicEconomyCache();
    res.json({ ...payload, message });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ error: 'That vanity URL is already claimed' });
    logEndpointError(req, err, 'Profile utility use failed');
    res.status(400).json({ error: err.message || 'Utility use failed' });
  } finally {
    client.release();
  }
});

app.get('/api/public/item/:itemId', async (req, res) => {
  setPublicCache(res, 30);
  if (!dbConnected) return res.json({ itemId: req.params.itemId, owners: [], traits: [], history: [], activeListings: [], activeOrders: [] });
  const itemId = cleanItemId(req.params.itemId);
  if (!itemId) return res.status(400).json({ error: 'Invalid item id' });
  const optionalRows = async (label, sql, params = [itemId]) => {
    try {
      const result = await pool.query(sql, params);
      return result.rows;
    } catch (err) {
      console.warn(`Public item ${label} skipped:`, err.message);
      return [];
    }
  };
  const [owners, traits, history, activeListings, activeOrders] = await Promise.all([
    optionalRows('owners', `
      SELECT ui.steam_id, COALESCE(p.vanity_slug, p.login_username, p.username, 'Public owner') AS username,
             SUM(ui.quantity)::int AS quantity
      FROM user_inventory ui
      JOIN players p ON p.steam_id = ui.steam_id
      LEFT JOIN user_settings us ON us.steam_id = ui.steam_id
      WHERE ui.item_id = $1
        AND ui.status IN ('active', 'listed')
        AND ui.quantity > 0
        AND COALESCE(us.settings->>'publicInventory', 'true') <> 'false'
        AND COALESCE(us.settings->>'showBackpack', 'true') <> 'false'
      GROUP BY ui.steam_id, p.vanity_slug, p.login_username, p.username
      ORDER BY quantity DESC, username ASC
      LIMIT 30
    `),
    optionalRows('traits', `
      SELECT COALESCE(item_quality, 'standard') AS quality,
             COALESCE(acquisition_season, 'Unknown') AS acquisition_season,
             COUNT(*)::int AS count
      FROM user_inventory
      WHERE item_id = $1 AND quantity > 0
      GROUP BY COALESCE(item_quality, 'standard'), COALESCE(acquisition_season, 'Unknown')
      ORDER BY count DESC
      LIMIT 30
    `),
    optionalRows('history', `
      SELECT status, price, seller_steam_id, buyer_steam_id, created_at, updated_at
      FROM auction_listings
      WHERE item_id = $1 AND status <> 'active'
      ORDER BY updated_at DESC NULLS LAST, created_at DESC
      LIMIT 20
    `),
    optionalRows('active listings', `
      SELECT id, seller_steam_id AS seller, price, created_at
      FROM auction_listings
      WHERE item_id = $1 AND status = 'active'
      ORDER BY price ASC, created_at DESC
      LIMIT 30
    `),
    optionalRows('active orders', `
      SELECT id, buyer_steam_id AS buyer, price, created_at
      FROM buy_orders
      WHERE item_id = $1 AND status = 'active'
      ORDER BY price DESC, created_at DESC
      LIMIT 30
    `)
  ]);
  res.json({ itemId, owners, traits, history, activeListings, activeOrders });
});

app.get('/api/inventory/effects', requireUser, async (req, res) => {
  const steamId = req.steamId;
  try {
    const result = await pool.query(
      `SELECT effect_type, multiplier, remaining_uses, expires_at
       FROM active_effects
       WHERE steam_id = $1
         AND expires_at > NOW()
         AND (remaining_uses IS NULL OR remaining_uses > 0)`,
      [steamId]
    );
    
    res.json({ effects: result.rows });
  } catch (err) {
    logEndpointError(req, err, 'Inventory effects lookup failed');
    res.status(500).json({ error: 'Failed to fetch effects' });
  }
});

app.get('/api/shop/items', (req, res) => {
  setNoStore(res);
  const snapshot = arcadeShopPayload();
  res.json(snapshot.items.map(item => ({
    ...item,
    item_id: item.id,
    active: snapshot.activeItemIds.includes(item.id)
  })));
});

app.post('/api/shop/buy', requireUser, purchaseArcadeShopItem);

app.get('/api/settings', requireUser, async (req, res) => {
  const steamId = req.steamId;
  try {
    const result = await pool.query(
      'SELECT settings FROM user_settings WHERE steam_id = $1',
      [steamId]
    );
    res.json({ settings: result.rows[0]?.settings || {} });
  } catch (err) {
    logEndpointError(req, err, 'Settings lookup failed');
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

app.post('/api/settings', requireUser, async (req, res) => {
  const steamId = req.steamId;
  let settings;
  try {
    settings = sanitizeUserSettings(req.body.settings);
  } catch (err) {
    return res.status(err.statusCode || 400).json({ error: err.message || 'Invalid settings' });
  }
  if (!Object.keys(settings).length) return res.status(400).json({ error: 'Missing settings' });
  
  try {
    await ensureAuthSchemaReady();
    const resolvedAvatar = await resolveProfileAvatarFromSettings(steamId, settings);
    await pool.query(
      `INSERT INTO user_settings (steam_id, settings)
       VALUES ($1, $2)
       ON CONFLICT (steam_id) DO UPDATE SET settings = $2, updated_at = NOW()`,
      [steamId, JSON.stringify(settings)]
    );
    await pool.query(
      `UPDATE players
       SET hide_from_leaderboard = COALESCE($1, hide_from_leaderboard),
           profile_bio = COALESCE($2, profile_bio),
           profile_showcase_item = COALESCE($3, profile_showcase_item),
           avatar = COALESCE($4, avatar)
       WHERE steam_id = $5`,
      [
        Object.prototype.hasOwnProperty.call(settings, 'hideFromLeaderboard') ? settings.hideFromLeaderboard : null,
        Object.prototype.hasOwnProperty.call(settings, 'profileBio') ? settings.profileBio : null,
        Object.prototype.hasOwnProperty.call(settings, 'profileShowcaseItem') ? settings.profileShowcaseItem : null,
        resolvedAvatar,
        steamId
      ]
    );
    clearPublicProfileCache(steamId);
    invalidatePublicEconomyCache();
    res.json({ success: true, avatar: resolvedAvatar || null });
  } catch (err) {
    console.error('/api/settings failed:', err.message);
    res.status(500).json({ error: 'Failed to save settings' });
  }
});

app.get('/api/friends', requireUser, async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });

  try {
    const [friends, pendingIncoming, pendingOutgoing] = await Promise.all([
      pool.query(`
        WITH accepted AS (
          SELECT f.friend_steam_id AS friend_id, f.created_at AS requested_at, f.updated_at AS friends_since
          FROM friends f
          WHERE f.steam_id = $1 AND f.status = 'accepted'
          UNION
          SELECT f.steam_id AS friend_id, f.created_at AS requested_at, f.updated_at AS friends_since
          FROM friends f
          WHERE f.friend_steam_id = $1 AND f.status = 'accepted'
        )
        SELECT a.friend_id AS steam_id, p.username, p.avatar, p.balance, p.b1_count,
               a.requested_at, a.friends_since,
               (EXISTS (
                  SELECT 1 FROM auth_identities ai
                  WHERE ai.account_id = a.friend_id AND ai.provider = 'steam'
                ) OR a.friend_id ~ '^7656119[0-9]{10}$') AS steam_linked
        FROM accepted a
        JOIN players p ON p.steam_id = a.friend_id
        ORDER BY a.friends_since DESC NULLS LAST, p.username ASC
      `, [req.steamId]),
      pool.query(`
        SELECT f.steam_id, p.username, p.avatar, f.created_at AS requested_at,
               (EXISTS (
                  SELECT 1 FROM auth_identities ai
                  WHERE ai.account_id = f.steam_id AND ai.provider = 'steam'
                ) OR f.steam_id ~ '^7656119[0-9]{10}$') AS steam_linked
        FROM friends f
        JOIN players p ON p.steam_id = f.steam_id
        WHERE f.friend_steam_id = $1 AND f.status = 'pending'
        ORDER BY f.created_at DESC
      `, [req.steamId]),
      pool.query(`
        SELECT f.friend_steam_id AS steam_id, p.username, p.avatar, f.created_at AS requested_at,
               (EXISTS (
                  SELECT 1 FROM auth_identities ai
                  WHERE ai.account_id = f.friend_steam_id AND ai.provider = 'steam'
                ) OR f.friend_steam_id ~ '^7656119[0-9]{10}$') AS steam_linked
        FROM friends f
        JOIN players p ON p.steam_id = f.friend_steam_id
        WHERE f.steam_id = $1 AND f.status = 'pending'
        ORDER BY f.created_at DESC
      `, [req.steamId])
    ]);
    res.json({
      friends: friends.rows,
      pendingIncoming: pendingIncoming.rows,
      pendingOutgoing: pendingOutgoing.rows
    });
  } catch (err) {
    logEndpointError(req, err, 'Friends lookup failed');
    res.status(500).json({ error: 'Failed to fetch friends' });
  }
});

app.post('/api/friends/add', requireUser, async (req, res) => {
  const steamId = req.steamId;
  const { friendSteamId } = req.body;
  if (!isValidPlayerId(friendSteamId) || friendSteamId === steamId) return res.status(400).json({ error: 'Invalid friend account' });
  
  try {
    const target = await pool.query('SELECT 1 FROM players WHERE steam_id = $1 AND deleted_at IS NULL', [friendSteamId]);
    if (!target.rows.length) return res.status(404).json({ error: 'Friend account not found' });
    await pool.query(
      `INSERT INTO friends (steam_id, friend_steam_id, status)
       VALUES ($1, $2, 'pending')
       ON CONFLICT (steam_id, friend_steam_id) DO NOTHING`,
      [steamId, friendSteamId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to send friend request' });
  }
});

app.post('/api/friends/accept', requireUser, async (req, res) => {
  const steamId = req.steamId;
  const { friendSteamId } = req.body;
  if (!isValidPlayerId(friendSteamId) || friendSteamId === steamId) return res.status(400).json({ error: 'Invalid friend account' });
  
  try {
    await pool.query(
      `UPDATE friends SET status = 'accepted', updated_at = NOW()
       WHERE steam_id = $1 AND friend_steam_id = $2 AND status = 'pending'`,
      [friendSteamId, steamId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to accept friend request' });
  }
});

app.delete('/api/friends/remove', requireUser, async (req, res) => {
  const steamId = req.steamId;
  const { friendSteamId } = req.body;
  if (!isValidPlayerId(friendSteamId) || friendSteamId === steamId) return res.status(400).json({ error: 'Invalid friend account' });
  
  try {
    await pool.query(
      `DELETE FROM friends WHERE 
       (steam_id = $1 AND friend_steam_id = $2) OR 
       (steam_id = $2 AND friend_steam_id = $1)`,
      [steamId, friendSteamId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove friend' });
  }
});

app.get('/api/quests/daily', requireUser, async (req, res) => {
  const steamId = req.steamId;
  try {
    const quests = await pool.query(`
      SELECT dq.*, COALESCE(uq.progress, 0) as progress, uq.completed
      FROM daily_quests dq
      LEFT JOIN user_daily_quests uq ON dq.id = uq.quest_id AND uq.steam_id = $1 AND uq.quest_date = CURRENT_DATE
      WHERE dq.active = true
    `, [steamId]);
    res.json(quests.rows);
  } catch (err) {
    logEndpointError(req, err, 'Daily quest lookup failed');
    res.status(500).json({ error: 'Failed to fetch quests' });
  }
});

app.post('/api/quests/claim', requireUser, async (req, res) => {
  const steamId = req.steamId;
  const { questId } = req.body;
  if (!questId) return res.status(400).json({ error: 'Missing quest ID' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const quest = await client.query(
      'SELECT * FROM daily_quests WHERE id = $1 AND active = true',
      [questId]
    );
    if (quest.rows.length === 0) throw new Error('Quest not found');
    
    const userQuest = await client.query(
      `SELECT * FROM user_daily_quests 
       WHERE steam_id = $1 AND quest_id = $2 AND quest_date = CURRENT_DATE`,
      [steamId, questId]
    );
    
    if (userQuest.rows.length === 0 || !userQuest.rows[0].completed) {
      throw new Error('Quest not completed');
    }
    
    if (userQuest.rows[0].claimed) {
      throw new Error('Reward already claimed');
    }
    
    const reward = quest.rows[0].reward_coins;
    
    await client.query(
      'UPDATE players SET balance = balance + $1 WHERE steam_id = $2',
      [reward, steamId]
    );
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
      [steamId, reward, 'daily_quest']
    );
    
    await client.query(
      'UPDATE user_daily_quests SET claimed = true WHERE id = $1',
      [userQuest.rows[0].id]
    );
    
    await client.query('COMMIT');
    res.json({ success: true, reward });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Quest not found') return res.status(404).json({ error: err.message });
    if (err.message === 'Quest not completed' || err.message === 'Reward already claimed') {
      return res.status(400).json({ error: err.message });
    }
    logEndpointError(req, err, 'Daily quest reward claim failed');
    res.status(500).json({ error: 'Failed to claim reward' });
  } finally {
    client.release();
  }
});

app.get('/api/achievements', requireUser, async (req, res) => {
  const steamId = req.steamId;
  try {
    const result = await pool.query(`
      SELECT a.*, ua.progress, ua.completed, ua.completed_at
      FROM achievements a
      LEFT JOIN user_achievements ua ON a.id = ua.achievement_id AND ua.steam_id = $1
      WHERE a.active = true
      ORDER BY a.category, a.name
    `, [steamId]);
    res.json(result.rows);
  } catch (err) {
    logEndpointError(req, err, 'Achievement lookup failed');
    res.status(500).json({ error: 'Failed to fetch achievements' });
  }
});

app.get('/api/lottery/current', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const draw = await getOrCreateCurrentLotteryDraw(client);
    const ticketsSold = await client.query(
      'SELECT COUNT(*) as count FROM lottery_tickets WHERE draw_id = $1',
      [draw.id]
    );
    const contributions = await client.query(
      'SELECT COALESCE(SUM(amount), 0) AS total FROM lottery_contributions WHERE draw_id = $1',
      [draw.id]
    );
    await client.query('COMMIT');
    const remaining = Math.max(0, LOTTERY_DRAW_TICKET_CAP - parseInt(ticketsSold.rows[0].count, 10));
    res.json({
      draw,
      tickets_remaining: remaining,
      ticket_price: Number(draw.ticket_price) || LOTTERY_TICKET_PRICE,
      jackpot: Number(draw.jackpot) || 0,
      contributions: Number(contributions.rows[0]?.total) || 0
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'Lottery lookup failed');
    res.status(500).json({ error: 'Failed to fetch lottery' });
  } finally {
    client.release();
  }
});

app.post('/api/lottery/buy', requireUser, async (req, res) => {
  const steamId = req.steamId;
  const { draw_id } = req.body;
  let requestedNumbers;
  try {
    requestedNumbers = normalizeLotteryNumbers(req.body.numbers);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid ticket' });
  }
  if (!draw_id) {
    return res.status(400).json({ error: 'Invalid ticket' });
  }
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const draw = await client.query('SELECT * FROM lottery_draws WHERE id = $1 FOR UPDATE', [draw_id]);
    if (draw.rows.length === 0) throw new Error('Draw not found');
    if (new Date(draw.rows[0].draw_date) < new Date()) throw new Error('Draw has ended');
    if ((Number(draw.rows[0].tickets_sold) || 0) >= LOTTERY_DRAW_TICKET_CAP) throw new Error('Lottery draw is sold out');
    
    const ticketPrice = Number(draw.rows[0].ticket_price) || LOTTERY_TICKET_PRICE;
    
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const balance = parseFloat(player.rows[0]?.balance) || 0;
    ensureBalanceReserve(balance, ticketPrice);
    
    await client.query('UPDATE players SET balance = balance - $1 WHERE steam_id = $2', [ticketPrice, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, -ticketPrice, 'lottery_ticket']);
    await addLotteryContribution(client, normalizeCoinAmount(ticketPrice * LOTTERY_TICKET_POOL_SHARE, ECONOMY_MIN_AMOUNT), 'lottery_ticket_sale', steamId);
    
    await client.query(
      'INSERT INTO lottery_tickets (draw_id, steam_id, numbers) VALUES ($1, $2, $3::jsonb)',
      [draw_id, steamId, JSON.stringify(requestedNumbers)]
    );
    
    await client.query('UPDATE lottery_draws SET tickets_sold = tickets_sold + 1 WHERE id = $1', [draw_id]);
    
    await client.query('COMMIT');
    const newBalance = normalizeCoinAmount(balance - ticketPrice, 0);
    res.json({ success: true, numbers: requestedNumbers, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    if (/Insufficient balance|Balance cannot|sold out|ended|not found/i.test(err.message)) return res.status(400).json({ error: err.message });
    logEndpointError(req, err, 'Lottery ticket purchase failed');
    res.status(500).json({ error: 'Failed to buy ticket' });
  } finally {
    client.release();
  }
});

const userConnections = new Map();
const chatClients = new Set();

const PACHINKO_WIDTH = 520;
const PACHINKO_HEIGHT = 300;
const PACHINKO_BALL_RADIUS = 10;
const PACHINKO_SLOT_COUNT = 10;
const PACHINKO_PIN_ROWS = 9;
const PACHINKO_SLOT_LEFT = 10;
const PACHINKO_SLOT_RIGHT = 10;
const PACHINKO_PIN_SPACING = (PACHINKO_WIDTH - PACHINKO_SLOT_LEFT - PACHINKO_SLOT_RIGHT) / PACHINKO_SLOT_COUNT;
const PACHINKO_PIN_TOP = 34;
const PACHINKO_PIN_ROW_GAP = 25;
const PACHINKO_BOARD_CYCLE_MS = 45000;
const PACHINKO_BOARD_MOVE_MS = 8500;
const PACHINKO_SLOT_MIN_MULTIPLIER = -6.5;
const PACHINKO_SLOT_MAX_MULTIPLIER = 12;
const PACHINKO_EDGE_MAX_MULTIPLIER = 18;
const PACHINKO_GRAVITY = 0.145;
const PACHINKO_DRAG_X = 0.996;
const PACHINKO_DRAG_Y = 0.9995;
const PACHINKO_RESTITUTION = 0.29;
const PACHINKO_COLLISION_JITTER = 0.008;
const pachinkoClients = new Set();
const pachinkoBalls = new Map();
const pachinkoFeed = [];
let pachinkoDailyState = { date: null, drops: 0, wagered: 0, winnings: 0 };
const PACHINKO_ITEM_SLOT_SCRATCHERS = ['dailyScratcher', 'nightlyScratcher'];
const PACHINKO_ITEM_SLOT_SKINS = ARCADE_CATALOG
  .filter(item => ['ball', 'trail', 'cue', 'cue_ball', 'felt'].includes(item.type) && !DEFAULT_ARCADE_ITEM_IDS.has(item.id))
  .map(item => item.id);
setTimeout(async () => {
  try {
    const current = await pool.query('SELECT activity_date, drops, wagered, winnings FROM pachinko_daily_activity WHERE activity_date = CURRENT_DATE');
    if (current.rows[0]) pachinkoDailyState = {
      date: current.rows[0].activity_date,
      drops: Number(current.rows[0].drops) || 0,
      wagered: Number(current.rows[0].wagered) || 0,
      winnings: Number(current.rows[0].winnings) || 0
    };
  } catch (err) {
    console.warn('Pachinko daily activity preload skipped:', err.message);
  }
}, 1500).unref?.();
let pachinkoBallSeq = 1;
const PACHINKO_SERVER_TICK_MS = 1000 / 60;
const PACHINKO_SNAPSHOT_MS = 50;
const PACHINKO_MAX_ACTIVE_BALLS = 180;
const ROULETTE_NUMBERS = Array.from({ length: 37 }, (_, i) => i);
const ROULETTE_RED = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);
const rouletteClients = new Set();
let rouletteSpinId = 1;
let rouletteState = {
  phase: 'betting',
  spinId: rouletteSpinId,
  nextSpinAt: Date.now() + 20000,
  result: null,
  bets: []
};
const ownershipValidationCache = new Map();

async function validateOwnedCosmetic(steamId, itemId, slot) {
  const cleanId = cleanItemId(itemId);
  if (!cleanId) return false;
  if (cleanId === 'none') return true;
  if (slot === 'ball' && cleanId === 'clash') return true;
  if (slot === 'cue' && cleanId === 'defaultCue') return true;
  if (slot === 'cue_ball' && cleanId === 'defaultCueBall') return true;
  if (slot === 'felt' && cleanId === 'greenFelt') return true;
  if (!isItemAllowedForSlot(cleanId, slot)) return false;
  const cacheKey = `${steamId}:${slot}:${cleanId}`;
  const cached = ownershipValidationCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.ok;
  const result = await pool.query(
    `SELECT quantity FROM user_inventory
     WHERE steam_id = $1 AND item_id = $2 AND status = 'active' AND quantity > 0
       AND (wear_class <> 'wear' OR wear_float < 1)
     LIMIT 1`,
    [steamId, cleanId]
  );
  const ok = result.rows.length > 0;
  ownershipValidationCache.set(cacheKey, { ok, expiresAt: Date.now() + 10000 });
  return ok;
}

function makePachinkoPins() {
  const pins = [];
  for (let row = 0; row < PACHINKO_PIN_ROWS; row++) {
    // Ten payout slots need nine bottom divider pegs. Each earlier row adds
    // one peg, producing a centered 1..9 triangle whose lowest row lands
    // exactly on the nine internal slot boundaries.
    const count = 1 + row;
    const startX = (PACHINKO_WIDTH - (count - 1) * PACHINKO_PIN_SPACING) / 2;
    for (let col = 0; col < count; col++) {
      pins.push({
        x: startX + col * PACHINKO_PIN_SPACING,
        y: PACHINKO_PIN_TOP + row * PACHINKO_PIN_ROW_GAP,
        r: 4.5
      });
    }
  }
  return pins;
}

const pachinkoPins = makePachinkoPins();

function hashPachinkoSeed(value) {
  let hash = 2166136261;
  const text = String(value || 'pachinko');
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0 || 1;
}

// Physics-affecting randomness must never be derived from client-supplied input
// (clientId/id are attacker-controlled and use a public, non-cryptographic hash),
// or a player could precompute a seed that always lands the max payout slot.
function securePachinkoRandomState() {
  return crypto.randomBytes(4).readUInt32BE(0) >>> 0 || 1;
}

function pachinkoRandom(ball) {
  let state = ball.randomState >>> 0 || 1;
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  ball.randomState = state >>> 0;
  return ball.randomState / 4294967296;
}

function pachinkoSeedUnit(seed, salt) {
  return hashPachinkoSeed(`${seed}:${salt}`) / 4294967296;
}

function pachinkoPickSlots(seed, salt, count, excluded = new Set()) {
  const slots = [];
  for (let attempt = 0; slots.length < count && attempt < 80; attempt += 1) {
    const slot = Math.floor(pachinkoSeedUnit(seed, `${salt}:${attempt}`) * PACHINKO_SLOT_COUNT);
    if (excluded.has(slot) || slots.includes(slot)) continue;
    slots.push(slot);
  }
  return slots;
}

function pachinkoRandomSlotMultiplier(seed, slot) {
  const edge = slot === 0 || slot === PACHINKO_SLOT_COUNT - 1;
  const min = edge ? PACHINKO_SLOT_MIN_MULTIPLIER - 1 : PACHINKO_SLOT_MIN_MULTIPLIER;
  const max = edge ? PACHINKO_EDGE_MAX_MULTIPLIER : PACHINKO_SLOT_MAX_MULTIPLIER;
  let value = min + pachinkoSeedUnit(seed, `multiplier:${slot}`) * (max - min);
  if (Math.abs(value) < 0.075) value = value < 0 ? -0.075 : 0.075;
  return Number(value.toFixed(3));
}

function pachinkoGeneratedBoard(seed) {
  const reverseCount = pachinkoSeedUnit(seed, 'reverse-count') < 0.42 ? 2 : 1;
  const reverseSlots = pachinkoPickSlots(seed, 'reverse', reverseCount);
  const excluded = new Set(reverseSlots);
  const itemSlots = pachinkoPickSlots(seed, 'item', 1, excluded);
  itemSlots.forEach(slot => excluded.add(slot));
  const values = Array.from({ length: PACHINKO_SLOT_COUNT }, (_, slot) => excluded.has(slot) ? 0 : pachinkoRandomSlotMultiplier(seed, slot));
  const available = values.map((value, slot) => ({ value, slot })).filter(entry => !excluded.has(entry.slot));
  if (available.length && !available.some(entry => entry.value < 0)) {
    const forced = available[hashPachinkoSeed(`${seed}:force-negative`) % available.length];
    values[forced.slot] = -Math.max(0.25, Math.abs(forced.value || 1.111));
  }
  if (available.length && !available.some(entry => entry.value > 0)) {
    const forced = available[hashPachinkoSeed(`${seed}:force-positive`) % available.length];
    values[forced.slot] = Math.max(0.25, Math.abs(forced.value || 1.111));
  }
  return { values: values.map(value => Number(value.toFixed(3))), reverseSlots, itemSlots };
}

function pachinkoBoardState(now = Date.now()) {
  const cycle = Math.max(0, Math.floor(now / PACHINKO_BOARD_CYCLE_MS));
  const seed = hashPachinkoSeed(`pachinko-board:${cycle}`);
  const elapsed = now - cycle * PACHINKO_BOARD_CYCLE_MS;
  const board = pachinkoGeneratedBoard(seed);
  const moveWindow = Math.max(1, PACHINKO_BOARD_CYCLE_MS - PACHINKO_BOARD_MOVE_MS - 6000);
  const moveStart = 3000 + ((seed >>> 8) % moveWindow);
  const moving = ((seed >>> 20) % 100) < 34 && elapsed >= moveStart && elapsed <= moveStart + PACHINKO_BOARD_MOVE_MS;
  const moveTime = moving ? elapsed - moveStart : 0;
  const offset = moving
    ? Math.max(-8, Math.min(8, Math.sin(moveTime / 500) * 6.5 + Math.sin(moveTime / 940 + (seed % 7)) * 1.5))
    : 0;
  return {
    id: `cycle-${cycle}-${seed}`,
    index: seed,
    values: board.values,
    reverseSlots: new Set(board.reverseSlots),
    itemSlots: new Set(board.itemSlots),
    moving,
    offset,
    cycleEndsAt: (Math.floor(now / PACHINKO_BOARD_CYCLE_MS) + 1) * PACHINKO_BOARD_CYCLE_MS
  };
}

function pachinkoSlotMetrics(now = Date.now()) {
  const slotWidth = (PACHINKO_WIDTH - PACHINKO_SLOT_LEFT - PACHINKO_SLOT_RIGHT) / PACHINKO_SLOT_COUNT;
  return {
    left: PACHINKO_SLOT_LEFT,
    width: slotWidth
  };
}

function pachinkoSlotFromX(x, now = Date.now()) {
  const metrics = pachinkoSlotMetrics(now);
  return Math.max(0, Math.min(PACHINKO_SLOT_COUNT - 1, Math.floor((x - metrics.left) / metrics.width)));
}

function pachinkoSnapshot(viewerSteamId = null) {
  const now = Date.now();
  const viewer = String(viewerSteamId || '');
  const board = pachinkoBoardState(now);
  const visibleBalls = Array.from(pachinkoBalls.values()).filter(ball => ball.social !== false || ball.owner === viewer);
  return {
    type: 'pachinko_snapshot',
    serverTime: now,
    board: {
      id: board.id,
      values: board.values,
      reverseSlots: [...board.reverseSlots],
      itemSlots: [...board.itemSlots],
      moving: board.moving,
      offset: Number(board.offset.toFixed(2)),
      cycleEndsAt: board.cycleEndsAt
    },
    balls: visibleBalls.map(ball => ({
      id: ball.id,
      clientId: ball.clientId,
      owner: ball.owner,
      ownerName: ball.ownerName,
      itemId: ball.itemId,
      trailName: ball.trailName,
      wearFloat: ball.wearFloat,
      wearClass: ball.wearClass,
      quality: ball.quality,
      paintIndex: ball.paintIndex,
      paintSeed: ball.paintSeed,
      x: Number(ball.x.toFixed(2)),
      y: Number(ball.y.toFixed(2)),
      vx: Number(ball.vx.toFixed(3)),
      vy: Number(ball.vy.toFixed(3)),
      r: ball.r,
      rot: Number((ball.rot || 0).toFixed(3))
    })),
    viewers: pachinkoClients.size,
    daily: pachinkoDailyState,
    feed: pachinkoFeed.filter(entry => entry.social !== false).slice(0, 18)
  };
}

function sendPachinkoClient(client, message) {
  if (client.readyState === WebSocket.OPEN) client.send(typeof message === 'string' ? message : JSON.stringify(message));
}

function broadcastPachinko(message) {
  const payload = typeof message === 'string' ? message : JSON.stringify(message);
  pachinkoClients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  });
}

function broadcastPachinkoSnapshot() {
  pachinkoClients.forEach(client => sendPachinkoClient(client, pachinkoSnapshot(client.steamId)));
}

function sendPachinkoToSteamId(steamId, message) {
  const target = String(steamId || '');
  pachinkoClients.forEach(client => {
    if (String(client.steamId || '') === target) sendPachinkoClient(client, message);
  });
}

function pachinkoItemSlotReward(ball) {
  const roll = pachinkoRandom(ball);
  if (roll < 0.45) {
    const pool = PACHINKO_ITEM_SLOT_SCRATCHERS;
    const itemId = pool[Math.floor(pachinkoRandom(ball) * pool.length)] || 'dailyScratcher';
    return { itemId, kind: 'scratcher' };
  }
  if (roll < 0.95) return { itemId: 'repairKit', kind: 'repair' };
  const pool = PACHINKO_ITEM_SLOT_SKINS;
  const itemId = pool[Math.floor(pachinkoRandom(ball) * pool.length)] || 'repairKit';
  return { itemId, kind: itemId === 'repairKit' ? 'repair' : 'skin' };
}

async function awardPachinkoScore(steamId, score, options = {}) {
  if (!dbConnected || !steamId) return null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rawScore = normalizeCoinAmount(score, -1000000, 1000000);
    const b1Bonus = await getB1BonusForSteamId(steamId, client);
    const boostedScore = rawScore > 0 ? applyB1BonusAmount(rawScore, b1Bonus) : rawScore;
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    const balanceDelta = boostedScore;
    const rawNewBalance = currentBalance + balanceDelta;
    const newBalance = normalizeCoinAmount(rawNewBalance, -1000000, 1000000);
    if (balanceDelta !== 0) {
      await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
      await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, balanceDelta, balanceDelta > 0 ? 'pachinko_win' : 'pachinko_loss']);
      if (balanceDelta < 0) await addLotteryContribution(client, Math.abs(balanceDelta), 'pachinko_loss', steamId, { slot: options.slot, multiplier: options.multiplier });
      if (balanceDelta > 0) {
        await client.query('INSERT INTO pachinko_scores (steam_id, score) VALUES ($1, $2)', [steamId, balanceDelta]);
      }
    }
    await incrementSeasonStats(client, steamId, { pachinko_winnings: balanceDelta });
    const daily = await client.query(
      `INSERT INTO pachinko_daily_activity (activity_date, winnings)
       VALUES (CURRENT_DATE, $1)
       ON CONFLICT (activity_date) DO UPDATE SET
         winnings = pachinko_daily_activity.winnings + EXCLUDED.winnings,
         updated_at = now()
       RETURNING activity_date, drops, wagered, winnings`,
      [Math.max(0, balanceDelta)]
    );
    pachinkoDailyState = {
      date: daily.rows[0]?.activity_date,
      drops: Number(daily.rows[0]?.drops) || 0,
      wagered: Number(daily.rows[0]?.wagered) || 0,
      winnings: Number(daily.rows[0]?.winnings) || 0
    };
    let itemReward = null;
    try {
      await applyInventoryWear(client, steamId, options.itemIds || [], 0.0025);
      const rewardItemId = cleanItemId(options.itemRewardId);
      if (rewardItemId) {
        const rewardItem = getArcadeItem(rewardItemId);
        const [granted] = await grantInventoryItem(client, steamId, rewardItemId, 1, 'pachinko_item_slot');
        itemReward = {
          itemId: rewardItemId,
          kind: options.itemRewardKind || rewardItem?.type || 'item',
          instanceId: granted?.instanceId || null
        };
      } else if (options.repairKitAwarded) {
        await grantInventoryItem(client, steamId, 'repairKit', 1, 'pachinko_repair_drop');
      }
    } catch (sideEffectErr) {
      console.warn('Pachinko score side effect skipped:', sideEffectErr.message);
    }
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    clearPublicProfileCache(steamId);
    return { newBalance, score: balanceDelta, b1Bonus, repairKitAwarded: !!options.repairKitAwarded, itemReward };
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Pachinko score award failed:', err.message);
    return null;
  } finally {
    client.release();
  }
}

async function deductPachinkoBet(steamId, amount, drops = 1) {
  if (!dbConnected) throw new Error('Database not connected');
  const totalAmount = requestedCoinAmount(amount, { maximum: GAME_MAX_BET, label: 'Bet' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [steamId]);
    if (!lock.rows[0]?.locked) throw new Error('Balance update already in progress');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    ensureWagerAllowed(currentBalance, totalAmount);
    const newBalance = currentBalance - totalAmount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, -totalAmount, 'pachinko_bet']);
    await addLotteryContribution(client, totalAmount, 'pachinko_bet', steamId, { drops });
    await incrementSeasonStats(client, steamId, { pachinko_drops: drops, pachinko_wagered: totalAmount });
    const daily = await client.query(
      `INSERT INTO pachinko_daily_activity (activity_date, drops, wagered)
       VALUES (CURRENT_DATE, $1, $2)
       ON CONFLICT (activity_date) DO UPDATE SET
         drops = pachinko_daily_activity.drops + EXCLUDED.drops,
         wagered = pachinko_daily_activity.wagered + EXCLUDED.wagered,
         updated_at = now()
       RETURNING activity_date, drops, wagered, winnings`,
      [drops, totalAmount]
    );
    pachinkoDailyState = {
      date: daily.rows[0]?.activity_date,
      drops: Number(daily.rows[0]?.drops) || 0,
      wagered: Number(daily.rows[0]?.wagered) || 0,
      winnings: Number(daily.rows[0]?.winnings) || 0
    };
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    clearPublicProfileCache(steamId);
    return newBalance;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function debitPlayerBalance(steamId, amount, reason) {
  if (!dbConnected) throw new Error('Database not connected');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [steamId]);
    if (!lock.rows[0]?.locked) throw new Error('Balance update already in progress');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    ensureWagerAllowed(currentBalance, amount);
    const newBalance = currentBalance - amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, -amount, reason]);
    if (['pachinko_bet', 'roulette_bet', 'crash_bet'].includes(String(reason || ''))) {
      await addLotteryContribution(client, amount, reason, steamId);
    }
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    return newBalance;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function creditPlayerBalance(steamId, amount, reason) {
  if (!dbConnected || !steamId || amount <= 0) return null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const b1Bonus = await getB1BonusForSteamId(steamId, client);
    const boostedAmount = applyB1BonusAmount(amount, b1Bonus);
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    const newBalance = currentBalance + boostedAmount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, boostedAmount, reason]);
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    return { newBalance, amount: boostedAmount, b1Bonus };
  } catch (err) {
    await client.query('ROLLBACK');
    return null;
  } finally {
    client.release();
  }
}

function rouletteSnapshot() {
  return {
    type: 'roulette_snapshot',
    phase: rouletteState.phase,
    spinId: rouletteState.spinId,
    nextSpinAt: rouletteState.nextSpinAt,
    result: rouletteState.result,
    betsOpen: rouletteState.phase === 'betting',
    bets: rouletteState.bets.map(bet => ({
      player: bet.ownerName,
      kind: bet.kind,
      value: bet.value,
      amount: bet.amount
    }))
  };
}

function broadcastRoulette(message) {
  const payload = typeof message === 'string' ? message : JSON.stringify(message);
  rouletteClients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  });
}

function rouletteBetWins(bet, result) {
  if (bet.kind === 'number') return Number(bet.value) === result.number ? 36 : 0;
  if (bet.kind === 'red') return result.color === 'red' ? 2 : 0;
  if (bet.kind === 'black') return result.color === 'black' ? 2 : 0;
  if (bet.kind === 'even') return result.number !== 0 && result.number % 2 === 0 ? 2 : 0;
  if (bet.kind === 'odd') return result.number % 2 === 1 ? 2 : 0;
  if (bet.kind === 'green') return result.number === 0 ? 18 : 0;
  return 0;
}

async function placeRouletteBet(ws, data) {
  if (!ws.steamId) return ws.send(JSON.stringify({ type: 'roulette_error', error: 'Sign in before betting.' }));
  if (rouletteState.phase !== 'betting' || Date.now() >= rouletteState.nextSpinAt - 700) {
    return ws.send(JSON.stringify({ type: 'roulette_error', error: 'Betting is closed for this spin.' }));
  }
  const kind = String(data.kind || '').slice(0, 20);
  const value = data.value === undefined ? null : Number(data.value);
  const validKinds = ['red', 'black', 'even', 'odd', 'green', 'number'];
  if (!validKinds.includes(kind) || (kind === 'number' && (!Number.isInteger(value) || value < 0 || value > 36))) {
    return ws.send(JSON.stringify({ type: 'roulette_error', error: 'Invalid roulette bet.' }));
  }
  let amount;
  try {
    amount = requestedCoinAmount(data.amount, { maximum: GAME_MAX_BET, label: 'Bet' });
  } catch (err) {
    return ws.send(JSON.stringify({ type: 'roulette_error', error: err.message || 'Invalid roulette bet.' }));
  }
  const spinTotal = rouletteState.bets
    .filter(bet => bet.steamId === ws.steamId)
    .reduce((sum, bet) => sum + (Number(bet.amount) || 0), 0);
  if (spinTotal + amount > GAME_MAX_BET) {
    return ws.send(JSON.stringify({ type: 'roulette_error', error: `Roulette spin total cannot exceed ${GAME_MAX_BET.toLocaleString()} coins.` }));
  }
  const itemId = cleanItemId(data.itemId || 'clash') || 'clash';
  const ownsBall = await validateOwnedCosmetic(ws.steamId, itemId, 'ball');
  if (!ownsBall) return ws.send(JSON.stringify({ type: 'roulette_error', error: 'You do not own that equipped ball.' }));
  let newBalance;
  try {
    newBalance = await debitPlayerBalance(ws.steamId, amount, 'roulette_bet');
    await incrementSeasonStats(pool, ws.steamId, { roulette_bets: 1, roulette_wagered: amount });
  } catch (err) {
    return ws.send(JSON.stringify({ type: 'roulette_error', error: /Insufficient balance|Balance cannot|balance is negative/.test(err.message) ? err.message : 'Could not place roulette bet.' }));
  }
  rouletteState.bets.push({
    steamId: ws.steamId,
    ownerName: String(data.ownerName || ws.steamId).slice(0, 80),
    itemId,
    amount,
    kind,
    value: kind === 'number' ? value : null
  });
  ws.send(JSON.stringify({ type: 'roulette_bet_accepted', new_balance: newBalance, amount, kind, value: kind === 'number' ? value : null }));
  broadcastRoulette(rouletteSnapshot());
}

async function createPachinkoBall(ws, data) {
  const clientIds = (Array.isArray(data.clientIds) ? data.clientIds : [])
    .slice(0, 25)
    .map(value => String(value || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80))
    .filter(Boolean);
  const sendError = error => ws.send(JSON.stringify({ type: 'pachinko_error', error, clientIds }));
  if (!ws.steamId) {
    sendError('Sign in before dropping synced balls.');
    return;
  }
  let bet;
  try {
    bet = requestedCoinAmount(data.bet, { maximum: GAME_MAX_BET, label: 'Bet' });
  } catch (err) {
    sendError(err.message || 'Invalid bet');
    return;
  }
  const count = Math.max(1, Math.min(25, Math.floor(Number(data.count) || 1)));
  const totalBet = normalizeCoinAmount(bet * count);
  if (totalBet > GAME_MAX_BET) {
    sendError(`Bundle bet cannot exceed ${GAME_MAX_BET.toLocaleString()} coins.`);
    return;
  }
  const itemId = cleanItemId(data.itemId || 'clash') || 'clash';
  const trailName = cleanItemId(data.trailName || 'none') || 'none';
  const social = data.social !== false;
  const [ownsBall, ownsTrail] = await Promise.all([
    validateOwnedCosmetic(ws.steamId, itemId, 'ball'),
    validateOwnedCosmetic(ws.steamId, trailName, 'trail')
  ]);
  if (!ownsBall || !ownsTrail) {
    sendError('Selected ball or trail is not owned or is listed.');
    return;
  }
  const cosmeticResult = DEFAULT_ARCADE_ITEM_IDS.has(itemId) ? { rows: [] } : await pool.query(
    `SELECT wear_float, wear_class, item_quality, paint_index, paint_seed
     FROM user_inventory
     WHERE steam_id = $1 AND item_id = $2 AND status = 'active' AND quantity > 0
       AND (wear_class <> 'wear' OR wear_float < 1)
     ORDER BY updated_at ASC
     LIMIT 1`,
    [ws.steamId, itemId]
  );
  const cosmetic = inventoryState(cosmeticResult.rows[0] || { wear_class: 'default', item_quality: 'default' });
  let newBalance;
  try {
    newBalance = await deductPachinkoBet(ws.steamId, totalBet, count);
  } catch (err) {
    sendError(/Insufficient balance|Balance cannot|balance is negative|Bet /.test(err.message) ? err.message : 'Could not place bet');
    return;
  }

  const ownerName = String(data.ownerName || ws.steamId).slice(0, 80);
  const batchId = `pf-${Date.now().toString(36)}-${pachinkoBallSeq}`;
  if (social) {
    pachinkoFeed.unshift({
      id: batchId,
      owner: ws.steamId,
      ownerName,
      itemId,
      quality: cosmetic.quality,
      paintIndex: cosmetic.paintIndex,
      paintSeed: cosmetic.paintSeed,
      count,
      bet,
      totalBet,
      winnings: 0,
      itemRewards: [],
      settled: 0,
      social,
      createdAt: Date.now()
    });
    if (pachinkoFeed.length > 30) pachinkoFeed.length = 30;
  }

  for (let i = 0; i < count; i++) {
    const id = `pb-${Date.now().toString(36)}-${pachinkoBallSeq++}`;
    const clientId = clientIds[i] || null;
    const lane = hashPachinkoSeed(clientId || id) % 3;
    const spawnX = PACHINKO_WIDTH / 2 + (lane - 1) * (PACHINKO_PIN_SPACING / 2);
    pachinkoBalls.set(id, {
      id,
      clientId,
      owner: ws.steamId,
      ownerName,
      itemId,
      trailName,
      wearFloat: cosmetic.wearFloat,
      wearClass: cosmetic.wearClass,
      quality: cosmetic.quality,
      paintIndex: cosmetic.paintIndex,
      paintSeed: cosmetic.paintSeed,
      batchId,
      bet,
      social,
      x: spawnX,
      y: 12 - i * 2.5,
      vx: 0,
      vy: 0.18,
      r: PACHINKO_BALL_RADIUS,
      rot: 0,
      randomState: securePachinkoRandomState(),
      scored: false,
      createdAt: Date.now(),
      maxY: 16,
      lastProgressAt: Date.now()
    });
    if (pachinkoBalls.size > PACHINKO_MAX_ACTIVE_BALLS) {
      const oldest = pachinkoBalls.keys().next().value;
      if (oldest) pachinkoBalls.delete(oldest);
    }
  }

  ws.send(JSON.stringify({
    type: 'pachinko_bet_accepted',
    bet,
    count,
    clientLocal: !!data.clientLocal,
    clientIds,
    new_balance: newBalance,
    balance_seq: nextPachinkoBalanceSeq()
  }));
  const dropPayload = { type: 'pachinko_drop', owner: ws.steamId, ownerName, count, itemId, trailName, batchId, bet, social, daily: pachinkoDailyState };
  if (social) broadcastPachinko(dropPayload);
  else sendPachinkoClient(ws, dropPayload);
  broadcastPachinkoSnapshot();
}

function resolvePachinkoServerPinCollision(ball, pin) {
  const minDist = ball.r + pin.r + 0.35;
  const dx = ball.x - pin.x;
  const dy = ball.y - pin.y;
  const distSq = dx * dx + dy * dy;
  if (distSq >= minDist * minDist) return false;
  const dist = Math.sqrt(distSq) || 0.0001;
  const nx = dx / dist;
  const ny = dy / dist;
  const overlap = minDist - dist;
  ball.x += nx * (overlap + 0.02);
  ball.y += ny * (overlap + 0.02);
  const normalVelocity = ball.vx * nx + ball.vy * ny;
  if (normalVelocity < 0) {
    ball.vx -= (1 + PACHINKO_RESTITUTION) * normalVelocity * nx;
    ball.vy -= (1 + PACHINKO_RESTITUTION) * normalVelocity * ny;
    const tangentKick = (pachinkoRandom(ball) - 0.5) * PACHINKO_COLLISION_JITTER;
    ball.vx += -ny * tangentKick;
    ball.vy += nx * tangentKick;
  }
  return true;
}

function stepPachinkoServer() {
  const awards = [];
  pachinkoBalls.forEach((ball, id) => {
    const speed = Math.hypot(ball.vx, ball.vy);
    const steps = Math.max(2, Math.min(6, Math.ceil(speed / 2.6)));
    for (let step = 0; step < steps; step++) {
      ball.vy += PACHINKO_GRAVITY / steps;
      ball.vx *= Math.pow(PACHINKO_DRAG_X, 1 / steps);
      ball.vy *= Math.pow(PACHINKO_DRAG_Y, 1 / steps);
      ball.vx = Math.max(-6, Math.min(6, ball.vx));
      ball.vy = Math.max(-6, Math.min(7, ball.vy));
      ball.x += ball.vx / steps;
      ball.y += ball.vy / steps;

      for (let pass = 0; pass < 2; pass++) {
        pachinkoPins.forEach(pin => resolvePachinkoServerPinCollision(ball, pin));
      }

      if (ball.x < ball.r) {
        ball.x = ball.r;
        ball.vx = Math.abs(ball.vx) * 0.72;
      } else if (ball.x > PACHINKO_WIDTH - ball.r) {
        ball.x = PACHINKO_WIDTH - ball.r;
        ball.vx = -Math.abs(ball.vx) * 0.72;
      }
    }
    ball.rot += ball.vx * 0.04;

    const now = Date.now();
    if (!Number.isFinite(ball.maxY) || ball.y > ball.maxY + 1) {
      ball.maxY = ball.y;
      ball.lastProgressAt = now;
    } else if (now - (ball.lastProgressAt || now) > 1200 && ball.y < PACHINKO_HEIGHT - 80) {
      const direction = ball.x < PACHINKO_WIDTH / 2 ? 1 : -1;
      ball.vx += direction * 0.055;
      ball.vy = Math.max(0.58, Math.abs(ball.vy) + 0.08);
      ball.lastProgressAt = now;
    }

    if (!ball.scored && ball.y > PACHINKO_HEIGHT - 48) {
      const board = pachinkoBoardState(now);
      const slot = pachinkoSlotFromX(ball.x, now);
      if (board.reverseSlots.has(slot) && !ball.reversed) {
        const lane = hashPachinkoSeed(`${ball.clientId || id}:reverse`) % 3;
        ball.x = PACHINKO_WIDTH / 2 + (lane - 1) * (PACHINKO_PIN_SPACING / 2);
        ball.y = 12;
        ball.vx = (pachinkoRandom(ball) - 0.5) * 1.35;
        ball.vy = 0.2;
        ball.rot = 0;
        ball.reversed = true;
        ball.maxY = 16;
        ball.lastProgressAt = now;
        return;
      }
      const itemReward = board.itemSlots.has(slot) ? pachinkoItemSlotReward(ball) : null;
      const slotMultiplier = itemReward ? 0 : Number(board.values[slot]) || 0;
      const slotPoints = normalizeCoinAmount(slotMultiplier * Math.max(0.001, ball.bet || 0.001), -1000000, 1000000);
      ball.scored = true;
      awards.push({
        id,
        clientId: ball.clientId,
        steamId: ball.owner,
        batchId: ball.batchId,
        score: slotPoints,
        multiplier: slotMultiplier,
        boardId: board.id,
        slot,
        social: ball.social !== false,
        itemIds: [ball.itemId, ball.trailName],
        itemRewardId: itemReward?.itemId || null,
        itemRewardKind: itemReward?.kind || null
      });
    }

    if (ball.y > PACHINKO_HEIGHT + 35 || now - ball.createdAt > 25000) {
      pachinkoBalls.delete(id);
    }
  });
  return awards;
}

async function settlePachinkoAwards(awards) {
  await Promise.all(awards.map(async award => {
    const result = await awardPachinkoScore(award.steamId, award.score, award);
    const feedEntry = pachinkoFeed.find(entry => entry.id === award.batchId);
    if (feedEntry) {
      feedEntry.winnings = normalizeCoinAmount(feedEntry.winnings + (result?.score ?? award.score));
      feedEntry.settled += 1;
      if (result?.itemReward?.itemId) {
        feedEntry.itemRewards.unshift({
          itemId: result.itemReward.itemId,
          kind: result.itemReward.kind || 'item'
        });
        if (feedEntry.itemRewards.length > 4) feedEntry.itemRewards.length = 4;
      }
    }
    const payload = {
      type: 'pachinko_score',
      ballId: award.id,
      clientId: award.clientId,
      steamId: award.steamId,
      score: result?.score ?? award.score,
      base_score: award.score,
      multiplier: award.multiplier,
      board_id: award.boardId,
      slot: award.slot,
      ...coinGainBonusFields(result?.b1Bonus),
      item_reward: result?.itemReward ? {
        item_id: result.itemReward.itemId,
        kind: result.itemReward.kind || 'item',
        instance_id: result.itemReward.instanceId || null
      } : null,
      repair_kit_awarded: result?.repairKitAwarded === true
    };
    if (result?.newBalance !== null && result?.newBalance !== undefined && Number.isFinite(Number(result.newBalance))) {
      payload.new_balance = result.newBalance;
      payload.balance_seq = nextPachinkoBalanceSeq();
    }
    if (award.social === false) sendPachinkoToSteamId(award.steamId, payload);
    else broadcastPachinko(payload);
    if (feedEntry) broadcastPachinko({ type: 'pachinko_feed', feed: pachinkoFeed.filter(entry => entry.social !== false).slice(0, 18), daily: pachinkoDailyState });
  }));
}

let pachinkoLastTickAt = Date.now();
let pachinkoTickAccumulator = 0;
let pachinkoBalanceSeq = 1;

function nextPachinkoBalanceSeq() {
  pachinkoBalanceSeq += 1;
  return pachinkoBalanceSeq;
}
setInterval(() => {
  const now = Date.now();
  pachinkoTickAccumulator += Math.min(100, now - pachinkoLastTickAt);
  pachinkoLastTickAt = now;
  const awards = [];
  let steps = 0;
  while (pachinkoTickAccumulator >= PACHINKO_SERVER_TICK_MS && steps < 6) {
    awards.push(...stepPachinkoServer());
    pachinkoTickAccumulator -= PACHINKO_SERVER_TICK_MS;
    steps += 1;
  }
  if (awards.length) {
    settlePachinkoAwards(awards).catch(err => console.error('Pachinko award failed:', err.message));
  }
}, 8).unref?.();

setInterval(() => {
  if (pachinkoClients.size > 0 && pachinkoBalls.size > 0) broadcastPachinkoSnapshot();
}, PACHINKO_SNAPSHOT_MS).unref?.();

setInterval(async () => {
  const now = Date.now();
  if (now < rouletteState.nextSpinAt || rouletteState.phase !== 'betting') return;
  rouletteState.phase = 'spinning';
  const number = Math.floor(Math.random() * 37);
  const result = {
    number,
    color: number === 0 ? 'green' : ROULETTE_RED.has(number) ? 'red' : 'black',
    spinId: rouletteState.spinId
  };
  const payouts = [];
  for (const bet of rouletteState.bets) {
    const multiplier = rouletteBetWins(bet, result);
    if (multiplier > 0) {
      const paid = await creditPlayerBalance(bet.steamId, bet.amount * multiplier, 'roulette_win');
      await incrementSeasonStats(pool, bet.steamId, { roulette_winnings: paid?.amount || bet.amount * multiplier });
      payouts.push({
        steamId: bet.steamId,
        player: bet.ownerName,
        amount: paid?.amount || bet.amount * multiplier,
        new_balance: paid?.newBalance ?? null,
        ...coinGainBonusFields(paid?.b1Bonus)
      });
    }
    try {
      await applyInventoryWear(pool, bet.steamId, [bet.itemId], 0.003);
      await applyEquippedWear(pool, bet.steamId, ['felt'], 0.001);
    } catch (err) {
      console.warn('Roulette item wear update failed:', err.message);
    }
  }
  rouletteState.result = result;
  broadcastRoulette({ type: 'roulette_spin', result, payouts, nextSpinAt: now + 20000 });
  rouletteSpinId += 1;
  rouletteState = {
    phase: 'betting',
    spinId: rouletteSpinId,
    nextSpinAt: now + 20000,
    result,
    bets: []
  };
  setTimeout(() => broadcastRoulette(rouletteSnapshot()), 900);
}, 250).unref?.();

function sendChatClient(client, message) {
  if (client.readyState === WebSocket.OPEN) client.send(typeof message === 'string' ? message : JSON.stringify(message));
}

function broadcastChat(message) {
  const payload = typeof message === 'string' ? message : JSON.stringify(message);
  chatClients.forEach(client => sendChatClient(client, payload));
}

function broadcastChatForMessage(type, message) {
  if (!message) return;
  chatClients.forEach(client => {
    if (chatClientCanSee(client, message)) sendChatClient(client, { type, message });
  });
}

function broadcastChatDelete(deletedMessage) {
  if (!deletedMessage) return;
  chatClients.forEach(client => {
    if (chatClientCanSee(client, deletedMessage)) sendChatClient(client, { type: 'chat_message_delete', id: deletedMessage.id });
  });
}

async function websocketHasAdultAccess(ws) {
  if (!adultSessionProofIsValid(ws.adultSessionProof, ws.steamId, ws.sessionToken)) return false;
  return accountHasAdultAccess(ws.steamId, pool);
}

async function sendChatHistory(ws, threadInput = {}) {
  if (!dbConnected) return sendChatClient(ws, { type: 'chat_error', error: 'Chat database is unavailable.' });
  try {
    const thread = chatThreadFromInput(threadInput, ws.steamId || null);
    if (thread.channel === CHAT_NSFW_CHANNEL && !(await websocketHasAdultAccess(ws))) {
      return sendChatClient(ws, { type: 'chat_error', error: 'Fresh 18+ session verification is required for #nsfw.' });
    }
    ws.chatChannel = thread.isDm ? 'dm' : thread.channel;
    ws.chatRecipientSteamId = thread.isDm ? thread.recipientSteamId : null;
    const messages = await loadChatMessages(CHAT_HISTORY_LIMIT, null, pool, ws.steamId || null, thread);
    sendChatClient(ws, { type: 'chat_history', messages });
  } catch (err) {
    sendChatClient(ws, { type: 'chat_error', error: 'Chat history unavailable.' });
  }
}

async function handleChatMessage(ws, data) {
  if (!ws.steamId) return sendChatClient(ws, { type: 'chat_error', error: 'Sign in to chat.' });
  if (!dbConnected) return sendChatClient(ws, { type: 'chat_error', error: 'Chat database is unavailable.' });
  if (!rateLimit(`chat:ws:${ws.steamId}`, 5000, 5)) return sendChatClient(ws, { type: 'chat_error', error: 'Slow down a little.' });
  try {
    const thread = chatThreadFromInput({
      channel: data.channel || ws.chatChannel,
      recipientSteamId: data.recipientSteamId || ws.chatRecipientSteamId,
      dm: data.dm
    }, ws.steamId);
    const adultAccess = await websocketHasAdultAccess(ws);
    const message = await insertChatMessage(ws.steamId, data.body, pool, {
      ...thread,
      gifUrl: data.gifUrl,
      messageKind: data.messageKind,
      adultAccess
    });
    broadcastChatForMessage('chat_message', message);
  } catch (err) {
    sendChatClient(ws, { type: 'chat_error', error: err.message || 'Message failed.' });
  }
}

async function handleChatEdit(ws, data) {
  if (!ws.steamId) return sendChatClient(ws, { type: 'chat_error', error: 'Sign in to edit chat.' });
  if (!dbConnected) return sendChatClient(ws, { type: 'chat_error', error: 'Chat database is unavailable.' });
  if (!rateLimit(`chat:ws-edit:${ws.steamId}`, 5000, 8)) return sendChatClient(ws, { type: 'chat_error', error: 'Slow down a little.' });
  try {
    const messageId = Number(data.id);
    if (!Number.isFinite(messageId) || messageId <= 0) throw new Error('Invalid message id');
    const adultAccess = await websocketHasAdultAccess(ws);
    const message = await updateChatMessage(ws.steamId, messageId, data.body, pool, { gifUrl: data.gifUrl, adultAccess });
    broadcastChatForMessage('chat_message_update', message);
  } catch (err) {
    sendChatClient(ws, { type: 'chat_error', error: err.message || 'Message edit failed.' });
  }
}

async function handleChatDelete(ws, data) {
  if (!ws.steamId) return sendChatClient(ws, { type: 'chat_error', error: 'Sign in to delete chat.' });
  if (!dbConnected) return sendChatClient(ws, { type: 'chat_error', error: 'Chat database is unavailable.' });
  if (!rateLimit(`chat:ws-delete:${ws.steamId}`, 5000, 8)) return sendChatClient(ws, { type: 'chat_error', error: 'Slow down a little.' });
  try {
    const messageId = Number(data.id);
    if (!Number.isFinite(messageId) || messageId <= 0) throw new Error('Invalid message id');
    const adultAccess = await websocketHasAdultAccess(ws);
    const deletedMessage = await deleteChatMessage(ws.steamId, messageId, pool, { adultAccess });
    broadcastChatDelete(deletedMessage);
  } catch (err) {
    sendChatClient(ws, { type: 'chat_error', error: err.message || 'Message delete failed.' });
  }
}

async function handleChatReaction(ws, data) {
  if (!ws.steamId) return sendChatClient(ws, { type: 'chat_error', error: 'Sign in to react.' });
  if (!dbConnected) return sendChatClient(ws, { type: 'chat_error', error: 'Chat database is unavailable.' });
  if (!rateLimit(`chat:ws-react:${ws.steamId}`, 2500, 12)) return sendChatClient(ws, { type: 'chat_error', error: 'Slow down a little.' });
  try {
    const messageId = Number(data.id);
    if (!Number.isFinite(messageId) || messageId <= 0) throw new Error('Invalid message id');
    const adultAccess = await websocketHasAdultAccess(ws);
    const result = await toggleChatReaction(ws.steamId, messageId, data.emote || data.name, pool, { adultAccess });
    broadcastChatForMessage('chat_message_update', result.message);
  } catch (err) {
    sendChatClient(ws, { type: 'chat_error', error: err.message || 'Reaction failed.' });
  }
}

wss.on('connection', (ws, req) => {
  if (req.headers.origin && !isAllowedOrigin(req.headers.origin)) {
    ws.close(1008, 'Origin not allowed');
    return;
  }
  ws.isAlive = true;
  ws.failedAuthAttempts = 0;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', async (message) => {
    try {
      const rawMessage = Buffer.isBuffer(message) ? message.toString('utf8') : String(message || '');
      if (rawMessage.length > 4096) {
        ws.send(JSON.stringify({ type: 'rate_limited', error: 'Message too large.' }));
        return;
      }
      const now = Date.now();
      if (!ws.rateWindowStart || now - ws.rateWindowStart >= 1000) {
        ws.rateWindowStart = now;
        ws.rateCount = 0;
      }
      ws.rateCount += 1;
      if (ws.rateCount > 50) {
        ws.send(JSON.stringify({ type: 'rate_limited', error: 'Too many websocket messages.' }));
        return;
      }
      const data = JSON.parse(rawMessage);
      if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.type !== 'string') {
        ws.send(JSON.stringify({ type: 'message_error', error: 'Invalid message.' }));
        return;
      }
      
      if (data.type === 'auth') {
        const steamId = await getUserFromToken(data.token);
        if (steamId) {
          ws.steamId = steamId;
          ws.sessionToken = String(data.token || '');
          ws.adultSessionProof = Object.prototype.hasOwnProperty.call(data, 'adultSession')
            ? String(data.adultSession || '')
            : String(readCookie(req, ADULT_SESSION_COOKIE) || '');
          ws.failedAuthAttempts = 0;
          userConnections.set(steamId, ws);
          ws.send(JSON.stringify({ type: 'auth_success', steamId }));
        } else {
          ws.failedAuthAttempts += 1;
          ws.send(JSON.stringify({ type: 'auth_error', error: 'Invalid token' }));
          if (ws.failedAuthAttempts >= 3) ws.close(1008, 'Authentication failed');
        }
      }

      else if (data.type === 'chat_join') {
        chatClients.add(ws);
        ws.chatJoined = true;
        await sendChatHistory(ws, data);
      }

      else if (data.type === 'chat_leave') {
        chatClients.delete(ws);
        ws.chatJoined = false;
      }

      else if (data.type === 'chat_message') {
        if (!ws.chatJoined) chatClients.add(ws);
        ws.chatJoined = true;
        await handleChatMessage(ws, data);
      }

      else if (data.type === 'chat_edit') {
        await handleChatEdit(ws, data);
      }

      else if (data.type === 'chat_delete') {
        await handleChatDelete(ws, data);
      }

      else if (data.type === 'chat_react') {
        await handleChatReaction(ws, data);
      }

      else if (data.type === 'pachinko_join') {
        pachinkoClients.add(ws);
        ws.pachinkoJoined = true;
        ws.send(JSON.stringify(pachinkoSnapshot(ws.steamId)));
      }

      else if (data.type === 'pachinko_leave') {
        pachinkoClients.delete(ws);
        ws.pachinkoJoined = false;
      }

      else if (data.type === 'pachinko_drop') {
        if (!ws.pachinkoJoined) pachinkoClients.add(ws);
        await createPachinkoBall(ws, data);
      }

      else if (data.type === 'roulette_join') {
        rouletteClients.add(ws);
        ws.rouletteJoined = true;
        ws.send(JSON.stringify(rouletteSnapshot()));
      }

      else if (data.type === 'roulette_leave') {
        rouletteClients.delete(ws);
        ws.rouletteJoined = false;
      }

      else if (data.type === 'roulette_bet') {
        if (!ws.rouletteJoined) rouletteClients.add(ws);
        await placeRouletteBet(ws, data);
      }
    } catch (e) {
      console.error('WebSocket message error:', e);
    }
  });
  
  ws.on('close', () => {
    chatClients.delete(ws);
    pachinkoClients.delete(ws);
    rouletteClients.delete(ws);
    if (ws.steamId) {
      userConnections.delete(ws.steamId);
    }
  });
});

const websocketHeartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

websocketHeartbeat.unref?.();

function requireApiKey(req, res, next) {
  const apiKey = String(req.headers['x-api-key'] || '');
  const expected = String(API_SECRET || '');
  const suppliedBuffer = Buffer.from(apiKey);
  const expectedBuffer = Buffer.from(expected);
  const valid = suppliedBuffer.length > 0
    && suppliedBuffer.length === expectedBuffer.length
    && crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);
  if (!valid) return res.status(401).json({ error: 'Invalid API key' });
  next();
}

function integrationTokenHash(token) {
  return crypto.createHmac('sha256', SESSION_COOKIE_SECRET)
    .update(String(token || ''))
    .digest('hex');
}

function makeIntegrationToken(prefix = 'int') {
  return `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
}

function cleanBridgeDeviceId(value) {
  return String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9_.:-]/g, '')
    .slice(0, 120) || null;
}

function cleanBridgeDisplayName(value, fallback = 'WEBFISHING') {
  return String(value || fallback)
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 80) || fallback;
}

function cleanSteamAuthTicket(value) {
  const ticket = String(value || '').trim().replace(/\s+/g, '');
  return /^[a-f0-9]{32,8192}$/i.test(ticket) ? ticket : '';
}

async function verifySteamAuthTicket(authTicket, expectedSteamId = '') {
  const ticket = cleanSteamAuthTicket(authTicket);
  if (!ticket) {
    const err = new Error('Missing Steam auth ticket');
    err.statusCode = 400;
    throw err;
  }
  if (!STEAM_TICKET_API_KEY) {
    const err = new Error('Steam API key is not configured');
    err.statusCode = 503;
    throw err;
  }
  const url = new URL('https://api.steampowered.com/ISteamUserAuth/AuthenticateUserTicket/v1/');
  url.searchParams.set('key', STEAM_TICKET_API_KEY);
  url.searchParams.set('appid', WEBFISHING_STEAM_APP_ID_VALUE);
  url.searchParams.set('ticket', ticket);
  const data = await fetchJsonWithTimeout(url.toString(), 8000);
  const params = data?.response?.params || data?.response || {};
  const steamId = String(params.steamid || '').trim();
  const ownerSteamId = String(params.ownersteamid || '').trim();
  if (!isValidSteamId(steamId)) {
    const err = new Error('Steam did not validate this WEBFISHING session');
    err.statusCode = 401;
    throw err;
  }
  const expected = String(expectedSteamId || '').trim();
  if (expected && expected !== steamId && expected !== ownerSteamId) {
    const err = new Error('Steam ticket does not match that Steam profile');
    err.statusCode = 403;
    throw err;
  }
  return { steamId, ownerSteamId, raw: params };
}

async function fetchSteamProfileSummary(steamId) {
  const key = STEAM_API_KEY || STEAM_TICKET_API_KEY;
  if (!key || !isValidSteamId(steamId)) return null;
  try {
    const url = new URL('https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/');
    url.searchParams.set('key', key);
    url.searchParams.set('steamids', steamId);
    const data = await fetchJsonWithTimeout(url.toString(), 8000);
    const player = data?.response?.players?.[0];
    if (!player) return null;
    return {
      username: cleanPublicUsername(player.personaname) || 'Steam User',
      avatar: player.avatarfull || player.avatarmedium || player.avatar || null,
      profileUrl: player.profileurl || `https://steamcommunity.com/profiles/${steamId}`,
      gameId: String(player.gameid || '').trim(),
      gameName: String(player.gameextrainfo || '').trim().slice(0, 120),
      personaState: Math.max(0, Number(player.personastate) || 0),
      lastLogoff: Number(player.lastlogoff) || null
    };
  } catch (err) {
    console.error(`Could not fetch Steam profile summary for ${steamId}: ${err.message}`);
    return null;
  }
}

async function refreshSteamGamePresence(accountId, steamId) {
  if (!dbConnected || !accountId || !isValidSteamId(steamId)) return null;
  const summary = await fetchSteamProfileSummary(steamId);
  if (!summary) return null;
  const gameId = String(summary.gameId || '').slice(0, 40);
  const gameName = String(summary.gameName || '').slice(0, 120);
  const gameUrl = gameId ? `https://store.steampowered.com/app/${encodeURIComponent(gameId)}/` : null;
  const gameIconUrl = steamGameIconUrl(gameId) || null;
  const earningsEnabled = STEAM_COIN_PRESENCE_APP_IDS.has(gameId);
  if (gameId && gameName) {
    await pool.query(
      `INSERT INTO user_presence (
         account_id, game_provider, game_id, game_name, game_url, game_icon_url,
         game_started_at, game_earnings_enabled, game_updated_at, updated_at
       )
       VALUES ($1, 'steam', $2, $3, $4, $5, NOW(), $6, NOW(), NOW())
       ON CONFLICT (account_id) DO UPDATE
       SET game_provider = 'steam',
           game_id = EXCLUDED.game_id,
           game_name = EXCLUDED.game_name,
           game_url = EXCLUDED.game_url,
           game_icon_url = EXCLUDED.game_icon_url,
           game_started_at = CASE
             WHEN user_presence.game_provider IS DISTINCT FROM 'steam'
               OR user_presence.game_id IS DISTINCT FROM EXCLUDED.game_id
             THEN NOW()
             ELSE COALESCE(user_presence.game_started_at, NOW())
           END,
           game_earnings_enabled = EXCLUDED.game_earnings_enabled,
           game_updated_at = NOW(),
           updated_at = NOW()`,
      [accountId, gameId, gameName, gameUrl, gameIconUrl, earningsEnabled]
    );
  } else {
    await pool.query(
      `UPDATE user_presence
       SET game_provider = NULL, game_id = NULL, game_name = NULL, game_url = NULL,
           game_icon_url = NULL, game_started_at = NULL, game_earnings_enabled = false,
           game_updated_at = NOW(), updated_at = NOW()
       WHERE account_id = $1
         AND (game_provider = 'steam' OR game_updated_at < NOW() - INTERVAL '3 minutes')`,
      [accountId]
    );
  }
  clearPublicProfileCache(accountId);
  invalidatePublicEconomyCache();
  const presence = await loadUserPresence(accountId, { includePrivate: true });
  broadcastToUser(accountId, { type: 'presence_update', presence });
  return presence.game || {
    provider: 'steam',
    id: null,
    name: null,
    url: null,
    iconUrl: '',
    startedAt: null,
    elapsedSeconds: 0,
    canEarnCoins: false,
    sessionCoinDelta: null,
    isPlaying: false,
    updatedAt: new Date().toISOString()
  };
}

async function refreshSteamLoginData(accountId, steamId) {
  const jobs = [
    ['emotes', () => refreshAllEmotes(accountId, steamId)],
    ['SAR level', () => refreshSarLevel(accountId, steamId)],
    ['game presence', () => refreshSteamGamePresence(accountId, steamId)]
  ];
  const results = await Promise.allSettled(jobs.map(([, job]) => job()));
  results.forEach((result, index) => {
    if (result.status === 'rejected' || result.value === null) {
      const detail = result.status === 'rejected' ? result.reason?.message || result.reason : 'no data returned';
      console.error(`Steam sign-in ${jobs[index][0]} refresh failed for ${steamId}:`, detail);
    }
  });
  return results;
}

async function findAccountBySteamProfile(client, steamId) {
  const result = await client.query(
    `SELECT p.steam_id, p.uid, p.username, p.balance, p.b1_count
     FROM players p
     LEFT JOIN auth_identities ai
       ON ai.account_id = p.steam_id
      AND ai.provider = 'steam'
      AND ai.provider_user_id = $1
     WHERE p.deleted_at IS NULL
       AND (p.steam_id = $1 OR ai.provider_user_id = $1)
     ORDER BY CASE WHEN p.steam_id = $1 THEN 0 ELSE 1 END
     LIMIT 1`,
    [steamId]
  );
  return result.rows[0] || null;
}

async function ensureWebfishingSteamAccount(client, steamId, profile = null) {
  const existing = await findAccountBySteamProfile(client, steamId);
  if (existing) {
    const refreshed = await client.query(
      `UPDATE players
       SET username = COALESCE(username, $2),
           avatar = COALESCE(avatar, $3),
           last_login_at = NOW()
       WHERE steam_id = $1
         AND deleted_at IS NULL
       RETURNING steam_id, uid, username, balance, b1_count`,
      [existing.steam_id, profile?.username || existing.username || 'Steam User', profile?.avatar || null]
    );
    await saveIdentity(client, existing.steam_id, {
      provider: 'steam',
      providerUserId: steamId,
      username: profile?.username || existing.username || 'Steam User',
      identityUsername: profile?.username || existing.username || 'Steam User',
      avatar: profile?.avatar || null,
      email: null
    });
    return { ...(refreshed.rows[0] || existing), created: false };
  }

  const username = profile?.username || 'Steam User';
  const avatar = profile?.avatar || null;
  const inserted = await client.query(
    `INSERT INTO players (steam_id, username, avatar, last_login_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (steam_id) DO UPDATE
     SET username = COALESCE(players.username, EXCLUDED.username),
         avatar = COALESCE(players.avatar, EXCLUDED.avatar),
         last_login_at = NOW()
     WHERE players.deleted_at IS NULL
     RETURNING steam_id, uid, username, balance, b1_count`,
    [steamId, username, avatar]
  );
  if (!inserted.rows.length) throw accountDeletedError();

  await saveIdentity(client, steamId, {
    provider: 'steam',
    providerUserId: steamId,
    username,
    identityUsername: username,
    avatar,
    email: null
  });
  return { ...inserted.rows[0], created: true };
}

async function issueIntegrationAccessToken(client, provider, providerUserId, accountId, options = {}) {
  const id = crypto.randomUUID();
  const token = makeIntegrationToken(provider === 'webfishing' ? 'wf' : 'int');
  const tokenHash = integrationTokenHash(token);
  const deviceId = cleanBridgeDeviceId(options.deviceId);
  const displayName = cleanBridgeDisplayName(options.displayName, provider);
  const scopes = Array.isArray(options.scopes) ? options.scopes : [];
  const metadata = options.metadata && typeof options.metadata === 'object' ? options.metadata : {};
  if (deviceId) {
    await client.query(
      `UPDATE integration_access_tokens
       SET revoked_at = COALESCE(revoked_at, NOW()), updated_at = NOW()
       WHERE provider = $1
         AND provider_user_id = $2
         AND device_id = $3
         AND revoked_at IS NULL`,
      [provider, providerUserId, deviceId]
    );
  }
  const inserted = await client.query(
    `INSERT INTO integration_access_tokens (
       id, provider, provider_user_id, account_id, token_hash, device_id,
       display_name, scopes, metadata, token_expires_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, NOW() + ($10::int * INTERVAL '1 day'))
     RETURNING id, token_expires_at`,
    [
      id,
      provider,
      providerUserId,
      accountId,
      tokenHash,
      deviceId,
      displayName,
      JSON.stringify(scopes),
      JSON.stringify(metadata),
      WEBFISHING_TOKEN_TTL_DAYS_VALUE
    ]
  );
  return { token, id: inserted.rows[0]?.id, expiresAt: inserted.rows[0]?.token_expires_at };
}

async function requireWebfishingToken(req, res, next) {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const token = getBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Missing WEBFISHING token' });
  try {
    await ensureAuthSchemaReady();
    const tokenHash = integrationTokenHash(token);
    const result = await pool.query(
      `WITH matched AS (
         SELECT iat.id, iat.account_id, iat.provider_user_id, iat.device_id, iat.scopes, iat.token_expires_at
         FROM integration_access_tokens iat
         JOIN players p ON p.steam_id = iat.account_id
         WHERE iat.provider = 'webfishing'
           AND iat.token_hash = $1
           AND iat.revoked_at IS NULL
           AND iat.token_expires_at > NOW()
           AND p.deleted_at IS NULL
         LIMIT 1
       ), touched AS (
         UPDATE integration_access_tokens iat
         SET last_seen_at = NOW(), updated_at = NOW()
         FROM matched
         WHERE iat.id = matched.id
         RETURNING iat.id
       )
       SELECT matched.*
       FROM matched`,
      [tokenHash]
    );
    const row = result.rows[0];
    if (!row) return res.status(401).json({ error: 'Invalid or expired WEBFISHING token' });
    req.integration = {
      provider: 'webfishing',
      tokenId: row.id,
      accountId: row.account_id,
      providerUserId: row.provider_user_id,
      deviceId: row.device_id,
      scopes: Array.isArray(row.scopes) ? row.scopes : []
    };
    next();
  } catch (err) {
    console.error('WEBFISHING token check failed:', err.message);
    res.status(500).json({ error: 'Could not verify WEBFISHING token' });
  }
}

function webfishingReason(value, fallback) {
  return String(value || fallback)
    .trim()
    .replace(/[^a-zA-Z0-9_.:-]/g, '_')
    .slice(0, 120) || fallback;
}

function webfishingMoneyAmount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.ceil(amount);
}

function cleanWebfishingProfileSlot(value) {
  return String(value || 'slot_0')
    .trim()
    .replace(/[^a-zA-Z0-9_.:-]/g, '_')
    .slice(0, 64) || 'slot_0';
}

const WEBFISHING_PROFILE_FLAGS = Object.freeze({
  import_allowed: false,
  save_sync: false,
  delete_local_save: false,
  native_save_preserved: true,
  preserve_native_save: true,
  override_native_save: true,
  skip_tutorial: true,
  restrict_servers: true,
  requires_resupply_locker: true
});

const WEBFISHING_APPEARANCE_OPTIONS = Object.freeze({
  species: Object.freeze(['cat', 'dog']),
  pattern: Object.freeze(['none', 'collie', 'tux', 'spotted', 'calico']),
  primary_color: Object.freeze(['white', 'tan', 'brown', 'red', 'maroon', 'grey', 'green', 'blue', 'purple', 'salmon', 'yellow', 'black', 'teal', 'olive', 'orange']),
  secondary_color: Object.freeze(['white', 'tan', 'brown', 'red', 'maroon', 'grey', 'green', 'blue', 'purple', 'salmon', 'yellow', 'black', 'teal', 'olive', 'orange']),
  tail: Object.freeze(['none', 'cat', 'dog', 'fluffy', 'short', 'fox'])
});

const WEBFISHING_DEFAULT_AVATAR_LOADOUT = Object.freeze({
  species: 'cat',
  pattern: 'none',
  primary_color: 'white',
  secondary_color: 'white',
  tail: 'cat'
});

const WEBFISHING_AVATAR_SLOTS = new Set(Object.keys(WEBFISHING_APPEARANCE_OPTIONS));

const WEBFISHING_AVATAR_SLOT_ALIASES = new Map([
  ['primarycolor', 'primary_color'],
  ['primary_colour', 'primary_color'],
  ['primarycolour', 'primary_color'],
  ['secondarycolor', 'secondary_color'],
  ['secondary_colour', 'secondary_color'],
  ['secondarycolour', 'secondary_color'],
  ['body', 'species'],
  ['fur', 'primary_color']
]);

const WEBFISHING_AVATAR_VALUE_ALIASES = new Map([
  ['gray', 'grey'],
  ['no_tail', 'none'],
  ['notail', 'none'],
  ['tuxedo', 'tux']
]);

const WEBFISHING_DEFAULT_SERVER_POLICY = Object.freeze({
  require_illicit_profile: true,
  require_resupply_locker: true,
  block_external_economy: true
});

function isPlainJsonObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJsonObject(value) {
  if (!isPlainJsonObject(value)) return {};
  return JSON.parse(JSON.stringify(value));
}

function normalizeWebfishingAvatarSlot(slotKey) {
  const raw = String(slotKey || '').trim().toLowerCase();
  const underscored = raw.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  return WEBFISHING_AVATAR_SLOT_ALIASES.get(underscored)
    || WEBFISHING_AVATAR_SLOT_ALIASES.get(underscored.replace(/_/g, ''))
    || underscored;
}

function normalizeWebfishingAvatarValue(slot, rawValue) {
  const source = isPlainJsonObject(rawValue)
    ? (rawValue.value ?? rawValue.id ?? rawValue.key ?? rawValue.name)
    : rawValue;
  const clean = String(source || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const aliased = WEBFISHING_AVATAR_VALUE_ALIASES.get(clean) || clean;
  return WEBFISHING_APPEARANCE_OPTIONS[slot]?.includes(aliased) ? aliased : null;
}

function webfishingAvatarLoadoutForClient(raw = {}) {
  const normalized = normalizeWebfishingAvatarLoadout(raw);
  const merged = { ...WEBFISHING_DEFAULT_AVATAR_LOADOUT };
  for (const [slot, value] of Object.entries(normalized)) {
    if (value === null) continue;
    merged[slot] = value;
  }
  return merged;
}

function webfishingProfileContract(profile = null, balancePayload = null) {
  const serverPolicy = {
    ...WEBFISHING_DEFAULT_SERVER_POLICY,
    ...(isPlainJsonObject(profile?.server_policy) ? profile.server_policy : {})
  };
  return {
    ...WEBFISHING_PROFILE_FLAGS,
    initialized: Boolean(profile),
    profile_slot: profile?.profile_slot || 'slot_0',
    status: profile?.status || 'needs_illicit_profile',
    avatar_loadout: webfishingAvatarLoadoutForClient(profile?.avatar_loadout),
    server_policy: serverPolicy,
    webfishing_money: balancePayload?.webfishing_money ?? null,
    crabcoin_balance: balancePayload?.crabcoin_balance ?? null
  };
}

function normalizeWebfishingAvatarLoadout(raw = {}) {
  const input = isPlainJsonObject(raw?.avatar_loadout) ? raw.avatar_loadout
    : isPlainJsonObject(raw?.loadout) ? raw.loadout
      : isPlainJsonObject(raw) ? raw
        : {};
  const out = {};
  for (const [slotKey, value] of Object.entries(input)) {
    const slot = normalizeWebfishingAvatarSlot(slotKey);
    if (!WEBFISHING_AVATAR_SLOTS.has(slot)) continue;
    if (value === null || value === false || value === '') {
      out[slot] = null;
      continue;
    }
    const appearanceValue = normalizeWebfishingAvatarValue(slot, value);
    if (appearanceValue) {
      out[slot] = appearanceValue;
    }
  }
  return out;
}

async function assertWebfishingLoadoutOwned(client, accountId, loadout) {
  const selections = Object.entries(loadout)
    .filter(([, value]) => value && value.item_id);
  if (!selections.length) return {};
  const itemIds = [...new Set(selections.map(([, value]) => value.item_id))];
  const instanceIds = [...new Set(selections.map(([, value]) => value.instance_id).filter(Boolean))];
  const owned = await client.query(
    `SELECT item_id, instance_id, quantity, status
     FROM user_inventory
     WHERE steam_id = $1
       AND item_id = ANY($2::text[])
       AND quantity > 0
       AND status IN ('active', 'trade_locked')`,
    [accountId, itemIds]
  );
  const ownedByItem = new Set(owned.rows.map(row => row.item_id));
  const ownedByInstance = new Set(owned.rows.map(row => String(row.instance_id)).filter(Boolean));
  for (const [slot, value] of selections) {
    if (value.instance_id && !ownedByInstance.has(String(value.instance_id))) {
      throw new Error(`WEBFISHING ${slot} item is not in your inventory`);
    }
    if (!value.instance_id && !ownedByItem.has(value.item_id)) {
      throw new Error(`WEBFISHING ${slot} item is not in your inventory`);
    }
  }
  return loadout;
}

function normalizeWebfishingItemDefinition(entry = {}) {
  const category = normalizeWebfishingCategory(entry.category || entry.type || 'cosmetic');
  const key = cleanWebfishingKey(entry.key || entry.item_key || entry.id || entry.itemId || entry.item_id);
  const explicitId = cleanItemId(entry.item_id || entry.itemId);
  const itemId = explicitId && isWebfishingItemId(explicitId)
    ? explicitId
    : makeWebfishingItemId(category, key || explicitId);
  if (!isWebfishingItemId(itemId)) throw new Error('WEBFISHING item ids must use the webfishing namespace');
  const rarity = normalizeWebfishingRarity(entry.rarity || entry.tier || 'Common');
  const definition = {
    id: itemId,
    name: String(entry.name || webfishingTitle(key)).replace(/\s+/g, ' ').trim().slice(0, 120) || webfishingTitle(key),
    category,
    type: webfishingTypeForCategory(category),
    rarity,
    tradable: entry.tradable !== false,
    marketable: entry.marketable !== false,
    repairable: entry.repairable !== false,
    properties: isPlainJsonObject(entry.properties) ? cloneJsonObject(entry.properties) : {}
  };
  definition.properties.webfishing_key = key;
  return definition;
}

async function upsertWebfishingDefinition(client, entry = {}) {
  const definition = normalizeWebfishingItemDefinition(entry);
  await client.query(
    `INSERT INTO webfishing_item_definitions (
       item_id, name, category, rarity, tradable, marketable, repairable, properties, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, NOW())
     ON CONFLICT (item_id) DO UPDATE
     SET name = EXCLUDED.name,
         category = EXCLUDED.category,
         rarity = EXCLUDED.rarity,
         tradable = EXCLUDED.tradable,
         marketable = EXCLUDED.marketable,
         repairable = EXCLUDED.repairable,
         properties = webfishing_item_definitions.properties || EXCLUDED.properties,
         updated_at = NOW()`,
    [
      definition.id,
      definition.name,
      definition.category,
      definition.rarity,
      definition.tradable,
      definition.marketable,
      definition.repairable,
      JSON.stringify(definition.properties)
    ]
  );
  webfishingDefinitionCache.set(definition.id, {
    id: definition.id,
    name: definition.name,
    type: definition.type,
    rarity: definition.rarity,
    price: 0,
    tradable: definition.tradable,
    marketable: definition.marketable,
    repairable: definition.repairable,
    properties: definition.properties || {},
    webfishing: true
  });
  return definition;
}

function webfishingStaticDefinition(entry = {}) {
  const [, category = 'cosmetic', ...keyParts] = String(entry.id || '').split(':');
  return {
    item_id: entry.id,
    key: keyParts.join(':') || entry.id,
    name: entry.name || webfishingTitle(keyParts.join(':') || entry.id),
    category: normalizeWebfishingCategory(category || entry.type),
    rarity: entry.rarity || 'Common',
    tradable: entry.tradable !== false,
    marketable: entry.marketable !== false,
    repairable: entry.repairable !== false,
    properties: {
      source: 'omerta_static_catalog',
      wiki_base_url: 'https://webfishing.wiki.gg/',
      icon_source: 'webfishing.wiki.gg',
      ...(isPlainJsonObject(entry.properties) ? cloneJsonObject(entry.properties) : {})
    }
  };
}

async function seedStaticWebfishingDefinitions(client) {
  if (!WEBFISHING_ITEMS_ENABLED) return [];
  const definitions = [];
  for (const entry of WEBFISHING_STATIC_CATALOG) {
    definitions.push(await upsertWebfishingDefinition(client, webfishingStaticDefinition(entry)));
  }
  return definitions;
}

async function ensureWebfishingDefaultItems(client, accountId) {
  if (!WEBFISHING_ITEMS_ENABLED) return [];
  if (!accountId) return [];
  await seedStaticWebfishingDefinitions(client);
  const existing = await client.query(
    `SELECT id
     FROM user_inventory
     WHERE steam_id = $1
       AND item_id = $2
       AND status IN ('active', 'trade_locked')
       AND quantity > 0
     LIMIT 1`,
    [accountId, WEBFISHING_STARTER_ITEM_ID]
  );
  if (existing.rows.length) return [];
  const granted = await grantInventoryItem(client, accountId, WEBFISHING_STARTER_ITEM_ID, 1, 'webfishing_profile_sync', {
    quality: 'default',
    wearClass: 'none',
    wearFloat: 0,
    acquisitionFloat: 0,
    acquisitionSeason: 'WEBFISHING'
  });
  return granted;
}

async function ensureWebfishingProfile(client, integration, options = {}) {
  const profileSlot = cleanWebfishingProfileSlot(options.profileSlot || options.profile_slot || options.saveSlot || options.save_slot || 'slot_0');
  const metadata = {
    import_allowed: false,
    save_sync: false,
    delete_local_save: options.localSaveDeleted === true,
    native_save_preserved: options.localSaveDeleted !== true,
    preserve_native_save: options.localSaveDeleted !== true,
    override_native_save: true,
    skip_tutorial: true,
    ...(isPlainJsonObject(options.metadata) ? cloneJsonObject(options.metadata) : {})
  };
  const existing = await client.query(
    `SELECT account_id, provider_user_id, profile_slot, status, avatar_loadout, server_policy,
            tutorial_skipped, local_save_deleted_at, metadata, created_at, last_synced_at
     FROM webfishing_profiles
     WHERE account_id = $1
     LIMIT 1
     FOR UPDATE`,
    [integration.accountId]
  );
  if (existing.rows.length) {
    const updated = await client.query(
      `UPDATE webfishing_profiles
       SET provider_user_id = $2,
           profile_slot = COALESCE(NULLIF($3, ''), profile_slot),
           server_policy = server_policy || $5::jsonb,
           tutorial_skipped = true,
           local_save_deleted_at = CASE WHEN $6::boolean THEN NOW() ELSE local_save_deleted_at END,
           metadata = metadata || $4::jsonb,
           last_synced_at = NOW()
       WHERE account_id = $1
       RETURNING account_id, provider_user_id, profile_slot, status, avatar_loadout, server_policy,
                 tutorial_skipped, local_save_deleted_at, metadata, created_at, last_synced_at`,
      [
        integration.accountId,
        integration.providerUserId,
        profileSlot,
        JSON.stringify(metadata),
        JSON.stringify(WEBFISHING_DEFAULT_SERVER_POLICY),
        options.localSaveDeleted === true
      ]
    );
    return { ...updated.rows[0], exists: true, created: false };
  }
  if (options.create !== true) {
    const err = new Error('Initialize the Illicit WEBFISHING profile before syncing inventory');
    err.statusCode = 409;
    throw err;
  }
  const created = await client.query(
    `INSERT INTO webfishing_profiles (
       account_id, provider_user_id, profile_slot, avatar_loadout, server_policy,
       tutorial_skipped, local_save_deleted_at, metadata
     )
     VALUES ($1, $2, $3, '{}'::jsonb, $4::jsonb, true, CASE WHEN $6::boolean THEN NOW() ELSE NULL END, $5::jsonb)
     RETURNING account_id, provider_user_id, profile_slot, status, avatar_loadout, server_policy,
               tutorial_skipped, local_save_deleted_at, metadata, created_at, last_synced_at`,
    [
      integration.accountId,
      integration.providerUserId,
      profileSlot,
      JSON.stringify(WEBFISHING_DEFAULT_SERVER_POLICY),
      JSON.stringify(metadata),
      options.localSaveDeleted === true
    ]
  );
  return { ...created.rows[0], exists: false, created: true };
}

function webfishingInventoryRow(row = {}) {
  const state = inventoryState(row);
  const item = getArcadeItem(row.item_id);
  return {
    item_id: row.item_id,
    instance_id: row.instance_id,
    quantity: Number(row.quantity) || 0,
    status: row.status || 'active',
    source: row.source || '',
    name: item?.name || webfishingTitle(row.item_id),
    type: item?.type || 'webfishing_cosmetic',
    rarity: item?.rarity || 'Common',
    tradable: item?.tradable !== false,
    marketable: item?.marketable !== false,
    repairable: item?.repairable !== false,
    properties: item?.properties || {},
    icon_url: item?.properties?.wiki_icon_url || item?.properties?.icon_url || '',
    wiki_page_url: item?.properties?.wiki_page_url || '',
    wear_float: state.wearFloat,
    acquisition_float: state.acquisitionFloat,
    wear_class: state.wearClass,
    repair_count: state.repairCount,
    item_quality: state.quality,
    paint_index: state.paintIndex,
    paint_seed: state.paintSeed,
    acquisition_season: state.acquisitionSeason,
    acquired_at: state.acquiredAt,
    favorite: state.favorite,
    nickname: state.nickname,
    binding: state.binding,
    mastery_xp: state.masteryXp,
    mastery_level: state.masteryLevel,
    use_count: state.useCount,
    traits: state.traits,
    provenance: state.provenance,
    last_used_at: state.lastUsedAt,
    broken_at: state.brokenAt
  };
}

async function webfishingInventoryPayload(accountId, client = pool) {
  if (!WEBFISHING_ITEMS_ENABLED) return { definitions: [], inventory: [] };
  const definitions = await client.query(
    `SELECT item_id, name, category, rarity, tradable, marketable, repairable, properties
     FROM webfishing_item_definitions
     ORDER BY category, rarity, name`
  );
  for (const row of definitions.rows) {
    const definition = normalizeWebfishingItemDefinition({
      item_id: row.item_id,
      name: row.name,
      category: row.category,
      rarity: row.rarity,
      tradable: row.tradable,
      marketable: row.marketable,
      repairable: row.repairable,
      properties: row.properties || {}
    });
    webfishingDefinitionCache.set(row.item_id, {
      id: definition.id,
      name: definition.name,
      type: definition.type,
      rarity: definition.rarity,
      price: 0,
      tradable: definition.tradable,
      marketable: definition.marketable,
      repairable: definition.repairable,
      properties: definition.properties || {},
      webfishing: true
    });
  }
  const inventory = await client.query(
    `SELECT id, instance_id, item_id, quantity, status, source, wear_float, acquisition_float,
            wear_class, repair_count, item_quality, paint_index, paint_seed, acquisition_season,
            acquired_at, updated_at, favorite, protected, nickname, binding, mastery_xp, mastery_level,
            use_count, traits, provenance, last_used_at, broken_at
     FROM user_inventory
     WHERE steam_id = $1
       AND item_id LIKE 'webfishing:%'
       AND quantity > 0
       AND status IN ('active', 'trade_locked')
     ORDER BY acquired_at DESC`,
    [accountId]
  );
  return {
    definitions: definitions.rows,
    inventory: inventory.rows.map(webfishingInventoryRow)
  };
}

async function webfishingBalancePayload(accountId, client = pool) {
  const result = await client.query(
    `SELECT steam_id, uid, username, balance, b1_count, updated_at
     FROM players
     WHERE steam_id = $1
       AND deleted_at IS NULL
     LIMIT 1`,
    [accountId]
  );
  const row = result.rows[0];
  if (!row) return null;
  const balance = Number(row.balance) || 0;
  const webfishingMoney = webfishingMoneyAmount(balance);
  return {
    success: true,
    steam_id: row.steam_id,
    account_id: row.steam_id,
    uid: row.uid,
    username: row.username,
    balance,
    crabcoin_balance: balance,
    webfishing_money: webfishingMoney,
    money: webfishingMoney,
    b1_count: Number(row.b1_count) || 0,
    updated_at: row.updated_at
  };
}

function webfishingStatsJson(row = {}) {
  const lastSeenAt = row.last_seen_at || null;
  return {
    season_id: row.season_id || 'season-0',
    fish_caught: Number(row.fish_caught) || 0,
    fish_sold: Number(row.fish_sold) || 0,
    total_sales: Number(row.total_sales) || 0,
    shop_purchases: Number(row.shop_purchases) || 0,
    shop_spent: Number(row.shop_spent) || 0,
    quests_completed: Number(row.quests_completed) || 0,
    species_discovered: Number(row.species_discovered) || 0,
    titles_unlocked: Number(row.titles_unlocked) || 0,
    cosmetics_owned: Number(row.cosmetics_owned) || 0,
    compendium: isPlainJsonObject(row.compendium) ? row.compendium : {},
    completed: row.completed === true || String(row.completed) === 'true',
    last_seen_at: lastSeenAt,
    in_game: lastSeenAt ? Date.now() - new Date(lastSeenAt).getTime() < 5 * 60 * 1000 : false,
    updated_at: row.updated_at || null
  };
}

async function webfishingStatsPayload(accountId, client = pool) {
  const result = await client.query(
    `SELECT *
     FROM webfishing_season_stats
     WHERE season_id = 'season-0' AND steam_id = $1
     LIMIT 1`,
    [accountId]
  );
  return webfishingStatsJson(result.rows[0] || {});
}

function webfishingNonNegativeInteger(value, max = 1000000) {
  const parsed = Math.floor(Number(value) || 0);
  return Math.max(0, Math.min(max, parsed));
}

function webfishingNonNegativeAmount(value, max = WEBFISHING_MAX_MUTATION_VALUE) {
  const parsed = Number(value) || 0;
  return normalizeCoinAmount(Math.max(0, Math.min(max, parsed)), 0, max);
}

function normalizeWebfishingStatsPatch(body = {}) {
  const stats = isPlainJsonObject(body.stats) ? body.stats : body;
  return {
    fish_caught: webfishingNonNegativeInteger(stats.fish_caught ?? stats.fishCaught),
    fish_sold: webfishingNonNegativeInteger(stats.fish_sold ?? stats.fishSold),
    total_sales: webfishingNonNegativeAmount(stats.total_sales ?? stats.totalSales ?? stats.sales),
    shop_purchases: webfishingNonNegativeInteger(stats.shop_purchases ?? stats.shopPurchases),
    shop_spent: webfishingNonNegativeAmount(stats.shop_spent ?? stats.shopSpent),
    quests_completed: webfishingNonNegativeInteger(stats.quests_completed ?? stats.questsCompleted),
    species_discovered: webfishingNonNegativeInteger(stats.species_discovered ?? stats.speciesDiscovered),
    titles_unlocked: webfishingNonNegativeInteger(stats.titles_unlocked ?? stats.titlesUnlocked),
    cosmetics_owned: webfishingNonNegativeInteger(stats.cosmetics_owned ?? stats.cosmeticsOwned),
    completed: stats.completed === true || String(stats.completed || '').toLowerCase() === 'true',
    compendium: isPlainJsonObject(stats.compendium) ? cloneJsonObject(stats.compendium) : {}
  };
}

async function touchWebfishingPresence(client, accountId, metadata = {}) {
  const safeMetadata = {
    in_game: true,
    last_game_presence_at: new Date().toISOString(),
    ...(isPlainJsonObject(metadata) ? cloneJsonObject(metadata) : {})
  };
  await client.query(
    `UPDATE webfishing_profiles
     SET last_synced_at = NOW(),
         metadata = metadata || $2::jsonb
     WHERE account_id = $1`,
    [accountId, JSON.stringify(safeMetadata)]
  );
  const result = await client.query(
    `INSERT INTO webfishing_season_stats (season_id, steam_id, last_seen_at, compendium)
     VALUES ('season-0', $1, NOW(), '{}'::jsonb)
     ON CONFLICT (season_id, steam_id) DO UPDATE
     SET last_seen_at = NOW(),
         updated_at = NOW()
     RETURNING *`,
    [accountId]
  );
  return webfishingStatsJson(result.rows[0] || {});
}

async function webfishingProfilePayload(accountId, client = pool) {
  const profileResult = await client.query(
    `SELECT account_id, provider_user_id, profile_slot, status, avatar_loadout, server_policy,
            tutorial_skipped, local_save_deleted_at, metadata, created_at, last_synced_at
     FROM webfishing_profiles
     WHERE account_id = $1
     LIMIT 1`,
    [accountId]
  );
  const inventoryPayload = await webfishingInventoryPayload(accountId, client);
  const balancePayload = await webfishingBalancePayload(accountId, client);
  const profile = profileResult.rows[0] || null;
  return {
    success: true,
    ...webfishingProfileContract(profile, balancePayload),
    profile,
    initialized: Boolean(profile),
    stats: await webfishingStatsPayload(accountId, client),
    definitions: inventoryPayload.definitions,
    inventory: inventoryPayload.inventory
  };
}

async function saveWebfishingAvatarLoadout(client, integration, rawLoadout) {
  const loadout = normalizeWebfishingAvatarLoadout(rawLoadout);
  await ensureWebfishingProfile(client, integration, { create: false });
  await assertWebfishingLoadoutOwned(client, integration.accountId, loadout);
  const current = await client.query(
    `SELECT avatar_loadout
     FROM webfishing_profiles
     WHERE account_id = $1
     LIMIT 1
     FOR UPDATE`,
    [integration.accountId]
  );
  const merged = normalizeWebfishingAvatarLoadout(current.rows[0]?.avatar_loadout);
  for (const [slot, value] of Object.entries(loadout)) {
    if (value === null) delete merged[slot];
    else merged[slot] = value;
  }
  const updated = await client.query(
    `UPDATE webfishing_profiles
     SET avatar_loadout = $2::jsonb,
         metadata = metadata || $3::jsonb,
         tutorial_skipped = true,
         last_synced_at = NOW()
     WHERE account_id = $1
     RETURNING account_id, provider_user_id, profile_slot, status, avatar_loadout, server_policy,
               tutorial_skipped, local_save_deleted_at, metadata, created_at, last_synced_at`,
    [
      integration.accountId,
      JSON.stringify(merged),
      JSON.stringify({ avatar_updated_at: new Date().toISOString() })
    ]
  );
  return updated.rows[0];
}

app.post('/api/integrations/webfishing/steam-auth', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const requestedSteamId = String(req.body?.steam_id || req.body?.steamId || '').trim();
  if (requestedSteamId && !isValidSteamId(requestedSteamId)) return res.status(400).json({ error: 'Invalid Steam profile id' });
  if (!rateLimit(`wf-steam-auth:${req.ip || req.socket.remoteAddress || 'unknown'}`, 60 * 1000, 12)) {
    return res.status(429).json({ error: 'Too many WEBFISHING auth attempts' });
  }
  const client = await pool.connect();
  try {
    await ensureAuthSchemaReady();
    const ticket = await verifySteamAuthTicket(req.body?.auth_ticket || req.body?.authTicket || req.body?.ticket, requestedSteamId);
    const steamProfile = await fetchSteamProfileSummary(ticket.steamId);
    await client.query('BEGIN');
    const account = await ensureWebfishingSteamAccount(client, ticket.steamId, steamProfile);
    const webfishingProfile = await ensureWebfishingProfile(client, {
      accountId: account.steam_id,
      providerUserId: ticket.steamId
    }, {
      create: true,
      localSaveDeleted: req.body?.local_save_deleted === true || req.body?.localSaveDeleted === true,
      metadata: {
        steam_auth: true,
        native_save_preserved: req.body?.native_save_preserved !== false,
        override_native_save: true,
        client_version: String(req.body?.client_version || req.body?.clientVersion || '').slice(0, 60)
      }
    });
    const issued = await issueIntegrationAccessToken(client, 'webfishing', ticket.steamId, account.steam_id, {
      deviceId: req.body?.device_id || req.body?.deviceId,
      displayName: req.body?.display_name || req.body?.displayName || 'WEBFISHING',
      scopes: ['balance:read', 'balance:add:webfishing', 'balance:deduct:webfishing', 'profile:webfishing', 'inventory:webfishing', 'server:webfishing', 'stats:webfishing'],
      metadata: {
        steam_app_id: WEBFISHING_STEAM_APP_ID_VALUE,
        owner_steam_id: ticket.ownerSteamId || ticket.steamId
      }
    });
    await ensureWebfishingDefaultItems(client, account.steam_id);
    await client.query('COMMIT');
    const balancePayload = {
      crabcoin_balance: Number(account.balance) || 0,
      webfishing_money: webfishingMoneyAmount(account.balance)
    };
    res.json({
      success: true,
      ...webfishingProfileContract(webfishingProfile, balancePayload),
      token_type: 'Bearer',
      access_token: issued.token,
      expires_at: issued.expiresAt,
      profile: webfishingProfile,
      account: {
        steam_id: account.steam_id,
        uid: account.uid,
        username: account.username,
        balance: Number(account.balance) || 0,
        crabcoin_balance: Number(account.balance) || 0,
        webfishing_money: webfishingMoneyAmount(account.balance),
        b1_count: Number(account.b1_count) || 0,
        created: account.created === true
      },
      steam: {
        steam_id: ticket.steamId,
        owner_steam_id: ticket.ownerSteamId || ticket.steamId
      }
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    const status = err.statusCode || 500;
    console.error('WEBFISHING Steam auth failed:', err.message);
    res.status(status).json({ error: status >= 500 ? 'WEBFISHING Steam auth failed' : err.message });
  } finally {
    client.release();
  }
});

app.get('/api/integrations/webfishing/balance', requireWebfishingToken, async (req, res) => {
  try {
    const payload = await webfishingBalancePayload(req.integration.accountId);
    if (!payload) return res.status(404).json({ error: 'Linked account not found' });
    res.json(payload);
  } catch (err) {
    console.error('WEBFISHING balance failed:', err.message);
    res.status(500).json({ error: 'Could not read WEBFISHING balance' });
  }
});

app.get('/api/integrations/webfishing/public-balance/:steamId', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const steamId = String(req.params.steamId || '').trim();
  if (!isValidSteamId(steamId)) return res.status(400).json({ error: 'Invalid Steam profile id' });
  if (!rateLimit(`wf-public-balance:${req.ip || req.socket.remoteAddress || 'unknown'}:${steamId}`, 30 * 1000, 20)) {
    return res.status(429).json({ error: 'WEBFISHING balance checks are cooling down' });
  }
  try {
    const account = await findAccountBySteamProfile(pool, steamId);
    if (!account) {
      return res.status(404).json({
        success: false,
        linked: false,
        steam_id: steamId,
        error: 'Steam profile is not linked to an Illicit account yet'
      });
    }
    const balancePayload = await webfishingBalancePayload(account.steam_id);
    let payload = {
      success: true,
      ...webfishingProfileContract(null, balancePayload),
      profile: null,
      stats: null,
      definitions: [],
      inventory: []
    };
    try {
      payload = await webfishingProfilePayload(account.steam_id);
    } catch (payloadErr) {
      console.warn('WEBFISHING public profile payload skipped:', payloadErr.message);
    }
    res.json({
      ...payload,
      linked: true,
      provider_user_id: steamId,
      steam_profile_id: steamId
    });
  } catch (err) {
    console.error('WEBFISHING public balance failed:', err.message);
    res.status(500).json({ error: 'Could not read WEBFISHING balance' });
  }
});

app.post('/api/integrations/webfishing/presence', requireWebfishingToken, async (req, res) => {
  try {
    const stats = await touchWebfishingPresence(pool, req.integration.accountId, {
      client_version: String(req.body?.client_version || req.body?.clientVersion || '').slice(0, 60),
      server_id: String(req.body?.server_id || req.body?.serverId || '').slice(0, 120)
    });
    clearPublicProfileCache(req.integration.accountId);
    res.json({ success: true, stats });
  } catch (err) {
    console.error('WEBFISHING presence failed:', err.message);
    res.status(500).json({ error: 'Could not update WEBFISHING presence' });
  }
});

app.get('/api/integrations/webfishing/stats', requireWebfishingToken, async (req, res) => {
  try {
    res.json({ success: true, stats: await webfishingStatsPayload(req.integration.accountId) });
  } catch (err) {
    logEndpointError(req, err, 'WEBFISHING stats load failed');
    res.status(500).json({ error: 'Could not load WEBFISHING stats' });
  }
});

app.post('/api/integrations/webfishing/stats', requireWebfishingToken, async (req, res) => {
  const patch = normalizeWebfishingStatsPatch(req.body || {});
  const mode = String(req.body?.mode || req.body?.writeMode || 'increment').toLowerCase() === 'set' ? 'set' : 'increment';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await ensureWebfishingProfile(client, req.integration, { create: false });
    const columns = ['fish_caught', 'fish_sold', 'total_sales', 'shop_purchases', 'shop_spent', 'quests_completed'];
    const setClauses = mode === 'set'
      ? columns.map(column => `${column} = EXCLUDED.${column}`)
      : columns.map(column => `${column} = webfishing_season_stats.${column} + EXCLUDED.${column}`);
    const result = await client.query(
      `INSERT INTO webfishing_season_stats (
         season_id, steam_id, fish_caught, fish_sold, total_sales, shop_purchases, shop_spent,
         quests_completed, species_discovered, titles_unlocked, cosmetics_owned, compendium, completed,
         last_seen_at, updated_at
       )
       VALUES ('season-0', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, NOW(), NOW())
       ON CONFLICT (season_id, steam_id) DO UPDATE
       SET ${setClauses.join(', ')},
           species_discovered = GREATEST(webfishing_season_stats.species_discovered, EXCLUDED.species_discovered),
           titles_unlocked = GREATEST(webfishing_season_stats.titles_unlocked, EXCLUDED.titles_unlocked),
           cosmetics_owned = GREATEST(webfishing_season_stats.cosmetics_owned, EXCLUDED.cosmetics_owned),
           compendium = webfishing_season_stats.compendium || EXCLUDED.compendium,
           completed = webfishing_season_stats.completed OR EXCLUDED.completed,
           last_seen_at = NOW(),
           updated_at = NOW()
       RETURNING *`,
      [
        req.integration.accountId,
        patch.fish_caught,
        patch.fish_sold,
        patch.total_sales,
        patch.shop_purchases,
        patch.shop_spent,
        patch.quests_completed,
        patch.species_discovered,
        patch.titles_unlocked,
        patch.cosmetics_owned,
        JSON.stringify(patch.compendium),
        patch.completed
      ]
    );
    await client.query('COMMIT');
    clearPublicProfileCache(req.integration.accountId);
    invalidatePublicEconomyCache();
    res.json({ success: true, stats: webfishingStatsJson(result.rows[0] || {}) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'WEBFISHING stats sync failed');
    res.status(err.statusCode || 400).json({ error: err.message || 'Could not sync WEBFISHING stats' });
  } finally {
    client.release();
  }
});

app.get('/api/integrations/webfishing/profile', requireWebfishingToken, async (req, res) => {
  try {
    const balance = await webfishingBalancePayload(req.integration.accountId);
    const profile = await pool.query(
      `SELECT account_id, provider_user_id, profile_slot, status, avatar_loadout, server_policy,
              tutorial_skipped, local_save_deleted_at, metadata, created_at, last_synced_at
       FROM webfishing_profiles
       WHERE account_id = $1
       LIMIT 1`,
      [req.integration.accountId]
    );
    const row = profile.rows[0] || null;
    res.json({
      success: true,
      ...webfishingProfileContract(row, balance),
      profile: row,
      initialized: Boolean(row),
      message: row
        ? 'Using Illicit WEBFISHING profile.'
        : 'Initialize an Illicit WEBFISHING profile before joining Resupply Locker servers.'
    });
  } catch (err) {
    logEndpointError(req, err, 'WEBFISHING profile load failed');
    res.status(500).json({ error: 'Could not load WEBFISHING profile' });
  }
});

app.post('/api/integrations/webfishing/profile/init', requireWebfishingToken, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const profile = await ensureWebfishingProfile(client, req.integration, {
      create: true,
      profileSlot: req.body?.profile_slot || req.body?.profileSlot || req.body?.save_slot || req.body?.saveSlot || 'slot_0',
      localSaveDeleted: req.body?.local_save_deleted === true || req.body?.localSaveDeleted === true,
      metadata: {
        client_version: String(req.body?.client_version || req.body?.clientVersion || '').slice(0, 60),
        gdweave: req.body?.gdweave === true,
        lure: req.body?.lure === true,
        native_save_preserved: req.body?.native_save_preserved !== false && req.body?.local_save_deleted !== true,
        override_native_save: req.body?.override_native_save !== false
      }
    });
    await ensureWebfishingDefaultItems(client, req.integration.accountId);
    const balance = await webfishingBalancePayload(req.integration.accountId, client);
    await client.query('COMMIT');
    res.json({
      success: true,
      ...webfishingProfileContract(profile, balance),
      profile,
      reset_local_profile: false,
      preserve_native_save: true,
      override_native_save: true,
      message: profile.created
        ? 'Created a distinct Illicit WEBFISHING profile. Native saves are preserved but ignored while the mod is enabled.'
        : 'Using existing Illicit WEBFISHING profile. Native saves remain preserved in the background.'
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'WEBFISHING profile initialization failed');
    res.status(err.statusCode || 500).json({ error: err.message || 'Could not initialize WEBFISHING profile' });
  } finally {
    client.release();
  }
});

app.get('/api/integrations/webfishing/save', requireWebfishingToken, async (req, res) => {
  res.status(410).json({
    error: 'WEBFISHING save mirroring has been removed. Native saves are preserved but ignored while the Illicit WEBFISHING profile is active.',
    ...WEBFISHING_PROFILE_FLAGS
  });
});

app.post('/api/integrations/webfishing/save', requireWebfishingToken, async (req, res) => {
  res.status(410).json({
    error: 'WEBFISHING save mirroring has been removed. Native saves are preserved but ignored while the Illicit WEBFISHING profile is active.',
    ...WEBFISHING_PROFILE_FLAGS
  });
});

app.get('/api/integrations/webfishing/inventory', requireWebfishingToken, async (req, res) => {
  try {
    res.json(await webfishingProfilePayload(req.integration.accountId));
  } catch (err) {
    console.error('WEBFISHING inventory failed:', err.message);
    res.status(500).json({ error: 'Could not load WEBFISHING inventory' });
  }
});

app.get('/api/integrations/webfishing/avatar', requireWebfishingToken, async (req, res) => {
  try {
    res.json(await webfishingProfilePayload(req.integration.accountId));
  } catch (err) {
    console.error('WEBFISHING avatar load failed:', err.message);
    res.status(500).json({ error: 'Could not load WEBFISHING avatar' });
  }
});

app.patch('/api/integrations/webfishing/avatar', requireWebfishingToken, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const profile = await saveWebfishingAvatarLoadout(client, req.integration, req.body || {});
    await client.query('COMMIT');
    res.json({
      success: true,
      ...webfishingProfileContract(profile),
      profile,
      inventory: (await webfishingInventoryPayload(req.integration.accountId)).inventory
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'WEBFISHING avatar update failed');
    res.status(400).json({ error: err.message || 'Could not save WEBFISHING avatar' });
  } finally {
    client.release();
  }
});

app.post('/api/integrations/webfishing/server/check', requireWebfishingToken, async (req, res) => {
  const rawPlayers = Array.isArray(req.body?.steam_ids || req.body?.steamIds || req.body?.players)
    ? (req.body.steam_ids || req.body.steamIds || req.body.players)
    : [];
  const requestedIds = rawPlayers
    .map(player => (typeof player === 'object' ? player.steam_id || player.steamId || player.id : player))
    .map(value => String(value || '').trim())
    .filter(Boolean)
    .slice(0, 64);
  const uniqueIds = [...new Set([req.integration.providerUserId, ...requestedIds].filter(isValidSteamId))];
  if (!uniqueIds.length) {
    return res.status(400).json({ error: 'WEBFISHING server check needs Steam profile ids' });
  }
  try {
    const result = await pool.query(
      `SELECT ai.provider_user_id AS steam_id,
              p.steam_id AS account_id,
              p.deleted_at,
              wp.account_id AS webfishing_account_id
       FROM auth_identities ai
       JOIN players p ON p.steam_id = ai.account_id
       LEFT JOIN webfishing_profiles wp ON wp.account_id = p.steam_id
       WHERE ai.provider = 'steam'
         AND ai.provider_user_id = ANY($1::text[])`,
      [uniqueIds]
    );
    const bySteam = new Map(result.rows.map(row => [row.steam_id, row]));
    const players = uniqueIds.map(steamId => {
      const row = bySteam.get(steamId);
      const allowed = Boolean(row?.account_id && !row?.deleted_at && row?.webfishing_account_id);
      return {
        steam_id: steamId,
        account_id: row?.account_id || null,
        allowed,
        reason: allowed ? 'resupply_locker_ready' : 'missing_illicit_webfishing_profile'
      };
    });
    const allowed = players.every(player => player.allowed);
    res.status(allowed ? 200 : 403).json({
      success: allowed,
      allowed,
      ...WEBFISHING_PROFILE_FLAGS,
      server_policy: WEBFISHING_DEFAULT_SERVER_POLICY,
      players
    });
  } catch (err) {
    console.error('WEBFISHING server check failed:', err.message);
    res.status(500).json({ error: 'Could not check WEBFISHING server membership' });
  }
});

function requireWebfishingItemsEnabled(req, res, next) {
  if (!WEBFISHING_ITEMS_ENABLED) {
    return res.status(503).json({
      error: 'WEBFISHING item sync is temporarily unavailable while the catalog is rebuilt.',
      items_enabled: false
    });
  }
  next();
}

app.post('/api/integrations/webfishing/definitions', requireWebfishingToken, requireWebfishingItemsEnabled, async (req, res) => {
  const entries = Array.isArray(req.body?.definitions) ? req.body.definitions : [req.body || {}];
  if (!entries.length || entries.length > 200) return res.status(400).json({ error: 'Send 1-200 WEBFISHING item definitions' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await ensureWebfishingProfile(client, req.integration, { create: false });
    const definitions = [];
    for (const entry of entries) definitions.push(await upsertWebfishingDefinition(client, entry));
    await client.query('COMMIT');
    res.json({ success: true, definitions });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'WEBFISHING definition sync failed');
    res.status(err.statusCode || 400).json({ error: err.message || 'Could not sync WEBFISHING definitions' });
  } finally {
    client.release();
  }
});

app.post('/api/integrations/webfishing/items/grant', requireWebfishingToken, requireWebfishingItemsEnabled, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await ensureWebfishingProfile(client, req.integration, { create: false });
    const definition = await upsertWebfishingDefinition(client, req.body?.definition || req.body || {});
    const quantity = Math.max(1, Math.min(25, Math.floor(Number(req.body?.quantity || 1))));
    const granted = await grantInventoryItem(client, req.integration.accountId, definition.id, quantity, webfishingReason(req.body?.source, 'webfishing_item_grant'), {
      quality: 'standard',
      wearFloat: 0,
      acquisitionFloat: 0,
      acquisitionSeason: 'WEBFISHING',
      wearClass: definition.repairable === false ? 'none' : 'wear'
    });
    await client.query('COMMIT');
    clearPublicProfileCache(req.integration.accountId);
    invalidatePublicEconomyCache();
    res.json({ success: true, item: definition, granted });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'WEBFISHING item grant failed');
    res.status(err.statusCode || 400).json({ error: err.message || 'Could not grant WEBFISHING item' });
  } finally {
    client.release();
  }
});

app.post('/api/integrations/webfishing/items/wear', requireWebfishingToken, requireWebfishingItemsEnabled, async (req, res) => {
  const amount = Math.max(0, Math.min(0.1, Number(req.body?.amount ?? req.body?.wear ?? 0.005)));
  const itemIds = Array.isArray(req.body?.item_ids || req.body?.itemIds)
    ? (req.body.item_ids || req.body.itemIds)
    : [req.body?.item_id || req.body?.itemId].filter(Boolean);
  if (!amount || !itemIds.length) return res.status(400).json({ error: 'Missing WEBFISHING wear amount or items' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await ensureWebfishingProfile(client, req.integration, { create: false });
    const safeIds = itemIds.map(cleanItemId).filter(itemId => itemId && isWebfishingItemId(itemId)).slice(0, 20);
    const worn = await applyInventoryWear(client, req.integration.accountId, safeIds, amount);
    await client.query('COMMIT');
    clearPublicProfileCache(req.integration.accountId);
    res.json({ success: true, worn, inventory: (await webfishingInventoryPayload(req.integration.accountId)).inventory });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'WEBFISHING item wear update failed');
    res.status(err.statusCode || 400).json({ error: err.message || 'Could not apply WEBFISHING wear' });
  } finally {
    client.release();
  }
});

app.post('/api/integrations/webfishing/items/repair', requireWebfishingToken, requireWebfishingItemsEnabled, async (req, res) => {
  const itemId = cleanItemId(req.body?.item_id || req.body?.itemId);
  const instanceId = req.body?.instance_id || req.body?.instanceId ? cleanAuctionId(req.body.instance_id || req.body.instanceId) : null;
  if (!itemId || !isWebfishingItemId(itemId)) return res.status(400).json({ error: 'Choose a WEBFISHING item to repair' });
  if ((req.body?.instance_id || req.body?.instanceId) && !instanceId) return res.status(400).json({ error: 'Invalid inventory instance' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await ensureWebfishingProfile(client, req.integration, { create: false });
    await consumeInventoryItem(client, req.integration.accountId, 'repairKit', 'active');
    const inventory = await client.query(
      `SELECT id, instance_id, wear_float, wear_class, item_quality, repair_count
       FROM user_inventory
       WHERE steam_id = $1 AND item_id = $2 AND status = 'active' AND quantity > 0
         AND ($3::uuid IS NULL OR instance_id = $3::uuid)
       ORDER BY acquired_at ASC
       LIMIT 1
       FOR UPDATE`,
      [req.integration.accountId, itemId, instanceId]
    );
    if (!inventory.rows.length) throw new Error('WEBFISHING item not found');
    const row = inventory.rows[0];
    if (row.wear_class !== 'wear' || !isStandardWearQuality(row.item_quality)) throw new Error('That item does not use repairs');
    if ((Number(row.wear_float) || 0) <= 0) throw new Error('That item is already Factory New');
    const refurbishedFloat = 0.06;
    await client.query(
      `UPDATE user_inventory
       SET wear_float = $2, broken_at = NULL, repair_count = repair_count + 1, updated_at = NOW()
       WHERE id = $1`,
      [row.id, refurbishedFloat]
    );
    await client.query('COMMIT');
    clearPublicProfileCache(req.integration.accountId);
    res.json({
      success: true,
      item_id: itemId,
      instance_id: row.instance_id,
      wear_float: refurbishedFloat,
      repair_count: (Number(row.repair_count) || 0) + 1,
      inventory: (await webfishingInventoryPayload(req.integration.accountId)).inventory
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logEndpointError(req, err, 'WEBFISHING item repair failed');
    res.status(err.statusCode || 400).json({ error: err.message || 'Could not repair WEBFISHING item' });
  } finally {
    client.release();
  }
});

app.get('/api/integrations/webfishing/trades', requireWebfishingToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, from_user, to_user, from_items_json, to_items_json, status, created_at, updated_at
       FROM trade_offers
       WHERE from_user = $1 OR to_user = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.integration.accountId]
    );
    res.json({ success: true, trades: result.rows });
  } catch (err) {
    logEndpointError(req, err, 'WEBFISHING trade list failed');
    res.status(500).json({ error: 'Could not load WEBFISHING trades' });
  }
});

app.post('/api/integrations/webfishing/trades/create', requireWebfishingToken, requireWebfishingItemsEnabled, async (req, res) => {
  const toUser = String(req.body?.to_user || req.body?.toUser || '').trim();
  const itemId = cleanItemId(req.body?.item_id || req.body?.itemId);
  const instanceId = req.body?.instance_id || req.body?.instanceId ? cleanAuctionId(req.body.instance_id || req.body.instanceId) : null;
  if (!isValidPlayerId(toUser) || toUser === req.integration.accountId) return res.status(400).json({ error: 'Invalid trade recipient' });
  if (!itemId || !isWebfishingItemId(itemId)) return res.status(400).json({ error: 'Choose a WEBFISHING item to trade' });
  if ((req.body?.instance_id || req.body?.instanceId) && !instanceId) return res.status(400).json({ error: 'Invalid inventory instance' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await ensureWebfishingProfile(client, req.integration, { create: false });
    const recipient = await client.query('SELECT steam_id FROM players WHERE steam_id = $1 AND deleted_at IS NULL LIMIT 1', [toUser]);
    if (!recipient.rows.length) throw new Error('Recipient not found');
    const moved = await moveInventoryItem(client, req.integration.accountId, itemId, 'active', 'trade_locked', 'webfishing_trade_offer', instanceId);
    const fromItems = [{ itemId, instanceId: moved.instanceId, qty: 1 }];
    const trade = await client.query(
      `INSERT INTO trade_offers (from_user, to_user, from_items_json, to_items_json)
       VALUES ($1, $2, $3::jsonb, '[]'::jsonb)
       RETURNING *`,
      [req.integration.accountId, toUser, JSON.stringify(fromItems)]
    );
    await client.query('COMMIT');
    insertChatMessage(req.integration.accountId, 'WEBFISHING trade offer sent.', pool, {
      recipientSteamId: toUser,
      messageKind: 'trade_offer'
    }).then(message => broadcastChatForMessage('chat_message', message)).catch(() => {});
    res.json({ success: true, trade: trade.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.message !== 'Recipient not found') logEndpointError(req, err, 'WEBFISHING trade creation failed');
    res.status(err.message === 'Recipient not found' ? 404 : 400).json({ error: err.message || 'Could not create WEBFISHING trade' });
  } finally {
    client.release();
  }
});

app.post('/api/integrations/webfishing/sell-fish', requireWebfishingToken, async (req, res) => {
  const accountId = req.integration.accountId;
  if (!rateLimit(`wf-add:${accountId}`, 60 * 1000, 30)) return res.status(429).json({ error: 'WEBFISHING credits are being updated too quickly' });
  let amount;
  try {
    amount = requestedCoinAmount(req.body?.amount, { maximum: WEBFISHING_MAX_MUTATION_VALUE, label: 'Sale amount' });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const reason = webfishingReason(req.body?.reason, 'webfishing_sell_fish');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const earned = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS earned
       FROM transactions
       WHERE steam_id = $1
         AND amount > 0
         AND reason LIKE 'webfishing_%'
         AND created_at >= NOW() - INTERVAL '24 hours'`,
      [accountId]
    );
    const alreadyEarned = Number(earned.rows[0]?.earned) || 0;
    if (WEBFISHING_DAILY_CREDIT_CAP_VALUE > 0 && alreadyEarned + amount > WEBFISHING_DAILY_CREDIT_CAP_VALUE) {
      await client.query('ROLLBACK');
      return res.status(429).json({
        error: 'WEBFISHING daily credit cap reached',
        daily_cap: WEBFISHING_DAILY_CREDIT_CAP_VALUE,
        remaining: Math.max(0, normalizeCoinAmount(WEBFISHING_DAILY_CREDIT_CAP_VALUE - alreadyEarned, 0))
      });
    }
    const player = await ensurePlayer(client, accountId);
    const newBalance = normalizeCoinAmount((Number(player.balance) || 0) + amount, -1000000, 1000000);
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, accountId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [accountId, amount, reason]);
    await client.query(
      `INSERT INTO webfishing_season_stats (season_id, steam_id, fish_sold, total_sales, last_seen_at, updated_at)
       VALUES ('season-0', $1, 1, $2, NOW(), NOW())
       ON CONFLICT (season_id, steam_id) DO UPDATE
       SET fish_sold = webfishing_season_stats.fish_sold + 1,
           total_sales = webfishing_season_stats.total_sales + EXCLUDED.total_sales,
           last_seen_at = NOW(),
           updated_at = NOW()`,
      [accountId, amount]
    );
    await client.query('COMMIT');
    clearPublicProfileCache(accountId);
    res.json({
      success: true,
      new_balance: newBalance,
      balance: newBalance,
      crabcoin_balance: newBalance,
      webfishing_money: webfishingMoneyAmount(newBalance),
      amount,
      daily_cap: WEBFISHING_DAILY_CREDIT_CAP_VALUE
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('WEBFISHING sell fish failed:', err.message);
    res.status(500).json({ error: 'Could not credit WEBFISHING sale' });
  } finally {
    client.release();
  }
});

app.post('/api/integrations/webfishing/shop-purchase', requireWebfishingToken, requireWebfishingItemsEnabled, async (req, res) => {
  const accountId = req.integration.accountId;
  if (!rateLimit(`wf-deduct:${accountId}`, 60 * 1000, 60)) return res.status(429).json({ error: 'WEBFISHING purchases are being updated too quickly' });
  let amount;
  try {
    amount = requestedCoinAmount(req.body?.amount || req.body?.cost, { maximum: WEBFISHING_MAX_MUTATION_VALUE, label: 'Purchase amount' });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const itemKey = webfishingReason(req.body?.item_key || req.body?.itemKey || 'item', 'item');
  const reason = webfishingReason(req.body?.reason, `webfishing_shop_purchase:${itemKey}`);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await ensurePlayer(client, accountId);
    ensureBalanceReserve(player.balance, amount);
    const newBalance = normalizeCoinAmount((Number(player.balance) || 0) - amount, ECONOMY_MIN_AMOUNT, 1000000);
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, accountId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [accountId, -amount, reason]);
    await client.query(
      `INSERT INTO webfishing_season_stats (season_id, steam_id, shop_purchases, shop_spent, last_seen_at, updated_at)
       VALUES ('season-0', $1, 1, $2, NOW(), NOW())
       ON CONFLICT (season_id, steam_id) DO UPDATE
       SET shop_purchases = webfishing_season_stats.shop_purchases + 1,
           shop_spent = webfishing_season_stats.shop_spent + EXCLUDED.shop_spent,
           last_seen_at = NOW(),
           updated_at = NOW()`,
      [accountId, amount]
    );
    let grantedItem = null;
    const grantEntry = req.body?.grant_item || req.body?.grantItem || req.body?.definition || null;
    if (grantEntry && typeof grantEntry === 'object') {
      await ensureWebfishingProfile(client, req.integration, { create: false });
      const definition = await upsertWebfishingDefinition(client, grantEntry);
      const [granted] = await grantInventoryItem(client, accountId, definition.id, 1, 'webfishing_shop_purchase', {
        quality: 'standard',
        wearFloat: 0,
        acquisitionFloat: 0,
        acquisitionSeason: 'WEBFISHING',
        wearClass: definition.repairable === false ? 'none' : 'wear'
      });
      grantedItem = { definition, instance: granted };
    }
    await client.query('COMMIT');
    clearPublicProfileCache(accountId);
    res.json({
      success: true,
      new_balance: newBalance,
      balance: newBalance,
      crabcoin_balance: newBalance,
      webfishing_money: webfishingMoneyAmount(newBalance),
      amount,
      granted_item: grantedItem
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (/Insufficient balance|Balance cannot/.test(err.message)) return res.status(400).json({ error: err.message });
    logEndpointError(req, err, 'WEBFISHING shop purchase failed');
    res.status(500).json({ error: 'Could not deduct WEBFISHING purchase' });
  } finally {
    client.release();
  }
});

app.post('/api/integrations/webfishing/revoke', requireWebfishingToken, async (req, res) => {
  try {
    await pool.query(
      `UPDATE integration_access_tokens
       SET revoked_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [req.integration.tokenId]
    );
    res.json({ success: true });
  } catch (err) {
    logEndpointError(req, err, 'WEBFISHING token revocation failed');
    res.status(500).json({ error: 'Could not revoke WEBFISHING token' });
  }
});

app.post('/api/private/refresh-emotes', requireApiKey, async (req, res) => {
  const { steam_id } = req.body;
  if (!steam_id) return res.status(400).json({ error: 'Missing steam_id' });
  
  try {
    const result = await refreshAllEmotes(steam_id);
    if (result) {
      res.json({ 
        success: true, 
        steam_id: steam_id,
        b1_count: result.b1Count,
        total_emotes: result.emotesMap.size
      });
    } else {
      res.status(500).json({ error: 'Failed to refresh emotes' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/private/balance/:steamId', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const steamId = String(req.params.steamId || '').trim();
  if (!isValidPlayerId(steamId)) return res.status(400).json({ error: 'Invalid account id' });
  try {
    const player = await pool.query(
      `SELECT steam_id, uid, username, balance, b1_count, updated_at
       FROM players
       WHERE steam_id = $1`,
      [steamId]
    );
    if (!player.rows.length) {
      return res.json({
        success: true,
        steam_id: steamId,
        account_id: steamId,
        exists: false,
        balance: 0,
        b1_count: 0
      });
    }
    const row = player.rows[0];
    res.json({
      success: true,
      steam_id: row.steam_id,
      account_id: row.steam_id,
      exists: true,
      uid: row.uid,
      username: row.username,
      balance: Number(row.balance) || 0,
      b1_count: Number(row.b1_count) || 0,
      updated_at: row.updated_at
    });
  } catch (err) {
    console.error('Private balance lookup failed:', err.message);
    res.status(500).json({ error: 'Failed to fetch balance' });
  }
});

app.post('/api/private/add', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const steam_id = String(req.body.steam_id || '').trim();
  if (!isValidPlayerId(steam_id)) return res.status(400).json({ error: 'Invalid account id' });
  let amount;
  try {
    amount = requestedCoinAmount(req.body.amount, { maximum: 1000000, label: 'Amount' });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const reason = String(req.body.reason || 'admin_add').trim().slice(0, 120) || 'admin_add';
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steam_id]);
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steam_id]);
      player.rows.push({ balance: 0 });
    }
    const newBalance = parseFloat(player.rows[0].balance) + amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steam_id, amount, reason]);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    logEndpointError(req, err, 'Private balance credit failed');
    res.status(500).json({ error: 'Failed to add balance' });
  } finally {
    client.release();
  }
});

app.post('/api/private/deduct', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const steam_id = String(req.body.steam_id || '').trim();
  if (!isValidPlayerId(steam_id)) return res.status(400).json({ error: 'Invalid account id' });
  let amount;
  try {
    amount = requestedCoinAmount(req.body.amount, { maximum: 1000000, label: 'Amount' });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const reason = String(req.body.reason || 'admin_deduct').trim().slice(0, 120) || 'admin_deduct';
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steam_id]);
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steam_id]);
      player.rows.push({ balance: 0 });
    }
    ensureBalanceReserve(player.rows[0].balance, amount);
    const newBalance = parseFloat(player.rows[0].balance) - amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steam_id, -amount, reason]);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    if (/Insufficient balance|Balance cannot/.test(err.message)) return res.status(400).json({ error: err.message });
    logEndpointError(req, err, 'Private balance deduction failed');
    res.status(500).json({ error: 'Failed to deduct balance' });
  } finally {
    client.release();
  }
});

app.post('/api/private/set-b1', requireApiKey, async (req, res) => {
  const { steam_id, count } = req.body;
  if (!steam_id || typeof count !== 'number') return res.status(400).json({ error: 'Invalid parameters' });
  await persistB1CountForSteamInventory(steam_id, steam_id, count);
  res.json({ success: true });
});

app.post('/api/private/set-b1-classid', requireApiKey, async (req, res) => {
  const { classid } = req.body;
  if (!classid) return res.status(400).json({ error: 'Missing classid' });
  
  try {
    await pool.query(
      `INSERT INTO app_config (key, value, description) 
       VALUES ('b1_classid', $1, 'ClassID for the :B1: Steam emote from Summer Getaway badge')
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [classid]
    );
    res.json({ success: true, classid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/private/b1-resync-all', requireApiKey, async (req, res) => {
  const limit = parseLimit(req.body.limit, 25, 250);
  try {
    const result = await pool.query(`
      SELECT p.steam_id AS account_id,
             COALESCE(
               CASE WHEN p.steam_id ~ '^[0-9]{17}$' THEN p.steam_id END,
               linked.provider_user_id
             ) AS steam_inventory_id
      FROM players p
      LEFT JOIN LATERAL (
        SELECT provider_user_id
        FROM auth_identities
        WHERE account_id = p.steam_id AND provider = 'steam'
        ORDER BY last_login_at DESC NULLS LAST, linked_at DESC NULLS LAST
        LIMIT 1
      ) linked ON true
      WHERE COALESCE(
          CASE WHEN p.steam_id ~ '^[0-9]{17}$' THEN p.steam_id END,
          linked.provider_user_id
        ) ~ '^[0-9]{17}$'
      ORDER BY p.b1_last_synced NULLS FIRST
      LIMIT $1
    `, [limit]);
    for (const row of result.rows) queueB1Retry(row.account_id, row.steam_inventory_id);
    res.json({ success: true, queued: result.rows.length });
  } catch (err) {
    res.status(500).json({ error: 'Failed to queue B1 resync' });
  }
});

app.post('/api/private/add-inventory-item', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const steam_id = String(req.body.steam_id || '').trim();
  const item_id = cleanItemId(req.body.item_id || req.body.itemId);
  const quantity = Math.max(1, Math.min(100, Math.floor(Number(req.body.quantity) || 1)));
  const source = String(req.body.source || 'admin_grant').trim().slice(0, 120) || 'admin_grant';
  if (!isValidPlayerId(steam_id) || !item_id) return res.status(400).json({ error: 'Missing required fields' });
  
  try {
    const granted = await grantInventoryItem(pool, steam_id, item_id, quantity, source);
    res.json({ success: true, granted: granted.length });
  } catch (err) {
    logEndpointError(req, err, 'Private inventory grant failed');
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/private/inventory/:steamId', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const steamId = String(req.params.steamId || '').trim();
  if (!isValidPlayerId(steamId)) return res.status(400).json({ error: 'Invalid account id' });
  try {
    const result = await pool.query(`
      SELECT id, instance_id, item_id, quantity, status, source, wear_float, acquisition_float,
             wear_class, repair_count, item_quality, paint_index, paint_seed, acquisition_season, acquired_at, updated_at,
             favorite, protected, nickname, binding, mastery_xp, mastery_level, use_count, traits, provenance, last_used_at, broken_at
      FROM user_inventory
      WHERE steam_id = $1 AND status = 'active' AND quantity > 0
      ORDER BY acquired_at DESC
    `, [steamId]);
    const loadout = await pool.query(
      'SELECT ball_item_id, trail_item_id, cue_item_id, cue_ball_item_id, felt_item_id FROM user_loadout WHERE steam_id = $1',
      [steamId]
    );
    res.json({
      steam_id: steamId,
      inventory: result.rows,
      loadout: loadout.rows[0] || {
        ball_item_id: 'clash',
        trail_item_id: 'none',
        cue_item_id: 'defaultCue',
        cue_ball_item_id: 'defaultCueBall',
        felt_item_id: 'greenFelt'
      }
    });
  } catch (err) {
    logEndpointError(req, err, 'Private inventory lookup failed');
    res.status(500).json({ error: 'Failed to fetch private inventory' });
  }
});

app.post('/api/private/create-item', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const name = String(req.body.name || '').trim().slice(0, 120);
  const type = String(req.body.type || 'item').trim().slice(0, 80);
  const itemId = cleanItemId(req.body.id || req.body.item_id || req.body.itemId || name);
  if (!itemId || !name || !type) return res.status(400).json({ error: 'Missing required fields' });
  const rarity = String(req.body.rarity || 'Common').trim().slice(0, 40) || 'Common';
  const price = normalizeCoinAmount(req.body.price || 0, 0, 1000000);
  const colorData = req.body.color_data && typeof req.body.color_data === 'object' && !Array.isArray(req.body.color_data)
    ? req.body.color_data
    : {};
  const properties = req.body.properties && typeof req.body.properties === 'object' && !Array.isArray(req.body.properties)
    ? { ...req.body.properties }
    : {};
  if (req.body.description) properties.description = String(req.body.description).slice(0, 1000);
  if (req.body.image_url) properties.image_url = String(req.body.image_url).slice(0, 500);
  if (req.body.game_class) properties.game_class = String(req.body.game_class).slice(0, 120);
  const domain = String(req.body.domain || 'Arcade').replace(/[^a-zA-Z0-9 _.-]/g, '').trim().slice(0, 40) || 'Arcade';
  const category = String(req.body.category || 'Collectible').replace(/[^a-zA-Z0-9 _.-]/g, '').trim().slice(0, 40) || 'Collectible';
  const stackPolicy = ['instance', 'stack', 'material'].includes(req.body.stack_policy || req.body.stackPolicy)
    ? (req.body.stack_policy || req.body.stackPolicy)
    : 'instance';
  const collectionKey = cleanItemId(req.body.collection_key || req.body.collectionKey);
  const tags = [...new Set((Array.isArray(req.body.tags) ? req.body.tags : [])
    .map(tag => String(tag || '').trim().toLowerCase().replace(/[^a-z0-9_.:-]/g, '').slice(0, 40))
    .filter(Boolean))].slice(0, 20);
  const capabilities = req.body.capabilities && typeof req.body.capabilities === 'object' && !Array.isArray(req.body.capabilities) ? req.body.capabilities : {};
  const progression = req.body.progression && typeof req.body.progression === 'object' && !Array.isArray(req.body.progression) ? req.body.progression : {};
  const active = req.body.active !== false;
  
  try {
    const result = await pool.query(
      `INSERT INTO items
       (id, name, type, rarity, price, properties, color_data, active, domain, category, stack_policy, collection_key, tags, capabilities, progression)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::text[], $14::jsonb, $15::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         type = EXCLUDED.type,
         rarity = EXCLUDED.rarity,
         price = EXCLUDED.price,
         properties = EXCLUDED.properties,
         color_data = EXCLUDED.color_data,
         active = EXCLUDED.active,
         domain = EXCLUDED.domain,
         category = EXCLUDED.category,
         stack_policy = EXCLUDED.stack_policy,
         collection_key = EXCLUDED.collection_key,
         tags = EXCLUDED.tags,
         capabilities = EXCLUDED.capabilities,
         progression = EXCLUDED.progression
       RETURNING *`,
      [itemId, name, type, rarity, price, properties, colorData, active, domain, category, stackPolicy,
        collectionKey, tags, JSON.stringify(capabilities), JSON.stringify(progression)]
    );
    res.json({ success: true, item: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/health', (req, res) => {
  const authConfig = publicAuthConfigSnapshot();
  const applicationReady = dbConnected
    && accountIdSchemaRepairStatus.attempted
    && accountIdSchemaRepairStatus.failed.length === 0
    && arcadeEconomySchemaStatus.state === 'ready'
    && postgresParameterReuseStatus.state === 'passed'
    && authSessionRoundTripStatus.state === 'passed';
  setNoStore(res);
  res.status(applicationReady ? 200 : 503).json({
    status: applicationReady ? 'ok' : 'degraded',
    db: dbConnected ? 'connected' : 'disconnected',
    websocket_clients: wss.clients.size,
    uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
    steam_auth_configured: Boolean(STEAM_CALLBACK_URL && STEAM_REALM),
    steam_api_key_configured: Boolean(STEAM_API_KEY),
    session_secret_configured: Boolean(SESSION_SECRET),
    account_id_schema_repair: {
      attempted: accountIdSchemaRepairStatus.attempted,
      failed_columns: accountIdSchemaRepairStatus.failed.length
    },
    database_checks: {
      arcade_economy_schema: arcadeEconomySchemaStatus,
      postgres_parameter_reuse: postgresParameterReuseStatus,
      auth_session_round_trip: authSessionRoundTripStatus,
      webfishing_item_withdrawal: webfishingItemWithdrawalStatus
    },
    release: {
      branch: String(process.env.RAILWAY_GIT_BRANCH || process.env.GIT_BRANCH || 'local').slice(0, 120),
      commit: String(process.env.RAILWAY_GIT_COMMIT_SHA || process.env.GIT_COMMIT || '').slice(0, 12) || null,
      capabilities: {
        typing: true,
        music: true,
        chaster_strike: true,
        inventory_workshop: true,
        external_api_connections: true
      }
    },
    configuration: {
      oauth_callback_fallbacks: [...new Set(oauthCallbackConfigurationWarnings)]
    },
    auth_providers: Object.entries(authConfig.providers).filter(([, config]) => config.enabled).map(([provider]) => provider),
    integrations: {
      webfishing_ticket_auth_configured: Boolean(STEAM_TICKET_API_KEY),
      webfishing_app_id: WEBFISHING_STEAM_APP_ID_VALUE
    }
  });
});

function sendWidgetHtml(res) {
  if (fs.existsSync(mainHtmlPath)) {
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(mainHtmlPath);
  }
  return sendFrontendMissingPage(res);
}

function sendCustom404(res) {
  res.status(404).type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>404 | illicit.page</title>
  <style>
    html, body { background:#000; color:#fff; height:100%; margin:0; }
    body { align-items:center; display:flex; font-family:Arial, sans-serif; justify-content:center; text-align:center; }
    img { display:block; max-height:min(70vh, 680px); max-width:min(92vw, 920px); object-fit:contain; }
    a { color:#fff; display:inline-block; font-size:12px; margin-top:18px; opacity:.82; text-decoration:none; }
  </style>
</head>
<body>
  <main>
    <img src="https://images.guns.lol/721920c5c16b94fbe460e95f201414f587469750/QiYnD3.png" alt="404">
    <a href="/?nav" aria-label="Home" title="Home">🏠︎</a>
  </main>
</body>
</html>`);
}

const publicIntegrationDownloads = createIntegrationDownloads(__dirname);

const zipCrcTable = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xEDB88320 : 0);
    table[index] = value >>> 0;
  }
  return table;
})();

function zipCrc32(buffer) {
  let crc = 0xFFFFFFFF;
  for (const byte of buffer) crc = (crc >>> 8) ^ zipCrcTable[(crc ^ byte) & 0xFF];
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function createStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const entry of entries) {
    const name = Buffer.from(String(entry.name || '').replace(/\\/g, '/'), 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '');
    const crc = zipCrc32(data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034B50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, name, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014B50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);
    centralParts.push(centralHeader, name);
    localOffset += localHeader.length + name.length + data.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function integrationInstallReadme(download) {
  const steps = download.steps.map((step, index) => `${index + 1}. ${step}`).join('\n');
  const security = download.requiresServerSecret
    ? 'This is a trusted server-side kit. Never place API_SECRET in a browser, client mod, public resource, screenshot, or source commit.'
    : 'This public client package does not contain API_SECRET or any Railway/OAuth secret.';
  return `# ${download.title}\n\n${download.summary}\n\n## Install destination\n\n${download.installTarget}\n\n## Install\n\n${steps}\n\n## Security\n\n${security}\n\n## Current status\n\n${download.status === 'ready' ? 'Packaged for direct installation.' : 'Starter integration: validate it on a private test server before public use.'}\n`;
}

function publicIntegrationDownload(download) {
  const downloadUrl = download.format === 'html'
    ? `/downloads/${download.downloadFileName}`
    : `/downloads/${download.id}.zip`;
  return {
    id: download.id,
    title: download.title,
    game: download.game,
    summary: download.summary,
    status: download.status,
    format: download.format,
    iconUrl: download.iconUrl,
    iconLabel: download.iconLabel,
    downloadFileName: download.downloadFileName,
    installTarget: download.installTarget,
    steps: download.steps,
    requiresServerSecret: download.requiresServerSecret,
    downloadUrl,
    guideUrl: download.guideUrl,
    contents: (download.files || []).map(([, archivePath]) => archivePath)
  };
}

app.get('/api/integrations/downloads', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json({
    packages: publicIntegrationDownloads.map(publicIntegrationDownload),
    distributionGuide: '/support/distribution',
    note: 'Each ResupplyLocker package is assembled from the deployed source for one target runtime only.'
  });
});

app.get(['/downloads/ResupplyLocker-mmm-page.html', '/downloads/illicit-mmm-page-embed.html'], (req, res) => {
  const download = publicIntegrationDownloads.find(entry => entry.id === 'resupplylocker-mmm-page');
  if (!download || !fs.existsSync(download.directFile)) return res.status(404).json({ error: 'Download not found' });
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.setHeader('Content-Disposition', `attachment; filename="${download.downloadFileName}"`);
  res.type('text/html; charset=utf-8');
  return res.sendFile(download.directFile);
});

app.get('/downloads/:packageId.zip', (req, res) => {
  const packageId = String(req.params.packageId || '').replace(/[^a-z0-9_-]/gi, '').toLowerCase();
  const download = publicIntegrationDownloads.find(entry => entry.id === packageId && entry.format === 'zip');
  if (!download) return res.status(404).json({ error: 'Download not found' });
  try {
    const entries = [{ name: 'ResupplyLocker/INSTALL.md', data: Buffer.from(integrationInstallReadme(download), 'utf8') }];
    for (const [sourcePath, archivePath] of download.files) {
      const absolutePath = path.resolve(__dirname, sourcePath);
      if (!absolutePath.startsWith(`${__dirname}${path.sep}`) || !fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
        throw new Error(`Package source is missing: ${sourcePath}`);
      }
      entries.push({ name: archivePath, data: fs.readFileSync(absolutePath) });
    }
    const archive = createStoredZip(entries);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${download.downloadFileName}"`);
    res.setHeader('Content-Length', String(archive.length));
    return res.send(archive);
  } catch (err) {
    console.error(`Integration package build failed for ${packageId}:`, err.message || err);
    return res.status(500).json({ error: 'Could not build this integration package' });
  }
});

app.get('/support/distribution', (req, res) => {
  const guidePath = path.join(__dirname, 'support', 'DISTRIBUTION.md');
  if (!fs.existsSync(guidePath)) return res.status(404).json({ error: 'Distribution guide not found' });
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.type('text/markdown; charset=utf-8');
  return res.sendFile(guidePath);
});

app.get('/manifest.webmanifest', (req, res) => {
  if (!fs.existsSync(manifestPath)) return res.status(404).json({ error: 'Manifest not found' });
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.type('application/manifest+json').sendFile(manifestPath);
});

app.get([
  '/nav', '/navigation', '/arcade', '/games', '/stats', '/profiles',
  '/shop', '/store', '/market', '/loadout', '/inventory',
  '/wiki', '/auction', '/art', '/furry', '/donate', '/donations', '/downloads', '/faq', '/support', '/info',
  '/chaster-strike',
  '/wiki/:itemId', '/item/:itemId', '/shop/:itemId', '/market/:itemId', '/auction/:itemId',
  '/id/:username', '/uid/:uid', '/u/:username', '/profile', '/profile/:username', '/profiles/:identifier'
], (req, res) => {
  return sendWidgetHtml(res);
});

const garrysLockSupportFiles = {
  'README.md': path.join(__dirname, 'support', 'garrys_lock', 'README.md'),
  'lua/autorun/server/garrys_lock.lua': path.join(__dirname, 'support', 'garrys_lock', 'lua', 'autorun', 'server', 'garrys_lock.lua'),
  'lua/autorun/client/garrys_lock_hud.lua': path.join(__dirname, 'support', 'garrys_lock', 'lua', 'autorun', 'client', 'garrys_lock_hud.lua')
};

app.get('/support/garrys_lock/:file(*)', requireUser, requireAdultAccess, (req, res) => {
  const relativeFile = String(req.params.file || '').replace(/\\/g, '/');
  const filePath = garrysLockSupportFiles[relativeFile];
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'Support file not found' });
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.type(relativeFile.endsWith('.lua') ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8');
  return res.sendFile(filePath);
});

const integrationSupportRoot = path.resolve(__dirname, 'support', 'integrations');
const integrationSupportTypes = new Map([
  ['.md', 'text/markdown; charset=utf-8'],
  ['.lua', 'text/plain; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8']
]);

app.get(['/support/integrations', '/support/integrations/:file(*)'], (req, res) => {
  const requested = String(req.params.file || 'README.md').replace(/\\/g, '/');
  if (!requested || requested.includes('\0')) return res.status(400).json({ error: 'Invalid support file' });
  const filePath = path.resolve(integrationSupportRoot, requested);
  if (!filePath.startsWith(`${integrationSupportRoot}${path.sep}`) && filePath !== integrationSupportRoot) {
    return res.status(404).json({ error: 'Support file not found' });
  }
  const finalPath = fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()
    ? path.join(filePath, 'README.md')
    : filePath;
  if (!fs.existsSync(finalPath) || !fs.statSync(finalPath).isFile()) {
    return res.status(404).json({ error: 'Support file not found' });
  }
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.type(integrationSupportTypes.get(path.extname(finalPath).toLowerCase()) || 'text/plain; charset=utf-8');
  return res.sendFile(finalPath);
});

app.get('/', (req, res) => {
  return sendWidgetHtml(res);
});

app.get('/index.html', (req, res) => {
  return sendWidgetHtml(res);
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const malformedJson = err?.type === 'entity.parse.failed';
  const status = malformedJson ? 400 : Math.max(400, Math.min(599, Number(err?.statusCode || err?.status) || 500));
  if (status >= 500) console.error(`Request ${req.requestId || 'unknown'} failed:`, err?.message || err);
  return res.status(status).json({ error: malformedJson ? 'Malformed JSON body' : (status === 403 ? 'Request blocked' : 'Request failed') });
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
  return sendCustom404(res);
});

const b1LeaderboardRefreshInterval = setInterval(() => {
  refreshStaleLeaderboardB1Batch(12);
}, 4 * 60 * 60 * 1000);
b1LeaderboardRefreshInterval.unref?.();
setTimeout(() => refreshStaleLeaderboardB1Batch(6), 60000).unref?.();

const brokenInventoryPurgeInterval = setInterval(() => {
  purgeExpiredBrokenInventory().catch(err => console.warn('Broken inventory purge failed:', err.message));
}, 60 * 60 * 1000);
brokenInventoryPurgeInterval.unref?.();
setTimeout(() => purgeExpiredBrokenInventory().catch(err => console.warn('Broken inventory purge failed:', err.message)), 2 * 60 * 1000).unref?.();

async function snapshotWeeklyLeaderboard() {
  if (!dbConnected) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const weekStart = await client.query(`SELECT (date_trunc('week', NOW() AT TIME ZONE 'America/Regina'))::date AS week_start`);
    const result = await client.query(`
      SELECT steam_id, balance,
             ROW_NUMBER() OVER (ORDER BY balance DESC, steam_id) AS rank
      FROM players
      WHERE hide_from_leaderboard = false
        AND deleted_at IS NULL
      ORDER BY balance DESC
      LIMIT 100
    `);
    for (const row of result.rows) {
      const rank = Number(row.rank);
      const prize = rank === 1 ? 1000 : rank === 2 ? 500 : rank === 3 ? 250 : rank <= 10 ? 100 : 0;
      await client.query(`
        INSERT INTO weekly_leaderboard (steam_id, week_start, rank, prize, balance_snapshot)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (steam_id, week_start) DO UPDATE SET
          rank = EXCLUDED.rank,
          prize = EXCLUDED.prize,
          balance_snapshot = EXCLUDED.balance_snapshot
      `, [row.steam_id, weekStart.rows[0].week_start, rank, prize, row.balance]);
      if (prize > 0) {
        await client.query('UPDATE players SET balance = balance + $1 WHERE steam_id = $2', [prize, row.steam_id]);
        await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [row.steam_id, prize, 'weekly_leaderboard_prize']);
      }
    }
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Weekly leaderboard snapshot failed:', err.message);
  } finally {
    client.release();
  }
}

if (cron) {
  cron.schedule('0 0 * * 1', snapshotWeeklyLeaderboard, { timezone: 'America/Regina' });
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on 0.0.0.0:${PORT}`);
});

function shutdown(signal) {
  console.log(`${signal} received, shutting down gracefully`);
  clearInterval(websocketHeartbeat);
  clearInterval(b1LeaderboardRefreshInterval);
  clearInterval(brokenInventoryPurgeInterval);
  wss.clients.forEach((ws) => ws.close(1001, 'Server shutting down'));
  server.close(() => {
    pool.end(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
