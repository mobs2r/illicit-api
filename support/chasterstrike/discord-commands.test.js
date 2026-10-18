'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseBotCommand } = require('../../services/cs2-demo-resolver/command-parse');
const { createDiscordCommands, SLASH_COMMANDS, slashToText, LINK, STEAM_LINK, ADULT, NSFW, PRIVATE_ACK, DM_BLOCKED, FEEDBACK_PUBLIC, FEEDBACK_OK } = require('./discord-commands');

const steamId = '76561198000000001';
const userId = '100000000000000042';
const channelId = '100000000000000007';
const token = 'ab'.repeat(32);
const cardUrl = `https://illicit.up.railway.app/api/chasterstrike/cards/${token}.png`;
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function harness(options = {}) {
  const sends = [], answers = [], writes = [], adultCalls = [];
  const inbound = new Set();
  const clock = { now: options.now || Date.now() };
  const pool = { query: async (sql, args) => {
    writes.push([sql, args]);
    if (sql.includes('FROM chasterstrike_discord_links')) return { rows: options.nativeLinks || [] };
    if (sql.includes("provider='discord'")) return { rows: options.accounts === undefined ? [{ account_id: steamId }] : options.accounts };
    if (sql.includes("provider='steam'")) return { rows: options.steamLinks || [] };
    if (sql.includes('FROM chasterstrike_discord_feedback WHERE')) return { rows: [options.feedbackCounts || { day: 0, recent: 0, burst: 0 }] };
    if (sql.startsWith('INSERT INTO chasterstrike_discord_feedback')) return { rows: [] };
    if (sql.startsWith('INSERT INTO chasterstrike_discord_inbound')) {
      if (inbound.has(args[0])) return { rows: [] };
      inbound.add(args[0]);
      return { rows: [{ event_id: args[0] }] };
    }
    if (sql.startsWith('UPDATE chasterstrike_discord_inbound')) return { rows: [] };
    if (sql.includes('FROM chasterstrike_discord_bot')) return { rows: options.state ? [options.state] : [] };
    throw new Error('Unexpected SQL ' + sql);
  } };
  const client = {
    configured: () => options.configured !== false,
    snapshot: () => ({ configured: options.configured !== false, connected: true, applicationId: '100000000000000123', botUserId: '100000000000000099', username: 'ChasterStrike' }),
    channelAccess: async () => options.access || { kind: 'dm', nsfw: false },
    running: () => options.running === true,
    start() { sends.push(['start']); },
    stop: async () => { sends.push(['stop']); },
    registerCommands: async commands => { sends.push(['register', commands]); if (options.registerError) throw options.registerError; },
    onEvent() {},
    sendDirect: async (user, message) => { sends.push(['dm', user, message]); if (options.failDm) throw options.failDm; },
    sendChannel: async (channel, message, replyTo) => { sends.push(['channel', channel, message?.text, replyTo]); },
    replyInteraction: async (id, interaction, message, ephemeral) => { sends.push(['reply', id, interaction, message?.text, ephemeral]); },
    deferInteraction: async (id, interaction, ephemeral) => { sends.push(['defer', id, interaction, ephemeral]); },
    editInteraction: async (interaction, message) => { sends.push(['edit', interaction, message]); },
    followupInteraction: async (interaction, message) => { sends.push(['followup', interaction, message?.text]); }
  };
  const commands = {
    answer: async (...args) => { answers.push(args); if (options.answerError) throw options.answerError; return options.answer ? options.answer(...args) : 'Steam: connected.\nResolver: ready.'; },
    resolverReady: () => true
  };
  const service = createDiscordCommands({
    pool, client, commands, cards: { dataFor: async () => ({ mapName: 'Mirage' }) }, render: async () => png,
    ensureSchema: async () => {}, enabled: () => options.enabled !== false, adult: async account => { adultCalls.push(account); return options.adult !== false; },
    feedbackUserId: options.feedbackUserId, now: () => clock.now
  });
  return { service, sends, answers, writes, adultCalls, clock };
}
const message = (id, text, extra = {}) => ({ source: 'message', id, channelId, userId, text, at: Date.now(), ...extra });
const slash = (id, command, extra = {}) => ({ source: 'interaction', id, token: 'interaction-token-1', channelId, userId, command, at: Date.now(), ...extra });

