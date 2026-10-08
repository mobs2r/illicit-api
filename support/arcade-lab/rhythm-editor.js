// Riff Rush Beat Map Maker: chart a song against its waveform, record by
// playing along, auto-draft from the audio, and publish for everyone.
import { context, notice, api } from "./app.js";
import { library, importAudioFile, loadAudio, renderDemo, renderSong, peaks, monoSamples, sfx, Player, audioContext } from "./rhythm-audio.js";
import "./rhythm-songs.js";
import { input, settings, FRET_COLORS, C, esc, fmtTime } from "./rhythm.js";

const SNAPS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
const OPEN_COLOR = "#c77dff";
let ed = null;

function blankChart() {
  return {
    title: "",
    artist: "",
    charter: context.name || "",
    resolution: C.RES,
    offset: 0,
    tempos: [{ tick: 0, bpm: 120 }],
    ts: [{ tick: 0, num: 4 }],
    sections: [],
    audio: { sha256: "", name: "", duration: 0 },
    tracks: { expert: { notes: [], sp: [] } },
  };
}
const clone = (value) => JSON.parse(JSON.stringify(value));

export function mountEditor(host, deps) {
  if (ed && ed.host === host && !deps.record) {
    ed.resize();
    return;
  }
  ed?.destroy();
  ed = new Editor(host, deps);
}

