'use strict';

const fs = require('fs');
const path = require('path');
const product = require('./deployed-product');
const { skinEmbed, manifestDocument } = require('./product-skin');

const root = path.join(__dirname, '..');
const embedFiles = [
  'support/mmm-page-embed.html',
  'support/neocities-embed.html',
  'support/tumblr-embed.html',
  'support/github-pages-embed.html',
  'support/cloudflare-pages-embed.html',
  'support/hot-page-embed.html',
  'support/static-host-embed.html'
];

if (require.main === module) {
  for (const relative of embedFiles) {
    const file = path.join(root, relative);
    fs.writeFileSync(file, skinEmbed(fs.readFileSync(file, 'utf8'), product));
  }
  fs.writeFileSync(path.join(root, 'manifest.webmanifest'), `${JSON.stringify(manifestDocument(product), null, 2)}\n`);
  console.log(`Branded embeds and manifest for ${product.id}`);
}

module.exports = { embedFiles };
