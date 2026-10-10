/*
 * Wii Remote and gamepad controls for Omerta and Atlantis.
 *
 * A Wii Remote paired over Bluetooth (or through a Mayflash DolphinBar in mode
 * 4) is driven directly with WebHID: buttons, accelerometer, sensor-bar pointer
 * and the Nunchuk, Classic Controller and Guitar extensions. Standard gamepads,
 * and a DolphinBar in mode 3 (four USB joysticks), go through the Gamepad API
 * with the same actions. Every player gets their own cursor. Everything turns into the
 * pointer, focus and key events the site already handles, and games can read
 * raw state or claim the buttons through window.IllicitControllers.
 */
(function (root) {
'use strict';

const NINTENDO = 0x057e;
const REMOTE_PRODUCTS = [0x0306, 0x0330];
const REPORT_MODE = 0x37; // buttons + accelerometer + basic IR + 6 extension bytes
const CORE_BUTTONS = [
  [0, 0x01, 'left'], [0, 0x02, 'right'], [0, 0x04, 'down'], [0, 0x08, 'up'], [0, 0x10, 'plus'],
  [1, 0x01, 'two'], [1, 0x02, 'one'], [1, 0x04, 'b'], [1, 0x08, 'a'], [1, 0x10, 'minus'], [1, 0x80, 'home']
];
const EXTENSIONS = {
  'a4200000': 'nunchuk',
  'a4200101': 'classic',
  'a4200103': 'guitar',
  'a4200111': 'drums',
  'a4200303': 'turntable',
  'a4200112': 'balance'
};
const PLAYER_COLORS = ['#4fc3ff', '#ff5d6c', '#6bff9a', '#ffd166'];

// ---------------------------------------------------------------------------
// Report parsing (pure, unit tested in support/wiimote.test.js)

function parseButtons(bytes) {
  const pressed = {};
  for (const [index, mask, name] of CORE_BUTTONS) pressed[name] = !!(bytes[index] & mask);
  return pressed;
}

function parseAccel(bytes, offset, calibration) {
  const zero = calibration?.zero || [0x80, 0x80, 0x80];
  const one = calibration?.one || [0x9a, 0x9a, 0x9a];
  const axis = i => (bytes[offset + i] - zero[i]) / Math.max(1, one[i] - zero[i]);
  return { x: axis(0), y: axis(1), z: axis(2) };
}

// Basic IR: two 5-byte groups, each holding two 10-bit dots.
function parseBasicIR(bytes, offset) {
  const dots = [];
  for (let group = 0; group < 2; group++) {
    const p = offset + group * 5;
    const hi = bytes[p + 2];
    const a = { x: bytes[p] | ((hi >> 4) & 3) << 8, y: bytes[p + 1] | ((hi >> 6) & 3) << 8 };
    const b = { x: bytes[p + 3] | (hi & 3) << 8, y: bytes[p + 4] | ((hi >> 2) & 3) << 8 };
    for (const dot of [a, b]) if (dot.x < 1023 && dot.y < 1023) dots.push(dot);
  }
  return dots;
}

function extensionKind(id) {
  const hex = Array.from(id || [], b => b.toString(16).padStart(2, '0')).join('');
  return EXTENSIONS[hex.slice(4, 12)] || (hex.slice(4, 8) === 'a620' ? 'motionplus' : 'unknown');
}

function parseExtension(kind, b) {
  const low = (byte, bit) => !(byte & (1 << bit)); // extension buttons are active-low
  if (kind === 'nunchuk') {
    return {
      stick: { x: (b[0] - 128) / 100, y: (b[1] - 128) / 100 },
      c: low(b[5], 1), z: low(b[5], 0)
    };
  }
  if (kind === 'classic') {
    return {
      left: { x: ((b[0] & 0x3f) - 32) / 26, y: ((b[1] & 0x3f) - 32) / 26 },
      right: { x: ((((b[0] >> 3) & 0x18) | ((b[1] >> 5) & 0x06) | (b[2] >> 7)) - 16) / 13, y: ((b[2] & 0x1f) - 16) / 13 },
      buttons: {
        right: low(b[4], 7), down: low(b[4], 6), lt: low(b[4], 5), minus: low(b[4], 4), home: low(b[4], 3), plus: low(b[4], 2), rt: low(b[4], 1),
        zl: low(b[5], 7), b: low(b[5], 6), y: low(b[5], 5), a: low(b[5], 4), x: low(b[5], 3), zr: low(b[5], 2), left: low(b[5], 1), up: low(b[5], 0)
      }
    };
  }
  if (kind === 'guitar') {
    return {
      stick: { x: ((b[0] & 0x3f) - 32) / 26, y: ((b[1] & 0x3f) - 32) / 26 },
      touchbar: b[2] & 0x1f,
      whammy: Math.max(0, Math.min(1, ((b[3] & 0x1f) - 0x10) / 0x0f)),
      frets: { green: low(b[5], 4), red: low(b[5], 6), yellow: low(b[5], 3), blue: low(b[5], 5), orange: low(b[5], 7) },
      strumUp: low(b[5], 0), strumDown: low(b[4], 6), plus: low(b[4], 2), minus: low(b[4], 4)
    };
  }
  return { raw: Array.from(b) };
}

// Extension controls that also drive the site, under the remote's button names.
function extensionButtons(kind, ext) {
  if (!ext) return {};
  if (kind === 'classic') {
    const c = ext.buttons;
    return { a: c.a, b: c.b, one: c.x, two: c.y, plus: c.plus, minus: c.minus, home: c.home, up: c.up, down: c.down, left: c.left, right: c.right };
  }
  if (kind === 'guitar') return { a: ext.frets.green, b: ext.frets.red, up: ext.strumUp, down: ext.strumDown, plus: ext.plus, minus: ext.minus };
  return {};
}

// Turns visible sensor-bar dots into a 0..1 screen point, undoing roll with
// the angle between the two dots. `last` keeps the bar centre when one dot
// drops out of view.
function irToScreen(dots, options = {}, last = null) {
  if (!dots.length) return null;
  let mid, half, angle;
  if (dots.length >= 2) {
    const [a, b] = dots[0].x <= dots[1].x ? [dots[0], dots[1]] : [dots[1], dots[0]];
    mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    half = { x: (b.x - a.x) / 2, y: (b.y - a.y) / 2 };
    angle = Math.atan2(b.y - a.y, b.x - a.x);
  } else if (last?.half) {
    const dot = dots[0];
    const left = { x: dot.x + last.half.x, y: dot.y + last.half.y };
    const right = { x: dot.x - last.half.x, y: dot.y - last.half.y };
    const near = p => Math.hypot(p.x - last.mid.x, p.y - last.mid.y);
    mid = near(left) < near(right) ? left : right;
    half = last.half;
    angle = last.angle;
  } else {
    return null;
  }
  const cos = Math.cos(-angle), sin = Math.sin(-angle);
  const dx = mid.x - 512, dy = mid.y - 384;
  const rx = 512 + dx * cos - dy * sin, ry = 384 + dx * sin + dy * cos;
  let nx = 1 - rx / 1024, ny = 1 - ry / 768;
  if (options.flipY) ny = 1 - ny;
  nx -= options.offsetX || 0;
  ny -= options.offsetY || 0;
  const gain = 1.55 * (options.speed || 1);
  const clamp = v => Math.max(0, Math.min(1, v));
  return { x: clamp(0.5 + (nx - 0.5) * gain), y: clamp(0.5 + (ny - 0.5) * gain), rawX: nx + (options.offsetX || 0), rawY: ny + (options.offsetY || 0), roll: angle, mid, half, angle };
}

// A Mayflash DolphinBar in mode 3 enumerates as four joysticks (USB 0079:1803);
// modes 1 and 2 drive the system mouse and keyboard and need nothing here.
function isDolphinBarPad(id) {
  const text = String(id || '');
  return /dolphin\s*bar|mayflash/i.test(text) || /0079/i.test(text) && /1803/i.test(text);
}

// Generic HID joysticks report the D-pad as one hat axis: -1 (up) clockwise in
// steps of 2/7, and anything outside -1..1 when centred.
function hatDirections(value) {
  if (!Number.isFinite(value) || value < -1.05 || value > 1.05) return {};
  const step = Math.round((value + 1) * 3.5) % 8;
  return {
    up: step === 7 || step <= 1,
    right: step >= 1 && step <= 3,
    down: step >= 3 && step <= 5,
    left: step >= 5 && step <= 7
  };
}

// Absolute pointer axes (-1..1) to a 0..1 screen point.
function axesToScreen(x, y, options = {}) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const clamp = v => Math.max(0, Math.min(1, v));
  const gain = options.speed || 1;
  let nx = (x + 1) / 2 - (options.offsetX || 0), ny = (y + 1) / 2 - (options.offsetY || 0);
  if (options.flipY) ny = 1 - ny;
  return { x: clamp(0.5 + (nx - 0.5) * gain), y: clamp(0.5 + (ny - 0.5) * gain) };
}

const parsers = { parseButtons, parseAccel, parseBasicIR, extensionKind, parseExtension, extensionButtons, irToScreen, isDolphinBarPad, hatDirections, axesToScreen };
if (typeof module === 'object' && module.exports) module.exports = parsers;
if (typeof document === 'undefined' || root.IllicitControllers) return;

// ---------------------------------------------------------------------------
// Preferences

const PREF_KEY = 'illicit.controllers.v1';
const prefs = Object.assign({ pointer: 'auto', speed: 1, rumble: true, flipY: false, offsetX: 0, offsetY: 0, offsets: {}, padMaps: {} }, (() => {
  try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch { return {}; }
})());
function savePrefs() {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch {}
  renderSettings();
}
if (!prefs.offsets || typeof prefs.offsets !== 'object') prefs.offsets = {};
if (!prefs.padMaps || typeof prefs.padMaps !== 'object') prefs.padMaps = {};
// Each player re-centres their own pointer; older single offsets act as everyone's default.
const pointerPrefs = player => Object.assign({}, prefs, prefs.offsets[player] || {});
const reducedMotion = () => root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------------------
// Wii Remote over WebHID

class WiiRemote {
  constructor(device) {
    this.device = device;
    this.kind = 'wiimote';
    this.name = device.productId === 0x0330 ? 'Wii Remote Plus' : 'Wii Remote';
    this.queue = Promise.resolve();
    this.waiters = [];
    this.rumbling = false;
    this.calibration = null;
    this.battery = null;
    this.extensionKind = null;
    this.extension = null;
    this.extConnected = false;
    this.buttons = {};
    this.accel = { x: 0, y: 0, z: 1 };
    this.dots = [];
    this.onReport = this.onReport.bind(this);
  }

  async start(player) {
    this.player = player;
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener('inputreport', this.onReport);
    await this.setLeds(player);
    await this.readCalibration();
    await this.enableIR();
    await this.setMode();
    await this.send(0x15, [0]);
  }

  stop() {
    this.device.removeEventListener('inputreport', this.onReport);
    this.waiters.splice(0).forEach(w => w.resolve(null));
  }

  send(id, bytes) {
    const data = Uint8Array.from(bytes);
    data[0] = (data[0] & 0xfe) | (this.rumbling ? 1 : 0);
    const next = this.queue.then(() => this.device.sendReport(id, data));
    this.queue = next.catch(() => {});
    return next;
  }

  waitFor(reportId, timeout, accept) {
    return new Promise(resolve => {
      const waiter = { reportId, accept, resolve };
      this.waiters.push(waiter);
      setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) { this.waiters.splice(index, 1); resolve(null); }
      }, timeout);
    });
  }

  async writeRegister(address, values) {
    const data = new Uint8Array(21);
    data.set([0x04, (address >> 16) & 0xff, (address >> 8) & 0xff, address & 0xff, values.length]);
    data.set(values, 5);
    const ack = this.waitFor(0x22, 300, b => b[2] === 0x16);
    await this.send(0x16, data);
    await ack;
  }

  async readMemory(space, address, size) {
    const out = [];
    const done = new Promise(resolve => {
      const take = bytes => {
        if (!bytes || (bytes[2] & 0x0f)) return resolve(bytes ? null : out.length ? out : null);
        out.push(...bytes.slice(5, 5 + (bytes[2] >> 4) + 1));
        if (out.length >= size) return resolve(out);
        this.waitFor(0x21, 400).then(take);
      };
      this.waitFor(0x21, 400).then(take);
    });
    await this.send(0x17, [space, (address >> 16) & 0xff, (address >> 8) & 0xff, address & 0xff, size >> 8, size & 0xff]);
    return done;
  }

  async readCalibration() {
    const bytes = await this.readMemory(0x00, 0x0016, 10);
    if (bytes && bytes[4] - bytes[0] > 8) this.calibration = { zero: bytes.slice(0, 3), one: bytes.slice(4, 7) };
  }

  async enableIR() {
    await this.send(0x13, [0x04]);
    await this.send(0x1a, [0x04]);
    await this.writeRegister(0xb00030, [0x08]);
    await this.writeRegister(0xb00000, [0x02, 0x00, 0x00, 0x71, 0x01, 0x00, 0xaa, 0x00, 0x64]);
    await this.writeRegister(0xb0001a, [0x63, 0x03]);
    await this.writeRegister(0xb00033, [0x01]);
    await this.writeRegister(0xb00030, [0x08]);
  }

  setMode() {
    return this.send(0x12, [0x04, REPORT_MODE]);
  }

  setLeds(player) {
    this.leds = 0x10 << (player % 4);
    return this.send(0x11, [this.leds]);
  }

  rumble(ms) {
    if (!prefs.rumble || !this.device.opened) return;
    this.rumbling = true;
    this.send(0x10, [0]);
    clearTimeout(this.rumbleTimer);
    this.rumbleTimer = setTimeout(() => { this.rumbling = false; this.send(0x10, [0]); }, ms);
  }

  async initExtension() {
    await this.writeRegister(0xa400f0, [0x55]);
    await this.writeRegister(0xa400fb, [0x00]);
    const id = await this.readMemory(0x04, 0xa400fa, 6);
    this.extensionKind = id ? extensionKind(id) : 'unknown';
    hub.changed(this, `${extensionLabel(this.extensionKind)} connected`);
  }

  onReport(event) {
    const bytes = new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength);
    const id = event.reportId;
    const waiter = this.waiters.find(w => w.reportId === id && (!w.accept || w.accept(bytes)));
    if (waiter) {
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve(bytes);
    }
    this.lastReport = performance.now();
    if (id === 0x20) return this.onStatus(bytes);
    if (id < 0x30 || id > 0x3f) return;
    this.buttons = parseButtons(bytes);
    if (id === REPORT_MODE) {
      this.accel = parseAccel(bytes, 2, this.calibration);
      this.dots = parseBasicIR(bytes, 5);
      if (this.extConnected && this.extensionKind) this.extension = parseExtension(this.extensionKind, bytes.slice(15, 21));
    }
    hub.input(this);
  }

  async onStatus(bytes) {
    const ext = !!(bytes[2] & 0x02);
    this.battery = Math.min(1, bytes[5] / 0xc8);
    this.batteryLow = !!(bytes[2] & 0x01);
    if (ext !== this.extConnected) {
      this.extConnected = ext;
      this.extension = null;
      if (ext) await this.initExtension();
      else if (this.extensionKind) {
        hub.changed(this, `${extensionLabel(this.extensionKind)} removed`);
        this.extensionKind = null;
      }
    }
    hub.changed(this);
    // The remote stops sending data after a status report until the mode is set again.
    await this.setMode();
  }

  buttonState() {
    return Object.assign({}, this.buttons, extensionButtons(this.extensionKind, this.extension));
  }
}

