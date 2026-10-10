// Riff Rush: a five-fret rhythm game for guitar controllers, keyboard and
// touch, with community beat maps. Songs are the player's own audio files.
import { root, context, notice, api, balance } from "./app.js";
import "./rhythm-core.js";
import "./rhythm-songs.js";
import { audioContext, heardClock, library, importAudioFile, loadAudio, renderDemo, renderSong, sfx, Player } from "./rhythm-audio.js";
import { InputManager, PRESETS, FRET_NAMES, KEY_DEFAULTS, detectPreset, isDolphinBar, isWindowsChromium, isXinputPad } from "./rhythm-input.js";

const C = globalThis.RhythmCore;
const Songs = globalThis.RhythmSongs;
// Clone Hero libraries and disc recognition load on first use.
let libraryModule = null;
const lib = () => (libraryModule ||= import("./rhythm-library.js"));
let discModule = null;
const discs = () => (discModule ||= import("./rhythm-disc.js").then(() => globalThis.RhythmDisc));
const PART_LABELS = { guitar: "Guitar", coop: "Co-op guitar", rhythm: "Rhythm", bass: "Bass", keys: "Keys" };
// The same SD card drawing as the cod.city menu.
const SD_ICON = `<svg viewBox="0 0 64 80" aria-hidden="true" focusable="false"><path d="M18 4h26l12 12v58H8V14Z"/><path d="M32 4v16h24M17 38h29v23H17Z"/><path d="M18 24v8m8-8v8m8-8v8m8-8v8"/></svg>`;
const LIST_CAP = 400;
export const FRET_COLORS = ["#2fd36b", "#ff4b5c", "#ffd23f", "#3a9bff", "#ff9933"];
const OPEN_COLOR = "#c77dff";
const DIFF_LABELS = { expert: "Expert", hard: "Hard", medium: "Medium", easy: "Easy" };
const SETTINGS_KEY = "riffrush.settings";
const DEFAULTS = { speed: 6, delay: 0, music: 0.9, effects: 0.45, noFail: true, style: "auto", motion: "auto", fx: 1, difficulty: "medium", previews: true, careerLocks: true };
// Modifiers. Ones that make a song easier (All taps) or change its timing
// (practice speed) turn a run into practice; the rest stay ranked.
const MODS = [
  ["hyperspeed", "Hyperspeed", "Notes fly in faster", true],
  ["mirror", "Mirror", "Green and orange swap sides", true],
  ["precision", "Precision", "Tighter timing window", true],
  ["allStrum", "All strums", "No hammer-ons, pull-offs or taps", true],
  ["allTaps", "All taps", "Every note can be tapped (practice only)", false],
];
const PRECISION_WINDOW = 0.045;
const reduceMotionQuery = matchMedia("(prefers-reduced-motion: reduce)");
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtTime = (s) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, "0")}`;
const fmtNum = (n) => Math.round(n).toLocaleString();
const local = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  },
};
export const settings = { ...DEFAULTS, ...local.get(SETTINGS_KEY, {}) };
settings.mods = { ...(settings.mods && typeof settings.mods === "object" ? settings.mods : {}) };
settings.practice = { speed: 1, loop: true, ...(settings.practice && typeof settings.practice === "object" ? settings.practice : {}) };
const modsOn = () => MODS.filter(([id]) => settings.mods[id]);
const unrankedMods = () => modsOn().filter(([, , , ranked]) => !ranked);
export const saveSettings = () => local.set(SETTINGS_KEY, settings);
const reducedMotion = () => settings.motion === "reduce" || (settings.motion === "auto" && reduceMotionQuery.matches) || settings.fx <= 0;
// Effect intensity 0..1.5 scales particles, shake, lights and menu motion.
const fxLevel = () => (reducedMotion() ? 0 : Math.max(0, Math.min(1.5, Number(settings.fx) || 0)));
function applyFxLevel() {
  const level = fxLevel();
  document.documentElement.style.setProperty("--rr-fx", String(level));
  document.body.classList.toggle("rr-still", level === 0);
}
// Restart an element's entrance animation (song changes, tab switches).
function enter(el) {
  if (!el) return;
  el.classList.remove("rr-enter");
  void el.offsetWidth;
  el.classList.add("rr-enter");
}
function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.max(0, Math.min(255, Math.round(amount < 0 ? v * (1 + amount) : v + (255 - v) * amount)));
  return `rgb(${ch(n >> 16)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
}

// Pre-rendered sprites: gems, glows and sparks are drawn once per look and
// scaled with drawImage, which is far cheaper than paths, gradients and
// shadowBlur every frame (and keeps software-rendered canvases smooth).
const sprites = new Map();
function sprite(key, w, h, paint) {
  let canvas = sprites.get(key);
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.width = Math.ceil(w);
    canvas.height = Math.ceil(h);
    paint(canvas.getContext("2d"), canvas.width, canvas.height);
    sprites.set(key, canvas);
  }
  return canvas;
}
const GEM_R = 48;
function gemSprite(color, kind, spNote) {
  return sprite(`gem|${color}|${kind}|${spNote ? 1 : 0}`, GEM_R * 3, GEM_R * 3, (ctx) => {
    ctx.translate(GEM_R * 1.5, GEM_R * 1.5);
    gemPath(ctx, 0, 0, GEM_R, color, kind, spNote);
  });
}
function glowSprite(color) {
  return sprite(`glow|${color}`, 128, 128, (ctx) => {
    const glow = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    glow.addColorStop(0, "rgba(255,255,255,0.9)");
    glow.addColorStop(0.3, color);
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 128, 128);
  });
}
function dotSprite(color) {
  return sprite(`dot|${color}`, 16, 16, (ctx) => {
    const dot = ctx.createRadialGradient(8, 8, 0, 8, 8, 8);
    dot.addColorStop(0, "#ffffff");
    dot.addColorStop(0.35, color);
    dot.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = dot;
    ctx.fillRect(0, 0, 16, 16);
  });
}
const alphaHex = (a) => Math.max(0, Math.min(255, Math.round(a * 255))).toString(16).padStart(2, "0");

export let input;
let songs = [];
let selected = null;
let view = "play";
let editorModule = null;
let lastToken = null;

export function mount() {
  input = new InputManager();
  root.innerHTML = `
  <div class="rr" id="rr">
    <div class="rr-backdrop" aria-hidden="true"><i></i><i></i><i></i><b></b></div>
    <nav class="rr-nav" role="tablist" aria-label="Riff Rush">
      <strong class="rr-logo"><span aria-hidden="true">♫</span> Riff Rush <i class="rr-eq" aria-hidden="true"><b></b><b></b><b></b><b></b></i></strong>
      <button role="tab" data-view="play" aria-selected="true">Play</button>
      <button role="tab" data-view="create" aria-selected="false">Beat Map Maker</button>
      <button role="tab" data-view="controller" aria-selected="false">Controller</button>
      <button role="tab" data-view="settings" aria-selected="false">Settings</button>
      <span class="rr-device" id="rrDevice" title="Last input used">⌨ Keyboard</span>
      <button class="rr-sd" id="rrSd" title="SD card: Clone Hero songs, discs and export" aria-label="SD card: Clone Hero songs, discs and export">${SD_ICON}</button>
      <button class="rr-icon" id="rrFull" title="Full screen" aria-label="Full screen">⛶</button>
    </nav>
    <section class="rr-view" data-panel="play">
      <aside class="rr-songs">
        <div class="rr-songs-head">
          <input id="rrSearch" type="search" placeholder="Search songs and charters" aria-label="Search songs">
          <div class="rr-import-row"><label class="rr-file-button">Import Clone Hero song<input id="rrImport" type="file" multiple accept=".chart,.mid,.midi,.sng,.ini,.ogg,.opus,.mp3,.wav,.m4a,.flac,.png,.jpg,.jpeg"></label><button class="rr-file-button" id="rrOpenSd" type="button">${SD_ICON}<span>Library</span></button></div>
        </div>
        <div id="rrList" class="rr-list" role="listbox" aria-label="Songs"></div>
      </aside>
      <article id="rrDetail" class="rr-detail"></article>
    </section>
    <div class="rr-pad-ask" id="rrPadAsk" role="alert" hidden></div>
    <section class="rr-view" data-panel="create" hidden><div id="rrEditor" class="rr-editor-host"><p class="rr-muted">Opening the Beat Map Maker…</p></div></section>
    <section class="rr-view" data-panel="controller" hidden><div id="rrController"></div></section>
    <section class="rr-view" data-panel="settings" hidden><div id="rrSettings"></div></section>
    <div class="rr-stage" id="rrStage" hidden>
      <canvas id="rrCanvas" aria-label="Riff Rush highway"></canvas>
      <div class="rr-touch" id="rrTouch" aria-hidden="true">${FRET_COLORS.map((c, i) => `<span data-lane="${i}" style="--fret:${c}"></span>`).join("")}</div>
      <div class="rr-overlay" id="rrPause" hidden>
        <div class="rr-card"><h2>Paused</h2><p class="rr-muted" id="rrPauseInfo"></p>
          <div class="rr-actions"><button class="primary" id="rrResume">Resume</button><button id="rrRestart">Restart</button><button id="rrQuit">Quit song</button></div></div>
      </div>
      <div class="rr-overlay" id="rrResults" hidden></div>
      <div class="rr-loading" id="rrLoading" hidden><div class="rr-spinner"></div><p id="rrLoadingText">Tuning the amps…</p></div>
    </div>
    <dialog class="rr-sd-dialog" id="rrSdDialog" aria-labelledby="rrSdTitle"></dialog>
  </div>`;
  document.body.classList.add("rr-body");
  applyFxLevel();
  reduceMotionQuery.addEventListener?.("change", applyFxLevel);
  root.querySelectorAll(".rr-nav [data-view]").forEach((tab) => tab.addEventListener("click", () => showView(tab.dataset.view)));
  document.getElementById("rrFull").addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => notice("Full screen is unavailable here."));
  });
  document.getElementById("rrSearch").addEventListener("input", renderList);
  for (const id of ["rrSd", "rrOpenSd"]) document.getElementById(id).addEventListener("click", openSd);
  document.getElementById("rrImport").addEventListener("change", (event) => importCloneHero([...event.target.files]).finally(() => (event.target.value = "")));
  // Redraw the Controller tab when the set of controllers changes, not on
  // every press (that would close the raw readout and reset the selects).
  let padSignature = "";
  input.on({
    any: (kind) => {
      if (kind !== "gamepad" || view !== "controller") return;
      const signature = input.pads().map((p) => `${p.index}:${p.id}`).join("|");
      if (signature === padSignature) return;
      padSignature = signature;
      renderController();
    },
  });
  setInterval(() => {
    askGuitar();
    const label = { keyboard: "⌨ Keyboard", guitar: "🎸 Guitar", touch: "☝ Touch" }[input.device];
    const el = document.getElementById("rrDevice");
    if (el && el.textContent !== label) el.textContent = label;
  }, 400);
  window.addEventListener("arcadecontext", () => {
    document.body.classList.toggle("atlantis", context.product === "atlantis");
    // Leaving the Riff Rush tab pauses the song rather than blocking the site.
    input.suspended = !context.active;
    if (game && !context.active && !game.paused && !game.finished) pause();
    if (!context.active) stopPreview();
    if (!game && context.token !== lastToken) {
      lastToken = context.token;
      renderDetail();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPreview();
    if (document.hidden && game && !game.paused && !game.finished) pause();
  });
  setupTouch();
  loadSongs();
}

export function showView(name, record) {
  if (game) return;
  view = name;
  if (name !== "play") stopPreview();
  root.querySelectorAll(".rr-nav [data-view]").forEach((tab) => tab.setAttribute("aria-selected", String(tab.dataset.view === name)));
  root.querySelectorAll(".rr-view").forEach((panel) => {
    panel.hidden = panel.dataset.panel !== name;
    if (!panel.hidden) enter(panel);
  });
  input.cancelCapture();
  if (name === "controller") renderController();
  if (name === "settings") renderSettings();
  if (name === "create") openEditor(record);
  if (name === "play") loadSongs();
}

async function openEditor(record) {
  try {
    editorModule ||= await import("./rhythm-editor.js");
    editorModule.mountEditor(document.getElementById("rrEditor"), {
      record,
      playtest: (chart, audio, diff) => playChart({ key: "playtest", kind: "local", chart, audioSha: audio, practice: true }, diff),
      saved: () => loadSongs(),
    });
  } catch (error) {
    document.getElementById("rrEditor").textContent = "The Beat Map Maker could not open.";
    notice(error.message);
  }
}
export function editChart(record) {
  showView("create", record);
}