test('direct messages use the shared answer and stay in the DM', async () => {
  const f = harness();
  await f.service.handle(message('100000000000000101', '!status'));
  await f.service.handle(message('100000000000000102', 'hello'));
  assert.deepEqual(f.answers, [['status', steamId, true]]);
  assert.equal(f.sends.filter(row => row[0] === 'channel').length, 1);
  assert.match(f.sends[0][2], /Resolver: ready/);
  assert.equal(f.adultCalls.length, 1);
});

test('age-restricted channels keep match details in a DM', async () => {
  const f = harness({ access: { kind: 'guild', nsfw: true } });
  await f.service.handle(message('100000000000000201', '!status'));
  const dm = f.sends.filter(row => row[0] === 'dm');
  const channel = f.sends.filter(row => row[0] === 'channel');
  assert.match(dm[0][2].text, /Resolver: ready/);
  assert.deepEqual(channel.map(row => row[2]), [PRIVATE_ACK]);
  assert.doesNotMatch(JSON.stringify(channel), /Resolver|Steam:/);
});

test('public help, ping, and links can post in an age-restricted channel', async () => {
  const f = harness({ access: { kind: 'guild', nsfw: true }, answer: () => 'Help line\n' + 'word '.repeat(1200) });
  await f.service.handle(message('100000000000000301', '<@100000000000000099> !help'));
  const channel = f.sends.filter(row => row[0] === 'channel');
  assert.ok(channel.length > 1);
  assert.ok(channel.every(row => row[2].length <= 2000));
  assert.equal(f.sends.some(row => row[0] === 'dm'), false);
  assert.equal(f.adultCalls.length, 0);
});

test('other guild channels get a notice and no command answer or echo', async () => {
  const secret = 'lock-secret-time';
  const f = harness({ access: { kind: 'guild', nsfw: false }, answer: () => { throw new Error(secret); } });
  await f.service.handle(message('100000000000000401', '!rank'));
  assert.equal(f.answers.length, 0);
  assert.equal(f.sends.filter(row => row[0] === 'channel').map(row => row[2]).join('\n'), NSFW);
  assert.doesNotMatch(JSON.stringify(f.sends), new RegExp(secret));
  const group = harness({ access: { kind: 'group', nsfw: false } });
  await group.service.handle(message('100000000000000402', '!status'));
  assert.equal(group.answers.length, 0);
  assert.equal(group.sends.length, 0);
});

test('slash commands defer privately and DM the sensitive answer', async () => {
  const f = harness({ access: { kind: 'guild', nsfw: true } });
  await f.service.handle(slash('100000000000000501', { name: 'status' }));
  assert.equal(f.answers[0][0], 'status');
  assert.deepEqual(f.sends[0], ['defer', '100000000000000501', 'interaction-token-1', true]);
  assert.match(f.sends.find(row => row[0] === 'dm')[2].text, /Resolver: ready/);
  assert.equal(f.sends.find(row => row[0] === 'edit')[2].text, PRIVATE_ACK);
  const sfw = harness({ access: { kind: 'guild', nsfw: false } });
  await sfw.service.handle(slash('100000000000000502', { name: 'help' }));
  assert.equal(sfw.answers.length, 0);
  assert.equal(sfw.sends[0][0], 'reply');
  assert.equal(sfw.sends[0][3], NSFW);
  assert.equal(sfw.sends[0][4], true);
});

test('playercards upload as a private image and the capability URL is never sent', async () => {
  for (const access of [{ kind: 'dm', nsfw: false }, { kind: 'guild', nsfw: true }]) {
    const f = harness({ access, answer: () => ({ imageUrl: cardUrl }) });
    await f.service.handle(message(access.kind === 'dm' ? '100000000000000601' : '100000000000000602', '!last'));
    const dm = f.sends.find(row => row[0] === 'dm');
    assert.equal(dm[1], userId);
    assert.equal(dm[2].image.equals(png), true);
    assert.equal(dm[2].text, 'Chaster-Strike playercard');
    assert.doesNotMatch(JSON.stringify(f.sends), new RegExp(token));
  }
});

