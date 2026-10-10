// Riff Rush input: Harmonix/RedOctane guitars through the Gamepad API, a
// keyboard layout, and touch lanes. Every source reports the same actions.
export const FRET_NAMES = ["Green", "Red", "Yellow", "Blue", "Orange"];
export const KEY_DEFAULTS = {
  frets: [["KeyA", "Digit1"], ["KeyS", "Digit2"], ["KeyD", "Digit3"], ["KeyF", "Digit4"], ["KeyG", "Digit5"]],
  strum: ["Enter", "ArrowUp", "ArrowDown", "NumpadEnter"],
  star: ["Space", "ShiftLeft", "ShiftRight"],
  pause: ["Escape", "KeyP"],
};

// Button numbers are as Chromium and Firefox report each guitar. The bind
// wizard covers anything these presets miss.
export const PRESETS = {
  xinput: {
    label: "Xbox 360 / One guitar (Rock Band, Guitar Hero)",
    frets: [{ button: 0 }, { button: 1 }, { button: 3 }, { button: 2 }, { button: 4 }],
    strum: [{ button: 12 }, { button: 13 }],
    star: [{ button: 8 }, { axis: 3, value: -1, tolerance: 0.45 }],
    pause: [{ button: 9 }],
    whammy: { axis: 2 },
  },
  harmonix: {
    label: "Rock Band guitar for PS3, PS4 or Wii (Harmonix)",
    frets: [{ button: 1 }, { button: 2 }, { button: 3 }, { button: 0 }, { button: 4 }],
    strum: [{ button: 12 }, { button: 13 }, { axis: 9, value: -1, tolerance: 0.2 }, { axis: 9, value: 0.14, tolerance: 0.2 }, { axis: 7, value: -1, tolerance: 0.3 }, { axis: 7, value: 1, tolerance: 0.3 }],
    star: [{ button: 8 }],
    pause: [{ button: 9 }],
    whammy: { axis: 2 },
  },
  redoctane: {
    label: "Guitar Hero guitar for PS3 (RedOctane)",
    frets: [{ button: 1 }, { button: 2 }, { button: 0 }, { button: 3 }, { button: 4 }],
    strum: [{ button: 12 }, { button: 13 }, { axis: 9, value: -1, tolerance: 0.2 }, { axis: 9, value: 0.14, tolerance: 0.2 }, { axis: 7, value: -1, tolerance: 0.3 }, { axis: 7, value: 1, tolerance: 0.3 }],
    star: [{ button: 8 }, { button: 5 }],
    pause: [{ button: 9 }],
    whammy: { axis: 3 },
  },
  gamepad: {
    label: "Standard controller (A B X Y + shoulder)",
    frets: [{ button: 4 }, { button: 6 }, { button: 0 }, { button: 1 }, { button: 2 }],
    strum: [{ button: 12 }, { button: 13 }, { button: 5 }],
    star: [{ button: 3 }],
    pause: [{ button: 9 }],
    whammy: { axis: 2 },
  },
};
// A Mayflash DolphinBar in mode 3 shows each Wii Remote (and its guitar) as a
// generic joystick. Mode 4 goes through the site's Wii Remote layer instead.
export const isDolphinBar = (pad) => /dolphin\s*bar|mayflash/i.test(String(pad?.id || "")) || /0079/i.test(String(pad?.id || "")) && /1803/i.test(String(pad?.id || ""));
// Chromium names every XInput device "Xbox 360 Controller", guitar or not. A
// guitar's whammy (right stick X) rests at -1 where a gamepad stick rests at 0.
export const isXinputPad = (pad) => pad?.mapping === "standard" && /xinput|xbox|045e/i.test(String(pad?.id || ""));
// Windows Chromium reads controllers through Windows.Gaming.Input, which
// names every Xbox 360 device "Xbox 360 Controller (XInput STANDARD
// GAMEPAD)" and may not list Xbox 360 guitars at all; Firefox reads XInput.
export const isWindowsChromium = () => {
  const ua = String(navigator.userAgent || "");
  return /Windows/i.test(ua) && /Chrome|Chromium|Edg\//i.test(ua) && !/Firefox/i.test(ua);
};
export const looksLikeXinputGuitar = (pad) =>
  pad?.mapping === "standard" && /xinput|xbox|045e/i.test(String(pad.id || "")) && Number(pad.axes?.[2]) < -0.85 && Math.abs(Number(pad.axes?.[0]) || 0) < 0.3;
