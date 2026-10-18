import { ADVISORY } from './responses.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const CSS = `
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; background: #100e0c; color: #e7d7b1; font: 15px/1.45 ui-monospace, "Cascadia Mono", monospace; }
  body::before { content: ""; position: fixed; inset: 0; pointer-events: none; background: repeating-linear-gradient(0deg, #0000, #0000 2px, #00000022 3px); }
  main { width: min(980px, calc(100% - 28px)); margin: 28px auto; }
  h1 { margin: 0 0 8px; font-size: 28px; letter-spacing: .08em; color: #d6ff4a; text-shadow: 3px 0 #ff4d6d; }
  p { color: #c8b89a; }
  form, table { background: #1a1612; border: 2px solid #d6ff4a; box-shadow: 6px 6px 0 #ff4d6d; padding: 16px; }
  label { display: block; margin-bottom: 8px; }
  input { width: min(360px, 100%); background: #0c0b09; color: #d6ff4a; border: 1px dashed #d6ff4a; padding: 8px; }
  button { margin-top: 12px; background: #d6ff4a; color: #16120c; border: 0; padding: 8px 14px; font: inherit; font-weight: 700; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 8px; border-bottom: 1px solid #3a3228; }
  .warn { color: #ffb4c0; }
  .logout { margin-top: 18px; }
`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}

export function loginPage(failed = false) {
  return page('Mushrum', `
    <h1>MUSHRUM // TRUST</h1>
    <p>Counts only. No names, no player ids.</p>
    <form method="post" action="/dash/login" autocomplete="off">
      <label>Admin password <input type="password" name="password" autocomplete="current-password" required></label>
      ${failed ? '<p class="warn">That password did not match.</p>' : ''}
      <button type="submit">Enter</button>
    </form>`);
}

export function countsPage(rows) {
  const bodyRows = rows.length
    ? rows.map(row => `<tr><td>${escapeHtml(row.product)}</td><td>${escapeHtml(row.day || '—')}</td><td>${escapeHtml(row.flagged_accounts)}</td><td>${escapeHtml(row.pending_review)}</td><td>${escapeHtml(row.cleared)}</td><td>${escapeHtml(row.confirmed)}</td></tr>`).join('')
    : '<tr><td colspan="6">No rolled-up trust counts yet.</td></tr>';
  return page('Mushrum counts', `
    <h1>MUSHRUM // COUNTS</h1>
    <p>${escapeHtml(ADVISORY)}</p>
    <table>
      <thead><tr><th>Product</th><th>Day</th><th>Flagged</th><th>Pending</th><th>Cleared</th><th>Confirmed</th></tr></thead>
      <tbody>${bodyRows}</tbody>
    </table>
    <form class="logout" method="post" action="/dash/logout"><button type="submit">Leave</button></form>`);
}
