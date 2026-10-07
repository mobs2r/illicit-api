import { root, context, notice } from "./app.js";
const FX = window.ArcadeFX;
export function mount() {
  root.innerHTML =
    '<header><div><h1>Feed</h1><small id="feedConnection">Connecting to the live arena…</small></div><div class="controls"><button id="feedSplit">Split · Space</button><button id="feedEject">Eject · W</button><button id="feedLeave">Spectate</button></div></header><div class="arena"><canvas id="feedCanvas" tabindex="0" aria-label="Live Feed arena. Pointer or arrows move; Space splits; W ejects."></canvas><div class="arena-hud"><strong id="feedMass">0</strong> mass <span id="feedRank"></span></div><div class="overlay" id="feedOverlay"><h2>One living arena.</h2><p>Join, grow, and come back for another round.</p><button class="primary" id="feedStart" disabled>Connecting…</button></div></div><div class="feed-help"><span>Free multiplayer · Shop skins · No wagers</span><span>The arena keeps moving, even while you spectate.</span></div>';
  const canvas = document.getElementById("feedCanvas"),
    ctx = canvas.getContext("2d"),
    overlay = document.getElementById("feedOverlay"),
    start = document.getElementById("feedStart");
  let socket,
    ready = false,
    state = null,
    lastPacket = 0,
    hadLife = false,
    joining = false,
    view = { w: 1, h: 1 },
    camera = { x: 1200, y: 1200, zoom: 1 },
    hudTarget = 0,
    pointer = { x: 0, y: 0 },
    keys = new Set(),
    seenToken = context.token,
    retry;
  const smooth = new Map(),
    images = new Map(),
    tails = new Map(),
    radius = (mass) => Math.sqrt(mass) * 3.2,
    bits = [],
    pops = [],
    TAU = Math.PI * 2;
  let hudMass = 0,
    gain = 0,
    gainAt = 0,
    accent = "#ed8b70",
    accentAt = 0;
  const hud = document.querySelector(".arena-hud");
  // Client-side juice only: the server stays authoritative. Diffing two state
  // packets tells us what the player just ate, so the pellets visibly stream
  // into the cell, eaten rivals burst, and gains float up as +mass.
  function react(prev, next) {
    if (!prev || prev.me !== next.me) return;
    const mineBefore = prev.cells.filter((c) => c.owner === prev.me),
      mine = next.cells.filter((c) => c.owner === next.me),
      before = mineBefore.reduce((s, c) => s + c.mass, 0),
      after = mine.reduce((s, c) => s + c.mass, 0),
      now = performance.now();
    if (mine.length && after - before >= 0.5) {
      gain += after - before;
      hud?.classList.add("is-growing");
      clearTimeout(react.hudTimer);
      react.hudTimer = setTimeout(() => hud?.classList.remove("is-growing"), 380);
    }
    if (gain >= 1 && now - gainAt > 420 && mine.length) {
      const big = mine.reduce((a, b) => (b.mass > a.mass ? b : a));
      pops.push({ x: big.x, y: big.y - radius(big.mass), text: "+" + Math.round(gain), age: 0, big: gain >= 20 });
      if (pops.length > 12) pops.shift();
      gain = 0;
      gainAt = now;
    }
    if (!mine.length) {
      if (mineBefore.length) {
        const cx = mineBefore.reduce((s, c) => s + c.x * c.mass, 0) / before,
          cy = mineBefore.reduce((s, c) => s + c.y * c.mass, 0) / before;
        scatter(cx, cy, 40, radius(before), "#ffffff");
        FX?.shake(canvas, 10);
        FX?.haptic([20, 40, 30]);
      }
      return;
    }
    if (FX?.reduced()) return;
    const food = new Set(next.food.map((p) => p.x + ":" + p.y));
    let absorbed = 0;
    for (const p of prev.food) {
      if (absorbed > 24 || food.has(p.x + ":" + p.y)) continue;
      const eater = mine.find((c) => Math.hypot(c.x - p.x, c.y - p.y) < radius(c.mass) + 14);
      if (!eater) continue;
      absorbed++;
      bits.push({ x: p.x, y: p.y, to: eater.id, age: 0, life: 0.22, size: p.mass === 1 ? 3 : 5, color: pelletColor(p) });
    }
    const alive = new Set(next.cells.map((c) => c.id));
    for (const c of prev.cells) {
      if (c.owner === prev.me || alive.has(c.id)) continue;
      if (!mine.some((m) => Math.hypot(m.x - c.x, m.y - c.y) < radius(m.mass) * 1.25)) continue;
      scatter(c.x, c.y, 18, radius(c.mass), "hsl(" + skinHue(c.skin) + " 75% 70%)");
      FX?.haptic(16);
    }
  }
  function scatter(x, y, count, r, color) {
    if (FX?.reduced()) return;
    for (let i = 0; i < count && bits.length < 260; i++) {
      const a = Math.random() * TAU,
        v = 80 + Math.random() * 220 + r;
      bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, age: 0, life: 0.5 + Math.random() * 0.4, size: 2 + Math.random() * 4, color });
    }
  }
  const pelletColors = ["#61c3cd", "#e6b663", "#d680a1", "#91b972", "#958bd0"];
  const pelletColor = (p) => pelletColors[p.x % pelletColors.length];
  const skinHue = (skin) => [...String(skin || "")].reduce((s, v) => s + v.charCodeAt(0), 0) % 360;
  const send = (data) => {
    if (socket?.readyState === 1 && ready) socket.send(JSON.stringify(data));
  };
  function connect() {
    clearTimeout(retry);
    ready = false;
    start.disabled = true;
    const old = socket;
    socket = null;
    old?.close();
    const url = new URL("/arcade-live/feed", location.origin);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    socket = ws;
    ws.onopen = () =>
      ws.send(JSON.stringify({ type: "hello", token: context.token || "" }));
    ws.onmessage = (event) => {
      if (ws !== socket) return;
      const data = JSON.parse(event.data);
      if (data.type === "ready") {
        ready = true;
        start.disabled = false;
        start.textContent = "Enter free arena";
        notice("");
      }
      if (data.type === "error") {
        joining = false;
        notice(data.error);
      }
      if (data.type === "state") {
        react(state, data);
        state = data;
        lastPacket = performance.now();
        const owned = data.cells.filter((c) => c.owner === data.me),
          mass = owned.reduce((sum, c) => sum + c.mass, 0);
        if (owned.length) {
          if (!overlay.hidden) {
            camera.x = owned.reduce((s, c) => s + c.x * c.mass, 0) / mass;
            camera.y = owned.reduce((s, c) => s + c.y * c.mass, 0) / mass;
            camera.zoom = 1.2;
          }
          hadLife = true;
          joining = false;
          overlay.hidden = true;
        } else {
          overlay.hidden = false;
          overlay.querySelector("h2").textContent = hadLife
            ? "Eaten. The world keeps moving."
            : "One living arena.";
          start.textContent = joining
            ? "Joining…"
            : hadLife
              ? "Rejoin free"
              : "Enter free arena";
        }
        if (!owned.length && data.respawnInMs > 0)
          start.textContent =
            "Rejoin in " + Math.ceil(data.respawnInMs / 1000) + "s";
        start.disabled = !ready || joining || data.respawnInMs > 0;
        if (!owned.length) hudMass = 0;
        hudTarget = mass;
        document.getElementById("feedRank").textContent =
          " · " + data.humans + " connected";
        document.getElementById("feedConnection").textContent =
          "LIVE · Server-simulated arena";
      }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      ready = false;
      joining = false;
      start.disabled = true;
      document.getElementById("feedConnection").textContent =
        "Disconnected · Reconnecting…";
      retry = setTimeout(connect, 2000);
    };
  }
  function skin(id) {
    if (images.has(id)) return images.get(id);
    const url = context.skins?.[id];
    if (!url) return null;
    const image = new Image();
    image.src = url;
    images.set(id, image);
    return image;
  }
  function draw(now) {
    requestAnimationFrame(draw);
    if (document.hidden || !context.active) return;
    const rect = canvas.getBoundingClientRect(),
      dpr = Math.min(2, devicePixelRatio || 1);
    if (rect.width !== view.w || rect.height !== view.h) {
      view = { w: rect.width, h: rect.height };
      canvas.width = Math.max(1, Math.round(view.w * dpr));
      canvas.height = Math.max(1, Math.round(view.h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    // Paint a branded waiting arena even before the first state packet. This
    // avoids a blank/transparent iframe while the websocket is handshaking.
    const world = state?.world || 2400;
    if (now - accentAt > 1000) {
      accent = FX?.palette()[0] || accent;
      accentAt = now;
    }
    // Outside the arena is a darker void, so the world edge reads as a wall.
    ctx.fillStyle = context.light ? "#c3d3c8" : "#070d0f";
    ctx.fillRect(0, 0, view.w, view.h);
    if (!state) {
      ctx.save();
      ctx.translate(view.w / 2, view.h / 2);
      ctx.scale(camera.zoom, camera.zoom);
      ctx.translate(-camera.x, -camera.y);
      ctx.strokeStyle = context.light ? "#c5d5cc" : "#203135";
      ctx.lineWidth = 1 / camera.zoom;
      ctx.beginPath();
      for (let i = 0; i <= world; i += 80) {
        ctx.moveTo(i, 0);
        ctx.lineTo(i, world);
        ctx.moveTo(0, i);
        ctx.lineTo(world, i);
      }
      ctx.stroke();
      ctx.strokeRect(0, 0, world, world);
      ctx.restore();
      return;
    }
    const owned = state.cells.filter((c) => c.owner === state.me),
      mass = owned.reduce((s, c) => s + c.mass, 0),
      focus = owned.length
        ? {
            x: owned.reduce((s, c) => s + c.x * c.mass, 0) / mass,
            y: owned.reduce((s, c) => s + c.y * c.mass, 0) / mass,
          }
        : state.cells.reduce((a, b) => (!a || b.mass > a.mass ? b : a), null);
    if (focus) {
      camera.x += (focus.x - camera.x) * 0.08;
      camera.y += (focus.y - camera.y) * 0.08;
    }
    camera.zoom +=
      (Math.max(
        0.25,
        Math.min(1.3, 15 / Math.sqrt((mass || focus?.mass || 28) + 130)),
      ) -
        camera.zoom) *
      0.08;
    ctx.save();
    ctx.translate(view.w / 2, view.h / 2);
    ctx.scale(camera.zoom, camera.zoom);
    ctx.translate(-camera.x, -camera.y);
    const floor = ctx.createRadialGradient(world / 2, world / 2, world * 0.1, world / 2, world / 2, world * 0.75);
    floor.addColorStop(0, context.light ? "#e6f0e8" : "#122125");
    floor.addColorStop(1, context.light ? "#d4e2d8" : "#0b1517");
    ctx.fillStyle = floor;
    ctx.fillRect(0, 0, world, world);
    ctx.strokeStyle = context.light ? "#c5d5cc" : "#1c2f33";
    ctx.lineWidth = 1 / camera.zoom;
    ctx.beginPath();
    for (let i = 0; i <= world; i += 80) {
      ctx.moveTo(i, 0);
      ctx.lineTo(i, world);
      ctx.moveTo(0, i);
      ctx.lineTo(world, i);
    }
    ctx.stroke();
    ctx.save();
    ctx.globalAlpha = 0.35 + Math.sin(now / 700) * 0.12;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 10 / camera.zoom;
    ctx.strokeRect(0, 0, world, world);
    ctx.restore();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2 / camera.zoom;
    ctx.strokeRect(0, 0, world, world);
    for (const p of state.food) {
      const twinkle = 1 + Math.sin(now / 260 + p.x * 0.7 + p.y) * 0.18,
        r = (p.mass === 1 ? 3 : 5) * twinkle;
      ctx.fillStyle = pelletColor(p);
      ctx.globalAlpha = 0.22;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.1, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, TAU);
      ctx.fill();
    }
    for (const v of state.viruses) {
      const spin = now / 2400 + v.x * 0.01,
        spikes = ctx.createRadialGradient(v.x, v.y, 4, v.x, v.y, 31);
      spikes.addColorStop(0, "#8be07a");
      spikes.addColorStop(1, "#2f7a35");
      ctx.fillStyle = spikes;
      ctx.beginPath();
      for (let i = 0; i < 32; i++) {
        const a = (i * Math.PI) / 16 + spin,
          r = i % 2 ? 24 : 31 + Math.sin(now / 300 + i) * 1.2;
        ctx.lineTo(v.x + Math.cos(a) * r, v.y + Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#b8f5a866";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    const ids = new Set(state.cells.map((c) => c.id));
    for (const id of smooth.keys())
      if (!ids.has(id)) {
        smooth.delete(id);
        tails.delete(id);
      }
    for (const c of [...state.cells].sort((a, b) => a.mass - b.mass)) {
      let p = smooth.get(c.id);
      if (!p) {
        p = { x: c.x, y: c.y, r: FX?.reduced() ? radius(c.mass) : radius(c.mass) * 0.4 };
        smooth.set(c.id, p);
      }
      p.x += (c.x - p.x) * 0.28;
      p.y += (c.y - p.y) * 0.28;
      p.r += (radius(c.mass) - p.r) * 0.2;
      const r = p.r;
      if (c.owner === state.me && context.trail.length) {
        const trail = tails.get(c.id) || [];
        trail.unshift({ ...p });
        trail.length = Math.min(18, trail.length);
        tails.set(c.id, trail);
        trail.forEach((t, i) => {
          ctx.globalAlpha = (1 - i / trail.length) * 0.18;
          ctx.fillStyle = context.trail[i % context.trail.length];
          ctx.beginPath();
          ctx.arc(t.x, t.y, r * (1 - i / trail.length), 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.globalAlpha = 1;
      }
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.clip();
      const image = skin(c.skin);
      if (image?.complete && image.naturalWidth)
        ctx.drawImage(image, p.x - r, p.y - r, 2 * r, 2 * r);
      else {
        const hue = skinHue(c.skin),
          gradient = ctx.createRadialGradient(
            p.x - r * 0.35,
            p.y - r * 0.4,
            0,
            p.x,
            p.y,
            r,
          );
        gradient.addColorStop(0, "hsl(" + hue + " 70% 85%)");
        gradient.addColorStop(1, "hsl(" + hue + " 60% 35%)");
        ctx.fillStyle = gradient;
        ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
        ctx.strokeStyle = "#ffffff66";
        ctx.lineWidth = r * 0.22;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, r * 0.8, r * 0.36, -0.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.strokeStyle = c.owner === state.me ? "#ffffffaa" : "#ffffff44";
      ctx.lineWidth = 2;
      ctx.stroke();
      if (c.owner === state.me && c.spawnShielded) {
        const pulse = 1 + Math.sin(now / 180) * 0.045;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 1.18 * pulse, 0, Math.PI * 2);
        ctx.strokeStyle = "#9fe7ffbb";
        ctx.lineWidth = 2 / camera.zoom;
        ctx.setLineDash([7 / camera.zoom, 6 / camera.zoom]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (c.owner === state.me) {
        ctx.save();
        ctx.globalAlpha = 0.45 + Math.sin(now / 420) * 0.15;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 3 / camera.zoom + r * 0.04;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 4 / camera.zoom, 0, TAU);
        ctx.stroke();
        ctx.restore();
        if (r > 16) {
          ctx.font = "800 " + Math.max(10, r * 0.38) + "px system-ui,sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.lineWidth = Math.max(2, r * 0.06);
          ctx.strokeStyle = "#000a";
          ctx.fillStyle = "#fff";
          const label = String(Math.floor(c.mass));
          ctx.strokeText(label, p.x, p.y);
          ctx.fillText(label, p.x, p.y);
        }
      }
    }
    const dt = Math.min(0.05, (now - (draw.last || now)) / 1000);
    draw.last = now;
    for (let i = bits.length - 1; i >= 0; i--) {
      const b = bits[i];
      b.age += dt;
      if (b.age >= b.life) {
        bits.splice(i, 1);
        continue;
      }
      const t = b.age / b.life;
      if (b.to !== undefined) {
        const target = smooth.get(b.to);
        if (!target) {
          bits.splice(i, 1);
          continue;
        }
        b.x += (target.x - b.x) * Math.min(1, dt * 14);
        b.y += (target.y - b.y) * Math.min(1, dt * 14);
      } else {
        b.vx *= 0.93;
        b.vy *= 0.93;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
      }
      ctx.globalAlpha = 1 - t;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.size * (1 - t * 0.6), 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    for (let i = pops.length - 1; i >= 0; i--) {
      const pop = pops[i];
      pop.age += dt;
      if (pop.age > 1.1) {
        pops.splice(i, 1);
        continue;
      }
      const t = pop.age / 1.1,
        size = (pop.big ? 26 : 18) / camera.zoom;
      ctx.globalAlpha = t < 0.15 ? t / 0.15 : 1 - Math.max(0, t - 0.5) / 0.5;
      ctx.font = "900 " + size + "px system-ui,sans-serif";
      ctx.textAlign = "center";
      ctx.lineWidth = size * 0.16;
      ctx.strokeStyle = "#000b";
      ctx.fillStyle = pop.big ? "#f2c14e" : "#fff3c4";
      const y = pop.y - (t * 46) / camera.zoom;
      ctx.strokeText(pop.text, pop.x, y);
      ctx.fillText(pop.text, pop.x, y);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
    if (Math.abs(hudTarget - hudMass) > 0.5) {
      hudMass += (hudTarget - hudMass) * 0.18;
      document.getElementById("feedMass").textContent = Math.round(hudMass);
    } else if (hudMass !== hudTarget) {
      hudMass = hudTarget;
      document.getElementById("feedMass").textContent = Math.floor(hudTarget);
    }
    if (now - lastPacket > 2500)
      document.getElementById("feedConnection").textContent =
        "Connection delayed · Waiting for the server";
  }
  function input() {
    let x = (keys.has("ArrowRight") ? 1 : 0) - (keys.has("ArrowLeft") ? 1 : 0),
      y = (keys.has("ArrowDown") ? 1 : 0) - (keys.has("ArrowUp") ? 1 : 0);
    if (!x && !y) {
      x = pointer.x / 100;
      y = pointer.y / 100;
    }
    if (!context.active || document.hidden) x = y = 0;
    send({ type: "input", x, y });
  }
  canvas.addEventListener("pointermove", (event) => {
    const r = canvas.getBoundingClientRect();
    pointer = {
      x: event.clientX - r.left - r.width / 2,
      y: event.clientY - r.top - r.height / 2,
    };
  });
  canvas.addEventListener("pointerdown", (event) => {
    canvas.focus();
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("keydown", (event) => {
    if (event.key.startsWith("Arrow")) {
      event.preventDefault();
      keys.add(event.key);
    }
    if (event.code === "Space") {
      event.preventDefault();
      if (!event.repeat) send({ type: "split" });
    }
    if (event.key.toLowerCase() === "w" && !event.repeat)
      send({ type: "eject" });
  });
  canvas.addEventListener("keyup", (event) => keys.delete(event.key));
  canvas.onblur = () => {
    keys.clear();
    pointer = { x: 0, y: 0 };
  };
  start.onclick = () => {
    joining = true;
    start.disabled = true;
    send({ type: "join" });
    canvas.focus();
  };
  document.getElementById("feedSplit").onclick = () => send({ type: "split" });
  document.getElementById("feedEject").onclick = () => send({ type: "eject" });
  document.getElementById("feedLeave").onclick = () => send({ type: "leave" });
  window.addEventListener("arcadecontext", () => {
    if (context.token !== seenToken) {
      seenToken = context.token;
      state = null;
      images.clear();
      hadLife = false;
      connect();
    }
  });
  window.addEventListener("pagehide", () => {
    clearTimeout(retry);
    const ws = socket;
    socket = null;
    ws?.close();
  });
  setInterval(input, 100);
  connect();
  requestAnimationFrame(draw);
}
