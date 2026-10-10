# Wii Remote and controller support

`support/wiimote-client.js` (served at `/wiimote.js`, allowed in Atlantis) lets people use the site with a Wii Remote, a Mayflash DolphinBar or any gamepad. It is the same file on Omerta and Atlantis. Every connected remote or pad is its own player with its own coloured cursor, so up to four people can point and click at once.

## Players

1. Pair the Wii Remote with the computer's Bluetooth (hold 1 + 2, or the red sync button), or sync it to a Mayflash DolphinBar (see below).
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

## Mayflash DolphinBar

Press the DolphinBar's MODE button until the mode you want is lit.

| Mode | What the site sees | Setup |
| --- | --- | --- |
| 4 (Wii Remote) | Up to four raw Wii Remotes over WebHID: sensor-bar pointer, extensions (Guitar, Nunchuk, Classic) and rumble per player | Settings → Controllers → Pair, once per remote (the browser lists one entry per DolphinBar slot). Empty slots stay on standby and join when a synced remote presses a button. A remote that goes quiet for four seconds leaves; its slot waits for the next one. |
| 3 (joysticks) | Four USB joysticks (`0079:1803`) through the Gamepad API | Works straight away with A/B, the D-pad hat and + / −. Home menu → **Teach a controller** maps A, B, Home and the pointer axes; DolphinBar pointer axes place each player's cursor directly. |
| 1–2 (mouse and keyboard) | The system mouse and keyboard | Nothing to set up; there is one shared cursor. |

Button 1 re-centres the pointer for that player only. Taught layouts are stored per controller name in the browser.

## Games

`window.IllicitControllers` exposes `list()`, `on(fn)` (button, input, connect, change, disconnect events with buttons, accelerometer, IR dots, battery and extension state including guitar frets and whammy), `claim()` (stops the site's default actions until the returned function is called; Home still opens the menu), `rumble(player, ms)`, `pair()` and `openMenu()`. Non-input events are also dispatched as `illicit-controller` on `window` and on same-origin arcade frames.

## Other sites (cod.city, gk.style, Atlantis)

The layer has no Omerta dependencies. Any site can load it from Omerta:

```html
<script src="https://omerta.chat/wiimote.js" data-pair-button defer></script>
```

`data-pair-button` adds a small floating Controllers button (pairs a Wii
Remote, then opens the controller menu), since those sites have no Omerta
Settings panel. Gamepads and a DolphinBar in mode 3 work without it. The page
must allow WebHID (`Permissions-Policy: hid=(self)` or no policy) for Wii
Remote pairing, and `gamepad` if it is embedded in another site's iframe.

## Checks

```sh
node --test support/wiimote.test.js
node support/wiimote-browser-check.cjs   # simulated remote, needs Playwright
```

The browser check uses a simulated remote; real-hardware orientation (pointer and tilt direction) still needs a hands-on pass. Settings has "Flip pointer vertically" if the pointer moves the wrong way.
