'use strict';
const { rankPenalty } = require('./ranks');
const { MODES, DEFAULT_MODES } = require('./modes');
const { eventSeconds, objectiveSeconds } = require('./event-tape');

const PRESETS = Object.freeze({
  merciful: Object.freeze({ death: 120, kill: 120, assistFraction: 0.35, headshot: 15, firstDeath: 30, multiKill: 30, clutch: 120, clutchFreeze: false, loss: 300, lowKd: 300, win: -900, greatKd: -1200, mvp: -120, cap: 5400 }),
  balanced: Object.freeze({ death: 180, kill: 150, assistFraction: 0.3, headshot: 15, firstDeath: 60, multiKill: 45, clutch: 150, clutchFreeze: true, loss: 600, lowKd: 900, win: -600, greatKd: -1200, mvp: -120, cap: 10800 }),
  strict: Object.freeze({ death: 300, kill: 150, assistFraction: 0.25, headshot: 10, firstDeath: 90, multiKill: 30, clutch: 120, clutchFreeze: true, loss: 1200, lowKd: 900, win: -300, greatKd: -600, mvp: -60, cap: 21600 })
});

// Rank-based scoring is the single modern policy. Legacy presets remain
// readable for older saved judgements, while new contracts use these fixed
// creator-friendly outcome values and switches.
const MODERN_OUTCOMES = Object.freeze({
  winRewardSeconds: -1800,
  drawPenaltySeconds: 600,
  lossPenaltySeconds: 3600,
  topFraggerRewardSeconds: -1200,
  bottomFraggerPenaltySeconds: 1200,
  negativeKdPenaltySeconds: 900,
  lossStreakPenaltySeconds: 1800,
  lossStreakThreshold: 3,
  humiliationPenaltySeconds: 300,
  teamKillPenaltySeconds: 600,
  dailyTaskPenaltySeconds: 1800
});

const DAILY_TASK_PENALTIES = Object.freeze({win:1800,positive_kd:900,top_frag:1200,kills:300,assists:180,headshots:120,mvps:300,clutchesWon:600});
const DAILY_TASK_KINDS = Object.freeze(Object.keys(DAILY_TASK_PENALTIES));

function normalizeDailyTasks(value) {
  const source = Array.isArray(value.dailyTasks) ? value.dailyTasks : value.dailyTask ? [value.dailyTask] : [];
  const unique = new Map();
  for (const item of source) {
    const kind = String(item?.kind || '');
    if (!DAILY_TASK_KINDS.includes(kind)) continue;
    const target = Math.max(1, Math.min(10, Math.floor(Number(item?.target) || 1)));
    unique.set(kind, { kind, target, penaltySeconds: DAILY_TASK_PENALTIES[kind] });
  }
  return [...unique.values()];
}

function isPunishmentPreset(value) {
  return Object.prototype.hasOwnProperty.call(PRESETS, value);
}