// Song library: the built-in demo, charts saved on this device, and
// published community charts.
async function loadSongs() {
  // The built-in setlist: the demo, then the classics in difficulty order.
  const builtins = Songs.list()
    .sort((a, b) => a.tier - b.tier)
    .map((meta) => ({ key: meta.id, kind: "demo", chartId: meta.id, chart: Songs.chart(meta.id), ranked: true, hue: meta.hue, builtin: meta }));
  const demo = [{ key: "demo", kind: "demo", chartId: "demo", chart: C.demoChart(context.product), ranked: true }, ...builtins];
  const mine = (await library.listCharts())
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((record) => ({ key: "local:" + record.localId, kind: "local", record, chart: record.chart, audioSha: record.audioSha, guitarSha: record.guitarSha, chartId: record.remoteId && record.published ? record.remoteId : null, ranked: !!(record.remoteId && record.published) }));
  for (const song of mine) {
    const record = song.record;
    if (record.charts) {
      song.parts = Object.keys(record.charts);
      song.part = record.part && record.charts[record.part] ? record.part : song.parts[0];
      song.chart = record.charts[song.part] || record.chart;
    }
    if (record.art instanceof Blob) song.art = URL.createObjectURL(record.art);
  }
  const libraryEntries = await lib()
    .then((m) => m.listSongs())
    .catch(() => []);
  const linked = libraryEntries.map((entry) => ({
    key: "lib:" + entry.id,
    kind: "library",
    entry,
    meta: { title: entry.name, artist: entry.artist, charter: entry.charter, album: entry.album, year: entry.year, duration: (entry.songLength || 0) / 1000, bpm: 0, difficulties: {} },
    ranked: false,
  }));
  songs = [...demo, ...mine, ...linked];
  renderList();
  if (!selected || !songs.some((s) => s.key === selected.key)) select(songs[0]);
  else select(songs.find((s) => s.key === selected.key));
  try {
    const data = await api("/api/rhythm/charts");
    const known = new Set(mine.map((s) => s.chartId).filter(Boolean));
    const community = (data.charts || []).filter((c) => !known.has(c.id)).map((meta) => ({ key: "remote:" + meta.id, kind: "remote", chartId: meta.id, meta, ranked: true }));
    songs = [...demo, ...mine, ...linked, ...community];
    renderList();
  } catch (error) {
    if (error.status !== 404) notice("Community charts are unavailable right now. Your songs still work.");
  }
}
// Summaries are cached per chart so big libraries filter and redraw quickly.
const summaries = new WeakMap();
function songInfo(song) {
  if (song.chart) {
    let summary = summaries.get(song.chart);
    if (!summary) summaries.set(song.chart, (summary = C.chartSummary(song.chart)));
    return { title: song.chart.title, artist: song.chart.artist, charter: song.chart.charter, duration: summary.duration, bpm: summary.bpmMax, difficulties: summary.difficulties, art: song.art, hue: song.hue };
  }
  const m = song.meta;
  return { title: m.title, artist: m.artist, charter: m.charter, album: m.album, year: m.year, duration: m.duration, bpm: m.bpm, difficulties: m.difficulties || {}, art: song.art, hue: song.hue };
}
function renderList() {
  const list = document.getElementById("rrList");
  if (!list) return;
  const q = document.getElementById("rrSearch").value.trim().toLowerCase();
  const groups = [
    ["Built in", songs.filter((s) => s.kind === "demo")],
    ["Your charts", songs.filter((s) => s.kind === "local")],
    ["Clone Hero library", songs.filter((s) => s.kind === "library")],
    ["Community", songs.filter((s) => s.kind === "remote")],
  ];
  list.innerHTML = groups
    .map(([label, items]) => {
      const matches = items.filter((s) => {
        const info = songInfo(s);
        return !q || `${info.title} ${info.artist} ${info.charter} ${info.album || ""}`.toLowerCase().includes(q);
      });
      if (!matches.length && label !== "Your charts") return "";
      const shown = matches.slice(0, LIST_CAP);
      const more = matches.length - shown.length;
      const career = label === "Built in" && settings.careerLocks ? careerState() : null;
      const careerHtml = career ? `<div class="rr-career"><strong>Career · ${career.stars} / ${career.max} ★</strong><div>${career.next ? `${career.needed - career.stars} more ★ unlocks tier ${career.next}` : "Every tier unlocked"}</div><div class="rr-career-bar"><i style="--p:${Math.round((career.stars / Math.max(1, career.max)) * 100)}%"></i></div></div>` : "";
      return `<h3>${label}${items.length > 8 ? ` <small>${matches.length.toLocaleString()}</small>` : ""}</h3>${careerHtml}${
        shown.length
          ? shown
              .map((s, index) => {
                const info = songInfo(s);
                const best = local.get("riffrush.best", {})[s.key];
                const stars = best ? Math.max(...Object.values(best).map((b) => b.stars || 0)) : 0;
                const locked = careerLock(s);
                return `<button class="rr-song${selected?.key === s.key ? " active" : ""}${locked ? " locked" : ""}" role="option" aria-selected="${selected?.key === s.key}" data-key="${esc(s.key)}" style="--i:${Math.min(index, 14)}"><span class="rr-song-art" style="--hue:${info.hue ?? hash(info.title) % 360}">${info.art ? `<img src="${esc(info.art)}" alt="" loading="lazy">` : esc((info.title || "?").slice(0, 1))}</span><span class="rr-song-copy"><strong>${esc(info.title)}</strong><small>${esc(info.artist)} · ${fmtTime(info.duration)}</small></span><span class="rr-song-stars" aria-label="${locked ? `Locked: ${locked} stars to unlock` : `${stars} stars`}">${locked ? `🔒 ${locked}★` : stars ? "★".repeat(stars) : ""}</span></button>`;
              })
              .join("")
          : `<p class="rr-muted rr-empty">Make one in the Beat Map Maker or import a Clone Hero song.</p>`
      }${more > 0 ? `<p class="rr-muted rr-empty">${more.toLocaleString()} more · search to find them</p>` : ""}`;
    })
    .join("");
  list.querySelectorAll(".rr-song").forEach((button) =>
    button.addEventListener("click", () => {
      sfx("menu", settings.effects);
      select(songs.find((s) => s.key === button.dataset.key));
    }),
  );
}
// ---------------------------------------------------------------- career
// The built-in setlist unlocks tier by tier with stars earned on it (best run
// per song), like a classic career. Settings can switch locks off.
const CAREER_GATES = { 1: 0, 2: 0, 3: 4, 4: 8, 5: 12, 6: 16, 7: 21 };
// Stars still needed for a locked built-in, or 0.
function careerLock(song) {
  if (!settings.careerLocks || !song?.builtin) return 0;
  const state = careerState();
  return state.locked(song) ? state.gate(song.builtin.tier) - state.stars : 0;
}
function careerState() {
  const bests = local.get("riffrush.best", {});
  const builtins = songs.filter((s) => s.builtin);
  const stars = builtins.reduce((sum, s) => sum + Math.max(0, ...Object.values(bests[s.key] || {}).map((b) => b.stars || 0)), 0);
  const tiers = [...new Set(builtins.map((s) => s.builtin.tier))].sort((a, b) => a - b);
  const gate = (tier) => CAREER_GATES[tier] ?? Math.max(0, (tier - 2) * 4);
  const next = tiers.find((tier) => gate(tier) > stars);
  return { stars, max: builtins.length * 5, next, needed: next ? gate(next) : 0, locked: (song) => !!(settings.careerLocks && song?.builtin && gate(song.builtin.tier) > stars), gate };
}

