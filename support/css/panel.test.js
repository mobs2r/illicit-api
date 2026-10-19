'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
const start = html.indexOf('    function lockedLaunchGameCopy(');
const end = html.indexOf('    let lockedLaunchActiveSession');

test('classic locked launch panels explain server opt-in and leave CS2 on share codes', () => {
  const context = vm.createContext({
    canViewAdultContent: () => true,
    currentUser: { steamId: '76561197960290419' },
    escapeHtml: value => String(value)
  });
  vm.runInContext(html.slice(start, end), context);
  const css = context.lockedLaunchPanelHtml('css', { lockedLaunch: true });
  assert.match(css, /Opt In To Server/);
  assert.match(css, /Register Server/);
  assert.match(css, /may change the linked Chaster lock/);
  assert.match(css, /does not parse demos/);
  assert.doesNotMatch(css, /omerta\.chat|bridge token \$\{|lock id/i);
  const cs16 = context.lockedLaunchPanelHtml('cs16', { lockedLaunch: true });
  assert.match(cs16, /easy_http/);
  assert.match(cs16, /id="classicCsPreset"/);
  const cs2 = context.lockedLaunchPanelHtml('cs2', { lockedLaunch: true });
  assert.match(cs2, /CS2 Demo Share Code/);
  assert.doesNotMatch(cs2, /classicCsServerId|Opt In To Server/);
  assert.equal(context.lockedLaunchPanelHtml('css', { lockedLaunch: false }), '');
  context.canViewAdultContent = () => false;
  assert.equal(context.lockedLaunchPanelHtml('css', { lockedLaunch: true }), '');
});
