import { root, context, api, notice, balance } from "./app.js";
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
    <div class="map-toolbar"><strong>Place</strong><input id="pixelColor" type="color" value="#BE0039" aria-label="Pixel color"><input id="pixelHex" value="#BE0039" maxlength="7" aria-label="Hex color">
    <button id="drawLock" aria-pressed="false">Draw</button><button id="placeConfirm" disabled>Paint · 0 coins</button><button id="clearPaint">Clear</button>
    <details class="map-layers"><summary>Layers</summary><div><label>Pixels <input id="pixelOpacity" type="range" min="0" max="1" step="0.05" value="1"></label><label>Reference image <input id="overlayFile" type="file" accept="image/png,image/jpeg,image/webp"></label><label>Reference opacity <input id="overlayOpacity" type="range" min="0" max="1" step="0.05" value="0.5"></label><button id="removeOverlay">Remove reference</button><small>Local only. Aligned to the current map view.</small></div></details><button id="mapFullscreen" aria-label="Toggle full screen">⛶</button></div>
    <div class="map-location"><span id="placeSelection">Zoom in to paint.</span><small id="placeStatus" role="status">Loading world…</small></div><aside id="pixelInspector" hidden aria-label="Pixel details"></aside>`;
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
    }).setView([50.45, -104.62], 4);
  map.attributionControl.setPrefix(
    '<a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a>',
  );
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
    space = false,
    drawing = false,
    lastPoint = null,
    reference = null,
    referenceUrl = null,
    refresh;
  const key = () =>
    context.account ? "omerta-place-world-pending:" + context.account : null;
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
    $("placeConfirm").disabled =
      !configured ||
      !context.token ||
      busy ||
      !count ||
      $("pixelHex").hasAttribute("aria-invalid");
    $("placeConfirm").textContent = busy
      ? "Painting…"
      : `${pending.length ? "Retry" : "Paint"} · ${count} coin${count === 1 ? "" : "s"}`;
    $("clearPaint").disabled = busy || !!pending.length;
    $("pixelColor").disabled = $("pixelHex").disabled =
      busy || !!pending.length;
    $("drawLock").setAttribute("aria-pressed", String(locked));
    $("placeSelection").textContent = count
      ? `${count}/64 pixels · ${pending.length ? "Unconfirmed receipts saved" : "Preview only; coins spent on Paint"}`
      : map.getZoom() < 15
        ? "Zoom in to paint."
        : "Click to inspect · Hold Space and drag to draw";
    if (locked || space) map.dragging.disable();
    else map.dragging.enable();
    map.getContainer().classList.toggle("is-drawing", locked || space);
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
        ctx.globalAlpha = preview ? 0.65 : 1;
        ctx.fillStyle = p.color;
        ctx.fillRect(x, y, scale, scale);
        ctx.globalAlpha = 1;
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
        `/api/place/world?x0=${nw.x}&y0=${nw.y}&x1=${se.x}&y1=${se.y}`,
      );
      if (turn !== version) return;
      pixels = Array.isArray(data.pixels) ? data.pixels : [];
      layer.redraw();
      $("placeStatus").textContent =
        (data.truncated ? "Dense area · Zoom in" : "Live canvas") +
        (context.token ? "" : " · Sign in to paint");
    } catch (e) {
      $("placeStatus").textContent = e.message;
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
  function stage(p) {
    if (busy || pending.length || map.getZoom() < 15) return;
    const id = p.x + ":" + p.y;
    if (draft.size >= 64 && !draft.has(id)) return;
    if (
      pixels.some(
        (v) => Number(v.x) === p.x && Number(v.y) === p.y && v.color === color,
      )
    ) {
      draft.delete(id);
      return;
    }
    draft.set(id, { ...p, color });
  }
  async function inspect(p) {
    const turn = ++inspecting,
      el = $("pixelInspector");
    el.hidden = false;
    el.textContent = "Loading pixel…";
    try {
      const data = await api(`/api/place/world/pixel?x=${p.x}&y=${p.y}`);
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
    stage(p);
    redraw();
    inspect(p);
  });
  const container = map.getContainer();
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
    controls();
  };
  $("clearPaint").onclick = () => {
    draft.clear();
    redraw();
  };
  $("placeConfirm").onclick = async () => {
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
      const result = await api("/api/place/world/batch", { pixels: pending });
      if (turn !== generation) return;
      for (const item of result.results) {
        if (item.ok) {
          const p = pending.find((p) => p.receipt === item.receipt);
          if (p) {
            pixels = pixels.filter(
              (v) => Number(v.x) !== p.x || Number(v.y) !== p.y,
            );
            pixels.push(p);
          }
          pending = pending.filter((p) => p.receipt !== item.receipt);
        } else {
          notice(item.error);
          if ([400, 403, 409].includes(item.status)) {
            const p = pending.find((p) => p.receipt === item.receipt);
            if (p) {
              draft.set(p.x + ":" + p.y, p);
              pending = pending.filter((v) => v !== p);
            }
          }
        }
      }
      persist(storage);
      balance(result.new_balance);
      if (!pending.length && !draft.size) notice("Paint confirmed.");
      await read();
    } catch (e) {
      if (turn === generation) notice(e.message);
    } finally {
      busy = false;
      redraw();
    }
  };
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
            Number.isInteger(p.x) &&
            Number.isInteger(p.y) &&
            /^#[0-9a-f]{6}$/i.test(p.color) &&
            /^[0-9a-f-]{36}$/i.test(p.receipt),
        )
        .slice(0, 64);
    } catch {}
    redraw();
  }
  let oldToken = context.token;
  window.addEventListener("arcadecontext", () => {
    if (oldToken !== context.token) {
      oldToken = context.token;
      sync();
    }
    if (!context.active) {
      space = false;
      drawing = false;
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
    const base = L.tileLayer(config.tileUrl, {
      maxNativeZoom: 19,
      maxZoom: 21,
      noWrap: true,
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
    }).addTo(map);
    base.setZIndex(100);
    layer.setZIndex(500);
    configured = true;
    controls();
    read();
  } catch (e) {
    notice(e.message);
  }
}