function hash(text) {
  let h = 7;
  for (const ch of String(text)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}
async function select(song) {
  selected = song;
  schedulePreview(song);
  root.querySelectorAll(".rr-song").forEach((b) => {
    b.classList.toggle("active", b.dataset.key === song?.key);
    b.setAttribute("aria-selected", String(b.dataset.key === song?.key));
  });
  renderDetail();
  if (song?.kind === "library" && !song.loaded && !song.loading) loadLibrarySong(song);
  if (song?.kind === "remote" && !song.chart) {
    try {
      const data = await api("/api/rhythm/charts/" + song.chartId);
      song.chart = C.normalizeChart(data.chart);
      song.audioSha = song.chart.audio.sha256;
      if (selected === song) renderDetail();
    } catch (error) {
      notice(error.message);
    }
  }
}
// A linked-library song reads its chart and stems only when chosen.
async function loadLibrarySong(song, part = song.part || "guitar") {
  song.loading = true;
  song.error = "";
  try {
    const result = await (await lib()).loadSong(song.entry, { part });
    applyLoaded(song, result);
  } catch (error) {
    song.error = error.message || "This song could not be read.";
  } finally {
    song.loading = false;
    if (selected === song) renderDetail();
    renderList();
  }
}
function applyLoaded(song, result) {
  song.loaded = result;
  song.chart = result.chart;
  song.parts = result.parts;
  song.part = result.part;
  if (result.art) song.art = result.art;
  (result.warnings || []).forEach((w) => notice(w));
}
async function choosePart(song, part) {
  if (part === song.part) return;
  if (song.kind === "library") return loadLibrarySong(song, part);
  if (song.record?.charts?.[part]) {
    song.part = part;
    song.chart = song.record.charts[part];
    song.loaded = null;
    song.record.part = part;
    library.putChart(song.record).catch(() => {});
    renderDetail();
  }
}

// ---------------------------------------------------------------- practice
// Loop any run of sections at 50-100% speed. Practice never ranks or pays.
let practiceFor = null;
let practiceRange = { from: 0, to: 0 };
function practicePanel(song) {
  const sections = C.sectionRanges(song.chart);
  if (practiceRange.key !== song.key) practiceRange = { key: song.key, from: 0, to: Math.min(sections.length - 1, 1) };
  const option = (s, value) => `<option value="${s.index}" ${s.index === value ? "selected" : ""}>${esc(s.name)} · ${fmtTime(s.start)}</option>`;
  return `<section class="rr-practice" aria-label="Practice">
    <h3>Practice</h3>
    <div class="rr-practice-grid">
      <label>From <select id="rrPracticeFrom">${sections.map((s) => option(s, practiceRange.from)).join("")}</select></label>
      <label>To <select id="rrPracticeTo">${sections.map((s) => option(s, practiceRange.to)).join("")}</select></label>
      <label>Speed <input type="range" id="rrPracticeSpeed" min="0.5" max="1" step="0.05" value="${settings.practice.speed}"><output>${Math.round(settings.practice.speed * 100)}%</output></label>
      <label class="rr-toggle"><input type="checkbox" id="rrPracticeLoop" ${settings.practice.loop ? "checked" : ""}> Loop</label>
    </div>
    <div class="rr-practice-sections" aria-hidden="true">${sections.map((s) => `<i style="flex:${Math.max(0.5, s.end - s.start).toFixed(2)}" class="${s.index >= Math.min(practiceRange.from, practiceRange.to) && s.index <= Math.max(practiceRange.from, practiceRange.to) ? "on" : ""}" title="${esc(s.name)}"></i>`).join("")}</div>
    <button class="primary" id="rrPracticeStart">▶ Practice ${DIFF_LABELS[settings.difficulty] || ""}</button>
    <p class="rr-muted">Slower speeds also lower the pitch. Practice runs don't post scores or earn coins.</p>
  </section>`;
}
function wirePractice(el, song) {
  const from = el.querySelector("#rrPracticeFrom");
  if (!from) return;
  const to = el.querySelector("#rrPracticeTo");
  const update = () => {
    practiceRange.from = Number(from.value);
    practiceRange.to = Number(to.value);
    renderDetail();
  };
  from.addEventListener("change", update);
  to.addEventListener("change", update);
  el.querySelector("#rrPracticeSpeed").addEventListener("input", (e) => {
    settings.practice.speed = Number(e.target.value);
    e.target.nextElementSibling.textContent = Math.round(settings.practice.speed * 100) + "%";
    saveSettings();
  });
  el.querySelector("#rrPracticeLoop").addEventListener("change", (e) => ((settings.practice.loop = e.target.checked), saveSettings()));
  el.querySelector("#rrPracticeStart").addEventListener("click", () => startPractice(song, Math.min(practiceRange.from, practiceRange.to), Math.max(practiceRange.from, practiceRange.to)));
}
function startPractice(song, fromIndex, toIndex) {
  const sections = C.sectionRanges(song.chart);
  const first = sections[fromIndex] || sections[0];
  const last = sections[toIndex] || first;
  playChart(song, settings.difficulty, { practice: { fromTick: first.tick, toTick: last.endTick, name: first === last ? first.name : `${first.name} → ${last.name}`, speed: settings.practice.speed, loop: settings.practice.loop, sections: [fromIndex, toIndex] } });
}

async function renderDetail() {
  const el = document.getElementById("rrDetail");
  if (!el || !selected) return;
  const song = selected;
  const info = songInfo(song);
  const diffs = C.DIFFICULTIES.filter((d) => info.difficulties[d]);
  if (!diffs.includes(settings.difficulty)) settings.difficulty = diffs.includes("medium") ? "medium" : diffs[0];
  const best = local.get("riffrush.best", {})[song.key] || {};
  if (song.kind === "library" && !song.chart) {
    el.innerHTML = `<div class="rr-hero" style="--hue:${hash(info.title) % 360}"><div class="rr-hero-cover"><b class="rr-disc" aria-hidden="true"></b><div class="rr-hero-art" aria-hidden="true"><span>${esc((info.title || "?").slice(0, 1))}</span><i></i><i></i><i></i></div></div>
      <div><p class="rr-kicker">Clone Hero library</p><h2>${esc(info.title)}</h2><p class="rr-artist">${esc(info.artist)}</p><p class="rr-muted">${[info.album, info.year, info.charter ? "charted by " + info.charter : ""].filter(Boolean).map(esc).join(" · ")}</p></div></div>
      ${song.error ? `<div class="rr-audio-needed"><p>${esc(song.error)}</p><button id="rrRetry">Try again</button></div>` : `<p class="rr-muted rr-loading-line"><span class="rr-spinner small"></span> Reading the chart and stems…</p>`}`;
    el.querySelector("#rrRetry")?.addEventListener("click", () => loadLibrarySong(song));
    if (el.dataset.song !== song.key) {
      el.dataset.song = song.key;
      enter(el);
    }
    return;
  }
  const lockedBy = careerLock(song);
  if (lockedBy) {
    const state = careerState();
    el.innerHTML = `<div class="rr-hero" style="--hue:${info.hue ?? hash(info.title) % 360}"><div class="rr-hero-cover"><b class="rr-disc" aria-hidden="true"></b><div class="rr-hero-art" aria-hidden="true"><span>🔒</span><i></i><i></i><i></i></div></div>
      <div><p class="rr-kicker">Tier ${song.builtin.tier} · ${esc(song.builtin.tierLabel)}</p><h2>${esc(info.title)}</h2><p class="rr-artist">${esc(info.artist)}</p></div></div>
      <div class="rr-locked"><p><strong>Earn ${lockedBy} more ★ to unlock this tier.</strong> You have ${state.stars} ★ across the built-in setlist; replay earlier songs on a higher difficulty for more.</p>
      <div class="rr-career-bar"><i style="--p:${Math.round((state.stars / Math.max(1, state.gate(song.builtin.tier))) * 100)}%"></i></div>
      <p class="rr-muted">Just want to play? Turn off career locks in Settings.</p></div>`;
    if (el.dataset.song !== song.key) {
      el.dataset.song = song.key;
      enter(el);
    }
    return;
  }
  const needsAudio = song.kind !== "demo" && song.kind !== "library" && !(song.audioSha && (await library.getAudio(song.audioSha)));
  if (selected !== song) return;
  const audioName = song.chart?.audio?.name || song.meta?.audioName || "the song";
  el.innerHTML = `
    <div class="rr-hero" style="--hue:${info.hue ?? hash(info.title) % 360}">
      <div class="rr-hero-cover"><b class="rr-disc" aria-hidden="true"></b><div class="rr-hero-art" aria-hidden="true">${info.art ? `<img src="${esc(info.art)}" alt="">` : `<span>${esc((info.title || "?").slice(0, 1))}</span>`}<i></i><i></i><i></i></div></div>
      <div><p class="rr-kicker">${song.builtin ? `Built in · Tier ${song.builtin.tier} · ${esc(song.builtin.tierLabel)}` : song.kind === "demo" ? "Built-in demo" : song.kind === "library" ? "Clone Hero library · practice" : song.kind === "local" ? (song.ranked ? "Your published chart" : song.record?.source === "clonehero" ? "Imported Clone Hero song · practice" : "Your chart · practice") : "Community chart"}</p>
      <h2>${esc(info.title)}</h2><p class="rr-artist">${esc(info.artist)}</p>
      <p class="rr-muted">${fmtTime(info.duration)} · ${song.builtin && song.builtin.bpmMin !== song.builtin.bpmMax ? `${Math.round(song.builtin.bpmMin)}→${Math.round(song.builtin.bpmMax)}` : Math.round(info.bpm)} BPM${song.builtin ? ` · ${esc(song.builtin.genre)}` : info.charter ? ` · charted by ${esc(info.charter)}` : ""}</p>
      ${song.builtin ? `<p class="rr-credit">${esc(song.builtin.work)} · ${esc(song.builtin.credit)}</p>` : ""}</div>
    </div>
    ${song.parts?.length > 1 ? `<div class="rr-parts" role="radiogroup" aria-label="Instrument">${song.parts.map((part) => `<button role="radio" aria-checked="${part === song.part}" data-part="${part}">${PART_LABELS[part] || part}</button>`).join("")}</div>` : ""}
    <div class="rr-diffs" role="radiogroup" aria-label="Difficulty">${diffs
      .map((d, i) => `<button role="radio" aria-checked="${d === settings.difficulty}" data-diff="${d}" style="--i:${i}"><span class="rr-diff-dots" aria-hidden="true">${"<i></i>".repeat(4 - C.DIFFICULTIES.indexOf(d))}</span><strong>${DIFF_LABELS[d]}</strong><small>${info.difficulties[d].notes} notes</small>${best[d] ? `<em>${"★".repeat(best[d].stars)}${best[d].fc ? " FC" : ""}</em>` : ""}</button>`)
      .join("")}</div>
    <div class="rr-mods" role="group" aria-label="Modifiers">${MODS.map(([id, label, hint]) => `<button type="button" class="rr-mod" data-mod="${id}" aria-pressed="${!!settings.mods[id]}" title="${esc(hint)}">${label}</button>`).join("")}</div>
    ${best[settings.difficulty] ? `<p class="rr-best">Your best: <strong>${fmtNum(best[settings.difficulty].score)}</strong> · ${Math.round(best[settings.difficulty].accuracy * 100)}%</p>` : ""}
    ${needsAudio ? `<div class="rr-audio-needed"><p><strong>Bring your own copy of ${esc(audioName)}.</strong> Songs are never uploaded, so pick the audio file on this device once and Riff Rush remembers it.</p><label class="rr-file-button primary">Choose audio file<input type="file" id="rrAudioPick" accept="audio/*,.ogg,.opus"></label></div>` : ""}
    <div class="rr-actions">
      <button class="primary rr-play" id="rrPlay" ${needsAudio ? "disabled" : ""}><span>▶ Play ${DIFF_LABELS[settings.difficulty] || ""}</span></button>
      <button id="rrPracticeOpen" aria-expanded="${practiceFor === song.key}" ${needsAudio ? "disabled" : ""}>Practice</button>
      ${song.chart ? `<button id="rrEdit">${song.kind === "local" ? "Edit chart" : "Remix in Beat Map Maker"}</button>` : ""}
      ${song.kind === "local" ? `<button id="rrExport" title="Save as a Clone Hero song folder (SD card, USB stick or Clone Hero's songs folder)">${SD_ICON} Export</button><button id="rrDelete" class="rr-danger">Delete</button>` : ""}
    </div>
    ${practiceFor === song.key && song.chart ? practicePanel(song) : ""}
    <p class="rr-muted rr-reward-note">${unrankedMods().length && song.ranked ? `${unrankedMods().map(([, label]) => label).join(", ")} is on, so runs are practice.` : song.ranked ? (context.token ? "Ranked: earn coins and post scores on this chart." : "Sign in to earn coins and post scores.") : "Practice chart: publish it from the Beat Map Maker to rank it."}</p>
    ${song.chartId ? `<section class="rr-board"><h3>Top scores · ${DIFF_LABELS[settings.difficulty]}</h3><ol id="rrBoard"><li class="rr-muted">Loading…</li></ol></section>` : ""}`;
  if (el.dataset.song !== song.key) {
    el.dataset.song = song.key;
    enter(el);
  }
  el.querySelectorAll("[data-diff]").forEach((b) =>
    b.addEventListener("click", () => {
      settings.difficulty = b.dataset.diff;
      saveSettings();
      sfx("menu", settings.effects);
      renderDetail();
    }),
  );
  el.querySelector("#rrPlay")?.addEventListener("click", () => playChart(song, settings.difficulty));
  el.querySelectorAll("[data-mod]").forEach((b) =>
    b.addEventListener("click", () => {
      settings.mods[b.dataset.mod] = !settings.mods[b.dataset.mod];
      // All taps and All strums contradict each other.
      if (settings.mods.allTaps && settings.mods.allStrum) settings.mods[b.dataset.mod === "allTaps" ? "allStrum" : "allTaps"] = false;
      saveSettings();
      sfx("menu", settings.effects);
      renderDetail();
    }),
  );
  el.querySelector("#rrPracticeOpen")?.addEventListener("click", () => {
    practiceFor = practiceFor === song.key ? null : song.key;
    renderDetail();
  });
  wirePractice(el, song);
  el.querySelectorAll("[data-part]").forEach((b) => b.addEventListener("click", () => (sfx("menu", settings.effects), choosePart(song, b.dataset.part))));
  el.querySelector("#rrExport")?.addEventListener("click", () => openSd("export"));
  el.querySelector("#rrEdit")?.addEventListener("click", () => editChart(song.kind === "local" ? song.record : { chart: song.chart, audioSha: song.audioSha }));
  el.querySelector("#rrDelete")?.addEventListener("click", async () => {
    if (!confirm(`Delete “${info.title}” from this device?${song.record.remoteId ? " The published copy stays online until you unpublish it in the Beat Map Maker." : ""}`)) return;
    await library.deleteChart(song.record.localId);
    selected = null;
    loadSongs();
  });
  el.querySelector("#rrAudioPick")?.addEventListener("change", async (event) => {
    try {
      const audio = await importAudioFile(event.target.files[0]);
      const expected = song.chart?.audio;
      if (expected?.sha256 && expected.sha256 !== audio.sha256) {
        const drift = Math.abs((expected.duration || 0) - audio.duration);
        notice(drift > 1.5 ? `That file is ${drift.toFixed(1)}s different from the charted audio, so notes may drift.` : "That is a different copy of the song; timing should still line up.");
      }
      song.audioSha = audio.sha256;
      if (song.record) {
        song.record.audioSha = audio.sha256;
        await library.putChart(song.record);
      } else local.set("riffrush.audioFor." + song.chartId, audio.sha256);
      renderDetail();
    } catch (error) {
      notice(error.message || "That audio file could not be read.");
    }
  });
  if (song.kind === "remote" && !song.audioSha) {
    const remembered = local.get("riffrush.audioFor." + song.chartId, "");
    if (remembered && (await library.getAudio(remembered))) {
      song.audioSha = remembered;
      return renderDetail();
    }
  }
  if (song.chartId) loadBoard(song.chartId, settings.difficulty);
}
async function loadBoard(chartId, diff) {
  const board = document.getElementById("rrBoard");
  try {
    const data = await api(`/api/rhythm/charts/${chartId}/scores?difficulty=${diff}`);
    if (!board.isConnected) return;
    board.innerHTML = (data.scores || []).length
      ? data.scores.map((s, i) => `<li><span class="rr-rank">${i + 1}</span>${s.avatar ? `<img src="${esc(s.avatar)}" alt="" width="22" height="22">` : `<i class="rr-avatar"></i>`}<span class="rr-name">${esc(s.username || "Player")}</span><span class="rr-stars">${"★".repeat(s.stars)}${s.fullCombo ? " FC" : ""}</span><strong>${fmtNum(s.score)}</strong></li>`).join("")
      : `<li class="rr-muted">No scores yet. Be the first.</li>`;
  } catch {
    if (board.isConnected) board.innerHTML = `<li class="rr-muted">Scores are unavailable right now.</li>`;
  }
}

// Clone Hero songs: a song folder's files, a .sng package, or notes.chart /
// notes.mid with its audio. Several songs at once join the linked library.
async function importCloneHero(files) {
  if (!files.length) return;
  try {
    notice("Reading the song…");
    const result = await (await lib()).importFiles(files);
    if (result.multiple) {
      notice(`Added ${result.songs.length} songs to your Clone Hero library.${result.reloadNote ? " " + result.reloadNote : ""}`);
      return loadSongs();
    }
    notice(`Imported “${result.chart.title}”${result.backing || result.instrument ? "" : ". Add its audio from the song page"}.`);
    selected = { key: "local:" + result.record.localId };
    loadSongs();
  } catch (error) {
    notice(error.message || "That song could not be imported.");
  }
}

// ---------------------------------------------------------------- SD card
// One place for local files, like the cod.city SD card: linked Clone Hero
// libraries, Guitar Hero discs the player owns, and exporting charts back out.
let sdBusy = "";
async function openSd(focus) {
  const dialog = document.getElementById("rrSdDialog");
  if (!dialog) return;
  if (!dialog.open) dialog.showModal();
  await renderSd();
  if (focus === "export") dialog.querySelector("#rrSdExport")?.scrollIntoView({ block: "nearest" });
}
function savedDiscs() {
  return local.get("riffrush.discs", []);
}
async function renderSd() {
  const dialog = document.getElementById("rrSdDialog");
  if (!dialog?.open) return;
  const m = await lib();
  const folders = await m.listFolders().catch(() => []);
  const linkedOk = m.supportsLinkedFolders();
  const record = selected?.kind === "local" ? selected.record : null;
  const discList = savedDiscs();
  dialog.innerHTML = `
    <header class="rr-sd-head"><span class="rr-sd-chip">${SD_ICON}</span><div><small>SD CARD</small><h2 id="rrSdTitle">Local files</h2></div><button class="rr-sd-close" data-sd="close" aria-label="Close">×</button></header>
    <div class="rr-sd-body">
      <section>
        <h3>Clone Hero songs</h3>
        <p class="rr-muted">Link the folder your Clone Hero songs live in (song folders with notes.chart or notes.mid, and .sng packages). Riff Rush reads them in place: nothing is copied or uploaded.</p>
        <div class="rr-sd-actions">
          ${linkedOk ? `<button class="primary" data-sd="link">Link songs folder</button>` : ""}
          <label class="rr-file-button${linkedOk ? "" : " primary"}">${linkedOk ? "Pick a folder once" : "Choose songs folder"}<input type="file" id="rrSdPick" webkitdirectory multiple></label>
          <label class="rr-file-button">Import songs or .sng<input type="file" id="rrSdFiles" multiple accept=".chart,.mid,.midi,.sng,.ini,.ogg,.opus,.mp3,.wav,.m4a,.flac,.png,.jpg,.jpeg"></label>
        </div>
        ${sdBusy ? `<p class="rr-sd-progress" role="status"><span class="rr-spinner small"></span> ${esc(sdBusy)}</p>` : ""}
        <ul class="rr-sd-list">${folders.map((f) => `<li><strong>${esc(f.name)}</strong><span>${f.songCount.toLocaleString()} songs${f.kind === "picked" ? " · picked" : ""}${f.available ? "" : " · pick again"}${f.needsPermission ? " · needs permission" : ""}</span><span class="rr-sd-row-actions">${f.needsPermission ? `<button data-sd="allow" data-folder="${esc(f.id)}">Allow</button>` : ""}${f.kind === "handle" ? `<button data-sd="rescan" data-folder="${esc(f.id)}">Rescan</button>` : ""}<button data-sd="unlink" data-folder="${esc(f.id)}">Remove</button></span></li>`).join("") || `<li class="rr-muted">No library linked yet.</li>`}</ul>
      </section>
      <section>
        <h3>Guitar Hero discs</h3>
        <p class="rr-muted">Read your own discs: pick an extracted disc folder (Dolphin: right-click the game → Extract Entire Disc, or a PS2/PS3/Xbox 360 dump) or a disc image. Only headers are read, on this device.</p>
        <div class="rr-sd-actions">
          <label class="rr-file-button">Choose disc folder<input type="file" id="rrSdDisc" webkitdirectory multiple></label>
          <label class="rr-file-button">Choose disc image<input type="file" id="rrSdImage" accept=".iso,.wbfs,.rvz,.wia,.gcm" multiple></label>
        </div>
        <ul class="rr-sd-list rr-sd-discs">${discList.map((d, i) => `<li><strong>${esc(d.label)}</strong><span>${esc(d.platformName)}${d.id ? " · " + esc(d.id) : ""}${d.songFiles ? ` · ${d.songFiles} song files` : ""}</span><p>${esc(d.status)}</p><span class="rr-sd-row-actions"><button data-sd="forget-disc" data-index="${i}">Forget</button></span></li>`).join("") || `<li class="rr-muted">No discs read yet.</li>`}</ul>
      </section>
      <section id="rrSdExport">
        <h3>Export</h3>
        ${record ? `<p class="rr-muted">Save <strong>${esc(record.chart?.title || "this chart")}</strong> as a Clone Hero song folder (notes.chart, song.ini and its audio) to an SD card, a USB stick or Clone Hero's songs folder.</p>
          <div class="rr-sd-actions">${"showDirectoryPicker" in window ? `<button class="primary" data-sd="export-folder">Save to folder or SD card</button>` : ""}<button data-sd="export-zip">Download .zip</button></div>` : `<p class="rr-muted">Choose one of your charts or imported songs in the song list to export it as a Clone Hero song.</p>`}
      </section>
    </div>`;
  dialog.querySelector("#rrSdPick").addEventListener("change", (e) => sdTask("Reading the folder…", async () => {
    const r = await m.addPickedFiles(e.target.files, { onProgress: (p) => sdProgress(`Found ${p.songs} songs…`) });
    notice(`Found ${r.songs.length} songs.${r.reloadNote ? " " + r.reloadNote : ""}`);
  }));
  dialog.querySelector("#rrSdFiles").addEventListener("change", (e) => sdTask("Importing…", () => importCloneHero([...e.target.files])));
  dialog.querySelector("#rrSdDisc").addEventListener("change", (e) => sdTask("Reading the disc…", async () => {
    const D = await discs();
    const entries = [...e.target.files].map((file) => ({ path: (file.webkitRelativePath || file.name).replace(/\\/g, "/"), file }));
    rememberDiscs(await D.identifyFolders(entries));
  }));
  dialog.querySelector("#rrSdImage").addEventListener("change", (e) => sdTask("Reading the image…", async () => {
    const D = await discs();
    const found = [];
    for (const file of e.target.files) found.push((await D.identifyImageFile(file).catch(() => null)) || { label: file.name, platformName: "Disc", status: "Not a disc image Riff Rush recognises.", kind: "other" });
    rememberDiscs(found);
  }));
}
function rememberDiscs(found) {
  if (!found.length) return notice("No game disc was found there. Pick the folder that contains sys/ and files/ (Wii), PS3_GAME, or SYSTEM.CNF.");
  const keep = savedDiscs().filter((d) => !found.some((f) => f.label === d.label && f.id === d.id));
  local.set("riffrush.discs", [...found.map(({ label, platformName, id, songFiles, status, kind }) => ({ label, platformName, id, songFiles, status, kind })), ...keep].slice(0, 20));
  notice(found.map((d) => d.label).join(", ") + (found.length === 1 ? " read." : " read."));
}
function sdProgress(text) {
  sdBusy = text;
  const line = document.querySelector("#rrSdDialog .rr-sd-progress");
  if (line) line.lastChild.textContent = " " + text;
}
async function sdTask(label, fn) {
  sdBusy = label;
  await renderSd();
  try {
    await fn();
  } catch (error) {
    if (error?.name !== "AbortError") notice(error.message || "That did not work.");
  } finally {
    sdBusy = "";
    await renderSd();
    loadSongs();
  }
}
document.addEventListener("click", (event) => {
  const button = event.target.closest?.("#rrSdDialog [data-sd]");
  const dialog = document.getElementById("rrSdDialog");
  if (event.target === dialog) return dialog.close();
  if (!button) return;
  const action = button.dataset.sd;
  const folder = button.dataset.folder;
  if (action === "close") return dialog.close();
  lib().then((m) => {
    if (action === "link") sdTask("Scanning your songs…", () => m.linkFolder({ onProgress: (p) => sdProgress(`Scanning… ${p.songs.toLocaleString()} songs in ${p.folders.toLocaleString()} folders`) }));
    if (action === "rescan") sdTask("Rescanning…", () => m.rescanFolder(folder, { onProgress: (p) => sdProgress(`Rescanning… ${p.songs.toLocaleString()} songs`) }));
    if (action === "allow") sdTask("Asking for access…", () => m.requestFolderPermission(folder));
    if (action === "unlink") sdTask("Removing…", () => m.unlinkFolder(folder));
    if (action === "forget-disc") {
      const list = savedDiscs();
      list.splice(Number(button.dataset.index), 1);
      local.set("riffrush.discs", list);
      renderSd();
    }
    const record = selected?.record;
    if (action === "export-folder" && record) sdTask("Exporting…", async () => notice(`Saved “${(await m.exportCloneHeroFolder(record)).folder}”.`));
    if (action === "export-zip" && record)
      sdTask("Packing…", async () => {
        const { blob, filename } = await m.exportCloneHeroZip(record);
        const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: filename });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      });
  });
});

