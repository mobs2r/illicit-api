'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const wii = require('./wiimote-client.js');

test('core buttons decode from the two button bytes', () => {
  const pressed = wii.parseButtons([0x08 | 0x10, 0x08 | 0x80]);
  assert.equal(pressed.up, true);
  assert.equal(pressed.plus, true);
  assert.equal(pressed.a, true);
  assert.equal(pressed.home, true);
  assert.equal(pressed.b, false);
  assert.equal(pressed.left, false);
});

test('accelerometer uses calibration and defaults', () => {
  const flat = wii.parseAccel([0, 0, 0x80, 0x80, 0x9a], 2);
  assert.deepEqual(flat, { x: 0, y: 0, z: 1 });
  const calibrated = wii.parseAccel([0, 0, 0x90, 0x7e, 0x9c], 2, { zero: [0x7e, 0x7e, 0x7e], one: [0x98, 0x98, 0x9c] });
  assert.ok(Math.abs(calibrated.x - 18 / 26) < 1e-9);
  assert.equal(calibrated.y, 0);
  assert.ok(Math.abs(calibrated.z - 30 / 30) < 1e-9);
});

test('basic IR unpacks 10-bit dots and skips empty slots', () => {
  // Dot A (300, 400), dot B (700, 380), second pair empty.
  const hi = ((400 >> 8) << 6) | ((300 >> 8) << 4) | ((380 >> 8) << 2) | (700 >> 8);
  const bytes = [300 & 0xff, 400 & 0xff, hi, 700 & 0xff, 380 & 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  assert.deepEqual(wii.parseBasicIR(bytes, 0), [{ x: 300, y: 400 }, { x: 700, y: 380 }]);
});

test('extension identifiers', () => {
  assert.equal(wii.extensionKind([0x00, 0x00, 0xa4, 0x20, 0x00, 0x00]), 'nunchuk');
  assert.equal(wii.extensionKind([0x00, 0x00, 0xa4, 0x20, 0x01, 0x01]), 'classic');
  assert.equal(wii.extensionKind([0x00, 0x00, 0xa4, 0x20, 0x01, 0x03]), 'guitar');
  assert.equal(wii.extensionKind([0x01, 0x00, 0xa4, 0x20, 0x01, 0x11]), 'drums');
  assert.equal(wii.extensionKind([0x00, 0x00, 0xa6, 0x20, 0x00, 0x05]), 'motionplus');
});

test('guitar frets and strum are active-low', () => {
  // Green + orange held, strum down, nothing else.
  const b4 = 0xff & ~(1 << 6);
  const b5 = 0xff & ~(1 << 4) & ~(1 << 7);
  const guitar = wii.parseExtension('guitar', [32, 32, 0x0f, 0x10, b4, b5]);
  assert.deepEqual(guitar.frets, { green: true, red: false, yellow: false, blue: false, orange: true });
  assert.equal(guitar.strumDown, true);
  assert.equal(guitar.strumUp, false);
  assert.equal(guitar.whammy, 0);
  assert.deepEqual(wii.extensionButtons('guitar', guitar), { a: true, b: false, up: false, down: true, plus: false, minus: false });
});

test('nunchuk and classic controller decode', () => {
  const nunchuk = wii.parseExtension('nunchuk', [228, 128, 0, 0, 0, 0xfe]);
  assert.equal(nunchuk.stick.x, 1);
  assert.equal(nunchuk.z, true);
  assert.equal(nunchuk.c, false);
  const classic = wii.parseExtension('classic', [0x20, 0x20, 0x10, 0, 0xff & ~(1 << 2), 0xff & ~(1 << 4) & ~(1 << 0)]);
  const mapped = wii.extensionButtons('classic', classic);
  assert.equal(mapped.a, true);
  assert.equal(mapped.up, true);
  assert.equal(mapped.plus, true);
  assert.equal(mapped.b, false);
});

test('sensor bar point maps to screen, undoes roll and survives one dot', () => {
  const centre = wii.irToScreen([{ x: 412, y: 384 }, { x: 612, y: 384 }]);
  assert.ok(Math.abs(centre.x - 0.5) < 1e-9 && Math.abs(centre.y - 0.5) < 1e-9);
  // Pointing right moves the bar left in the camera.
  const right = wii.irToScreen([{ x: 212, y: 384 }, { x: 412, y: 384 }]);
  assert.ok(right.x > 0.5);
  // Rolling the remote rotates the bar around the camera centre; the pointer should stay put.
  const angle = 0.4, rot = p => ({ x: 512 + (p.x - 512) * Math.cos(angle) - (p.y - 384) * Math.sin(angle), y: 384 + (p.x - 512) * Math.sin(angle) + (p.y - 384) * Math.cos(angle) });
  const rolled = wii.irToScreen([rot({ x: 212, y: 384 }), rot({ x: 412, y: 384 })]);
  assert.ok(Math.abs(rolled.x - right.x) < 1e-6 && Math.abs(rolled.y - right.y) < 1e-6);
  const single = wii.irToScreen([{ x: 412, y: 384 }], {}, centre);
  assert.ok(Math.abs(single.x - 0.5) < 1e-9);
  assert.equal(wii.irToScreen([{ x: 412, y: 384 }]), null);
  const flipped = wii.irToScreen([{ x: 412, y: 300 }, { x: 612, y: 300 }], { flipY: true });
  const normal = wii.irToScreen([{ x: 412, y: 300 }, { x: 612, y: 300 }]);
  assert.ok(Math.abs(flipped.y - (1 - normal.y)) < 1e-9);
});

test('script is served, allowed where present and loaded by the shared page', () => {
  const root = path.join(__dirname, '..');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(server, /app\.get\('\/wiimote\.js'/);
  assert.match(server, /hid=\(self\), gamepad=\(self\)/);
  if (fs.existsSync(path.join(__dirname, 'atlantis-policy.js'))) assert.equal(require('./atlantis-policy.js').httpAllowed('/wiimote.js'), true);
  for (const file of fs.readdirSync(__dirname).filter(name => name.endsWith('-embed.html'))) {
    const iframe = fs.readFileSync(path.join(__dirname, file), 'utf8').match(/<iframe[^>]*allow="([^"]*)"/);
    if (iframe) assert.match(iframe[1], /\bhid\b.*\bgamepad\b/, file);
  }
  assert.match(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), /<script src="\/wiimote\.js" defer><\/script>/);
});

test('DolphinBar joysticks are recognised and their hat and pointer axes decode', () => {
  assert.equal(wii.isDolphinBarPad('Mayflash DolphinBar (Vendor: 0079 Product: 1803)'), true);
  assert.equal(wii.isDolphinBarPad('USB Joystick (Vendor: 0079 Product: 1803)'), true);
  assert.equal(wii.isDolphinBarPad('Xbox 360 Controller (XInput STANDARD GAMEPAD)'), false);
  assert.deepEqual(wii.hatDirections(-1), { up: true, right: false, down: false, left: false });
  assert.deepEqual(wii.hatDirections(-1 + 2 / 7), { up: true, right: true, down: false, left: false });
  assert.deepEqual(wii.hatDirections(-1 + 8 / 7), { up: false, right: false, down: true, left: false });
  assert.deepEqual(wii.hatDirections(-1 + 6 / 7), { up: false, right: true, down: true, left: false });
  assert.deepEqual(wii.hatDirections(3.2857), {});
  const centre = wii.axesToScreen(0, 0);
  assert.deepEqual(centre, { x: 0.5, y: 0.5 });
  const corner = wii.axesToScreen(-1, 1, { offsetX: 0.1 });
  assert.ok(corner.x === 0 && corner.y === 1);
});
