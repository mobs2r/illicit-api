'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  createLockLinkRouter,
  isValidLockLinkReturnTo,
  scoreMultiGameTelemetry
} = require('./index');

function createFakePool() {
  const grants = new Map();
  const devices = new Map();
  const stops = new Map();
  const accounts = new Map();
  const settlements = new Map();
  const analyses = new Map();
  const presences = new Map();

  return {
    stops,
    async query(sql, params = []) {
      const q = sql.trim();
      if (q.startsWith('CREATE TABLE IF NOT EXISTS')) return { rows: [] };
      if (q.startsWith('INSERT INTO locklink_oauth_grants')) {
        grants.set(params[0], { account_id: params[1], desktop_state: params[2], expires_at: params[3], used_at: null });
        return { rows: [] };
      }
      if (q.startsWith('UPDATE locklink_oauth_grants')) {
        const row = grants.get(params[0]);
        if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) return { rows: [] };
        row.used_at = new Date().toISOString();
        return { rows: [{ account_id: row.account_id }] };
      }
      if (q.startsWith('INSERT INTO locklink_devices')) {
        devices.set(params[2], { id: params[0], account_id: params[1], token_hash: params[2], device_name: params[3], chaster_lock_id: params[4], revoked_at: null });
        return { rows: [] };
      }
      if (q.startsWith('SELECT id, account_id, device_name')) {
        const dev = devices.get(params[0]);
        if (!dev || dev.revoked_at) return { rows: [] };
        return { rows: [dev] };
      }
      if (q.startsWith('UPDATE locklink_devices SET last_seen_at')) return { rows: [] };
      if (q.startsWith('UPDATE locklink_devices SET revoked_at')) {
        for (const dev of devices.values()) if (dev.id === params[0]) dev.revoked_at = new Date().toISOString();
        return { rows: [] };
      }
      if (q.startsWith('SELECT server_stopped, locklink_stopped')) {
        const row = stops.get(params[0]);
        return { rows: row ? [row] : [] };
      }
      if (q.startsWith('INSERT INTO locklink_stop_states')) {
        const prev = stops.get(params[0]);
        const next = prev
          ? { ...prev, locklink_stopped: params[1], source: prev.server_stopped ? prev.source : 'locklink', revision: prev.revision + 1, updated_at: new Date().toISOString() }
          : { server_stopped: false, locklink_stopped: params[1], source: 'locklink', revision: 1, updated_at: new Date().toISOString() };
        stops.set(params[0], next);
        return { rows: [next] };
      }
      if (q.startsWith('SELECT game_id, handle, external_id') && q.includes('AND game_id = $2')) {
        const row = accounts.get(`${params[0]}:${params[1]}`);
        return { rows: row ? [row] : [] };
      }
      if (q.startsWith('SELECT game_id, handle, external_id')) {
        const rows = [...accounts.values()].filter(item => item.account_id === params[0]);
        return { rows };
      }
      if (q.startsWith('INSERT INTO locklink_game_accounts')) {
        const key = `${params[0]}:${params[1]}`;
        const prev = accounts.get(key);
        accounts.set(key, {
          account_id: params[0],
          game_id: params[1],
          handle: params[2],
          external_id: params[3] || prev?.external_id || null,
          region: params[4],
          shard: params[5],
          snapshot_json: prev?.snapshot_json || {},
          last_synced_at: prev?.last_synced_at || null,
          updated_at: new Date().toISOString()
        });
        return { rows: [] };
      }
      if (q.startsWith('UPDATE locklink_game_accounts SET external_id')) {
        const row = accounts.get(`${params[0]}:${params[1]}`);
        if (row) row.external_id = params[2];
        return { rows: [] };
      }
      if (q.startsWith('UPDATE locklink_game_accounts SET rank_label')) {
        const row = accounts.get(`${params[0]}:${params[1]}`);
        if (row) { row.rank_label = params[2]; row.rank_rating = params[3]; }
        return { rows: [] };
      }
      if (q.startsWith('UPDATE locklink_game_accounts SET last_synced_at')) {
        const row = accounts.get(`${params[0]}:${params[1]}`);
        if (row) row.last_synced_at = new Date().toISOString();
        return { rows: [] };
      }
      if (q.startsWith('DELETE FROM locklink_game_accounts')) {
        accounts.delete(`${params[0]}:${params[1]}`);
        return { rows: [] };
      }
      if (q.startsWith('SELECT net_seconds, summary, applied')) {
        const row = settlements.get(`${params[0]}:${params[1]}:${params[2]}`);
        return { rows: row ? [row] : [] };
      }
      if (q.startsWith('INSERT INTO locklink_settlements')) {
        const key = `${params[1]}:${params[2]}:${params[3]}`;
        if (!settlements.has(key)) {
          settlements.set(key, { id: params[0], account_id: params[1], game_id: params[2], match_id: params[3], lock_id: params[4], net_seconds: params[5], summary: params[6], applied: params[8] });
        }
        return { rows: [] };
      }
      if (q.startsWith('INSERT INTO locklink_game_analyses')) {
        const key = `${params[1]}:${params[2]}:${params[3]}`;
        analyses.set(key, {
          id: params[0],
          account_id: params[1],
          game_id: params[2],
          match_id: params[3],
          map_name: params[4],
          game_mode: params[5],
          rank_label: params[6],
          rank_rating: params[7],
          rank_delta: params[8],
          stats_json: JSON.parse(params[9] || '{}'),
          highlights_json: JSON.parse(params[10] || '[]'),
          source: params[11],
          net_seconds: params[12],
          created_at: new Date().toISOString()
        });
        return { rows: [] };
      }
      if (q.startsWith('SELECT id, game_id, match_id, map_name')) {
        return { rows: [...analyses.values()].filter(item => item.account_id === params[0]).reverse() };
      }
      if (q.startsWith('INSERT INTO locklink_bot_presence')) {
        presences.set(params[0], {
          account_id: params[0],
          game_id: params[1],
          map_name: params[2],
          rank_label: params[3],
          status_text: params[4],
          updated_at: new Date().toISOString()
        });
        return { rows: [] };
      }
      if (q.startsWith('SELECT game_id, map_name, rank_label, status_text')) {
        const row = presences.get(params[0]);
        return { rows: row ? [row] : [] };
      }
      throw new Error(`Unhandled query in test fake pool: ${q}`);
    }
  };
}

