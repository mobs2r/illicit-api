// Riff Rush song library: Clone Hero folders linked from disk (File System
// Access API), folders picked with <input webkitdirectory>, .sng packages and
// loose files. Songs are read from disk when played; only a small metadata
// index is cached, and audio is copied into IndexedDB only on import.
import { audioContext, library, sha256 } from "./rhythm-audio.js";
import "./rhythm-core.js";
import "./rhythm-clonehero.js";

const C = globalThis.RhythmCore;
const CH = globalThis.RhythmCloneHero;
const MAX_DEPTH = 8;
const AUDIO_TYPES = { ogg: "audio/ogg", opus: "audio/ogg", mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", m4a: "audio/mp4" };
const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };
const extOf = (name) => (String(name).match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || "";
const join = (a, b) => (a ? a + "/" + b : b);
const segments = (path) => String(path || "").split("/").filter(Boolean);
const yieldUI = () => new Promise((resolve) => setTimeout(resolve, 0));

// Separate database so the existing illicit-riff-rush stores are untouched.
let dbPromise = null;
function db() {
  if (!dbPromise)
    dbPromise = new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) return reject(new Error("This browser cannot store a song library."));
      const request = indexedDB.open("illicit-riff-rush-library", 1);
      request.onupgradeneeded = () => {
        const d = request.result;
        if (!d.objectStoreNames.contains("folders")) d.createObjectStore("folders", { keyPath: "id" });
        if (!d.objectStoreNames.contains("songs")) d.createObjectStore("songs", { keyPath: "id" }).createIndex("folderId", "folderId");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Library storage is unavailable."));
    });
  return dbPromise;
}
async function run(stores, mode, action) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(stores, mode);
    const request = action(tx);
    tx.oncomplete = () => resolve(request && "result" in request ? request.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Storage was blocked."));
  });
}
const getFolder = (id) => run("folders", "readonly", (tx) => tx.objectStore("folders").get(id)).catch(() => null);
const putFolder = (record) => run("folders", "readwrite", (tx) => tx.objectStore("folders").put(record));
async function replaceSongs(folderId, songs) {
  await run("songs", "readwrite", (tx) => {
    const store = tx.objectStore("songs");
    store.index("folderId").openKeyCursor(IDBKeyRange.only(folderId)).onsuccess = (event) => {
      const cursor = event.target.result;
      if (!cursor) return songs.forEach((song) => store.put(song));
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
  });
}

// Files picked this session (webkitdirectory or loose), by folder id.
const picked = new Map();

export function supportsLinkedFolders() {
  return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
}

// Folders: { id, kind: "handle"|"picked", name, songCount, scannedAt,
// available, needsPermission }. Linked folders ask again via
// requestFolderPermission (needs a click) after the browser restarts.
export async function listFolders() {
  const rows = await run("folders", "readonly", (tx) => tx.objectStore("folders").getAll()).catch(() => []);
  const out = [];
  for (const { handle, ...rest } of rows) {
    const linked = rest.kind === "handle" && !!handle;
    const needsPermission = linked && !(await ensurePermission(handle, false).catch(() => false));
    out.push({ ...rest, available: linked || picked.has(rest.id), needsPermission });
  }
  return out;
}
// Cached index entries, instantly. `available` false means the files must be
// picked again (browsers without linked folders forget them on reload).
export async function listSongs({ folderId } = {}) {
  const folders = new Map((await listFolders()).map((f) => [f.id, f]));
  const rows = await run("songs", "readonly", (tx) => {
    const store = tx.objectStore("songs");
    return folderId ? store.index("folderId").getAll(folderId) : store.getAll();
  }).catch(() => []);
  return rows
    .map((song) => ({ ...song, available: !!(folders.get(song.folderId) || {}).available }))
    .sort((a, b) => a.artist.localeCompare(b.artist) || a.name.localeCompare(b.name));
}

export async function ensurePermission(handle, request = true) {
  if (!handle || !handle.queryPermission) return true;
  const mode = { mode: "read" };
  if ((await handle.queryPermission(mode)) === "granted") return true;
  if (!request) return false;
  return (await handle.requestPermission(mode)) === "granted";
}
export async function requestFolderPermission(folderId) {
  const folder = await getFolder(folderId);
  return !!folder && (await ensurePermission(folder.handle, true));
}

// Links a Clone Hero songs folder from disk and indexes it.
export async function linkFolder({ onProgress, signal } = {}) {
  if (!supportsLinkedFolders()) throw new Error("This browser cannot link folders. Choose the folder with the folder picker instead.");
  const handle = await window.showDirectoryPicker({ id: "riff-rush-songs", mode: "read" });
  const folders = await run("folders", "readonly", (tx) => tx.objectStore("folders").getAll()).catch(() => []);
  for (const f of folders) if (f.handle && f.handle.isSameEntry && (await f.handle.isSameEntry(handle).catch(() => false))) return rescanFolder(f.id, { onProgress, signal });
  const folder = { id: "fs:" + crypto.randomUUID(), kind: "handle", name: handle.name, handle, addedAt: Date.now(), scannedAt: 0, songCount: 0 };
  await putFolder(folder);
  return rescanFolder(folder.id, { onProgress, signal });
}
export async function unlinkFolder(folderId) {
  picked.delete(folderId);
  await replaceSongs(folderId, []);
  await run("folders", "readwrite", (tx) => tx.objectStore("folders").delete(folderId));
}
// Walks a linked folder again. onProgress({ folders, songs, path }).
export async function rescanFolder(folderId, { onProgress, signal } = {}) {
  const folder = await getFolder(folderId);
  if (!folder || !folder.handle) throw new Error("Pick this folder again to rescan it.");
  if (!(await ensurePermission(folder.handle, true))) throw new Error("Riff Rush needs permission to read that folder.");
  const songs = [];
  let dirs = 0;
  let last = performance.now();
  const progress = async (path, force) => {
    if (signal && signal.aborted) throw new DOMException("The scan was cancelled.", "AbortError");
    if (!force && performance.now() - last < 30) return;
    onProgress && onProgress({ folders: dirs, songs: songs.length, path });
    await yieldUI();
    last = performance.now();
  };
  const visit = async (dir, path, depth) => {
    dirs++;
    const files = [];
    const subdirs = [];
    for await (const [name, handle] of dir.entries()) {
      if (name[0] === "." || name === "__MACOSX") continue;
      (handle.kind === "directory" ? subdirs : files).push([name, handle]);
    }
    const song = CH.groupSongFiles(files.map(([name, handle]) => ({ path: name, handle }))).find((g) => g.kind === "folder");
    if (song && song.kind === "folder") {
      const entry = await indexEntry(folder.id, path, song, (e) => e.handle.getFile()).catch(() => null);
      if (entry) songs.push(entry);
    }
    for (const [name, handle] of files)
      if (/\.sng$/i.test(name)) {
        const entry = await indexSngEntry(folder.id, join(path, name), await handle.getFile()).catch(() => null);
        if (entry) songs.push(entry);
      }
    await progress(path);
    // Song folders are leaves; anything deeper is a stem or video folder.
    if (!song && depth < MAX_DEPTH) for (const [name, handle] of subdirs) await visit(handle, join(path, name), depth + 1);
  };
  await visit(folder.handle, "", 0);
  await replaceSongs(folder.id, songs);
  await putFolder({ ...folder, scannedAt: Date.now(), songCount: songs.length });
  await progress("", true);
  return { folder: { id: folder.id, kind: folder.kind, name: folder.name, songCount: songs.length, available: true }, songs: songs.map((s) => ({ ...s, available: true })) };
}

// Browsers without linked folders: a webkitdirectory FileList (or any list
// of Files) is indexed and kept in memory until the page reloads.
export async function addPickedFiles(fileList, { onProgress } = {}) {
  const files = [...fileList];
  const entries = files.map((file) => ({ path: file.webkitRelativePath || file.name, file }));
  const root = segments(entries[0] && entries[0].path)[0] || "Files";
  const id = "pick:" + (files.some((f) => f.webkitRelativePath) ? root : "loose");
  const groups = CH.groupSongFiles(entries);
  const byPath = new Map();
  const songs = [];
  let last = performance.now();
  for (const group of groups) {
    const entry = group.kind === "sng" ? await indexSngEntry(id, group.path, group.files.sng.file).catch(() => null) : await indexEntry(id, group.path, group, (e) => e.file).catch(() => null);
    if (entry) {
      songs.push(entry);
      byPath.set(group.path, group);
    }
    if (performance.now() - last > 30) {
      onProgress && onProgress({ folders: songs.length, songs: songs.length, path: group.path });
      await yieldUI();
      last = performance.now();
    }
  }
  picked.set(id, byPath);
  const folder = { id, kind: "picked", name: id === "pick:loose" ? "Picked files" : root, addedAt: Date.now(), scannedAt: Date.now(), songCount: songs.length };
  await putFolder(folder).catch(() => {});
  await replaceSongs(id, songs).catch(() => {});
  onProgress && onProgress({ folders: songs.length, songs: songs.length, path: "" });
  return { folder: { ...folder, available: true }, songs: songs.map((s) => ({ ...s, available: true })), reloadNote: supportsLinkedFolders() ? "" : "This browser forgets picked folders when the page reloads; pick it again next time." };
}

// ------------------------------------------------------------ indexing
const names = (group) => {
  const base = (entry) => (entry ? segments(entry.path).pop() : null);
  const stems = {};
  for (const [stem, entry] of Object.entries(group.files.stems)) stems[stem] = base(entry);
  return { chart: base(group.files.chart), mid: base(group.files.mid), ini: base(group.files.ini), art: base(group.files.art), stems };
};
async function indexEntry(folderId, path, group, open) {
  const ini = group.files.ini ? CH.parseSongIni(await (await open(group.files.ini)).text()) : {};
  return entryFrom(folderId, path, "folder", ini, names(group), segments(path).pop() || "");
}
async function indexSngEntry(folderId, path, file) {
  const sng = await openSng(file);
  return entryFrom(folderId, path, "sng", CH.songIniFromPairs(sng.index.metadata), CH.sngLayout(sng.index.files.map((f) => f.name)), (segments(path).pop() || "").replace(/\.sng$/i, ""));
}
function entryFrom(folderId, path, kind, ini, files, folderName) {
  if (!files.chart && !files.mid) return null;
  return { id: folderId + "|" + path, folderId, path, kind, ...CH.songMeta(ini, folderName), files, stems: Object.keys(files.stems), hasArt: !!files.art };
}

// .sng reads only the header up front, then each file's own byte range.
async function openSng(blob) {
  let size = 65536;
  for (;;) {
    try {
      const index = CH.sngIndex(new Uint8Array(await blob.slice(0, size).arrayBuffer()));
      const byName = new Map(index.files.map((f) => [f.name.toLowerCase(), f]));
      return {
        index,
        async get(name) {
          const f = name && byName.get(name.toLowerCase());
          if (!f) return null;
          const bytes = CH.unmaskSng(new Uint8Array(await blob.slice(f.offset, f.offset + f.size).arrayBuffer()), index.xorMask);
          return new Blob([bytes], { type: AUDIO_TYPES[extOf(name)] || IMAGE_TYPES[extOf(name)] || "application/octet-stream" });
        },
      };
    } catch (error) {
      if (!error.needBytes || error.needBytes <= size || error.needBytes > 64 * 1024 * 1024 || size >= blob.size) throw error;
      size = error.needBytes;
    }
  }
}

// A source gives a song's ini, file layout and a get(name) -> Blob reader,
// for cached index entries and for in-memory groups from groupSongFiles.
async function openSource(entry, { request = true } = {}) {
  if (entry.kind === "sng" && entry.files && entry.files.sng && entry.files.sng.file) return sngSource(await openSng(entry.files.sng.file));
  if (entry.files && entry.files.stems && !entry.folderId) return groupSource(entry);
  const memory = picked.get(entry.folderId);
  if (memory) {
    const group = memory.get(entry.path);
    if (!group) throw new Error("Pick this song's folder again.");
    return group.kind === "sng" ? sngSource(await openSng(group.files.sng.file)) : groupSource(group);
  }
  const folder = await getFolder(entry.folderId);
  if (!folder || !folder.handle) throw new Error("Pick this song's folder again to play it.");
  if (!(await ensurePermission(folder.handle, request))) throw new Error("Riff Rush needs permission to read your songs folder.");
  try {
    let dir = folder.handle;
    const parts = segments(entry.path);
    if (entry.kind === "sng") {
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
      return sngSource(await openSng(await (await dir.getFileHandle(parts[parts.length - 1])).getFile()));
    }
    for (const part of parts) dir = await dir.getDirectoryHandle(part);
    const get = async (name) => (name ? (await dir.getFileHandle(name).catch(() => null))?.getFile() || null : null);
    const ini = entry.files.ini ? CH.parseSongIni(await (await get(entry.files.ini)).text()) : {};
    return { ini, files: entry.files, get };
  } catch (error) {
    if (error.name === "NotFoundError") throw new Error("This song moved or was deleted. Rescan the folder.");
    throw error;
  }
}
async function sngSource(sng) {
  const layout = CH.sngLayout(sng.index.files.map((f) => f.name));
  let ini = CH.songIniFromPairs(sng.index.metadata);
  if (layout.ini) ini = { ...CH.parseSongIni(await (await sng.get(layout.ini)).text()), ...ini };
  return { ini, files: layout, get: (name) => sng.get(name) };
}
async function groupSource(group) {
  const layout = names(group);
  const byName = new Map();
  for (const entry of [group.files.chart, group.files.mid, group.files.ini, group.files.art, ...Object.values(group.files.stems)]) if (entry) byName.set(segments(entry.path).pop(), entry.file);
  const ini = group.files.ini ? CH.parseSongIni(await group.files.ini.file.text()) : {};
  return { ini, files: layout, get: async (name) => byName.get(name) || null };
}

// ---------------------------------------------------------------- audio
async function decode(blob) {
  return audioContext().decodeAudioData(await blob.arrayBuffer());
}
function resample(buffer, rate) {
  const ratio = buffer.sampleRate / rate;
  const length = Math.floor(buffer.length / ratio);
  return Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, ch) => {
    const src = buffer.getChannelData(ch);
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const x = i * ratio;
      const j = Math.floor(x);
      out[i] = src[j] + ((src[j + 1] || 0) - src[j]) * (x - j);
    }
    return out;
  });
}
// Decodes stems one at a time into a single stereo mix, scaled down only if
// the sum would clip, so at most one decoded stem is alive besides the mix.
async function mixStems(blobs, warnings) {
  const c = audioContext();
  const rate = c.sampleRate;
  let left = null;
  let right = null;
  let only = null;
  let count = 0;
  for (const [stem, blob] of blobs) {
    let buffer;
    try {
      buffer = await decode(blob);
    } catch {
      warnings.push(`${stem} could not be decoded by this browser.`);
      continue;
    }
    count++;
    if (blobs.length === 1) return buffer;
    const channels = buffer.sampleRate === rate ? [buffer.getChannelData(0), buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1))] : resample(buffer, rate);
    const a = channels[0];
    const b = channels[1] || a;
    only = count === 1 ? buffer : null;
    if (!left || left.length < a.length) {
      const grow = (old) => {
        const next = new Float32Array(a.length);
        if (old) next.set(old);
        return next;
      };
      left = grow(left);
      right = grow(right);
    }
    for (let i = 0; i < a.length; i++) {
      left[i] += a[i];
      right[i] += b[i];
    }
  }
  if (!count) return null;
  if (count === 1 && only && only.sampleRate === rate) return only;
  let peak = 0;
  for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  if (peak > 0.99) {
    const gain = 0.99 / peak;
    for (let i = 0; i < left.length; i++) {
      left[i] *= gain;
      right[i] *= gain;
    }
  }
  const out = c.createBuffer(2, left.length, rate);
  out.copyToChannel(left, 0);
  out.copyToChannel(right, 1);
  return out;
}