function extensionLabel(kind) {
  return { nunchuk: 'Nunchuk', classic: 'Classic Controller', guitar: 'Guitar', drums: 'Drum kit', turntable: 'Turntable', balance: 'Balance Board', motionplus: 'MotionPlus' }[kind] || 'Extension';
}

// ---------------------------------------------------------------------------
// Standard gamepads

const GAMEPAD_BUTTONS = { 0: 'a', 1: 'b', 2: 'one', 3: 'two', 6: 'minus', 7: 'plus', 8: 'minus', 9: 'plus', 12: 'up', 13: 'down', 14: 'left', 15: 'right', 16: 'home' };

// Unmapped joysticks: face buttons in order, Select/Start near the end.
const GENERIC_BUTTONS = { 0: 'a', 1: 'b', 2: 'one', 3: 'two', 8: 'minus', 9: 'plus', 12: 'home' };

class Pad {
  constructor(gamepad) {
    this.kind = 'gamepad';
    this.index = gamepad.index;
    this.id = String(gamepad.id || '');
    this.dolphinBar = isDolphinBarPad(gamepad.id);
    this.standard = gamepad.mapping === 'standard';
    this.name = this.dolphinBar ? 'Wii Remote (DolphinBar)' : this.id.replace(/\s*\(.*$/, '').slice(0, 40) || 'Controller';
    this.buttons = {};
    this.gamepad = gamepad;
  }
  get map() { return prefs.padMaps[this.id] || null; }
  poll(gamepad) {
    this.gamepad = gamepad;
    const pressed = {};
    const learned = this.map;
    const names = learned?.buttons ? mergeButtonMap(this.standard ? GAMEPAD_BUTTONS : GENERIC_BUTTONS, learned.buttons) : this.standard ? GAMEPAD_BUTTONS : GENERIC_BUTTONS;
    gamepad.buttons.forEach((button, i) => { const name = names[i]; if (name && button.pressed) pressed[name] = true; });
    const axes = gamepad.axes;
    const [lx = 0, ly = 0, rx = 0, ry = 0] = axes;
    const pointerAxes = learned?.pointer || (this.dolphinBar ? null : this.standard ? [2, 3] : null);
    // Without a learned pointer, a non-standard pad's first stick moves focus.
    if (!pointerAxes || pointerAxes[0] !== 0) {
      if (lx < -0.6) pressed.left = true;
      if (lx > 0.6) pressed.right = true;
      if (ly < -0.6) pressed.up = true;
      if (ly > 0.6) pressed.down = true;
    }
    if (!this.standard) Object.entries(hatDirections(axes[9])).forEach(([name, on]) => { if (on) pressed[name] = true; });
    this.buttons = pressed;
    this.pointerMode = learned?.absolute ? 'absolute' : 'stick';
    this.stick = pointerAxes ? { x: axes[pointerAxes[0]] ?? 0, y: axes[pointerAxes[1]] ?? 0 } : { x: rx, y: ry };
    if (!pointerAxes && !this.standard) this.stick = { x: 0, y: 0 };
  }
  buttonState() { return this.buttons; }
  rumble(ms) {
    if (!prefs.rumble) return;
    this.gamepad?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: 0.2, weakMagnitude: 0.4 }).catch?.(() => {});
  }
}

