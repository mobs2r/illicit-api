'use strict';
(function(root) {
  const art = typeof module === 'object' && module.exports ? require('./premier-art') : root.premierArt;
  const colors = ['#b0c3d9','#8cc6ff','#6a7dff','#c166ff','#f03cff','#eb4b4b','#ffd700'];
  const rgb = color => color.slice(1).match(/../g).map(channel => parseInt(channel,16));
  const hex = channels => '#' + channels.map(channel => Math.min(255,Math.round(channel)).toString(16).padStart(2,'0')).join('');
  const backgrounds = colors.map(color => {
    const tint = rgb(color);
    const svg = art.svg.replace(/#[a-fA-F0-9]{6}\b/g,gray => hex(rgb(gray).map((channel,i) => channel*tint[i]/255))).replace(/fill="white"/g,`fill="${color}"`);
    return typeof Buffer === 'function' ? Buffer.from(svg).toString('base64') : btoa(svg);
  });
  function premierBadge(value, x = 0, y = 0, width = 100, height = 40) {
    if (!Number.isInteger(value) || value < 1 || value > 50000) return '';
    const tier = Math.min(6, Math.floor(value / 5000)), color = colors[tier];
    const major = value >= 1000 ? String(Math.floor(value / 1000)) : String(value);
    const minor = value >= 1000 ? ',' + String(value % 1000).padStart(3, '0') : '';
    const digits = [...major].map(char=>({char,size:40*18/26,spacing:40*.1/26})).concat([...minor].map(char=>({char,size:40*14/26,spacing:40*.5/26})));
    const advance = digit => art.glyphs[digit.char].advance*digit.size/art.unitsPerEm+digit.spacing;
    const total = digits.reduce((sum,digit)=>sum+advance(digit),0);
    let cursor = (100-total)/2+40*5/26;
    const paths = digits.map(digit=>{
      const scale = digit.size/art.unitsPerEm;
      const path = `<path transform="translate(${cursor.toFixed(4)} 29.5) scale(${scale.toFixed(6)} -${scale.toFixed(6)})" d="${art.glyphs[digit.char].path}"/>`;
      cursor += advance(digit);return path;
    }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" x="${x}" y="${y}" width="${width}" height="${height}" viewBox="0 0 100 40" role="img" aria-label="Premier rating ${value}" data-tier-color="${color}"><title>Premier rating ${value.toLocaleString('en-US')}</title><image width="100" height="40" preserveAspectRatio="none" xlink:href="data:image/svg+xml;base64,${backgrounds[tier]}"/><g fill="#000" opacity=".7" transform="translate(1.54 1.54)">${paths}</g><g fill="${hex(rgb(color).map(channel=>channel*1.7))}">${paths}</g></svg>`;
  }
  if (typeof module === 'object' && module.exports) module.exports = { premierBadge };
  else root.premierBadge = premierBadge;
})(typeof globalThis === 'object' ? globalThis : this);
