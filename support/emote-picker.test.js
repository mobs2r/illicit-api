'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

// Exercise the actual inline helpers without booting the app or its network clients.
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function inlineFunction(name) {
  const start = html.indexOf(`    function ${name}(`);
  assert.notEqual(start, -1, `Missing inline function ${name}`);
  const end = html.indexOf('\n    function ', start + 1);
  return vm.runInNewContext(`${html.slice(start, end)}; ${name}`);
}

const filter = inlineFunction('filterCommunityChatEmotes');
const insert = inlineFunction('chatEmoteInsertion');

test('search reaches emotes beyond the old 2,500-item cutoff', () => {
  const emotes = Array.from({ length: 3600 }, (_, i) => ({ name: `icon_${i}`, provider: 'steam', code: `:icon_${i}:` }));
  assert.equal(filter(emotes).length, 3600);
  assert.equal(filter(emotes, ':icon_3500:')[0].name, 'icon_3500');
});

test('search combines terms, names, codes, and provider filters', () => {
  const emotes = [
    { name: 'blue_crab', displayName: 'Blue Crab', code: ':crab:', provider: 'steam' },
    { name: 'blue_crab', displayName: 'Blue Crab', code: ':streamcrab:', provider: 'twitch' }
  ];
  assert.equal(filter(emotes, '  CRAB   blue ', 'steam').length, 1);
  assert.equal(filter(emotes, 'steam crab')[0].code, ':crab:');
  assert.equal(filter(emotes, 'missing').length, 0);
});

test('inserts at the caret and preserves text after it', () => {
  const result = insert('hello friend', ':crab:', 5, 5);
  assert.equal(result.value, 'hello :crab: friend');
  assert.equal(result.cursor, 12);
});

test('replaces only the selected text', () => {
  const result = insert('hello friend!', ':crab:', 6, 12);
  assert.equal(result.value, 'hello :crab: !');
  assert.equal(result.cursor, 13);
});

test('adds spacing without duplicating existing whitespace', () => {
  assert.equal(insert('hi ', ':crab:', 3, 3).value, 'hi :crab: ');
  assert.equal(insert(' there', ':crab:', 0, 0).value, ':crab: there');
});

test('allows an exact-fit emote and rejects overflow without clipping it', () => {
  const prefix = 'x'.repeat(293);
  const result = insert(prefix, ':crab:', prefix.length, prefix.length);
  assert.equal(result.value.length, 300);
  assert.ok(result.value.endsWith(':crab:'));
  assert.equal(insert(prefix + 'x', ':crab:', 294, 294), null);
});

test('selection can free enough room in a full draft', () => {
  const result = insert('x'.repeat(300), ':crab:', 0, 8);
  assert.equal(result.value.length, 299);
  assert.ok(result.value.startsWith(':crab: '));
});