class Editor {
  constructor(host, deps) {
    this.host = host;
    this.deps = deps;
    const record = deps.record || {};
    this.record = { localId: record.localId || crypto.randomUUID(), remoteId: record.remoteId || null, published: !!record.published, audioSha: record.audioSha || "", guitarSha: record.guitarSha || "" };
    this.chart = record.chart ? clone(record.chart) : blankChart();
    for (const diff of C.DIFFICULTIES) if (this.chart.tracks[diff]) this.chart.tracks[diff].sp ||= [];
    this.diff = C.DIFFICULTIES.find((d) => this.chart.tracks[d]) || "expert";
    this.snap = 4;
    this.zoom = 260;
    this.time = 0;
    this.tool = "note";
    this.undoStack = [];
    this.redoStack = [];
    this.recording = false;
    this.metronome = true;
    this.claps = true;
    this.rate = 1;
    this.taps = [];
    this.hover = null;
    this.drag = null;
    this.dirty = false;
    this.player = new Player(null);
    this.render();
    this.loadAudioFor().then(() => this.draw());
    this.onKey = this.onKey.bind(this);
    window.addEventListener("keydown", this.onKey);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.canvas);
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
    this.autosave = setInterval(() => this.dirty && this.save(true), 15000);
  }
  destroy() {
    this.player.stop();
    cancelAnimationFrame(this.raf);
    clearInterval(this.autosave);
    window.removeEventListener("keydown", this.onKey);
    this.ro.disconnect();
    input.enabled = false;
  }
  get tm() {
    return C.tempoMap(this.chart);
  }
  get track() {
    this.chart.tracks[this.diff] ||= { notes: [], sp: [] };
    return this.chart.tracks[this.diff];
  }
  get grid() {
    return this.chart.resolution / this.snap;
  }
  get duration() {
    return Math.max(this.buffer?.duration || 0, this.chart.audio.duration || 0, C.chartEnd(this.withNotes()) + 4, 30);
  }
  withNotes() {
    return { ...this.chart, tracks: Object.fromEntries(Object.entries(this.chart.tracks).filter(([, t]) => t.notes.length)) };
  }

  async loadAudioFor() {
    const chart = this.chart;
    try {
      if (chart.audio.builtin === "demo" || globalThis.RhythmSongs?.has(chart.audio.builtin)) {
        const demo = chart.audio.builtin === "demo" ? await renderDemo(C.demoSong()) : await renderSong(globalThis.RhythmSongs.score(chart.audio.builtin));
        this.setBuffer(demo.main, demo.guitar);
      } else if (this.record.audioSha) {
        const buffer = await loadAudio(this.record.audioSha);
        const guitar = this.record.guitarSha ? await loadAudio(this.record.guitarSha) : null;
        if (buffer) this.setBuffer(buffer, guitar);
      }
    } catch {
      notice("The saved audio could not be decoded. Choose the file again.");
    }
    this.updateFields();
  }
  setBuffer(buffer, guitar = null) {
    this.player.stop();
    this.buffer = buffer;
    this.player = new Player(buffer, guitar);
    this.wave = peaks(buffer, Math.ceil(buffer.duration * 200));
    this.chart.audio.duration = buffer.duration;
  }

  render() {
    const list = `<option value="">New chart</option>`;
    this.host.innerHTML = `
    <div class="rre">
      <div class="rre-bar">
        <select id="reOpen" aria-label="Open a chart">${list}</select>
        <label class="rr-file-button primary">♪ Song audio<input type="file" id="reAudio" accept="audio/*,.ogg,.opus"></label>
        <span class="rre-audio" id="reAudioName">No audio loaded</span>
        <input id="reTitle" placeholder="Song title" maxlength="80" aria-label="Song title">
        <input id="reArtist" placeholder="Artist" maxlength="80" aria-label="Artist">
        <input id="reCharter" placeholder="Charted by" maxlength="40" aria-label="Charter">
      </div>
      <div class="rre-tools">
        <label>BPM <input id="reBpm" type="number" min="20" max="400" step="0.01"></label>
        <button id="reTap" title="Tap along to the beat (T)">Tap tempo</button>
        <button id="reTempoAdd" title="Add a tempo change at the playhead">+ Tempo change</button>
        <label>Offset <input id="reOffset" type="number" step="0.001" min="-5" max="30"> s</label>
        <label>Snap <select id="reSnap">${SNAPS.map((s) => `<option value="${s}">1/${s * 4}</option>`).join("")}</select></label>
        <label>Difficulty <select id="reDiff">${C.DIFFICULTIES.map((d) => `<option value="${d}">${d[0].toUpperCase() + d.slice(1)}</option>`).join("")}</select></label>
        <div class="rre-seg" role="radiogroup" aria-label="Tool">
          <button data-tool="note" aria-checked="true" role="radio">Notes</button>
          <button data-tool="sp" aria-checked="false" role="radio">Overdrive</button>
          <button data-tool="section" aria-checked="false" role="radio">Sections</button>
        </div>
        <button id="reUndo" title="Undo (Ctrl+Z)">↶</button><button id="reRedo" title="Redo (Ctrl+Shift+Z)">↷</button>
      </div>
      <div class="rre-main">
        <canvas id="reCanvas" tabindex="0" aria-label="Chart timeline. Click a lane to add a note, drag up for a sustain."></canvas>
        <aside class="rre-side">
          <div class="rre-transport">
            <button class="primary" id="rePlay">▶ Play</button>
            <select id="reRate" aria-label="Playback speed"><option value="1">100%</option><option value="0.75">75%</option><option value="0.5">50%</option></select>
          </div>
          <label class="rr-toggle"><input type="checkbox" id="reRec"> Record by playing along</label>
          <label class="rr-toggle"><input type="checkbox" id="reMet" checked> Metronome</label>
          <label class="rr-toggle"><input type="checkbox" id="reClap" checked> Note claps</label>
          <p class="rre-stats" id="reStats"></p>
          <h3>Build faster</h3>
          <button id="reDraft">✨ Auto-draft from audio</button>
          <button id="reFill">Generate easier difficulties</button>
          <h3>Chart</h3>
          <button class="primary" id="reTest">▶ Playtest</button>
          <button id="reSave">Save on this device</button>
          <button id="rePublish">Publish</button>
          <button id="reUnpublish" hidden>Unpublish</button>
          <details><summary>Import and export</summary>
            <label class="rr-file-button">Import .chart<input type="file" id="reImport" accept=".chart"></label>
            <button id="reExport">Export .chart</button>
            <button id="reJson">Export JSON</button>
          </details>
          <details class="rr-help"><summary>Shortcuts</summary>
            <p><kbd>Space</kbd> play · <kbd>1</kbd>–<kbd>5</kbd> note at playhead · <kbd>6</kbd> open note · <kbd>Del</kbd> clear playhead · <kbd>↑</kbd><kbd>↓</kbd> step · <kbd>PgUp</kbd><kbd>PgDn</kbd> measure · <kbd>[</kbd><kbd>]</kbd> snap · <kbd>T</kbd> tap tempo · <kbd>Ctrl+Z</kbd> undo · <kbd>Ctrl+S</kbd> save</p>
            <p>Click a lane to add a note, drag upward for a sustain, click again to remove. <kbd>Shift</kbd>-click flips hammer-on, <kbd>Alt</kbd>-click makes a tap note, right-click deletes.</p>
          </details>
        </aside>
      </div>
    </div>`;
    const $ = (id) => this.host.querySelector("#" + id);
    this.canvas = $("reCanvas");
    this.ctx = this.canvas.getContext("2d");
    this.refreshOpenList();
    $("reOpen").addEventListener("change", async (e) => {
      if (this.dirty && !confirm("Leave this chart? Unsaved changes are kept only after Save.")) return;
      const record = e.target.value ? await library.getChart(e.target.value) : null;
      mountEditor(this.host, { ...this.deps, record: record || { chart: blankChart() } });
    });
    $("reAudio").addEventListener("change", async (e) => {
      try {
        const audio = await importAudioFile(e.target.files[0]);
        this.record.audioSha = audio.sha256;
        this.record.guitarSha = "";
        delete this.chart.audio.builtin;
        this.chart.audio = { sha256: audio.sha256, name: audio.name, duration: audio.duration };
        this.setBuffer(audio.buffer);
        if (!this.chart.title) this.chart.title = audio.name.replace(/\.[^.]+$/, "").slice(0, 80);
        this.updateFields();
        this.touch();
      } catch (error) {
        notice(error.message || "That audio file could not be decoded.");
      }
      e.target.value = "";
    });
    for (const [id, key] of [["reTitle", "title"], ["reArtist", "artist"], ["reCharter", "charter"]])
      $(id).addEventListener("input", (e) => {
        this.chart[key] = e.target.value;
        this.touch();
      });
    $("reBpm").addEventListener("change", (e) => this.setBpm(Number(e.target.value)));
    $("reOffset").addEventListener("change", (e) => {
      this.push();
      this.chart.offset = Math.max(-5, Math.min(30, Number(e.target.value) || 0));
      this.touch();
    });
    $("reSnap").addEventListener("change", (e) => (this.snap = Number(e.target.value)));
    $("reDiff").addEventListener("change", (e) => {
      this.diff = e.target.value;
      this.updateFields();
    });
    this.host.querySelectorAll("[data-tool]").forEach((b) =>
      b.addEventListener("click", () => {
        this.tool = b.dataset.tool;
        this.host.querySelectorAll("[data-tool]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
      }),
    );
    $("reUndo").addEventListener("click", () => this.undo());
    $("reRedo").addEventListener("click", () => this.redo());
    $("reTap").addEventListener("click", () => this.tapTempo());
    $("reTempoAdd").addEventListener("click", () => this.addTempoChange());
    this.playButton = $("rePlay");
    this.playButton.addEventListener("click", () => this.togglePlay());
    $("reRate").addEventListener("change", (e) => {
      this.rate = Number(e.target.value);
      const playing = this.player.playing;
      const at = this.player.time();
      this.player.pause();
      this.player.rate = this.rate;
      if (playing) this.player.play(at);
    });
    $("reRec").addEventListener("change", (e) => this.setRecording(e.target.checked));
    $("reMet").addEventListener("change", (e) => (this.metronome = e.target.checked));
    $("reClap").addEventListener("change", (e) => (this.claps = e.target.checked));
    $("reDraft").addEventListener("click", () => this.autoDraft());
    $("reFill").addEventListener("click", () => {
      if (!this.chart.tracks.expert?.notes.length) return notice("Chart Expert first; easier difficulties are built from it.");
      if (["hard", "medium", "easy"].some((d) => this.chart.tracks[d]?.notes.length) && !confirm("Replace the Hard, Medium and Easy charts with generated ones?")) return;
      this.push();
      C.fillDifficulties(this.chart);
      this.touch();
      notice("Hard, Medium and Easy were generated from Expert. Fine-tune them by switching difficulty.");
    });
    $("reTest").addEventListener("click", () => {
      const chart = this.normalized();
      if (!chart) return;
      this.player.pause();
      if (!chart.tracks[this.diff]) return notice("This difficulty has no notes yet.");
      this.deps.playtest(chart, this.record.audioSha, this.diff);
    });
    $("reSave").addEventListener("click", () => this.save());
    $("rePublish").addEventListener("click", () => this.publish());
    $("reUnpublish").addEventListener("click", () => this.unpublish());
    $("reImport").addEventListener("change", async (e) => {
      try {
        const parsed = C.parseDotChart(await e.target.files[0].text());
        this.push();
        const audio = this.chart.audio;
        this.chart = { ...parsed, audio };
        for (const d of C.DIFFICULTIES) if (this.chart.tracks[d]) this.chart.tracks[d].sp ||= [];
        this.diff = C.DIFFICULTIES.find((d) => this.chart.tracks[d]) || "expert";
        this.updateFields();
        this.touch();
        notice("Chart imported. Load its audio if you have not already.");
      } catch (error) {
        notice(error.message || "That .chart file could not be read.");
      }
      e.target.value = "";
    });
    $("reExport").addEventListener("click", () => {
      const chart = this.normalized();
      if (chart) download("notes.chart", C.toDotChart(chart), "text/plain");
    });
    $("reJson").addEventListener("click", () => {
      const chart = this.normalized();
      if (chart) download(`${(chart.title || "chart").replace(/[^\w-]+/g, "_")}.riffrush.json`, JSON.stringify(chart), "application/json");
    });
    this.canvas.addEventListener("pointerdown", (e) => this.pointerDown(e));
    this.canvas.addEventListener("pointermove", (e) => this.pointerMove(e));
    this.canvas.addEventListener("pointerup", (e) => this.pointerUp(e));
    this.canvas.addEventListener("pointerleave", () => (this.hover = null));
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) this.zoom = Math.max(60, Math.min(1200, this.zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
        else this.seek(this.time - (e.deltaY / this.zoom) * 1.2);
      },
      { passive: false },
    );
    this.updateFields();
  }
  async refreshOpenList() {
    const select = this.host.querySelector("#reOpen");
    const charts = (await library.listCharts()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    select.innerHTML = `<option value="">New chart</option>` + charts.map((r) => `<option value="${esc(r.localId)}" ${r.localId === this.record.localId ? "selected" : ""}>${esc(r.chart.title)} – ${esc(r.chart.artist)}</option>`).join("");
  }
  updateFields() {
    const $ = (id) => this.host.querySelector("#" + id);
    if (!$("reTitle")) return;
    $("reTitle").value = this.chart.title || "";
    $("reArtist").value = this.chart.artist || "";
    $("reCharter").value = this.chart.charter || "";
    $("reBpm").value = this.tempoAt(this.playTick()).bpm;
    $("reOffset").value = this.chart.offset;
    $("reSnap").value = this.snap;
    $("reDiff").value = this.diff;
    $("reAudioName").textContent = this.chart.audio.builtin ? "Built-in track" : this.buffer ? `${this.chart.audio.name} · ${fmtTime(this.buffer.duration)}` : "No audio loaded";
    $("rePublish").textContent = this.record.remoteId && this.record.published ? "Update published chart" : "Publish";
    $("reUnpublish").hidden = !(this.record.remoteId && this.record.published);
    this.stats();
  }
  stats() {
    const el = this.host.querySelector("#reStats");
    if (!el) return;
    const counts = C.DIFFICULTIES.map((d) => `${d[0].toUpperCase() + d.slice(1)} ${new Set((this.chart.tracks[d]?.notes || []).map((n) => n[0])).size}`).join(" · ");
    el.textContent = `Notes: ${counts}${this.dirty ? " · unsaved" : ""}${this.record.published ? " · published" : ""}`;
  }

  // ------------------------------------------------------------ editing
  push() {
    this.undoStack.push(JSON.stringify(this.chart));
    if (this.undoStack.length > 150) this.undoStack.shift();
    this.redoStack = [];
  }
  undo() {
    if (!this.undoStack.length) return;
    this.redoStack.push(JSON.stringify(this.chart));
    this.chart = JSON.parse(this.undoStack.pop());
    this.updateFields();
    this.touch(false);
  }
  redo() {
    if (!this.redoStack.length) return;
    this.undoStack.push(JSON.stringify(this.chart));
    this.chart = JSON.parse(this.redoStack.pop());
    this.updateFields();
    this.touch(false);
  }
  touch() {
    this.dirty = true;
    this.stats();
  }
  tempoAt(tick) {
    let tempo = this.chart.tempos[0];
    for (const t of this.chart.tempos) if (t.tick <= tick) tempo = t;
    return tempo;
  }
  setBpm(bpm) {
    if (!(bpm >= 20 && bpm <= 400)) return notice("Tempo must be between 20 and 400 BPM.");
    this.push();
    this.tempoAt(this.playTick()).bpm = Math.round(bpm * 1000) / 1000;
    this.touch();
    this.updateFields();
  }
  addTempoChange() {
    const tick = this.snapTick(this.playTick());
    const bpm = Number(prompt(`Tempo from measure ${Math.floor(tick / (this.chart.resolution * 4)) + 1}, beat ${Math.floor((tick / this.chart.resolution) % 4) + 1} (BPM). Leave blank to remove a change here.`, this.tempoAt(tick).bpm));
    this.push();
    this.chart.tempos = this.chart.tempos.filter((t) => t.tick !== tick || t.tick === 0);
    if (bpm >= 20 && bpm <= 400) {
      if (tick === 0) this.chart.tempos[0].bpm = bpm;
      else this.chart.tempos.push({ tick, bpm });
    }
    this.chart.tempos.sort((a, b) => a.tick - b.tick);
    this.touch();
    this.updateFields();
  }
  tapTempo() {
    const now = performance.now();
    if (this.taps.length && now - this.taps[this.taps.length - 1] > 2000) this.taps = [];
    this.taps.push(now);
    this.taps = this.taps.slice(-9);
    const btn = this.host.querySelector("#reTap");
    if (this.taps.length < 3) return (btn.textContent = `Tap… (${this.taps.length})`);
    const gaps = this.taps.slice(1).map((t, i) => t - this.taps[i]);
    const bpm = Math.round((60000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length)) * 10) / 10;
    btn.textContent = `${bpm} BPM · tap again`;
    clearTimeout(this.tapTimer);
    this.tapTimer = setTimeout(() => {
      btn.textContent = "Tap tempo";
      if (this.taps.length >= 4) this.setBpm(bpm);
      this.taps = [];
    }, 2200);
  }
  playTick() {
    return Math.max(0, C.secToTick(this.tm, this.time));
  }
  snapTick(tick) {
    return Math.max(0, Math.round(tick / this.grid) * this.grid);
  }
  noteAt(tick, lane) {
    return this.track.notes.findIndex((n) => n[0] === tick && n[1] === lane);
  }
  toggleNote(tick, lane, len = 0) {
    this.push();
    const i = this.noteAt(tick, lane);
    if (i >= 0) this.track.notes.splice(i, 1);
    else {
      if (lane === C.OPEN) this.track.notes = this.track.notes.filter((n) => n[0] !== tick);
      else this.track.notes = this.track.notes.filter((n) => !(n[0] === tick && n[1] === C.OPEN));
      this.track.notes.push([tick, lane, len, 0]);
      this.track.notes.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      sfx("clap", settings.effects * 0.6);
    }
    this.touch();
  }
  addRecorded(tick, mask) {
    const lanes = mask ? [0, 1, 2, 3, 4].filter((l) => mask & (1 << l)) : [C.OPEN];
    this.track.notes = this.track.notes.filter((n) => n[0] !== tick);
    for (const lane of lanes) this.track.notes.push([tick, lane, 0, 0]);
    this.track.notes.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    this.touch();
  }
  setFlag(tick, flag) {
    const group = this.track.notes.filter((n) => n[0] === tick);
    if (!group.length) return;
    this.push();
    const on = !(group[0][3] & flag);
    for (const n of group) n[3] = on ? n[3] | flag : n[3] & ~flag;
    this.touch();
  }

  // ------------------------------------------------------------ timeline
  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.dpr = dpr;
    this.W = rect.width;
    this.H = rect.height;
  }
  layout() {
    const laneW = Math.min(64, Math.max(34, (this.W - 180) / 6));
    const left = this.W / 2 - laneW * 2.5;
    return { laneW, left, strike: this.H - 70 };
  }
  yForTime(sec) {
    return this.layout().strike - (sec - this.time) * this.zoom;
  }
  timeForY(y) {
    return this.time + (this.layout().strike - y) / this.zoom;
  }
  hit(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const { laneW, left } = this.layout();
    const lane = Math.floor((x - left) / laneW);
    const rawTick = C.secToTick(this.tm, this.timeForY(y));
    return { x, y, lane: lane >= 0 && lane < 5 ? lane : -1, tick: this.snapTick(rawTick), rawTick };
  }
  pointerDown(e) {
    this.canvas.focus();
    const p = this.hit(e);
    if (this.tool === "section") {
      const near = this.chart.sections.find((s) => Math.abs(s.tick - p.tick) < this.grid / 2);
      const name = prompt(near ? "Rename this section (leave blank to remove it)" : "Section name (for example Verse, Chorus, Solo)", near?.name || "");
      if (name == null) return;
      this.push();
      this.chart.sections = this.chart.sections.filter((s) => s !== near);
      if (name.trim()) this.chart.sections.push({ tick: near ? near.tick : p.tick, name: name.trim().slice(0, 40) });
      this.chart.sections.sort((a, b) => a.tick - b.tick);
      return this.touch();
    }
    if (this.tool === "sp") {
      const phrase = this.track.sp.findIndex(([t, len]) => p.rawTick >= t && p.rawTick < t + len);
      if (phrase >= 0) {
        this.push();
        this.track.sp.splice(phrase, 1);
        return this.touch();
      }
      this.drag = { kind: "sp", from: p.tick, to: p.tick + this.grid };
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (p.lane < 0) return;
    const existing = this.noteAt(p.tick, p.lane);
    if (e.button === 2) {
      if (existing >= 0) this.toggleNote(p.tick, p.lane);
      return;
    }
    if (existing >= 0 && e.shiftKey) return this.setFlag(p.tick, C.FLAG_FORCE);
    if (existing >= 0 && e.altKey) return this.setFlag(p.tick, C.FLAG_TAP);
    if (existing < 0) this.toggleNote(p.tick, p.lane);
    this.drag = { kind: "note", tick: p.tick, lane: p.lane, created: existing < 0, moved: false, y: p.y };
    this.canvas.setPointerCapture(e.pointerId);
  }
  pointerMove(e) {
    const p = this.hit(e);
    this.hover = p;
    if (!this.drag) return;
    if (this.drag.kind === "sp") {
      this.drag.to = Math.max(this.drag.from + this.grid, p.tick);
      return;
    }
    if (Math.abs(p.y - this.drag.y) < 6 && !this.drag.moved) return;
    if (!this.drag.moved && !this.drag.created) this.push();
    this.drag.moved = true;
    const len = Math.max(0, p.tick - this.drag.tick);
    for (const n of this.track.notes) if (n[0] === this.drag.tick) n[2] = len >= this.grid ? len : 0;
    this.touch();
  }
  pointerUp() {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    if (drag.kind === "sp") {
      this.push();
      this.track.sp.push([drag.from, drag.to - drag.from]);
      this.track.sp.sort((a, b) => a[0] - b[0]);
      return this.touch();
    }
    if (!drag.created && !drag.moved) this.toggleNote(drag.tick, drag.lane);
  }

  draw() {
    const { ctx } = this;
    if (!this.W) this.resize();
    const W = this.W;
    const H = this.H;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const { laneW, left, strike } = this.layout();
    const tm = this.tm;
    const res = this.chart.resolution;
    const atlantis = context.product === "atlantis";
    ctx.fillStyle = atlantis ? "#07121f" : "#100a0c";
    ctx.fillRect(0, 0, W, H);
    const top = this.timeForY(0);
    const bottom = this.timeForY(H);
    // Waveform behind the lanes.
    if (this.wave) {
      ctx.fillStyle = atlantis ? "rgba(90,170,255,0.22)" : "rgba(255,120,110,0.2)";
      const cx = left + laneW * 2.5;
      const span = laneW * 2.4;
      for (let y = 0; y < H; y += 2) {
        const sec = this.timeForY(y);
        const b = Math.floor(sec * 200);
        if (b < 0 || b * 2 + 1 >= this.wave.length) continue;
        const min = this.wave[b * 2];
        const max = this.wave[b * 2 + 1];
        ctx.fillRect(cx + min * span, y, Math.max(1, (max - min) * span), 2);
      }
    }
    // Lanes.
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = i % 2 ? "rgba(255,255,255,0.03)" : "rgba(255,255,255,0.05)";
      ctx.fillRect(left + i * laneW, 0, laneW, H);
    }
    // Grid.
    const startTick = Math.max(0, Math.floor(C.secToTick(tm, bottom) / this.grid) * this.grid);
    const endTick = C.secToTick(tm, top);
    const num = this.chart.ts?.[0]?.num || 4;
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.textAlign = "right";
    for (let tick = startTick; tick <= endTick; tick += this.grid) {
      const y = this.yForTime(C.tickToSec(tm, tick));
      const measure = tick % (res * num) === 0;
      const beat = tick % res === 0;
      ctx.strokeStyle = measure ? "rgba(255,255,255,0.55)" : beat ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.07)";
      ctx.lineWidth = measure ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(left - (measure ? 12 : 0), y);
      ctx.lineTo(left + laneW * 5, y);
      ctx.stroke();
      if (measure) {
        ctx.fillStyle = "rgba(255,255,255,0.6)";
        ctx.fillText(String(tick / (res * num) + 1), left - 16, y + 4);
      }
    }
    // Tempo markers and sections.
    ctx.textAlign = "left";
    for (const t of this.chart.tempos) {
      const y = this.yForTime(C.tickToSec(tm, t.tick));
      if (y < -20 || y > H + 20) continue;
      ctx.fillStyle = "#ffd23f";
      ctx.fillText(`♩ ${t.bpm}`, 10, y + 4);
    }
    for (const s of this.chart.sections) {
      const y = this.yForTime(C.tickToSec(tm, s.tick));
      if (y < -20 || y > H + 20) continue;
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.fillRect(left + laneW * 5 + 16, y - 1, 6, 2);
      ctx.fillText(s.name, left + laneW * 5 + 26, y + 4);
    }
    // Overdrive phrases.
    const drawPhrase = (from, len, alpha) => {
      const y1 = this.yForTime(C.tickToSec(tm, from));
      const y2 = this.yForTime(C.tickToSec(tm, from + len));
      ctx.fillStyle = `rgba(127,227,255,${alpha})`;
      ctx.fillRect(left + laneW * 5 + 4, y2, 6, y1 - y2);
      ctx.fillStyle = `rgba(127,227,255,${alpha * 0.12})`;
      ctx.fillRect(left, y2, laneW * 5, y1 - y2);
    };
    for (const [from, len] of this.track.sp) drawPhrase(from, len, 0.8);
    if (this.drag?.kind === "sp") drawPhrase(this.drag.from, this.drag.to - this.drag.from, 0.5);
    // Notes.
    const notes = C.buildNotes(this.withNotes(), this.diff);
    for (const n of notes) {
      if (n.time > top + 0.5 || n.end < bottom - 0.5) continue;
      const y = this.yForTime(n.time);
      const lanes = n.open ? [-1] : [0, 1, 2, 3, 4].filter((l) => n.mask & (1 << l));
      for (const lane of lanes) {
        const cx = n.open ? left + laneW * 2.5 : left + laneW * (lane + 0.5);
        const color = n.open ? OPEN_COLOR : FRET_COLORS[lane];
        if (n.end > n.time) {
          const y2 = this.yForTime(n.end);
          ctx.fillStyle = color + "aa";
          if (n.open) ctx.fillRect(left + 6, y2, laneW * 5 - 12, y - y2);
          else ctx.fillRect(cx - laneW * 0.09, y2, laneW * 0.18, y - y2);
        }
        if (n.open) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.roundRect(left + 4, y - 5, laneW * 5 - 8, 10, 5);
          ctx.fill();
          continue;
        }
        const r = laneW * (n.hopo ? 0.26 : 0.34);
        ctx.fillStyle = n.sp >= 0 ? "#e9fbff" : color;
        ctx.beginPath();
        ctx.ellipse(cx, y, r, r * 0.7, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = n.tap ? "#111" : n.hopo ? "#fff" : "rgba(0,0,0,0.45)";
        ctx.beginPath();
        ctx.ellipse(cx, y, r * 0.5, r * 0.34, 0, 0, Math.PI * 2);
        ctx.fill();
        if (n.sp >= 0) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.ellipse(cx, y, r, r * 0.7, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    // Hover ghost.
    if (this.hover && this.hover.lane >= 0 && this.tool === "note" && !this.drag) {
      const y = this.yForTime(C.tickToSec(tm, this.hover.tick));
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = FRET_COLORS[this.hover.lane];
      ctx.beginPath();
      ctx.ellipse(left + laneW * (this.hover.lane + 0.5), y, laneW * 0.34, laneW * 0.24, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    // Strike line, frets and readout.
    ctx.strokeStyle = this.recording ? "#ff4b5c" : "#ffffff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left - 20, strike);
    ctx.lineTo(left + laneW * 5 + 20, strike);
    ctx.stroke();
    for (let i = 0; i < 5; i++) {
      const on = input.mask & (1 << i);
      ctx.strokeStyle = FRET_COLORS[i];
      ctx.fillStyle = on ? FRET_COLORS[i] : "rgba(0,0,0,0.6)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(left + laneW * (i + 0.5), strike + 26, laneW * 0.3, laneW * 0.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    const tick = this.playTick();
    const measureLen = res * num;
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.textAlign = "left";
    ctx.font = "700 12px system-ui, sans-serif";
    ctx.fillText(`${fmtTime(this.time)} · measure ${Math.floor(tick / measureLen) + 1}.${Math.floor((tick % measureLen) / res) + 1} · snap 1/${this.snap * 4}${this.recording ? " · ● REC" : ""}`, 10, H - 12);
  }
  loop() {
    this.raf = requestAnimationFrame(this.loop);
    if (!this.host.isConnected || this.host.closest("[hidden]")) return;
    if (this.player.playing) {
      const prevTick = this.lastTick ?? -1;
      this.time = this.player.heard();
      const tick = this.playTick();
      if (tick > prevTick) {
        const res = this.chart.resolution;
        if (this.metronome && Math.floor(tick / res) !== Math.floor(prevTick / res)) sfx(Math.floor(tick / res) % 4 ? "click" : "accent", settings.effects * 0.7);
        if (this.claps && !this.recording && this.track.notes.some((n) => n[0] > prevTick && n[0] <= tick)) sfx("clap", settings.effects * 0.8);
      }
      this.lastTick = tick;
      if (this.time > this.duration) this.togglePlay();
    }
    this.draw();
  }
  seek(sec) {
    this.time = Math.max(-1, Math.min(this.duration, sec));
    this.lastTick = this.playTick();
    if (this.player.playing) this.player.play(this.time);
    else this.player.offsetAt = this.time;
    this.updateFields();
  }
  togglePlay() {
    audioContext();
    if (this.player.playing) {
      this.player.pause();
      this.time = this.player.time();
      this.playButton.textContent = "▶ Play";
      input.enabled = false;
    } else {
      this.lastTick = this.playTick();
      this.player.rate = this.rate;
      this.player.play(this.time);
      this.playButton.textContent = "❚❚ Pause";
      if (this.recording) this.armRecording();
    }
  }
  setRecording(on) {
    this.recording = on;
    if (on && this.player.playing) this.armRecording();
    if (!on) input.enabled = false;
    if (on) notice(input.device === "guitar" ? "Recording: hold frets and strum along. Notes snap to the grid." : "Recording: press A S D F G (or 1–5) along with the song. Notes snap to the grid.");
  }
  armRecording() {
    input.enabled = true;
    input.reset();
    const place = (mask) => {
      if (!this.player.playing || !this.recording) return;
      const heard = this.player.heard() - (settings.delay / 1000) * this.rate;
      const tick = this.snapTick(C.secToTick(this.tm, heard));
      if (!this.recordStarted) {
        this.push();
        this.recordStarted = true;
      }
      this.addRecorded(tick, mask);
    };
    input.on({
      frets: (mask) => {
        if (input.device === "guitar") return;
        const pressed = mask & ~(this.lastMask || 0);
        this.lastMask = mask;
        if (pressed) place(pressed);
      },
      strum: (source) => source === "guitar" && place(input.mask),
      star() {},
      pause: () => this.togglePlay(),
    });
    this.recordStarted = false;
  }
  onKey(e) {
    if (!this.host.isConnected || this.host.closest("[hidden]")) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== "checkbox" && e.target.type !== "range") return;
    const res = this.chart.resolution;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.code === "KeyZ") return e.preventDefault(), e.shiftKey ? this.redo() : this.undo();
    if (ctrl && e.code === "KeyY") return e.preventDefault(), this.redo();
    if (ctrl && e.code === "KeyS") return e.preventDefault(), this.save();
    if (this.recording && this.player.playing && e.code !== "Space") return;
    if (e.code === "Space") return e.preventDefault(), this.togglePlay();
    const lane = ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6"].indexOf(e.code);
    if (lane >= 0 && !ctrl) {
      e.preventDefault();
      return this.toggleNote(this.snapTick(this.playTick()), lane === 5 ? C.OPEN : lane);
    }
    const stepTo = (tick) => this.seek(C.tickToSec(this.tm, Math.max(0, tick)));
    const at = this.snapTick(this.playTick());
    if (e.code === "ArrowUp") return e.preventDefault(), stepTo(at + this.grid);
    if (e.code === "ArrowDown") return e.preventDefault(), stepTo(at - this.grid);
    if (e.code === "PageUp") return e.preventDefault(), stepTo(at + res * 4);
    if (e.code === "PageDown") return e.preventDefault(), stepTo(at - res * 4);
    if (e.code === "Home") return e.preventDefault(), this.seek(0);
    if (e.code === "BracketLeft" || e.code === "BracketRight") {
      const i = SNAPS.indexOf(this.snap) + (e.code === "BracketRight" ? 1 : -1);
      this.snap = SNAPS[Math.max(0, Math.min(SNAPS.length - 1, i))];
      return this.updateFields();
    }
    if (e.code === "KeyT") return this.tapTempo();
    if (e.code === "Delete" || e.code === "Backspace") {
      e.preventDefault();
      this.push();
      this.track.notes = this.track.notes.filter((n) => n[0] !== at);
      return this.touch();
    }
  }

  // ------------------------------------------------------------ tools
  async autoDraft() {
    if (!this.buffer) return notice("Load the song's audio first.");
    if (this.chart.audio.builtin) return notice("The demo track is already charted.");
    if (this.chart.tracks.expert?.notes.length && !confirm("Replace the Expert chart with an automatic draft?")) return;
    const btn = this.host.querySelector("#reDraft");
    btn.disabled = true;
    btn.textContent = "Listening…";
    await new Promise((r) => setTimeout(r, 30));
    try {
      const analysis = C.detectOnsets(monoSamples(this.buffer), this.buffer.sampleRate);
      const { bpm, offset } = C.estimateTempo(analysis);
      this.push();
      this.chart.tempos = [{ tick: 0, bpm }];
      this.chart.offset = offset;
      const notes = C.draftFromOnsets(analysis.onsets, { bpm, offset, resolution: this.chart.resolution, snap: 2 });
      this.chart.tracks.expert = { notes, sp: [] };
      C.fillDifficulties(this.chart);
      this.diff = "expert";
      this.updateFields();
      this.touch();
      notice(`Drafted ${notes.length} notes at ${bpm} BPM. Check the tempo against the waveform, then polish by hand.`);
    } catch (error) {
      notice("Auto-draft could not analyze this audio.");
    } finally {
      btn.disabled = false;
      btn.textContent = "✨ Auto-draft from audio";
    }
  }
  normalized() {
    try {
      const chart = C.normalizeChart(this.withNotes());
      if (this.chart.audio.builtin) chart.audio.builtin = this.chart.audio.builtin;
      return chart;
    } catch (error) {
      notice(error.message);
      return null;
    }
  }
  async save(quiet = false) {
    let chart;
    try {
      chart = C.normalizeChart(this.withNotes());
    } catch (error) {
      if (!quiet) notice(error.message);
      return null;
    }
    const record = { ...this.record, chart, updatedAt: Date.now() };
    try {
      await library.putChart(record);
      this.dirty = false;
      this.stats();
      if (!quiet) notice("Saved on this device.");
      this.refreshOpenList();
      this.deps.saved?.();
      return record;
    } catch {
      if (!quiet) notice("This browser blocked local storage, so the chart could not be saved. Export it instead.");
      return null;
    }
  }
  async publish() {
    if (!context.token) return notice("Sign in to publish charts.");
    if (this.chart.audio.builtin) return notice("Remixes of the demo can be saved and played, but only charts for your own audio can be published.");
    if (!this.record.audioSha) return notice("Load the song's audio before publishing so players can match it.");
    if (!this.chart.title.trim() || !this.chart.artist.trim()) return notice("Add the song title and artist first.");
    const record = await this.save(true);
    if (!record) return notice("Add some notes before publishing.");
    const btn = this.host.querySelector("#rePublish");
    btn.disabled = true;
    try {
      const data = await api("/api/rhythm/charts", { id: this.record.remoteId || undefined, chart: record.chart, published: true });
      this.record.remoteId = data.id;
      this.record.published = true;
      await library.putChart({ ...record, remoteId: data.id, published: true });
      notice("Published. Anyone with the same song can now play your chart.");
      this.deps.saved?.();
    } catch (error) {
      notice(error.message || "The chart could not be published.");
    } finally {
      btn.disabled = false;
      this.updateFields();
    }
  }
}

Editor.prototype.unpublish = async function () {
  if (!this.record.remoteId || !confirm("Take this chart offline? Scores stay saved, and you can publish it again later.")) return;
  try {
    await api(`/api/rhythm/charts/${this.record.remoteId}/unpublish`, {});
    this.record.published = false;
    const saved = await library.getChart(this.record.localId);
    if (saved) await library.putChart({ ...saved, published: false });
    notice("Unpublished. It is still saved on this device.");
    this.deps.saved?.();
  } catch (error) {
    notice(error.message || "The chart could not be unpublished.");
  }
  this.updateFields();
};

function download(name, body, type) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
