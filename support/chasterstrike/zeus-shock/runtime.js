'use strict';

const { normalizeConfig, secretsFrom } = require('./config');
const { createCorrelator } = require('./correlate');
const { createLogger } = require('./log');
const { createDispatcher } = require('./safety');

function createCore({ settings, secrets, fetchImpl, log, now, onZeusDeath, signedIn }) {
  const normalized = normalizeConfig(settings);
  const config = normalized.config;
  const secretBag = secrets || secretsFrom(config);
  const logger = log || createLogger({ sink() {}, secrets: secretBag });
  const dispatcher = createDispatcher({
    settings: config,
    secrets: secretBag,
    fetchImpl,
    log: logger,
    now,
    signedIn
  });
  const correlator = createCorrelator({
    identity: { name: config.localPlayerName, steamId: config.localSteamId },
    windowMs: config.correlationWindowMs,
    audioWindowMs: config.audioWindowMs,
    dryRun: config.dryRun,
    onZeusDeath: onZeusDeath || ((death) => dispatcher.trigger(death)),
    onNote: (message, fields) => logger.write('info', message, fields)
  });
  return {
    config,
    errors: normalized.errors,
    warnings: normalized.warnings,
    secrets: secretBag,
    log: logger,
    dispatcher,
    correlator
  };
}

module.exports = {
  createCore
};
