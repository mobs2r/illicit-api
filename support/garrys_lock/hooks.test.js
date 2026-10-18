'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = __dirname;

function luaFiles(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) luaFiles(full, found);
    else if (entry.name.endsWith('.lua')) found.push(full);
  }
  return found;
}

function isWord(source, at, word) {
  if (!source.startsWith(word, at)) return false;
  const before = at > 0 ? source[at - 1] : ' ';
  const after = source[at + word.length] || ' ';
  return !/[\w]/.test(before) && !/[\w]/.test(after);
}

function hookReturns(source) {
  const problems = [];
  let cursor = 0;
  while (cursor < source.length) {
    const at = source.indexOf('hook.Add', cursor);
    if (at < 0) break;
    const fn = source.indexOf('function', at);
    if (fn < 0) break;
    let pos = source.indexOf(')', fn);
    if (pos < 0) break;
    pos += 1;
    const stack = ['fn'];
    let expectDo = false;
    while (pos < source.length && stack.length) {
      const char = source[pos];
      if (source.startsWith('--[[', pos)) {
        const end = source.indexOf(']]', pos + 4);
        pos = end < 0 ? source.length : end + 2;
        continue;
      }
      if (source.startsWith('--', pos)) {
        const end = source.indexOf('\n', pos);
        pos = end < 0 ? source.length : end + 1;
        continue;
      }
      if (char === '"' || char === "'") {
        pos += 1;
        while (pos < source.length && source[pos] !== char) {
          pos += source[pos] === '\\' ? 2 : 1;
        }
        pos += 1;
        continue;
      }
      const words = ['function', 'elseif', 'while', 'repeat', 'until', 'return', 'else', 'end', 'for', 'if', 'do'];
      const word = words.find(item => isWord(source, pos, item));
      if (!word) {
        pos += 1;
        continue;
      }
      if (word === 'function') {
        stack.push('fn');
        expectDo = false;
      } else if (word === 'if' || word === 'while' || word === 'for') {
        stack.push(word);
        expectDo = word !== 'if';
      } else if (word === 'repeat') {
        stack.push('repeat');
        expectDo = false;
      } else if (word === 'do') {
        if (expectDo) expectDo = false;
        else stack.push('do');
      } else if (word === 'until') {
        if (stack.at(-1) === 'repeat') stack.pop();
        expectDo = false;
      } else if (word === 'return') {
        if (stack.filter(item => item === 'fn').length === 1) {
          const line = source.slice(0, pos).split('\n').length;
          problems.push(line);
        }
        expectDo = false;
      } else if (word === 'end') {
        stack.pop();
        expectDo = false;
      }
      pos += word.length;
    }
    cursor = Math.max(pos, at + 'hook.Add'.length);
  }
  return problems;
}

test('adapter hooks never return, including bare returns that would stop later gamemode hooks', () => {
  const failures = [];
  for (const file of luaFiles(path.join(root, 'lua'))) {
    const lines = hookReturns(fs.readFileSync(file, 'utf8'));
    if (lines.length) failures.push(`${path.relative(root, file)}:${lines.join(',')}`);
  }
  assert.deepEqual(failures, []);
});
