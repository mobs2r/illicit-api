"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const D = require("./arcade-lab/rhythm-disc.js");

const header = (id, title, wii = true) => {
  const b = new Uint8Array(0x440);
  b.set(Buffer.from(id), 0);
  if (wii) b.set([0x5d, 0x1c, 0x9e, 0xa3], 0x18);
  else b.set([0xc2, 0x33, 0x9f, 0x3d], 0x1c);
  b.set(Buffer.from(title), 0x20);
  return b;
};
const fakeFile = (bytes, name = "x") => ({ name, size: bytes.length, slice: (a, b) => ({ arrayBuffer: async () => bytes.slice(a, b).buffer }), arrayBuffer: async () => bytes.buffer, text: async () => Buffer.from(bytes).toString() });

test("Wii and GameCube headers give the disc's own title", () => {
  const wii = D.readNintendoHeader(header("RGHE52", "Guitar Hero III: Legends of Rock"));
  assert.deepEqual(wii, { platform: "wii", id: "RGHE52", title: "Guitar Hero III: Legends of Rock" });
  assert.equal(D.readNintendoHeader(header("GALE01", "Some Game", false)).platform, "gamecube");
  assert.equal(D.readNintendoHeader(new Uint8Array(0x60)), null);
  assert.equal(D.classify("Guitar Hero World Tour"), "guitar-hero");
  assert.equal(D.classify("Band Hero"), "guitar-hero");
  assert.equal(D.classify("The Beatles: Rock Band"), "rock-band");
  assert.equal(D.classify("Call of Duty: Black Ops"), "other");
});

test("images are recognised from ISO, WBFS and RVZ headers", () => {
  const iso = D.identifyImageHead(header("RGHE52", "Guitar Hero III"));
  assert.equal(iso.format, "iso");
  const wbfs = new Uint8Array(0x300);
  wbfs.set(Buffer.from("WBFS"), 0);
  wbfs.set(header("SXAE52", "Guitar Hero World Tour").subarray(0, 0x100), 0x200);
  assert.deepEqual([D.identifyImageHead(wbfs).format, D.identifyImageHead(wbfs).title], ["wbfs", "Guitar Hero World Tour"]);
  const rvz = new Uint8Array(0x100);
  rvz.set([0x52, 0x56, 0x5a, 0x01], 0);
  rvz.set(header("SXBE52", "Guitar Hero: Metallica").subarray(0, 0x80), 0x58);
  assert.deepEqual([D.identifyImageHead(rvz).format, D.identifyImageHead(rvz).id], ["rvz", "SXBE52"]);
  assert.equal(D.identifyImageHead(new Uint8Array(0x400)), null);
});

test("PS3 PARAM.SFO and PS2 SYSTEM.CNF identify PlayStation discs", async () => {
  const keys = ["TITLE", "TITLE_ID"], values = ["Guitar Hero 5", "BLUS30365"];
  const keyTable = 20 + keys.length * 16;
  const keyBytes = Buffer.from(keys.join("\0") + "\0");
  const dataTable = keyTable + keyBytes.length;
  const sfo = new Uint8Array(dataTable + 64);
  sfo.set([0, 0x50, 0x53, 0x46], 0);
  const dv = new DataView(sfo.buffer);
  dv.setUint32(8, keyTable, true); dv.setUint32(12, dataTable, true); dv.setUint32(16, keys.length, true);
  let ko = 0, doff = 0;
  keys.forEach((k, i) => {
    const e = 20 + i * 16;
    dv.setUint16(e, ko, true); dv.setUint16(e + 2, 0x0204, true);
    dv.setUint32(e + 4, values[i].length + 1, true); dv.setUint32(e + 12, doff, true);
    sfo.set(Buffer.from(values[i]), dataTable + doff);
    ko += k.length + 1; doff += 32;
  });
  sfo.set(keyBytes, keyTable);
  assert.deepEqual(D.parseParamSfo(sfo), { TITLE: "Guitar Hero 5", TITLE_ID: "BLUS30365" });
  assert.equal(D.parseSystemCnf("BOOT2 = cdrom0:\\SLUS_214.47;1\r\nVER = 1.00"), "SLUS-21447");
  const discs = await D.identifyFolders([
    { path: "GH5/PS3_GAME/PARAM.SFO", file: fakeFile(sfo) },
    { path: "GH5/PS3_GAME/USRDIR/songs/song1.pak.ps3", file: fakeFile(new Uint8Array(1)) },
    { path: "GH3 Wii/sys/boot.bin", file: fakeFile(header("RGHE52", "Guitar Hero III")) },
    { path: "GH3 Wii/files/songs/slowride.pak.ngc", file: fakeFile(new Uint8Array(1)) },
    { path: "GH3 Wii/files/songs/slowride_song.pak.ngc", file: fakeFile(new Uint8Array(1)) },
  ]);
  const byTitle = Object.fromEntries(discs.map((d) => [d.title, d]));
  assert.equal(byTitle["Guitar Hero 5"].platform, "ps3");
  assert.equal(byTitle["Guitar Hero 5"].songFiles, 1);
  assert.equal(byTitle["Guitar Hero III"].songFiles, 2);
  assert.match(byTitle["Guitar Hero III"].status, /Recognised/);
});

test("a PlayStation ISO 9660 image is walked to its SYSTEM.CNF", async () => {
  const sector = 2048;
  const img = new Uint8Array(sector * 24);
  const pvd = 16 * sector;
  img.set(Buffer.from("\x01CD001"), pvd);
  const rec = (at, extent, size, name, dir) => {
    const len = 33 + name.length + (name.length % 2 ? 0 : 1);
    img[at] = len;
    new DataView(img.buffer).setUint32(at + 2, extent, true);
    new DataView(img.buffer).setUint32(at + 10, size, true);
    img[at + 25] = dir ? 2 : 0;
    img[at + 32] = name.length;
    img.set(Buffer.from(name), at + 33);
    return len;
  };
  rec(pvd + 156, 20, sector, "\0", true);
  rec(20 * sector, 21, 64, "SYSTEM.CNF;1", false);
  img.set(Buffer.from("BOOT2 = cdrom0:\\SLUS_212.24;1\n"), 21 * sector);
  const disc = await D.identifyImageFile(fakeFile(img, "gh.iso"));
  assert.deepEqual([disc.platform, disc.id], ["ps2", "SLUS-21224"]);
});
