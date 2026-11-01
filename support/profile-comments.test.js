'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createProfileComments, commentMode, commentAvatar } = require('./profile-comments');

const OWNER = '76561190000000001';
const FRIEND = '76561190000000002';
const STRANGER = '76561190000000003';
const MOD = '76561190000000004';

function harness({ mode, publicProfile = true, banned = [], blocked = [], tableMissing = false, ownerBanned = false, filter } = {}) {
  const settings = mode ? { profileComments: mode, publicProfile } : { publicProfile };
  const comments = [];
  const reports = [];
  const calls = [];
  let nextId = 1;
  const pool = {
    async query(sql, params = []) {
      calls.push(sql);
      if (tableMissing && /profile_comments/.test(sql)) throw Object.assign(new Error('missing'), { code: '42P01' });
      if (/FROM players p LEFT JOIN user_settings/.test(sql)) return { rows: params[0] === '7' ? [{ steam_id: OWNER, uid: 7, settings, banned_at: ownerBanned ? new Date() : null }] : [] };
      if (/^SELECT 1 FROM chat_user_blocks WHERE/.test(sql)) return { rows: params.includes(OWNER) && params.some(id => blocked.includes(id)) ? [{}] : [] };
      if (/to_regclass\('profile_comments'\)/.test(sql)) return { rows: [{ has_table: !tableMissing, has_reports: !tableMissing }] };
      if (/FROM friends/.test(sql)) return { rows: [params[0], params[1]].includes(FRIEND) && [params[0], params[1]].includes(OWNER) ? [{}] : [] };
      if (/SELECT banned_at, deleted_at FROM players/.test(sql)) return { rows: [{ banned_at: banned.includes(params[0]) ? new Date() : null, deleted_at: null }] };
      if (/SELECT 1 FROM profile_comments WHERE author_id/.test(sql)) return { rows: comments.filter(c => c.author_id === params[0] && c.body === params[1]) };
      if (/INSERT INTO profile_comments/.test(sql)) {
        const row = { id: nextId++, profile_id: params[0], author_id: params[1], body: params[2], created_at: new Date() };
        comments.push(row);
        return { rows: [row] };
      }
      if (/FROM profile_comments c JOIN players a/.test(sql)) {
        return { rows: comments.filter(c => !banned.includes(c.author_id) && !blocked.includes(c.author_id)).reverse()
          .map(c => ({ ...c, author_uid: 9, author_name: 'P', author_avatar: 'https://cdn.discordapp.com/avatars/123/abc.png' })) };
      }
      if (/FROM profile_comments c JOIN players p/.test(sql)) {
        const c = comments.find(row => String(row.id) === String(params[0]));
        return { rows: c ? [{ ...c, profile_uid: 7, settings }] : [] };
      }
      if (/DELETE FROM profile_comments/.test(sql)) {
        const i = comments.findIndex(row => row.id === params[0]);
        if (i >= 0) comments.splice(i, 1);
        return { rows: [] };
      }
      if (/INSERT INTO chat_user_reports/.test(sql)) {
        assert.match(sql, /ON CONFLICT \(reporter_id, profile_comment_id\) WHERE channel = 'profile' DO NOTHING/);
        if (reports.some(r => r[0] === params[0] && r[5] === params[5])) return { rows: [] };
        reports.push(params);
        return { rows: [{ id: reports.length }] };
      }
      throw new Error(`unexpected query: ${sql}`);
    }
  };
  const limits = new Map();
  const rateLimit = (key, _ms, max) => {
    const n = (limits.get(key) || 0) + 1;
    limits.set(key, n);
    return n <= max;
  };
  const safety = { async assertContact(a, b) { if (blocked.includes(a) || blocked.includes(b)) throw Object.assign(new Error('Blocked'), { statusCode: 403 }); } };
  const api = createProfileComments({
    pool, rateLimit, safety,
    moderateBody: async (_id, body) => {
      if (/https?:/.test(body)) throw Object.assign(new Error('External links are not allowed in chat.'), { statusCode: 400 });
      return { body: filter ? filter(body) : body.trim() };
    },
    assertCanPost: async id => { if (id === 'muted') throw Object.assign(new Error('Muted'), { statusCode: 403 }); },
    isModerator: async id => id === MOD
  });
  return { api, comments, reports, calls };
}

const rejects = (promise, status) => assert.rejects(promise, error => error.statusCode === status);

test('default mode is friends only', async () => {
  assert.equal(commentMode({}), 'friends');
  assert.equal(commentMode({ profileComments: 'nonsense' }), 'friends');
  const { api } = harness();
  const stranger = await api.list({ viewerId: STRANGER, uid: '7' });
  assert.equal(stranger.canRead, false);
  assert.deepEqual(stranger.comments, []);
  const anon = await api.list({ viewerId: null, uid: '7' });
  assert.equal(anon.canRead, false);
  await rejects(api.post({ viewerId: STRANGER, uid: '7', body: 'hello there' }), 403);
  const posted = await api.post({ viewerId: FRIEND, uid: '7', body: '  nice profile  ' });
  assert.equal(posted.body, 'nice profile');
  const friendView = await api.list({ viewerId: FRIEND, uid: '7' });
  assert.equal(friendView.comments.length, 1);
  assert.equal(friendView.mode, undefined, 'only the owner sees the mode');
});

