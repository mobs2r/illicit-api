'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, 'extension-main.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, 'extension.css'), 'utf8');

test('Steam setup exposes safe, icon-only paste controls for both credentials', () => {
  assert.match(source, /data-clipboard-paste="\$\{field\}"/);
  assert.match(source, /navigator\.clipboard\?\.readText/);
  assert.match(source, /Clipboard blocked\. Paste with Ctrl\+V\./);
  assert.match(source, /field\.dispatchEvent\(new Event\('input'/);
  assert.match(source, /name="gameAuthCode"[\s\S]*data-clipboard-paste/);
  assert.match(source, /name="latestShareCode"[\s\S]*data-clipboard-paste/);
  assert.match(css, /\.input-with-action \.clipboard-button/);
});

test('paste errors never expose clipboard contents in status text', () => {
  const handler = source.slice(source.indexOf("for(const button of app.querySelectorAll('[data-clipboard-paste]')"), source.indexOf("document.getElementById('settingsForm')?.addEventListener", source.indexOf("for(const button of app.querySelectorAll('[data-clipboard-paste]')")));
  assert.doesNotMatch(handler, /status\.textContent\s*=\s*value/);
  assert.match(handler, /value\.trim\(\)/);
});
