import { root, context, api, notice, balance } from "./app.js";
export async function mount() {
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "/arcade-assets/leaflet.css";
  document.head.append(css);
  await import("./leaflet.js");
  const L = window.L;
  document.body.classList.add("world-place");
  root.innerHTML =
    '<div id="worldMap" aria-label="World pixel map"></div><div class="map-toolbar"><strong>Place</strong><label class="sr-only" for="pixelColor">Pixel color</label><input id="pixelColor" type="color" value="#BE0039"><label class="sr-only" for="pixelHex">Hex color</label><input id="pixelHex" value="#BE0039" maxlength="7" spellcheck="false" aria-label="Hex color"><button id="placeConfirm" disabled>Place · 1 coin</button><button id="mapFullscreen" aria-label="Toggle full screen">⛶</button></div><div class="map-location"><span id="placeSelection">Zoom in and choose a pixel.</span><small id="placeStatus" role="status">Loading world…</small><label>Go to region <input id="regionX" type="number" min="0" max="2047" value="1024" aria-label="Region X"><input id="regionY" type="number" min="0" max="2047" value="1024" aria-label="Region Y"></label><button id="goRegion">Go</button></div>';
  const map = L.map("worldMap", {
    minZoom: 2,
    maxZoom: 21,
    zoomControl: true,
    worldCopyJump: false,
    maxBounds: [
      [-85.05112878, -180],
      [85.05112878, 180],
    ],
    maxBoundsViscosity: 1,
  }).setView([50.45, -104.62], 4);
  const SIZE = 3072000,
    REGION = 1500,
    colorInput = document.getElementById("pixelColor"),
    hex = document.getElementById("pixelHex"),
    confirm = document.getElementById("placeConfirm"),
    status = document.getElementById("placeStatus");
  let configured = false,
    pixels = [],
    selected = null,
    pending = null,
    color = "#BE0039",
    busy = false,
    reading = false,
    generation = 0,
    viewportVersion = 0,
    refreshTimer;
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
  function persist(k = key()) {
    if (!k) return;
    try {
      if (pending) sessionStorage.setItem(k, JSON.stringify(pending));
      else sessionStorage.removeItem(k);
    } catch {}
  }
  function controls() {
    confirm.disabled =
      hex.hasAttribute("aria-invalid") ||
      !configured ||
      !context.token ||
      busy ||
      (!pending && (!selected || map.getZoom() < 15));
    confirm.textContent = busy
      ? "Placing…"
      : pending
        ? "Retry · 1 coin"
        : "Place · 1 coin";
    colorInput.disabled = hex.disabled = !!pending || busy;
    const p = pending || selected;
    document.getElementById("placeSelection").textContent = p
      ? "Region " +
        Math.floor(p.x / REGION) +
        ", " +
        Math.floor(p.y / REGION) +
        " · Pixel " +
        (p.x % REGION) +
        ", " +
        (p.y % REGION) +
        (pending ? " · Unconfirmed receipt" : "")
      : map.getZoom() < 15
        ? "Zoom to level 15+ to paint."
        : "Choose a pixel. Selection is free.";
  }
  const PixelLayer = L.Layer.extend({
    onAdd(m) {
      this._map = m;
      this.canvas = L.DomUtil.create("canvas", "world-pixels");
      m.getPane("overlayPane").append(this.canvas);
      m.on("move zoom resize", this.draw, this);
      this.draw();
    },
    onRemove(m) {
      m.off("move zoom resize", this.draw, this);
      this.canvas.remove();
    },
    draw() {
      if (!this._map) return;
      const size = map.getSize(),
        dpr = Math.min(2, devicePixelRatio || 1),
        canvas = this.canvas;
      canvas.width = size.x * dpr;
      canvas.height = size.y * dpr;
      canvas.style.width = size.x + "px";
      canvas.style.height = size.y + "px";
      L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
      const ctx = canvas.getContext("2d");
      ctx.scale(dpr, dpr);
      const scale = (256 * Math.pow(2, map.getZoom())) / SIZE;
      for (const p of pixels) {
        const c = map.latLngToContainerPoint(latlng(p.x, p.y));
        ctx.fillStyle = p.color;
        ctx.fillRect(c.x, c.y, Math.max(1, scale), Math.max(1, scale));
      }
      const nw = point(map.getBounds().getNorthWest()),
        se = point(map.getBounds().getSouthEast());
      if (map.getZoom() >= 11) {
        ctx.strokeStyle = "#43162655";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = Math.ceil(nw.x / REGION) * REGION; x < se.x; x += REGION) {
          const p = map.latLngToContainerPoint(latlng(x, nw.y));
          ctx.moveTo(p.x, 0);
          ctx.lineTo(p.x, size.y);
        }
        for (let y = Math.ceil(nw.y / REGION) * REGION; y < se.y; y += REGION) {
          const p = map.latLngToContainerPoint(latlng(nw.x, y));
          ctx.moveTo(0, p.y);
          ctx.lineTo(size.x, p.y);
        }
        ctx.stroke();
      }
      if (map.getZoom() >= 18) {
        ctx.strokeStyle = "#0002";
        ctx.beginPath();
        const start = map.latLngToContainerPoint(latlng(nw.x, nw.y));
        for (let x = start.x; x < size.x; x += scale) {
          ctx.moveTo(x, 0);
          ctx.lineTo(x, size.y);
        }
        for (let y = start.y; y < size.y; y += scale) {
          ctx.moveTo(0, y);
          ctx.lineTo(size.x, y);
        }
        ctx.stroke();
      }
      const pick = pending || selected;
      if (pick) {
        const p = map.latLngToContainerPoint(latlng(pick.x, pick.y));
        ctx.fillStyle = (pending?.color || color) + "99";
        ctx.fillRect(p.x, p.y, scale, scale);
        ctx.strokeStyle = "#000";
        ctx.lineWidth = 3;
        ctx.strokeRect(p.x, p.y, scale, scale);
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 1;
        ctx.strokeRect(p.x, p.y, scale, scale);
      }
    },
  });
  const layer = new PixelLayer().addTo(map);
  async function read() {
    if (reading || !configured || !context.active || document.hidden) return;
    const version = viewportVersion,
      bounds = map.getBounds(),
      nw = point(bounds.getNorthWest()),
      se = point(bounds.getSouthEast());
    if (se.x - nw.x > 8192 || se.y - nw.y > 8192) {
      pixels = [];
      layer.draw();
      status.textContent = "World overview · Zoom in to see painted pixels.";
      return;
    }
    reading = true;
    try {
      const data = await api(
        "/api/place/world?x0=" +
          nw.x +
          "&y0=" +
          nw.y +
          "&x1=" +
          se.x +
          "&y1=" +
          se.y,
      );
      if (version !== viewportVersion) return;
      pixels = data.pixels;
      status.textContent =
        (data.truncated
          ? "Dense region · Zoom in for all pixels."
          : "Live pixels · Updated " + new Date().toLocaleTimeString()) +
        (context.token ? "" : " · Sign in to paint");
      layer.draw();
    } catch (e) {
      status.textContent = e.message;
    } finally {
      reading = false;
    }
  }
  function sync() {
    generation++;
    pending = null;
    selected = null;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key()) || "null");
      if (
        saved &&
        /^[0-9a-f-]{36}$/i.test(saved.receipt) &&
        Number.isInteger(saved.x) &&
        Number.isInteger(saved.y)
      )
        pending = saved;
    } catch {}
    controls();
    layer.draw();
  }
  function choose(value) {
    if (pending || busy) return;
    value = value.toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(value)) {
      hex.setAttribute("aria-invalid", "true");
      controls();
      return;
    }
    hex.removeAttribute("aria-invalid");
    color = value;
    colorInput.value = value;
    hex.value = value;
    controls();
    layer.draw();
  }
  colorInput.oninput = (e) => choose(e.target.value);
  hex.onchange = (e) => choose(e.target.value);
  map.on("click", (event) => {
    if (pending || busy) return;
    if (map.getZoom() < 15) {
      map.setView(event.latlng, 15);
      return;
    }
    selected = point(event.latlng);
    controls();
    layer.draw();
  });
  map.on("movestart", () => {
    viewportVersion++;
  });
  map.on("moveend zoomend", () => {
    controls();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(read, 180);
  });
  confirm.onclick = async () => {
    if (confirm.disabled) return;
    const turn = generation,
      storageKey = key();
    if (!pending) {
      pending = { ...selected, color, receipt: crypto.randomUUID() };
      persist();
    }
    busy = true;
    controls();
    try {
      const result = await api("/api/place/world/pixel", pending);
      if (turn !== generation) return;
      pending = null;
      persist(storageKey);
      balance(result.new_balance);
      notice(
        result.replayed
          ? "Placement confirmed. No second charge."
          : "Pixel placed · 1 coin.",
      );
      await read();
    } catch (e) {
      if (turn !== generation) return;
      if ([400, 403, 409].includes(e.status)) {
        pending = null;
        persist(storageKey);
      }
      notice(e.message);
    } finally {
      busy = false;
      controls();
      layer.draw();
    }
  };
  document.getElementById("goRegion").onclick = () => {
    const x = Number(document.getElementById("regionX").value),
      y = Number(document.getElementById("regionY").value);
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      y < 0 ||
      x > 2047 ||
      y > 2047
    )
      return;
    map.setView(latlng((x + 0.5) * REGION, (y + 0.5) * REGION), 15);
  };
  document.getElementById("mapFullscreen").onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      notice("Use the Omerta maximize control to enlarge this map.");
    }
  };
  new ResizeObserver(() => map.invalidateSize()).observe(root);
  let oldToken = context.token;
  window.addEventListener("arcadecontext", () => {
    if (context.token !== oldToken) {
      oldToken = context.token;
      sync();
    }
    if (context.active) {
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
      config.regionSize !== REGION ||
      config.price !== 1
    )
      throw new Error("Map configuration changed. Reload before painting.");
    configured = true;
    const url = config.tileUrl;
    if (!/^https:\/\//.test(url)) throw new Error("Invalid map provider.");
    L.tileLayer(url, {
      maxNativeZoom: 19,
      maxZoom: 21,
      noWrap: true,
      keepBuffer: 0,
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    })
      .addTo(map)
      .on("tileerror", () => {
        status.textContent = "Map tiles are unavailable. Try again shortly.";
      });
    controls();
    read();
  } catch (e) {
    configured = false;
    controls();
    status.textContent = e.message;
    notice(e.message);
  }
}
