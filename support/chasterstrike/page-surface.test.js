'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { configuredBots, lockPills, statusBadge } = require('./experience-ui');
const { publicMainSession } = require('./extension');

test('bot cards keep only a safe configured flag and drop secrets', () => {
  const session = { session: { lock: { _id: 'lock', user: { _id: 'wearer' } } }, role: 'wearer', userId: 'wearer' };
  const shown = publicMainSession(session, [], { notifications: { bot: { configured: true, online: true, friends: ['secret-friend'], token: 'steam-secret' } } });
  assert.equal(shown.notifications.bot.configured, true);
  assert.equal(JSON.stringify(shown).includes('secret'), false);
  const absent = publicMainSession(session, [], { notifications: { bot: { online: true, refreshToken: 'nope' } } });
  assert.equal(absent.notifications.bot.configured, false);
  assert.equal(JSON.stringify(absent).includes('nope'), false);
});

test('unconfigured bots disappear and configured bots stay', () => {
  assert.deepEqual(configuredBots({
    bot: { configured: false, online: true, token: 'steam-secret' },
    xBot: { configured: false, accessToken: 'x-secret' },
    discordBot: { configured: true, token: 'discord-secret' },
    omertaBot: { configured: false, token: 'omb_secret' }
  }), ['discord']);
  assert.deepEqual(configuredBots({
    bot: { configured: true },
    xBot: { configured: 'yes' },
    discordBot: { configured: 1 },
    omertaBot: { configured: true }
  }), ['steam', 'omerta']);
  assert.deepEqual(configuredBots(null), []);
  assert.deepEqual(configuredBots({}), []);
  const main = fs.readFileSync(path.join(__dirname, 'extension-main.js'), 'utf8');
  assert.match(main, /StrikeExperience\.configuredBots\(n\)/);
  assert.match(main, /aria-label="Steam bot"/);
  assert.match(main, /aria-label="X bot"/);
  assert.match(main, /aria-label="Discord bot"/);
  assert.match(main, /aria-label="Omerta bot"/);
  assert.doesNotMatch(main, /omerta\.chat|atlantis/i);
});

test('self-lock and test-lock pills follow Chaster lock signals and carry icons', () => {
  const wearer = {
    role: 'wearer', userId: 'wearer',
    session: { lock: { _id: 'lock', user: { _id: 'wearer' }, keyholder: null } },
    lockForUser: { isTestLock: true, user: { username: 'Wearer' } }
  };
  const selfTest = publicMainSession(wearer);
  assert.equal(selfTest.selfLock, true);
  assert.equal(selfTest.lock.isTestLock, true);
  const both = lockPills(selfTest);
  assert.match(both, /Self-Lock/);
  assert.match(both, /Test Lock/);
  assert.match(both, /aria-label="Self-lock\. You hold this lock yourself\."/);
  assert.match(both, /aria-label="Test lock"/);
  assert.equal((both.match(/<svg /g) || []).length, 2);
  assert.match(both, /class="[^"]*self-lock/);
  assert.match(both, /class="[^"]*test-lock/);

  const held = publicMainSession({
    ...wearer,
    session: { lock: { _id: 'lock', user: { _id: 'wearer' }, keyholder: { _id: 'holder' } } },
    lockForUser: { isTestLock: false, user: { username: 'Wearer' }, keyholder: { username: 'Holder' } }
  });
  assert.equal(held.selfLock, false);
  assert.equal(lockPills(held), '');

  const keyholder = publicMainSession({ ...wearer, role: 'keyholder', userId: 'holder' });
  assert.equal(keyholder.selfLock, false);
  assert.doesNotMatch(lockPills(keyholder), /Self-Lock/);

  assert.equal(lockPills({ selfLock: 'true', lock: { isTestLock: 'true' } }), '');
  assert.equal(lockPills({ selfLock: 1, lock: { isTestLock: 1 } }), '');
  assert.match(lockPills({ selfLock: true, lock: { isTestLock: null } }), /Self-Lock/);
  assert.doesNotMatch(lockPills({ selfLock: true, lock: { isTestLock: null } }), /Test Lock/);
  const main = fs.readFileSync(path.join(__dirname, 'extension-main.js'), 'utf8');
  assert.match(main, /StrikeExperience\.lockPills\(data\)/);
  assert.match(main, /StrikeExperience\.statusBadge\(data\)/);
});

test('the attention pill is the only status badge that uses an icon', () => {
  const attention = statusBadge({ auth: { signedIn: true }, readiness: { matchHistoryConfigured: true, matchHistoryConnected: false } });
  assert.match(attention, /Attention/);
  assert.match(attention, /aria-label="Attention"/);
  assert.match(attention, /<svg /);
  assert.doesNotMatch(attention, /status-dot/);
  const setup = statusBadge({ auth: { signedIn: true }, readiness: { matchHistoryConfigured: false, matchHistoryConnected: false } });
  assert.match(setup, />Setup</);
  assert.match(setup, /status-dot/);
  assert.doesNotMatch(setup, /<svg /);
  const online = statusBadge({ auth: { signedIn: true }, readiness: { matchHistoryConnected: true, resolverOnline: true, automationEnabled: true } });
  assert.match(online, /Online/);
  assert.match(online, /badge ready/);
  assert.doesNotMatch(online, /<svg /);
});

test('the footer is a plain link row on every Chaster-Strike page', () => {
  for (const file of ['extension-main.html', 'extension-config.html']) {
    const page = fs.readFileSync(path.join(__dirname, file), 'utf8');
    const footer = page.slice(page.indexOf('<footer'), page.indexOf('</footer>'));
    assert.equal((footer.match(/omerta\.chat/g) || []).length, 1, file);
    assert.match(footer, /class="footer-brands[ "]/);
    assert.doesNotMatch(footer, /atlantis/i);
    assert.doesNotMatch(footer, /18\+ only|Built with|footer-age|footer-credit|footer-omerta|chaster\.app\/user\/mobs2r/);
    assert.doesNotMatch(footer, /[→↗›]/);
    const nav = footer.match(/<nav class="illicit-links"[\s\S]*?<\/nav>/)[0];
    assert.equal((nav.match(/<a /g) || []).length, 3, file);
    assert.match(nav, />Platform<\/a>/);
    assert.match(nav, /href="https:\/\/omerta\.chat\/"[^>]*>Omerta Chat<\/a>/);
    assert.match(nav, />Chaster<\/a>/);
    assert.doesNotMatch(nav, /<a [^>]*class=/);
  }
  const css = fs.readFileSync(path.join(__dirname, 'extension.css'), 'utf8');
  assert.doesNotMatch(css, /\.footer-omerta\b/);
  assert.match(css, /\.main-extension \.site-footer, \.config-extension \.site-footer \{[^}]*border-top:\s*1px solid/);
});
