'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('esbuild');

function compactHtml(source) {
  const sections = [];
  const shell = source.replace(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi, (match, tag, attributes, content) => {
    const type = /\btype\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1] || '';
    if (content.trim() && (tag.toLowerCase() === 'style' || !type || /^(?:module|(?:application|text)\/javascript)$/i.test(type))) {
      const built = transformSync(content, { loader: tag.toLowerCase() === 'style' ? 'css' : 'js', minifyWhitespace: true, minifySyntax: false, minifyIdentifiers: false, legalComments: 'inline', charset: 'utf8', target: 'es2020' });
      match = `<${tag}${attributes}>${built.code}</${tag}>`;
    }
    const key = `\u0000SECTION${sections.length}\u0000`;
    sections.push(match);
    return key;
  }).replace(/<!--[\s\S]*?-->/g, '');
  return shell.replace(/\u0000SECTION(\d+)\u0000/g, (_, index) => sections[Number(index)]);
}

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const result = compactHtml(source);
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist', 'widget.html'), result);
  console.log(`Frontend: ${Buffer.byteLength(source)} -> ${Buffer.byteLength(result)} bytes; ordinary code comments removed, license notices retained.`);
}

module.exports = { compactHtml };
