'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const codcity = require('./codcity');

const NOW = Date.UTC(2026, 9, 8, 12, 0, 0);

test('privacy defaults share identity but not the Arcade loadout, and merges ignore unknown keys', () => {
  const defaults = codcity.normalizePrivacy(null);
  assert.equal(defaults.shareIdentity, true);
  assert.equal(defaults.shareLoadout, false);
  assert.equal(defaults.publicMatches, true);
  const merged = codcity.mergePrivacy(defaults, { publicMatches: false, shareLoadout: 'yes', isAdmin: true });
  assert.equal(merged.publicMatches, false);
  assert.equal(merged.shareLoadout, false);
  assert.equal('isAdmin' in merged, false);
});

test('stats keep finite numbers under clean keys and cap the count', () => {
  const raw = { 'Kills Total': 12.345, deaths: '4', bad: 'nope', inf: Infinity, '<script>': 1 };
  for (let i = 0; i < 40; i += 1) raw[`extra_${i}`] = i;
  const stats = codcity.sanitizeStats(raw);
  assert.equal(stats.kills_total, 12.35);
  assert.equal(stats.deaths, 4);
  assert.equal('bad' in stats, false);
  assert.equal('inf' in stats, false);
  assert.ok(Object.keys(stats).length <= 24);
});

test('achievements are deduplicated, https-only, and track unlocks', () => {
  const achievements = codcity.sanitizeAchievements([
    { id: 'First Blood', name: 'First <b>Blood</b>', goal: 1, progress: 1, icon: 'javascript:alert(1)' },
    { id: 'first blood', name: 'duplicate' },
    { name: 'no id' },
    { id: 'first_blood', name: 'First Blood', goal: 1, progress: 1 },
    { id: 'marathon', name: 'Marathon', goal: 100, progress: 250000 },
    { id: 'pending', name: 'Pending', goal: 10, progress: 3, icon: 'https://cod.city/a.png' }
  ], { now: NOW });
  assert.equal(achievements.length, 3);
  assert.equal(achievements[0].id, 'first_blood');
  assert.equal(achievements[0].name, 'First bBlood/b');
  assert.equal(achievements[0].icon, '');
  assert.equal(achievements[0].unlocked, true);
  assert.equal(achievements[0].unlocked_at, new Date(NOW).toISOString());
  assert.equal(achievements[1].progress, 100);
  assert.equal(achievements[2].unlocked, false);
  assert.equal(achievements[2].icon, 'https://cod.city/a.png');
});

test('only newly unlocked items produce unlock events, and resyncs keep the first unlock time', () => {
  const before = [{ id: 'a', unlocked: true, unlocked_at: '2026-01-01T00:00:00.000Z' }, { id: 'b', unlocked: false }];
  const after = [{ id: 'a', unlocked: true, unlocked_at: '2026-10-08T00:00:00.000Z' }, { id: 'b', unlocked: true }, { id: 'c', unlocked: true }];
  assert.deepEqual(codcity.newUnlocks(before, after).map(item => item.id), ['b', 'c']);
  assert.equal(codcity.carryUnlockTimes(before, after)[0].unlocked_at, '2026-01-01T00:00:00.000Z');
});

test('matches require an id and a known result, and clamp future timestamps', () => {
  assert.throws(() => codcity.sanitizeMatch({ result: 'win' }), /match_id/);
  assert.throws(() => codcity.sanitizeMatch({ match_id: 'm1', result: 'victory' }), /result/);
  const match = codcity.sanitizeMatch({ match_id: 'M-1', result: 'WIN', mode: 'Heist', map: 'Docks', kills: 7, deaths: 2, assists: 3, xp: 1250, played_at: NOW + 60 * 60 * 1000 }, { now: NOW });
  assert.equal(match.match_id, 'm-1');
  assert.equal(match.result, 'win');
  assert.equal(match.played_at, new Date(NOW).toISOString());
  const note = codcity.matchNotification(match);
  assert.equal(note.title, 'Victory in Heist · Docks');
  assert.equal(note.body, '7/2/3 K/D/A · +1,250 XP');
});

test('service status trusts only fresh heartbeats and gates launching', () => {
  const heartbeat = codcity.sanitizeHeartbeat({ state: 'maintenance', players_online: 41, message: 'Patching' }, NOW);
  const live = codcity.serviceStatus({ heartbeat, launchConfigured: true, now: NOW + 1000 });
  assert.equal(live.state, 'maintenance');
  assert.equal(live.launch_available, false);
  assert.equal(codcity.statusNotification(live).title, 'Cod.City: Maintenance');

  const stale = codcity.serviceStatus({ heartbeat, launchConfigured: true, now: NOW + codcity.HEARTBEAT_STALE_MS + 1 });
  assert.equal(stale.state, 'unknown');
  assert.equal(stale.launch_available, true);
  assert.equal(stale.players_online, null);
  assert.equal(codcity.statusNotification(stale), null);

  assert.equal(codcity.serviceStatus({}).state, 'unconfigured');
  assert.equal(codcity.sanitizeHeartbeat({ state: 'exploded' }, NOW).state, 'online');
});

