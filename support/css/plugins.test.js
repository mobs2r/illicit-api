'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../integrations/counter_strike');
const sourceMod = fs.readFileSync(path.join(root, 'sourcemod/scripting/illicit_locked_launch.sp'), 'utf8');
const amxx = fs.readFileSync(path.join(root, 'amxmodx/scripting/illicit_locked_launch.sma'), 'utf8');
const economy = fs.readFileSync(path.join(root, 'sourcemod/scripting/illicit_economy.sp'), 'utf8');

test('classic plugins send the bridge token in headers and only for matched ids', () => {
  for (const source of [sourceMod, amxx]) {
    assert.match(source, /X-Locked-Launch-Token/);
    assert.match(source, /Authorization/);
    assert.match(source, /Bearer/);
    assert.match(source, /\/api\/locked-launch\/bridge\/classic\/roster/);
    assert.match(source, /\/api\/locked-launch\/bridge\/classic\/events/);
    assert.doesNotMatch(source, /\?token=|req\.query|allowQuery/);
  }
  assert.match(sourceMod, /\\"\%s\\"/);
  assert.match(amxx, /\^"%s\^"/);
  assert.match(sourceMod, /HookEventEx\("round_mvp"/);
  assert.match(sourceMod, /team == 2/);
  assert.match(amxx, /illicit_locked_launch_mvp/);
  assert.match(amxx, /easy_http/);
  assert.match(amxx, /team == 1/);
  assert.doesNotMatch(amxx, /#include\s*<reapi>/i);
  assert.match(economy, /illicit_api_key/);
  assert.doesNotMatch(economy, /locked-launch/);
});
