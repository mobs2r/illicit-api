(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ATLANTIS_ITEM_ART = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const escape = value => String(value || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const color = value => /^#[\da-f]{6}$/i.test(value) ? value : '#6fb7ff';
  // Each image is its own SVG document: gradient IDs cannot collide across cards.
  return function itemArt(item) {
    const c = color(item.color);
    const palette = (item.palette || [c,'#e1eaf6',c]).map(color);
    const sphere = `<circle cx="32" cy="32" r="25" fill="url(#sphere)"/><circle cx="23" cy="21" r="8" fill="#fff" opacity=".25"/>`;
    const mark = item.symbol ? `<text x="32" y="39" text-anchor="middle" font-family="Arial,sans-serif" font-size="${item.pool ? 20 : 23}" font-weight="bold" fill="${item.pool ? '#162538' : '#d6a847'}">${escape(item.symbol)}</text>` : '';
    let body = sphere + (item.pool ? '<circle cx="32" cy="32" r="13" fill="#faf5e8"/>' : '') + mark;
    if (item.slot === 'cue') body = `<g transform="rotate(-37 32 32)"><rect x="4" y="27" width="56" height="9" rx="4" fill="${c}"/><path d="M30 28H54V35H30Z" fill="#f4e1b6"/><path d="M55 28H59V35H55Z" fill="#72c9e5"/><path d="M8 29H28" stroke="#fff" opacity=".3"/></g>`;
    if (item.slot === 'felt') body = `<rect x="3" y="11" width="58" height="42" rx="7" fill="#152334" stroke="#8cacc3"/><rect x="8" y="16" width="48" height="32" rx="3" fill="${c}"/>` + [[9,17],[32,16],[55,17],[9,47],[32,48],[55,47]].map(([x,y])=>`<circle cx="${x}" cy="${y}" r="3" fill="#030b14"/>`).join('');
    if (item.slot === 'trail') body = palette.map((p,i)=>`<path d="M5 ${17+i*28/palette.length} C20 ${7+i*28/palette.length} 38 ${38+i*28/palette.length} 59 ${22+i*28/palette.length}" fill="none" stroke="${p}" stroke-width="${28/palette.length+1}"/>`).join('') + `<circle cx="53" cy="48" r="7" fill="${c}"/>`;
    if (item.slot === 'badge') body = `<path d="M32 4L54 14V34Q52 49 32 60Q12 49 10 34V14Z" fill="#15283f" stroke="${c}" stroke-width="2"/><text x="32" y="42" text-anchor="middle" font-family="Arial,sans-serif" font-size="31" fill="${c}">${escape(item.symbol)}</text>`;
    const highlight = item.pearlescent ? '#ffffff' : c;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><radialGradient id="sphere" cx="30%" cy="25%" r="85%"><stop stop-color="${highlight}"/><stop offset=".45" stop-color="${c}"/><stop offset="1" stop-color="#071323"/></radialGradient></defs>${body}</svg>`);
  };
}));
