'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { emptyStats } = require('./logs-tf');
const { buildPlan, demoOverlapsSession, instantInSession, normalizeRules, rulesAreTighter } = require('./rules');

function stats(source = 'logs_tf') {
  return emptyStats(source);
}

function labels(plan) {
  return plan.lines.map(line => line.label).join('\n');
}

test('every class rule and the shared match rules produce a line', () => {
  const row = stats();
  row.kills = 1;
  row.deaths = 1;
  row.assists = 1;
  row.dominations = 1;
  row.revenges = 1;
  row.airshots = 2;
  row.caps = 2;
  row.uberDrops = 1;
  row.ubers = 1;
  row.heals = 100;
  row.headshots = 1;
  row.backstabs = 1;
  row.buildingsLost = 1;
  row.buildingsDestroyed = 2;
  row.weaponDeaths = { backstab: 1, headshot: 1, scattergun: 1 };
  row.chat = ['gg now', 'nope', 'axb'];
  row.classes.soldier.seconds = 120;
  row.classes.soldier.damage = 100;
  row.classes.demoman.seconds = 30;
  row.classes.pyro.seconds = 120;
  row.classes.pyro.damage = 100;
  row.classes.heavy.seconds = 120;
  row.classes.heavy.damage = 100;
  row.classes.scout.seconds = 60;
  row.classes.medic.seconds = 120;
  row.classes.sniper.seconds = 180;
  row.classes.spy.seconds = 60;
  row.classes.engineer.seconds = 60;
  const rules = normalizeRules({
    chat: { phrases: ['gg', '.*', 'a.b'] },
    classes: { pyro: { locked: true }, sniper: { maxSeconds: 60 } },
    weaponDeaths: { backstab: 180, headshot: 60, scattergun: 30 }
  });
  assert.equal(rules.uploadReliefRequiresApproval, true);
  assert.equal(rules.chat.phrases.includes('.*'), false);
  assert.equal(rules.chat.phrases.includes('a.b'), true);
  const plan = buildPlan(row, rules);
  const text = labels(plan);
  assert.match(text, /MATCH · 1 deaths/);
  assert.match(text, /SOLDIER\/DEMO · 2 airshots/);
  assert.match(text, /SCOUT · 2 caps/);
  assert.match(text, /MEDIC · 1 uber drops/);
  assert.match(text, /MEDIC · heals\/min/);
  assert.match(text, /SNIPER · 1 headshots/);
  assert.match(text, /SNIPER · 2 min over class limit/);
  assert.match(text, /SPY · 1 backstabs/);
  assert.match(text, /SPY · died to backstab/);
  assert.match(text, /SOLDIER · damage\/min/);
  assert.match(text, /PYRO · damage\/min/);
  assert.match(text, /PYRO · locked class/);
  assert.match(text, /HEAVY · damage\/min/);
  assert.match(text, /ENGINEER · 1 buildings lost/);
  assert.match(text, /ENGINEER · 2 buildings destroyed/);
  assert.match(text, /WEAPON · 1 deaths to headshot/);
  assert.match(text, /WEAPON · 1 deaths to scattergun/);
  assert.doesNotMatch(text, /deaths to backstab/);
  assert.match(text, /CHAT · 1 message/);
  assert.equal(plan.lines.filter(line => line.label.startsWith('CHAT')).length, 1);
});

test('tightening keeps every penalty and never adds relief', () => {
  const current = normalizeRules();
  assert.equal(rulesAreTighter(current, current), true);
  assert.equal(rulesAreTighter({ deathSeconds: 120, killSeconds: -10 }, current), true);
  assert.equal(rulesAreTighter({ deathSeconds: 30 }, current), false);
  assert.equal(rulesAreTighter({ killSeconds: -40 }, current), false);
  assert.equal(rulesAreTighter({ communityRewardsAutoApply: false, demoAutoApply: false }, current), true);
  assert.equal(rulesAreTighter({ penaltiesAutoApply: false }, current), false);
  assert.equal(rulesAreTighter({ matchRewardCapSeconds: 1000 }, current), true);
  assert.equal(rulesAreTighter({ matchPenaltyCapSeconds: 1000 }, current), false);
  assert.equal(rulesAreTighter({ classes: { scout: { maxSeconds: 600, locked: true } } }, current), true);
  assert.equal(rulesAreTighter({ classes: { scout: { maxSeconds: null } }, chat: { phrases: [] } }, { ...current, classes: { ...current.classes, scout: { ...current.classes.scout, maxSeconds: 600 } }, chat: { ...current.chat, phrases: ['gg'] } }), false);
  assert.equal(rulesAreTighter({ classes: { scout: { capSeconds: -20 } } }, current), true);
  assert.equal(rulesAreTighter({ classes: { scout: { capSeconds: -90 } } }, current), false);
  assert.equal(rulesAreTighter({ demoAutoApply: true }, current), false);
  assert.equal(rulesAreTighter({ deathSeconds: 30, penaltiesAutoApply: true }, current), false);
});

