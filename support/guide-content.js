'use strict';
const fs = require('node:fs');
const path = require('node:path');
function readGuideTopics() {
  const document = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  const section = document.split('<!-- alyx-guide:start -->')[1]?.split('<!-- alyx-guide:end -->')[0] || '';
  return [...section.matchAll(/^### ([a-z]+): ([^\n]+)\n+([\s\S]*?)(?=^### |$(?![\s\S]))/gm)]
    .map(([, id, title, text]) => ({ id, title: title.trim(), text: text.trim() }));
}
module.exports = { readGuideTopics };