let artUrl = null;
function showArt(blob) {
  if (artUrl) URL.revokeObjectURL(artUrl);
  artUrl = blob ? URL.createObjectURL(blob) : null;
  return artUrl;
}

// Chart files to normalized charts; parts: [{ part, difficulties }].
async function readChart(src, part) {
  const mid = src.files.mid ? await src.get(src.files.mid) : null;
  const dot = !mid && src.files.chart ? await src.get(src.files.chart) : null;
  if (!mid && !dot) throw new Error("This song has no notes.chart or notes.mid.");
  const data = mid ? new Uint8Array(await mid.arrayBuffer()) : await dot.text();
  const kind = mid ? "mid" : "chart";
  const parts = CH.listParts(data, kind);
  if (!parts.length) throw new Error("This song has no five-fret guitar, bass, rhythm or keys part.");
  const chosen = parts.some((p) => p.part === part) ? part : parts[0].part;
  return { data, kind, parts, part: chosen, chart: CH.parseChartFile(data, kind, { part: chosen, ini: src.ini }) };
}
async function loadFrom(src, part, keepBlobs) {
  const warnings = [];
  const parsed = await readChart(src, part);
  const chart = parsed.chart;
  const stemName = CH.PART_STEM[parsed.part];
  const stems = [];
  for (const [stem, name] of Object.entries(src.files.stems)) {
    const blob = await src.get(name);
    if (blob) stems.push([stem, blob, name]);
  }
  let instrument = null;
  const own = stems.find(([stem]) => stem === stemName);
  const others = stems.filter(([stem]) => stem !== stemName);
  if (own && others.length) {
    try {
      instrument = await decode(own[1]);
    } catch {
      warnings.push(`${stemName} could not be decoded by this browser.`);
    }
  }
  const backing = await mixStems(others.length ? others : own ? [own] : [], warnings);
  if (stems.length && !backing && !instrument) throw new Error("This browser cannot play this song's audio files.");
  let art = src.files.art ? await src.get(src.files.art) : null;
  if (art && !art.type) art = art.slice(0, art.size, IMAGE_TYPES[extOf(src.files.art)] || "image/jpeg");
  chart.audio = { ...chart.audio, name: `${chart.title} – ${chart.artist}`.slice(0, 120), duration: Math.min(C.LIMITS.duration, (backing || instrument || { duration: 0 }).duration) };
  const result = { chart, parts: parsed.parts, part: parsed.part, backing, instrument, art: showArt(art), ini: src.ini, warnings };
  if (keepBlobs) Object.defineProperty(result, "_files", { value: { parsed, stems, art, durations: { backing: backing && backing.duration } } });
  return result;
}