test('launch URLs carry the ticket in the fragment and refuse insecure hosts', () => {
  assert.equal(codcity.launchUrl('https://cod.city/play?region=us', 'abc/def'), 'https://cod.city/play?region=us#omerta_ticket=abc%2Fdef');
  assert.equal(codcity.launchUrl('http://localhost:3000/', 't'), 'http://localhost:3000/#omerta_ticket=t');
  assert.equal(codcity.launchUrl('http://cod.city/', 't'), '');
  assert.equal(codcity.launchUrl('not a url', 't'), '');
});

test('public profile section follows each privacy switch, and owners always see everything', () => {
  const profile = {
    stats: { kills: 3 },
    achievements: [{ id: 'a', unlocked: true }, { id: 'b', unlocked: false }],
    updated_at: '2026-10-08T00:00:00.000Z'
  };
  const matches = Array.from({ length: 15 }, (_, i) => ({ match_id: `m${i}` }));
  const extras = { cosmetics: [{ item_id: 'codcity:head:bowler_hat' }], progress: { level: 4 } };
  const visitor = codcity.publicProfileSection(profile, matches, { publicStats: false, publicCosmetics: false }, extras);
  assert.equal(visitor.stats, null);
  assert.equal(visitor.progress, null);
  assert.equal(visitor.cosmetics, null);
  // A private collection arrives as null and stays hidden even with Cosmetics on.
  assert.equal(codcity.publicProfileSection(profile, matches, {}, { ...extras, cosmetics: null }).cosmetics, null);
  assert.equal(codcity.publicProfileSection(profile, matches, {}, extras).cosmetics.length, 1);
  assert.deepEqual(visitor.achievements.map(item => item.id), ['a']);
  assert.equal(visitor.matches.length, 10);

  const hidden = { publicStats: false, publicCosmetics: false, publicAchievements: false, publicMatches: false };
  assert.equal(codcity.publicProfileSection(profile, matches, hidden), null);
  const owner = codcity.publicProfileSection(profile, matches, hidden, { isSelf: true, ...extras });
  assert.deepEqual(owner.stats, { kills: 3 });
  assert.equal(owner.progress.level, 4);
  assert.equal(owner.achievements.length, 2);
  assert.equal(codcity.publicProfileSection(null, [], {}), null);
  // Owning Cod.City items is enough for the section to exist.
  assert.equal(codcity.publicProfileSection(null, [], {}, extras).cosmetics.length, 1);
});

test('a match pays XP and drops at most once, even after history is trimmed', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const legacy = server.slice(server.indexOf("app.post('/api/integrations/codcity/matches'"), server.indexOf("app.post('/api/integrations/codcity/match-reports'"));
  assert.match(legacy, /status\(410\)/);
  assert.doesNotMatch(legacy, /awardCodcityMatchProgress/);
  const route = server.slice(server.indexOf("app.post('/api/integrations/codcity/match-reports'"), server.indexOf("app.post('/api/integrations/codcity/status'"));
  assert.match(route, /recordMatchReport/);
  assert.match(route, /grantLevel: \(db, accountId, match\) => awardCodcityMatchProgress/);
  assert.match(route, /DELETE FROM codcity_matches/);
  assert.doesNotMatch(server, /DELETE FROM codcity_match_awards/);
  const awards = fs.readFileSync(path.join(root, 'support/codcity-match.js'), 'utf8');
  assert.ok(awards.indexOf('SELECT 1 FROM codcity_match_awards') < awards.indexOf('grantLevel('));
  assert.match(awards, /INSERT INTO codcity_match_awards \(account_id, match_id, xp, training/);
  const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261009070000_codcity_match_awards.sql'), 'utf8');
  assert.match(migration, /PRIMARY KEY \(account_id, match_id\)/);
  assert.match(migration, /INSERT INTO codcity_match_awards[\s\S]*FROM codcity_matches/);
  assert.match(fs.readFileSync(path.join(root, 'support/schema-bootstrap.js'), 'utf8'), /20261009070000_codcity_match_awards\.sql/);
  assert.match(fs.readFileSync(path.join(root, 'support/start-up.sql'), 'utf8'), /CREATE TABLE IF NOT EXISTS codcity_match_awards/);
});

test('the catalog is never cached past the daily shop turnover', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const route = server.slice(server.indexOf("app.get('/api/codcity/catalog'"), server.indexOf("app.post('/api/me/codcity/equip'"));
  assert.match(route, /refreshes_at/);
  assert.match(route, /Math\.min\(300, untilRefresh\)/);
});

test('match notifications show the XP that counted, not the raw report', () => {
  const match = codcity.sanitizeMatch({ match_id: 'm1', result: 'win', mode: 'TDM', map: 'Nuketown', kills: 20, deaths: 5, assists: 2, xp: 9999 });
  assert.match(codcity.matchNotification(match, 2500).body, /\+2,500 XP/);
  assert.doesNotMatch(codcity.matchNotification({ ...match, result: 'abandoned' }, 0).body, /XP/);
  assert.match(codcity.matchNotification(match).body, /\+9,999 XP/);
});