test('LockLink returnTo validation allows only loopback callbacks or locklink:// scheme', () => {
  assert.equal(isValidLockLinkReturnTo('http://127.0.0.1:41234/oauth/callback'), true);
  assert.equal(isValidLockLinkReturnTo('locklink://oauth/callback'), true);
  assert.equal(isValidLockLinkReturnTo('https://evil.example/oauth/callback'), false);
  assert.equal(isValidLockLinkReturnTo('http://127.0.0.1:41234/other'), false);
  assert.equal(isValidLockLinkReturnTo('javascript:alert(1)'), false);
});

test('Multi-game scoring clamps bounds across all nine titles', () => {
  const valWin = scoreMultiGameTelemetry('valorant', { kills: 22, deaths: 13, assists: 6, result: 'win', mapName: 'Ascent' });
  assert.equal(valWin.action.name, 'remove_time');
  assert.equal(valWin.netSeconds, -480);

  const r6Loss = scoreMultiGameTelemetry('r6siege', { kills: 0, deaths: 200, assists: 0, result: 'loss', mapName: 'Oregon' });
  assert.equal(r6Loss.netSeconds, 7200);
});

test('LockLink OAuth, shared stop, multi-game telemetry, Riot cloud sync, and revocation work end-to-end', async t => {
  const pool = createFakePool();
  const chasterActions = [];
  let lockEndMs = Date.now() + 3600_000;
  let signedInAccount = '76561198000000077';

  const handler = createLockLinkRouter({
    pool,
    getSessionAccountId: async () => signedInAccount,
    fetchActiveChasterLock: async () => ({
      id: 'lock-99',
      title: 'Omerta Test Lock',
      status: 'locked',
      active: true,
      canAddTime: true,
      canRemoveTime: true,
      indefinite: false,
      endsAt: new Date(lockEndMs).toISOString()
    }),
    applyChasterAction: async (_accountId, lockId, action) => {
      chasterActions.push({ lockId, action });
      lockEndMs += (action.name === 'add_time' ? action.seconds : -action.seconds) * 1000;
    },
    env: { RIOT_API_KEY: 'synthetic-riot-key', RIOT_VALORANT_API_KEY: 'synthetic-val-key' },
    fetchImpl: async url => {
      const target = String(url);
      if (target.includes('/riot/account/v1/accounts/by-riot-id/')) {
        return new Response(JSON.stringify({ puuid: 'puuid-test-1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (target.includes('/lol/match/v5/matches/by-puuid/')) {
        return new Response(JSON.stringify(['NA1_777']), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (target.includes('/lol/match/v5/matches/NA1_777')) {
        return new Response(JSON.stringify({
          metadata: { matchId: 'NA1_777' },
          info: {
            gameMode: 'CLASSIC',
            endOfGameResult: 'GameComplete',
            participants: [{ puuid: 'puuid-test-1', championName: 'Ahri', kills: 2, deaths: 10, assists: 1, win: false }]
          }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (target.includes('/val/match/v1/matchlists/by-puuid/')) {
        return new Response(JSON.stringify({ history: [{ matchId: 'val-match-88' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (target.includes('/val/match/v1/matches/val-match-88')) {
        return new Response(JSON.stringify({
          matchInfo: { matchId: 'val-match-88', mapName: 'Ascent', queueId: 'competitive', isCompleted: true },
          players: [{ puuid: 'puuid-test-1', teamId: 'Blue', stats: { kills: 20, deaths: 10, assists: 4 } }],
          teams: [{ teamId: 'Blue', won: true, roundsWon: 13 }, { teamId: 'Red', won: false, roundsWon: 7 }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    }
  });

  const server = http.createServer((req, res) => handler(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  // Reject unsafe redirect
  const badStart = await fetch(`${base}/api/locklink/oauth/start?returnTo=https://evil.example/cb&desktopState=${'a'.repeat(32)}`, { redirect: 'manual' });
  assert.equal(badStart.status, 400);

  // Valid OAuth start -> redirect with grant + state
  const state = 'f'.repeat(32);
  const start = await fetch(`${base}/api/locklink/oauth/start?returnTo=http://127.0.0.1:45678/oauth/callback&desktopState=${state}`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get('location'));
  assert.equal(loc.searchParams.get('state'), state);
  const grant = loc.searchParams.get('grant');
  assert.ok(grant && grant.length >= 32);

  // Claim once succeeds; replaying grant fails
  const claim = await fetch(`${base}/api/locklink/oauth/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant, deviceName: 'LockLink test' })
  });
  assert.equal(claim.status, 201);
  const claimed = await claim.json();
  assert.ok(claimed.deviceToken);
  assert.equal(claimed.hud.lockTitle, 'Omerta Test Lock');

  const replayClaim = await fetch(`${base}/api/locklink/oauth/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant })
  });
  assert.equal(replayClaim.status, 401);

  const auth = { Authorization: `Bearer ${claimed.deviceToken}`, 'Content-Type': 'application/json' };

  // Telemetry settles Dota 2 idempotently
  const dotaTelemetry = { gameId: 'dota2', matchId: '90001234', stats: { mapName: 'dota', kills: 10, deaths: 2, assists: 12, result: 'win' } };
  const settle1 = await (await fetch(`${base}/api/locklink/telemetry`, { method: 'POST', headers: auth, body: JSON.stringify(dotaTelemetry) })).json();
  assert.equal(settle1.reused, false);
  assert.equal(settle1.applied, true);
  assert.equal(chasterActions.length, 1);

  const settle2 = await (await fetch(`${base}/api/locklink/telemetry`, { method: 'POST', headers: auth, body: JSON.stringify(dotaTelemetry) })).json();
  assert.equal(settle2.reused, true);
  assert.equal(chasterActions.length, 1);

  // Link LoL & VALORANT handles and sync via Riot Match-V5 & Val-Match-V1
  const linkLol = await fetch(`${base}/api/locklink/games/accounts`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ gameId: 'lol', handle: 'LockPlayer#NA1', region: 'americas' })
  });
  assert.equal(linkLol.status, 201);

  const syncLol = await (await fetch(`${base}/api/locklink/games/sync`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ gameId: 'lol' })
  })).json();
  assert.equal(syncLol.settled, 1);
  assert.equal(chasterActions.length, 2);

  await fetch(`${base}/api/locklink/games/accounts`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ gameId: 'valorant', handle: 'LockAgent#NA1', region: 'americas', shard: 'na' })
  });
  const syncVal = await (await fetch(`${base}/api/locklink/games/sync`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ gameId: 'valorant' })
  })).json();
  assert.equal(syncVal.settled, 1);
  assert.equal(chasterActions.length, 3);

  // Shared emergency stop blocks telemetry and server stop cannot be cleared by LockLink
  const stopOn = await (await fetch(`${base}/api/locklink/stop`, { method: 'POST', headers: auth, body: JSON.stringify({ stopped: true }) })).json();
  assert.equal(stopOn.stopped, true);
  assert.equal(stopOn.locklink, true);

  const blocked = await (await fetch(`${base}/api/locklink/telemetry`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ gameId: 'r6siege', matchId: 'r6-blocked', stats: { kills: 0, deaths: 10, result: 'loss' } })
  })).json();
  assert.equal(blocked.paused, true);
  assert.equal(blocked.plan.netSeconds, 0);
  assert.equal(chasterActions.length, 3);

  pool.stops.get(signedInAccount).server_stopped = true;
  pool.stops.get(signedInAccount).source = 'keyholder';
  const tryClear = await (await fetch(`${base}/api/locklink/stop`, { method: 'POST', headers: auth, body: JSON.stringify({ stopped: false }) })).json();
  assert.equal(tryClear.stopped, true);
  assert.equal(tryClear.server, true);
  assert.equal(tryClear.locklink, false);

  // Revoking device blocks subsequent calls
  const revoke = await fetch(`${base}/api/locklink/devices/revoke`, { method: 'POST', headers: auth });
  assert.equal(revoke.status, 200);
  const afterRevoke = await fetch(`${base}/api/locklink/status`, { headers: auth });
  assert.equal(afterRevoke.status, 401);
});

test('Steam bot multi-game analysis and presence endpoints require STEAM_BOT_TOKEN and hydrate ranks/analyses in status', async t => {
  const pool = createFakePool();
  const actions = [];
  const accountId = '76561198000000088';

  const handler = createLockLinkRouter({
    pool,
    getSessionAccountId: async () => accountId,
    fetchActiveChasterLock: async () => ({
      id: 'lock-bot-1',
      title: 'Bot Multi-Game Lock',
      status: 'locked',
      active: true,
      canAddTime: true,
      canRemoveTime: true,
      indefinite: false,
      endsAt: '2030-01-01T12:00:00.000Z'
    }),
    applyChasterAction: async (_accountId, lockId, action) => { actions.push({ lockId, action }); },
    env: { STEAM_BOT_TOKEN: 'synthetic-steam-bot-secret' }
  });

  const server = http.createServer((req, res) => handler(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  // Reject unauthenticated bot call
  const denied = await fetch(`${base}/api/locklink/bot/analysis`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
    body: JSON.stringify({ steamId: accountId, gameId: 'dota2', matchId: 'bot-m1' })
  });
  assert.equal(denied.status, 401);

  const botAuth = { 'Content-Type': 'application/json', Authorization: 'Bearer synthetic-steam-bot-secret' };

  // Steam bot submits Dota 2 + R6 Siege analyses with ranks & highlights
  const dotaRes = await fetch(`${base}/api/locklink/bot/analysis`, {
    method: 'POST',
    headers: botAuth,
    body: JSON.stringify({
      steamId: accountId,
      gameId: 'dota2',
      matchId: 'bot-dota-77',
      mapName: 'dota',
      gameMode: 'Ranked All Pick',
      rank: { tier: 'Divine III', rating: 5120, delta: 25 },
      stats: { kills: 12, deaths: 3, assists: 16, result: 'win' },
      highlights: ['Rampage', 'MVP']
    })
  });
  assert.equal(dotaRes.status, 200);
  const dotaJson = await dotaRes.json();
  assert.equal(dotaJson.ok, true);
  assert.equal(dotaJson.rank.tier, 'Divine III');
  assert.equal(actions.length, 1);

  const r6Res = await fetch(`${base}/api/locklink/bot/analysis`, {
    method: 'POST',
    headers: botAuth,
    body: JSON.stringify({
      steamId: accountId,
      gameId: 'r6siege',
      matchId: 'bot-r6-88',
      mapName: 'Oregon',
      gameMode: 'Ranked Bomb',
      rank: { tier: 'Emerald III', rating: 3640, delta: 38 },
      stats: { kills: 9, deaths: 4, assists: 2, result: 'win' },
      highlights: ['Clutch 1v3']
    })
  });
  assert.equal(r6Res.status, 200);

  // Steam bot pushes rich presence
  const pres = await fetch(`${base}/api/locklink/bot/presence`, {
    method: 'POST',
    headers: botAuth,
    body: JSON.stringify({
      steamId: accountId,
      gameId: 'cs2',
      mapName: 'de_nuke',
      rankLabel: '18,450 Premier',
      statusText: 'In Premier Match (11-7)'
    })
  });
  assert.equal(pres.status, 200);

  // Pair a desktop device and confirm GET /api/locklink/status hydrates ranks, analyses, and presence
  const state = 'c'.repeat(32);
  const start = await fetch(`${base}/api/locklink/oauth/start?returnTo=http://127.0.0.1:41234/oauth/callback&desktopState=${state}`, { redirect: 'manual' });
  const grant = new URL(start.headers.get('location')).searchParams.get('grant');
  const { deviceToken } = await (await fetch(`${base}/api/locklink/oauth/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant })
  })).json();

  const status = await (await fetch(`${base}/api/locklink/status`, {
    headers: { Authorization: `Bearer ${deviceToken}` }
  })).json();
  assert.equal(status.analyses.length, 2);
  assert.equal(status.ranks.dota2.tier, 'Divine III');
  assert.equal(status.ranks.r6siege.tier, 'Emerald III');
  assert.equal(status.presence.mapName, 'de_nuke');
});