// ---------------------------------------------------------------- gameplay
let game = null;

export async function playChart(song, diff, options = {}) {
  if (game) return;
  stopPreview();
  const stage = document.getElementById("rrStage");
  const loading = document.getElementById("rrLoading");
  stage.hidden = false;
  loading.hidden = false;
  document.getElementById("rrResults").hidden = true;
  document.getElementById("rrPause").hidden = true;
  document.body.classList.add("rr-playing");
  audioContext();
  try {
    let chart = song.chart;
    let buffer = null;
    let guitar = null;
    if (chart.audio.builtin) {
      document.getElementById("rrLoadingText").textContent = "Tuning the amps…";
      const demo = chart.audio.builtin === "demo" ? await renderDemo(C.demoSong()) : await renderSong(Songs.score(chart.audio.builtin));
      buffer = demo.main;
      guitar = demo.guitar;
    } else if (song.kind === "library" || song.record?.stemShas) {
      // Clone Hero songs: every stem except the played part is mixed into one
      // backing track; the part's own stem drops out on misses.
      document.getElementById("rrLoadingText").textContent = "Mixing the stems…";
      if (!song.loaded) applyLoaded(song, song.kind === "library" ? await (await lib()).loadSong(song.entry, { part: song.part || "guitar" }) : await (await lib()).loadRecord(song.record, { part: song.part }));
      chart = song.chart;
      buffer = song.loaded.backing;
      guitar = song.loaded.instrument;
      if (!buffer && !guitar) throw new Error("No audio was found for this song.");
      if (!buffer) [buffer, guitar] = [guitar, null];
    } else {
      document.getElementById("rrLoadingText").textContent = "Loading your audio…";
      buffer = song.audioSha ? await loadAudio(song.audioSha) : null;
      if (song.guitarSha) guitar = await loadAudio(song.guitarSha);
      if (!buffer) throw new Error("Choose this song's audio file first.");
    }
    let ticket = null;
    const practice = options.practice || null;
    if (song.ranked && song.chartId && context.token && !song.practice && !practice && !unrankedMods().length) {
      try {
        ticket = await api("/api/rhythm/runs/start", { chartId: song.chartId, difficulty: diff });
      } catch (error) {
        notice(error.status === 401 ? "Sign in to earn coins. This run is practice." : error.message + " This run is practice.");
      }
    }
    startGame({ song, chart, diff, buffer, guitar, ticket, practice });
  } catch (error) {
    notice(error.message || "The song could not start.");
    closeStage();
  } finally {
    loading.hidden = true;
  }
}

function inputStyle() {
  if (settings.style === "strum") return false;
  if (settings.style === "tap") return true;
  return input.device !== "guitar";
}

function sessionOptions() {
  return {
    tapStyle: !!settings.mods.allTaps || (!settings.mods.allStrum && inputStyle()),
    allStrum: !!settings.mods.allStrum,
    window: settings.mods.precision ? PRECISION_WINDOW : undefined,
    noFail: settings.noFail,
  };
}
function startGame({ song, chart, diff, buffer, guitar, ticket, practice = null }) {
  const fullChart = chart;
  if (settings.mods.mirror) chart = C.mirrorChart(chart);
  if (practice) chart = C.sliceChart(chart, practice.fromTick, practice.toTick);
  const session = new C.Session(chart, diff, sessionOptions());
  if (!session.notes.length) {
    notice("There are no notes in that part on this difficulty.");
    return closeStage();
  }
  const player = new Player(buffer, guitar);
  player.rate = practice ? Math.max(0.5, Math.min(1, practice.speed || 1)) : 1;
  player.setVolume(settings.music);
  const first = session.notes[0]?.time ?? 0;
  const last = session.notes.reduce((end, n) => Math.max(end, n.end, n.time), 0);
  // Count in about two seconds of real time before the first note.
  const startAt = practice ? Math.max(-2.6, first - 2.2 * player.rate) : -Math.max(0, 2.6 - first);
  const canvas = document.getElementById("rrCanvas");
  game = {
    song, chart, fullChart, diff, session, player, ticket, practice, startAt, loops: [], canvas, ctx: canvas.getContext("2d"),
    tm: C.tempoMap(chart), last, paused: false, finished: false, startedAt: performance.now(),
    fx: { particles: [], rings: [], flashes: new Float32Array(6), press: new Float32Array(6), banners: [], shake: 0, spGlow: 0, beatPulse: 0, lastBeat: -1, score: 0, rockShown: 0.5, missFlash: 0 },
    stars: Array.from({ length: 90 }, () => ({ x: Math.random(), y: Math.random(), z: Math.random() })),
  };
  game.now = () => game.player.heard() - settings.delay / 1000;
  input.enabled = true;
  input.reset();
  input.on({
    frets: (mask, age = 0) => {
      if (!game || game.paused || game.finished) return;
      const pressed = mask & ~game.session.frets;
      for (let i = 0; i < 5; i++) if (pressed & (1 << i)) game.fx.press[i] = 1;
      game.session.setFrets(mask, game.now() - age);
    },
    strum: (source, age = 0) => {
      if (!game || game.paused || game.finished) return;
      game.session.strum(game.now() - age);
    },
    star: (age = 0) => {
      if (!game || game.paused || game.finished) return;
      if (game.session.activateStarPower(game.now() - age)) sfx("spon", settings.effects);
    },
    pause: () => {
      if (!game || game.finished) return;
      game.paused ? resume() : pause();
    },
  });
  document.getElementById("rrTouch").hidden = !matchMedia("(pointer: coarse)").matches;
  resize();
  player.play(startAt, 0.05);
  game.raf = requestAnimationFrame(frame);
  parent.postMessage({ type: "omerta-arcade-session", active: true }, location.origin);
}

function pause() {
  if (!game || game.paused) return;
  game.paused = true;
  game.player.pause();
  const s = game.session;
  document.getElementById("rrPauseInfo").textContent = `${fmtNum(s.score)} points · ${s.hits}/${s.notes.length} notes`;
  document.getElementById("rrPause").hidden = false;
  document.getElementById("rrResume").focus();
}
function resume() {
  if (!game || !game.paused) return;
  document.getElementById("rrPause").hidden = true;
  game.paused = false;
  // Rewind a little and count back in so the next notes are fair.
  const at = Math.max(-2, game.player.time() - 1.2);
  game.player.play(at, 0.05);
}
function closeStage() {
  if (game) {
    cancelAnimationFrame(game.raf);
    game.player.stop();
  }
  game = null;
  input.enabled = false;
  document.getElementById("rrStage").hidden = true;
  document.body.classList.remove("rr-playing");
  parent.postMessage({ type: "omerta-arcade-session", active: false }, location.origin);
}
function wireStageButtons() {
  document.getElementById("rrResume").onclick = resume;
  document.getElementById("rrRestart").onclick = () => {
    const { song, diff, practice } = game;
    closeStage();
    playChart(song, diff, { practice });
  };
  document.getElementById("rrQuit").onclick = () => {
    closeStage();
    renderDetail();
  };
}

function setupTouch() {
  const touch = document.getElementById("rrTouch");
  const lanes = [...touch.children];
  const update = (event) => {
    event.preventDefault();
    let mask = 0;
    for (const t of event.touches) {
      const el = document.elementFromPoint(t.clientX, t.clientY);
      const lane = el?.dataset?.lane;
      if (lane != null) mask |= 1 << (input.lefty ? 4 - Number(lane) : Number(lane));
    }
    lanes.forEach((el, i) => el.classList.toggle("on", !!(mask & (1 << (input.lefty ? 4 - i : i)))));
    input.enabled && input.setTouch(mask, event.timeStamp);
  };
  for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"]) touch.addEventListener(type, update, { passive: false });
  wireStageButtons();
  window.addEventListener("resize", resize);
}
function resize() {
  if (!game) return;
  // Render scale drops on slow machines (see adaptQuality) and recovers later.
  const dpr = Math.min(2, window.devicePixelRatio || 1) * (game.quality || 1);
  const w = innerWidth;
  const h = innerHeight;
  game.canvas.width = Math.round(w * dpr);
  game.canvas.height = Math.round(h * dpr);
  game.canvas.style.width = w + "px";
  game.canvas.style.height = h + "px";
  game.dpr = dpr;
  game.w = w;
  game.h = h;
  game.bgCanvas = null;
}

// Dynamic resolution: most of a frame's cost is filling pixels after our draw
// calls return, so watch the real frame interval. Below ~45 fps render fewer
// pixels; with headroom, step back up. Changes are rate-limited.
function adaptQuality(g, gap) {
  if (g.paused || !(gap > 0) || gap > 250) return;
  g.gap = g.gap == null ? gap : g.gap * 0.9 + gap * 0.1;
  const now = performance.now();
  if (now - (g.qualityAt || g.startedAt) < 1200) return;
  const quality = g.quality || 1;
  // Never below ~0.6 device pixels per CSS pixel, so text stays legible.
  const floor = Math.max(0.4, 0.6 / Math.min(2, window.devicePixelRatio || 1));
  let next = quality;
  if (g.gap > 22 && quality > floor) next = Math.max(floor, quality * 0.8);
  else if (g.gap < 17.5 && quality < 1 && now - (g.qualityAt || 0) > 4000) next = Math.min(1, quality + 0.1);
  if (next === quality) return;
  g.quality = next;
  g.qualityAt = now;
  resize();
}

function frame() {
  if (!game) return;
  game.raf = requestAnimationFrame(frame);
  const g = game;
  const t = g.paused ? g.lastT ?? -3 : g.now();
  const gap = performance.now() - (g.lastFrame || performance.now());
  const dt = Math.min(0.05, Math.max(0, gap / 1000));
  g.lastFrame = performance.now();
  if (!g.paused && !g.finished) {
    g.session.update(t, input.whammy);
    consumeEvents(g, t);
    if (g.practice?.loop && t > g.last + 0.9) restartLoop(g);
    else if (t > g.last + 1.6 || g.session.failed) finish();
  }
  g.lastT = t;
  draw(g, t, dt);
  adaptQuality(g, gap);
}

// Practice loop: keep the result, start the same part again.
function restartLoop(g) {
  const s = g.session;
  g.loops.push({ hits: s.hits, total: s.notes.length, streak: s.maxStreak });
  g.session = new C.Session(g.chart, g.diff, sessionOptions());
  g.fx.particles.length = 0;
  g.fx.rings.length = 0;
  g.fx.banners.push({ text: `Loop ${g.loops.length + 1} · last ${Math.round((s.hits / Math.max(1, s.notes.length)) * 100)}%`, life: 1.6, small: false });
  input.reset();
  g.player.play(g.startAt, 0.05);
}

