'use strict';

const path = require('path');
const { loadConfigFiles, publicConfig } = require('./config');
const { parseConsoleLine } = require('./detect');
const { createGsiServer } = require('./gsi');
const { createLogger } = require('./log');
const { createCore } = require('./runtime');
const { createTailer } = require('./tail');

const ROOT = __dirname;

function resolveLogPath(value) {
  if (!value) return '';
  return path.isAbsolute(value) ? value : path.resolve(ROOT, value);
}

function printHelp() {
  console.log(`Chaster-Strike Zeus shock companion (18+)

node cli.js              listen for a local Zeus death
node cli.js --check      print the non-secret config and exit
node cli.js --test-beep  send one PiShock beep (Op 2) and exit
node cli.js --help

Dry-run is on until config dryRun is false. Credentials stay in config.json or .env.
`);
}

async function main(argv) {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return 0;
  }
  const unknown = args.filter((arg) => !['--check', '--test-beep'].includes(arg));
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
  const secrets = {
    username: config.username,
    apiKey: config.apiKey,
    code: config.code,
    gsiToken: config.gsiToken,
    complete: Boolean(config.username && config.apiKey && config.code)
  };
  const log = createLogger({
    filePath: args.includes('--check') ? '' : path.join(ROOT, 'logs', 'triggers.log'),
    sink: (line) => console.log(line),
    secrets
  });
  for (const warning of loaded.warnings) log.write('warn', warning);
  if (args.includes('--check')) {
    console.log(JSON.stringify(publicConfig(config), null, 2));
    log.close();
    return 0;
  }
  const core = createCore({ settings: config, secrets, log });
  if (args.includes('--test-beep')) {
    const result = await core.dispatcher.testBeep();
    log.close();
    return result.ok ? 0 : 1;
  }

  log.write('info', 'Chaster-Strike Zeus companion started', publicConfig(config));
  if (!config.gsiToken) log.write('warn', 'GSI auth token is empty; the listener still accepts only localhost');
  if (!config.consoleLogPath) {
    log.write('warn', 'console log path is empty; Zeus weapon lines cannot be read, so deaths will not shock');
  }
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

  async function shutdown() {
    clearInterval(timer);
    await gsi.close().catch(() => {});
    log.write('info', 'stopped');
    log.close();
    process.exit(0);
  }
  process.on('SIGINT', () => { shutdown(); });
  process.on('SIGTERM', () => { shutdown(); });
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
