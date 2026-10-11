/* Arcade FX: one shared particle layer for the arcade shell and every arcade-lab
   game. The same source is inlined in index.html (the shell must keep working
   on embed hosts) and served here for the game iframes; a regression test keeps
   both copies identical. Pure presentation: no network, no storage, no game
   state. Every effect is skipped or reduced under prefers-reduced-motion. */
(function () {
  "use strict";
  if (window.ArcadeFX) return;
  const TAU = Math.PI * 2,
    MAX_PARTICLES = 480,
    parts = [];
  let layer = null,
    ctx = null,
    frame = 0,
    last = 0,
    dpr = 1,
    width = 0,
    height = 0;
  function reduced() {
    try {
      return matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  }
  function themeSource() {
    return document.querySelector(".directory-widget") || document.body || document.documentElement;
  }
  function cssVar(names, fallback) {
    try {
      const style = getComputedStyle(themeSource());
      for (const name of names) {
        const value = style.getPropertyValue(name).trim();
        if (value) return value;
      }
    } catch {}
    return fallback;
  }
  // Colors come from the live theme, so each product's palette (and light mode)
  // gets on-brand effects without per-product branches.
  function palette() {
    return [
      cssVar(["--ui-accent", "--accent"], "#ef4654"),
      "#f2c14e",
      cssVar(["--ui-info"], "#6db7ef"),
      cssVar(["--ui-success"], "#58c98b"),
      "#ffffff",
    ];
  }
  function ensureLayer() {
    if (layer?.isConnected) return true;
    if (!document.body) return false;
    layer = document.createElement("canvas");
    layer.className = "arcade-fx-layer";
    layer.setAttribute("aria-hidden", "true");
    layer.style.cssText =
      "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483000;display:block;";
    ctx = layer.getContext("2d");
    document.body.append(layer);
    width = height = 0;
    return !!ctx;
  }
  function resize() {
    const w = innerWidth,
      h = innerHeight,
      ratio = Math.min(2, devicePixelRatio || 1);
    if (w === width && h === height && ratio === dpr) return;
    width = w;
    height = h;
    dpr = ratio;
    layer.width = Math.max(1, Math.round(w * dpr));
    layer.height = Math.max(1, Math.round(h * dpr));
  }
  function add(particle) {
    if (parts.length >= MAX_PARTICLES) parts.shift();
    parts.push(particle);
    if (!frame && ensureLayer()) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }
  // Flying coins are the site's coin image, spinning; a drawn coin stands in
  // until it loads (or if the image host is unreachable).
  const coinImage = typeof Image === 'function' ? new Image() : null;
  if (coinImage) coinImage.src = 'https://images.guns.lol/721920c5c16b94fbe460e95f201414f587469750/lgrzgX.png';
  function drawCoin(p) {
    const face = Math.abs(Math.cos(p.spin)),
      r = p.size;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.tilt);
    ctx.scale(Math.max(0.12, face), 1);
    if (coinImage?.complete && coinImage.naturalWidth) {
      ctx.drawImage(coinImage, -r * 1.25, -r * 1.25, r * 2.5, r * 2.5);
      ctx.restore();
      return;
    }
    const g = ctx.createLinearGradient(-r, -r, r, r);
    g.addColorStop(0, "#fff3c4");
    g.addColorStop(0.45, "#f2c14e");
    g.addColorStop(1, "#a8701c");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.fill();
    ctx.lineWidth = Math.max(1, r * 0.18);
    ctx.strokeStyle = "#8a5a12";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.58, 0, TAU);
    ctx.strokeStyle = "#ffe9a3cc";
    ctx.lineWidth = Math.max(1, r * 0.12);
    ctx.stroke();
    ctx.restore();
  }
  function tick(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    resize();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.age += dt;
      const t = p.age / p.life;
      if (t >= 1) {
        parts.splice(i, 1);
        if (p.done) p.done();
        continue;
      }
      if (p.kind === "homing") {
        // Coins arc from their source to a target (the balance) on a bezier.
        const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2,
          u = 1 - e;
        p.x = u * u * p.sx + 2 * u * e * p.cx + e * e * p.tx;
        p.y = u * u * p.sy + 2 * u * e * p.cy + e * e * p.ty;
        p.spin += dt * 14;
        ctx.globalAlpha = t > 0.9 ? (1 - t) * 10 : 1;
        drawCoin(p);
        continue;
      }
      if (p.kind === "ring") {
        const e = 1 - Math.pow(1 - t, 3);
        ctx.globalAlpha = (1 - t) * p.alpha;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.width * (1 - t) + 0.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.from + (p.radius - p.from) * e, 0, TAU);
        ctx.stroke();
        continue;
      }
      const drag = Math.pow(p.drag, dt * 60);
      p.vx *= drag;
      p.vy = p.vy * drag + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.spin += p.spinSpeed * dt;
      const fade = t > 0.7 ? (1 - t) / 0.3 : 1;
      ctx.globalAlpha = fade;
      if (p.kind === "coin") drawCoin(p);
      else if (p.kind === "spark") {
        ctx.globalCompositeOperation = "lighter";
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
        ctx.stroke();
        ctx.globalCompositeOperation = "source-over";
      } else {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.tilt + p.spin * 0.35);
        ctx.scale(1, Math.cos(p.spin));
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size * 0.3, p.size, p.size * 0.6);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    if (parts.length) frame = requestAnimationFrame(tick);
    else {
      frame = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, layer.width, layer.height);
    }
  }
  // Callers often re-render the element they targeted (a status bar rebuilt by
  // innerHTML); follow its id to the live node before animating it.
  function live(element) {
    if (!element?.nodeType || element.isConnected) return element;
    return (element.id && document.getElementById(element.id)) || element;
  }
  function center(target) {
    if (!target) return { x: innerWidth / 2, y: innerHeight / 3 };
    if (Number.isFinite(target.x) && Number.isFinite(target.y)) return target;
    const r = target.getBoundingClientRect?.();
    if (!r || (!r.width && !r.height)) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  const FX = {
    reduced,
    palette,
    center,
    burst(origin, options = {}) {
      const at = center(origin);
      if (!at || reduced()) return;
      const colors = options.colors?.length ? options.colors : palette(),
        kind = options.kind || "confetti",
        count = Math.min(220, options.count ?? 40),
        speed = options.speed ?? 420,
        angle = options.angle ?? -Math.PI / 2,
        spread = options.spread ?? TAU;
      for (let i = 0; i < count; i++) {
        const a = angle + (Math.random() - 0.5) * spread,
          v = speed * (0.35 + Math.random() * 0.75);
        add({
          kind,
          x: at.x,
          y: at.y,
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v,
          gravity: options.gravity ?? (kind === "spark" ? 260 : 720),
          drag: options.drag ?? (kind === "spark" ? 0.9 : 0.976),
          size: options.size ?? (kind === "coin" ? 6 + Math.random() * 4 : kind === "spark" ? 1.5 + Math.random() * 2 : 6 + Math.random() * 6),
          color: colors[i % colors.length],
          spin: Math.random() * TAU,
          spinSpeed: (Math.random() - 0.5) * 18,
          tilt: Math.random() * TAU,
          age: 0,
          life: (options.life ?? (kind === "spark" ? 0.6 : 2.2)) * (0.7 + Math.random() * 0.5),
        });
      }
    },
    // A full-screen celebration: two cannons from the lower corners.
    celebrate(options = {}) {
      if (reduced()) return;
      const count = Math.round((options.count ?? 140) / 2);
      FX.burst({ x: 0, y: innerHeight * 0.9 }, { count, angle: -Math.PI / 3, spread: 0.9, speed: Math.max(900, innerHeight * 1.7), colors: options.colors });
      FX.burst({ x: innerWidth, y: innerHeight * 0.9 }, { count, angle: (-2 * Math.PI) / 3, spread: 0.9, speed: Math.max(900, innerHeight * 1.7), colors: options.colors });
    },
    ring(origin, options = {}) {
      const at = center(origin);
      if (!at || reduced()) return;
      add({
        kind: "ring",
        x: at.x,
        y: at.y,
        from: options.from ?? 4,
        radius: options.radius ?? 48,
        width: options.width ?? 4,
        alpha: options.alpha ?? 0.9,
        color: options.color || palette()[0],
        age: 0,
        life: options.life ?? 0.55,
      });
    },
    // Coins fly from a source to a target element, staggered, then the target
    // pulses. Resolves when the last coin lands (immediately when reduced).
    coins(from, to, options = {}) {
      const a = center(from),
        b = center(to);
      return new Promise((resolve) => {
        if (!a || !b || reduced()) {
          FX.pulse(to?.nodeType ? to : null, "fx-coin-land");
          resolve();
          return;
        }
        const count = Math.max(1, Math.min(24, options.count ?? 10));
        let landed = 0;
        for (let i = 0; i < count; i++) {
          setTimeout(() => {
            const lift = 80 + Math.random() * 120;
            add({
              kind: "homing",
              sx: a.x + (Math.random() - 0.5) * 30,
              sy: a.y + (Math.random() - 0.5) * 16,
              cx: (a.x + b.x) / 2 + (Math.random() - 0.5) * 160,
              cy: Math.min(a.y, b.y) - lift,
              tx: b.x,
              ty: b.y,
              x: a.x,
              y: a.y,
              size: 9 + Math.random() * 3,
              spin: Math.random() * TAU,
              tilt: (Math.random() - 0.5) * 0.5,
              age: 0,
              life: 0.75 + Math.random() * 0.25,
              done() {
                landed++;
                if (landed === 1 || landed === count) FX.pulse(to?.nodeType ? to : null, "fx-coin-land");
                if (landed === count) {
                  FX.burst(b, { kind: "spark", count: 14, speed: 220, colors: ["#fff3c4", "#f2c14e"] });
                  resolve();
                }
              },
            });
          }, i * 45);
        }
      });
    },
    float(text, origin, options = {}) {
      const at = center(origin);
      if (!at || !document.body) return;
      const node = document.createElement("span");
      node.className = "arcade-fx-float" + (options.className ? " " + options.className : "");
      node.setAttribute("aria-hidden", "true");
      node.textContent = String(text);
      node.style.cssText = `position:fixed;left:${at.x}px;top:${at.y}px;z-index:2147483001;pointer-events:none;transform:translate(-50%,-50%);font:800 ${options.size ?? 16}px/1 system-ui,sans-serif;color:${options.color || "#fff3c4"};text-shadow:0 0 12px ${options.glow || "#f2c14e99"},0 2px 3px #000a;white-space:nowrap;letter-spacing:.02em;`;
      document.body.append(node);
      if (reduced() || !node.animate) {
        setTimeout(() => node.remove(), 900);
        return;
      }
      const rise = options.rise ?? 46;
      node
        .animate(
          [
            { transform: "translate(-50%,-50%) scale(.6)", opacity: 0 },
            { transform: `translate(-50%,calc(-50% - ${rise * 0.3}px)) scale(1.12)`, opacity: 1, offset: 0.2 },
            { transform: `translate(-50%,calc(-50% - ${rise}px)) scale(1)`, opacity: 0 },
          ],
          { duration: options.duration ?? 1000, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" },
        )
        .finished.then(() => node.remove(), () => node.remove());
    },
    // Restart a CSS animation class on an element.
    pulse(element, className = "fx-pulse") {
      element = live(element);
      if (!element?.classList) return;
      element.classList.remove(className);
      void element.offsetWidth;
      element.classList.add(className);
      clearTimeout(element.__fxPulse?.[className]);
      element.__fxPulse = { ...(element.__fxPulse || {}), [className]: setTimeout(() => element.classList.remove(className), 900) };
    },
    shake(element, strength = 6) {
      if (!element?.animate || reduced()) return;
      const s = strength;
      element.animate(
        [
          { transform: "translate(0,0)" },
          { transform: `translate(${-s}px,${s * 0.3}px)` },
          { transform: `translate(${s * 0.8}px,${-s * 0.2}px)` },
          { transform: `translate(${-s * 0.5}px,0)` },
          { transform: `translate(${s * 0.3}px,0)` },
          { transform: "translate(0,0)" },
        ],
        { duration: 320, easing: "ease-out" },
      );
    },
    // Tween a number inside an element; format receives the current value.
    countUp(element, from, to, options = {}) {
      if (!element) return;
      const format = options.format || ((v) => Math.round(v).toLocaleString());
      cancelAnimationFrame(element.__fxCount || 0);
      if (reduced() || !Number.isFinite(from) || !Number.isFinite(to) || from === to) {
        element.textContent = format(to);
        return;
      }
      const duration = options.duration ?? 700,
        start = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - start) / duration),
          e = 1 - Math.pow(1 - t, 3);
        element.textContent = format(from + (to - from) * e);
        if (t < 1) element.__fxCount = requestAnimationFrame(step);
      };
      element.__fxCount = requestAnimationFrame(step);
    },
    haptic(pattern = 12) {
      try {
        if (!reduced()) navigator.vibrate?.(pattern);
      } catch {}
    },
  };
  window.ArcadeFX = FX;
})();
