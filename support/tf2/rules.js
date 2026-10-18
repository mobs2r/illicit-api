'use strict';

const CLASSES = Object.freeze(['scout', 'soldier', 'pyro', 'demoman', 'heavy', 'engineer', 'medic', 'sniper', 'spy']);

const DEFAULT_CLASS = Object.freeze({
  airshotSeconds: 0,
  capSeconds: 0,
  damagePerMinBelow: 0,
  damagePerMinPenalty: 0,
  healsPerMinBelow: 0,
  healsPerMinPenalty: 0,
  uberDropSeconds: 0,
  uberSeconds: 0,
  headshotSeconds: 0,
  backstabSeconds: 0,
  diedToBackstabSeconds: 0,
  buildingDestroyedPenalty: 0,
  buildingKillReward: 0,
  maxSeconds: null,
  overLimitPenalty: 120,
  locked: false
});

function classDefaults(name) {
  const row = { ...DEFAULT_CLASS };
  if (name === 'scout') row.capSeconds = -75;
  if (name === 'soldier' || name === 'demoman') {
    row.airshotSeconds = -45;
    row.damagePerMinBelow = 300;
    row.damagePerMinPenalty = 180;
  }
  if (name === 'pyro') {
    row.damagePerMinBelow = 250;
    row.damagePerMinPenalty = 180;
  }
  if (name === 'heavy') {
    row.damagePerMinBelow = 350;
    row.damagePerMinPenalty = 180;
  }
  if (name === 'engineer') {
    row.buildingDestroyedPenalty = 90;
    row.buildingKillReward = -30;
  }
  if (name === 'medic') {
    row.uberDropSeconds = 240;
    row.healsPerMinBelow = 400;
    row.healsPerMinPenalty = 180;
    row.uberSeconds = -45;
  }
  if (name === 'sniper') row.headshotSeconds = -40;
  if (name === 'spy') {
    row.backstabSeconds = -50;
    row.diedToBackstabSeconds = 150;
  }
  return row;
}

const DEFAULT_RULES = Object.freeze({
  penaltiesAutoApply: true,
  uploadPenaltiesAutoApply: false,
  communityRewardsAutoApply: true,
  demoAutoApply: false,
  uploadReliefRequiresApproval: true,
  matchPenaltyCapSeconds: 7200,
  matchRewardCapSeconds: 3600,
  deathSeconds: 90,
  killSeconds: -30,
  assistSeconds: -10,
  dominationSeconds: -60,
  revengeSeconds: -90,
  lockedClassPenalty: 600,
  chat: Object.freeze({ enabled: true, penaltySeconds: 300, phrases: [] }),
  weaponDeaths: Object.freeze({ backstab: 180, headshot: 60 }),
  classes: Object.freeze(Object.fromEntries(CLASSES.map(name => [name, Object.freeze(classDefaults(name))])))
});

function booleanOf(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error('A TF2 rule flag must be true or false.');
  return value;
}

function secondsOf(value, fallback, min = -3600, max = 7200) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error('A TF2 time rule is outside its allowed range.');
  return number;
}

function optionalSeconds(value, fallback) {
  if (value === undefined) return fallback;
  if (value === null) return null;
  return secondsOf(value, fallback, 60, 86400);
}

function normalizePhrase(value) {
  const text = String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().toLowerCase().slice(0, 40);
  if (text.length < 2 || !/[a-z0-9]/.test(text)) return null;
  return text;
}

function normalizeClass(name, value = {}) {
  const base = classDefaults(name);
  const source = value && typeof value === 'object' ? value : {};
  return {
    airshotSeconds: secondsOf(source.airshotSeconds, base.airshotSeconds),
    capSeconds: secondsOf(source.capSeconds, base.capSeconds),
    damagePerMinBelow: secondsOf(source.damagePerMinBelow, base.damagePerMinBelow, 0, 5000),
    damagePerMinPenalty: secondsOf(source.damagePerMinPenalty, base.damagePerMinPenalty, 0, 3600),
    healsPerMinBelow: secondsOf(source.healsPerMinBelow, base.healsPerMinBelow, 0, 10000),
    healsPerMinPenalty: secondsOf(source.healsPerMinPenalty, base.healsPerMinPenalty, 0, 3600),
    uberDropSeconds: secondsOf(source.uberDropSeconds, base.uberDropSeconds, 0, 7200),
    uberSeconds: secondsOf(source.uberSeconds, base.uberSeconds),
    headshotSeconds: secondsOf(source.headshotSeconds, base.headshotSeconds),
    backstabSeconds: secondsOf(source.backstabSeconds, base.backstabSeconds),
    diedToBackstabSeconds: secondsOf(source.diedToBackstabSeconds, base.diedToBackstabSeconds, 0, 7200),
    buildingDestroyedPenalty: secondsOf(source.buildingDestroyedPenalty, base.buildingDestroyedPenalty, 0, 3600),
    buildingKillReward: secondsOf(source.buildingKillReward, base.buildingKillReward),
    maxSeconds: optionalSeconds(source.maxSeconds, base.maxSeconds),
    overLimitPenalty: secondsOf(source.overLimitPenalty, base.overLimitPenalty, 0, 3600),
    locked: booleanOf(source.locked, base.locked)
  };
}