test('off hides comments from everyone except the owner', async () => {
  const { api, comments } = harness({ mode: 'off' });
  comments.push({ id: 1, profile_id: OWNER, author_id: FRIEND, body: 'old', created_at: new Date() });
  assert.equal((await api.list({ viewerId: FRIEND, uid: '7' })).canRead, false);
  await rejects(api.post({ viewerId: FRIEND, uid: '7', body: 'hi' }), 403);
  const owner = await api.list({ viewerId: OWNER, uid: '7' });
  assert.equal(owner.comments.length, 1);
  assert.equal(owner.comments[0].canDelete, true);
  assert.equal(owner.canPost, false);
});

test('everyone lets signed-in players post and follows the public profile switch', async () => {
  const { api } = harness({ mode: 'everyone' });
  await api.post({ viewerId: STRANGER, uid: '7', body: 'hello' });
  assert.equal((await api.list({ viewerId: null, uid: '7' })).comments.length, 1);
  const closed = harness({ mode: 'everyone', publicProfile: false });
  assert.equal((await closed.api.list({ viewerId: null, uid: '7' })).canRead, false);
  assert.equal((await closed.api.list({ viewerId: FRIEND, uid: '7' })).canRead, true);
});

test('authors never expose platform ids', async () => {
  const { api } = harness({ mode: 'everyone' });
  await api.post({ viewerId: STRANGER, uid: '7', body: 'hello' });
  const [comment] = (await api.list({ viewerId: null, uid: '7' })).comments;
  assert.equal(comment.author.avatar, null);
  assert.ok(!JSON.stringify(comment).includes('7656119'));
  assert.equal(commentAvatar('https://avatars.steamstatic.com/abc_full.jpg'), 'https://avatars.steamstatic.com/abc_full.jpg');
  assert.equal(commentAvatar('https://example.com/76561198000000000.png'), null);
  assert.equal(commentAvatar('javascript:alert(1)'), null);
});

test('banned, muted, and blocked players cannot comment', async () => {
  const banned = harness({ mode: 'everyone', banned: [STRANGER] });
  await rejects(banned.api.post({ viewerId: STRANGER, uid: '7', body: 'hi' }), 403);
  const muted = harness({ mode: 'everyone' });
  await rejects(muted.api.post({ viewerId: 'muted', uid: '7', body: 'hi' }), 403);
  const blocked = harness({ mode: 'everyone', blocked: [STRANGER] });
  await rejects(blocked.api.post({ viewerId: STRANGER, uid: '7', body: 'hi' }), 403);
  assert.equal(blocked.comments.length, 0);
});

test('a block in either direction hides comments in everyone mode', async () => {
  const { api, comments } = harness({ mode: 'everyone', blocked: [STRANGER] });
  comments.push({ id: 1, profile_id: OWNER, author_id: FRIEND, body: 'public one', created_at: new Date() });
  const view = await api.list({ viewerId: STRANGER, uid: '7' });
  assert.equal(view.canRead, false);
  assert.deepEqual(view.comments, []);
  assert.equal((await api.list({ viewerId: null, uid: '7' })).comments.length, 1, 'signed-out readers still follow the public switch');
  await rejects(api.report({ viewerId: STRANGER, id: '1', category: 'spam', details: 'looking anyway' }), 404);
});

test('a banned owner keeps old comments but takes no new ones', async () => {
  const { api, comments } = harness({ mode: 'everyone', ownerBanned: true });
  comments.push({ id: 1, profile_id: OWNER, author_id: FRIEND, body: 'before the ban', created_at: new Date() });
  const view = await api.list({ viewerId: STRANGER, uid: '7' });
  assert.equal(view.canPost, false);
  assert.equal(view.comments.length, 1);
  await rejects(api.post({ viewerId: FRIEND, uid: '7', body: 'hello' }), 403);
  await rejects(api.post({ viewerId: OWNER, uid: '7', body: 'hello' }), 403);
  assert.equal(comments.length, 1);
});

test('the length limit is checked on the filtered text', async () => {
  const grows = harness({ mode: 'everyone', filter: body => body.replace(/:x:/g, 'xxxxxxxxxx') });
  await rejects(grows.api.post({ viewerId: STRANGER, uid: '7', body: ':x:'.repeat(100) }), 400);
  assert.equal(grows.comments.length, 0);
  const shrinks = harness({ mode: 'everyone', filter: body => body.replace(/\s+/g, ' ').trim() });
  const posted = await shrinks.api.post({ viewerId: STRANGER, uid: '7', body: `ok${' '.repeat(600)}fine` });
  assert.equal(posted.body, 'ok fine');
  await rejects(shrinks.api.post({ viewerId: STRANGER, uid: '7', body: 'y'.repeat(2001) }), 400);
});