test('disposition follows the source and a missing lock stores a skipped judgement', () => {
  const penalty = stats('logs_tf');
  penalty.deaths = 1;
  const logs = buildPlan(penalty, {});
  assert.equal(logs.status, 'pending');
  assert.equal(logs.autoApply, true);

  const uploadReward = stats('upload');
  uploadReward.kills = 2;
  const upload = buildPlan(uploadReward, { uploadReliefRequiresApproval: false });
  assert.equal(upload.status, 'awaiting_approval');
  assert.equal(upload.needsApproval, true);
  assert.equal(upload.autoActions.length, 0);

  const uploadPenalty = buildPlan({ ...stats('upload'), deaths: 1 }, {});
  assert.equal(uploadPenalty.status, 'awaiting_approval');
  const uploadPenaltyOn = buildPlan({ ...stats('upload'), deaths: 1 }, { uploadPenaltiesAutoApply: true });
  assert.equal(uploadPenaltyOn.status, 'pending');

  const demo = buildPlan({ ...stats('demos_tf'), deaths: 1 }, {});
  assert.equal(demo.status, 'awaiting_approval');
  const demoOn = buildPlan({ ...stats('demos_tf'), kills: 1 }, { demoAutoApply: true });
  assert.equal(demoOn.status, 'awaiting_approval');
  const demoVerified = buildPlan({ ...stats('demos_tf'), kills: 1 }, { demoAutoApply: true }, { verified: true });
  assert.equal(demoVerified.status, 'awaiting_approval');
  const demoSelf = buildPlan({ ...stats('demos_tf'), kills: 1 }, { demoAutoApply: true }, { verified: true, selfLock: true });
  assert.equal(demoSelf.status, 'pending');

  const bridge = buildPlan({ ...stats('bridge'), kills: 1 }, {});
  assert.equal(bridge.status, 'awaiting_approval');
  assert.equal(bridge.actions[0].name, 'remove_time');
  assert.equal(bridge.autoActions.length, 0);
  const logsReward = buildPlan({ ...stats('logs_tf'), kills: 1 }, { communityRewardsAutoApply: true });
  assert.equal(logsReward.status, 'awaiting_approval');
  const verifiedReward = buildPlan({ ...stats('bridge'), kills: 1 }, {}, { verified: true });
  assert.equal(verifiedReward.status, 'awaiting_approval');
  assert.equal(verifiedReward.autoActions.length, 0);
  const verifiedSelf = buildPlan({ ...stats('bridge'), kills: 1 }, {}, { verified: true, selfLock: true });
  assert.equal(verifiedSelf.status, 'pending');
  assert.equal(verifiedSelf.autoActions[0].name, 'remove_time');
  const verifiedPenalty = buildPlan({ ...stats('logs_tf'), deaths: 1 }, {}, { verified: false });
  assert.equal(verifiedPenalty.status, 'pending');
  assert.equal(verifiedPenalty.autoActions[0].name, 'add_time');

  const huge = stats();
  huge.deaths = 100;
  const capped = buildPlan(huge, {});
  assert.equal(capped.netSeconds, 7200);
  assert.match(labels(capped), /cap adjustment/);

  const quiet = buildPlan(stats(), {});
  assert.equal(quiet.status, 'skipped');
  assert.equal(quiet.netSeconds, 0);
});

test('session windows trust logs.tf dates and only overlapping demo uploads', () => {
  const now = Date.parse('2026-10-17T18:00:00Z');
  const session = { started_at: '2026-10-17T17:00:00Z', ends_at: '2026-10-17T19:00:00Z' };
  assert.equal(instantInSession(Math.floor(now / 1000), session, now), true);
  assert.equal(instantInSession(Math.floor(Date.parse('2026-10-17T12:00:00Z') / 1000), session, now), false);
  const upload = Math.floor(Date.parse('2026-10-17T18:30:00Z') / 1000);
  assert.equal(demoOverlapsSession(upload, 1200, session, now), true);
  assert.equal(demoOverlapsSession(Math.floor(Date.parse('2026-10-17T12:00:00Z') / 1000), 60, session, now), false);
  assert.throws(() => normalizeRules({ deathSeconds: 99999 }), /time rule/);
});