function normalizeRules(value = {}) {
  const source = value && typeof value === 'object' ? value : {};
  const classes = {};
  for (const name of CLASSES) classes[name] = normalizeClass(name, source.classes?.[name]);
  const phrases = [];
  const seen = new Set();
  for (const phrase of Array.isArray(source.chat?.phrases) ? source.chat.phrases : []) {
    const clean = normalizePhrase(phrase);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    phrases.push(clean);
    if (phrases.length === 20) break;
  }
  const weaponDeaths = {};
  const weapons = source.weaponDeaths && typeof source.weaponDeaths === 'object' ? source.weaponDeaths : DEFAULT_RULES.weaponDeaths;
  for (const [name, seconds] of Object.entries(weapons)) {
    const key = String(name || '').trim().toLowerCase().replace(/[^a-z0-9_:-]/g, '').slice(0, 80);
    if (!key) continue;
    weaponDeaths[key] = secondsOf(seconds, 0, 0, 3600);
    if (Object.keys(weaponDeaths).length === 40) break;
  }
  return {
    penaltiesAutoApply: booleanOf(source.penaltiesAutoApply, DEFAULT_RULES.penaltiesAutoApply),
    uploadPenaltiesAutoApply: booleanOf(source.uploadPenaltiesAutoApply, DEFAULT_RULES.uploadPenaltiesAutoApply),
    communityRewardsAutoApply: booleanOf(source.communityRewardsAutoApply, DEFAULT_RULES.communityRewardsAutoApply),
    demoAutoApply: booleanOf(source.demoAutoApply, DEFAULT_RULES.demoAutoApply),
    uploadReliefRequiresApproval: true,
    matchPenaltyCapSeconds: secondsOf(source.matchPenaltyCapSeconds, DEFAULT_RULES.matchPenaltyCapSeconds, 0, 86400),
    matchRewardCapSeconds: secondsOf(source.matchRewardCapSeconds, DEFAULT_RULES.matchRewardCapSeconds, 0, 86400),
    deathSeconds: secondsOf(source.deathSeconds, DEFAULT_RULES.deathSeconds, 0, 3600),
    killSeconds: secondsOf(source.killSeconds, DEFAULT_RULES.killSeconds),
    assistSeconds: secondsOf(source.assistSeconds, DEFAULT_RULES.assistSeconds),
    dominationSeconds: secondsOf(source.dominationSeconds, DEFAULT_RULES.dominationSeconds),
    revengeSeconds: secondsOf(source.revengeSeconds, DEFAULT_RULES.revengeSeconds),
    lockedClassPenalty: secondsOf(source.lockedClassPenalty, DEFAULT_RULES.lockedClassPenalty, 0, 86400),
    chat: {
      enabled: booleanOf(source.chat?.enabled, DEFAULT_RULES.chat.enabled),
      penaltySeconds: secondsOf(source.chat?.penaltySeconds, DEFAULT_RULES.chat.penaltySeconds, 0, 3600),
      phrases
    },
    weaponDeaths,
    classes
  };
}

