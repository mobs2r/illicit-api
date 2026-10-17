"use strict";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function layout(title, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background:
        repeating-linear-gradient(0deg, rgba(255,255,255,0.03) 0 1px, transparent 1px 4px),
        #070806;
      color: #d7ff9a;
      font: 16px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    main { max-width: 880px; margin: 0 auto; padding: 28px 16px 64px; }
    header { display: flex; justify-content: space-between; gap: 16px; align-items: end; margin-bottom: 22px; }
    h1 { font-size: 22px; letter-spacing: 0.08em; margin: 0; text-transform: uppercase; }
    .stamp {
      border: 2px solid #ff3d7f;
      color: #ff3d7f;
      display: inline-block;
      padding: 4px 8px;
      transform: rotate(-6deg);
      font-weight: 700;
      letter-spacing: 0.14em;
    }
    a { color: #f4ff87; }
    form, .card, .login {
      background: #10140c;
      border: 1px solid #31401f;
      box-shadow: 6px 6px 0 #000;
      padding: 14px;
      margin: 12px 0;
    }
    label { display: block; margin: 10px 0 4px; }
    input, textarea {
      width: 100%;
      background: #070806;
      color: #d7ff9a;
      border: 1px solid #6d8a3a;
      padding: 10px;
      font: inherit;
    }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    button {
      background: #d7ff9a;
      color: #111;
      border: 0;
      min-height: 44px;
      padding: 10px 14px;
      font: inherit;
      font-weight: 700;
      cursor: pointer;
    }
    button.hot { background: #ff3d7f; color: #fff; }
    button.ghost { background: transparent; color: #d7ff9a; border: 1px solid #6d8a3a; }
    .band { display: inline-block; padding: 2px 6px; border: 1px solid currentColor; }
    .trusted { color: #d7ff9a; }
    .normal { color: #f4ff87; }
    .watch { color: #ffb020; }
    .review { color: #ff3d7f; }
    ul { padding-left: 18px; }
    .muted { color: #8ea36a; }
    @media (max-width: 700px) {
      header { display: block; }
      .stamp { margin-top: 12px; }
      .actions { display: grid; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <div>
        <h1>${escapeHtml(title)}</h1>
        <p class="muted">flag bin. other sites' writeups stay off this screen.</p>
      </div>
      <div class="stamp">FLAG ONLY</div>
    </header>
    ${body}
  </main>
</body>
</html>`;
}

function renderLogin(error) {
  const message = error ? `<p class="review">wrong key</p>` : "";
  return layout("trust desk", `
    ${message}
    <form class="login" method="post" action="/login">
      <label for="password">desk key</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required>
      <div class="actions"><button type="submit">open the bin</button></div>
    </form>
  `);
}

function renderList(cases, csrf) {
  const cards = cases.length ? cases.map((row) => `
    <article class="card">
      <p><span class="band ${escapeHtml(row.band)}">${escapeHtml(row.band)}</span>
         score ${escapeHtml(row.score)} · ${escapeHtml(row.status)}</p>
      <p class="muted">${escapeHtml(row.createdAt)} · ${escapeHtml(row.id.slice(0, 8))}</p>
      <ul>${(row.signals || []).map((signal) => `<li>${escapeHtml(signal.category)} · ${escapeHtml(signal.sourceKey)} · ${escapeHtml(signal.status)} · ${escapeHtml(signal.durationClass || "")}</li>`).join("")}</ul>
      <p><a href="/cases/${escapeHtml(row.id)}">open case</a></p>
    </article>
  `).join("") : `<p class="card">bin is empty</p>`;
  return layout("trust desk", `
    <form method="post" action="/logout"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><button class="ghost" type="submit">lock</button></form>
    ${cards}
  `);
}

function renderDetail(row, csrf, saved) {
  const savedLine = saved === "db"
    ? `<p>review status stored. still not a ban.</p>`
    : saved === "desk"
      ? `<p>saved on the desk. database review is not granted to this login.</p>`
      : "";
  const lines = (row.breakdown || []).map((line) => (
    `<li>${escapeHtml(line.category)} · ${escapeHtml(line.sourceKey)} · ${escapeHtml(line.status)} · ${escapeHtml(line.durationClass)} · ${escapeHtml(line.contribution)}</li>`
  )).join("");
  const audit = (row.audit || []).map((entry) => `<li>${escapeHtml(entry.at)} · ${escapeHtml(entry.action)}</li>`).join("");
  return layout("case", `
    ${savedLine}
    <p><a href="/cases">back to the bin</a></p>
    <article class="card">
      <p><span class="band ${escapeHtml(row.band)}">${escapeHtml(row.band)}</span>
         checker ${escapeHtml(row.score)} · stored ${escapeHtml(row.dbScore ?? "—")} · ${escapeHtml(row.status)}</p>
      <p>linked steam id<br><code>${escapeHtml(row.steamId64)}</code></p>
      <ul>${(row.signals || []).map((signal) => `<li>${escapeHtml(signal.category)} · ${escapeHtml(signal.sourceKey)} · ${escapeHtml(signal.status)} · ${escapeHtml(signal.durationClass || "")}</li>`).join("")}</ul>
      <p class="muted">checker breakdown</p>
      <ul>${lines}</ul>
      <p class="muted">desk trail</p>
      <ul>${audit}</ul>
      ${row.note ? `<p>note: ${escapeHtml(row.note)}</p>` : ""}
    </article>
    <form method="post" action="/cases/${escapeHtml(row.id)}">
      <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
      <label for="note">desk note</label>
      <textarea id="note" name="note" required minlength="3" maxlength="500" placeholder="what you decided, in your own words"></textarea>
      <p class="muted">None of these ban anyone. A global ban is a separate human act this desk cannot perform.</p>
      <div class="actions">
        <button type="submit" name="status" value="confirmed">flag stands</button>
        <button class="ghost" type="submit" name="status" value="dismissed">drop the flag</button>
        <button class="hot" type="submit" name="status" value="disputed">mark disputed</button>
      </div>
    </form>
  `);
}

module.exports = { escapeHtml, renderLogin, renderList, renderDetail, layout };
