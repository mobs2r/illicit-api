'use strict';
(function(root) {
  const colors = ['#b0c3d9','#8cc6ff','#6a7dff','#c166ff','#f03cff','#eb4b4b','#ffd700'];
  function premierBadge(value, x = 0, y = 0, width = 100, height = 40) {
    if (!Number.isInteger(value) || value < 1 || value > 50000) return '';
    const color = colors[Math.min(6, Math.floor(value / 5000))];
    const major = value >= 1000 ? String(Math.floor(value / 1000)) : String(value);
    const minor = value >= 1000 ? ',' + String(value % 1000).padStart(3, '0') : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" x="${x}" y="${y}" width="${width}" height="${height}" viewBox="0 0 100 40" role="img" aria-label="Premier rating ${value}"><path d="M13 3H99L87 37H1Z" fill="#11151d"/><path d="M13 3H99L87 37H1Z" fill="${color}" opacity=".3"/><path d="M13 3H99L98 6H12ZM2 34H88L87 37H1Z" fill="${color}" opacity=".75"/><path d="M13 3H18L6 37H1ZM21 3H24L12 37H9" fill="${color}"/><text x="55" y="28" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-weight="900" font-style="italic" fill="${color}" stroke="#11151d" stroke-width=".35" paint-order="stroke"><tspan font-size="23">${major}</tspan><tspan font-size="18">${minor}</tspan></text></svg>`;
  }
  if (typeof module === 'object' && module.exports) module.exports = { premierBadge };
  else root.premierBadge = premierBadge;
})(typeof globalThis === 'object' ? globalThis : this);
