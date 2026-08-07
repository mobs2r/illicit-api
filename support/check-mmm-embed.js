'use strict';

const fs = require('fs');

const indexHtml = fs.readFileSync('index.html', 'utf8');
const serverSource = fs.readFileSync('server.js', 'utf8');
const embed = fs.readFileSync('support/mmm-page-embed.html', 'utf8');

function assert(condition, message) {
  if (!condition) throw new Error(`mmm.page compatibility check failed: ${message}`);
}

assert(Buffer.byteLength(embed, 'utf8') < 5000, 'Code Embed fragment must stay below 5 KB');
assert(!/<\/?(?:html|head|body)\b/i.test(embed), 'Code Embed must be a fragment, not a nested document');
assert(/<iframe\b/i.test(embed), 'Code Embed must contain an iframe');
assert(/src="https:\/\/illicit\.up\.railway\.app\/\?embed=mmm"/i.test(embed), 'iframe must use the HTTPS Railway embed URL');
assert(/title="[^"]+"/i.test(embed), 'iframe must have an accessible title');
assert(/width:\s*100vw/i.test(embed) && /margin:[^;]*-50vw/i.test(embed), 'Code Embed must escape mmm.page canvas width');
assert(embed.includes("outer.searchParams.forEach"), 'Code Embed must forward naked and valued query routes');
assert(embed.includes("event.origin !== 'https://illicit.up.railway.app'"), 'outer route messages must verify the Railway origin');
assert(embed.includes("type !== 'omerta:route'"), 'Code Embed must mirror safe in-app route updates');
for (const match of embed.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) new Function(match[1]);

assert(indexHtml.includes("launchParams.get('embed') === 'mmm'"), 'application must recognize mmm embed mode');
assert(indexHtml.includes('.page-view .omerta-page-shell'), 'legacy inline Code Embeds need a viewport escape rule');
assert(indexHtml.includes('html.omerta-embed-mode .directory-widget'), 'iframe mode must fill its viewport');
assert(indexHtml.includes("window.open(url, 'omerta_auth'"), 'embedded OAuth must use a popup instead of replacing mmm.page');
assert(indexHtml.includes("event.origin !== apiOrigin"), 'embedded OAuth messages must verify their origin');
assert(indexHtml.includes("type: 'omerta-auth-complete'"), 'OAuth popup must notify the embedded application');
assert(indexHtml.includes("type: 'omerta:route'"), 'application must notify the outer shell when its route changes');
assert(serverSource.includes("https://*.mmm.page"), 'CSP must allow published mmm.page frames');
assert(serverSource.includes("https://illicit.page"), 'CSP must allow the custom mmm.page domain');
assert(serverSource.includes('app.use(compression('), 'Railway must compress the large application document');

console.log('mmm.page embed compatibility ok');
