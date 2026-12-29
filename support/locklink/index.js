'use strict';

const crypto = require('node:crypto');

const SUPPORTED_GAME_IDS = Object.freeze([
  'cs2',
  'dota2',
  'lol',
  'valorant',
  'overwatch',
  'r6siege',
  'minecraft',
  'tf2',
  'pubg',
  'destiny2'
]);

const GAME_PROFILES = Object.freeze({
  cs2: { kill: -90, death: 150, assist: -25, win: -300, loss: 420, capAdd: 7200, capRemove: 1800 },
  dota2: { kill: -75, death: 180, assist: -20, win: -480, loss: 600, capAdd: 9000, capRemove: 1800 },
  lol: { kill: -75, death: 180, assist: -20, win: -480, loss: 600, capAdd: 9000, capRemove: 1800 },
  valorant: { kill: -90, death: 150, assist: -25, win: -300, loss: 420, capAdd: 7200, capRemove: 1800 },
  overwatch: { kill: -45, death: 150, assist: -20, win: -300, loss: 420, capAdd: 5400, capRemove: 1800 },
  r6siege: { kill: -120, death: 210, assist: -35, win: -360, loss: 480, capAdd: 7200, capRemove: 1800 },
  minecraft: { kill: -20, death: 600, assist: -60, diamond: -120, debris: -240, ore: -15, boss: -900, advancement: -600, win: 0, loss: 0, capAdd: 3600, capRemove: 3600 },
  tf2: { kill: -30, death: 60, assist: -10, win: 0, loss: 0, capAdd: 3600, capRemove: 1800 },
  pubg: { kill: -120, death: 480, assist: -45, win: -900, loss: 0, capAdd: 5400, capRemove: 1800 },
  destiny2: { kill: -20, death: 90, assist: -10, win: -300, loss: 360, capAdd: 5400, capRemove: 1800 }
});

const RIOT_REGIONS = Object.freeze({
  americas: 'americas.api.riotgames.com',
  europe: 'europe.api.riotgames.com',
  asia: 'asia.api.riotgames.com',
  sea: 'sea.api.riotgames.com'
});

const VALORANT_SHARDS = Object.freeze({
  na: 'na.api.riotgames.com',
  eu: 'eu.api.riotgames.com',
  ap: 'ap.api.riotgames.com',
  kr: 'kr.api.riotgames.com',
  latam: 'latam.api.riotgames.com',
  br: 'br.api.riotgames.com'
});