test('unlinked, ambiguous, underage, and steamless accounts are not guessed', async () => {
  const open = harness({ accounts: [] });
  await open.service.handle(message('100000000000000701', '!ping'));
  assert.deepEqual(open.answers, [['ping', '76561198000000000', true]]);
  assert.equal(open.adultCalls.length, 0);
  const closed = harness({ accounts: [], answer: () => { throw new Error('should not answer'); } });
  await closed.service.handle(message('100000000000000702', '!status'));
  assert.equal(closed.answers.length, 0);
  assert.match(closed.sends[0][2], new RegExp(LINK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const ambiguous = harness({ accounts: [{ account_id: steamId }, { account_id: '76561198000000002' }] });
  await ambiguous.service.handle(message('100000000000000703', '!rank'));
  assert.equal(ambiguous.adultCalls.length, 0);
  assert.match(ambiguous.sends[0][2], /Link Discord/);
  const minor = harness({ adult: false });
  await minor.service.handle(message('100000000000000704', '!stats'));
  assert.equal(minor.answers.length, 0);
  assert.match(minor.sends[0][2], new RegExp(ADULT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const nosteam = harness({ accounts: [{ account_id: 'discord:100000000000000042' }], steamLinks: [] });
  await nosteam.service.handle(message('100000000000000705', '!queue'));
  assert.match(nosteam.sends[0][2], new RegExp(STEAM_LINK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const linked = harness({ accounts: [{ account_id: 'discord:100000000000000042' }], steamLinks: [{ provider_user_id: steamId }] });
  await linked.service.handle(message('100000000000000706', '!queue'));
  assert.equal(linked.answers[0][1], steamId);
  for (const text of [LINK, STEAM_LINK, ADULT]) assert.doesNotMatch(text, /omerta\.chat|https?:\/\//i);
  const native = harness({ nativeLinks: [{ steam_id: '76561198000000009' }], accounts: [], adult: false });
  await native.service.handle(message('100000000000000707', '!status'));
  assert.deepEqual(native.answers, [['status', '76561198000000009', true]]);
  assert.equal(native.adultCalls.length, 0);
  assert.equal(native.writes.some(([sql]) => sql.includes("provider='discord'")), false);
});

test('a closed DM does not fall back to posting the private answer', async () => {
  const f = harness({ access: { kind: 'guild', nsfw: true }, failDm: Object.assign(new Error('closed'), { reason: 'permission_denied' }) });
  await f.service.handle(message('100000000000000801', '!result'));
  assert.equal(f.sends.some(row => row[0] === 'channel' && row[2] === DM_BLOCKED), true);
  assert.doesNotMatch(JSON.stringify(f.sends.filter(row => row[0] === 'channel')), /Resolver|Steam:/);
});

test('duplicate events and the shared guard do not answer twice', async () => {
  const f = harness();
  const event = message('100000000000000901', '!ping');
  await f.service.handle(event);
  f.clock.now += 130000;
  await f.service.handle({ ...event, at: f.clock.now });
  assert.equal(f.answers.length, 1);
  const start = Date.now();
  const burst = harness({ now: start });
  for (let index = 0; index < 7; index += 1) {
    burst.clock.now = start;
    await burst.service.handle(message(`10000000000000110${index}`, ['!ping', '!status', '!help', '!links', '!queue', '!rank', '!stats'][index], { at: start - 24000 + index * 4000 }));
  }
  assert.equal(burst.answers.length, 6);
  const paused = harness({ enabled: false });
  await paused.service.handle(message('100000000000001100', '!status'));
  assert.equal(paused.answers.length, 0);
  assert.equal(paused.sends.length, 0);
});

test('public feedback is not copied, and DM feedback is stored and forwarded', async () => {
  const mention = harness({ access: { kind: 'guild', nsfw: true } });
  await mention.service.handle(message('100000000000001201', '!feedback SECRETTOKEN'));
  assert.equal(mention.sends.filter(row => row[0] === 'channel').map(row => row[2]).join('\n'), FEEDBACK_PUBLIC);
  assert.doesNotMatch(JSON.stringify(mention.sends) + JSON.stringify(mention.writes), /SECRETTOKEN/);
  const dm = harness({ feedbackUserId: '100000000000000077' });
  await dm.service.handle(message('100000000000001202', '!feedback A useful note'));
  assert.match(dm.sends.find(row => row[0] === 'channel')[2], new RegExp(FEEDBACK_OK));
  assert.ok(dm.writes.some(([sql]) => sql.startsWith('INSERT INTO chasterstrike_discord_feedback')));
  assert.match(dm.sends.find(row => row[0] === 'dm')[2].text, /A useful note/);
  assert.equal(dm.sends.find(row => row[0] === 'dm')[1], '100000000000000077');
});

test('slash commands cover the shared grammar and registration stays inside Discord limits', () => {
  assert.ok(SLASH_COMMANDS.length <= 100);
  for (const command of SLASH_COMMANDS) {
    assert.match(command.name, /^[a-z0-9_-]{1,32}$/);
    assert.ok(command.description.length > 0 && command.description.length <= 100);
    assert.equal(command.dm_permission, true);
  }
  const samples = [
    [{ name: 'help' }, 'help'],
    [{ name: 'last', options: [{ name: 'pet', value: 'Mobs2r' }] }, 'last mobs2r'],
    [{ name: 'match', options: [{ name: 'number', value: 2 }] }, 'match 2'],
    [{ name: 'settings', options: [{ type: 1, name: 'show' }] }, 'settings'],
    [{ name: 'settings', options: [{ type: 1, name: 'private', options: [{ name: 'value', value: 'on' }] }] }, 'private on'],
    [{ name: 'mode', options: [{ name: 'name', value: 'premier' }, { name: 'value', value: 'off' }] }, 'mode premier off'],
    [{ name: 'task', options: [{ name: 'kind', value: 'win' }, { name: 'target', value: 3 }] }, 'task win:3'],
    [{ name: 'tf2' }, 'tf2'],
    [{ name: 'tf2', options: [{ name: 'view', value: 'stats' }] }, 'tf2 stats'],
    [{ name: 'tf2', options: [{ name: 'view', value: 'last' }] }, 'tf2 last']
  ];
  for (const [command, expected] of samples) assert.equal(parseBotCommand(slashToText(command)).command, expected);
  assert.equal(slashToText({ name: 'last', options: [{ name: 'pet', value: 'bad name' }] }), null);
});

test('the flag, schema, and status card stay off the token and beside the other bots', async () => {
  const sql = fs.readFileSync(path.join(__dirname, 'discord-schema.sql'), 'utf8');
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) || []).length, 4);
  assert.equal((sql.match(/REVOKE ALL/g) || []).length, 4);
  assert.match(sql, /chasterstrike_discord_links/);
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const bootstrap = fs.readFileSync(path.join(__dirname, '../schema-bootstrap.js'), 'utf8');
  assert.match(bootstrap, /support\/chasterstrike\/discord-schema\.sql/);
  assert.match(server, /CHASTERSTRIKE_DISCORD/);
  assert.match(server, /accountHasAdultAccess/);
  const main = fs.readFileSync(path.join(__dirname, 'extension-main.js'), 'utf8');
  assert.match(main, /aria-label="Discord bot"/);
  assert.match(main, /permissions=117760/);
  assert.doesNotMatch(main, /CHASTERSTRIKE_DISCORD_BOT_TOKEN|Bot /);
  const start = main.indexOf('function discordBotMarkup(');
  const end = main.indexOf('function notificationSettings(', start);
  const view = vm.runInNewContext(`${main.slice(start, end)};discordBotMarkup`, { esc: value => String(value), profileAvatar: () => '' });
  const paused = view({ configured: true, connected: false, commands: 'paused', health: 'paused', applicationId: '100000000000000123', token: 'secret-token' });
  assert.match(paused, /Paused/);
  assert.match(paused, /Coming soon/);
  assert.match(paused, /id="discordLink"/);
  assert.doesNotMatch(paused, /secret-token|oauth2\/authorize|omerta\.chat/);
  const linkedCard = view({ configured: true, connected: true, commands: 'enabled', health: 'ready', username: 'ChasterStrike', applicationId: '100000000000000123', linked: true });
  assert.match(linkedCard, /Discord is linked to this Steam account/);
  assert.doesNotMatch(linkedCard, /id="discordLink"|omerta\.chat/);
  const live = view({ configured: true, connected: true, commands: 'enabled', health: 'ready', username: 'ChasterStrike', applicationId: '100000000000000123' });
  assert.match(live, /Connected/);
  assert.match(live, new RegExp(`client_id=100000000000000123&permissions=117760`));
  const f = harness({ enabled: false, state: { application_id: '100000000000000123', username: 'ChasterStrike', connected: true, last_heartbeat_at: new Date() } });
  assert.equal((await f.service.presence()).commands, 'paused');
  assert.equal((await f.service.presence()).connected, false);
  const ready = harness({ state: { application_id: '100000000000000123', username: 'ChasterStrike', connected: true, last_heartbeat_at: new Date() } });
  const card = await ready.service.presence();
  assert.equal(card.connected, true);
  assert.equal(card.health, 'ready');
  assert.equal(card.commands, 'enabled');
  const off = harness({ enabled: false, running: true });
  await off.service.tick();
  assert.equal(off.sends[0][0], 'stop');
  const on = harness();
  await on.service.tick();
  assert.equal(on.sends[0][0], 'start');
  assert.equal(on.sends[1][0], 'register');
  assert.equal(on.sends[1][1].length, SLASH_COMMANDS.length);
});
