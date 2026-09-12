'use strict';
// Reproduce Docker COPY inputs in an isolated root, then test the real routes.
// This catches files available in a source checkout but missing in deployment.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'atlantis-library-package-'));
try {
  for (const line of fs.readFileSync(path.join(root, 'Dockerfile.atlantis'), 'utf8').split(/\r?\n/)) {
    if (!line.startsWith('COPY ')) continue;
    const parts = line.trim().split(/\s+/).slice(1), target = parts.pop();
    for (const source of parts) {
      const from = path.join(root, source);
      const to = fs.statSync(from).isDirectory() ? path.join(destination, target) : path.join(destination, target, path.basename(source));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.cpSync(from, to, { recursive: true });
    }
  }
  const result = spawnSync(process.execPath, [path.join(root, 'support/atlantis-http-check.cjs')], {
    stdio: 'inherit', env: { ...process.env, QA_PACKAGE_ROOT: destination,
      NODE_PATH: [path.join(root, 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter) }
  });
  if (result.status !== 0) throw new Error('Packaged Atlantis HTTP check failed');
  console.log('Docker COPY package: stylesheet, artwork, player, and Atlantis HTTP policy passed.');
} finally {
  // Only this newly created, validated temporary package is removed.
  if (path.dirname(destination) === os.tmpdir() && path.basename(destination).startsWith('atlantis-library-package-')) fs.rmSync(destination, { recursive: true, force: true });
}