// ---------------------------------------------------------------------------
// DOM helpers: hit testing through same-origin arcade frames, synthetic input

const hoverOwners = new WeakMap(); // element -> set of players hovering it
const INTERACTIVE = 'a[href],button,input,select,textarea,label,summary,[role=button],[role=tab],[role=menuitem],[role=option],[role=switch],[role=checkbox],[tabindex]:not([tabindex="-1"]),[onclick],.square';
const styledDocs = new WeakSet();

function frameDocument(frame) {
  try { return frame.contentDocument?.documentElement ? frame.contentDocument : null; } catch { return null; }
}

function hitTest(x, y) {
  let doc = document, win = root, cx = x, cy = y, el = null;
  for (let depth = 0; depth < 3; depth++) {
    el = doc.elementFromPoint(cx, cy);
    if (!el || el.tagName !== 'IFRAME') break;
    const inner = frameDocument(el);
    if (!inner) break;
    const rect = el.getBoundingClientRect();
    cx -= rect.left + el.clientLeft;
    cy -= rect.top + el.clientTop;
    doc = inner;
    win = el.contentWindow;
    injectStyles(doc);
  }
  return el ? { el, doc, win, x: cx, y: cy } : null;
}

function deepActive() {
  let el = document.activeElement;
  for (let depth = 0; el && el.tagName === 'IFRAME' && depth < 3; depth++) {
    const inner = frameDocument(el);
    if (!inner) break;
    el = inner.activeElement || inner.body;
  }
  return el || document.body;
}

function fire(hit, type, extra = {}, target = hit?.el) {
  if (!target) return true;
  const W = hit.win || root;
  const pointer = type.startsWith('pointer');
  const Ctor = pointer && W.PointerEvent ? W.PointerEvent : W.MouseEvent;
  const quiet = /enter|leave/.test(type);
  const init = Object.assign({
    bubbles: !quiet, cancelable: !quiet && !/move/.test(type), composed: true, view: W,
    clientX: hit.x, clientY: hit.y, screenX: hit.x, screenY: hit.y, button: 0, buttons: 0
  }, extra);
  if (pointer) Object.assign(init, { pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: init.buttons ? 0.5 : 0 });
  return target.dispatchEvent(new Ctor(type, init));
}

function key(target, type, name, code = name) {
  if (!target) return;
  const W = target.ownerDocument?.defaultView || root;
  const codes = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13, Escape: 27, ' ': 32 };
  const event = new W.KeyboardEvent(type, { key: name, code, bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(event, 'keyCode', { get: () => codes[name] || 0 });
  Object.defineProperty(event, 'which', { get: () => codes[name] || 0 });
  return target.dispatchEvent(event);
}

function visible(el) {
  if (!el?.getClientRects().length || el.closest('[inert],[aria-hidden="true"],[hidden]')) return false;
  const style = getComputedStyle(el);
  if (style.visibility === 'hidden' || style.opacity === '0' || style.pointerEvents === 'none') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

function topDialog() {
  const open = [...document.querySelectorAll('dialog[open],[aria-modal="true"]')].filter(visible);
  return open[open.length - 1] || null;
}

function scrollParent(el) {
  for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|overlay)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 2) return node;
  }
  return (el?.ownerDocument || document).scrollingElement;
}

function inGame(el) {
  return !!el?.closest?.('canvas,#poolTable,[data-controller-keys],.square,.leaflet-container');
}

// ---------------------------------------------------------------------------
// Pointer cursor per player

