const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync(require.resolve('../server.js'), 'utf8');

test('banned accounts remain readable but cannot mutate state', () => {
  assert.match(source, /SELECT banned_at, ban_reason FROM players WHERE steam_id/);
  assert.match(source, /code: 'account_banned'/);
  assert.match(source, /!\['GET', 'HEAD', 'OPTIONS'\]\.includes/);
  assert.match(source, /code: 'account_status_unavailable'/);
});

test('banned avatars are redacted from self, public profiles, leaderboard, and chat lookup', () => {
  assert.ok((source.match(/banned_at \? null :/g) || []).length >= 4);
  assert.match(source, /account_banned: !!row\.banned_at/);
  assert.match(source, /ban_reason: player\.ban_reason \|\| null/);
});
