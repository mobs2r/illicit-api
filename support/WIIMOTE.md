# Wii Remote and controller support

`support/wiimote-client.js` (served at `/wiimote.js`, allowed in Atlantis) lets people use the site with a Wii Remote or any standard gamepad. It is the same file on Omerta and Atlantis.

## Players

1. Pair the Wii Remote with the computer's Bluetooth (hold 1 + 2, or the red sync button). A Mayflash DolphinBar in mode 4 also works.
2. Open Settings → Controllers → Pair, and pick the remote in the browser prompt (Chrome or Edge on a computer). It reconnects by itself on later visits.
3. With a sensor bar the remote is a pointer. Without one, choose Tilt or D-pad only (button 2 cycles modes).

| Button | Action |
| --- | --- |
| A | Select; hold to drag (Pool shots, Chess pieces, Place drawing) |
| B | Back / close; cancels a drag; Space inside games |
| D-pad | Move between buttons; arrow keys inside games |
| + / − | Scroll |
| 1 | Re-centre the pointer |
| 2 | Pointer mode: sensor bar → tilt → D-pad |
| Home | Controller menu (players, battery, pairing) |

Nunchuk stick scrolls. Classic Controller buttons and the Guitar's green/red frets and strum bar mirror A, B and the D-pad. Gamepads use A/B/X/Y/Start/Select/D-pad, the left stick to move between buttons and the right stick as a pointer.

Embedded copies (Tumblr and other web layers) can use gamepads; Wii Remote pairing needs the host page to allow `hid`, which the embed templates now request. Hosts that strip it show "Open Atlantis in its own tab to pair".

The browser cannot use the Wii's own Internet Channel or the Wii U browser: the site needs a current browser.

## Games

`window.IllicitControllers` exposes `list()`, `on(fn)` (button, input, connect, change, disconnect events with buttons, accelerometer, IR dots, battery and extension state including guitar frets and whammy), `claim()` (stops the site's default actions until the returned function is called; Home still opens the menu), `rumble(player, ms)`, `pair()` and `openMenu()`. Non-input events are also dispatched as `illicit-controller` on `window` and on same-origin arcade frames.

## Checks

```sh
node --test support/wiimote.test.js
node support/wiimote-browser-check.cjs   # simulated remote, needs Playwright
```

The browser check uses a simulated remote; real-hardware orientation (pointer and tilt direction) still needs a hands-on pass. Settings has "Flip pointer vertically" if the pointer moves the wrong way.
