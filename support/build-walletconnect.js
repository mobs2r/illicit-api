'use strict';

const path = require('path');
const { build } = require('esbuild');
// Fail the deployment build if either browser dependency is missing.
require.resolve('@walletconnect/ethereum-provider');
require.resolve('viem');

build({
  entryPoints: [path.join(__dirname, 'walletconnect-client.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  outfile: path.join(__dirname, '..', 'assets', 'walletconnect-client.js'),
  legalComments: 'none'
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
