'use strict';
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { exactOrigin } = require('../config');
function render(origin) {
  exactOrigin(origin);
  const host = new URL(origin).hostname;
  if (/(^|[.-])(illicit|omerta)([.-]|$)/i.test(host) || /(^|\.)example$|example\.(com|org|net)$|__/.test(host)) throw new Error('Use the verified dedicated Atlantis service, not a placeholder or Omerta host');
  return readFileSync(path.join(__dirname,'neocities.template.html'),'utf8').replaceAll('__ATLANTIS_ORIGIN__',origin);
}
if (require.main === module) process.stdout.write(render(process.argv[2]));
module.exports = { render };