function normalizeContract(value = {}) {
  const modern = value.scoring === 'rank_v2';
  const preset = modern ? 'balanced' : value.preset ?? 'balanced';
  if (!isPunishmentPreset(preset)) throw new Error('Unknown Chaster-Strike preset');
  const template = PRESETS[preset];
  const scoring = value.scoring ?? 'legacy';
  if (!['legacy', 'rank_v1', 'rank_v2'].includes(scoring)) throw new Error('Invalid scoring policy');
  if(modern){
    for(const key of ['kickPenaltyEnabled','coopEnabled','bombEnabled','hostageEnabled','flashesEnabled','clutchFreeze','topFraggerEnabled','bottomFraggerEnabled','negativeKdPenaltyEnabled','lossStreakPenaltyEnabled','humiliationPenaltyEnabled','teamKillPenaltyEnabled'])if(value[key]!==undefined&&typeof value[key]!=='boolean')throw new Error(`Invalid contract ${key}`);
    const modes=value.enabledModes ?? DEFAULT_MODES;
    if(!Array.isArray(modes)||modes.some(m=>!MODES.includes(m)))throw new Error('Invalid match modes');
    const dailyTasks=normalizeDailyTasks(value);
    return {preset,scoring,killCredit:150,deathTax:180,assistFraction:.3,
      dailyReliefCapSeconds:null,officialOnly:true,
      kickPenaltySeconds:value.kickPenaltyEnabled===true?600:0,
      coopBonusSeconds:value.coopEnabled===true?300:0,
      kickPenaltyEnabled:value.kickPenaltyEnabled===true,coopEnabled:value.coopEnabled===true,
      bombEnabled:value.bombEnabled!==false,hostageEnabled:value.hostageEnabled!==false,flashesEnabled:value.flashesEnabled!==false,
      clutchFreeze:value.clutchFreeze===true,enabledModes:[...new Set(modes)],
      topFraggerEnabled:value.topFraggerEnabled!==false,
      bottomFraggerEnabled:value.bottomFraggerEnabled===true,
      negativeKdPenaltyEnabled:value.negativeKdPenaltyEnabled!==false,
      lossStreakPenaltyEnabled:value.lossStreakPenaltyEnabled!==false,
      humiliationPenaltyEnabled:value.humiliationPenaltyEnabled!==false,
      teamKillPenaltyEnabled:value.teamKillPenaltyEnabled!==false,
      dailyTasks,
      dailyTask:dailyTasks[0] || {kind:'none',target:0,penaltySeconds:0}};
  }
  const bounded = (key, fallback, min, max) => {
    const n = value[key] ?? fallback;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Error(`Invalid contract ${key}`);
    return n;
  };
  for (const key of ['clutchFreeze', 'officialOnly']) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') throw new Error(`Invalid contract ${key}`);
  }
  return {
    preset, scoring, killCredit: bounded('killCredit', template.kill, 0, 600),
    deathTax: bounded('deathTax', template.death, 0, 1200),
    assistFraction: bounded('assistFraction', template.assistFraction, 0, 1),
    clutchFreeze: value.clutchFreeze ?? template.clutchFreeze,
    officialOnly: value.officialOnly ?? true,
    dailyReliefCapSeconds: value.dailyReliefCapSeconds === null ? null : bounded('dailyReliefCapSeconds', 1800, 0, 1800),
    kickPenaltySeconds: bounded('kickPenaltySeconds', 0, 0, 7200),
    coopBonusSeconds: bounded('coopBonusSeconds', 0, 0, 900)
  };
}

function contractIsTighter(next, previous) {
  const a = normalizeContract(next), b = normalizeContract(previous);
  if(a.scoring==='rank_v2'||b.scoring==='rank_v2'){
    if(a.scoring!==b.scoring)return false;
    if(JSON.stringify([...a.enabledModes].sort())!==JSON.stringify([...b.enabledModes].sort()))return false;
    if(a.bombEnabled!==b.bombEnabled||a.hostageEnabled!==b.hostageEnabled||a.flashesEnabled!==b.flashesEnabled)return false;
    for(const key of ['kickPenaltyEnabled','negativeKdPenaltyEnabled','lossStreakPenaltyEnabled','humiliationPenaltyEnabled','teamKillPenaltyEnabled'])if(b[key]===true&&a[key]!==true)return false;
    if(b.topFraggerEnabled===false&&a.topFraggerEnabled===true)return false;
    if(b.bottomFraggerEnabled===true&&a.bottomFraggerEnabled!==true)return false;
    for(const task of b.dailyTasks){const candidate=a.dailyTasks.find(item=>item.kind===task.kind);if(!candidate||candidate.target<task.target)return false;}
  }
  const order = ['merciful', 'balanced', 'strict'];
  return order.indexOf(a.preset) >= order.indexOf(b.preset)
    && (a.scoring === b.scoring || a.scoring === 'rank_v1' && b.scoring === 'legacy')
    && a.killCredit <= b.killCredit && a.deathTax >= b.deathTax
    && a.assistFraction <= b.assistFraction && (!b.clutchFreeze || a.clutchFreeze)
    && (!b.officialOnly || a.officialOnly) && (a.dailyReliefCapSeconds ?? Infinity) <= (b.dailyReliefCapSeconds ?? Infinity)
    && a.kickPenaltySeconds >= b.kickPenaltySeconds && a.coopBonusSeconds <= b.coopBonusSeconds;
}