// Plays a library entry (from listSongs) or a groupSongFiles descriptor:
// { chart, parts, part, backing, instrument, art, ini, warnings }.
// `instrument` is the played part's own stem, kept apart so misses mute it.
export async function loadSong(entry, { part = "guitar", request = true } = {}) {
  const src = await openSource(entry, { request });
  const result = await loadFrom(src, part, false);
  result.entry = entry;
  return result;
}

// ---------------------------------------------------------- small import
async function storeBlob(blob, name, duration = 0) {
  const bytes = await blob.arrayBuffer();
  const sha = await sha256(bytes);
  const type = blob.type || AUDIO_TYPES[extOf(name)] || "audio/ogg";
  if (!(await library.getAudio(sha))) await library.putAudio({ sha256: sha, name: String(name).slice(0, 120), type, duration, blob: new Blob([bytes], { type }), addedAt: Date.now() });
  return sha;
}
// A few picked files (one song folder, a .sng or notes.chart/mid with its
// audio). Saves a chart record like the old importer, with every part and
// stem. Several songs at once are indexed instead: { multiple: true, ... }.
export async function importFiles(fileList, { part = "guitar", save = true } = {}) {
  const files = [...fileList];
  if (!files.length) throw new Error("Choose a song folder, a .sng file or a notes.chart / notes.mid with its audio.");
  const entries = files.map((file) => ({ path: file.webkitRelativePath || file.name, file }));
  let groups = CH.groupSongFiles(entries);
  if (!groups.length) groups = CH.groupSongFiles(entries.map((e) => ({ ...e, path: e.file.name })), { loose: true });
  if (!groups.length) throw new Error("No Clone Hero chart was found. Choose notes.chart or notes.mid together with the song audio, or a .sng file.");
  if (groups.length > 1) return { multiple: true, ...(await addPickedFiles(files)) };
  const group = groups[0];
  const src = group.kind === "sng" ? await sngSource(await openSng(group.files.sng.file)) : await groupSource(group);
  const result = await loadFrom(src, part, save);
  if (!save) return result;
  const { parsed, stems, art } = result._files;
  const charts = {};
  for (const p of parsed.parts) charts[p.part] = p.part === parsed.part ? result.chart : CH.parseChartFile(parsed.data, parsed.kind, { part: p.part, ini: src.ini });
  const stemShas = {};
  const backingDuration = result.backing ? result.backing.duration : 0;
  for (const [stem, blob, name] of stems) stemShas[stem] = await storeBlob(blob, name, backingDuration);
  const audioSha = stemShas.song || Object.entries(stemShas).find(([stem]) => stem !== CH.PART_STEM[parsed.part])?.[1] || Object.values(stemShas)[0] || "";
  if (audioSha) for (const c of Object.values(charts)) c.audio = { ...c.audio, sha256: audioSha };
  const record = {
    localId: crypto.randomUUID(),
    chart: charts[parsed.part],
    charts,
    part: parsed.part,
    parts: parsed.parts,
    audioSha,
    guitarSha: stemShas.guitar && stemShas.guitar !== audioSha ? stemShas.guitar : undefined,
    stemShas,
    ini: src.ini,
    art: art || null,
    source: "clonehero",
    updatedAt: Date.now(),
  };
  await library.putChart(record);
  result.record = record;
  return result;
}