const LOCKLINK_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS locklink_oauth_grants (
  grant_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  desktop_state TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS locklink_devices (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  device_name TEXT NOT NULL DEFAULT 'LockLink companion',
  chaster_lock_id TEXT,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS locklink_stop_states (
  account_id TEXT PRIMARY KEY,
  server_stopped BOOLEAN NOT NULL DEFAULT FALSE,
  locklink_stopped BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS locklink_game_accounts (
  account_id TEXT NOT NULL,
  game_id TEXT NOT NULL,
  handle TEXT NOT NULL,
  external_id TEXT,
  region TEXT NOT NULL DEFAULT 'americas',
  shard TEXT NOT NULL DEFAULT 'na',
  rank_label TEXT,
  rank_rating INTEGER,
  snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_synced_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, game_id)
);
CREATE TABLE IF NOT EXISTS locklink_settlements (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  game_id TEXT NOT NULL,
  match_id TEXT NOT NULL,
  lock_id TEXT,
  net_seconds INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  stats_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  applied BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, game_id, match_id)
);
CREATE TABLE IF NOT EXISTS locklink_game_analyses (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  game_id TEXT NOT NULL,
  match_id TEXT NOT NULL,
  map_name TEXT NOT NULL DEFAULT '',
  game_mode TEXT NOT NULL DEFAULT '',
  rank_label TEXT NOT NULL DEFAULT '',
  rank_rating INTEGER,
  rank_delta INTEGER,
  stats_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  highlights_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  source TEXT NOT NULL DEFAULT 'steam-bot',
  net_seconds INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, game_id, match_id)
);
CREATE TABLE IF NOT EXISTS locklink_bot_presence (
  account_id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL DEFAULT '',
  map_name TEXT NOT NULL DEFAULT '',
  rank_label TEXT NOT NULL DEFAULT '',
  status_text TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

function hashToken(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function timingSafeMatch(expected, provided) {
  const a = Buffer.from(String(expected || ''), 'utf8');
  const b = Buffer.from(String(provided || ''), 'utf8');
  const len = Math.max(a.length, b.length, 1);
  const left = Buffer.alloc(len);
  const right = Buffer.alloc(len);
  a.copy(left);
  b.copy(right);
  return crypto.timingSafeEqual(left, right) && a.length > 0 && a.length === b.length;
}

function clampInt(value, min, max) {
  const numeric = Math.floor(Number(value));
  if (!Number.isFinite(numeric)) return min;
  return Math.max(min, Math.min(max, numeric));
}

function cleanText(value, max = 120) {
  return String(value || '').replace(/[\0\r\n]/g, ' ').trim().slice(0, max);
}

function isValidLockLinkReturnTo(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === 'locklink:' && url.hostname === 'oauth' && url.pathname === '/callback') {
    return true;
  }
  if (url.protocol !== 'http:') return false;
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return false;
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  return url.pathname === '/oauth/callback';
}

function presentStop(row) {
  const server = Boolean(row?.server_stopped);
  const locklink = Boolean(row?.locklink_stopped);
  return {
    stopped: server || locklink,
    server,
    locklink,
    source: cleanText(row?.source, 32),
    revision: Math.max(1, Number(row?.revision) || 1),
    updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString()
  };
}

function scoreMultiGameTelemetry(gameId, inputStats = {}) {
  const id = SUPPORTED_GAME_IDS.includes(gameId) ? gameId : 'cs2';
  const profile = GAME_PROFILES[id];
  const kills = clampInt(inputStats.kills, 0, 200);
  const deaths = clampInt(inputStats.deaths, 0, 200);
  const assists = clampInt(inputStats.assists, 0, 300);
  const rawResult = String(inputStats.result || inputStats.outcome || 'unknown').toLowerCase();
  const result = ['win', 'loss', 'tie', 'completed', 'unknown'].includes(rawResult) ? rawResult : 'unknown';

  const breakdown = [];
  let capAdd = profile.capAdd;
  let capRemove = profile.capRemove;
  if (id === 'minecraft') {
    const modeKey = String(inputStats.mode || inputStats.gameMode || 'survival').toLowerCase();
    const mcModes = {
      casual: { death: 300, capAdd: 1800, capRemove: 3600 },
      survival: { death: 600, capAdd: 3600, capRemove: 3600 },
      hardcore: { death: 900, capAdd: 3600, capRemove: 3600 }
    };
    const modeCfg = mcModes[modeKey] || mcModes.survival;
    capAdd = modeCfg.capAdd;
    capRemove = modeCfg.capRemove;
    const diamonds = clampInt(inputStats.diamondsMined, 0, 200);
    const debris = clampInt(inputStats.ancientDebrisMined, 0, 100);
    const ores = clampInt(inputStats.oresMined, 0, 1000);
    const bosses = clampInt(inputStats.bossKills, 0, 10);
    const advs = Array.isArray(inputStats.advancements) ? inputStats.advancements.slice(0, 12) : [];
    if (deaths) breakdown.push({ label: `${deaths} death${deaths === 1 ? '' : 's'}`, seconds: deaths * modeCfg.death });
    if (diamonds) breakdown.push({ label: `${diamonds} diamonds mined`, seconds: diamonds * profile.diamond });
    if (debris) breakdown.push({ label: `${debris} ancient debris`, seconds: debris * profile.debris });
    if (ores) breakdown.push({ label: `${ores} ores mined`, seconds: ores * profile.ore });
    if (kills) breakdown.push({ label: `${kills} hostile mobs`, seconds: kills * profile.kill });
    if (bosses) breakdown.push({ label: `${bosses} boss kill${bosses === 1 ? '' : 's'}`, seconds: bosses * profile.boss });
    for (const adv of advs) breakdown.push({ label: `Milestone: ${cleanText(adv, 48)}`, seconds: profile.advancement });
    const progressPoints = diamonds + debris + bosses + advs.length;
    if (deaths === 0 && (progressPoints >= 2 || kills >= 10)) {
      breakdown.push({ label: 'Survival streak (0 deaths)', seconds: -300 });
    }
    if (!breakdown.length) breakdown.push({ label: 'Survival session', seconds: 0 });
  } else {
    breakdown.push(
      { label: `${kills} kills`, seconds: kills * profile.kill },
      { label: `${deaths} deaths`, seconds: deaths * profile.death },
      { label: `${assists} assists`, seconds: assists * profile.assist }
    );
    if (result === 'win' && profile.win !== 0) breakdown.push({ label: 'Victory', seconds: profile.win });
    if (result === 'loss' && profile.loss !== 0) breakdown.push({ label: 'Defeat', seconds: profile.loss });
  }

  const rawSeconds = breakdown.reduce((sum, item) => sum + item.seconds, 0);
  const netSeconds = Math.max(-capRemove, Math.min(capAdd, rawSeconds));
  if (netSeconds !== rawSeconds) {
    breakdown.push({ label: 'Safety cap', seconds: netSeconds - rawSeconds });
  }
  const action = netSeconds > 0
    ? { name: 'add_time', seconds: netSeconds }
    : netSeconds < 0
      ? { name: 'remove_time', seconds: Math.abs(netSeconds) }
      : null;

  const mapName = cleanText(inputStats.mapName || inputStats.title || id.toUpperCase(), 64);
  const summary = netSeconds > 0
    ? `${mapName}: +${Math.round(netSeconds / 60)}m (${kills}/${deaths}/${assists})`
    : netSeconds < 0
      ? `${mapName}: -${Math.round(Math.abs(netSeconds) / 60)}m (${kills}/${deaths}/${assists})`
      : `${mapName}: no lock change (${kills}/${deaths}/${assists})`;

  return {
    gameId: id,
    netSeconds,
    breakdown,
    action,
    summary,
    stats: {
      mapName,
      gameMode: cleanText(inputStats.gameMode || id, 32),
      playerName: cleanText(inputStats.playerName || '', 64),
      kills,
      deaths,
      assists,
      headshots: clampInt(inputStats.headshots, 0, 200),
      mvps: clampInt(inputStats.mvps, 0, 100),
      roundsWon: clampInt(inputStats.roundsWon, 0, 100),
      roundsLost: clampInt(inputStats.roundsLost, 0, 100),
      result
    }
  };
}

function lockToHud(lock) {
  const rankedLockStart = '2027-01-01T00:00:00.000Z';
  if (!lock) {
    return {
      lockId: '',
      lockTitle: 'Ranked Lock',
      timerVisible: false,
      startDate: rankedLockStart,
      endDate: null,
      status: 'scheduled'
    };
  }
  return {
    lockId: String(lock.id || ''),
    lockTitle: cleanText(lock.title || 'Ranked Lock', 120),
    timerVisible: Boolean(lock.endsAt && !lock.indefinite),
    startDate: lock.startDate || lock.startsAt || null,
    endDate: lock.endsAt || null,
    status: String(lock.status || (lock.active ? 'locked' : 'unknown')),
    isFrozen: Boolean(lock.isFrozen)
  };
}

function parseRiotHandle(handle) {
  const value = cleanText(handle, 80);
  const hashIndex = value.indexOf('#');
  if (hashIndex < 1 || hashIndex >= value.length - 1) {
    throw Object.assign(new Error('Enter your Riot ID in Name#TAG format.'), { statusCode: 400 });
  }
  return {
    gameName: value.slice(0, hashIndex).trim(),
    tagLine: value.slice(hashIndex + 1).trim()
  };
}

async function resolveRiotPuuid({ handle, region, apiKey, fetchImpl }) {
  const host = RIOT_REGIONS[region] || RIOT_REGIONS.americas;
  const { gameName, tagLine } = parseRiotHandle(handle);
  const url = `https://${host}/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;
  const response = await fetchImpl(url, {
    headers: { 'X-Riot-Token': apiKey, Accept: 'application/json' }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.puuid) {
    throw Object.assign(new Error(body.status?.message || `Riot Account lookup failed (HTTP ${response.status}).`), { statusCode: response.status === 404 ? 404 : 502 });
  }
  return String(body.puuid);
}

async function syncRiotLeagueMatches({ account, apiKey, fetchImpl = globalThis.fetch, limit = 3 }) {
  if (!apiKey) {
    return { configured: false, matches: [], note: 'RIOT_API_KEY is not configured on this Omerta server yet. Live Client Data HUD still works locally.' };
  }
  const region = RIOT_REGIONS[account.region] ? account.region : 'americas';
  const host = RIOT_REGIONS[region];
  const puuid = account.external_id || await resolveRiotPuuid({ handle: account.handle, region, apiKey, fetchImpl });
  const idsResp = await fetchImpl(`https://${host}/lol/match/v5/matches/by-puuid/${encodeURIComponent(puuid)}/ids?start=0&count=${clampInt(limit, 1, 5)}`, {
    headers: { 'X-Riot-Token': apiKey, Accept: 'application/json' }
  });
  const ids = await idsResp.json().catch(() => []);
  if (!idsResp.ok || !Array.isArray(ids)) {
    throw Object.assign(new Error(`Riot Match-V5 list failed (HTTP ${idsResp.status}).`), { statusCode: 502 });
  }
  const matches = [];
  for (const matchId of ids) {
    const matchResp = await fetchImpl(`https://${host}/lol/match/v5/matches/${encodeURIComponent(matchId)}`, {
      headers: { 'X-Riot-Token': apiKey, Accept: 'application/json' }
    });
    if (!matchResp.ok) continue;
    const dto = await matchResp.json().catch(() => null);
    if (!dto?.info?.participants) continue;
    if (dto.info.endOfGameResult && dto.info.endOfGameResult !== 'GameComplete') continue;
    const player = dto.info.participants.find(item => String(item.puuid || '') === puuid);
    if (!player) continue;
    matches.push({
      gameId: 'lol',
      matchId: String(dto.metadata?.matchId || matchId),
      playerId: puuid,
      stats: {
        mapName: player.championName ? `${player.championName} · ${dto.info.gameMode || 'CLASSIC'}` : (dto.info.gameMode || 'League match'),
        gameMode: String(dto.info.gameMode || 'CLASSIC'),
        playerName: account.handle,
        kills: player.kills,
        deaths: player.deaths,
        assists: player.assists,
        result: player.win === true ? 'win' : 'loss'
      }
    });
  }
  return { configured: true, puuid, matches, note: '' };
}

