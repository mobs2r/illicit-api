'use strict';
// The donation UI now belongs to illicit.page. Keep this legacy check command
// useful without starting a wallet, issuing payment quotes or minting items.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const result = spawnSync(process.execPath, ['--test', path.join(__dirname, 'site-polish.test.js')], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
