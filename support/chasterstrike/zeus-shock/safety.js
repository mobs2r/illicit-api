'use strict';

const { normalizeConfig, secretsFrom } = require('./config');
const { OPS, operate } = require('./pishock');

function createGate(cooldownMs, now) {
  const clock = now || (() => Date.now());
  let lastAt = 0;
  const seen = new Set();
  return {
    attempt(deathId) {
      const id = String(deathId || '');
      if (!id) return { ok: false, reason: 'missing-death' };
      if (seen.has(id)) return { ok: false, reason: 'already-triggered' };
      const t = clock();
      if (lastAt && (t - lastAt) < cooldownMs) {
        // Consume the death. A late retry after cooldown would shock for an old kill.
        seen.add(id);
        return { ok: false, reason: 'cooldown', retryInMs: cooldownMs - (t - lastAt) };
      }
      seen.add(id);
      lastAt = t;
      return { ok: true };
    }
  };
}

function outputFor(config, kind) {
  const mode = kind === 'test-beep' ? 'beep' : config.mode;
  const op = OPS[mode];
  return {
    mode,
    op,
    intensity: op === OPS.beep ? null : config.intensity,
    duration: config.duration,
    dryRun: kind === 'test-beep' ? false : config.dryRun
  };
}

function createDispatcher({ settings, secrets, fetchImpl, log, now, signedIn }) {
  const normalized = normalizeConfig(settings);
  const config = normalized.config;
  const secretBag = secrets || secretsFrom(config);
  const gate = createGate(config.cooldownMs, now);
  const logger = log || { write() {} };

  async function send(output, fields) {
    try {
      const result = await operate({
        username: secretBag.username,
        apiKey: secretBag.apiKey,
        code: secretBag.code,
        op: output.op,
        intensity: output.intensity,
        duration: output.duration,
        fetchImpl
      });
      logger.write(result.ok ? 'info' : 'error', 'pishock response', {
        ...fields,
        op: output.op,
        mode: output.mode,
        intensity: output.intensity,
        duration: output.duration,
        status: result.status,
        body: result.body
      });
      return { ok: result.ok, sent: true, status: result.status, body: result.body };
    } catch (error) {
      logger.write('error', 'pishock request failed', {
        ...fields,
        op: output.op,
        mode: output.mode,
        error: error && error.message ? error.message : 'request failed'
      });
      return { ok: false, sent: false, reason: 'request-failed' };
    }
  }

  return {
    config,
    errors: normalized.errors,
    warnings: normalized.warnings,
    async trigger(death) {
      if (signedIn === false) {
        gate.attempt(death && death.deathId);
        logger.write('info', 'trigger suppressed', {
          reason: 'signed-out',
          deathId: death && death.deathId,
          source: death && death.source,
          weapon: death && death.weapon
        });
        return { ok: true, sent: false, reason: 'signed-out' };
      }
      if (!config.mode) {
        logger.write('error', 'trigger refused', { reason: 'invalid-mode', deathId: death && death.deathId });
        return { ok: false, sent: false, reason: 'invalid-mode' };
      }
      const decision = gate.attempt(death.deathId);
      if (!decision.ok) {
        logger.write('info', 'trigger suppressed', {
          reason: decision.reason,
          deathId: death.deathId,
          source: death.source,
          weapon: death.weapon
        });
        return { ...decision, sent: false };
      }
      const output = outputFor(config, 'zeus');
      const fields = {
        deathId: death.deathId,
        source: death.source,
        weapon: death.weapon,
        victim: death.victim && death.victim.name,
        attacker: death.attacker && death.attacker.name
      };
      if (death.audio) {
        fields.audioName = death.audio.name;
        fields.audioScore = death.audio.score;
        fields.audioIld = death.audio.ild;
        fields.audioItdMs = death.audio.itdMs;
        fields.audioLevelRatio = death.audio.levelRatio;
      }
      if (output.dryRun || !secretBag.complete) {
        logger.write('info', 'dry-run zeus trigger', {
          ...fields,
          mode: output.mode,
          op: output.op,
          intensity: output.intensity,
          duration: output.duration,
          reason: secretBag.complete ? 'dry-run' : 'missing-credentials'
        });
        return { ok: true, sent: false, dryRun: true, reason: secretBag.complete ? 'dry-run' : 'missing-credentials', output };
      }
      return send(output, fields);
    },
    async testBeep() {
      if (signedIn === false) {
        logger.write('info', 'test beep suppressed', { reason: 'signed-out' });
        return { ok: false, sent: false, reason: 'signed-out' };
      }
      const output = outputFor(config, 'test-beep');
      if (!secretBag.complete) {
        logger.write('error', 'test beep needs PiShock username, api key, and share code');
        return { ok: false, sent: false, reason: 'missing-credentials' };
      }
      logger.write('info', 'test beep', { op: output.op, duration: output.duration });
      return send(output, { kind: 'test-beep' });
    }
  };
}

module.exports = {
  createDispatcher,
  createGate,
  outputFor
};