function consumeEvents(g, t) {
  const fx = g.fx;
  const motion = !reducedMotion();
  for (const e of g.session.events.splice(0)) {
    if (e.type === "hit") {
      const lanes = e.open ? [5] : [0, 1, 2, 3, 4].filter((i) => e.mask & (1 << i));
      g.player.guitarLevel(1);
      for (const lane of lanes) {
        fx.flashes[lane] = 1;
        if (motion) spawnBurst(g, lane, Math.round((e.perfect ? 22 : 14) * fxLevel()), e.note.sp >= 0 || g.session.spActive);
        fx.rings.push({ lane, life: 1, perfect: e.perfect });
      }
    } else if (e.type === "miss" || e.type === "over") {
      g.player.guitarLevel(0.12);
      fx.missFlash = 1;
      sfx("miss", settings.effects * 0.8);
    } else if (e.type === "release") {
      // Letting go of a sustain early just ends it; no penalty beyond points.
    } else if (e.type === "milestone") {
      fx.banners.push({ text: `${e.streak} NOTE STREAK!`, life: 1.6, big: e.streak >= 100 });
    } else if (e.type === "break") {
      if (e.streak >= 25) fx.banners.push({ text: `Streak ended at ${e.streak}`, life: 1.1, small: true });
    } else if (e.type === "mult") {
      fx.multPulse = 1;
    } else if (e.type === "spphrase") {
      sfx("star", settings.effects * 0.7);
      fx.banners.push({ text: "Phrase complete", life: 0.9, small: true, sp: true });
    } else if (e.type === "spready") {
      sfx("spready", settings.effects);
      fx.banners.push({ text: input.device === "guitar" ? "Overdrive ready · tilt or press Select" : "Overdrive ready · press Space", life: 1.8, sp: true });
    } else if (e.type === "spon") {
      fx.spGlow = 1;
      if (motion) fx.shake = 0.6 * fxLevel();
      fx.banners.push({ text: "OVERDRIVE!", life: 1.4, big: true, sp: true });
    } else if (e.type === "spoff") {
      fx.banners.push({ text: "Overdrive spent", life: 0.8, small: true });
    } else if (e.type === "fail") {
      fx.banners.push({ text: "Song failed", life: 3, big: true });
    }
  }
}
function spawnBurst(g, lane, count, sp) {
  const color = lane === 5 ? OPEN_COLOR : sp ? "#9be8ff" : FRET_COLORS[lane];
  for (let i = 0; i < count; i++) {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
    const speed = 160 + Math.random() * 380;
    g.fx.particles.push({ lane, x: 0, y: 0, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life: 0.45 + Math.random() * 0.45, max: 0.9, color, size: 1.5 + Math.random() * 2.8 });
  }
  if (g.fx.particles.length > 900) g.fx.particles.splice(0, g.fx.particles.length - 900);
}

// ---------------------------------------------------------------- renderer
function geometry(g) {
  const w = g.w;
  const h = g.h;
  const strikeY = h * 0.83;
  const horizon = h * 0.06;
  const bottom = Math.min(w * 0.66, h * 0.82, 760);
  const K = 2.7;
  const look = 2.6 / (0.45 + (settings.speed + (settings.mods.hyperspeed ? 3 : 0)) * 0.11);
  return { w, h, strikeY, horizon, bottom, K, look, cx: w / 2 };
}
// u = 0 at the strike line, 1 at the far end of the highway.
function project(G, u, laneX) {
  const s = 1 / (1 + Math.max(-0.33, u) * G.K);
  const y = G.horizon + (G.strikeY - G.horizon) * s;
  return { x: G.cx + laneX * G.bottom * 0.5 * s, y, s };
}
const laneX = (lane) => (input.lefty ? 4 - lane : lane) * 0.4 - 0.8;