export function detectPreset(pad) {
  const id = String(pad?.id || "").toLowerCase();
  if (/1bad|harmonix|rock ?band|0738.*(?:8261|4262)|pdp.*guitar|stratocaster/.test(id)) return "harmonix";
  if (/12ba.*0100|guitar hero|redoctane|les ?paul/.test(id)) return "redoctane";
  if (/guitar|xbox|xinput|045e|1430/.test(id) && pad.mapping === "standard") return /guitar|1430/.test(id) ? "xinput" : "gamepad";
  if (/guitar/.test(id)) return "harmonix";
  return pad?.mapping === "standard" ? "gamepad" : "harmonix";
}

const read = (pad, bind) => {
  if (!pad || !bind) return false;
  if (bind.button != null) {
    const b = pad.buttons[bind.button];
    return !!b && (b.pressed || b.value > 0.5);
  }
  if (bind.axis != null) {
    const v = pad.axes[bind.axis];
    return Number.isFinite(v) && Math.abs(v - bind.value) <= (bind.tolerance ?? 0.3);
  }
  return false;
};
const ageOf = (stamp) => {
  const age = (performance.now() - Number(stamp)) / 1000;
  return Number.isFinite(age) && age > 0 ? Math.min(0.12, age) : 0;
};
const anyOf = (pad, list) => (list || []).some((bind) => read(pad, bind));
const store = {
  get(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value ?? fallback;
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

export class InputManager {
  constructor() {
    this.handlers = { frets() {}, strum() {}, star() {}, pause() {}, any() {} };
    this.keyMask = 0;
    this.touchMask = 0;
    this.padMask = 0;
    this.whammy = 0;
    this.padState = new Map();
    this.device = "keyboard";
    this.enabled = false;
    this.lefty = !!store.get("riffrush.lefty", false);
    this.custom = store.get("riffrush.bindings", {});
    this.choice = store.get("riffrush.preset", {});
    this.capture = null;
    this.onKey = this.onKey.bind(this);
    this.poll = this.poll.bind(this);
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("keyup", this.onKey);
    window.addEventListener("blur", () => this.reset());
    // A frame that unloads mid-song must hand the site's controller layer back.
    window.addEventListener("pagehide", () => this.destroy());
    window.addEventListener("gamepadconnected", () => this.handlers.any("gamepad"));
    this.timer = setInterval(this.poll, 4);
    // The site's Wii Remote layer (support/wiimote-client.js) decodes Wii
    // guitars plugged into a remote and drives site navigation from gamepads.
    this.wiiMask = 0;
    this.wiiWhammy = 0;
    this.wiiPrev = {};
    this.release = null;
    this.suspended = false;
    try {
      this.hub = (parent !== window && parent.IllicitControllers) || window.IllicitControllers || null;
    } catch {
      this.hub = null;
    }
    this.unsubscribe = this.hub?.on?.((event) => this.onHub(event)) || null;
  }
  // Claim the site's controller layer while playing so strums and frets do not
  // also move focus or scroll the page.
  syncClaim() {
    const want = !this.suspended && (this.enabled || !!this.capture);
    if (want && !this.release && this.hub?.claim) this.release = this.hub.claim();
    if (!want && this.release) {
      this.release();
      this.release = null;
    }
  }
  onHub(event) {
    const c = event?.controller;
    const x = c?.extensionState;
    if (!c || c.extension !== "guitar" || !x?.frets) return;
    const mask = ["green", "red", "yellow", "blue", "orange"].reduce((m, name, i) => (x.frets[name] ? m | (1 << i) : m), 0);
    const strum = !!(x.strumUp || x.strumDown);
    const prev = this.wiiPrev;
    this.wiiWhammy = Number(x.whammy) || 0;
    if (mask !== this.wiiMask || (strum && !prev.strum)) this.device = "guitar";
    if (mask !== this.wiiMask) {
      this.wiiMask = mask;
      if (this.enabled) this.emitFrets();
    }
    if (this.enabled) {
      if (strum && !prev.strum) this.handlers.strum("guitar", 0);
      if (x.minus && !prev.minus) this.handlers.star(0);
      if (x.plus && !prev.plus) this.handlers.pause();
    }
    this.handlers.any("wii", c, mask);
    this.wiiPrev = { strum, minus: !!x.minus, plus: !!x.plus };
  }
  on(handlers) {
    Object.assign(this.handlers, handlers);
  }
  get mask() {
    return this.keyMask | this.touchMask | this.padMask | this.wiiMask;
  }
  reset() {
    this.keyMask = 0;
    this.touchMask = 0;
  }
  pads() {
    return [...(navigator.getGamepads ? navigator.getGamepads() : [])].filter(Boolean);
  }
  profileFor(pad) {
    if (this.custom[pad.id]) return this.custom[pad.id];
    // Remember an XInput guitar once its whammy is seen resting, so pressing
    // the whammy later cannot flip it back to a gamepad layout.
    if (!this.choice[pad.id] && looksLikeXinputGuitar(pad)) {
      this.choice[pad.id] = "xinput";
      store.set("riffrush.preset", this.choice);
    }
    return PRESETS[this.choice[pad.id] || detectPreset(pad)];
  }
  // An Xbox pad whose id and resting axes do not say "guitar" could be either,
  // so the menu asks once instead of guessing a gamepad layout (which turns
  // green into yellow on a guitar).
  needsGuitarAnswer(pad) {
    return isXinputPad(pad) && !this.custom[pad.id] && !this.choice[pad.id] && detectPreset(pad) === "gamepad" && !looksLikeXinputGuitar(pad);
  }
  answerGuitar(pad, isGuitar) {
    this.choosePreset(pad, isGuitar ? "xinput" : "gamepad");
  }
  presetName(pad) {
    if (this.custom[pad.id]) return "custom";
    return this.choice[pad.id] || detectPreset(pad);
  }
  choosePreset(pad, name) {
    delete this.custom[pad.id];
    this.choice[pad.id] = name;
    store.set("riffrush.bindings", this.custom);
    store.set("riffrush.preset", this.choice);
  }
  saveCustom(pad, profile) {
    this.custom[pad.id] = profile;
    store.set("riffrush.bindings", this.custom);
  }
  setLefty(value) {
    this.lefty = !!value;
    store.set("riffrush.lefty", this.lefty);
  }
  // Handlers receive how long ago the input really happened, so a busy frame
  // or the gamepad polling interval never makes a well-timed note late.
  emitFrets(age = 0) {
    this.handlers.frets(this.mask, age);
  }
  onKey(event) {
    if (event.target && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) && event.target.type !== "range") return;
    const down = event.type === "keydown";
    const code = event.code;
    const age = ageOf(event.timeStamp);
    const fret = KEY_DEFAULTS.frets.findIndex((codes) => codes.includes(code));
    if (down && (fret >= 0 || KEY_DEFAULTS.strum.includes(code))) this.device = "keyboard";
    if (!this.enabled) return;
    if (fret >= 0) {
      event.preventDefault();
      if (event.repeat) return;
      const before = this.keyMask;
      this.keyMask = down ? this.keyMask | (1 << fret) : this.keyMask & ~(1 << fret);
      this.device = "keyboard";
      if (before !== this.keyMask) this.emitFrets(age);
      return;
    }
    if (!down || event.repeat) return;
    if (KEY_DEFAULTS.strum.includes(code)) {
      event.preventDefault();
      this.device = "keyboard";
      this.handlers.strum("keyboard", age);
    } else if (KEY_DEFAULTS.star.includes(code)) {
      event.preventDefault();
      this.handlers.star(age);
    } else if (KEY_DEFAULTS.pause.includes(code)) {
      event.preventDefault();
      this.handlers.pause();
    }
  }
  setTouch(mask, stamp) {
    if (mask === this.touchMask) return;
    const pressed = mask & ~this.touchMask;
    this.touchMask = mask;
    this.device = "touch";
    this.emitFrets(ageOf(stamp));
    return pressed;
  }
  poll() {
    const pads = this.pads();
    this.syncClaim();
    if (this.capture) return this.pollCapture(pads);
    let mask = 0;
    let whammy = 0;
    let age = 0;
    for (const pad of pads) {
      const profile = this.profileFor(pad);
      if (!profile) continue;
      const prev = this.padState.get(pad.index) || { strum: false, star: false, pause: false, mask: 0, rest: null };
      let padMask = 0;
      profile.frets.forEach((bind, i) => {
        if (read(pad, bind)) padMask |= 1 << i;
      });
      const strum = anyOf(pad, profile.strum);
      const padAge = ageOf(pad.timestamp);
      const star = anyOf(pad, profile.star);
      const pause = anyOf(pad, profile.pause);
      let rest = prev.rest;
      if (profile.whammy && Number.isFinite(pad.axes[profile.whammy.axis])) {
        // The whammy's resting value differs per guitar, so learn it on sight.
        const raw = pad.axes[profile.whammy.axis];
        if (rest == null) rest = raw;
        const span = Math.abs(rest) > 0.8 ? 2 : 1;
        whammy = Math.max(whammy, Math.min(1, Math.abs(raw - rest) / span));
      }
      // Any guitar activity, even in menus, makes the guitar the active device.
      if (padMask !== prev.mask || (strum && !prev.strum) || (star && !prev.star)) this.device = "guitar";
      if (this.enabled) {
        if (strum && !prev.strum) this.pendingStrum = true;
        if (padMask !== prev.mask || (strum && !prev.strum)) age = Math.max(age, padAge);
        if (star && !prev.star) this.handlers.star(padAge);
        if (pause && !prev.pause) this.handlers.pause();
      }
      if (padMask !== prev.mask || strum !== prev.strum || star !== prev.star) this.handlers.any("gamepad", pad, padMask);
      this.padState.set(pad.index, { strum, star, pause, mask: padMask, rest });
      mask |= padMask;
    }
    this.whammy = Math.max(whammy, this.wiiWhammy);
    if (mask !== this.padMask) {
      this.padMask = mask;
      if (this.enabled) this.emitFrets(age);
    }
    // Frets settle before the strum is judged when both change in one poll.
    if (this.pendingStrum) {
      this.pendingStrum = false;
      this.handlers.strum("guitar", age);
    }
  }
  // Bind wizard: wait for one button press or axis swing on a chosen guitar.
  captureNext(pad) {
    return new Promise((resolve) => {
      const live = this.pads().find((p) => p.index === pad.index) || pad;
      this.capture = {
        index: pad.index,
        buttons: live.buttons.map((b) => b.pressed || b.value > 0.5),
        axes: [...live.axes],
        resolve,
      };
    });
  }
  cancelCapture() {
    if (this.capture) this.capture.resolve(null);
    this.capture = null;
  }
  pollCapture(pads) {
    const cap = this.capture;
    const pad = pads.find((p) => p.index === cap.index);
    if (!pad) return;
    for (let i = 0; i < pad.buttons.length; i++) {
      const on = pad.buttons[i].pressed || pad.buttons[i].value > 0.5;
      if (on && !cap.buttons[i]) {
        this.capture = null;
        return cap.resolve({ button: i });
      }
      cap.buttons[i] = on && cap.buttons[i];
    }
    for (let i = 0; i < pad.axes.length; i++) {
      const value = pad.axes[i];
      if (Number.isFinite(value) && Math.abs(value - cap.axes[i]) > 0.6 && Math.abs(value) <= 1.01) {
        this.capture = null;
        return cap.resolve({ axis: i, value: Math.round(value * 100) / 100, tolerance: 0.2 });
      }
    }
  }
  destroy() {
    clearInterval(this.timer);
    this.unsubscribe?.();
    this.release?.();
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener("keyup", this.onKey);
  }
}
