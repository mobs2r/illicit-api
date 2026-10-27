'use strict';

const fs = require('fs');
const path = require('path');
const { createMonitor, formatDecision, loadReferenceDir, saveCalibration } = require('./audio');
const { startPlaybackCapture } = require('./capture');
const { loadConfigFiles, publicConfig } = require('./config');
const { parseConsoleLine } = require('./detect');
const { createGsiServer } = require('./gsi');
const { createLogger } = require('./log');
const { createKeychain } = require('./keychain');
const { parseChasterSession, parsePiShock } = require('./app/session');
const { createCore } = require('./runtime');
const { createTailer } = require('./tail');

const ROOT = process.env.CHASTERSTRIKE_HOME || __dirname;

function resolveLogPath(value) {
  if (!value) return '';
  return path.isAbsolute(value) ? value : path.resolve(ROOT, value);
}

function flagValue(args, name) {
  const inline = args.find((arg) => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  return args.includes(name) ? '' : null;
}

function printHelp() {
  console.log(`Chaster-Strike Zeus shock companion (18+)

node cli.js              listen for a local Zeus death
node cli.js --check      print the non-secret config and exit
node cli.js --test-beep  send one PiShock beep (Op 2) and exit
node cli.js --calibrate  listen and print each audio/GSI check (default 20s)
node cli.js --help
node extract-sounds.js   copy taser clips out of the local CS2 VPK

Dry-run is on until config dryRun is false. Credentials stay in config.json or .env.
Audio shocks only when every check passes. Calibration never shocks.
`);
}

function audioThresholds(config) {
  return {
    audioThreshold: config.audioThreshold,
    audioNearMissRatio: config.audioNearMissRatio,
    audioHitMargin: config.audioHitMargin,
    audioMaxIld: config.audioMaxIld,
    audioMaxItdMs: config.audioMaxItdMs,
    audioMinCoherence: config.audioMinCoherence,
    audioLevelMin: config.audioLevelMin,
    audioLevelMax: config.audioLevelMax
  };
}

function interesting(decision, calibrate) {
  if (!decision) return false;
  if (calibrate && decision.score >= 0.35) return true;
  if (decision.qualified || decision.nearMiss) return true;
  return decision.checks.some((item) => item.id === 'identity' && item.pass);
}

function levelCandidate(decision) {
  return decision.checks.every((item) => item.id === 'level' || item.pass);
}

async function main(argv) {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return 0;
  }
  const calibrateRaw = flagValue(args, '--calibrate');
  const calibrating = calibrateRaw != null;
  const known = new Set(['--check', '--test-beep', '--calibrate']);
  const unknown = args.filter((arg) => !known.has(arg) && !arg.startsWith('--calibrate='));
  if (unknown.length) {
    console.error(`Unknown argument: ${unknown[0]}`);
    printHelp();
    return 1;
  }
  const loaded = loadConfigFiles(ROOT);
  if (loaded.errors.length) {
    for (const error of loaded.errors) console.error(error);
    return 1;
  }
  const config = loaded.config;
  config.consoleLogPath = resolveLogPath(config.consoleLogPath);
  const referenceDir = path.resolve(ROOT, config.referenceDir || 'references');
  const references = loadReferenceDir(referenceDir);
  if (!config.audioFullLevelRms && references.fullLevelRms) config.audioFullLevelRms = references.fullLevelRms;
  const keychain = createKeychain();
  let signedIn = false;
  let storedShock = null;
  try { signedIn = parseChasterSession(await keychain.load('chaster')); } catch { signedIn = false; }
  try { storedShock = parsePiShock(await keychain.load('pishock')); } catch { storedShock = null; }
  const username = (storedShock && storedShock.username) || config.username;
  const apiKey = (storedShock && storedShock.apiKey) || config.apiKey;
  const code = (storedShock && storedShock.code) || config.code;
  const secrets = {
    username,
    apiKey,
    code,
    gsiToken: config.gsiToken,
    complete: Boolean(username && apiKey && code)
  };
  const log = createLogger({
    filePath: args.includes('--check') ? '' : path.join(ROOT, 'logs', 'triggers.log'),
    sink: (line) => console.log(line),
    secrets
  });
  for (const warning of loaded.warnings) log.write('warn', warning);
  if (args.includes('--check')) {
    const printed = publicConfig(config);
    printed.audioReferences = references.arming.length;
    printed.audioFullLevelSet = Boolean(config.audioFullLevelRms);
    console.log(JSON.stringify(printed, null, 2));
    log.close();
    return 0;
  }
  const core = createCore({
    settings: config,
    secrets,
    signedIn,
    log,
    onZeusDeath: calibrating
      ? (death) => {
        log.write('info', 'calibration would-trigger (not sent)', {
          deathId: death.deathId,
          source: death.source,
          weapon: death.weapon,
          audioName: death.audio && death.audio.name,
          audioScore: death.audio && death.audio.score,
          audioIld: death.audio && death.audio.ild,
          audioItdMs: death.audio && death.audio.itdMs,
          audioLevelRatio: death.audio && death.audio.levelRatio
        });
        return { ok: true, sent: false, dryRun: true, reason: 'calibrate' };
      }
      : null
  });
  if (args.includes('--test-beep')) {
    const result = await core.dispatcher.testBeep();
    log.close();
    return result.ok ? 0 : 1;
  }

  log.write('info', calibrating ? 'calibration started; nothing will be sent to PiShock' : 'Chaster-Strike Zeus companion started', publicConfig(config));
  if (!config.gsiToken) log.write('warn', 'GSI auth token is empty; the listener still accepts only localhost');
  if (!config.consoleLogPath) {
    log.write('info', 'console log path is empty; community-server weapon lines are off');
  }
  if (!config.audioEnabled) log.write('warn', 'audio path is off; official matches will not shock without a console weapon line');
  if (config.audioEnabled && !references.arming.length) {
    log.write('warn', 'no victim-side taser reference loaded; audio will not shock. Run node extract-sounds.js');
  }
  if (config.audioEnabled && references.arming.length && !config.audioFullLevelRms) {
    log.write('warn', 'taser full level is not calibrated; audio will not shock. Run node cli.js --calibrate and play the hit sound');
  }
  if (!signedIn) log.write('info', 'signed out of Chaster; PiShock will not fire');
  if (config.dryRun) log.write('info', 'dry-run is on; Zeus triggers are logged and are not sent to PiShock');

  const gsi = createGsiServer({
    port: config.gsiPort,
    token: config.gsiToken,
    onPayload: (payload) => {
      core.correlator.onGsi(payload, Date.now()).catch((error) => {
        log.write('error', 'GSI handler failed', { error: error && error.message ? error.message : 'failed' });
      });
    }
  });
  try {
    await gsi.listen();
  } catch (error) {
    log.write('error', 'GSI listener failed to bind 127.0.0.1', { port: config.gsiPort, error: error && error.message });
    log.close();
    return 1;
  }
  log.write('info', 'GSI listening', { host: '127.0.0.1', port: config.gsiPort });

  let capture = null;
  let bestLevel = null;
  if (config.audioEnabled && references.arming.length) {
    const monitor = createMonitor({
      references: references.files,
      thresholds: audioThresholds(config),
      fullLevelRms: config.audioFullLevelRms,
      minIntervalMs: calibrating ? 0 : 80,
      onReport: (decision) => {
        if (!interesting(decision, calibrating)) return;
        if (calibrating) log.write('info', formatDecision(decision));
        if (calibrating && levelCandidate(decision) && decision.liveRms > 0) {
          if (!bestLevel || decision.score > bestLevel.score) bestLevel = { score: decision.score, rms: decision.liveRms };
        }
        core.correlator.onAudio(decision, decision.at).catch((error) => {
          log.write('error', 'audio handler failed', { error: error && error.message ? error.message : 'failed' });
        });
      }
    });
    try {
      capture = startPlaybackCapture({
        platform: process.platform,
        backend: config.audioBackend,
        onChunk: (chunk) => monitor.pushS16le(chunk, Date.now())
      });
      log.write('info', capture.label);
    } catch (error) {
      log.write('error', error && error.message ? error.message : 'loopback capture failed');
      if (calibrating) {
        log.close();
        await gsi.close().catch(() => {});
        return 1;
      }
    }
  }

  const tailer = config.consoleLogPath ? createTailer(config.consoleLogPath) : null;
  let announcedWait = false;
  const timer = setInterval(() => {
    const now = Date.now();
    if (tailer) {
      let result;
      try {
        result = tailer.poll();
      } catch (error) {
        log.write('error', 'console log read failed', { error: error && error.message ? error.message : 'failed' });
        result = null;
      }
      if (result && result.status === 'waiting' && !announcedWait) {
        announcedWait = true;
        log.write('info', 'waiting for console log', { path: config.consoleLogPath });
      }
      if (result && (result.status === 'opened' || result.status === 'rotated')) {
        announcedWait = false;
        log.write('info', 'console log attached at end of file', { path: config.consoleLogPath, status: result.status, skippedBytes: result.skippedBytes });
      }
      if (result && result.lines) {
        for (const line of result.lines) {
          const parsed = parseConsoleLine(line);
          core.correlator.onLine(parsed, line, now).catch((error) => {
            log.write('error', 'console line failed', { error: error && error.message ? error.message : 'failed' });
          });
        }
      }
    }
    core.correlator.tick(now).catch((error) => {
      log.write('error', 'correlator tick failed', { error: error && error.message ? error.message : 'failed' });
    });
  }, 250);

  async function shutdown(code) {
    clearInterval(timer);
    if (capture) capture.stop();
    await gsi.close().catch(() => {});
    if (calibrating) {
      if (bestLevel) {
        const file = saveCalibration(referenceDir, bestLevel.rms);
        log.write('info', 'saved full-level RMS from the best centered hit', { fullLevelRms: bestLevel.rms, file });
      } else {
        log.write('warn', 'no centered victim-hit passed identity, center, and mix; full level was not saved');
      }
    }
    log.write('info', 'stopped');
    log.close();
    process.exit(code || 0);
  }
  process.on('SIGINT', () => { shutdown(0); });
  process.on('SIGTERM', () => { shutdown(0); });
  if (calibrating) {
    const seconds = Math.min(120, Math.max(5, Number(calibrateRaw) || 20));
    log.write('info', 'play sounds/weapons/taser/taser_hit.vsnd in the CS2 console, then die to a Zeus in a bot match if you want the GSI checks too', { seconds });
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    await shutdown(0);
  }
  return null;
}

if (require.main === module) {
  main(process.argv).then((code) => {
    if (code != null) process.exit(code);
  }).catch((error) => {
    console.error(error && error.message ? error.message : 'failed');
    process.exit(1);
  });
}

module.exports = { main };
