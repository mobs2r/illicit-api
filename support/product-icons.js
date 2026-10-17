'use strict';

// Original marks. These are not official game logos.
function icon(body) {
  return `<svg class="product-nav-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${body}</svg>`;
}

function mark(body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${body}</svg>`;
}

const vandambash = {
  // Block T: Tetris motif, drawn as plain squares, not the wordmark.
  favicon: mark(`<rect width="32" height="32" rx="4" fill="#070A12"/><path d="M4 6h24v6H16v14h-6V12H4z" fill="#F4F7FB"/><path d="M4 6h8v6H4z" fill="#E23D33"/><path d="M20 6h8v6h-8z" fill="#2F6FE0"/>`),
  nav: {
    tabNavigation: icon('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4-4M11 3v2M11 17v2M3 11h2M17 11h2"/>'),
    tabGames: icon('<path d="M8 4h4v4H8zM12 8h4v4h-4zM8 12h4v4H8zM4 8h4v4H4z"/>'),
    tabMusic: icon('<rect x="4" y="8" width="10" height="8" rx="1"/><path d="M14 10h6v7M7 16v3M11 16v3M6 19h6"/>'),
    tabProfiles: icon('<circle cx="12" cy="8" r="3"/><path d="M5 20c1-3 3-4 7-4s6 1 7 4M16 6h4v8h-4z"/>'),
    tabMarket: icon('<path d="M4 8h16v10H4zM8 8V6h8v2M7 18v2M17 18v2"/>'),
    tabInventory: icon('<path d="M5 9h14v11H5zM8 9V7h8v2M9 13h6"/>'),
    tabWiki: icon('<path d="M6 4h9l4 4v12H6zM15 4v4h4M8 12h7M8 15h5"/>'),
    tabAuction: icon('<path d="M5 7h8l2 3H7zM7 10v8h10M14 8l4 2-2 3"/>'),
    tabDownloads: icon('<path d="M12 4v9M8 10l4 4 4-4M5 18h14M8 18v2h8v-2"/>'),
    tabInfo: icon('<rect x="5" y="4" width="14" height="16" rx="1"/><path d="M8 8h8M8 12h8M8 16h5"/>')
  },
  // Arcade tiles use the same motifs at a larger size.
  games: {
    typing: icon('<path d="M7 3h4v4H7zM11 7h4v4h-4zM7 11h4v4H7zM15 11h4v4h-4z"/>'),
    pool: icon('<path d="M3 15h18v3H3zM6 15V9h3l2 3h2l2-3h3v6M8 9h2M14 9h2"/>'),
    pachinko: icon('<rect x="7" y="4" width="10" height="14" rx="2"/><path d="M10 8h4M12 8v4M9 20h6"/>'),
    roulette: icon('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 5v2M12 17v2M5 12h2M17 12h2"/>'),
    crash: icon('<path d="M4 18c4-1 6-6 8-10 2 2 5 3 8 2M14 6l2-2 2 3-3 1z"/>'),
    chess: icon('<path d="M9 20h6M10 16h4l1 4H9zM12 4v3M10 7h4l1 5H9z"/>'),
    feed: icon('<circle cx="8" cy="14" r="3"/><circle cx="15" cy="12" r="4"/><path d="M18 9l2-2M6 17l-1 2"/>'),
    place: icon('<path d="M4 4h6v6H4zM12 4h4v4h-4zM18 4h2v6h-2zM4 12h4v8H4zM10 12h8v4h-8zM10 18h5v2h-5z"/>'),
    rhythm: icon('<path d="M8 14l8-8 3 1-8 8zM7 16c-2 2-2 4 0 4s3-1 2-3M16 6l2 2"/>')
  }
};

const vandamebash = {
  // Anomaly spiral on a blue and yellow field. Not a studio logo.
  favicon: mark(`<rect width="32" height="32" rx="4" fill="#071018"/><path d="M0 20h32v12H0z" fill="#1B4F8A"/><path d="M0 0h32v8H0z" fill="#F5C518"/><path d="M16 10c4 0 6 2 6 5s-3 4-6 4-4-1-4-3 2-2 4-2" fill="none" stroke="#F4F7FB" stroke-width="1.6"/>`),
  nav: {
    tabNavigation: icon('<path d="M5 18V8M9 18V5M13 18v-6M17 18V7M21 18v-9"/>'),
    tabGames: icon('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3"/><path d="M12 5v2M9 8l1 1"/>'),
    tabMusic: icon('<path d="M6 16c2-6 4-8 6-8V6l6 2v8M8 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18 14a2 2 0 1 0 .01 0z"/>'),
    tabProfiles: icon('<circle cx="12" cy="12" r="7"/><path d="M12 8v4l3 2"/>'),
    tabMarket: icon('<path d="M4 14h16M6 14V8h12v6M8 8V6h8v2M9 17h6"/>'),
    tabInventory: icon('<path d="M6 9h12v11H6zM8 9l2-3h4l2 3M9 13h6"/>'),
    tabWiki: icon('<path d="M6 5h8l4 4v10H6zM14 5v4h4M8 12h6M8 15h4"/>'),
    tabAuction: icon('<path d="M5 8h14v3H5zM7 11v7h10v-7M9 15h6"/>'),
    tabDownloads: icon('<path d="M5 16c2-1 3-4 7-8 3 2 5 3 7 2M12 14v5M9 17l3 3 3-3"/>'),
    tabInfo: icon('<path d="M5 6h10l4 4v8H5zM8 12h7M8 15h5"/>')
  },
  games: {
    typing: icon('<path d="M5 16l3-8 2 5 2-6 2 7 2-4 3 6"/>'),
    pool: icon('<path d="M4 16l6-8M20 16L14 8M8 16h8M10 8l2 3 2-3"/>'),
    pachinko: icon('<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/><path d="M12 4v2M12 18v2"/>'),
    roulette: icon('<path d="M6 16c2-8 4-10 6-10s2 2 2 6M12 12h6"/>'),
    crash: icon('<path d="M3 18c4-2 6-8 8-12 3 4 6 5 10 3M14 5l3-1 1 3"/>'),
    chess: icon('<path d="M9 20h6M10 16h4l1 4H9zM12 5v3M8 14h8M14 8l3 2"/>'),
    feed: icon('<path d="M6 16c2-2 3-5 6-5s4 2 6 1c-1 3-3 5-6 5s-5-1-6-1zM8 12l-2-2"/>'),
    place: icon('<path d="M4 4h5v5H4zM11 4h5v5h-5zM18 4h2v8h-2zM4 11h7v9H4zM13 11h5v4h-5z"/>'),
    rhythm: icon('<path d="M7 16c3-7 5-9 8-9v8M9 16a2 2 0 1 0 0 3 2 2 0 0 0 0-3z"/>')
  }
};

const SETS = { vandambash, vandamebash };

function iconSet(id) {
  return SETS[id] || null;
}

module.exports = { iconSet };