function penaltySeconds(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function reliefSeconds(value) {
  const number = Math.trunc(Number(value) || 0);
  return number < 0 ? -number : 0;
}

// Strictness is the seconds each event adds or removes. A penalty may stay or
// grow. A relief may stay or shrink. Auto-apply is the same comparison on the
// seconds that would land without approval, not a separate flag check.
function secondsHold(nextValue, currentValue, nextRules, currentRules) {
  const nextPenalty = penaltySeconds(nextValue);
  const currentPenalty = penaltySeconds(currentValue);
  const nextRelief = reliefSeconds(nextValue);
  const currentRelief = reliefSeconds(currentValue);
  if (nextPenalty < currentPenalty || nextRelief > currentRelief) return false;
  const gated = (flag, seconds) => (flag ? seconds : 0);
  if (gated(nextRules.penaltiesAutoApply, nextPenalty) < gated(currentRules.penaltiesAutoApply, currentPenalty)) return false;
  if (gated(nextRules.uploadPenaltiesAutoApply, nextPenalty) < gated(currentRules.uploadPenaltiesAutoApply, currentPenalty)) return false;
  if (gated(nextRules.communityRewardsAutoApply, nextRelief) > gated(currentRules.communityRewardsAutoApply, currentRelief)) return false;
  if (gated(nextRules.demoAutoApply, nextRelief) > gated(currentRules.demoAutoApply, currentRelief)) return false;
  return true;
}

function rulesAreTighter(next, previous) {
  const candidate = normalizeRules(next);
  const current = normalizeRules(previous);
  const hold = (nextValue, currentValue) => secondsHold(nextValue, currentValue, candidate, current);
  if (!hold(candidate.deathSeconds, current.deathSeconds)) return false;
  if (!hold(candidate.killSeconds, current.killSeconds)) return false;
  if (!hold(candidate.assistSeconds, current.assistSeconds)) return false;
  if (!hold(candidate.dominationSeconds, current.dominationSeconds)) return false;
  if (!hold(candidate.revengeSeconds, current.revengeSeconds)) return false;
  if (candidate.matchPenaltyCapSeconds < current.matchPenaltyCapSeconds) return false;
  if (candidate.matchRewardCapSeconds > current.matchRewardCapSeconds) return false;
  const chatPenalty = rules => (rules.chat.enabled ? rules.chat.penaltySeconds : 0);
  if (!hold(chatPenalty(candidate), chatPenalty(current))) return false;
  const phrases = new Set([...current.chat.phrases, ...candidate.chat.phrases]);
  for (const phrase of phrases) {
    const before = current.chat.enabled && current.chat.phrases.includes(phrase) ? current.chat.penaltySeconds : 0;
    const after = candidate.chat.enabled && candidate.chat.phrases.includes(phrase) ? candidate.chat.penaltySeconds : 0;
    if (!hold(after, before)) return false;
  }
  const weapons = new Set([...Object.keys(current.weaponDeaths), ...Object.keys(candidate.weaponDeaths)]);
  for (const weapon of weapons) {
    if (!hold(candidate.weaponDeaths[weapon] || 0, current.weaponDeaths[weapon] || 0)) return false;
  }
  for (const name of CLASSES) {
    const left = candidate.classes[name];
    const right = current.classes[name];
    if (!hold(left.airshotSeconds, right.airshotSeconds)) return false;
    if (!hold(left.capSeconds, right.capSeconds)) return false;
    if (left.damagePerMinBelow < right.damagePerMinBelow) return false;
    if (!hold(left.damagePerMinPenalty, right.damagePerMinPenalty)) return false;
    if (left.healsPerMinBelow < right.healsPerMinBelow) return false;
    if (!hold(left.healsPerMinPenalty, right.healsPerMinPenalty)) return false;
    if (!hold(left.uberDropSeconds, right.uberDropSeconds)) return false;
    if (!hold(left.uberSeconds, right.uberSeconds)) return false;
    if (!hold(left.headshotSeconds, right.headshotSeconds)) return false;
    if (!hold(left.backstabSeconds, right.backstabSeconds)) return false;
    if (!hold(left.diedToBackstabSeconds, right.diedToBackstabSeconds)) return false;
    if (!hold(left.buildingDestroyedPenalty, right.buildingDestroyedPenalty)) return false;
    if (!hold(left.buildingKillReward, right.buildingKillReward)) return false;
    if (!hold(left.overLimitPenalty, right.overLimitPenalty)) return false;
    const leftLocked = left.locked ? candidate.lockedClassPenalty : 0;
    const rightLocked = right.locked ? current.lockedClassPenalty : 0;
    if (!hold(leftLocked, rightLocked)) return false;
    const leftMax = left.maxSeconds == null ? Infinity : left.maxSeconds;
    const rightMax = right.maxSeconds == null ? Infinity : right.maxSeconds;
    if (leftMax > rightMax) return false;
  }
  return true;
}

function count(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(100000, Math.floor(number));
}

function played(stats, name) {
  const row = stats?.classes?.[name];
  return Boolean(row && (row.played || row.seconds > 0 || row.spawns > 0));
}

function perMinute(total, seconds) {
  if (seconds < 60) return null;
  return total / (seconds / 60);
}

function buildPlan(stats, saved = {}, options = {}) {
  const rules = normalizeRules(saved);
  const lines = [];
  const add = (label, seconds) => {
    const rounded = Math.trunc(Number(seconds) || 0);
    if (!rounded) return;
    lines.push({ label: String(label).slice(0, 160), seconds: rounded });
  };
  add(`MATCH · ${count(stats?.deaths)} deaths`, count(stats?.deaths) * rules.deathSeconds);
  add(`MATCH · ${count(stats?.kills)} kills`, count(stats?.kills) * rules.killSeconds);
  add(`MATCH · ${count(stats?.assists)} assists`, count(stats?.assists) * rules.assistSeconds);
  add(`MATCH · ${count(stats?.dominations)} dominations`, count(stats?.dominations) * rules.dominationSeconds);
  add(`MATCH · ${count(stats?.revenges)} revenges`, count(stats?.revenges) * rules.revengeSeconds);

  const airshotClass = ['soldier', 'demoman']
    .filter(name => played(stats, name))
    .sort((left, right) => (stats.classes[right].seconds - stats.classes[left].seconds) || left.localeCompare(right))[0];
  const airshotRule = airshotClass ? rules.classes[airshotClass].airshotSeconds : rules.classes.soldier.airshotSeconds;
  if (count(stats?.airshots)) add(`SOLDIER/DEMO · ${count(stats.airshots)} airshots`, count(stats.airshots) * airshotRule);

  if (played(stats, 'scout') || count(stats?.caps)) add(`SCOUT · ${count(stats?.caps)} caps`, count(stats?.caps) * rules.classes.scout.capSeconds);
  if (played(stats, 'medic') || count(stats?.uberDrops) || count(stats?.ubers)) {
    add(`MEDIC · ${count(stats?.uberDrops)} uber drops`, count(stats?.uberDrops) * rules.classes.medic.uberDropSeconds);
    add(`MEDIC · ${count(stats?.ubers)} ubers`, count(stats?.ubers) * rules.classes.medic.uberSeconds);
    const medicSeconds = Number(stats?.classes?.medic?.seconds) || 0;
    const rate = perMinute(count(stats?.heals), medicSeconds);
    if (rules.classes.medic.healsPerMinBelow > 0 && rate !== null && rate < rules.classes.medic.healsPerMinBelow) {
      add(`MEDIC · heals/min below ${rules.classes.medic.healsPerMinBelow}`, rules.classes.medic.healsPerMinPenalty);
    }
  }
  if (played(stats, 'sniper') || count(stats?.headshots)) add(`SNIPER · ${count(stats?.headshots)} headshots`, count(stats?.headshots) * rules.classes.sniper.headshotSeconds);
  if (played(stats, 'spy') || count(stats?.backstabs)) add(`SPY · ${count(stats?.backstabs)} backstabs`, count(stats?.backstabs) * rules.classes.spy.backstabSeconds);
  const diedToBackstab = count(stats?.weaponDeaths?.backstab);
  if (diedToBackstab) add(`SPY · died to backstab ${diedToBackstab}`, diedToBackstab * rules.classes.spy.diedToBackstabSeconds);

  for (const name of ['soldier', 'pyro', 'demoman', 'heavy']) {
    const row = stats?.classes?.[name];
    const rule = rules.classes[name];
    if (!row || !played(stats, name) || rule.damagePerMinBelow <= 0) continue;
    const rate = perMinute(count(row.damage), count(row.seconds));
    if (rate !== null && rate < rule.damagePerMinBelow) add(`${name.toUpperCase()} · damage/min below ${rule.damagePerMinBelow}`, rule.damagePerMinPenalty);
  }

  if (played(stats, 'engineer') || count(stats?.buildingsDestroyed) || count(stats?.buildingsLost)) {
    add(`ENGINEER · ${count(stats?.buildingsLost)} buildings lost`, count(stats?.buildingsLost) * rules.classes.engineer.buildingDestroyedPenalty);
    add(`ENGINEER · ${count(stats?.buildingsDestroyed)} buildings destroyed`, count(stats?.buildingsDestroyed) * rules.classes.engineer.buildingKillReward);
  }

  for (const name of CLASSES) {
    const row = stats?.classes?.[name];
    const rule = rules.classes[name];
    if (!row) continue;
    if (rule.locked && played(stats, name)) add(`${name.toUpperCase()} · locked class`, rules.lockedClassPenalty);
    if (rule.maxSeconds && row.seconds > rule.maxSeconds) {
      const over = Math.ceil((row.seconds - rule.maxSeconds) / 60);
      add(`${name.toUpperCase()} · ${over} min over class limit`, over * rule.overLimitPenalty);
    }
  }

  const weapons = stats?.weaponDeaths && typeof stats.weaponDeaths === 'object' ? stats.weaponDeaths : {};
  for (const [weapon, times] of Object.entries(weapons)) {
    if (weapon === 'backstab') continue;
    const penalty = rules.weaponDeaths[weapon];
    if (!penalty || !count(times)) continue;
    add(`WEAPON · ${count(times)} deaths to ${weapon}`, count(times) * penalty);
  }

  if (rules.chat.enabled && rules.chat.phrases.length && Array.isArray(stats?.chat)) {
    let hits = 0;
    for (const message of stats.chat) {
      const text = String(message || '').toLowerCase();
      if (rules.chat.phrases.some(phrase => text.includes(phrase))) hits += 1;
    }
    hits = Math.min(hits, 5);
    if (hits) add(`CHAT · ${hits} message${hits === 1 ? '' : 's'} matched a keyholder phrase`, hits * rules.chat.penaltySeconds);
  }

  const raw = lines.reduce((total, line) => total + line.seconds, 0);
  let net = raw;
  if (net > 0) net = Math.min(rules.matchPenaltyCapSeconds, net);
  if (net < 0) net = Math.max(-rules.matchRewardCapSeconds, net);
  if (net !== raw) lines.push({ label: 'MATCH · cap adjustment', seconds: net - raw });
  const actions = [];
  if (net > 0) actions.push({ name: 'add_time', seconds: net, reason: 'TF2 performance penalty' });
  if (net < 0) actions.push({ name: 'remove_time', seconds: Math.abs(net), reason: 'TF2 performance reward' });
  const disposition = decideDisposition(stats?.source, net, rules, options);
  const autoActions = disposition.autoApply ? actions : [];
  const heldActions = disposition.autoApply ? [] : actions;
  return { rules, lines, netSeconds: net, actions, autoActions, heldActions, ...disposition };
}

function decideDisposition(source, net, rules, options = {}) {
  if (!net) return { autoApply: false, needsApproval: false, status: 'skipped' };
  const reward = net < 0;
  const penalty = net > 0;
  const verified = options.verified === true;
  if (reward) {
    // Upload relief always waits. Other relief auto-applies only for a
    // self-lock (raw keyholder null) and a source an admin has verified.
    // A keyholder lock always waits, even when the source is verified.
    if (source === 'upload' || !verified || options.selfLock !== true) return { autoApply: false, needsApproval: true, status: 'awaiting_approval' };
    if (source === 'demos_tf' && !rules.demoAutoApply) return { autoApply: false, needsApproval: true, status: 'awaiting_approval' };
    if (rules.communityRewardsAutoApply) return { autoApply: true, needsApproval: false, status: 'pending' };
    return { autoApply: false, needsApproval: true, status: 'awaiting_approval' };
  }
  if (source === 'upload') {
    if (penalty && rules.uploadPenaltiesAutoApply) return { autoApply: true, needsApproval: false, status: 'pending' };
    return { autoApply: false, needsApproval: true, status: 'awaiting_approval' };
  }
  if (source === 'demos_tf' && !rules.demoAutoApply) return { autoApply: false, needsApproval: true, status: 'awaiting_approval' };
  if (penalty && rules.penaltiesAutoApply) return { autoApply: true, needsApproval: false, status: 'pending' };
  return { autoApply: false, needsApproval: true, status: 'awaiting_approval' };
}

function sessionWindow(session, now = Date.now()) {
  const start = new Date(session?.started_at || session?.startedAt || 0).getTime();
  const ended = session?.ended_at || session?.endedAt;
  const planned = session?.ends_at || session?.endsAt;
  const hardEnd = ended ? new Date(ended).getTime() : Infinity;
  const plannedEnd = planned ? new Date(planned).getTime() : now;
  return { start, end: Math.min(hardEnd, Math.max(plannedEnd, now)) };
}

function instantInSession(unixSeconds, session, now = Date.now(), slackMs = 120000) {
  const at = Number(unixSeconds) * 1000;
  if (!Number.isFinite(at) || at <= 0) return false;
  const window = sessionWindow(session, now);
  if (!Number.isFinite(window.start)) return false;
  return at >= window.start - slackMs && at <= window.end + slackMs;
}

function demoOverlapsSession(uploadUnix, durationSeconds, session, now = Date.now()) {
  const upload = Number(uploadUnix) * 1000;
  if (!Number.isFinite(upload) || upload <= 0) return false;
  const window = sessionWindow(session, now);
  const begin = upload - Math.max(0, Number(durationSeconds) || 0) * 1000;
  return begin <= window.end + 120000 && upload >= window.start - 120000;
}

module.exports = {
  CLASSES,
  DEFAULT_RULES,
  buildPlan,
  decideDisposition,
  demoOverlapsSession,
  instantInSession,
  normalizeRules,
  rulesAreTighter,
  sessionWindow
};
