// Riff Rush disc reader: recognises a player's own game discs from an
// extracted folder or a disc image, reading only headers in the browser.
// Titles come from the disc itself (Wii/GameCube header, PS3 PARAM.SFO, PS2
// SYSTEM.CNF), so no title database is needed. Nothing is uploaded.
// UMD like rhythm-core.js so it is unit tested in Node.
(function (root) {
  "use strict";
  const WII_MAGIC = 0x5d1c9ea3;
  const GC_MAGIC = 0xc2339f3d;
  const ascii = (b, o, n) => {
    let out = "";
    for (let i = o; i < o + n && i < b.length && b[i]; i++) out += String.fromCharCode(b[i]);
    return out;
  };
  const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const validId = (id) => /^[A-Z0-9]{6}$/.test(id);
  const clean = (s) => s.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);

  // A Wii or GameCube disc header (boot.bin, or the first bytes of an image).
  function readNintendoHeader(b, at = 0) {
    if (b.length < at + 0x60) return null;
    const id = ascii(b, at, 6);
    const platform = u32(b, at + 0x18) === WII_MAGIC ? "wii" : u32(b, at + 0x1c) === GC_MAGIC ? "gamecube" : null;
    if (!platform || !validId(id)) return null;
    return { platform, id, title: clean(ascii(b, at + 0x20, 64)) };
  }

  // PS3 PARAM.SFO: key table + data table, little endian.
  function parseParamSfo(b) {
    if (b.length < 20 || ascii(b, 1, 3) !== "PSF") return null;
    const keyTable = u32le(b, 8);
    const dataTable = u32le(b, 12);
    const count = u32le(b, 16);
    const out = {};
    for (let i = 0; i < count && 20 + i * 16 + 16 <= b.length; i++) {
      const e = 20 + i * 16;
      const keyOffset = b[e] | (b[e + 1] << 8);
      const format = b[e + 2] | (b[e + 3] << 8);
      const length = u32le(b, e + 4);
      const dataOffset = u32le(b, e + 12);
      const key = ascii(b, keyTable + keyOffset, 64);
      const at = dataTable + dataOffset;
      if (format === 0x0404) out[key] = u32le(b, at);
      else out[key] = new TextDecoder().decode(b.subarray(at, at + length)).replace(/\0+$/, "");
    }
    return out;
  }

  // PS2 SYSTEM.CNF: "BOOT2 = cdrom0:\SLUS_214.47;1" -> "SLUS-21447".
  function parseSystemCnf(text) {
    const m = String(text || "").match(/BOOT2?\s*=\s*cdrom0?:\\?([A-Z]{4})[_-](\d{3})\.(\d{2})/i);
    return m ? `${m[1].toUpperCase()}-${m[2]}${m[3]}` : null;
  }

  function classify(title) {
    const t = String(title || "").toLowerCase();
    if (/guitar\s*hero|band\s*hero/.test(t)) return "guitar-hero";
    if (/rock\s*band/.test(t)) return "rock-band";
    if (/dj\s*hero/.test(t)) return "dj-hero";
    return "other";
  }

  // Identify a disc image from its first bytes (ISO/GCM, WBFS, RVZ/WIA).
  function identifyImageHead(b, name = "") {
    if (b.length >= 0x60 && /^(RVZ|WIA)$/.test(ascii(b, 0, 3)) && b[3] === 1) {
      // Both keep an unencrypted copy of the disc header at 0x58.
      const head = readNintendoHeader(b, 0x58) || (validId(ascii(b, 0x58, 6)) ? { platform: "wii", id: ascii(b, 0x58, 6), title: clean(ascii(b, 0x78, 64)) } : null);
      return head && { format: ascii(b, 0, 3).toLowerCase(), ...head };
    }
    if (b.length >= 0x260 && ascii(b, 0, 4) === "WBFS") {
      const head = readNintendoHeader(b, 0x200);
      return head && { format: "wbfs", ...head };
    }
    const nintendo = readNintendoHeader(b, 0);
    if (nintendo) return { format: /\.gcm$/i.test(name) ? "gcm" : "iso", ...nintendo };
    return null;
  }

  // ISO 9660 (PS2/PS3 images): find a file by path, reading only what's needed.
  async function iso9660Find(readAt, path) {
    const pvd = await readAt(16 * 2048, 2048);
    if (ascii(pvd, 1, 5) !== "CD001") return null;
    const rootRecord = pvd.subarray(156, 156 + 34);
    let extent = u32le(rootRecord, 2);
    let size = u32le(rootRecord, 10);
    const parts = path.toUpperCase().split("/").filter(Boolean);
    for (let p = 0; p < parts.length; p++) {
      const dir = await readAt(extent * 2048, Math.min(size, 64 * 2048));
      let found = null;
      for (let o = 0; o < dir.length; ) {
        const len = dir[o];
        if (!len) {
          o = (Math.floor(o / 2048) + 1) * 2048;
          continue;
        }
        const nameLen = dir[o + 32];
        const entryName = ascii(dir, o + 33, nameLen).replace(/;\d+$/, "").toUpperCase();
        if (entryName === parts[p]) {
          found = { extent: u32le(dir, o + 2), size: u32le(dir, o + 10), dir: !!(dir[o + 25] & 2) };
          break;
        }
        o += len;
      }
      if (!found) return null;
      extent = found.extent;
      size = found.size;
      if (p === parts.length - 1) return found.dir ? null : await readAt(extent * 2048, Math.min(size, 1 << 20));
    }
    return null;
  }

  // A picked image file: Nintendo header, else ISO 9660 for PlayStation.
  async function identifyImageFile(file) {
    const readAt = async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
    const head = identifyImageHead(await readAt(0, 0x400), file.name);
    if (head) return finish({ source: "image", name: file.name, size: file.size, ...head });
    if (!/\.iso$/i.test(file.name)) return null;
    const sfo = await iso9660Find(readAt, "PS3_GAME/PARAM.SFO");
    if (sfo) {
      const p = parseParamSfo(sfo) || {};
      return finish({ source: "image", format: "iso", name: file.name, size: file.size, platform: "ps3", id: p.TITLE_ID || "", title: clean(p.TITLE || "") });
    }
    const cnf = await iso9660Find(readAt, "SYSTEM.CNF");
    if (cnf) return finish({ source: "image", format: "iso", name: file.name, size: file.size, platform: "ps2", id: parseSystemCnf(new TextDecoder().decode(cnf)) || "", title: "" });
    return null;
  }

  // Extracted disc folders among picked files ({ path, file } entries).
  async function identifyFolders(entries) {
    const discs = [];
    const roots = new Map();
    const rel = (path, rootPath) => path.slice(rootPath.length);
    for (const { path, file } of entries) {
      let m;
      if ((m = /^(.*?)(?:^|\/)sys\/boot\.bin$/i.exec(path))) {
        const head = readNintendoHeader(new Uint8Array(await file.slice(0, 0x60).arrayBuffer()));
        if (head) roots.set(path.slice(0, path.length - "sys/boot.bin".length), { source: "folder", format: "folder", ...head });
      } else if ((m = /^(.*?)(?:^|\/)PS3_GAME\/PARAM\.SFO$/i.exec(path))) {
        const p = parseParamSfo(new Uint8Array(await file.arrayBuffer())) || {};
        roots.set(path.slice(0, path.length - "PS3_GAME/PARAM.SFO".length), { source: "folder", format: "folder", platform: "ps3", id: p.TITLE_ID || "", title: clean(p.TITLE || "") });
      } else if ((m = /^(.*?)(?:^|\/)SYSTEM\.CNF$/i.exec(path))) {
        roots.set(path.slice(0, path.length - "SYSTEM.CNF".length), { source: "folder", format: "folder", platform: "ps2", id: parseSystemCnf(await file.text()) || "", title: "" });
      } else if ((m = /^((?:[^/]+\/)?)default\.xex$/i.exec(path))) {
        if (!roots.has(m[1])) roots.set(m[1], { source: "folder", format: "folder", platform: "xbox360", id: "", title: "" });
      }
    }
    for (const [rootPath, disc] of roots) {
      const files = entries.filter((e) => e.path.startsWith(rootPath)).map((e) => rel(e.path, rootPath));
      disc.root = rootPath.replace(/\/$/, "") || "(selected folder)";
      disc.songFiles = files.filter(isSongPackage).length;
      disc.ark = files.some((f) => /\.(ark|hdr)$/i.test(f));
      discs.push(finish(disc));
    }
    return discs;
  }

  // Song archives Neversoft-era Guitar Hero and Harmonix games ship on disc.
  function isSongPackage(path) {
    return /(^|\/)songs?\//i.test(path) && /\.(pak|pab|mid|mogg|vgs|fsb|dat|wad)(\.(ngc|xen|ps3|ps2))?$/i.test(path);
  }

  const PLATFORM = { wii: "Wii", gamecube: "GameCube", ps2: "PlayStation 2", ps3: "PlayStation 3", xbox360: "Xbox 360" };
  function finish(disc) {
    disc.platformName = PLATFORM[disc.platform] || "Disc";
    disc.kind = classify(disc.title);
    disc.label = disc.title || (disc.id ? `${disc.platformName} disc ${disc.id}` : `${disc.platformName} disc`);
    disc.status = describe(disc);
    return disc;
  }

  // What the player can do next with this disc, in one honest line.
  function describe(disc) {
    if (disc.kind === "other") return disc.title ? `${disc.title} is not a guitar game Riff Rush can read.` : "This disc could not be matched to a guitar game.";
    if (disc.source === "image" && disc.format !== "iso") return "Recognised. Compressed and encrypted images can't be read here: extract the disc (Dolphin: right-click → Extract Entire Disc) or export its songs with a converter, then pick that folder.";
    return "Recognised. Riff Rush can't unpack this game's song archives in the browser yet: export them to Clone Hero folders with a converter such as Onyx, then link that folder in Clone Hero songs.";
  }

  const api = { readNintendoHeader, parseParamSfo, parseSystemCnf, classify, identifyImageHead, identifyImageFile, identifyFolders, iso9660Find, isSongPackage };
  root.RhythmDisc = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
