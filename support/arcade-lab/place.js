import { root, context, api, notice, balance } from "./app.js";
import { placeText, placeMeta } from "./place-i18n.js";
export async function mount() {
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "/arcade-assets/leaflet.css";
  document.head.append(css);
  await import("./leaflet.js");
  const L = window.L,
    SIZE = 3072000;
  document.body.classList.add("world-place");
  root.innerHTML = `<div id="worldMap" aria-label="World pixel map"></div>
    <div class="map-toolbar" role="toolbar" aria-label="Place tools"><div class="map-brand"><span aria-hidden="true">▦</span><strong>PLACE<small>WORLD CANVAS</small></strong></div>
    <div class="map-canvas-switch" id="mapCanvasSwitch" hidden><button id="mainCanvas" class="active" aria-pressed="true">Main</button><button id="adultCanvas" aria-pressed="false">18+</button></div>
    <label class="map-color" title="Brush color"><input id="pixelColor" type="color" value="#BE0039" aria-label="Brush color"></label><input id="pixelHex" value="#BE0039" maxlength="7" aria-label="Hex color">
    <button id="drawLock" aria-pressed="false" title="Brush mode for touch and mouse">Brush</button><button id="eraseTool" aria-pressed="false" title="Erase mode; right-click also erases">Erase</button><button id="inspectTool" aria-pressed="false" title="Inspect pixel">Inspect</button>
    <button id="placeConfirm" disabled>Paint <span aria-hidden="true"><img class="coin-img" src="https://images.guns.lol/721920c5c16b94fbe460e95f201414f587469750/lgrzgX.png" alt="" style="width:1.1em;height:1.1em;vertical-align:-0.2em;object-fit:contain" onerror="this.replaceWith('🪙')"></span> 0</button><button id="clearPaint">Clear</button>
    <details class="map-layers"><summary>Layers</summary><div><label>Pixels <input id="pixelOpacity" type="range" min="0" max="1" step="0.05" value="1"></label><label>Reference image <input id="overlayFile" type="file" accept="image/png,image/jpeg,image/webp"></label><label>Reference opacity <input id="overlayOpacity" type="range" min="0" max="1" step="0.05" value="0.5"></label><button id="removeOverlay">Remove reference</button><small>Local only. Aligned to the current map view.</small></div></details>
    <button id="placeRules" aria-haspopup="dialog">Rules &amp; Controls</button><button id="mapFullscreen" aria-label="Toggle full screen">⛶</button></div>
    <div class="map-location"><span class="map-credits"><a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a> · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></span><span id="placeSelection" class="map-live-status"></span><small id="placeStatus" class="map-live-status" role="status">Loading world…</small></div><aside id="pixelInspector" hidden aria-label="Pixel details"></aside>
    <dialog id="placeRulesDialog" class="place-rules" aria-labelledby="placeRulesTitle"><div class="place-rules-head"><div><small>THE SHARED CANVAS</small><h2 id="placeRulesTitle">Place Rules &amp; Controls</h2></div><button id="closePlaceRules" aria-label="Close rules">×</button></div>
    <div class="place-rules-body"><section><h3>How to play</h3><p>Click to paint. Each changed pixel, including an erase, costs one coin. Hold Space and drag to draw; release to place the drawing. Right-click to erase; middle-click samples a color. On touch, use Brush, Erase, and Inspect. Zoom in until the grid appears.</p></section>
    <section><h3>Keep the canvas open</h3><p>Make art, collaborate, and creatively paint over existing work. Do not target people, organize harassment, post hateful symbols or slurs, dox anyone, spam, use bots or extra accounts, or destroy art simply to disrupt others.</p></section>
    <section><h3>All-ages canvas</h3><p>Keep sexual content and graphic violence off the main map. Do not place illegal or exploitative content on either map.</p></section>
    <section id="adultCanvasRules"><h3>18+ canvas</h3><p>Verified adults may use the separate canvas for adult artwork. The no-hate, no-harassment, no-doxxing, and no-exploitation rules still apply. A fresh 18+ session is required to view or paint it.</p></section></div></dialog>`;
  const $ = (id) => document.getElementById(id),
    map = L.map("worldMap", {
      minZoom: 2,
      maxZoom: 21,
      worldCopyJump: false,
      maxBounds: [
        [-85.05112878, -180],
        [85.05112878, 180],
      ],
      maxBoundsViscosity: 1,
      attributionControl: false,
    }).setView([50.45, -104.62], 4);
  function translatePlace() {
    const t = key => placeText(context.locale, key);
    const [worldLabel, sharedLabel, noteStart, noteJoin, noteEnd, fullScreen, closeRules, brushColor, hexColor] = placeMeta(context.locale);
    root.querySelector(".map-brand small").textContent = worldLabel;
    root.querySelector(".place-rules-head small").textContent = sharedLabel;
    const rulesNote = root.querySelector(".place-rules-note");
    if (rulesNote) [...rulesNote.childNodes]
      .filter(node => node.nodeType === 3)
      .forEach((node, index) => { node.nodeValue = [noteStart, noteJoin, noteEnd][index]; });
    $("mapFullscreen").setAttribute("aria-label", fullScreen);
    $("closePlaceRules").setAttribute("aria-label", closeRules);
    root.querySelector(".map-color").title = brushColor;
    $("pixelColor").setAttribute("aria-label", brushColor);
    $("pixelHex").setAttribute("aria-label", hexColor);
    for (const [id, key] of [["drawLock", "brush"], ["eraseTool", "erase"], ["inspectTool", "inspect"]])
      $(id).title = t(key);
    for (const [id, key] of Object.entries({
      mainCanvas: "main", adultCanvas: "adult", drawLock: "brush",
      eraseTool: "erase", inspectTool: "inspect", clearPaint: "clear",
      removeOverlay: "removeReference", placeRules: "rules",
      placeRulesTitle: "rulesTitle"
    })) $(id).textContent = t(key);
    const layers = root.querySelector(".map-layers");
    layers.querySelector("summary").textContent = t("layers");
    for (const [label, key] of [...layers.querySelectorAll("label")].map((label, index) =>
      [label, ["pixels", "reference", "referenceOpacity"][index]])) {
      const node = [...label.childNodes].find(child => child.nodeType === 3);
      if (node) node.nodeValue = t(key) + " ";
    }
    layers.querySelector("small").textContent = t("localOnly");
    const sections = root.querySelectorAll(".place-rules-body section");
    const sectionKeys = [["how", "howBody"], ["keep", "keepBody"], ["boundaries", "boundaryBody"], ["adultRules", "adultBody"]];
    sections.forEach((section, index) => {
      const [heading, body] = sectionKeys[index];
      if (heading && section.querySelector("h3")) section.querySelector("h3").textContent = t(heading);
      if (body && section.querySelector("p")) section.querySelector("p").textContent = t(body);
    });
    document.documentElement.lang = context.locale;
  }
  translatePlace();
  let configured = false,
    pixels = [],
    draft = new Map(),
    pending = [],
    color = "#BE0039",
    busy = false,
    reading = false,
    generation = 0,
    version = 0,
    inspecting = 0,
    locked = false,
    tool = "paint",
    canvas = "main",
    canvases = ["main"],
    space = false,
    drawing = false,
    lastPoint = null,
    reference = null,
    referenceUrl = null,
    refresh;
  const key = () =>
    context.account ? `omerta-place-world-pending:${canvas}:${context.account}` : null;
  const point = (ll) => {
    const p = map.project(ll, 0);
    return {
      x: Math.max(0, Math.min(SIZE - 1, Math.floor((p.x / 256) * SIZE))),
      y: Math.max(0, Math.min(SIZE - 1, Math.floor((p.y / 256) * SIZE))),
    };
  };
  const latlng = (x, y) =>
    map.unproject(L.point((x / SIZE) * 256, (y / SIZE) * 256), 0);
  function persist(storage = key()) {
    if (storage)
      try {
        pending.length
          ? sessionStorage.setItem(storage, JSON.stringify(pending))
          : sessionStorage.removeItem(storage);
      } catch {}
  }
  function controls() {
    const count = pending.length || draft.size;
    $("placeConfirm").hidden = !count && !busy;
    $("clearPaint").hidden = !draft.size || busy;
    $("placeConfirm").disabled =
      !configured ||
      !context.token ||
      busy ||
      !count ||
      ($("pixelHex").hasAttribute("aria-invalid") && tool !== "erase");
    $("placeConfirm").innerHTML = `${placeText(context.locale, busy ? "painting" : pending.length ? "retry" : "paint")} <span aria-hidden="true"><img class="coin-img" src="https://images.guns.lol/721920c5c16b94fbe460e95f201414f587469750/lgrzgX.png" alt="" style="width:1.1em;height:1.1em;vertical-align:-0.2em;object-fit:contain" onerror="this.replaceWith('🪙')"></span> ${count}`;
    $("placeConfirm").setAttribute("aria-label", `${busy ? "Painting" : pending.length ? "Retry painting" : "Paint"} ${count} pixel${count === 1 ? "" : "s"} for ${count} coin${count === 1 ? "" : "s"}`);
    $("clearPaint").disabled = busy || !!pending.length;
    $("pixelColor").disabled = $("pixelHex").disabled =
      busy || !!pending.length;
    $("drawLock").setAttribute("aria-pressed", String(locked));
    $("eraseTool").setAttribute("aria-pressed", String(tool === "erase"));
    $("inspectTool").setAttribute("aria-pressed", String(tool === "inspect"));
    $("mainCanvas").setAttribute("aria-pressed", String(canvas === "main"));
    $("adultCanvas").setAttribute("aria-pressed", String(canvas === "adult"));
    $("mainCanvas").classList.toggle("active", canvas === "main");
    $("adultCanvas").classList.toggle("active", canvas === "adult");
    $("placeSelection").textContent = count
      ? `${count} pixels · ${pending.length ? "Unconfirmed receipts saved" : "Preview only; coins spent on Paint"}`
      : map.getZoom() < 15
        ? "Zoom in to paint."
        : `${canvas === "adult" ? "18+ · " : ""}Click to paint · Hold Space to draw`;
    if (locked || space) map.dragging.disable();
    else map.dragging.enable();
    map.getContainer().classList.toggle("is-drawing", locked || space);
    map.getContainer().classList.toggle("is-erasing", tool === "erase");
  }
  // GridLayer owns both tile transforms and zoom animation. Unlike a viewport
  // canvas, these pixels share exactly the basemap's coordinate transform.
  const PixelLayer = L.GridLayer.extend({
    createTile(coords) {
      const canvas = document.createElement("canvas"),
        dpr = Math.min(2, devicePixelRatio || 1),
        side = 256;
      canvas.width = canvas.height = side * dpr;
      canvas.style.imageRendering = "pixelated";
      const ctx = canvas.getContext("2d");
      ctx.scale(dpr, dpr);
      const scale = (256 * Math.pow(2, coords.z)) / SIZE,
        ox = coords.x * side,
        oy = coords.y * side;
      const paint = (p, preview = false) => {
        const x = p.x * scale - ox,
          y = p.y * scale - oy;
        if (x + scale < 0 || y + scale < 0 || x > side || y > side) return;
        if (p.color === "transparent") {
          if (!preview) return;
          ctx.fillStyle = "#ffffff88";
          ctx.fillRect(x, y, scale, scale);
          ctx.strokeStyle = "#e56c64";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + scale, y + scale);
          ctx.moveTo(x + scale, y);
          ctx.lineTo(x, y + scale);
          ctx.stroke();
        } else {
          ctx.globalAlpha = preview ? 0.65 : 1;
          ctx.fillStyle = p.color;
          ctx.fillRect(x, y, scale, scale);
          ctx.globalAlpha = 1;
        }
        if (preview) {
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 1;
          ctx.strokeRect(x, y, scale, scale);
        }
      };
      pixels.forEach((p) => paint(p));
      [...draft.values(), ...pending].forEach((p) => paint(p, true));
      // Keep the board legible as soon as the canvas is interactive.  At z15
      // one world pixel is already a few CSS pixels wide, so waiting until z18
      // made the grid appear to be missing on normal laptop viewports.
      if (coords.z >= 15) {
        ctx.strokeStyle = "#0002";
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        for (let x = Math.ceil(ox / scale) * scale - ox; x < side; x += scale) {
          ctx.moveTo(x, 0);
          ctx.lineTo(x, side);
        }
        for (let y = Math.ceil(oy / scale) * scale - oy; y < side; y += scale) {
          ctx.moveTo(0, y);
          ctx.lineTo(side, y);
        }
        ctx.stroke();
      }
      return canvas;
    },
  });
  const layer = new PixelLayer({
    tileSize: 256,
    noWrap: true,
    keepBuffer: 1,
    // Let Leaflet transform and refresh the pixel tiles during a zoom.  A
    // frozen tile here makes pixels pop into place after the map settles.
    updateWhenZooming: true,
  }).addTo(map);
  // The basemap is added after this layer, so explicitly keep pixels/grid on
  // top of it.  Without this, the OSM tiles cover the transparent pixel tile.
  layer.setZIndex(500);
  function redraw() {
    layer.redraw();
    controls();
  }
  async function read() {
    if (reading || !configured || !context.active || document.hidden) return;
    const turn = version,
      nw = point(map.getBounds().getNorthWest()),
      se = point(map.getBounds().getSouthEast());
    if (se.x - nw.x > 8192 || se.y - nw.y > 8192) {
      pixels = [];
      layer.redraw();
      $("placeStatus").textContent = "World overview · Zoom in for pixels";
      return;
    }
    reading = true;
    try {
      const data = await api(
        `/api/place/world?canvas=${canvas}&x0=${nw.x}&y0=${nw.y}&x1=${se.x}&y1=${se.y}`,
      );
      if (turn !== version) return;
      pixels = Array.isArray(data.pixels) ? data.pixels : [];
      layer.redraw();
      $("placeStatus").textContent =
        (data.truncated ? "Dense area · Zoom in" : "Live canvas") +
        (context.token ? "" : " · Sign in to paint");
    } catch (e) {
      if (canvas === "adult" && (e.status === 401 || e.status === 403)) {
        canvas = "main";
        version++;
        pixels = [];
        layer.redraw();
        sync();
        notice("18+ session ended. Returned to Main.");
      } else {
        if (canvas === "adult") { pixels = []; layer.redraw(); }
        $("placeStatus").textContent = e.message;
      }
    } finally {
      reading = false;
      if (turn !== version) read();
    }
  }
  function choose(value) {
    if (busy || pending.length) return;
    value = value.toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(value)) {
      $("pixelHex").setAttribute("aria-invalid", "true");
      controls();
      return;
    }
    $("pixelHex").removeAttribute("aria-invalid");
    color = value;
    $("pixelColor").value = $("pixelHex").value = value;
  }
  $("pixelColor").oninput = (e) => choose(e.target.value);
  $("pixelHex").oninput = (e) => choose(e.target.value);
  function stage(p, paintColor = tool === "erase" ? "transparent" : color) {
    if (busy || pending.length || map.getZoom() < 15) return false;
    const id = p.x + ":" + p.y;
    if (
      pixels.some(
        (v) => Number(v.x) === p.x && Number(v.y) === p.y && v.color === paintColor,
      )
      || (paintColor === "transparent" && !pixels.some(v => Number(v.x) === p.x && Number(v.y) === p.y))
    ) {
      draft.delete(id);
      return false;
    }
    draft.set(id, { ...p, color: paintColor });
    return true;
  }
  async function sample(p) {
    const local = draft.get(p.x + ":" + p.y)
      || pending.find(v => v.x === p.x && v.y === p.y)
      || pixels.find(v => Number(v.x) === p.x && Number(v.y) === p.y);
    let sampled = local?.color;
    if (!sampled) {
      try { sampled = (await api(`/api/place/world/pixel?canvas=${canvas}&x=${p.x}&y=${p.y}`)).pixel?.color; }
      catch (e) { notice(e.message); return; }
    }
    if (!sampled || sampled === "transparent") return notice("That pixel has no color to sample.");
    choose(sampled);
    tool = "paint";
    controls();
    notice(`Sampled ${sampled}.`);
  }
  async function inspect(p) {
    const turn = ++inspecting,
      el = $("pixelInspector");
    el.hidden = false;
    el.textContent = "Loading pixel…";
    try {
      const data = await api(`/api/place/world/pixel?canvas=${canvas}&x=${p.x}&y=${p.y}`);
      if (turn !== inspecting) return;
      el.replaceChildren();
      const close = document.createElement("button");
      close.textContent = "×";
      close.setAttribute("aria-label", "Close pixel details");
      close.onclick = () => {
        inspecting++;
        el.hidden = true;
      };
      el.append(close);
      const title = document.createElement("strong");
      title.textContent = data.pixel ? data.pixel.color : "Unpainted pixel";
      el.append(title);
      if (!data.pixel) return;
      const when = document.createElement("small");
      when.textContent = new Date(data.pixel.updated_at).toLocaleString();
      el.append(when);
      const a = data.artist;
      if (!a) {
        const label = document.createElement("p");
        label.textContent = "Private or unavailable artist";
        el.append(label);
        return;
      }
      const profile = document.createElement("a");
      profile.href = "/?id=" + encodeURIComponent(a.uid);
      profile.target = "_blank";
      profile.rel = "noopener";
      profile.className = "pixel-artist";
      if (/^https:\/\//.test(a.avatar || "")) {
        const img = document.createElement("img");
        img.src = a.avatar;
        img.alt = "";
        img.referrerPolicy = "no-referrer";
        profile.append(img);
      }
      const name = document.createElement("strong");
      name.textContent = a.name || "Artist";
      if (/^#[0-9a-f]{6}$/i.test(a.color)) name.style.color = a.color;
      // Font values are server allowlisted and never interpreted as markup.
      if (a.font) name.style.fontFamily = a.font;
      profile.append(name);
      el.append(profile);
      if (a.stats) {
        const stats = document.createElement("p");
        stats.textContent = `${a.stats.placements.toLocaleString()} placements · Most-used color ${a.stats.favoriteColor || "—"}`;
        el.append(stats);
      }
      for (const connection of a.connections || []) {
        const url = connection.profile_url || connection.url;
        if (!/^https:\/\//.test(url || "")) continue;
        const link = document.createElement("a");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = connection.provider;
        el.append(link);
      }
    } catch (e) {
      if (turn === inspecting) el.textContent = e.message;
    }
  }
  map.on("click", (e) => {
    if (locked || space || busy || pending.length) return;
    if (map.getZoom() < 15) {
      map.setView(e.latlng, 15);
      return;
    }
    const p = point(e.latlng);
    if (tool === "inspect") return inspect(p);
    if (stage(p)) {
      redraw();
      submit();
    }
  });
  map.on("contextmenu", (e) => {
    e.originalEvent?.preventDefault();
    if (map.getZoom() < 15 || busy || pending.length) return;
    if (stage(point(e.latlng), "transparent")) {
      redraw();
      submit();
    }
  });
  const container = map.getContainer();
  container.addEventListener("pointerdown", (e) => {
    if (e.button !== 1 || e.target.closest(".leaflet-control") || map.getZoom() < 15) return;
    e.preventDefault();
    e.stopPropagation();
    sample(point(map.mouseEventToLatLng(e)));
  }, true);
  container.addEventListener("auxclick", (e) => { if (e.button === 1) e.preventDefault(); }, true);
  container.addEventListener(
    "pointerdown",
    (e) => {
      if (
        !(locked || space) ||
        e.button !== 0 ||
        e.target.closest(".leaflet-control") ||
        map.getZoom() < 15
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      drawing = true;
      lastPoint = point(map.mouseEventToLatLng(e));
      stage(lastPoint);
      container.setPointerCapture(e.pointerId);
      redraw();
    },
    true,
  );
  container.addEventListener(
    "pointermove",
    (e) => {
      if (!drawing) return;
      e.preventDefault();
      e.stopPropagation();
      const p = point(map.mouseEventToLatLng(e)),
        steps = Math.max(
          Math.abs(p.x - lastPoint.x),
          Math.abs(p.y - lastPoint.y),
        );
      for (let i = 1; i <= Math.min(steps, 4096); i++)
        stage({
          x: Math.round(lastPoint.x + ((p.x - lastPoint.x) * i) / steps),
          y: Math.round(lastPoint.y + ((p.y - lastPoint.y) * i) / steps),
        });
      lastPoint = p;
      redraw();
    },
    true,
  );
  for (const event of ["pointerup", "pointercancel"])
    container.addEventListener(
      event,
      (e) => {
        if (!drawing) return;
        e.preventDefault();
        e.stopPropagation();
        drawing = false;
        lastPoint = null;
        if (event === "pointerup" && draft.size) submit();
      },
      true,
    );
  window.addEventListener("keydown", (e) => {
    if (
      e.code !== "Space" ||
      /INPUT|TEXTAREA|SELECT|BUTTON/.test(e.target.tagName)
    )
      return;
    e.preventDefault();
    space = true;
    controls();
  });
  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      space = false;
      drawing = false;
      controls();
    }
  });
  window.addEventListener("blur", () => {
    space = false;
    drawing = false;
    controls();
  });
  $("drawLock").onclick = () => {
    locked = !locked;
    if (locked && tool === "inspect") tool = "paint";
    controls();
  };
  $("eraseTool").onclick = () => {
    tool = tool === "erase" ? "paint" : "erase";
    controls();
  };
  $("inspectTool").onclick = () => {
    tool = tool === "inspect" ? "paint" : "inspect";
    locked = false;
    controls();
  };
  $("clearPaint").onclick = () => {
    draft.clear();
    redraw();
  };
  async function switchCanvas(next) {
    if (next === canvas || busy || !canvases.includes(next)) return;
    if (next === "adult") {
      try { await api("/api/place/world/pixel?canvas=adult&x=0&y=0"); }
      catch (e) { notice(e.status === 401 || e.status === 403 ? "Verify 18+ access in account settings, then start a fresh adult session." : e.message); return; }
    }
    persist();
    canvas = next;
    version++;
    pixels = [];
    inspecting++;
    $("pixelInspector").hidden = true;
    $("placeStatus").textContent = `Loading ${canvas === "adult" ? "18+" : "Main"} canvas…`;
    sync();
    read();
  }
  $("mainCanvas").onclick = () => switchCanvas("main");
  $("adultCanvas").onclick = () => switchCanvas("adult");
  const rules = $("placeRulesDialog");
  $("placeRules").onclick = () => rules.showModal();
  $("closePlaceRules").onclick = () => rules.close();
  rules.addEventListener("click", e => { if (e.target === rules) rules.close(); });
  $("placeConfirm").onclick = submit;
  // Confirmed pixels flash on the map: a ring in the painted color, plus a
  // short spark burst for the whole batch, so a paid stroke feels landed.
  function sparkle(confirmed) {
    const FX = window.ArcadeFX;
    if (!FX || !confirmed.length || FX.reduced()) return;
    const box = map.getContainer().getBoundingClientRect(),
      seen = [];
    for (const p of confirmed.slice(0, 24)) {
      const at = map.latLngToContainerPoint(latlng(p.x + 0.5, p.y + 0.5)),
        point = { x: box.left + at.x, y: box.top + at.y };
      if (point.x < box.left || point.y < box.top || point.x > box.right || point.y > box.bottom) continue;
      seen.push(point);
      FX.ring(point, { radius: 22, width: 3, color: p.color === "transparent" ? "#ffffff" : p.color, life: 0.5 });
    }
    if (!seen.length) return;
    const mid = {
      x: seen.reduce((s, v) => s + v.x, 0) / seen.length,
      y: seen.reduce((s, v) => s + v.y, 0) / seen.length,
    };
    const colors = [...new Set(confirmed.map((p) => p.color).filter((c) => c !== "transparent"))].slice(0, 6);
    FX.burst(mid, { kind: "spark", count: Math.min(40, 10 + seen.length * 2), speed: 260, colors: colors.length ? colors : undefined });
    FX.haptic(10);
  }
  async function submit() {
    if ($("placeConfirm").disabled) return;
    const turn = generation,
      storage = key();
    if (!pending.length) {
      pending = [...draft.values()].map((p) => ({
        ...p,
        receipt: crypto.randomUUID(),
      }));
      draft.clear();
      persist(storage);
    }
    busy = true;
    controls();
    try {
      // One drawing session can be any size; each database transaction stays bounded.
      while (pending.length) {
        const batch = pending.slice(0, 64);
        const result = await api("/api/place/world/batch", { canvas, pixels: batch });
        if (turn !== generation) return;
        let failed = false;
        const confirmed = [];
        for (const item of result.results || []) {
          const p = pending.find((v) => v.receipt === item.receipt);
          if (item.ok) {
            if (p) {
              pixels = pixels.filter(
                (v) => Number(v.x) !== p.x || Number(v.y) !== p.y,
              );
              if (p.color !== "transparent") pixels.push(p);
              pending = pending.filter((v) => v !== p);
              confirmed.push(p);
            }
          } else {
            failed = true;
            notice(item.error);
            if (p && [400, 403, 409].includes(item.status)) {
              draft.set(p.x + ":" + p.y, p);
              pending = pending.filter((v) => v !== p);
            }
          }
        }
        persist(storage);
        sparkle(confirmed);
        balance(result.new_balance);
        controls();
        if (failed || !result.results?.length || result.results.length < batch.length) break;
      }
      if (!pending.length && !draft.size) notice("Paint confirmed.");
      await read();
    } catch (e) {
      if (turn === generation) notice(e.message);
    } finally {
      busy = false;
      redraw();
    }
  }
  $("pixelOpacity").oninput = (e) => layer.setOpacity(Number(e.target.value));
  $("overlayOpacity").oninput = (e) =>
    reference?.setOpacity(Number(e.target.value));
  $("removeOverlay").onclick = () => {
    if (reference) map.removeLayer(reference);
    reference = null;
    if (referenceUrl) URL.revokeObjectURL(referenceUrl);
    referenceUrl = null;
    $("overlayFile").value = "";
  };
  $("overlayFile").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (
      !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
      file.size > 5 * 1024 * 1024
    ) {
      notice("Choose a PNG, JPEG or WebP under 5 MB.");
      return;
    }
    $("removeOverlay").click();
    referenceUrl = URL.createObjectURL(file);
    reference = L.imageOverlay(referenceUrl, map.getBounds(), {
      opacity: Number($("overlayOpacity").value),
      interactive: false,
    }).addTo(map);
  };
  $("mapFullscreen").onclick = async () => {
    try {
      document.fullscreenElement
        ? await document.exitFullscreen()
        : await document.documentElement.requestFullscreen();
    } catch {
      notice("Use the window maximize control.");
    }
  };
  map.on("movestart", () => version++);
  map.on("moveend zoomend", () => {
    controls();
    clearTimeout(refresh);
    refresh = setTimeout(read, 150);
  });
  new ResizeObserver(() => map.invalidateSize()).observe(root);
  function sync() {
    generation++;
    draft.clear();
    pending = [];
    try {
      let saved = JSON.parse(sessionStorage.getItem(key()) || "[]");
      if (!Array.isArray(saved)) saved = [saved];
      pending = saved
        .filter(
          (p) =>
            p &&
            Number.isInteger(p.x) && p.x >= 0 && p.x < SIZE &&
            Number.isInteger(p.y) && p.y >= 0 && p.y < SIZE &&
            (/^#[0-9a-f]{6}$/i.test(p.color) || p.color === "transparent") &&
            /^[0-9a-f-]{36}$/i.test(p.receipt),
        );
    } catch {}
    redraw();
  }
  let oldToken = context.token;
  window.addEventListener("arcadecontext", () => {
    translatePlace();
    controls();
    if (oldToken !== context.token) {
      oldToken = context.token;
      if (canvas === "adult") {
        canvas = "main";
        version++;
        pixels = [];
        layer.redraw();
        inspecting++;
        $("pixelInspector").hidden = true;
      }
      sync();
    }
    if (!context.active) {
      space = false;
      drawing = false;
      if (canvas === "adult") { pixels = []; layer.redraw(); }
      controls();
    } else {
      map.invalidateSize();
      read();
    }
  });
  setInterval(read, 4000);
  sync();
  try {
    const config = await api("/api/place/world/config");
    if (
      config.size !== SIZE ||
      config.price !== 1 ||
      !/^https:\/\//.test(config.tileUrl)
    )
      throw new Error("Map configuration changed. Reload before painting.");
    if (config.attribution) {
      const credits = document.querySelector('.map-credits');
      if (credits) credits.innerHTML = config.attribution;
    }
    const base = L.tileLayer(config.tileUrl, {
      maxNativeZoom: 19,
      maxZoom: 21,
      noWrap: true,
      attribution: config.attribution || '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
    }).addTo(map);
    base.setZIndex(100);
    layer.setZIndex(500);
    canvases = Array.isArray(config.canvases) ? config.canvases.filter(c => c === "main" || c === "adult") : ["main"];
    if (canvases.includes("adult")) $("mapCanvasSwitch").hidden = false;
    else $("adultCanvasRules").hidden = true;
    configured = true;
    controls();
    read();
    try {
      if (!sessionStorage.getItem("place-rules-seen")) {
        sessionStorage.setItem("place-rules-seen", "1");
        rules.showModal();
      }
    } catch {}
  } catch (e) {
    notice(e.message);
  }
}
