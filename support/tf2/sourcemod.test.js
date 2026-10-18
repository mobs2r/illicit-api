'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('the SourceMod plugin opts in before HTTP and never formats another player', () => {
  const source = fs.readFileSync(path.join(__dirname, 'sourcemod/scripting/illicit_peen_fortress.sp'), 'utf8');
  const report = source.slice(source.indexOf('void QueueReport'), source.indexOf('void PumpQueue'));
  assert.match(report, /if \(!IsOptedIn\(client\)\)/);
  assert.doesNotMatch(report, /SteamWorks_CreateHTTPRequest/);
  assert.match(report, /opted-in subject's SteamID/);
  assert.doesNotMatch(report, /attackerSteam|victimSteam|otherSteam/);
  assert.ok(source.indexOf('IsOptedIn(client)') < source.indexOf('SteamWorks_CreateHTTPRequest'));
  assert.match(source, /SetFailState/);
  assert.match(source, /GetExtensionFileStatus\("SteamWorks\.ext"\)/);
  assert.match(source, /sessions < 1/);
  assert.match(source, /x-garrys-lock-token/);
  assert.match(source, /\/api\/locked-launch\/bridge\//);
  assert.match(source, /customkill == 2/);
  assert.match(source, /customkill == 1/);
  assert.match(source, /QUEUE_LIMIT 32/);
  const cfg = fs.readFileSync(path.join(__dirname, 'sourcemod/configs/illicit_peen_fortress.example.cfg'), 'utf8');
  assert.match(cfg, /STEAMID64/);
  assert.match(cfg, /BRIDGE_TOKEN/);
  assert.doesNotMatch(cfg, /7656119\d{10}/);
});