// Plays a saved record with all its stems mixed (falls back to audioSha and
// guitarSha for records made by the old importer). Same shape as loadSong.
export async function loadRecord(record, { part } = {}) {
  const chosen = part && record.charts && record.charts[part] ? part : record.part || "guitar";
  const chart = (record.charts && record.charts[chosen]) || record.chart;
  const shas = record.stemShas || { song: record.audioSha, guitar: record.guitarSha };
  const stems = [];
  for (const [stem, sha] of Object.entries(shas)) {
    const audio = sha && (await library.getAudio(sha));
    if (audio) stems.push([stem, audio.blob]);
  }
  const files = { stems: Object.fromEntries(stems.map(([stem]) => [stem, stem])), art: record.art ? "art" : null };
  const src = { ini: record.ini || {}, files, get: async (name) => (name === "art" ? record.art : (stems.find(([s]) => s === name) || [])[1] || null) };
  const warnings = [];
  const stemName = CH.PART_STEM[chosen];
  const own = stems.find(([s]) => s === stemName);
  const others = stems.filter(([s]) => s !== stemName);
  const instrument = own && others.length ? await decode(own[1]).catch(() => null) : null;
  const backing = await mixStems(others.length ? others : own ? [own] : [], warnings);
  return { chart, parts: record.parts || [{ part: chosen, difficulties: Object.keys(chart.tracks) }], part: chosen, backing, instrument, art: showArt(await src.get(files.art)), ini: src.ini, warnings, record };
}

