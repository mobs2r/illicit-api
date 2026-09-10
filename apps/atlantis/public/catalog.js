(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ATLANTIS_CATALOG = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  return Object.freeze([
    { id: 'pearl', name: 'Pearl', slot: 'ball', price: 150, icon: '◉', color: '#e8e9df' },
    { id: 'tidal', name: 'Tidal Blue', slot: 'ball', price: 200, icon: '◉', color: '#3fafff' },
    { id: 'sunbeam', name: 'Sunbeam', slot: 'ball', price: 250, icon: '◉', color: '#ffcc4d' },
    { id: 'navigator', name: 'Navigator', slot: 'badge', price: 350, icon: '✦', color: '#67d8ef' },
    { id: 'trident', name: 'Trident', slot: 'badge', price: 500, icon: '🔱', color: '#ffcc4d' }
  ].map(Object.freeze));
}));