test('existing spam guard and rate limits apply', async () => {
  const { api } = harness({ mode: 'everyone' });
  await rejects(api.post({ viewerId: STRANGER, uid: '7', body: 'visit https://spam.example' }), 400);
  await rejects(api.post({ viewerId: STRANGER, uid: '7', body: 'x'.repeat(501) }), 400);
  await api.post({ viewerId: STRANGER, uid: '7', body: 'same' });
  await rejects(api.post({ viewerId: STRANGER, uid: '7', body: 'same' }), 429);
  const fresh = harness({ mode: 'everyone' });
  for (const body of ['a', 'b', 'c']) await fresh.api.post({ viewerId: STRANGER, uid: '7', body });
  await rejects(fresh.api.post({ viewerId: STRANGER, uid: '7', body: 'd' }), 429);
});

test('owner deletes any comment, author deletes their own, others cannot', async () => {
  const { api, comments } = harness({ mode: 'everyone' });
  const first = await api.post({ viewerId: STRANGER, uid: '7', body: 'one' });
  const second = await api.post({ viewerId: FRIEND, uid: '7', body: 'two' });
  await rejects(api.remove({ viewerId: FRIEND, id: first.id }), 404);
  await api.remove({ viewerId: OWNER, id: first.id });
  await api.remove({ viewerId: FRIEND, id: second.id });
  assert.equal(comments.length, 0, 'text is removed, not hidden');
  const third = await api.post({ viewerId: FRIEND, uid: '7', body: 'three' });
  await api.remove({ viewerId: MOD, id: third.id });
  assert.equal(comments.length, 0);
});

test('reports go to the existing chat report queue', async () => {
  const { api, reports } = harness({ mode: 'everyone' });
  const posted = await api.post({ viewerId: STRANGER, uid: '7', body: 'rude words' });
  await rejects(api.report({ viewerId: STRANGER, id: posted.id, category: 'spam', details: 'my own one' }), 400);
  await rejects(api.report({ viewerId: OWNER, id: posted.id, category: 'nope', details: 'bad bad bad' }), 400);
  await api.report({ viewerId: OWNER, id: posted.id, category: 'harassment', details: 'this is rude' });
  assert.deepEqual(reports[0], [OWNER, STRANGER, 'harassment', 'this is rude', 'rude words', 1]);
  await rejects(api.report({ viewerId: OWNER, id: posted.id, category: 'harassment', details: 'this is rude' }), 409);
  const second = await api.post({ viewerId: STRANGER, uid: '7', body: 'more rude words' });
  await api.report({ viewerId: OWNER, id: second.id, category: 'harassment', details: 'again rude' });
  assert.equal(reports.length, 2, 'a second comment by the same author can be reported');
});

test('status reports whether the held migration has run', async () => {
  assert.equal(await harness().api.enabled(), true);
  assert.equal(await harness({ tableMissing: true }).api.enabled(), false);
});

test('a missing table answers 503 instead of crashing', async () => {
  const { api } = harness({ mode: 'everyone', tableMissing: true });
  await rejects(api.list({ viewerId: OWNER, uid: '7' }), 503);
  await rejects(api.post({ viewerId: STRANGER, uid: '7', body: 'hi' }), 503);
});

test('server wiring keeps comments out of Atlantis and in the deletion path', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /if \(process\.env\.PRODUCT_PROFILE !== 'atlantis'\) \{\s+createProfileComments\(/);
  assert.match(server, /\['profile_comments', 'profile_id'\],\s+\['profile_comments', 'author_id'\]/);
  assert.match(server, /raw, 'profileComments'\)\) settings\.profileComments = \['off', 'friends', 'everyone'\]/);
  const boot = fs.readFileSync(path.join(__dirname, 'schema-bootstrap.js'), 'utf8');
  const safety = fs.readFileSync(path.join(__dirname, 'chat-safety.js'), 'utf8');
  assert.match(safety, /ON CONFLICT \(reporter_id,target_id\) WHERE channel <> 'profile' DO NOTHING/);
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase/migrations/20261101140000_profile_comments.sql'), 'utf8');
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/mi, 'the runner owns the transaction');
  assert.match(sql, /psql -1/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS chat_user_reports_profile_comment ON chat_user_reports\(profile_comment_id\)/);
  assert.match(sql, /chat_user_reports_chat_once\s+ON chat_user_reports\(reporter_id, target_id\) WHERE channel <> 'profile'/);
  assert.match(sql, /chat_user_reports_profile_once\s+ON chat_user_reports\(reporter_id, profile_comment_id\) WHERE channel = 'profile'/);
  const page = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(page, /id="profileCommentsRow" hidden/);
  assert.match(page, /profileCommentsOn && Number\(profilePlayer\.uid\) \? \[\['comments','Comments'\]\]/);
  const held = boot.slice(boot.indexOf('const HELD_MIGRATIONS'));
  assert.ok(held.slice(0, held.indexOf(']);')).includes('20261101140000_profile_comments.sql'));
});
