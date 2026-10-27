'use strict';

const crypto = require('crypto');
const { diffGsi, playerMatches, steamIdsEqual } = require('./detect');

function lineKey(parsed, raw) {
  const hash = crypto.createHash('sha256').update(String(raw || '')).digest('hex').slice(0, 16);
  const victim = parsed.victim ? (parsed.victim.steamId || parsed.victim.name || '') : '';
  return `${victim}|${parsed.weapon}|${hash}`;
}

function createCorrelator({ identity, windowMs, audioWindowMs, dryRun, onZeusDeath, onNote }) {
  let gsiSeen = false;
  let gsiState = null;
  let current = {
    name: identity && identity.name ? identity.name : '',
    steamId: identity && identity.steamId ? identity.steamId : ''
  };
  let steamWarned = false;
  const pendingLines = [];
  const pendingDeaths = [];
  const pendingAudio = [];
  const recent = [];
  const audioWait = audioWindowMs == null ? 300 : audioWindowMs;
  const logNearMiss = dryRun !== false;
  const note = onNote || (() => {});
  const deliver = onZeusDeath || (() => {});

  function rememberIdentity(nextIdentity) {
    if (!nextIdentity) return;
    if (nextIdentity.steamId) {
      if (current.steamId && !steamWarned && !steamIdsEqual(current.steamId, nextIdentity.steamId)) {
        steamWarned = true;
        note('GSI steamid does not match the configured local player; using the GSI player', {});
      }
      current.steamId = nextIdentity.steamId;
    }
    if (nextIdentity.name) current.name = nextIdentity.name;
  }

  async function emit(event) {
    await deliver(event);
  }

  function sameCombat(a, b) {
    const attacker = (a.attacker && (a.attacker.steamId || a.attacker.name)) || '';
    const victim = (a.victim && (a.victim.steamId || a.victim.name)) || '';
    return a.weapon === b.weapon
      && attacker === ((b.attacker && (b.attacker.steamId || b.attacker.name)) || '')
      && victim === ((b.victim && (b.victim.steamId || b.victim.name)) || '');
  }

  function isDuplicate(line) {
    return recent.some((item) => Math.abs(item.at - line.at) <= 1000 && sameCombat(item, line));
  }

  function remember(line) {
    recent.push({ at: line.at, weapon: line.weapon, attacker: line.attacker, victim: line.victim });
  }

  async function tryPair(t) {
    for (const line of pendingLines) {
      if (line.done) continue;
      const death = pendingDeaths.find((item) => !item.done && Math.abs(item.at - line.at) <= windowMs);
      if (!death) continue;
      line.done = true;
      death.done = true;
      // A kill line and the matching fatal attack line are one death. Drop the
      // duplicate so it cannot attach to a later death inside the window.
      for (const other of pendingLines) {
        if (other.done || other === line) continue;
        if (Math.abs(other.at - line.at) <= 1000 && sameCombat(other, line)) other.done = true;
      }
      remember(line);
      await emit({
        deathId: death.id,
        source: 'gsi+console',
        weapon: line.weapon,
        attacker: line.attacker,
        victim: line.victim,
        at: t
      });
    }
  }

  function identityPassed(report) {
    return Boolean(report && report.checks && report.checks.some((item) => item.id === 'identity' && item.pass));
  }

  function explainIneligible() {
    for (const death of pendingDeaths) {
      if (death.done || death.audioEligible || death.audioExplained) continue;
      const hit = pendingAudio.find((item) => !item.done && Math.abs(item.at - death.at) <= audioWait);
      if (!hit) continue;
      death.audioExplained = true;
      note('audio matched but the GSI update was not a one-step local health drop with deaths + 1; no shock', {
        deathId: death.id,
        deltaMs: Math.abs(hit.at - death.at),
        healthStep: death.healthStep,
        deathsStep: death.deathsStep
      });
    }
  }

  async function tryAudio(t) {
    for (const death of pendingDeaths) {
      if (death.done || !death.audioEligible) continue;
      const hit = pendingAudio.find((item) => !item.done && Math.abs(item.at - death.at) <= audioWait);
      if (!hit) continue;
      hit.done = true;
      death.done = true;
      for (const other of pendingAudio) {
        if (!other.done && Math.abs(other.at - hit.at) <= 400) other.done = true;
      }
      const report = hit.report;
      await emit({
        deathId: death.id,
        source: 'gsi+audio',
        weapon: 'taser',
        at: t,
        audio: {
          name: report.name,
          score: report.score,
          ild: report.ild,
          itdMs: report.itdMs,
          levelRatio: report.levelRatio
        }
      });
    }
    explainIneligible();
  }

  async function expire(t) {
    for (const death of pendingDeaths) {
      if (death.done) continue;
      if (t - death.at < windowMs) continue;
      death.done = true;
      note('local death, killer weapon unknown; no shock', { deathId: death.id, audioEligible: Boolean(death.audioEligible) });
    }
    for (const hit of pendingAudio) {
      if (hit.done) continue;
      if (t - hit.at < audioWait) continue;
      hit.done = true;
      note('taser-hit audio had no eligible local GSI death inside the window; no shock', {
        score: hit.report.score,
        name: hit.report.name
      });
    }
    for (const line of pendingLines) {
      if (line.done) continue;
      if (t - line.at < windowMs) continue;
      line.done = true;
      if (!gsiSeen) {
        await emit({
          deathId: `console:${line.key}`,
          source: 'console',
          weapon: line.weapon,
          attacker: line.attacker,
          victim: line.victim,
          at: t
        });
      } else {
        note('zeus log line did not match a local GSI death; no shock', { weapon: line.weapon });
      }
    }
    prune(pendingLines, t);
    prune(pendingDeaths, t);
    prune(pendingAudio, t);
  }

  function prune(list, t) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].done && t - list[i].at > windowMs * 2) list.splice(i, 1);
    }
  }

  return {
    identity() { return { ...current }; },
    gsiSeen() { return gsiSeen; },
    async onGsi(payload, t) {
      const diff = diffGsi(gsiState, payload);
      if (diff.ignored === 'wrong-app' || diff.ignored === 'invalid') {
        note('ignored GSI payload', { reason: diff.ignored });
        return diff;
      }
      gsiState = diff.state;
      gsiSeen = true;
      rememberIdentity(diff.identity);
      if (diff.death) {
        pendingDeaths.push({
          id: diff.death.id,
          at: t,
          done: false,
          audioEligible: Boolean(diff.death.audioEligible),
          healthStep: Boolean(diff.death.healthStep),
          deathsStep: Boolean(diff.death.deathsStep)
        });
        await tryPair(t);
        await tryAudio(t);
      }
      await expire(t);
      return diff;
    },
    async onLine(parsed, raw, t) {
      if (!parsed || (parsed.type !== 'kill' && parsed.type !== 'attack')) return null;
      const localVictim = playerMatches(parsed.victim, current);
      const localAttacker = playerMatches(parsed.attacker, current);
      if (localVictim || localAttacker || parsed.zeus) {
        note('console combat line', {
          type: parsed.type,
          weapon: parsed.weapon,
          zeus: parsed.zeus,
          fatal: parsed.fatal,
          suicide: parsed.suicide,
          victim: parsed.victim && parsed.victim.name,
          localVictim
        });
      }
      if (!parsed.zeus || !parsed.fatal || parsed.suicide || !localVictim) return null;
      const pending = {
        at: t,
        done: false,
        weapon: parsed.weapon,
        attacker: parsed.attacker,
        victim: parsed.victim,
        key: lineKey(parsed, raw)
      };
      if (isDuplicate(pending)) {
        note('duplicate zeus line ignored', { weapon: parsed.weapon });
        return { matched: 'duplicate' };
      }
      if (!gsiSeen) {
        remember(pending);
        await emit({
          deathId: `console:${pending.key}`,
          source: 'console',
          weapon: parsed.weapon,
          attacker: parsed.attacker,
          victim: parsed.victim,
          at: t
        });
        return { matched: 'console' };
      }
      pendingLines.push(pending);
      await tryPair(t);
      await expire(t);
      return { matched: 'pending' };
    },
    async onAudio(report, t) {
      if (!report) return null;
      const at = t == null ? report.at : t;
      const stamped = { ...report, at };
      if (logNearMiss || report.qualified || identityPassed(report)) {
        const checks = (report.checks || [])
          .map((item) => `${item.pass ? 'PASS' : 'FAIL'} ${item.id}: ${item.detail}`)
          .join('; ');
        note(report.qualified ? 'audio checks passed' : 'audio near-miss', {
          qualified: Boolean(report.qualified),
          score: report.score,
          name: report.name,
          checks,
          at
        });
      }
      if (!report.qualified) return { matched: 'rejected' };
      pendingAudio.push({ at, done: false, report: stamped });
      await tryAudio(at);
      await expire(at);
      return { matched: 'pending' };
    },
    async tick(t) {
      await expire(t);
    }
  };
}

module.exports = {
  createCorrelator,
  lineKey
};
