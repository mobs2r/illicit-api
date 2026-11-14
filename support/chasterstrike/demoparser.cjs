'use strict';
const fs = require('node:fs');
const path = require('node:path');

// The npm build of demoparser2 cannot read RUSH demos. The Railway build writes a patched Linux addon here.
const PATCHED = path.join(__dirname, '..', '..', 'vendor', 'demoparser2', 'demoparser2.linux-x64-gnu.node');

function canUsePatched(env = process) {
  const glibc = env.report?.getReport?.()?.header?.glibcVersionRuntime;
  return env.platform === 'linux' && env.arch === 'x64' && Boolean(glibc) && fs.existsSync(PATCHED);
}

function loadDemoparser(env = process) {
  if (canUsePatched(env)) {
    try { return require(PATCHED); } catch {}
  }
  return require('@laihoe/demoparser2');
}

module.exports = { PATCHED, canUsePatched, loadDemoparser };
