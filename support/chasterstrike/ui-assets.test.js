'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const files={'extension.css':'extension.css','main.js':'extension-main.js','experience.js':'experience-ui.js','insights.js':'insights-ui.js','daily-tasks.js':'daily-tasks-ui.js','settings.js':'settings-ui.js','premier-art.js':'premier-art.js','premier-badge.js':'premier-badge.js','config.js':'extension-config.js'};

test('extension and config use content-versioned assets to avoid stale mixed UI bundles',()=>{
  for(const htmlFile of ['extension-main.html','extension-config.html']){
    const html=fs.readFileSync(path.join(__dirname,htmlFile),'utf8');
    const references=[...html.matchAll(/(?:src|href)="\/chaster-strike\/extension\/assets\/([^"?]+)([^\"]*)"/g)];
    assert.ok(references.length>=3);
    for(const [,asset,query] of references){
      assert.ok(files[asset],asset);
      const hash=crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,files[asset]),'utf8').replace(/\r\n/g,'\n')).digest('hex').slice(0,12);
      assert.equal(query,`?v=${hash}`,`Update ${htmlFile}'s ${asset} version after changing its contents`);
    }
  }
});
