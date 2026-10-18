'use strict';

// The nav, arcade previews, and favicon stay the Omerta marks.
// Only the :B1: emote image and the zap mark are original, and they differ by world.
function svg(body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" aria-hidden="true">${body}</svg>`;
}

const vandambash = {
  // Blue tile with a red B. Not the Steam emote.
  b1: svg('<rect width="32" height="32" rx="6" fill="#1E4B8C"/><rect x="3" y="3" width="26" height="26" rx="4" fill="none" stroke="#F4F7FB" stroke-width="2"/><path fill="#E23D33" d="M10 8h8a5 5 0 0 1 0 10h-4v6h-4V8zm4 3.2V15h3.4a1.9 1.9 0 0 0 0-3.8H14z"/>'),
  // Four-point spark. Not a lightning bolt.
  zap: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true"><path fill="#E23D33" d="M12 1.5 14.4 9.6 22.5 12 14.4 14.4 12 22.5 9.6 14.4 1.5 12 9.6 9.6Z"/></svg>',
  zapPath: 'M24 6l3.2 10.8L38 20l-10.8 3.2L24 34l-3.2-10.8L10 20l10.8-3.2z'
};

const vandamebash = {
  // Yellow disc with a blue B. Not the Steam emote.
  b1: svg('<circle cx="16" cy="16" r="15" fill="#1B4F8A"/><circle cx="16" cy="16" r="11" fill="#F5C518"/><path fill="#1B4F8A" d="M11.5 9h6.4a4.3 4.3 0 0 1 0 8.6H14.6V23h-3.1V9zm3.1 2.5v3.4h2.8a1.7 1.7 0 0 0 0-3.4h-2.8z"/>'),
  // Sun disc. Not a lightning bolt.
  zap: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="#F5C518"/><path stroke="#F5C518" stroke-width="2" stroke-linecap="round" d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.2 5.2l2.1 2.1M16.7 16.7l2.1 2.1M18.8 5.2l-2.1 2.1M7.3 16.7l-2.1 2.1"/></svg>',
  zapPath: 'M24 8a12 12 0 1 0 0.01 0z'
};

const SETS = { vandambash, vandamebash };

function iconSet(id) {
  return SETS[id] || null;
}

module.exports = { iconSet };