function buildPunishmentPlan(stats, preset = 'balanced', savedContract = {}) {
  if (!isPunishmentPreset(preset)) throw new Error('Unknown Chaster-Strike preset');
  const contract = normalizeContract({ ...savedContract, preset });
  const rules = PRESETS[contract.preset];
  const modern=contract.scoring==='rank_v2';
  const rankScoring = contract.scoring.startsWith('rank_') ? rankPenalty(stats) : { multiplier: 1, rank: null };
  let scaledPenalties = 0;
  const breakdown = [];
  const count = value => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
  const line = (label, seconds, scale = false) => {
    if (scale && seconds > 0) scaledPenalties += seconds;
    breakdown.push({ label, seconds: Math.round(seconds) });
  };
  const kills = count(stats.kills), deaths = count(stats.deaths);
  const kd = deaths ? kills / deaths : kills;
  line(`MATCH · ${deaths} deaths`, deaths * contract.deathTax, true);
  line(`MATCH · ${kills} kills`, -kills * contract.killCredit);
  line(`MATCH · ${count(stats.assists)} assists`, -count(stats.assists) * contract.killCredit * contract.assistFraction);
  line(`MATCH · ${Math.min(kills, count(stats.headshots))} headshots`, -Math.min(kills, count(stats.headshots)) * rules.headshot);
  if (modern && stats.result === 'loss') line('MATCH · Loss', MODERN_OUTCOMES.lossPenaltySeconds, true);
  else if (!modern && stats.result === 'loss') line('MATCH · Loss', rules.loss, true);
  if (modern && stats.result === 'tie') line('MATCH · Draw', MODERN_OUTCOMES.drawPenaltySeconds, true);
  if (modern && contract.negativeKdPenaltyEnabled && kd < 1) line('MATCH · Negative K/D', MODERN_OUTCOMES.negativeKdPenaltySeconds, true);
  else if (!modern && kd < 0.75) line('MATCH · K/D below 0.75', rules.lowKd, true);
  if (modern && stats.result === 'win') line('MATCH · Win reward', MODERN_OUTCOMES.winRewardSeconds);
  else if (!modern && stats.result === 'win') line('MATCH · Win reward', rules.win);
  if (modern && contract.topFraggerEnabled && stats.topFragger === true) line('MATCH · Top fragger reward', MODERN_OUTCOMES.topFraggerRewardSeconds);
  if (modern && contract.bottomFraggerEnabled && stats.bottomFragger === true) line('MATCH · Bottom fragger penalty', MODERN_OUTCOMES.bottomFraggerPenaltySeconds, true);
  if (modern && contract.lossStreakPenaltyEnabled && Number(stats.lossStreak) >= MODERN_OUTCOMES.lossStreakThreshold) line(`MATCH · ${MODERN_OUTCOMES.lossStreakThreshold}-match loss streak`, MODERN_OUTCOMES.lossStreakPenaltySeconds, true);
  if (modern && contract.humiliationPenaltyEnabled && count(stats.humiliationDeaths)) line(`MATCH · ${count(stats.humiliationDeaths)} humiliation ${count(stats.humiliationDeaths) === 1 ? 'death' : 'deaths'}`, count(stats.humiliationDeaths) * MODERN_OUTCOMES.humiliationPenaltySeconds, true);
  if (modern && contract.teamKillPenaltyEnabled && count(stats.teamKills)) line(`MATCH · ${count(stats.teamKills)} team ${count(stats.teamKills) === 1 ? 'kill' : 'kills'}`, count(stats.teamKills) * MODERN_OUTCOMES.teamKillPenaltySeconds, true);
  if (modern && contract.dailyTasks.length) {
    const states = Array.isArray(stats.dailyTasks) ? stats.dailyTasks : stats.dailyTask ? [stats.dailyTask] : [];
    for (const task of contract.dailyTasks) {
      const state = states.find(item => item?.kind === task.kind) || (stats.dailyTask && !stats.dailyTask.kind && task === contract.dailyTasks[0] ? stats.dailyTask : null);
      if (state?.completed === false) line(`DAILY TASK · ${task.kind.replace('_',' ')}${task.target > 1 ? ` ×${task.target}` : ''}`, task.penaltySeconds * task.target, true);
    }
  }
  if (kd >= 1.5) line('MATCH · 1.50+ K/D reward', rules.greatKd);
  if (count(stats.mvps)) line(`MATCH · ${count(stats.mvps)} MVPs`, count(stats.mvps) * rules.mvp);
  if (stats.kick?.verified === true) line('MATCH · Confirmed kick', contract.kickPenaltySeconds);
  if (stats.coop?.verified === true && !stats.kick?.verified) line('MATCH · Keyholder Co-Op', -contract.coopBonusSeconds);
  const rounds = Array.isArray(stats.rounds) ? stats.rounds : [];
  for (const round of rounds) {
    if (!round || typeof round !== 'object') continue;
    const tax = round.firstDeath === true ? rules.firstDeath : 0;
    scaledPenalties += tax;
    const multi = Math.max(0, count(round.kills) - 1) * rules.multiKill;
    const clutch = round.clutchWon === true ? rules.clutch : 0;
    line(`ROUND ${count(round.n)} · ${round.won === true ? 'Won' : round.won === false ? 'Lost' : 'Unknown'} · ${count(round.kills)}K / ${count(round.deaths)}D / ${count(round.assists)}A${tax ? ' · First death' : ''}${multi ? ' · Multi-kill' : ''}${clutch ? ' · Clutch won' : ''}`, tax - multi - clutch);
    const objective=objectiveSeconds(round.eventCounts,contract,rankScoring.multiplier);
    if(objective)line(`ROUND ${count(round.n)} · Objectives / flashes`,objective);
  }
  if (rankScoring.multiplier > 1) line(`RANK · ${rankScoring.rank.mode === 'premier' ? 'Premier' : rankScoring.rank.mode === 'wingman' ? 'Wingman' : 'Map rank'} · ${rankScoring.multiplier.toFixed(2)}× penalties`, scaledPenalties * (rankScoring.multiplier - 1));
  const mode = String(stats.gameMode || 'unknown').toLowerCase();
  const confidence = (modern?MODES.includes(mode):/^(competitive|premier|wingman)$/.test(mode)) ? 'high' : 'low';
  const excluded=modern&&!contract.enabledModes.includes(mode);
  const modeWarning = excluded ? `Mode ${mode} is not selected or could not be identified. No lock changes are planned.` : confidence === 'low' ? `Mode ${mode}: low confidence. ${contract.officialOnly ? 'Relief is disabled by the contract.' : 'The contract allows non-competitive relief.'}` : '';
  const rawSeconds = breakdown.reduce((total, item) => total + item.seconds, 0);
  let netSeconds = modern ? Math.min(rules.cap, rawSeconds) : Math.max(-1800, Math.min(rules.cap, rawSeconds));
  if(contract.dailyReliefCapSeconds!==null)netSeconds = Math.max(-Math.floor(contract.dailyReliefCapSeconds), netSeconds);
  if (confidence === 'low' && contract.officialOnly) netSeconds = Math.max(0, netSeconds);
  if(excluded)netSeconds=0;
  if (netSeconds !== rawSeconds) line('MATCH · Cap / mode adjustment', netSeconds - rawSeconds);
  const actions = [];
  if (netSeconds > 0) actions.push({ name: 'add_time', seconds: netSeconds, reason: 'CS2 performance penalty' });
  if (netSeconds < 0) actions.push({ name: 'remove_time', seconds: Math.abs(netSeconds), reason: 'CS2 performance reward' });
  const thrown = rounds.some(round => round?.matchPoint === true && round.won === false && count(round.clutchAlive) >= 3 && round.clutchWon === false);
  if (!excluded && contract.clutchFreeze && stats.result === 'loss' && (thrown || (kd < 0.6 && deaths >= 16))) {
    actions.push({ name: 'freeze', reason: thrown ? 'Lost match-point 1v3+ clutch' : 'Severe loss: below 0.60 K/D with 16+ deaths' });
  }
  const roundEvents=rounds.filter(round=>Array.isArray(round.events)).map(round=>{
    let killsSeen=0,deathSeen=false;
    const events=round.events.map(event=>{
      let seconds=eventSeconds(event,contract,rules,rankScoring.multiplier);
      if(event.kind==='player_death'&&event.ownTarget&&!deathSeen){if(round.firstDeath)seconds+=Math.round(rules.firstDeath*rankScoring.multiplier);deathSeen=true;}
      if(event.kind==='player_death'&&event.ownActor&&!event.ownTarget){killsSeen++;if(killsSeen>1)seconds-=rules.multiKill;}
      return {...event,seconds:excluded?0:seconds};
    });
    if(round.clutchWon)events.push({kind:'clutch',label:'clutch won',actor:'You',tick:events.at(-1)?.tick||0,seconds:excluded?0:-rules.clutch});
    return {n:round.n,events};
  });

  return {
    preset:contract.preset,
    contract,
    rankScoring: { policy: contract.scoring, ...rankScoring },
    confidence,
    modeWarning,
    actions,
    netSeconds,
    breakdown,
    roundEvents,
    summary: excluded ? modeWarning : netSeconds > 0
      ? 'Time will be added to the selected lock.'
      : netSeconds < 0
        ? 'This performance earned temporary relief.'
        : 'Performance balanced out - no time change is planned.'
  };
}

module.exports = { PRESETS, MODERN_OUTCOMES, buildPunishmentPlan, isPunishmentPreset, normalizeContract, contractIsTighter };