// ---------------------------------------------------------------- export
async function cloneHeroFiles(record) {
  const chart = record.chart;
  const folder = CH.safeName(`${chart.artist} - ${chart.title}`);
  const shas = record.stemShas || { song: record.audioSha, guitar: record.guitarSha };
  const files = [];
  const audioNames = {};
  for (const [stem, sha] of Object.entries(shas)) {
    const audio = sha && (await library.getAudio(sha));
    if (!audio) continue;
    const ext = Object.keys(AUDIO_TYPES).includes(extOf(audio.name)) ? extOf(audio.name) : Object.keys(AUDIO_TYPES).find((k) => AUDIO_TYPES[k] === audio.type) || "ogg";
    audioNames[stem] = `${stem}.${ext}`;
    files.push({ name: audioNames[stem], data: audio.blob });
  }
  const stream = audioNames.song || Object.values(audioNames)[0] || "song.ogg";
  const charts = {};
  // Clone Hero takes the audio delay from song.ini, not the .chart Offset.
  for (const [part, c] of Object.entries(record.charts || { [record.part || "guitar"]: chart })) charts[part] = { ...c, offset: 0, audio: { ...c.audio, name: stream } };
  files.unshift({ name: "notes.chart", data: new Blob([CH.toDotChartParts(charts)], { type: "text/plain" }) });
  // HOPO and sustain rules are baked into the chart; the delay comes from its offset.
  const { delay, hopo_frequency, eighthnote_hopo, sustain_cutoff_threshold, frets, ...ini } = record.ini || {};
  const summary = C.chartSummary(chart);
  files.splice(1, 0, {
    name: "song.ini",
    data: new Blob([CH.toSongIni({ ...ini, name: chart.title, artist: chart.artist, charter: chart.charter || ini.charter || "Riff Rush", song_length: ini.song_length || Math.round(summary.duration * 1000), delay: Math.round((Number(chart.offset) || 0) * 1000) })], { type: "text/plain" }),
  });
  if (record.art) files.push({ name: "album." + (record.art.type === "image/png" ? "png" : "jpg"), data: record.art });
  return { folder, files };
}
// Writes the song as a Clone Hero folder inside dirHandle (picked if absent).
export async function exportCloneHeroFolder(record, dirHandle) {
  if (!dirHandle) {
    if (!supportsLinkedFolders()) throw new Error("This browser cannot write folders. Export a zip instead.");
    dirHandle = await window.showDirectoryPicker({ id: "riff-rush-export", mode: "readwrite" });
  }
  if (dirHandle.requestPermission && (await dirHandle.requestPermission({ mode: "readwrite" })) !== "granted") throw new Error("Riff Rush needs permission to write there.");
  const { folder, files } = await cloneHeroFiles(record);
  const dir = await dirHandle.getDirectoryHandle(folder, { create: true });
  for (const file of files) {
    const writable = await (await dir.getFileHandle(file.name, { create: true })).createWritable();
    await writable.write(file.data);
    await writable.close();
  }
  return { folder, files: files.map((f) => f.name) };
}
// The same files as a STORE zip: { blob, filename }.
export async function exportCloneHeroZip(record) {
  const { folder, files } = await cloneHeroFiles(record);
  const entries = [];
  for (const file of files) entries.push({ name: `${folder}/${file.name}`, data: new Uint8Array(await file.data.arrayBuffer()) });
  return { blob: new Blob([CH.zipStore(entries)], { type: "application/zip" }), filename: folder + ".zip" };
}