function draw(g, t, dt) {
  const { ctx, session: s, fx } = g;
  const G = geometry(g);
  ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
  const motion = !reducedMotion();
  fx.shake = Math.max(0, fx.shake - dt * 1.8);
  const shakeX = motion ? (Math.random() - 0.5) * fx.shake * 14 : 0;
  const shakeY = motion ? (Math.random() - 0.5) * fx.shake * 10 : 0;
  const atlantis = context.product === "atlantis";
  const sp = s.spActive;
  fx.spGlow += ((sp ? 1 : 0) - fx.spGlow) * Math.min(1, dt * 4);

  // Beat pulse drives the lights and the highway shimmer.
  const tick = C.secToTick(g.tm, t);
  const beat = Math.floor(tick / g.tm.res);
  if (beat !== fx.lastBeat && t > 0) {
    fx.lastBeat = beat;
    fx.beatPulse = 1;
  }
  fx.beatPulse = Math.max(0, fx.beatPulse - dt * 3.2);

  // Stage background: soft gradients render at an eighth of the size and are
  // scaled up, which looks identical and costs a fraction of the fill rate.
  const bgW = Math.max(16, Math.round(G.w / 8)), bgH = Math.max(16, Math.round(G.h / 8));
  if (!g.bgCanvas || g.bgCanvas.width !== bgW || g.bgCanvas.height !== bgH) {
    g.bgCanvas = document.createElement("canvas");
    g.bgCanvas.width = bgW;
    g.bgCanvas.height = bgH;
  }
  const bx = g.bgCanvas.getContext("2d");
  const base = atlantis ? ["#04101f", "#0a2a4a", "#0f4c6e"] : ["#0d0708", "#2a0c12", "#4a1420"];
  const bg = bx.createLinearGradient(0, 0, 0, bgH);
  bg.addColorStop(0, base[0]);
  bg.addColorStop(0.55, base[1]);
  bg.addColorStop(1, base[0]);
  bx.fillStyle = bg;
  bx.fillRect(0, 0, bgW, bgH);
  const lightColors = sp ? ["#4fd8ff", "#9b7bff"] : atlantis ? ["#3aa0ff", "#f5c25b"] : ["#ff4b5c", "#ffb347"];
  for (let i = 0; i < 2; i++) {
    const x = bgW * (i ? 0.82 : 0.18) + Math.sin(t * 0.7 + i * 2) * bgW * 0.06;
    const r = bgH * (0.55 + fx.beatPulse * 0.08);
    const glow = bx.createRadialGradient(x, bgH * 0.08, 0, x, bgH * 0.08, r);
    glow.addColorStop(0, lightColors[i] + alphaHex(motion ? 0.2 + 0.13 * Math.min(1, fxLevel()) : 0.2));
    glow.addColorStop(1, "transparent");
    bx.fillStyle = glow;
    bx.fillRect(0, 0, bgW, bgH);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(g.bgCanvas, 0, 0, G.w, G.h);
  if (motion) {
    ctx.fillStyle = "#ffffff";
    for (const star of g.stars) {
      star.y += dt * (0.02 + star.z * 0.06) * (sp ? 3 : 1);
      if (star.y > 1) star.y -= 1;
      ctx.globalAlpha = 0.15 + star.z * 0.35;
      ctx.fillRect(star.x * G.w, star.y * G.h, 1 + star.z * 1.5, 1 + star.z * 1.5);
    }
    ctx.globalAlpha = 1;
  }

  ctx.save();
  ctx.translate(shakeX, shakeY);
  drawHighway(g, G, t, tick, dt);
  drawNotes(g, G, t);
  drawFrets(g, G, dt);
  drawParticles(g, G, dt);
  ctx.restore();
  drawHud(g, G, t, dt);
}

function drawHighway(g, G, t, tick, dt) {
  const { ctx, session: s, fx } = g;
  const sp = fx.spGlow;
  const near = project(G, -0.33, 0);
  const far = project(G, 1, 0);
  const edge = (u, side) => project(G, u, side * 1.04);
  // Body.
  ctx.beginPath();
  const a = edge(1, -1), b = edge(1, 1), c = edge(-0.33, 1), d = edge(-0.33, -1);
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.lineTo(c.x, c.y);
  ctx.lineTo(d.x, d.y);
  ctx.closePath();
  const body = ctx.createLinearGradient(0, far.y, 0, near.y);
  body.addColorStop(0, `rgba(10,12,22,0)`);
  body.addColorStop(0.18, sp > 0.05 ? `rgba(20,60,110,${0.75 + sp * 0.2})` : "rgba(18,18,28,0.88)");
  body.addColorStop(1, sp > 0.05 ? "rgba(30,110,170,0.95)" : "rgba(28,26,40,0.96)");
  ctx.fillStyle = body;
  ctx.fill();
  ctx.save();
  ctx.clip();
  // Lane separators.
  for (let i = 0; i <= 5; i++) {
    const x = i * 0.4 - 1;
    const p1 = project(G, 1, x), p2 = project(G, -0.33, x);
    ctx.strokeStyle = i === 0 || i === 5 ? "transparent" : "rgba(255,255,255,0.07)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }
  // Beat and measure lines scroll toward the player.
  const res = g.tm.res;
  const endTick = C.secToTick(g.tm, t + G.look);
  const num = g.chart.ts?.[0]?.num || 4;
  for (let bt = Math.ceil(C.secToTick(g.tm, t - 0.3) / (res / 2)) * (res / 2); bt < endTick; bt += res / 2) {
    const u = (C.tickToSec(g.tm, bt) - t) / G.look;
    const left = project(G, u, -1), right = project(G, u, 1);
    const measure = bt % (res * num) === 0;
    const half = bt % res !== 0;
    ctx.strokeStyle = measure ? `rgba(255,255,255,${0.32 * (1 - u * 0.6)})` : half ? "rgba(255,255,255,0.04)" : `rgba(255,255,255,${0.12 * (1 - u * 0.6)})`;
    ctx.lineWidth = (measure ? 3 : 1.4) * left.s;
    ctx.beginPath();
    ctx.moveTo(left.x, left.y);
    ctx.lineTo(right.x, right.y);
    ctx.stroke();
  }
  // Danger glow when the rock meter is low.
  if (s.rock < 0.25 && !s.noFail) {
    ctx.fillStyle = `rgba(255,40,60,${(0.25 - s.rock) * (0.6 + 0.4 * Math.sin(t * 9))})`;
    ctx.fillRect(0, 0, G.w, G.h);
  }
  ctx.restore();
  // Rails glow with the multiplier color.
  const mult = Math.min(4, 1 + Math.floor(s.streak / 10));
  const railColor = s.spActive ? "#7fe3ff" : ["#d8d8e0", "#ffb14a", "#4ce38a", "#c07dff"][mult - 1];
  for (const side of [-1, 1]) {
    const p1 = edge(1, side), p2 = edge(-0.33, side);
    const grad = ctx.createLinearGradient(0, p1.y, 0, p2.y);
    grad.addColorStop(0, "transparent");
    grad.addColorStop(0.3, railColor);
    grad.addColorStop(1, railColor);
    ctx.strokeStyle = grad;
    // A wide faint stroke under the rail stands in for a blur glow.
    ctx.globalAlpha = 0.18 + fx.beatPulse * 0.22;
    ctx.lineWidth = 14 + fx.beatPulse * 12;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 3 + fx.beatPulse * 2 + (s.spActive ? 2 : 0);
    ctx.stroke();
  }
  // Strike line.
  const sl = project(G, 0, -1.04), sr = project(G, 0, 1.04);
  ctx.strokeStyle = s.spActive ? "rgba(127,227,255,0.9)" : "rgba(255,255,255,0.55)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(sl.x, sl.y);
  ctx.lineTo(sr.x, sr.y);
  ctx.stroke();
}

function gem(ctx, x, y, r, color, kind, spNote, alpha = 1) {
  const img = gemSprite(color, kind, spNote);
  const size = (img.width * r) / GEM_R;
  ctx.globalAlpha = alpha;
  ctx.drawImage(img, x - size / 2, y - size / 2, size, size);
  ctx.globalAlpha = 1;
}
function gemPath(ctx, x, y, r, color, kind, spNote) {
  const rx = r;
  const ry = r * 0.62;
  ctx.fillStyle = "rgba(0,0,0,0.45)";
  ctx.beginPath();
  ctx.ellipse(x, y + ry * 0.55, rx * 1.02, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  const main = spNote ? "#e9fbff" : color;
  const ring = ctx.createLinearGradient(x, y - ry, x, y + ry);
  ring.addColorStop(0, shade(main, 0.35));
  ring.addColorStop(1, shade(main, -0.35));
  ctx.fillStyle = ring;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  if (spNote) {
    ctx.shadowColor = "#7fe3ff";
    ctx.shadowBlur = r * 0.9;
  }
  ctx.fillStyle = kind === "tap" ? "#141018" : kind === "hopo" ? "#ffffff" : shade(main, -0.55);
  ctx.beginPath();
  ctx.ellipse(x, y - ry * 0.12, rx * (kind === "hopo" ? 0.5 : 0.62), ry * (kind === "hopo" ? 0.42 : 0.55), 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  if (kind !== "hopo") {
    ctx.fillStyle = kind === "tap" ? color : "rgba(255,255,255,0.85)";
    ctx.beginPath();
    ctx.ellipse(x, y - ry * 0.2, rx * 0.26, ry * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawNotes(g, G, t) {
  const { ctx, session: s } = g;
  const notes = s.notes;
  const from = Math.max(0, s.next - 40);
  const order = [];
  for (let i = from; i < notes.length; i++) {
    const n = notes[i];
    if (n.time - t > G.look) break;
    if (n.end < t - 0.5 && n.time < t - 0.5) continue;
    order.push(n);
  }
  // Sustain tails first so gems sit on top.
  for (const n of order) {
    if (n.end <= n.time) continue;
    const held = s.holds.some((h) => h.note === n);
    const startU = Math.max(-0.05, ((held ? t : n.time) - t) / G.look);
    const endU = Math.min(1, (n.end - t) / G.look);
    if (endU <= startU) continue;
    const lanes = n.open ? [-1] : [0, 1, 2, 3, 4].filter((l) => n.mask & (1 << l));
    for (const lane of lanes) {
      const color = n.open ? OPEN_COLOR : n.sp >= 0 && !s.spBroken.has(n.sp) ? "#bff3ff" : FRET_COLORS[lane];
      const dead = (n.hit && !held) || n.missed;
      const steps = 26;
      const wob = held ? input.whammy * 0.06 + 0.012 : 0;
      ctx.beginPath();
      const left = [];
      const right = [];
      for (let k = 0; k <= steps; k++) {
        const u = startU + ((endU - startU) * k) / steps;
        const x0 = n.open ? 0 : laneX(lane);
        const wave = held ? Math.sin(u * 40 - t * 22) * wob : 0;
        const p = project(G, u, x0 + wave);
        const width = (n.open ? 0.75 : 0.075) * G.bottom * 0.5 * p.s;
        left.push([p.x - width, p.y]);
        right.push([p.x + width, p.y]);
      }
      left.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      right.reverse().forEach(([x, y]) => ctx.lineTo(x, y));
      ctx.closePath();
      ctx.fillStyle = dead ? "rgba(120,120,130,0.35)" : color;
      if (held) {
        // Glow: the same tail stroked wide and faint underneath.
        ctx.globalAlpha = 0.28;
        ctx.strokeStyle = color;
        ctx.lineWidth = 10;
        ctx.lineJoin = "round";
        ctx.stroke();
      }
      ctx.globalAlpha = dead ? 0.5 : held ? 0.95 : 0.75;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
  // Gems back to front.
  for (let i = order.length - 1; i >= 0; i--) {
    const n = order[i];
    if (n.hit) continue;
    const u = (n.time - t) / G.look;
    if (u < -0.33) continue;
    const fade = u > 0.85 ? (1 - u) / 0.15 : n.missed ? 0.45 : 1;
    const spNote = n.sp >= 0 && !s.spBroken.has(n.sp);
    const kind = n.tap ? "tap" : n.hopo ? "hopo" : "strum";
    if (n.open) {
      const p = project(G, u, 0);
      const width = G.bottom * 0.47 * p.s;
      const height = 9 * p.s;
      if (!n.missed) {
        ctx.globalAlpha = fade * 0.3;
        ctx.fillStyle = OPEN_COLOR;
        ctx.beginPath();
        ctx.roundRect(p.x - width - 5, p.y - height / 2 - 5, width * 2 + 10, height + 10, height / 2 + 5);
        ctx.fill();
      }
      ctx.globalAlpha = fade;
      ctx.fillStyle = n.missed ? "#666" : spNote ? "#e9fbff" : OPEN_COLOR;
      ctx.beginPath();
      ctx.roundRect(p.x - width, p.y - height / 2, width * 2, height, height / 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      continue;
    }
    for (let lane = 0; lane < 5; lane++) {
      if (!(n.mask & (1 << lane))) continue;
      const p = project(G, u, laneX(lane));
      const r = G.bottom * 0.5 * 0.155 * p.s;
      gem(ctx, p.x, p.y, r, n.missed ? "#6b6b74" : FRET_COLORS[lane], kind, spNote && !n.missed, fade);
    }
  }
}

function drawFrets(g, G, dt) {
  const { ctx, fx, session: s } = g;
  const mask = input.mask;
  for (let lane = 0; lane < 5; lane++) {
    const p = project(G, 0, laneX(lane));
    const r = G.bottom * 0.5 * 0.17;
    const down = !!(mask & (1 << lane));
    fx.press[lane] = Math.max(0, fx.press[lane] - dt * 6);
    fx.flashes[lane] = Math.max(0, fx.flashes[lane] - dt * 4);
    const color = FRET_COLORS[lane];
    const y = p.y + (down ? 3 : 0);
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + r * 0.42, r * 1.05, r * 0.62, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = r * 0.2;
    ctx.strokeStyle = down ? shade(color, 0.2) : shade(color, -0.25);
    ctx.fillStyle = down ? color : "#121218";
    ctx.beginPath();
    ctx.ellipse(p.x, y, r, r * 0.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = down ? "rgba(255,255,255,0.75)" : shade(color, -0.5);
    ctx.beginPath();
    ctx.ellipse(p.x, y - r * 0.08, r * 0.42, r * 0.24, 0, 0, Math.PI * 2);
    ctx.fill();
    const flash = fx.flashes[lane];
    if (flash > 0) {
      const img = glowSprite(s.spActive ? "#7fe3ff" : color);
      const gw = r * (4.8 + (1 - flash) * 1.6), gh = r * (6.4 * flash + 2);
      ctx.globalAlpha = flash;
      ctx.globalCompositeOperation = "lighter";
      ctx.drawImage(img, p.x - gw / 2, p.y - r * 1.4 * flash - gh / 2, gw, gh);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
    }
  }
  // Open-note flash spans the board.
  if (fx.flashes[5] > 0) {
    fx.flashes[5] = Math.max(0, fx.flashes[5] - dt * 4);
    const l = project(G, 0, -1), r = project(G, 0, 1);
    ctx.fillStyle = OPEN_COLOR + alphaHex(fx.flashes[5] * 0.63);
    ctx.fillRect(l.x, l.y - 18, r.x - l.x, 26);
  }
  // Hit rings expand from the frets.
  fx.rings = fx.rings.filter((ring) => {
    ring.life -= dt * 2.6;
    if (ring.life <= 0) return false;
    const p = project(G, 0, ring.lane === 5 ? 0 : laneX(ring.lane));
    const r = G.bottom * 0.5 * (ring.lane === 5 ? 0.9 : 0.17) * (1 + (1 - ring.life) * 0.9);
    ctx.strokeStyle = (ring.lane === 5 ? OPEN_COLOR : ring.perfect ? "#ffffff" : FRET_COLORS[ring.lane]) + alphaHex(ring.life * 0.86);
    ctx.lineWidth = 3 * ring.life + 1;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, r, r * 0.6, 0, 0, Math.PI * 2);
    ctx.stroke();
    return true;
  });
  // Held sustains crackle at the strike line.
  if (!reducedMotion())
    for (const h of s.holds)
      for (let lane = 0; lane < 5; lane++)
        if (h.note.mask & (1 << lane) && Math.random() < 0.5 * fxLevel()) spawnBurst(g, lane, 1, s.spActive);
}

function drawParticles(g, G, dt) {
  const { ctx, fx } = g;
  const list = fx.particles;
  if (!list.length) return;
  const origins = [0, 1, 2, 3, 4].map((lane) => project(G, 0, laneX(lane)));
  const centre = project(G, 0, 0);
  ctx.globalCompositeOperation = "lighter";
  let kept = 0;
  for (const p of list) {
    p.life -= dt;
    if (p.life <= 0) continue;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += 720 * dt;
    if (p.lane === 5 && p.spread == null) p.spread = (Math.random() - 0.5) * G.bottom * 0.8;
    const origin = p.lane === 5 ? centre : origins[p.lane];
    const size = p.size * 3;
    ctx.globalAlpha = Math.min(1, (p.life / p.max) * 1.6);
    ctx.drawImage(dotSprite(p.color), origin.x + (p.spread || 0) + p.x * 0.5 - size / 2, origin.y - 8 + p.y * 0.5 - size / 2, size, size);
    list[kept++] = p;
  }
  list.length = kept;
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
}

function drawHud(g, G, t, dt) {
  const { ctx, session: s, fx } = g;
  fx.score += (s.score - fx.score) * Math.min(1, dt * 10);
  fx.rockShown += (s.rock - fx.rockShown) * Math.min(1, dt * 5);
  fx.multPulse = Math.max(0, (fx.multPulse || 0) - dt * 2.5);
  fx.missFlash = Math.max(0, fx.missFlash - dt * 3);
  const sp = s.spActive;
  const right = project(G, 0, 1.12);
  const left = project(G, 0, -1.12);
  const font = (size, weight = 800) => `${weight} ${size}px "Segoe UI", system-ui, sans-serif`;
  // Score and multiplier orb beside the strike line.
  const orbX = Math.min(G.w - 56, right.x + 64);
  const orbY = right.y - 40;
  const mult = s.multiplier;
  const multColor = sp ? "#7fe3ff" : ["#d8d8e0", "#ffb14a", "#4ce38a", "#c07dff"][Math.min(4, 1 + Math.floor(s.streak / 10)) - 1];
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const orbR = 30 + fx.multPulse * 8;
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.beginPath();
  ctx.arc(orbX, orbY, orbR + 8, 0, Math.PI * 2);
  ctx.fill();
  const pips = s.streak >= 30 ? 10 : s.streak % 10;
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i / 10) * Math.PI * 2;
    ctx.strokeStyle = i < pips ? multColor : "rgba(255,255,255,0.15)";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(orbX, orbY, orbR + 3, a + 0.06, a + Math.PI / 5 - 0.06);
    ctx.stroke();
  }
  ctx.globalAlpha = 0.35 + fx.multPulse * 0.4;
  ctx.drawImage(glowSprite(multColor), orbX - orbR * 1.6, orbY - orbR * 1.6, orbR * 3.2, orbR * 3.2);
  ctx.globalAlpha = 1;
  ctx.fillStyle = multColor;
  ctx.font = font(26 + fx.multPulse * 8);
  ctx.fillText(`×${mult}`, orbX, orbY + 1);
  ctx.font = font(30);
  ctx.textAlign = "right";
  ctx.fillStyle = "#ffffff";
  const scoreX = G.w - 18;
  ctx.fillText(fmtNum(fx.score), scoreX, 34);
  ctx.font = font(12, 700);
  ctx.fillStyle = "rgba(255,255,255,0.65)";
  ctx.fillText(`${s.streak} streak · ${Math.round(s.accuracy * 100)}%`, scoreX, 60);
  // Overdrive meter.
  const meterW = Math.min(240, G.w * 0.3);
  const mx = G.cx - meterW / 2;
  const my = Math.min(G.h - 22, G.strikeY + G.bottom * 0.13 + 10);
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.beginPath();
  ctx.roundRect(mx - 4, my - 8, meterW + 8, 16, 8);
  ctx.fill();
  const fill = ctx.createLinearGradient(mx, 0, mx + meterW, 0);
  fill.addColorStop(0, "#3aa9ff");
  fill.addColorStop(1, "#b8f3ff");
  if (s.spEnergy >= 0.5 && !sp) {
    ctx.globalAlpha = 0.35 + 0.25 * Math.sin(t * 8);
    ctx.fillStyle = "#7fe3ff";
    ctx.beginPath();
    ctx.roundRect(mx - 6, my - 10, meterW * s.spEnergy + 12, 20, 10);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(mx, my - 4, meterW * s.spEnergy, 8, 4);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 1;
  for (let q = 1; q < 4; q++) {
    ctx.beginPath();
    ctx.moveTo(mx + (meterW * q) / 4, my - 5);
    ctx.lineTo(mx + (meterW * q) / 4, my + 5);
    ctx.stroke();
  }
  // Rock meter, left of the highway.
  const rx = Math.max(30, left.x - 56);
  const ry = left.y - 140;
  const rh = 120;
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.beginPath();
  ctx.roundRect(rx - 9, ry - 6, 18, rh + 12, 9);
  ctx.fill();
  const rock = ctx.createLinearGradient(0, ry + rh, 0, ry);
  rock.addColorStop(0, "#ff3b4e");
  rock.addColorStop(0.5, "#ffd23f");
  rock.addColorStop(1, "#2fd36b");
  ctx.fillStyle = rock;
  ctx.beginPath();
  ctx.roundRect(rx - 4, ry, 8, rh, 4);
  ctx.fill();
  const needle = ry + rh * (1 - fx.rockShown);
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.moveTo(rx + 12, needle);
  ctx.lineTo(rx + 22, needle - 6);
  ctx.lineTo(rx + 22, needle + 6);
  ctx.fill();
  if (s.noFail) {
    ctx.font = font(9, 700);
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.fillText("NO FAIL", rx, ry + rh + 18);
  }
  // Progress and section name.
  const progress = Math.max(0, Math.min(1, t / Math.max(1, g.last)));
  ctx.fillStyle = "rgba(255,255,255,0.12)";
  ctx.fillRect(0, 0, G.w, 4);
  ctx.fillStyle = sp ? "#7fe3ff" : context.product === "atlantis" ? "#f5c25b" : "#ff6b6b";
  ctx.fillRect(0, 0, G.w * progress, 4);
  const tick = C.secToTick(g.tm, t);
  const section = [...(g.chart.sections || [])].reverse().find((sec) => sec.tick <= tick);
  ctx.textAlign = "left";
  ctx.font = font(13, 700);
  ctx.fillStyle = "rgba(255,255,255,0.8)";
  ctx.fillText(`${g.chart.title} · ${DIFF_LABELS[g.diff]}`, 16, 24);
  ctx.font = font(11, 600);
  ctx.fillStyle = "rgba(255,255,255,0.5)";
  ctx.fillText(`${section ? section.name + " · " : ""}${fmtTime(t)} / ${fmtTime(g.last)}${g.practice ? ` · practice ${Math.round(g.player.rate * 100)}%${g.practice.loop ? ` · loop ${g.loops.length + 1}` : ""}` : g.ticket ? "" : " · practice"}${modsOn().length ? " · " + modsOn().map(([, label]) => label).join(", ") : ""}`, 16, 42);
  // Count-in.
  const first = s.notes[0]?.time ?? 0;
  if (t < first && first - t < 3.2 && !g.paused) {
    const n = Math.ceil(first - t);
    const k = first - t - Math.floor(first - t);
    ctx.textAlign = "center";
    ctx.font = font(64 + k * 24, 900);
    ctx.fillStyle = `rgba(255,255,255,${k})`;
    ctx.fillText(n > 3 ? "" : String(n), G.cx, G.h * 0.4);
  }
  // Banners.
  fx.banners = fx.banners.filter((b) => {
    b.life -= dt;
    return b.life > 0;
  });
  fx.banners.slice(-3).forEach((b, i, all) => {
    const age = 1 - Math.min(1, b.life / 0.4);
    const scale = b.big ? 1 + Math.max(0, 0.25 - (performance.now() % 1000) / 4000) : 1;
    ctx.save();
    ctx.translate(G.cx, G.h * 0.3 + (all.length - 1 - i) * -40);
    ctx.scale(scale, scale);
    ctx.globalAlpha = Math.min(1, b.life / 0.35) * (age < 1 ? 1 : 1);
    ctx.textAlign = "center";
    ctx.font = font(b.big ? 42 : b.small ? 16 : 26, 900);
    ctx.lineWidth = 6;
    ctx.strokeStyle = "rgba(0,0,0,0.6)";
    ctx.strokeText(b.text, 0, 0);
    const fillGrad = ctx.createLinearGradient(0, -20, 0, 20);
    fillGrad.addColorStop(0, b.sp ? "#e9fbff" : "#ffffff");
    fillGrad.addColorStop(1, b.sp ? "#5fd0ff" : context.product === "atlantis" ? "#f5c25b" : "#ff9a6b");
    ctx.fillStyle = fillGrad;
    ctx.fillText(b.text, 0, 0);
    ctx.restore();
  });
  if (fx.missFlash > 0) {
    ctx.fillStyle = `rgba(255,30,60,${fx.missFlash * 0.08})`;
    ctx.fillRect(0, 0, G.w, G.h);
  }
}

// ---------------------------------------------------------------- results
// Where the run went right or wrong: hit timing, each section, and the fix.
function breakdownHtml(g) {
  const b = C.runBreakdown(g.session, g.chart);
  const peak = Math.max(1, ...b.bins.map((bin) => bin.count));
  const hits = b.early + b.late + b.onTime;
  const drift = Math.abs(b.mean) >= 12 && hits >= 20 ? Math.round(b.mean / 5) * 5 : 0;
  const loops = g.loops.length ? [...g.loops, { hits: g.session.hits, total: g.session.notes.length }] : [];
  return `<section class="rr-breakdown">
    <div class="rr-timing">
      <h3>Timing</h3>
      <div class="rr-hist" role="img" aria-label="Hit timing: ${b.early} early, ${b.onTime} on time, ${b.late} late">${b.bins.map((bin) => `<i style="--h:${(bin.count / peak).toFixed(3)}" class="${bin.to <= -35 ? "early" : bin.from >= 35 ? "late" : "on"}" title="${bin.from} to ${bin.to} ms: ${bin.count}"></i>`).join("")}</div>
      <p class="rr-hist-axis"><span>Early</span><span>On time</span><span>Late</span></p>
      <p class="rr-muted">${b.onTime} on time · ${b.early} early · ${b.late} late${hits ? ` · average ${b.mean > 0 ? "+" : ""}${b.mean} ms` : ""}</p>
      ${drift ? `<button id="rrApplyDelay" data-delay="${drift}">You hit about ${Math.abs(drift)} ms ${drift > 0 ? "late" : "early"}: adjust audio delay</button>` : ""}
    </div>
    ${b.sections.length > 1 ? `<div class="rr-sections"><h3>Sections</h3><ol>${b.sections.map((sec) => {
      const pct = Math.round((sec.hits / sec.total) * 100);
      return `<li class="${sec === b.weakest ? "weak" : ""}"><span>${esc(sec.name)}</span><b style="--p:${pct}%"><i></i></b><em>${pct}%</em></li>`;
    }).join("")}</ol>
      ${b.weakest && !g.practice ? `<button id="rrPracticeWeak" data-section="${b.weakest.index}">Practice ${esc(b.weakest.name)}</button>` : ""}</div>` : ""}
    ${loops.length ? `<div class="rr-loops"><h3>Loops</h3><p>${loops.map((l, i) => `<span>#${i + 1} ${Math.round((l.hits / Math.max(1, l.total)) * 100)}%</span>`).join(" ")}</p></div>` : ""}
  </section>`;
}
function wireBreakdown(panel, g) {
  panel.querySelector("#rrApplyDelay")?.addEventListener("click", (e) => {
    settings.delay = Math.max(-200, Math.min(300, settings.delay + Number(e.currentTarget.dataset.delay)));
    saveSettings();
    e.currentTarget.textContent = `Audio delay is now ${settings.delay} ms`;
    e.currentTarget.disabled = true;
  });
  panel.querySelector("#rrPracticeWeak")?.addEventListener("click", (e) => {
    const index = Number(e.currentTarget.dataset.section);
    const { song } = g;
    closeStage();
    startPractice(song, index, index);
  });
}

// ---------------------------------------------------------------- previews
// A short, faded clip of the selected song, like a store shelf. Built-ins are
// synthesized (and cached), local songs use their saved audio, linked Clone
// Hero songs preview once their stems are loaded.
let preview = null;
let previewTimer = null;
// Bumped by every stop, so a clip still rendering when a song starts (or the
// selection changes) never begins playing afterwards.
let previewSeq = 0;
function stopPreview() {
  clearTimeout(previewTimer);
  previewSeq++;
  const p = preview;
  preview = null;
  if (!p) return;
  try {
    const c = audioContext();
    p.gain.gain.cancelScheduledValues(c.currentTime);
    p.gain.gain.setTargetAtTime(0, c.currentTime, 0.08);
    setTimeout(() => {
      try { p.source.stop(); } catch {}
      p.gain.disconnect();
    }, 400);
  } catch {}
}
function schedulePreview(song) {
  stopPreview();
  if (!settings.previews || !song || game || careerLock(song)) return;
  previewTimer = setTimeout(() => startPreview(song), 650);
}
async function startPreview(song) {
  const seq = previewSeq;
  let buffer = null;
  try {
    if (song.chart?.audio?.builtin) buffer = (song.chart.audio.builtin === "demo" ? await renderDemo(C.demoSong()) : await renderSong(Songs.score(song.chart.audio.builtin))).main;
    else if (song.loaded?.backing) buffer = song.loaded.backing;
    else if (song.audioSha) buffer = await loadAudio(song.audioSha);
  } catch {
    return;
  }
  if (!buffer || seq !== previewSeq || selected !== song || game || view !== "play" || document.hidden) return;
  const c = audioContext();
  const length = Math.min(14, buffer.duration);
  const previewStart = Number(song.loaded?.ini?.preview_start_time ?? song.entry?.previewStart) / 1000;
  const at = Number.isFinite(previewStart) && previewStart > 0 ? Math.min(previewStart, buffer.duration - length) : Math.max(0, buffer.duration * 0.32 - 2);
  const source = c.createBufferSource();
  source.buffer = buffer;
  const gain = c.createGain();
  const level = settings.music * 0.55;
  gain.gain.setValueAtTime(0, c.currentTime);
  gain.gain.linearRampToValueAtTime(level, c.currentTime + 0.8);
  gain.gain.setValueAtTime(level, c.currentTime + length - 1.5);
  gain.gain.linearRampToValueAtTime(0, c.currentTime + length);
  source.connect(gain).connect(c.destination);
  source.start(c.currentTime, at, length);
  preview = { source, gain };
  source.onended = () => { if (preview?.source === source) preview = null; };
}
async function finish() {
  const g = game;
  if (!g || g.finished) return;
  g.finished = true;
  input.enabled = false;
  const result = g.session.result();
  const completed = !result.failed;
  setTimeout(() => g.player.stop(), result.failed ? 600 : 1500);
  if (result.failed) g.player.guitarLevel(0);
  const bests = local.get("riffrush.best", {});
  const key = g.song.key;
  const prev = bests[key]?.[g.diff];
  // Practice parts and easier modifiers never set a personal best.
  const counts = !g.practice && !unrankedMods().length;
  const isBest = counts && !result.failed && (!prev || result.score > prev.score);
  const careerBefore = g.song.builtin && settings.careerLocks ? careerState() : null;
  if (isBest) {
    bests[key] = { ...(bests[key] || {}), [g.diff]: { score: result.score, stars: result.stars, accuracy: result.accuracy, fc: result.fullCombo } };
    local.set("riffrush.best", bests);
  }
  const panel = document.getElementById("rrResults");
  panel.hidden = false;
  panel.innerHTML = `
    <div class="rr-card rr-results">
      <p class="rr-kicker">${result.failed ? "Song failed" : result.fullCombo ? "Full combo!" : "Song complete"}</p>
      <h2>${esc(g.chart.title)}</h2>
      <p class="rr-muted">${esc(g.chart.artist)} · ${DIFF_LABELS[g.diff]}</p>
      <div class="rr-stars-big" aria-label="${result.stars} of 5 stars">${[1, 2, 3, 4, 5].map((n) => `<span data-star="${n}">★</span>`).join("")}</div>
      <div class="rr-score-big" id="rrFinalScore">0</div>
      ${isBest && prev ? `<p class="rr-pb">New personal best!</p>` : ""}
      ${careerBefore && careerBefore.next && careerState().stars >= careerBefore.needed ? `<p class="rr-pb">Tier ${careerBefore.next} unlocked!</p>` : ""}
      <dl class="rr-stats">
        <div><dt>Notes hit</dt><dd>${result.hits} / ${result.total}</dd></div>
        <div><dt>Accuracy</dt><dd>${(result.accuracy * 100).toFixed(1)}%</dd></div>
        <div><dt>Best streak</dt><dd>${result.maxStreak}</dd></div>
        <div><dt>Perfect</dt><dd>${result.perfects}</dd></div>
        <div><dt>Overstrums</dt><dd>${result.overstrums}</dd></div>
        <div><dt>Input</dt><dd>${{ guitar: "Guitar", keyboard: "Keyboard", touch: "Touch" }[input.device]}</dd></div>
      </dl>
      ${breakdownHtml(g)}
      <p class="rr-reward" id="rrReward">${g.ticket ? "Saving your score…" : g.song.ranked && !context.token && !g.practice ? "Sign in to earn coins on ranked charts." : "Practice run · no coins"}</p>
      <div class="rr-actions"><button class="primary" id="rrAgain">${g.practice ? "Practice again" : "Play again"}</button><button id="rrBack">Song list</button></div>
    </div>`;
  wireBreakdown(panel, g);
  const target = result.score;
  const started = performance.now();
  const tween = () => {
    const k = Math.min(1, (performance.now() - started) / 1400);
    const el = document.getElementById("rrFinalScore");
    if (!el) return;
    el.textContent = fmtNum(target * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(tween);
  };
  requestAnimationFrame(tween);
  for (let n = 1; n <= result.stars; n++)
    setTimeout(() => {
      panel.querySelector(`[data-star="${n}"]`)?.classList.add("on");
      sfx("star", settings.effects * 0.8);
    }, 500 + n * 260);
  if ((result.fullCombo || (isBest && prev)) && !reducedMotion()) setTimeout(() => window.ArcadeFX?.celebrate?.(), 500 + result.stars * 260);
  panel.querySelector("#rrAgain").onclick = () => {
    const { song, diff, practice } = g;
    closeStage();
    playChart(song, diff, { practice });
  };
  panel.querySelector("#rrBack").onclick = () => {
    closeStage();
    renderDetail();
    renderList();
  };
  panel.querySelector("#rrAgain").focus();
  if (!g.ticket) return;
  try {
    const data = await api("/api/rhythm/runs/submit", {
      token: g.ticket.token,
      score: result.score,
      hits: result.hits,
      misses: result.misses,
      maxStreak: result.maxStreak,
      accuracy: result.accuracy,
      stars: result.stars,
      fullCombo: result.fullCombo,
      completed,
      inputDevice: input.device,
    });
    const el = document.getElementById("rrReward");
    if (el) {
      el.innerHTML = `${data.reward > 0 ? `<strong class="rr-coins">+${Number(data.reward).toLocaleString(undefined, { maximumFractionDigits: 3 })} coins</strong>` : "No coins this run"}${data.rank ? ` · #${data.rank} on this chart` : ""}${data.dailyRemaining != null ? ` · ${Math.max(0, Math.round(data.dailyRemaining))} left today` : ""}`;
      if (data.reward > 0) {
        el.classList.add("earned");
        window.ArcadeFX?.burst?.(el.querySelector(".rr-coins") || el, { kind: "spark", count: 18, speed: 260 });
      }
    }
    balance(data.balance);
  } catch (error) {
    const el = document.getElementById("rrReward");
    if (el) el.textContent = error.message || "Your score could not be saved.";
  }
}

// ---------------------------------------------------------------- controller
let bindingPad = null;
function renderController() {
  const el = document.getElementById("rrController");
  if (!el || input.capture) return;
  const pads = input.pads();
  const lefty = input.lefty;
  el.innerHTML = `
    <div class="rr-columns">
      <section class="rr-panel">
        <h2>Guitar controllers</h2>
        ${
          pads.length
            ? pads
                .map((pad) => {
                  const preset = input.presetName(pad);
                  return `<div class="rr-pad" data-pad="${pad.index}">
                    <p><strong>${esc(isDolphinBar(pad) ? "Wii Remote via DolphinBar (mode 3)" : pad.id.replace(/\s*\(.*$/, "") || "Controller")}</strong><br><small class="rr-muted">${esc(pad.id)}</small></p>
                    ${isDolphinBar(pad) ? `<p class="rr-hint">For a Wii guitar, switch the DolphinBar to <strong>mode 4</strong> and pair below: whammy, Overdrive tilt and every fret work with no setup. In mode 3, use <em>Bind buttons</em> once.</p>` : ""}
                    <label>Layout <select data-preset="${pad.index}">${Object.entries(PRESETS).map(([k, p]) => `<option value="${k}" ${preset === k ? "selected" : ""}>${esc(p.label)}</option>`).join("")}${preset === "custom" ? `<option value="custom" selected>Custom bindings</option>` : ""}</select></label>
                    <div class="rr-live" data-live="${pad.index}">${FRET_NAMES.map((n, i) => `<span style="--fret:${FRET_COLORS[i]}" data-fret="${i}">${n[0]}</span>`).join("")}<span class="rr-live-strum" data-strum>Strum</span><span class="rr-live-sp" data-star>OD</span><meter min="0" max="1" value="0" data-whammy title="Whammy"></meter></div>
                    <div class="rr-pad-actions">${isXinputPad(pad) ? `<button data-guitar="${pad.index}" class="${preset === "xinput" ? "on" : ""}">🎸 It's a guitar</button><button data-gamepad="${pad.index}" class="${preset === "gamepad" ? "on" : ""}">🎮 It's a gamepad</button>` : ""}<button data-bind="${pad.index}">Bind buttons…</button></div>
                    <details class="rr-raw"><summary>Raw input</summary><code data-raw="${pad.index}"></code></details>
                  </div>`;
                })
                .join("")
            : `<p class="rr-muted">Plug in a guitar and press a fret. Browsers only reveal controllers after a button press.</p>${isWindowsChromium() ? `<p class="rr-hint" id="rrXinputHint"><strong>Xbox 360 guitar not showing up?</strong> Chrome and Edge on Windows read controllers through Windows.Gaming.Input, which can leave Xbox 360 guitars out entirely. Firefox reads them directly: open this page in Firefox and the guitar works with no setup.</p>` : ""}`
        }
        <div id="rrBindWizard"></div>
        <div class="rr-wii" id="rrWii">${wiiPanel()}</div>
        <label class="rr-toggle"><input type="checkbox" id="rrLefty" ${lefty ? "checked" : ""}> Lefty flip (mirror the highway)</label>
        <details class="rr-help"><summary>Connecting a guitar</summary>
          <ul>
            <li><strong>Rock Band for PS3, PS4 or Wii (Harmonix):</strong> plug in the guitar's own USB dongle, then press a fret.</li>
            <li><strong>Xbox 360 guitars:</strong> wired guitars work directly; wireless ones need an Xbox 360 wireless receiver. Firefox on Windows sees every Xbox 360 guitar; Chrome and Edge may not list them.</li>
            <li><strong>Guitar Hero for PS3 (RedOctane):</strong> use its USB dongle.</li>
            <li><strong>Guitar Hero for Wii:</strong> plug the guitar into a Wii Remote and pair the remote here (Bluetooth, or a Mayflash DolphinBar in mode 4).</li>
            <li><strong>Xbox 360 Guitar Hero guitars:</strong> browsers name them "Xbox 360 Controller". Riff Rush recognises the whammy's resting position, and otherwise asks once whether it is a guitar.</li>
            <li>Strum, frets, Overdrive (Select or tilt) and Start work in Chrome, Edge and Firefox. If a button is wrong, use <em>Bind buttons</em>.</li>
          </ul>
        </details>
      </section>
      <section class="rr-panel">
        <h2>Keyboard and touch</h2>
        <div class="rr-keys">${FRET_NAMES.map((n, i) => `<kbd style="--fret:${FRET_COLORS[i]}">${"ASDFG"[i]}</kbd>`).join("")}<span>frets (or 1–5)</span></div>
        <p><kbd>Enter</kbd> <kbd>↑</kbd> <kbd>↓</kbd> strum · <kbd>Space</kbd> Overdrive · <kbd>Esc</kbd> pause</p>
        <p class="rr-muted">Keyboard and touch play in tap style by default: press the fret as the note arrives, no strum needed. Change it in Settings.</p>
        <h2>Calibration</h2>
        <p class="rr-muted">If notes feel early or late, strum along with the clicks. Riff Rush measures the gap and sets your audio delay.</p>
        <div class="rr-calibrate"><button class="primary" id="rrCalibrate">Start calibration</button><span id="rrCalOut">Audio delay: ${settings.delay} ms</span></div>
        <div class="rr-cal-dots" id="rrCalDots"></div>
      </section>
    </div>`;
  el.querySelectorAll("[data-preset]").forEach((sel) =>
    sel.addEventListener("change", () => {
      const pad = input.pads().find((p) => p.index === Number(sel.dataset.preset));
      if (pad && sel.value !== "custom") input.choosePreset(pad, sel.value);
    }),
  );
  el.querySelectorAll("[data-bind]").forEach((b) => b.addEventListener("click", () => bindWizard(input.pads().find((p) => p.index === Number(b.dataset.bind)))));
  el.querySelectorAll("[data-guitar],[data-gamepad]").forEach((b) =>
    b.addEventListener("click", () => {
      const pad = input.pads().find((p) => p.index === Number(b.dataset.guitar ?? b.dataset.gamepad));
      if (pad) input.answerGuitar(pad, b.dataset.guitar != null);
      renderController();
    }),
  );
  el.querySelector("#rrLefty").addEventListener("change", (e) => input.setLefty(e.target.checked));
  el.querySelector("#rrCalibrate").addEventListener("click", calibrate);
  el.querySelector("#rrWiiPair")?.addEventListener("click", () => input.hub?.pair?.());
  if (!controllerTimer) controllerTimer = setInterval(updateLive, 50);
}

// Wii guitars arrive through the site's Wii Remote layer (Bluetooth or a
// DolphinBar in mode 4); each remote is its own player there.
function wiiPanel() {
  const hub = input.hub;
  if (!hub?.list) return "";
  const remotes = hub.list().filter((c) => c.kind === "wiimote");
  // Wii guitars are only offered once the site's own Wii Remote layer has a
  // remote connected; nobody else needs a pairing button here.
  if (!remotes.length) return "";
  const rows = remotes
    .map((c) => `<li style="--player:${["#4fc3ff", "#ff5d6c", "#6bff9a", "#ffd166"][(c.player - 1) % 4]}"><b>P${c.player}</b> ${esc(c.name)} · ${c.extension === "guitar" ? "🎸 Guitar ready" : c.extension ? esc(c.extension) + " attached" : "plug a guitar into the remote"}${c.battery != null ? ` · ${Math.round(c.battery * 100)}%` : ""}</li>`)
    .join("");
  return `<h3>Wii guitars</h3>
    ${rows ? `<ul class="rr-wii-list">${rows}</ul>` : `<p class="rr-muted">Plug the guitar into a Wii Remote, then pair the remote over Bluetooth or a Mayflash DolphinBar in mode 4.</p>`}
    <button id="rrWiiPair">Pair a Wii Remote</button>`;
}
let controllerTimer = null;
function updateLive() {
  if (view !== "controller") return;
  // A controller plugged in or removed since the last draw.
  if (!input.capture && !bindingPad && document.querySelectorAll("#rrController .rr-pad").length !== input.pads().length) return renderController();
  const wii = document.getElementById("rrWii");
  const html = wii && wiiPanel();
  if (wii && wii.dataset.html !== html) {
    wii.innerHTML = html;
    wii.dataset.html = html;
    wii.querySelector("#rrWiiPair")?.addEventListener("click", () => input.hub?.pair?.());
  }
  for (const pad of input.pads()) {
    const live = document.querySelector(`[data-live="${pad.index}"]`);
    if (!live) continue;
    const state = input.padState.get(pad.index) || {};
    live.querySelectorAll("[data-fret]").forEach((f) => f.classList.toggle("on", !!(state.mask & (1 << Number(f.dataset.fret)))));
    live.querySelector("[data-strum]").classList.toggle("on", !!state.strum);
    live.querySelector("[data-star]").classList.toggle("on", !!state.star);
    live.querySelector("[data-whammy]").value = input.whammy;
    const raw = document.querySelector(`[data-raw="${pad.index}"]`);
    if (raw?.closest("details")?.open) {
      const pressed = pad.buttons.map((b, i) => (b.pressed || b.value > 0.5 ? i : null)).filter((i) => i != null);
      raw.textContent = `mapping: ${pad.mapping || "none"}\nbuttons held: ${pressed.join(", ") || "none"}\naxes: ${pad.axes.map((a, i) => `${i}=${a.toFixed(2)}`).join("  ")}`;
    }
  }
}

// One question per Xbox pad that could be a guitar or a gamepad. Asked on the
// menus only, and the answer is remembered for that controller name.
const askedGuitar = new Set();
function askGuitar() {
  const box = document.getElementById("rrPadAsk");
  if (!box) return;
  const pad = game && !game.paused ? null : input.pads().find((p) => input.needsGuitarAnswer(p) && !askedGuitar.has(p.id));
  if (!pad) {
    if (!box.hidden) box.hidden = true;
    return;
  }
  if (!box.hidden && box.dataset.pad === pad.id) return;
  box.dataset.pad = pad.id;
  box.innerHTML = `<span class="rr-pad-ask-icon" aria-hidden="true">🎸</span><p><strong>Xbox controller connected.</strong> Is it a guitar? Browsers name Xbox 360 guitars and gamepads the same.</p><button class="primary" data-answer="guitar">Yes, a guitar</button><button data-answer="gamepad">No, a gamepad</button>`;
  box.hidden = false;
  box.querySelectorAll("[data-answer]").forEach((b) =>
    b.addEventListener("click", () => {
      askedGuitar.add(pad.id);
      const live = input.pads().find((p) => p.id === pad.id) || pad;
      input.answerGuitar(live, b.dataset.answer === "guitar");
      box.hidden = true;
      notice(b.dataset.answer === "guitar" ? "Guitar layout on: green A, red B, yellow Y, blue X, orange LB, strum on the D-pad." : "Gamepad layout on. Change it any time in the Controller tab.");
      if (view === "controller") renderController();
    }),
  );
}
async function bindWizard(pad) {
  if (!pad) return;
  const box = document.getElementById("rrBindWizard");
  const steps = [...FRET_NAMES.map((n) => ["frets", `${n} fret`]), ["strum", "Strum down"], ["strum", "Strum up"], ["star", "Overdrive (Select or tilt)"], ["pause", "Start / pause"], ["whammy", "Whammy bar (push it all the way)"]];
  const profile = { frets: [], strum: [], star: [], pause: [], whammy: null };
  bindingPad = pad;
  for (const [slot, label] of steps) {
    box.innerHTML = `<div class="rr-wizard"><p>Press <strong>${label}</strong> on your guitar…</p><button id="rrSkip">Skip</button><button id="rrStop">Cancel</button></div>`;
    let skipped = false;
    let cancelled = false;
    box.querySelector("#rrSkip").onclick = () => {
      skipped = true;
      input.cancelCapture();
    };
    box.querySelector("#rrStop").onclick = () => {
      cancelled = true;
      input.cancelCapture();
    };
    const bind = await input.captureNext(pad);
    if (cancelled) {
      box.innerHTML = "";
      bindingPad = null;
      return renderController();
    }
    if (skipped || !bind) {
      if (slot === "frets") profile.frets.push({ button: 99 });
      continue;
    }
    if (slot === "whammy") profile.whammy = bind.axis != null ? { axis: bind.axis } : null;
    else if (slot === "frets") profile.frets.push(bind);
    else profile[slot].push(bind);
    sfx("menu", settings.effects);
    await new Promise((r) => setTimeout(r, 250));
  }
  input.saveCustom(pad, profile);
  box.innerHTML = `<p class="rr-ok">Saved custom bindings for this guitar.</p>`;
  bindingPad = null;
  setTimeout(renderController, 900);
}
function calibrate() {
  const c = audioContext();
  const beat = 0.5;
  const start = c.currentTime + 0.6;
  const clicks = Array.from({ length: 12 }, (_, i) => start + i * beat);
  const taps = [];
  const out = document.getElementById("rrCalOut");
  const dots = document.getElementById("rrCalDots");
  dots.innerHTML = clicks.map(() => "<i></i>").join("");
  for (const [i, at] of clicks.entries()) {
    const osc = c.createOscillator();
    const env = c.createGain();
    osc.frequency.value = i % 4 ? 1000 : 1500;
    env.gain.setValueAtTime(0.4 * Math.max(0.2, settings.effects * 2), at);
    env.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
    osc.connect(env).connect(c.destination);
    osc.start(at);
    osc.stop(at + 0.06);
  }
  out.textContent = "Strum (or press Enter) on each click…";
  input.enabled = true;
  const record = () => {
    const heard = heardClock();
    const nearest = clicks.reduce((best, at) => (Math.abs(at - heard) < Math.abs(best - heard) ? at : best), clicks[0]);
    taps.push(heard - nearest);
    const idx = clicks.indexOf(nearest);
    dots.children[idx]?.classList.add("on");
  };
  input.on({ strum: record, frets: (mask) => mask && record() });
  setTimeout(() => {
    input.enabled = false;
    input.on({ strum() {}, frets() {} });
    const sorted = taps.filter((d) => Math.abs(d) < 0.3).sort((a, b) => a - b).slice(2);
    if (sorted.length < 4) {
      out.textContent = "Not enough strums were heard. Try again.";
      return;
    }
    const median = sorted[Math.floor(sorted.length / 2)];
    settings.delay = Math.round(median * 1000);
    saveSettings();
    out.textContent = `Audio delay set to ${settings.delay} ms`;
  }, (clicks.length * beat + 1.2) * 1000);
}

// ---------------------------------------------------------------- settings
function renderSettings() {
  const el = document.getElementById("rrSettings");
  el.innerHTML = `
    <section class="rr-panel rr-settings">
      <h2>Settings</h2>
      <label>Note speed <input type="range" min="1" max="10" step="1" id="rsSpeed" value="${settings.speed}"><output>${settings.speed}</output></label>
      <label>Audio delay (ms) <input type="range" min="-200" max="300" step="5" id="rsDelay" value="${settings.delay}"><output>${settings.delay}</output></label>
      <label>Music volume <input type="range" min="0" max="1" step="0.05" id="rsMusic" value="${settings.music}"><output>${Math.round(settings.music * 100)}%</output></label>
      <label>Effects volume <input type="range" min="0" max="1" step="0.05" id="rsEffects" value="${settings.effects}"><output>${Math.round(settings.effects * 100)}%</output></label>
      <label>Input style <select id="rsStyle">
        <option value="auto" ${settings.style === "auto" ? "selected" : ""}>Automatic (strum on guitar, tap on keyboard and touch)</option>
        <option value="strum" ${settings.style === "strum" ? "selected" : ""}>Always strum</option>
        <option value="tap" ${settings.style === "tap" ? "selected" : ""}>Always tap (no strum)</option></select></label>
      <label>Motion <select id="rsMotion">
        <option value="auto" ${settings.motion === "auto" ? "selected" : ""}>Follow my system setting</option>
        <option value="full" ${settings.motion === "full" ? "selected" : ""}>Full effects</option>
        <option value="reduce" ${settings.motion === "reduce" ? "selected" : ""}>Reduced motion</option></select></label>
      <label>Effects intensity <input type="range" min="0" max="1.5" step="0.1" id="rsFx" value="${settings.fx}"><output>${Math.round(settings.fx * 100)}%</output></label>
      <label class="rr-toggle"><input type="checkbox" id="rsNoFail" ${settings.noFail ? "checked" : ""}> No fail (the rock meter can't end your song)</label>
      <label class="rr-toggle"><input type="checkbox" id="rsPreviews" ${settings.previews ? "checked" : ""}> Play song previews in the song list</label>
      <label class="rr-toggle"><input type="checkbox" id="rsCareer" ${settings.careerLocks ? "checked" : ""}> Career: unlock built-in tiers with stars</label>
      <p class="rr-muted">Settings stay on this device.</p>
    </section>`;
  const bindRange = (id, key, fmt = (v) => v) =>
    el.querySelector(id).addEventListener("input", (e) => {
      settings[key] = Number(e.target.value);
      e.target.nextElementSibling.textContent = fmt(settings[key]);
      saveSettings();
    });
  bindRange("#rsSpeed", "speed");
  bindRange("#rsDelay", "delay");
  bindRange("#rsMusic", "music", (v) => Math.round(v * 100) + "%");
  bindRange("#rsEffects", "effects", (v) => Math.round(v * 100) + "%");
  bindRange("#rsFx", "fx", (v) => Math.round(v * 100) + "%");
  el.querySelector("#rsStyle").addEventListener("change", (e) => ((settings.style = e.target.value), saveSettings()));
  el.querySelector("#rsMotion").addEventListener("change", (e) => ((settings.motion = e.target.value), saveSettings(), applyFxLevel()));
  el.querySelector("#rsFx").addEventListener("input", applyFxLevel);
  el.querySelector("#rsNoFail").addEventListener("change", (e) => ((settings.noFail = e.target.checked), saveSettings()));
  el.querySelector("#rsCareer").addEventListener("change", (e) => ((settings.careerLocks = e.target.checked), saveSettings()));
  el.querySelector("#rsPreviews").addEventListener("change", (e) => ((settings.previews = e.target.checked), saveSettings(), settings.previews || stopPreview()));
}

export { C, esc, fmtTime, local, KEY_DEFAULTS, detectPreset };
// Read-only hook for automated browser checks.
export const debug = { get game() { return game; }, get preview() { return preview; }, get input() { return input; } };