test('first-catalog pieces stay visible as retired', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(server, /retired: itemRows\.rows\.filter\(row => !codcityItems\.getItem\(row\.item_id\)\)/);
});

test('deleting or banning an account closes Cod.City and its data goes with the account', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const columns = server.slice(server.indexOf('const ACCOUNT_ID_COLUMNS = ['), server.indexOf('];', server.indexOf('const ACCOUNT_ID_COLUMNS = [')));
  for (const table of ['codcity_links', 'codcity_launch_tickets', 'codcity_profiles', 'codcity_matches', 'codcity_notifications', 'codcity_progress', 'codcity_drops', 'codcity_loadout', 'codcity_match_awards', 'codcity_bans', 'rhythm_charts', 'rhythm_scores']) {
    assert.match(columns, new RegExp(`\\['${table}', '`), table);
  }
  const link = server.slice(server.indexOf('async function codcityAccountForLink('), server.indexOf('async function addCodcityNotifications('));
  assert.match(link, /p\.deleted_at IS NULL AND p\.banned_at IS NULL/);
});

test('the Cosmetics switch hides Cod.City pieces from the public backpack, and follow-up failures keep the reward', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /!codcity\.normalizePrivacy\(codcityLinkRows\[0\]\?\.privacy\)\.publicCosmetics\) \{\s*inventoryRows = inventoryRows\.filter\(row => !codcityItems\.isCodcityItemId\(row\.item_id\)\)/);
  const route = server.slice(server.indexOf("app.post('/api/integrations/codcity/match-reports'"), server.indexOf("app.post('/api/integrations/codcity/status'"));
  assert.match(route, /if \(result\.followUps\.length\) try \{[\s\S]*\} catch \(err\) \{\s*logEndpointError\(req, err, 'Cod\.City match follow-up failed after commit'\)/);
  const seen = server.slice(server.indexOf("app.post('/api/me/codcity/drops/seen'"), server.indexOf("app.get('/api/integrations/codcity/loadout/:linkId'"));
  assert.match(seen, /supplied\.length && !ids\.length\) return res\.status\(400\)/);
});

test('the Cod.City items reset only deletes Cod.City rows and checks Omerta inventory before committing', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const script = fs.readFileSync(path.join(__dirname, 'codcity-items-reset.sql'), 'utf8');
  const sql = script.replace(/--.*$/gm, '');
  // Every inventory delete is limited to codcity: ids.
  for (const statement of sql.match(/DELETE FROM [a-z_]+[^;]*;/g)) {
    if (/DELETE FROM (codcity_loadout|codcity_drops);/.test(statement)) continue;
    assert.match(statement, /LIKE 'codcity:%'/, statement);
  }
  assert.doesNotMatch(sql, /DELETE FROM (players|transactions|items|codcity_links|codcity_profiles|codcity_matches|codcity_progress|codcity_match_awards)\b/);
  assert.match(sql, /RAISE EXCEPTION 'Omerta inventory changed/);
  assert.ok(sql.indexOf('RAISE EXCEPTION') < sql.lastIndexOf('COMMIT;'));
  assert.match(sql.trim(), /^BEGIN;[\s\S]*COMMIT;$/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'server.js'), 'utf8'), /codcity-items-reset/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'support/start-up.sql'), 'utf8'), /codcity_reset/);
});

test('Cod.City sign-in errors return to the launch page in the fragment', () => {
  assert.equal(codcity.launchErrorUrl('https://cod.city/', 'steam_validation_failed'), 'https://cod.city/#omerta_error=steam_validation_failed');
  assert.equal(codcity.launchErrorUrl('https://cod.city/', '<x>'), 'https://cod.city/#omerta_error=_x_');
  assert.equal(codcity.launchErrorUrl('http://evil.example/', 'x'), '');
  assert.equal(codcity.launchErrorUrl('', 'x'), '');
});

test('Cod.City sign-in starts Steam, reports errors, hands off 2FA and stops after a failed return', () => {
  const ready = { launchConfigured: true, steamConfigured: true };
  assert.deepEqual(codcity.signInStep({ ...ready, query: {} }), { action: 'start' });
  assert.deepEqual(codcity.signInStep({ ...ready, query: { signedIn: '1', steamId: '1' } }), { action: 'returned' });
  assert.deepEqual(codcity.signInStep({ ...ready, query: { error: 'login_failed' } }), { action: 'error', error: 'login_failed' });
  assert.deepEqual(codcity.signInStep({ ...ready, query: { twoFactor: 'abc' } }), { action: 'two_factor', challenge: 'abc' });
  assert.equal(codcity.signInStep({ steamConfigured: true }).action, 'unavailable');
  assert.deepEqual(codcity.signInStep({ launchConfigured: true }), { action: 'error', error: 'steam_not_configured' });
});