async function syncRiotValorantMatches({ account, apiKey, fetchImpl = globalThis.fetch, limit = 3 }) {
  if (!apiKey) {
    return { configured: false, matches: [], note: 'RIOT_VALORANT_API_KEY is not configured on this Omerta server yet.' };
  }
  const region = RIOT_REGIONS[account.region] ? account.region : 'americas';
  const shard = VALORANT_SHARDS[account.shard] ? account.shard : 'na';
  const shardHost = VALORANT_SHARDS[shard];
  const puuid = account.external_id || await resolveRiotPuuid({ handle: account.handle, region, apiKey, fetchImpl });
  const listResp = await fetchImpl(`https://${shardHost}/val/match/v1/matchlists/by-puuid/${encodeURIComponent(puuid)}`, {
    headers: { 'X-Riot-Token': apiKey, Accept: 'application/json' }
  });
  const listBody = await listResp.json().catch(() => ({}));
  if (!listResp.ok || !Array.isArray(listBody.history)) {
    throw Object.assign(new Error(`VALORANT matchlist failed (HTTP ${listResp.status}).`), { statusCode: 502 });
  }
  const matches = [];
  for (const entry of listBody.history.slice(0, clampInt(limit, 1, 5))) {
    const matchId = String(entry?.matchId || '');
    if (!matchId) continue;
    const matchResp = await fetchImpl(`https://${shardHost}/val/match/v1/matches/${encodeURIComponent(matchId)}`, {
      headers: { 'X-Riot-Token': apiKey, Accept: 'application/json' }
    });
    if (!matchResp.ok) continue;
    const dto = await matchResp.json().catch(() => null);
    if (!dto?.matchInfo || dto.matchInfo.isCompleted === false) continue;
    const player = (dto.players || []).find(item => String(item.puuid || '') === puuid);
    if (!player) continue;
    const teams = Array.isArray(dto.teams) ? dto.teams : [];
    const ownTeam = teams.find(team => String(team.teamId || '') === String(player.teamId || ''));
    const otherTeams = teams.filter(team => team !== ownTeam);
    const result = ownTeam?.won === true ? 'win' : otherTeams.some(team => team.won === true) ? 'loss' : 'tie';
    const mapLabel = String(dto.matchInfo.mapName || dto.matchInfo.mapId || 'VALORANT').split('/').pop();
    matches.push({
      gameId: 'valorant',
      matchId,
      playerId: puuid,
      stats: {
        mapName: dto.matchInfo.queueId ? `${mapLabel} · ${dto.matchInfo.queueId}` : mapLabel,
        gameMode: String(dto.matchInfo.queueId || 'valorant'),
        playerName: account.handle,
        kills: player.stats?.kills,
        deaths: player.stats?.deaths,
        assists: player.stats?.assists,
        roundsWon: ownTeam?.roundsWon,
        roundsLost: otherTeams[0]?.roundsWon,
        result
      }
    });
  }
  return { configured: true, puuid, matches, note: '' };
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  return new Promise((resolve, reject) => {
    let raw = '';
    let exceeded = false;
    req.setEncoding('utf8');
    req.on('data', chunk => {
      if (exceeded) return;
      raw += chunk;
      if (Buffer.byteLength(raw) > maxBytes) {
        exceeded = true;
        reject(Object.assign(new Error('Request body too large.'), { statusCode: 413 }));
      }
    });
    req.on('error', () => reject(Object.assign(new Error('Invalid request stream.'), { statusCode: 400 })));
    req.on('end', () => {
      if (exceeded) return;
      if (!raw.trim()) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON body.'), { statusCode: 400 }));
      }
    });
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(text);
}

function sendRedirect(res, location) {
  res.writeHead(302, {
    Location: location,
    'Cache-Control': 'no-store'
  });
  res.end();
}

function createLockLinkRouter(options = {}) {
  const {
    pool,
    getSessionAccountId,
    fetchActiveChasterLock,
    applyChasterAction,
    rateLimit = () => true,
    env = process.env,
    fetchImpl = globalThis.fetch,
    loginPath = '/login'
  } = options;

  let schemaReady = false;

  async function ensureSchema() {
    if (schemaReady) return;
    await pool.query(LOCKLINK_SCHEMA_SQL);
    schemaReady = true;
  }

  function bearerFrom(req) {
    const auth = String(req.headers.authorization || '');
    if (!auth.startsWith('Bearer ')) return '';
    return auth.slice(7).trim();
  }

  async function authenticateDevice(req, res) {
    const token = bearerFrom(req);
    if (!token || token.length > 4096) {
      sendJson(res, 401, { error: 'LockLink device is not paired.' });
      return null;
    }
    await ensureSchema();
    const result = await pool.query(
      `SELECT id, account_id, device_name, chaster_lock_id, revoked_at
       FROM locklink_devices
       WHERE token_hash = $1 AND revoked_at IS NULL
       LIMIT 1`,
      [hashToken(token)]
    );
    const device = result.rows[0];
    if (!device) {
      sendJson(res, 401, { error: 'LockLink device token is invalid or revoked.' });
      return null;
    }
    pool.query('UPDATE locklink_devices SET last_seen_at = NOW() WHERE id = $1', [device.id]).catch(() => {});
    return device;
  }

  async function readStop(accountId) {
    const result = await pool.query(
      'SELECT server_stopped, locklink_stopped, source, revision, updated_at FROM locklink_stop_states WHERE account_id = $1 LIMIT 1',
      [accountId]
    );
    return presentStop(result.rows[0] || null);
  }

  async function readAccounts(accountId) {
    const result = await pool.query(
      `SELECT game_id, handle, external_id, region, shard, last_synced_at, updated_at
       FROM locklink_game_accounts
       WHERE account_id = $1
       ORDER BY game_id ASC`,
      [accountId]
    );
    return result.rows.map(row => ({
      gameId: row.game_id,
      handle: row.handle,
      linked: true,
      region: row.region || 'americas',
      shard: row.shard || 'na',
      lastSyncedAt: row.last_synced_at ? new Date(row.last_synced_at).toISOString() : null
    }));
  }

  function providerStatus() {
    return {
      cs2: { live: true, cloudSync: Boolean(env.STEAM_API_KEY) },
      dota2: { live: true, cloudSync: Boolean(env.STEAM_API_KEY) },
      lol: { live: true, cloudSync: Boolean(env.RIOT_API_KEY) },
      valorant: { live: false, cloudSync: Boolean(env.RIOT_VALORANT_API_KEY || env.RIOT_API_KEY) },
      overwatch: { live: false, cloudSync: Boolean(env.BLIZZARD_CLIENT_ID && env.BLIZZARD_CLIENT_SECRET) },
      r6siege: { live: false, cloudSync: true, replayImport: true }
    };
  }

  async function settleMatchForDevice(device, matchInput) {
    const stop = await readStop(device.account_id);
    if (stop.stopped) {
      return {
        reused: false,
        paused: true,
        stopped: true,
        plan: { netSeconds: 0, summary: 'Paused by emergency stop.', breakdown: [] }
      };
    }

    const gameId = SUPPORTED_GAME_IDS.includes(matchInput.gameId) ? matchInput.gameId : 'cs2';
    const matchId = cleanText(matchInput.matchId, 180);
    if (!matchId) throw Object.assign(new Error('Match telemetry is missing a matchId.'), { statusCode: 400 });

    const existing = await pool.query(
      `SELECT net_seconds, summary, applied
       FROM locklink_settlements
       WHERE account_id = $1 AND game_id = $2 AND match_id = $3
       LIMIT 1`,
      [device.account_id, gameId, matchId]
    );
    if (existing.rows[0]) {
      return {
        reused: true,
        paused: false,
        plan: {
          netSeconds: Number(existing.rows[0].net_seconds) || 0,
          summary: existing.rows[0].summary || 'Match already settled.',
          breakdown: []
        }
      };
    }

    const scored = scoreMultiGameTelemetry(gameId, matchInput.stats || matchInput);
    const lock = await fetchActiveChasterLock(device.account_id, device.chaster_lock_id).catch(() => null);
    let applied = false;
    let appliedNet = 0;

    if (lock?.active && lock.id && scored.action) {
      const permitted = scored.action.name === 'add_time' ? lock.canAddTime !== false : lock.canRemoveTime !== false;
      if (permitted) {
        await applyChasterAction(device.account_id, lock.id, scored.action);
        applied = true;
        appliedNet = scored.netSeconds;
      }
    }

    await pool.query(
      `INSERT INTO locklink_settlements (id, account_id, game_id, match_id, lock_id, net_seconds, summary, stats_json, applied)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       ON CONFLICT (account_id, game_id, match_id) DO NOTHING`,
      [
        crypto.randomUUID(),
        device.account_id,
        gameId,
        matchId,
        lock?.id || null,
        appliedNet,
        scored.summary,
        JSON.stringify(scored.stats),
        applied
      ]
    );

    const updatedLock = lock?.id
      ? await fetchActiveChasterLock(device.account_id, lock.id).catch(() => lock)
      : lock;

    return {
      reused: false,
      paused: false,
      applied,
      plan: {
        netSeconds: appliedNet,
        summary: scored.summary,
        breakdown: scored.breakdown
      },
      stats: scored.stats,
      hud: lockToHud(updatedLock)
    };
  }

  return async function lockLinkMiddleware(req, res, next) {
    const parsedUrl = new URL(req.originalUrl || req.url, 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;
    if (!pathname.startsWith('/api/locklink/')) {
      if (typeof next === 'function') return next();
      return sendJson(res, 404, { error: 'Not found' });
    }
    const method = String(req.method || 'GET').toUpperCase();
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';

    try {
      if (method === 'GET' && pathname === '/api/locklink/oauth/start') {
        const returnTo = String(parsedUrl.searchParams.get('returnTo') || '').trim();
        const desktopState = cleanText(parsedUrl.searchParams.get('desktopState'), 256);
        if (!isValidLockLinkReturnTo(returnTo)) return sendText(res, 400, 'Invalid LockLink returnTo URL.');
        if (!desktopState || desktopState.length < 16) return sendText(res, 400, 'Missing LockLink desktopState.');
        const accountId = await getSessionAccountId(req);
        if (!accountId) {
          const resume = encodeURIComponent(req.originalUrl || req.url);
          return sendRedirect(res, `${loginPath}?returnTo=${resume}`);
        }
        await ensureSchema();
        const grant = crypto.randomBytes(32).toString('hex');
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
        await pool.query(
          `INSERT INTO locklink_oauth_grants (grant_hash, account_id, desktop_state, expires_at)
           VALUES ($1, $2, $3, $4)`,
          [hashToken(grant), accountId, desktopState, expiresAt.toISOString()]
        );
        const callback = new URL(returnTo);
        callback.searchParams.set('grant', grant);
        callback.searchParams.set('state', desktopState);
        return sendRedirect(res, callback.toString());
      }

      if (method === 'POST' && pathname === '/api/locklink/oauth/claim') {
        if (!rateLimit(`locklink-claim:${clientIp}`, 10 * 60 * 1000, 20)) {
          return sendJson(res, 429, { error: 'Too many sign-in attempts. Wait a moment and try again.' });
        }
        await ensureSchema();
        const body = await readJsonBody(req, 16 * 1024);
        const grant = cleanText(body.grant, 2048);
        if (!grant) return sendJson(res, 400, { error: 'Missing LockLink sign-in grant.' });
        const consumed = await pool.query(
          `UPDATE locklink_oauth_grants
           SET used_at = NOW()
           WHERE grant_hash = $1 AND used_at IS NULL AND expires_at > NOW()
           RETURNING account_id`,
          [hashToken(grant)]
        );
        const row = consumed.rows[0];
        if (!row) return sendJson(res, 401, { error: 'Sign-in grant is invalid, expired, or already used.' });

        const deviceToken = crypto.randomBytes(32).toString('hex');
        const deviceId = crypto.randomUUID();
        const deviceName = cleanText(body.deviceName || 'LockLink companion', 80);
        const lock = await fetchActiveChasterLock(row.account_id, null).catch(() => null);

        await pool.query(
          `INSERT INTO locklink_devices (id, account_id, token_hash, device_name, chaster_lock_id)
           VALUES ($1, $2, $3, $4, $5)`,
          [deviceId, row.account_id, hashToken(deviceToken), deviceName, lock?.id || null]
        );

        return sendJson(res, 201, {
          deviceToken,
          liveKillDeltaSeconds: -150,
          hud: lockToHud(lock),
          stop: await readStop(row.account_id),
          accounts: await readAccounts(row.account_id),
          providers: providerStatus()
        });
      }

      if (method === 'GET' && pathname === '/api/locklink/status') {
        const device = await authenticateDevice(req, res);
        if (!device) return;
        const lock = await fetchActiveChasterLock(device.account_id, device.chaster_lock_id).catch(() => null);
        const accounts = await readAccounts(device.account_id);
        const analysesRes = await pool.query(
          `SELECT id, game_id, match_id, map_name, game_mode, rank_label, rank_rating, rank_delta, stats_json, highlights_json, source, net_seconds, created_at
           FROM locklink_game_analyses
           WHERE account_id = $1
           ORDER BY created_at DESC
           LIMIT 12`,
          [device.account_id]
        ).catch(() => ({ rows: [] }));
        const analyses = (analysesRes.rows || []).map(row => ({
          id: row.id,
          gameId: row.game_id,
          matchId: row.match_id,
          mapName: row.map_name || '',
          gameMode: row.game_mode || '',
          rank: row.rank_label ? {
            tier: row.rank_label,
            rating: row.rank_rating ?? null,
            delta: row.rank_delta ?? null
          } : null,
          stats: row.stats_json || {},
          highlights: Array.isArray(row.highlights_json) ? row.highlights_json : [],
          source: row.source || 'steam-bot',
          netSeconds: Number(row.net_seconds) || 0,
          createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString()
        }));
        const ranks = {};
        for (const item of analyses) {
          if (item.rank && !ranks[item.gameId]) ranks[item.gameId] = item.rank;
        }
        const presenceRes = await pool.query(
          'SELECT game_id, map_name, rank_label, status_text, updated_at FROM locklink_bot_presence WHERE account_id = $1 LIMIT 1',
          [device.account_id]
        ).catch(() => ({ rows: [] }));
        const presenceRow = presenceRes.rows?.[0] || null;
        return sendJson(res, 200, {
          hud: lockToHud(lock),
          stop: await readStop(device.account_id),
          accounts,
          ranks,
          analyses,
          presence: presenceRow ? {
            gameId: presenceRow.game_id || '',
            mapName: presenceRow.map_name || '',
            rankLabel: presenceRow.rank_label || '',
            statusText: presenceRow.status_text || '',
            updatedAt: presenceRow.updated_at ? new Date(presenceRow.updated_at).toISOString() : null
          } : null,
          providers: providerStatus()
        });
      }

      if (method === 'POST' && pathname === '/api/locklink/bot/analysis') {
        const expectedBotToken = String(env.STEAM_BOT_TOKEN || env.CS2_DEMO_RESOLVER_TOKEN || '').trim();
        if (!expectedBotToken) {
          return sendJson(res, 503, { error: 'Steam bot ingest is disabled until STEAM_BOT_TOKEN is configured.' });
        }
        if (!timingSafeMatch(expectedBotToken, bearerFrom(req))) {
          return sendJson(res, 401, { error: 'Invalid Steam bot credential.' });
        }
        await ensureSchema();
        const body = await readJsonBody(req, 64 * 1024);
        const gameId = cleanText(body.gameId || 'cs2', 24).toLowerCase();
        if (!SUPPORTED_GAME_IDS.includes(gameId)) return sendJson(res, 400, { error: 'Unsupported gameId.' });
        const accountId = cleanText(body.accountId || body.steamId, 80);
        if (!accountId) return sendJson(res, 400, { error: 'Provide steamId or accountId.' });
        const matchId = cleanText(body.matchId, 180);
        if (!matchId) return sendJson(res, 400, { error: 'Provide matchId.' });

        const rankInput = body.rank && typeof body.rank === 'object' ? body.rank : {};
        const rankLabel = cleanText(rankInput.tier || rankInput.label || body.rankLabel || '', 64);
        const rankRating = Number.isFinite(Number(rankInput.rating)) ? clampInt(rankInput.rating, 0, 100000) : null;
        const rankDelta = Number.isFinite(Number(rankInput.delta)) ? clampInt(rankInput.delta, -5000, 5000) : null;
        const highlights = Array.isArray(body.highlights)
          ? body.highlights.slice(0, 6).map(item => cleanText(item, 48)).filter(Boolean)
          : [];

        const statsPayload = {
          ...(body.stats && typeof body.stats === 'object' ? body.stats : {}),
          mapName: cleanText(body.mapName || body.stats?.mapName || gameId.toUpperCase(), 64),
          gameMode: cleanText(body.gameMode || body.stats?.gameMode || gameId, 32),
          playerName: cleanText(body.playerName || body.stats?.playerName || '', 64)
        };

        let settlement = null;
        if (body.settle !== false) {
          settlement = await settleMatchForDevice({ account_id: accountId, chaster_lock_id: cleanText(body.lockId, 160) || null }, {
            gameId,
            matchId,
            stats: statsPayload
          });
        }
        const netSeconds = Number(settlement?.plan?.netSeconds) || 0;
        const analysisId = crypto.randomUUID();

        await pool.query(
          `INSERT INTO locklink_game_analyses (
             id, account_id, game_id, match_id, map_name, game_mode,
             rank_label, rank_rating, rank_delta, stats_json, highlights_json, source, net_seconds
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13)
           ON CONFLICT (account_id, game_id, match_id) DO UPDATE
           SET map_name = EXCLUDED.map_name,
               game_mode = EXCLUDED.game_mode,
               rank_label = COALESCE(NULLIF(EXCLUDED.rank_label, ''), locklink_game_analyses.rank_label),
               rank_rating = COALESCE(EXCLUDED.rank_rating, locklink_game_analyses.rank_rating),
               rank_delta = COALESCE(EXCLUDED.rank_delta, locklink_game_analyses.rank_delta),
               stats_json = EXCLUDED.stats_json,
               highlights_json = EXCLUDED.highlights_json`,
          [
            analysisId,
            accountId,
            gameId,
            matchId,
            statsPayload.mapName,
            statsPayload.gameMode,
            rankLabel,
            rankRating,
            rankDelta,
            JSON.stringify(settlement?.stats || scoreMultiGameTelemetry(gameId, statsPayload).stats),
            JSON.stringify(highlights),
            cleanText(body.source || 'steam-bot', 32),
            netSeconds
          ]
        );

        if (rankLabel) {
          await pool.query(
            `UPDATE locklink_game_accounts
             SET rank_label = $3, rank_rating = $4, updated_at = NOW()
             WHERE account_id = $1 AND game_id = $2`,
            [accountId, gameId, rankLabel, rankRating]
          ).catch(() => {});
        }

        return sendJson(res, 200, {
          ok: true,
          analysisId,
          gameId,
          matchId,
          mapName: statsPayload.mapName,
          rank: rankLabel ? { tier: rankLabel, rating: rankRating, delta: rankDelta } : null,
          highlights,
          settlement
        });
      }

      if (method === 'POST' && pathname === '/api/locklink/bot/presence') {
        const expectedBotToken = String(env.STEAM_BOT_TOKEN || env.CS2_DEMO_RESOLVER_TOKEN || '').trim();
        if (!expectedBotToken) {
          return sendJson(res, 503, { error: 'Steam bot ingest is disabled until STEAM_BOT_TOKEN is configured.' });
        }
        if (!timingSafeMatch(expectedBotToken, bearerFrom(req))) {
          return sendJson(res, 401, { error: 'Invalid Steam bot credential.' });
        }
        await ensureSchema();
        const body = await readJsonBody(req, 8 * 1024);
        const accountId = cleanText(body.accountId || body.steamId, 80);
        if (!accountId) return sendJson(res, 400, { error: 'Provide steamId or accountId.' });
        const gameId = cleanText(body.gameId || '', 24).toLowerCase();
        const mapName = cleanText(body.mapName || '', 64);
        const rankLabel = cleanText(body.rankLabel || body.rank?.tier || '', 64);
        const statusText = cleanText(body.statusText || '', 120);
        await pool.query(
          `INSERT INTO locklink_bot_presence (account_id, game_id, map_name, rank_label, status_text, updated_at)
           VALUES ($1, $2, $3, $4, $5, NOW())
           ON CONFLICT (account_id) DO UPDATE
           SET game_id = EXCLUDED.game_id,
               map_name = EXCLUDED.map_name,
               rank_label = EXCLUDED.rank_label,
               status_text = EXCLUDED.status_text,
               updated_at = NOW()`,
          [accountId, gameId, mapName, rankLabel, statusText]
        );
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'GET' && pathname === '/api/locklink/stop') {
        const device = await authenticateDevice(req, res);
        if (!device) return;
        return sendJson(res, 200, await readStop(device.account_id));
      }

      if (method === 'POST' && pathname === '/api/locklink/stop') {
        const device = await authenticateDevice(req, res);
        if (!device) return;
        const body = await readJsonBody(req, 8 * 1024);
        if (typeof body.stopped !== 'boolean') return sendJson(res, 400, { error: 'Provide boolean stopped.' });
        const result = await pool.query(
          `INSERT INTO locklink_stop_states (account_id, server_stopped, locklink_stopped, source, revision, updated_at)
           VALUES ($1, FALSE, $2, 'locklink', 1, NOW())
           ON CONFLICT (account_id) DO UPDATE
           SET locklink_stopped = EXCLUDED.locklink_stopped,
               source = CASE WHEN locklink_stop_states.server_stopped THEN locklink_stop_states.source ELSE 'locklink' END,
               revision = locklink_stop_states.revision + 1,
               updated_at = NOW()
           RETURNING server_stopped, locklink_stopped, source, revision, updated_at`,
          [device.account_id, body.stopped === true]
        );
        return sendJson(res, 200, presentStop(result.rows[0]));
      }

      if (method === 'POST' && pathname === '/api/locklink/telemetry') {
        const device = await authenticateDevice(req, res);
        if (!device) return;
        if (!rateLimit(`locklink-telemetry:${device.id}`, 60 * 60 * 1000, 24)) {
          return sendJson(res, 429, { error: 'Telemetry settlement rate limit reached.' });
        }
        const body = await readJsonBody(req, 64 * 1024);
        return sendJson(res, 200, await settleMatchForDevice(device, body));
      }

      if (method === 'GET' && pathname === '/api/locklink/games/accounts') {
        const device = await authenticateDevice(req, res);
        if (!device) return;
        return sendJson(res, 200, { accounts: await readAccounts(device.account_id), providers: providerStatus() });
      }

      if (method === 'POST' && pathname === '/api/locklink/games/accounts') {
        const device = await authenticateDevice(req, res);
        if (!device) return;
        const body = await readJsonBody(req, 16 * 1024);
        const gameId = cleanText(body.gameId, 24).toLowerCase();
        if (!SUPPORTED_GAME_IDS.includes(gameId)) return sendJson(res, 400, { error: 'Unsupported gameId.' });
        const handle = cleanText(body.handle, 80);
        if (!handle) return sendJson(res, 400, { error: 'Enter your in-game handle or ID.' });
        if ((gameId === 'lol' || gameId === 'valorant') && !handle.includes('#')) {
          return sendJson(res, 400, { error: 'Enter your Riot ID in Name#TAG format.' });
        }
        if (gameId === 'overwatch' && !handle.includes('#')) {
          return sendJson(res, 400, { error: 'Enter your BattleTag in Name#1234 format.' });
        }
        const region = RIOT_REGIONS[String(body.region || '').toLowerCase()] ? String(body.region).toLowerCase() : 'americas';
        const shard = VALORANT_SHARDS[String(body.shard || '').toLowerCase()] ? String(body.shard).toLowerCase() : 'na';
        const externalId = cleanText(body.externalId, 120) || null;
        await pool.query(
          `INSERT INTO locklink_game_accounts (account_id, game_id, handle, external_id, region, shard, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (account_id, game_id) DO UPDATE
           SET handle = EXCLUDED.handle,
               external_id = COALESCE(EXCLUDED.external_id, locklink_game_accounts.external_id),
               region = EXCLUDED.region,
               shard = EXCLUDED.shard,
               updated_at = NOW()`,
          [device.account_id, gameId, handle, externalId, region, shard]
        );
        return sendJson(res, 201, { accounts: await readAccounts(device.account_id), providers: providerStatus() });
      }

      const deleteAccountMatch = method === 'DELETE' && pathname.match(/^\/api\/locklink\/games\/accounts\/([a-z0-9-]+)$/);
      if (deleteAccountMatch) {
        const device = await authenticateDevice(req, res);
        if (!device) return;
        await pool.query('DELETE FROM locklink_game_accounts WHERE account_id = $1 AND game_id = $2', [device.account_id, deleteAccountMatch[1]]);
        return sendJson(res, 200, { accounts: await readAccounts(device.account_id), providers: providerStatus() });
      }

      if (method === 'POST' && pathname === '/api/locklink/games/sync') {
        const device = await authenticateDevice(req, res);
        if (!device) return;
        if (!rateLimit(`locklink-sync:${device.id}`, 10 * 60 * 1000, 12)) {
          return sendJson(res, 429, { error: 'Match sync is cooling down. Try again in a few minutes.' });
        }
        const stop = await readStop(device.account_id);
        if (stop.stopped) {
          return sendJson(res, 200, { synced: 0, settled: 0, skipped: 0, paused: true, note: 'Emergency stop is on; sync skipped.' });
        }
        const body = await readJsonBody(req, 16 * 1024);
        const gameId = cleanText(body.gameId, 24).toLowerCase();
        if (!SUPPORTED_GAME_IDS.includes(gameId)) return sendJson(res, 400, { error: 'Unsupported gameId.' });

        const accResult = await pool.query(
          'SELECT game_id, handle, external_id, region, shard, snapshot_json FROM locklink_game_accounts WHERE account_id = $1 AND game_id = $2 LIMIT 1',
          [device.account_id, gameId]
        );
        const account = accResult.rows[0];
        if (!account) {
          return sendJson(res, 400, { error: `Link your ${gameId.toUpperCase()} account in LockLink before syncing.` });
        }

        let syncResult = { configured: false, matches: [], note: `Cloud sync for ${gameId} requires server-side publisher credentials.` };
        if (gameId === 'lol') {
          syncResult = await syncRiotLeagueMatches({ account, apiKey: env.RIOT_API_KEY || '', fetchImpl });
        } else if (gameId === 'valorant') {
          syncResult = await syncRiotValorantMatches({ account, apiKey: env.RIOT_VALORANT_API_KEY || env.RIOT_API_KEY || '', fetchImpl });
        } else if (gameId === 'overwatch') {
          syncResult = {
            configured: Boolean(env.BLIZZARD_CLIENT_ID && env.BLIZZARD_CLIENT_SECRET),
            matches: [],
            note: 'Battle.net OAuth career stat sync is ready once BLIZZARD_CLIENT_ID/SECRET are set, or import a match summary in LockLink.'
          };
        } else if (gameId === 'r6siege') {
          syncResult = {
            configured: true,
            matches: [],
            note: 'Watch your Rainbow Six Siege MatchReplay folder or import a replay summary in LockLink for instant settlement.'
          };
        }

        if (syncResult.puuid && syncResult.puuid !== account.external_id) {
          await pool.query(
            'UPDATE locklink_game_accounts SET external_id = $3, updated_at = NOW() WHERE account_id = $1 AND game_id = $2',
            [device.account_id, gameId, syncResult.puuid]
          );
        }

        let settled = 0;
        let skipped = 0;
        let latestHud = null;
        const results = [];
        for (const match of syncResult.matches || []) {
          const outcome = await settleMatchForDevice(device, match);
          if (outcome.reused) skipped += 1;
          else if (!outcome.paused) settled += 1;
          if (outcome.hud) latestHud = outcome.hud;
          results.push({ matchId: match.matchId, reused: outcome.reused, netSeconds: outcome.plan?.netSeconds || 0, summary: outcome.plan?.summary || '' });
        }

        await pool.query(
          'UPDATE locklink_game_accounts SET last_synced_at = NOW() WHERE account_id = $1 AND game_id = $2',
          [device.account_id, gameId]
        );

        return sendJson(res, 200, {
          gameId,
          configured: syncResult.configured,
          synced: (syncResult.matches || []).length,
          settled,
          skipped,
          note: syncResult.note || (settled ? `Settled ${settled} new match${settled === 1 ? '' : 'es'}.` : 'Up to date — no new matches to settle.'),
          results,
          hud: latestHud,
          accounts: await readAccounts(device.account_id)
        });
      }

      if (method === 'POST' && pathname === '/api/locklink/devices/revoke') {
        const device = await authenticateDevice(req, res);
        if (!device) return;
        await pool.query('UPDATE locklink_devices SET revoked_at = NOW() WHERE id = $1', [device.id]);
        return sendJson(res, 200, { revoked: true });
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (error) {
      const status = Number(error.statusCode) || 500;
      return sendJson(res, status, { error: error.statusCode ? error.message : 'LockLink request failed.' });
    }
  };
}

module.exports = {
  GAME_PROFILES,
  LOCKLINK_SCHEMA_SQL,
  RIOT_REGIONS,
  SUPPORTED_GAME_IDS,
  VALORANT_SHARDS,
  createLockLinkRouter,
  isValidLockLinkReturnTo,
  presentStop,
  scoreMultiGameTelemetry,
  syncRiotLeagueMatches,
  syncRiotValorantMatches
};