class Cursor {
  constructor(player) {
    this.player = player;
    this.x = innerWidth / 2;
    this.y = innerHeight / 2;
    this.tx = this.x;
    this.ty = this.y;
    this.roll = 0;
    this.visible = false;
    this.hover = null;
    this.hoverEl = null;
    this.down = null;
    this.el = document.createElement('div');
    this.el.className = 'ilc-cursor';
    this.el.style.setProperty('--ilc-color', PLAYER_COLORS[player % 4]);
    this.el.innerHTML = `<svg viewBox="0 0 48 48" aria-hidden="true"><defs><linearGradient id="ilc-g${player}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:#fff"/><stop offset="1" style="stop-color:var(--ilc-color)"/></linearGradient></defs><path d="M9 4 L9 38 L18 30 L24 44 L30 41 L24 28 L36 28 Z" fill="url(#ilc-g${player})" stroke="#0a1220" stroke-width="2.4" stroke-linejoin="round"/></svg><b>${player + 1}</b>`;
    document.body.append(this.el);
  }
  remove() { this.release(); this.setHover(null); this.el.remove(); }
  show(on) {
    if (on === this.visible) return;
    this.visible = on;
    this.el.classList.toggle('on', on);
    if (!on) { this.release(); this.setHover(null); }
  }
  moveTo(x, y) { this.tx = Math.max(0, Math.min(innerWidth - 1, x)); this.ty = Math.max(0, Math.min(innerHeight - 1, y)); }
  nudge(dx, dy) { this.moveTo(this.tx + dx, this.ty + dy); }
  frame() {
    if (!this.visible) return;
    const ease = reducedMotion() ? 1 : 0.42;
    const nx = this.x + (this.tx - this.x) * ease, ny = this.y + (this.ty - this.y) * ease;
    const moved = Math.abs(nx - this.x) > 0.3 || Math.abs(ny - this.y) > 0.3;
    this.x = nx; this.y = ny;
    this.el.style.transform = `translate3d(${nx}px,${ny}px,0) rotate(${this.roll}rad)`;
    if (!moved) return;
    const hit = hitTest(nx, ny);
    const target = hit?.el || null;
    if (target !== this.hover) {
      if (this.hover && this.hoverHit) { fire(this.hoverHit, 'pointerout', {}, this.hover); fire(this.hoverHit, 'mouseout', {}, this.hover); }
      if (hit) { fire(hit, 'pointerover'); fire(hit, 'mouseover'); }
      this.hover = target;
      this.setHover(target?.closest(INTERACTIVE) || null);
    }
    this.hoverHit = hit;
    if (this.down) {
      const point = this.pointIn(this.down);
      fire(point, 'pointermove', { buttons: this.down.buttons }, this.down.el);
      fire(point, 'mousemove', { buttons: this.down.buttons }, this.down.el);
      if (this.down.range) this.slide(point);
    } else if (hit) {
      fire(hit, 'pointermove');
      fire(hit, 'mousemove');
    }
  }
  // The current cursor position in the coordinate space of the frame a press started in.
  pointIn(hit) {
    let x = this.x, y = this.y;
    if (hit.win !== root) {
      let frame = hit.win.frameElement;
      const chain = [];
      while (frame) { chain.unshift(frame); frame = frame.ownerDocument.defaultView.frameElement; }
      for (const f of chain) { const r = f.getBoundingClientRect(); x -= r.left + f.clientLeft; y -= r.top + f.clientTop; }
    }
    return Object.assign({}, hit, { x, y });
  }
  setHover(el) {
    if (el === this.hoverEl) return;
    const old = this.hoverEl;
    if (old) {
      // Another player may still be pointing at the same button.
      const owners = hoverOwners.get(old);
      owners?.delete(this.player);
      if (!owners?.size) { old.classList.remove('ilc-hover'); hoverOwners.delete(old); }
      else old.style.setProperty('--ilc-color', PLAYER_COLORS[[...owners][0] % 4]);
    }
    this.hoverEl = el;
    this.el.classList.toggle('over', !!el);
    if (el) {
      injectStyles(el.ownerDocument);
      if (!hoverOwners.has(el)) hoverOwners.set(el, new Set());
      hoverOwners.get(el).add(this.player);
      el.classList.add('ilc-hover');
      el.style.setProperty('--ilc-color', PLAYER_COLORS[this.player % 4]);
      hub.feedback(this.player, 18);
    }
  }
  press(button = 0) {
    const hit = hitTest(this.x, this.y);
    if (!hit) return;
    const buttons = button === 2 ? 2 : 1;
    if (button === 0) this.down = Object.assign(hit, { buttons, range: hit.el.matches?.('input[type=range]') ? hit.el : null });
    this.el.classList.add('pressed');
    const allowed = fire(hit, 'pointerdown', { button, buttons });
    if (allowed) fire(hit, 'mousedown', { button, buttons });
    if (button === 2) {
      fire(hit, 'contextmenu', { button: 2, buttons: 0 });
      this.el.classList.remove('pressed');
      return;
    }
    const focusable = hit.el.closest?.('input,textarea,select,[contenteditable],button,a[href],[tabindex]');
    if (allowed && focusable) focusable.focus({ preventScroll: true });
    if (this.down.range) this.slide(hit);
    ripple(this.x, this.y, this.player);
  }
  release() {
    const down = this.down;
    this.el.classList.remove('pressed');
    if (!down) return;
    this.down = null;
    const point = this.pointIn(down);
    fire(point, 'pointerup', { buttons: 0 }, down.el);
    const hit = hitTest(this.x, this.y);
    fire(hit && hit.doc === down.doc ? hit : point, 'mouseup', { buttons: 0 }, hit && hit.doc === down.doc ? hit.el : down.el);
    if (down.range) { down.range.dispatchEvent(new Event('change', { bubbles: true })); return; }
    if (!hit || hit.doc !== down.doc) return;
    let shared = down.el;
    while (shared && !shared.contains(hit.el)) shared = shared.parentElement;
    if (!shared) return;
    fire(hit, 'click', { detail: 1 }, shared);
    if (shared.closest(INTERACTIVE)) hub.feedback(this.player, 40);
    if (shared.matches?.('select')) shared.showPicker?.();
  }
  slide(point) {
    const input = this.down.range, rect = input.getBoundingClientRect();
    const min = Number(input.min || 0), max = Number(input.max || 100), step = Number(input.step) || 1;
    const ratio = Math.max(0, Math.min(1, (point.x - rect.left) / rect.width));
    const value = Math.round((min + ratio * (max - min)) / step) * step;
    if (String(value) !== input.value) {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
}

function ripple(x, y, player) {
  if (reducedMotion()) return;
  const ring = document.createElement('div');
  ring.className = 'ilc-ripple';
  ring.style.cssText = `left:${x}px;top:${y}px;--ilc-color:${PLAYER_COLORS[player % 4]}`;
  document.body.append(ring);
  ring.addEventListener('animationend', () => ring.remove());
}

// ---------------------------------------------------------------------------
// Focus navigation (no sensor bar, or a gamepad)

function focusables(scope) {
  return [...scope.querySelectorAll(INTERACTIVE + ',iframe')].filter(el => !el.disabled && !(el.tagName === 'LABEL' && el.querySelector('input')) && visible(el));
}

function navigate(dir) {
  const scope = topDialog() || document.body;
  const current = document.activeElement && document.activeElement !== document.body && scope.contains(document.activeElement) ? document.activeElement : null;
  const candidates = focusables(scope).filter(el => el !== current);
  if (!candidates.length) return;
  let best = null;
  if (!current) {
    best = candidates.reduce((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return Math.abs(rb.top) + rb.left * 0.5 < Math.abs(ra.top) + ra.left * 0.5 ? b : a; });
  } else {
    const from = current.getBoundingClientRect();
    let bestScore = Infinity;
    for (const el of candidates) {
      const to = el.getBoundingClientRect();
      let main, cross;
      if (dir === 'right' || dir === 'left') {
        main = dir === 'right' ? to.left - from.right : from.left - to.right;
        if ((dir === 'right' ? to.left + to.width / 2 <= from.left + from.width / 2 : to.left + to.width / 2 >= from.left + from.width / 2)) continue;
        cross = Math.max(0, Math.max(to.top, from.top) - Math.min(to.bottom, from.bottom));
      } else {
        main = dir === 'down' ? to.top - from.bottom : from.top - to.bottom;
        if ((dir === 'down' ? to.top + to.height / 2 <= from.top + from.height / 2 : to.top + to.height / 2 >= from.top + from.height / 2)) continue;
        cross = Math.max(0, Math.max(to.left, from.left) - Math.min(to.right, from.right));
      }
      const score = Math.max(-8, main) + cross * 2.5;
      if (score < bestScore) { bestScore = score; best = el; }
    }
  }
  if (!best) return;
  setPadFocus(best);
  hub.feedback(0, 14);
}

let padFocus = null;
function setPadFocus(el) {
  padFocus?.classList.remove('ilc-focus');
  padFocus = el;
  if (!el) return;
  el.classList.add('ilc-focus');
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
}
document.addEventListener('focusout', event => { if (event.target === padFocus) setPadFocus(null); });
document.addEventListener('pointerdown', event => { if (event.isTrusted) setPadFocus(null); }, true);

function activate(el) {
  if (!el || el === document.body) return;
  if (el.tagName === 'IFRAME') {
    const inner = frameDocument(el);
    const first = inner && [...inner.querySelectorAll(INTERACTIVE + ',canvas')].find(visible);
    if (first) { injectStyles(inner); first.focus(); hub.feedback(0, 40); }
    return;
  }
  if (el.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]):not([type=submit]),textarea,[contenteditable]')) return el.focus();
  if (el.matches('select')) { el.focus(); try { el.showPicker?.(); } catch {} return; }
  el.click();
  hub.feedback(0, 40);
}

function back() {
  if (overlay?.isConnected && !overlay.hidden) return toggleOverlay(false);
  const dialog = topDialog();
  const target = deepActive();
  key(target, 'keydown', 'Escape');
  key(target, 'keyup', 'Escape');
  if (!dialog) return;
  setTimeout(() => {
    if (!visible(dialog)) return;
    const close = [...dialog.querySelectorAll('button[aria-label^="Close" i],button[class*="close" i],[data-close]')].find(visible);
    close?.click();
  }, 60);
}

function scrollBy(direction, near) {
  const el = scrollParent(near || deepActive());
  if (!el) return;
  el.scrollBy({ top: direction * el.clientHeight * 0.55, behavior: reducedMotion() ? 'auto' : 'smooth' });
}

// ---------------------------------------------------------------------------
// Hub: connected controllers, default actions, public events

const REPEAT_DELAY = 380, REPEAT_RATE = 110;
const hub = {
  controllers: [],
  claims: new Set(),
  listeners: new Set(),
  frame: 0,

  add(controller) {
    const used = new Set(this.controllers.map(c => c.player));
    let player = 0;
    while (used.has(player)) player++;
    controller.player = player;
    controller.previous = {};
    controller.repeat = {};
    controller.cursor = new Cursor(player);
    controller.irSeen = 0;
    controller.lastIR = null;
    controller.neutral = null;
    this.controllers.push(controller);
    this.loop();
    return player;
  },

  remove(controller, message) {
    const index = this.controllers.indexOf(controller);
    if (index < 0) return;
    this.controllers.splice(index, 1);
    controller.cursor.remove();
    Object.values(controller.repeat).forEach(clearTimeout);
    controller.stop?.();
    toast(message || `${controller.name} ${controller.player + 1} disconnected`);
    this.emit({ type: 'disconnect', controller: describe(controller) });
    renderSettings();
  },

  changed(controller, message) {
    if (message) toast(`${message} · Player ${controller.player + 1}`);
    renderSettings();
    renderOverlay();
    this.emit({ type: 'change', controller: describe(controller) });
  },

  feedback(player, ms) {
    const controller = this.controllers.find(c => c.player === player);
    if (!controller || performance.now() - (controller.lastRumble || 0) < 70) return;
    controller.lastRumble = performance.now();
    controller.rumble?.(ms);
  },

  // Called for every Wii Remote data report.
  input(controller) {
    this.pointer(controller);
    this.buttons(controller);
    this.emit({ type: 'input', controller: describe(controller) });
  },

  pointer(controller) {
    const cursor = controller.cursor;
    const now = performance.now();
    if (controller.kind === 'gamepad' && controller.pointerMode === 'absolute') {
      const { x = 0, y = 0 } = controller.stick || {};
      const point = axesToScreen(x, y, pointerPrefs(controller.player));
      if (point && (Math.abs(x) > 0.02 || Math.abs(y) > 0.02 || cursor.visible)) {
        controller.irSeen = now;
        controller.lastAbs = { rawX: (x + 1) / 2, rawY: (y + 1) / 2 };
        cursor.show(true);
        cursor.moveTo(point.x * innerWidth, point.y * innerHeight);
      }
      return;
    }
    if (controller.kind === 'gamepad') {
      const { x = 0, y = 0 } = controller.stick || {};
      const mag = Math.hypot(x, y);
      if (mag > 0.18) {
        const speed = 16 * prefs.speed * Math.pow((mag - 0.18) / 0.82, 1.6);
        cursor.show(true);
        cursor.nudge(x / mag * speed, y / mag * speed);
        controller.irSeen = now;
      } else if (now - controller.irSeen > 4000 && !cursor.down) {
        cursor.show(false);
      }
      return;
    }
    if (prefs.pointer === 'dpad') return cursor.show(false);
    if (prefs.pointer === 'tilt') {
      const a = controller.accel;
      if (!controller.neutral) controller.neutral = { x: a.x, y: a.y };
      const dead = v => Math.sign(v) * Math.max(0, Math.abs(v) - 0.07);
      const dx = dead(a.x - controller.neutral.x), dy = dead(a.y - controller.neutral.y);
      cursor.show(true);
      cursor.roll = 0;
      cursor.nudge(dx * 26 * prefs.speed, -dy * 26 * prefs.speed);
      return;
    }
    const point = irToScreen(controller.dots, pointerPrefs(controller.player), now - controller.irSeen < 250 ? controller.lastIR : null);
    if (point) {
      controller.irSeen = now;
      controller.lastIR = point;
      cursor.show(true);
      cursor.roll = reducedMotion() ? 0 : Math.max(-0.6, Math.min(0.6, point.roll));
      cursor.moveTo(point.x * innerWidth, point.y * innerHeight);
    } else if (now - controller.irSeen > 450 && !cursor.down) {
      cursor.show(false);
    }
    const stick = controller.extensionKind === 'nunchuk' && controller.extension?.stick;
    if (stick && Math.abs(stick.y) > 0.3 && now - (controller.lastStickScroll || 0) > 90) {
      controller.lastStickScroll = now;
      const el = scrollParent(cursor.hover || deepActive());
      el?.scrollBy({ top: -stick.y * 40 });
    }
  },

  buttons(controller) {
    const state = controller.buttonState();
    const previous = controller.previous;
    controller.previous = state;
    const names = new Set([...Object.keys(state), ...Object.keys(previous)]);
    for (const name of names) {
      const down = !!state[name];
      if (down === !!previous[name]) continue;
      this.emit({ type: 'button', button: name, pressed: down, controller: describe(controller) });
      clearTimeout(controller.repeat[name]);
      if (down && /^(up|down|left|right|plus|minus)$/.test(name)) {
        const again = () => { this.action(controller, name, true, true); controller.repeat[name] = setTimeout(again, REPEAT_RATE); };
        controller.repeat[name] = setTimeout(again, REPEAT_DELAY);
      }
      this.action(controller, name, down, false);
    }
    // Extension controls that are not mirrored onto remote buttons (frets, Z/C, whammy) are events only.
    if (controller.extension?.frets) this.emitExtension(controller);
  },

  emitExtension(controller) {
    const frets = controller.extension.frets;
    const before = controller.previousFrets || {};
    for (const fret of Object.keys(frets)) {
      if (frets[fret] !== !!before[fret]) this.emit({ type: 'button', button: `fret-${fret}`, pressed: frets[fret], controller: describe(controller) });
    }
    controller.previousFrets = Object.assign({}, frets);
  },

  action(controller, name, down, repeat) {
    if (name === 'home') { if (down) toggleOverlay(); return; }
    if (this.claims.size) return;
    const cursor = controller.cursor;
    const pointerOn = cursor.visible;
    const focus = deepActive();
    const game = inGame(focus) || (pointerOn && inGame(cursor.hover));
    switch (name) {
      case 'a':
        if (pointerOn) return down ? cursor.press(0) : cursor.release();
        if (!down) return;
        return activate(focus);
      case 'b':
        if (game) return key(focus, down ? 'keydown' : 'keyup', ' ', 'Space');
        if (!down) return;
        if (cursor.down) return cursor.press(2);
        return back();
      case 'up': case 'down': case 'left': case 'right': {
        const arrow = 'Arrow' + name[0].toUpperCase() + name.slice(1);
        if (game) return key(focus, down ? 'keydown' : 'keyup', arrow);
        if (down) return navigate(name);
        return;
      }
      case 'plus': case 'minus':
        if (down) scrollBy(name === 'plus' ? 1 : -1, pointerOn ? cursor.hover : null);
        return;
      case 'one':
        if (!down || repeat) return;
        if (controller.lastIR || controller.lastAbs) {
          const raw = controller.lastIR || controller.lastAbs;
          prefs.offsets[controller.player] = { offsetX: raw.rawX - 0.5, offsetY: raw.rawY - 0.5 };
          savePrefs();
          toast(`Pointer centred · Player ${controller.player + 1}`);
        } else if (controller.accel) {
          controller.neutral = { x: controller.accel.x, y: controller.accel.y };
          cursor.moveTo(innerWidth / 2, innerHeight / 2);
          toast('Tilt centred');
        }
        return;
      case 'two':
        if (!down || repeat || controller.kind !== 'wiimote') return;
        prefs.pointer = { auto: 'tilt', tilt: 'dpad', dpad: 'auto' }[prefs.pointer] || 'auto';
        this.controllers.forEach(c => { c.neutral = null; });
        savePrefs();
        renderOverlay();
        toast(`Pointer: ${POINTER_MODES[prefs.pointer]}`);
        return;
    }
  },

  emit(detail) {
    for (const fn of this.listeners) { try { fn(detail); } catch (error) { console.error(error); } }
    if (detail.type === 'input') return;
    const send = win => { try { win.dispatchEvent(new win.CustomEvent('illicit-controller', { detail })); } catch {} };
    send(root);
    document.querySelectorAll('iframe').forEach(frame => { if (frameDocument(frame)) send(frame.contentWindow); });
  },

  loop() {
    if (this.frame) return;
    const tick = () => {
      this.frame = 0;
      this.pollGamepads();
      this.watchRemotes();
      this.controllers.forEach(c => c.cursor.frame());
      if (this.controllers.length || this.padsSeen) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  },

  // A remote that goes quiet (powered off, or a DolphinBar slot losing its
  // remote) drops its player; the slot waits for the next remote to wake it.
  watchRemotes() {
    const now = performance.now();
    for (const remote of this.controllers.filter(c => c.kind === 'wiimote' && c.ready)) {
      if (now - (remote.lastReport || now) < 4000) continue;
      const device = remote.device;
      this.remove(remote, `${remote.name} ${remote.player + 1} went to sleep`);
      if (device.opened) waitForRemote(device);
    }
  },

  pollGamepads() {
    if (!navigator.getGamepads) return;
    const pads = [...navigator.getGamepads()].filter(Boolean);
    this.padsSeen = pads.length > 0;
    for (const gamepad of pads) {
      if (learning?.pending && gamepad.buttons.some(b => b.pressed)) startLearning(gamepad);
      if (learning && learning.index === gamepad.index) { learnStep(gamepad); continue; }
      if (/wii|nintendo rvl/i.test(gamepad.id) && wiiPaired()) continue;
      // Guitars, drums and other non-standard pads only join when they are a
      // DolphinBar or the player taught the site their buttons.
      if (gamepad.mapping !== 'standard' && !isDolphinBarPad(gamepad.id) && !prefs.padMaps[gamepad.id]) continue;
      let pad = this.controllers.find(c => c.kind === 'gamepad' && c.index === gamepad.index);
      if (!pad) {
        if (!gamepad.buttons.some(b => b.pressed)) continue; // wait for a press so idle pads stay hidden
        pad = new Pad(gamepad);
        this.add(pad);
        toast(`${pad.name} connected · Player ${pad.player + 1}`);
        this.emit({ type: 'connect', controller: describe(pad) });
        renderSettings();
      }
      pad.poll(gamepad);
      this.pointer(pad);
      this.buttons(pad);
      this.emit({ type: 'input', controller: describe(pad) });
    }
    for (const pad of this.controllers.filter(c => c.kind === 'gamepad')) {
      if (!pads.some(g => g.index === pad.index)) this.remove(pad);
    }
  }
};

// ---------------------------------------------------------------------------
// Teaching an unmapped joystick (DolphinBar mode 3, arcade sticks, adapters)

const LEARN_STEPS = [
  ['a', 'Press the button you want for Select (A).'],
  ['b', 'Press the button you want for Back (B).'],
  ['home', 'Press the button that should open this menu (Home), or wait to skip.'],
  ['pointer', 'Point around the whole screen (or move the stick you want as the pointer) for a few seconds.']
];
let learning = null;

function mergeButtonMap(base, learned) {
  const names = new Set(Object.values(learned));
  const merged = {};
  for (const [index, name] of Object.entries(base)) if (!names.has(name)) merged[index] = name;
  return Object.assign(merged, learned);
}

function teachController() {
  learning = { pending: true };
  toast('Press any button on the controller to teach');
  renderOverlay();
}

function startLearning(gamepad) {
  learning = {
    index: gamepad.index, id: String(gamepad.id || ''), step: 0, buttons: {}, stepStart: performance.now(),
    held: new Set(gamepad.buttons.map((b, i) => (b.pressed ? i : -1)).filter(i => i >= 0)),
    ranges: gamepad.axes.map(v => [v, v])
  };
  renderOverlay();
}

function learnNext() {
  learning.step++;
  learning.stepStart = performance.now();
  hub.feedback(0, 30);
  renderOverlay();
}

function learnStep(gamepad) {
  const L = learning, now = performance.now();
  const [name] = LEARN_STEPS[L.step];
  if (name === 'pointer') {
    gamepad.axes.forEach((v, i) => { if (L.ranges[i] && i !== 9) { L.ranges[i][0] = Math.min(L.ranges[i][0], v); L.ranges[i][1] = Math.max(L.ranges[i][1], v); } });
    if (now - L.stepStart < 3500) return;
    const moved = L.ranges.map(([lo, hi], i) => ({ i, span: i === 9 ? 0 : hi - lo })).filter(a => a.span > 0.4).sort((a, b) => b.span - a.span).slice(0, 2).map(a => a.i).sort((a, b) => a - b);
    return finishLearning(moved.length === 2 ? moved : null);
  }
  gamepad.buttons.forEach((b, i) => { if (!b.pressed) L.held.delete(i); });
  const index = gamepad.buttons.findIndex((b, i) => b.pressed && !L.held.has(i));
  if (index >= 0 && !L.buttons[index]) { L.buttons[index] = name; L.held.add(index); learnNext(); }
  else if (name === 'home' && now - L.stepStart > 5000) learnNext();
}

function finishLearning(pointer) {
  const { id, buttons } = learning;
  // A DolphinBar's pointer axes follow the sensor bar, so they place the cursor directly.
  prefs.padMaps[id] = { buttons, pointer, absolute: !!pointer && isDolphinBarPad(id) };
  learning = null;
  savePrefs();
  toast(pointer ? 'Controller taught, pointer included' : 'Controller taught (no pointer axes found; the stick moves between buttons)');
  renderOverlay();
}

function forgetTaught() {
  prefs.padMaps = {};
  savePrefs();
  toast('Taught controllers forgotten');
  renderOverlay();
}

function wiiPaired() { return hub.controllers.some(c => c.kind === 'wiimote'); }

function describe(c) {
  return {
    kind: c.kind, name: c.name, player: c.player + 1, dolphinBar: !!c.dolphinBar,
    buttons: Object.assign({}, c.buttonState()),
    battery: c.battery ?? null,
    accel: c.accel ? Object.assign({}, c.accel) : null,
    ir: c.dots ? c.dots.slice() : null,
    pointer: c.cursor?.visible ? { x: c.cursor.tx, y: c.cursor.ty } : null,
    extension: c.extensionKind || null,
    extensionState: c.extension || null
  };
}

addEventListener('gamepadconnected', () => hub.loop());

// ---------------------------------------------------------------------------
// WebHID pairing

const hidAllowed = () => !!navigator.hid && (document.featurePolicy?.allowsFeature?.('hid') ?? true);

const standby = new Map(); // HID device -> { timer, wake }
const busyMessage = 'The Wii Remote is in use by another app (close Dolphin and try again)';

// A DolphinBar in mode 4 lists all four slots even with no remote synced, so a
// slot only becomes a player (and gets a cursor) once a remote answers on it.
async function connect(device) {
  if (hub.controllers.some(c => c.device === device) || standby.has(device)) return;
  try {
    if (!device.opened) await device.open();
  } catch (error) {
    toast(/open|busy|access/i.test(error?.message) ? busyMessage : 'The Wii Remote could not be opened');
    return;
  }
  waitForRemote(device);
}

function waitForRemote(device) {
  if (standby.has(device)) return;
  const entry = {};
  // Start after this report is delivered, so the wake-up status reply is not handled twice.
  entry.wake = () => { leaveStandby(device); setTimeout(() => start(device)); };
  device.addEventListener('inputreport', entry.wake);
  const poke = () => { device.sendReport(0x15, Uint8Array.of(0)).catch(() => {}); };
  poke();
  entry.timer = setInterval(poke, 2000);
  standby.set(device, entry);
  renderSettings();
}

function leaveStandby(device) {
  const entry = standby.get(device);
  if (!entry) return;
  standby.delete(device);
  clearInterval(entry.timer);
  device.removeEventListener('inputreport', entry.wake);
}

async function start(device) {
  if (hub.controllers.some(c => c.device === device)) return;
  const remote = new WiiRemote(device);
  remote.lastReport = performance.now();
  const player = hub.add(remote);
  try {
    await remote.start(player);
    remote.ready = true;
    remote.lastReport = performance.now();
    toast(`${remote.name} connected · Player ${player + 1}`);
    hub.emit({ type: 'connect', controller: describe(remote) });
    renderSettings();
  } catch (error) {
    hub.remove(remote, /open|busy|access/i.test(error?.message) ? busyMessage : 'The Wii Remote could not be started');
  }
}

async function pair() {
  if (!hidAllowed()) {
    toast(navigator.hid ? 'Open this site in its own tab to pair a Wii Remote' : 'Wii Remote pairing needs Chrome or Edge on a computer');
    return;
  }
  try {
    const devices = await navigator.hid.requestDevice({ filters: REMOTE_PRODUCTS.map(productId => ({ vendorId: NINTENDO, productId })) });
    devices.forEach(connect);
    if (devices.length) toast('Paired. A DolphinBar shows one entry per remote: press Pair again for each player.');
  } catch {
    toast('Pairing was cancelled');
  }
}

if (hidAllowed()) {
  navigator.hid.getDevices().then(devices => devices.filter(d => d.vendorId === NINTENDO && REMOTE_PRODUCTS.includes(d.productId)).forEach(connect)).catch(() => {});
  navigator.hid.addEventListener('connect', event => { if (event.device.vendorId === NINTENDO) connect(event.device); });
  navigator.hid.addEventListener('disconnect', event => {
    leaveStandby(event.device);
    const remote = hub.controllers.find(c => c.device === event.device);
    if (remote) hub.remove(remote);
    renderSettings();
  });
}

// ---------------------------------------------------------------------------
// Interface: styles, toasts, Home menu, settings section

const POINTER_MODES = { auto: 'Sensor bar', tilt: 'Tilt', dpad: 'D-pad only' };

function injectStyles(doc) {
  if (!doc || styledDocs.has(doc)) return;
  styledDocs.add(doc);
  const style = doc.createElement('style');
  style.textContent = `
    .ilc-hover{outline:2px solid var(--ilc-color,#4fc3ff)!important;outline-offset:2px;box-shadow:0 0 0 5px color-mix(in srgb,var(--ilc-color,#4fc3ff) 22%,transparent),0 0 22px -4px var(--ilc-color,#4fc3ff)!important;transition:outline-offset .15s,box-shadow .15s}
    .ilc-focus{outline:3px solid #4fc3ff!important;outline-offset:3px;box-shadow:0 0 0 7px #4fc3ff33,0 0 26px -4px #4fc3ff!important;animation:ilc-focus-in .22s cubic-bezier(.2,.9,.3,1.4)}
    @keyframes ilc-focus-in{from{outline-offset:10px;outline-color:transparent}}
    @media (prefers-reduced-motion:reduce){.ilc-focus{animation:none}}
  `;
  (doc.head || doc.documentElement).append(style);
}

function injectShell() {
  injectStyles(document);
  const style = document.createElement('style');
  style.textContent = `
    .ilc-cursor{position:fixed;left:0;top:0;width:44px;height:44px;margin:-4px 0 0 -9px;pointer-events:none;z-index:2147483646;opacity:0;transform-origin:9px 4px;transition:opacity .25s;will-change:transform}
    .ilc-cursor.on{opacity:1}
    .ilc-cursor svg{width:100%;height:100%;overflow:visible;filter:drop-shadow(0 3px 6px #0008) drop-shadow(0 0 10px var(--ilc-color));transition:transform .18s cubic-bezier(.2,.9,.3,1.5);transform-origin:9px 4px}
    .ilc-cursor.over svg{transform:scale(1.14) rotate(-6deg)}
    .ilc-cursor.pressed svg{transform:scale(.86)}
    .ilc-cursor b{position:absolute;left:24px;top:26px;min-width:16px;height:16px;border-radius:8px;background:var(--ilc-color);color:#06121f;font:800 10px/16px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #0a1220}
    .ilc-ripple{position:fixed;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;border:2px solid var(--ilc-color);pointer-events:none;z-index:2147483645;animation:ilc-ripple .5s cubic-bezier(.1,.7,.3,1) forwards}
    @keyframes ilc-ripple{from{transform:scale(.4);opacity:.95}to{transform:scale(5);opacity:0}}
    .ilc-toasts{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);display:grid;gap:8px;justify-items:center;z-index:2147483644;pointer-events:none}
    .ilc-toast{display:flex;align-items:center;gap:10px;padding:10px 16px;border-radius:999px;background:#0b1424e6;color:#eef6ff;font:600 13px/1.2 system-ui,sans-serif;border:1px solid #4fc3ff55;box-shadow:0 10px 30px -10px #000c,0 0 24px -8px #4fc3ff;backdrop-filter:blur(10px);animation:ilc-toast-in .35s cubic-bezier(.2,.9,.3,1.3)}
    .ilc-toast.out{animation:ilc-toast-out .3s ease-in forwards}
    .ilc-toast i{font-style:normal;font-size:16px}
    @keyframes ilc-toast-in{from{opacity:0;transform:translateY(14px) scale(.92)}}
    @keyframes ilc-toast-out{to{opacity:0;transform:translateY(8px) scale(.96)}}
    .ilc-menu{position:fixed;inset:0;z-index:2147483643;display:grid;place-items:center;background:radial-gradient(circle at 50% 40%,#0d2a4a99,#020611e6);backdrop-filter:blur(6px);animation:ilc-fade .25s ease-out}
    .ilc-menu[hidden]{display:none}
    .ilc-menu-card{width:min(560px,calc(100vw - 32px));max-height:calc(100dvh - 32px);overflow:auto;box-sizing:border-box;padding:22px;border-radius:22px;background:linear-gradient(160deg,#122238f2,#0a1322f2);color:#eef6ff;font:14px/1.45 system-ui,sans-serif;border:1px solid #4fc3ff44;box-shadow:0 30px 80px -20px #000,0 0 60px -20px #4fc3ff;animation:ilc-pop .35s cubic-bezier(.2,.9,.3,1.25)}
    .ilc-menu h2{margin:0 0 4px;font-size:20px;letter-spacing:.02em}
    .ilc-menu p{margin:0 0 14px;color:#a9bdd4}
    .ilc-players{display:grid;gap:8px;margin-bottom:16px}
    .ilc-player{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:12px;padding:10px 12px;border-radius:14px;background:#ffffff0d;border:1px solid #ffffff14}
    .ilc-player .dot{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;font-weight:800;color:#06121f;background:var(--ilc-color);box-shadow:0 0 14px -2px var(--ilc-color)}
    .ilc-player small{display:block;color:#a9bdd4}
    .ilc-battery{width:42px;height:14px;border-radius:4px;border:2px solid #cfe3f7;position:relative;overflow:hidden}
    .ilc-battery::after{content:"";position:absolute;inset:1px auto 1px 1px;width:calc(var(--level) * (100% - 2px));border-radius:2px;background:linear-gradient(90deg,#6bff9a,#4fc3ff)}
    .ilc-battery.low::after{background:#ff5d6c}
    .ilc-legend{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px 14px;margin:0 0 16px;padding:0;list-style:none}
    .ilc-legend li{display:flex;gap:8px;align-items:center}
    .ilc-legend kbd{min-width:26px;padding:2px 6px;border-radius:8px;background:#ffffff1a;border:1px solid #ffffff2a;font:700 12px/1.4 system-ui,sans-serif;text-align:center}
    .ilc-actions{display:flex;flex-wrap:wrap;gap:8px}
    .ilc-actions button{position:relative;inset:auto;width:auto;height:auto;margin:0;font:600 13px system-ui,sans-serif;padding:9px 14px;border-radius:12px;border:1px solid #4fc3ff66;background:#4fc3ff1f;color:#eef6ff;cursor:pointer;transition:transform .15s,background .15s}
    .ilc-actions button:hover,.ilc-actions button.ilc-hover,.ilc-actions button.ilc-focus{background:#4fc3ff40;transform:translateY(-1px)}
    @keyframes ilc-fade{from{opacity:0}}
    @keyframes ilc-pop{from{opacity:0;transform:translateY(18px) scale(.94)}}
    .ilc-learn{display:grid;grid-template-columns:1fr auto;gap:4px 12px;align-items:center;margin:0 0 14px;padding:12px 14px;border-radius:14px;background:#4fc3ff14;border:1px solid #4fc3ff55;animation:ilc-pop .3s cubic-bezier(.2,.9,.3,1.25)}
    .ilc-learn span{grid-column:1;color:#cfe3f7}
    .ilc-learn i{grid-column:1/-1;height:4px;border-radius:2px;background:linear-gradient(90deg,#4fc3ff calc(var(--p)*100%),#ffffff1a 0);transition:background .3s}
    .ilc-learn button{grid-row:1/3;grid-column:2;font:600 12px system-ui,sans-serif;padding:7px 12px;border-radius:10px;border:1px solid #ffffff33;background:#ffffff10;color:#eef6ff;cursor:pointer}
    .ilc-dolphinbar{font-size:12px;opacity:.8}
    .ilc-settings-status{font-size:12px;opacity:.8;margin-top:2px}
    #controllerSettings select{font:inherit;font-size:13px;padding:5px 10px;border-radius:8px;border:1px solid #8886;background:transparent;color:inherit;cursor:pointer}
    #controllerSettings option{background:#171513;color:#f4efea}
    @media (prefers-reduced-motion:reduce){.ilc-toast,.ilc-menu,.ilc-menu-card{animation:none}.ilc-cursor svg{transition:none}}
  `;
  document.head.append(style);
  toasts = document.createElement('div');
  toasts.className = 'ilc-toasts';
  toasts.setAttribute('role', 'status');
  toasts.setAttribute('aria-live', 'polite');
  document.body.append(toasts);
}

let toasts = null;
function toast(text) {
  if (!toasts) return;
  const item = document.createElement('div');
  item.className = 'ilc-toast';
  item.innerHTML = '<i aria-hidden="true">🎮</i><span></span>';
  item.querySelector('span').textContent = text;
  toasts.append(item);
  while (toasts.children.length > 3) toasts.firstChild.remove();
  setTimeout(() => { item.classList.add('out'); item.addEventListener('animationend', () => item.remove()); setTimeout(() => item.remove(), 400); }, 2800);
}

let overlay = null, overlayReturn = null;
function toggleOverlay(force) {
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'ilc-menu';
    overlay.hidden = true;
    overlay.addEventListener('click', event => {
      if (event.target === overlay) toggleOverlay(false);
      const action = event.target.closest('[data-ilc]')?.dataset.ilc;
      if (action === 'pair') pair();
      if (action === 'mode') { prefs.pointer = { auto: 'tilt', tilt: 'dpad', dpad: 'auto' }[prefs.pointer] || 'auto'; savePrefs(); renderOverlay(); }
      if (action === 'close') toggleOverlay(false);
      if (action === 'teach') teachController();
      if (action === 'forget') forgetTaught();
      if (action === 'cancel-teach') { learning = null; renderOverlay(); }
    });
    document.body.append(overlay);
  }
  const open = force ?? overlay.hidden;
  if (open === !overlay.hidden) return;
  overlay.hidden = !open;
  if (open) {
    overlayReturn = document.activeElement;
    renderOverlay();
    setPadFocus(overlay.querySelector('button'));
  } else {
    setPadFocus(null);
    overlayReturn?.focus?.({ preventScroll: true });
  }
  hub.feedback(0, 30);
}

function renderOverlay() {
  if (!overlay || overlay.hidden) return;
  const players = hub.controllers.map(c => `
    <div class="ilc-player" style="--ilc-color:${PLAYER_COLORS[c.player % 4]}">
      <span class="dot">${c.player + 1}</span>
      <span><strong></strong><small>${c.kind === 'wiimote' ? (c.extensionKind ? extensionLabel(c.extensionKind) + ' attached' : 'No extension') : c.dolphinBar ? (c.map ? 'DolphinBar mode 3 · taught' : 'DolphinBar mode 3 · teach it to add the pointer') : 'Gamepad'}</small></span>
      ${c.battery == null ? '' : `<span class="ilc-battery${c.batteryLow ? ' low' : ''}" style="--level:${c.battery.toFixed(2)}" title="Battery ${Math.round(c.battery * 100)}%" aria-label="Battery ${Math.round(c.battery * 100)}%"></span>`}
    </div>`).join('');
  overlay.innerHTML = `
    <div class="ilc-menu-card" role="dialog" aria-modal="true" aria-labelledby="ilcMenuTitle">
      <h2 id="ilcMenuTitle">Controllers</h2>
      <p>Point at the screen with the sensor bar on, or switch to Tilt if you don't have one. Pointer: <strong>${POINTER_MODES[prefs.pointer]}</strong>.</p>
      <div class="ilc-players">${players || '<div class="ilc-player"><span class="dot">?</span><span>No controller connected</span></div>'}</div>
      <ul class="ilc-legend">
        <li><kbd>A</kbd>Select / hold to drag</li>
        <li><kbd>B</kbd>Back, or cancel a drag</li>
        <li><kbd>✚</kbd><kbd>−</kbd>Scroll</li>
        <li><kbd>✥</kbd>Move between buttons</li>
        <li><kbd>1</kbd>Re-centre pointer</li>
        <li><kbd>2</kbd>Change pointer mode</li>
        <li><kbd>⌂</kbd>This menu</li>
        <li><kbd>B</kbd>Space in games</li>
      </ul>
      ${learning ? `<div class="ilc-learn" role="status"><strong>${learning.pending ? 'Press any button on the controller to teach' : `Step ${learning.step + 1} of ${LEARN_STEPS.length}`}</strong>${learning.pending ? '' : `<span>${LEARN_STEPS[learning.step][1]}</span><i style="--p:${(learning.step / LEARN_STEPS.length).toFixed(2)}"></i>`}<button type="button" data-ilc="cancel-teach">Cancel</button></div>` : ''}
      <p class="ilc-dolphinbar">Mayflash DolphinBar: mode 4 pairs each remote here with its own cursor. Mode 3 works as joysticks (teach it once). Modes 1–2 move your normal mouse.</p>
      <div class="ilc-actions">
        <button type="button" data-ilc="pair">Pair a Wii Remote</button>
        <button type="button" data-ilc="teach">Teach a controller</button>
        ${Object.keys(prefs.padMaps).length ? '<button type="button" data-ilc="forget">Forget taught</button>' : ''}
        <button type="button" data-ilc="mode">Pointer: ${POINTER_MODES[prefs.pointer]}</button>
        <button type="button" data-ilc="close">Close</button>
      </div>
    </div>`;
  overlay.querySelectorAll('.ilc-player strong').forEach((el, i) => { el.textContent = `${hub.controllers[i].name} · Player ${hub.controllers[i].player + 1}`; });
  if (!overlay.contains(padFocus)) setPadFocus(overlay.querySelector('button'));
}

// On other sites (cod.city, gk.style...) there is no Omerta settings panel, so
// <script src="https://omerta.chat/wiimote.js" data-pair-button defer> adds a
// small floating button that pairs a remote and opens the controller menu.
const embedScript = typeof document !== 'undefined' ? document.currentScript : null;
function mountPairButton() {
  if (!embedScript || !('pairButton' in embedScript.dataset) || document.getElementById('ilcPairChip')) return;
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.id = 'ilcPairChip';
  chip.className = 'ilc-pair-chip';
  chip.setAttribute('aria-label', 'Wii Remote and controllers');
  chip.innerHTML = '<span aria-hidden="true">🎮</span><span class="ilc-pair-chip-label">Controllers</span>';
  chip.addEventListener('click', () => {
    if (navigator.hid && hidAllowed() && !hub.controllers.some(c => c.kind === 'wiimote')) pair();
    toggleOverlay(true);
  });
  const style = document.createElement('style');
  style.textContent = '.ilc-pair-chip{position:fixed;left:14px;bottom:14px;z-index:2147483640;display:flex;align-items:center;gap:6px;padding:8px 12px;border-radius:999px;border:1px solid #4fc3ff66;background:#0b1424e6;color:#eef6ff;font:600 12px/1 system-ui,sans-serif;cursor:pointer;box-shadow:0 8px 24px -10px #000c;backdrop-filter:blur(8px);opacity:.8;transition:opacity .2s,transform .2s}.ilc-pair-chip:hover,.ilc-pair-chip:focus-visible{opacity:1;transform:translateY(-1px)}@media (max-width:600px){.ilc-pair-chip-label{display:none}}';
  document.head.appendChild(style);
  document.body.appendChild(chip);
}

let settingsSection = null;
function mountSettings() {
  const utility = document.getElementById('lightModeSetting')?.closest('.settings-section');
  if (!utility || settingsSection) return;
  settingsSection = document.createElement('div');
  settingsSection.className = 'settings-section';
  settingsSection.id = 'controllerSettings';
  settingsSection.innerHTML = `
    <div class="settings-section-title">🎮 Controllers</div>
    <div class="setting-item">
      <div><span class="setting-label">Wii Remote</span><div class="setting-description ilc-settings-status" id="wiimoteStatus"></div></div>
      <button type="button" class="link-cbox-btn" id="wiimotePairBtn">Pair</button>
    </div>
    <div class="setting-item">
      <span class="setting-label">Pointer</span>
      <select id="wiimotePointerSetting" aria-label="Wii Remote pointer mode">
        <option value="auto">Sensor bar</option><option value="tilt">Tilt</option><option value="dpad">D-pad only</option>
      </select>
    </div>
    <div class="setting-item">
      <span class="setting-label">Pointer speed</span>
      <input type="range" id="wiimoteSpeedSetting" class="volume-slider" min="0.5" max="2" step="0.1" aria-label="Pointer speed">
    </div>
    <div class="setting-item">
      <span class="setting-label">Rumble</span>
      <input type="checkbox" id="wiimoteRumbleSetting" class="setting-checkbox">
    </div>
    <div class="setting-item">
      <div><span class="setting-label">Flip pointer vertically</span><div class="setting-description">Use this if the cursor moves the wrong way when you tilt the remote up.</div></div>
      <input type="checkbox" id="wiimoteFlipSetting" class="setting-checkbox">
    </div>
    <div class="setting-item">
      <span class="setting-label">Controls</span>
      <button type="button" class="link-cbox-btn" id="wiimoteHelpBtn">Show</button>
    </div>`;
  utility.after(settingsSection);
  const $ = id => settingsSection.querySelector('#' + id);
  $('wiimotePairBtn').addEventListener('click', pair);
  $('wiimoteHelpBtn').addEventListener('click', () => toggleOverlay(true));
  $('wiimotePointerSetting').addEventListener('change', e => { prefs.pointer = e.target.value; hub.controllers.forEach(c => { c.neutral = null; }); savePrefs(); });
  $('wiimoteSpeedSetting').addEventListener('input', e => { prefs.speed = Number(e.target.value) || 1; savePrefs(); });
  $('wiimoteRumbleSetting').addEventListener('change', e => { prefs.rumble = e.target.checked; savePrefs(); });
  $('wiimoteFlipSetting').addEventListener('change', e => { prefs.flipY = e.target.checked; prefs.offsetY = -prefs.offsetY; savePrefs(); });
  renderSettings();
}

function renderSettings() {
  if (!settingsSection) return;
  const $ = id => settingsSection.querySelector('#' + id);
  const remotes = hub.controllers.filter(c => c.kind === 'wiimote');
  $('wiimoteStatus').textContent = !navigator.hid
    ? 'Pairing needs Chrome or Edge on a computer. Gamepads work everywhere.'
    : !hidAllowed()
      ? 'Open this site in its own tab to pair. Gamepads work here.'
      : remotes.length
        ? remotes.map(r => `Player ${r.player + 1}${r.extensionKind ? ' + ' + extensionLabel(r.extensionKind) : ''}${r.battery == null ? '' : ` · ${Math.round(r.battery * 100)}%`}`).join(', ')
        : standby.size
          ? `Waiting for a remote on ${standby.size} DolphinBar slot${standby.size === 1 ? '' : 's'}: press a button on the remote.`
          : 'Pair it in your Bluetooth settings first (press 1 + 2), or plug in a DolphinBar in mode 4, then press Pair.';
  $('wiimotePairBtn').disabled = !hidAllowed();
  $('wiimotePointerSetting').value = prefs.pointer;
  $('wiimoteSpeedSetting').value = String(prefs.speed);
  $('wiimoteRumbleSetting').checked = !!prefs.rumble;
  $('wiimoteFlipSetting').checked = !!prefs.flipY;
}

function boot() {
  injectShell();
  mountSettings();
  mountPairButton();
  if (settingsSection) return;
  // The Omerta settings panel renders late; stop looking after a while so a
  // site that never has one does not pay for watching every DOM change.
  const observer = new MutationObserver(() => { mountSettings(); if (settingsSection) observer.disconnect(); });
  observer.observe(document.body, { childList: true, subtree: true });
  setTimeout(() => { if (!settingsSection) observer.disconnect(); }, 20000);
}
if (document.body) boot(); else document.addEventListener('DOMContentLoaded', boot, { once: true });

// ---------------------------------------------------------------------------
// Public API for games (the rhythm game reads frets and whammy from here)

root.IllicitControllers = Object.freeze({
  pair,
  list: () => hub.controllers.map(describe),
  on(fn) { hub.listeners.add(fn); return () => hub.listeners.delete(fn); },
  // While claimed, buttons only reach listeners; the site's default actions stop (Home still opens the menu).
  claim() { const token = {}; hub.claims.add(token); return () => hub.claims.delete(token); },
  rumble(player, ms = 60) { hub.controllers.find(c => c.player === player - 1)?.rumble?.(ms); },
  openMenu: () => toggleOverlay(true),
  parsers
});
})(typeof window !== 'undefined' ? window : globalThis);
