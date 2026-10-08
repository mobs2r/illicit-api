"use strict";
const crypto = require("node:crypto");
const BOT_SKINS = [
  "clash",
  "gball",
  "nineball",
  "pearlBall",
  "rubyBall",
  "slimeBall",
  "plasmaBall",
  "amberBall",
  "sapphireBall",
  "nebulaBall",
];
// Keep the arena readable for new arrivals. Without a ceiling, one lucky
// cell can grow until every spawn candidate is inside its radius.
const MAX_CELL_MASS = 780;
const SPAWN_CLEARANCE = 170;
const SPAWN_SHIELD_SECONDS = 4;
const radius = (mass) => Math.sqrt(mass) * 3.2;
class FeedArena {
  constructor(random = Math.random) {
    this.random = random;
    this.size = 2400;
    this.cells = [];
    this.food = [];
    this.players = new Map();
    this.time = 0;
    this.tick = 0;
    this.nextId = 1;
    this.viruses = Array.from({ length: 16 }, () => ({
      x: 150 + random() * 2100,
      y: 150 + random() * 2100,
    }));
    for (let i = 0; i < 16; i++) this.bot(i);
    this.restock();
  }
  cell(owner, x, y, mass, skin) {
    return {
      id: this.nextId++,
      owner,
      x,
      y,
      mass,
      skin,
      vx: 0,
      vy: 0,
      mergeAt: 0,
      spawnShieldUntil: 0,
    };
  }
  spawn() {
    let best = null,
      bestClearance = -Infinity;
    for (let i = 0; i < 96; i++) {
      const p = {
        x: 100 + this.random() * (this.size - 200),
        y: 100 + this.random() * (this.size - 200),
      },
        clearance = this.cells.reduce(
          (nearest, c) =>
            Math.min(nearest, Math.hypot(p.x - c.x, p.y - c.y) - radius(c.mass)),
          Infinity,
        );
      if (clearance > bestClearance) {
        best = p;
        bestClearance = clearance;
      }
      if (clearance >= SPAWN_CLEARANCE) return p;
    }
    // If the arena is unusually crowded, use the best sampled pocket rather
    // than forcing a spawn into the centre of the largest cell.
    return best || { x: this.size / 2, y: this.size / 2 };
  }
  bot(i) {
    const p = this.spawn();
    const cell = this.cell(
      "bot:" + i,
      p.x,
      p.y,
      28 + this.random() * 55,
      BOT_SKINS[i % BOT_SKINS.length],
    );
    cell.spawnShieldUntil = this.time + SPAWN_SHIELD_SECONDS;
    this.cells.push(cell);
  }
  connect(key, skin = "clash") {
    let player = this.players.get(key);
    if (!player) {
      if (this.players.size >= 32)
        throw new Error("Arena full. Try again shortly.");
      player = {
        owner: crypto.randomUUID(),
        skin,
        input: { x: 0, y: 0 },
        seen: this.time,
        connected: true,
        lastAction: -10,
        lastJoin: -10,
      };
      this.players.set(key, player);
    }
    player.connected = true;
    player.seen = this.time;
    player.skin = skin;
    return player;
  }
  disconnect(key) {
    const p = this.players.get(key);
    if (p) {
      p.connected = false;
      p.seen = this.time;
      p.input = { x: 0, y: 0 };
    }
  }
  join(key) {
    const p = this.players.get(key);
    if (!p) throw new Error("Connect first.");
    if (this.cells.some((c) => c.owner === p.owner)) return;
    if (this.time - p.lastJoin < 2)
      throw new Error("Wait a moment before rejoining.");
    p.lastJoin = this.time;
    const spawn = this.spawn();
    const cell = this.cell(p.owner, spawn.x, spawn.y, 28, p.skin);
    cell.spawnShieldUntil = this.time + SPAWN_SHIELD_SECONDS;
    this.cells.push(cell);
  }
  input(key, value) {
    const p = this.players.get(key);
    if (!p) return;
    if (!Number.isFinite(value.x) || !Number.isFinite(value.y)) return;
    const length = Math.max(1, Math.hypot(value.x, value.y));
    p.input = { x: value.x / length, y: value.y / length };
    p.seen = this.time;
  }
  action(key, type) {
    const p = this.players.get(key);
    if (!p || this.time - p.lastAction < 0.35) return;
    p.lastAction = this.time;
    const owned = this.cells.filter((c) => c.owner === p.owner);
    for (const c of owned) {
      const d = p.input,
        norm = Math.hypot(d.x, d.y),
        dx = norm ? d.x / norm : 1,
        dy = norm ? d.y / norm : 0;
      if (
        type === "split" &&
        c.mass >= 40 &&
        this.cells.filter((v) => v.owner === p.owner).length < 8
      ) {
        c.mass /= 2;
        c.mergeAt = this.time + 12;
        const n = this.cell(
          p.owner,
          c.x + dx * radius(c.mass),
          c.y + dy * radius(c.mass),
          c.mass,
          c.skin,
        );
        n.vx = dx * 520;
        n.vy = dy * 520;
        n.mergeAt = c.mergeAt;
        this.cells.push(n);
      }
      if (type === "eject" && c.mass > 23 && this.food.length < 900) {
        c.mass -= 3;
        this.food.push({
          x: Math.max(0, Math.min(this.size, c.x + dx * (radius(c.mass) + 25))),
          y: Math.max(0, Math.min(this.size, c.y + dy * (radius(c.mass) + 25))),
          mass: 2,
          ready: this.time + 1,
        });
      }
    }
  }
  restock() {
    while (this.food.length < 550)
      this.food.push({
        x: this.random() * this.size,
        y: this.random() * this.size,
        mass: 1,
      });
  }
  step(dt = 0.05) {
    dt = Math.min(0.1, Math.max(0, dt));
    this.time += dt;
    this.tick++;
    for (const [key, p] of this.players) {
      if (!p.connected && this.time - p.seen > 15) {
        this.cells = this.cells.filter((c) => c.owner !== p.owner);
        this.players.delete(key);
      }
    }
    const owners = new Map([...this.players.values()].map((p) => [p.owner, p]));
    for (const c of this.cells) {
      let dx = 0,
        dy = 0;
      if (c.owner.startsWith("bot:")) {
        const threat = this.cells.find(
          (o) =>
            o.owner !== c.owner &&
            o.mass > c.mass * 1.3 &&
            Math.hypot(c.x - o.x, c.y - o.y) < 260,
        );
        let target;
        if (threat)
          target = {
            x: c.x + (c.x - threat.x) * 3,
            y: c.y + (c.y - threat.y) * 3,
          };
        else
          target =
            this.cells.find(
              (o) =>
                o.owner !== c.owner &&
                c.mass > o.mass * 1.35 &&
                Math.hypot(c.x - o.x, c.y - o.y) < 200,
            ) ||
            this.food.reduce(
              (best, p) =>
                !best ||
                Math.hypot(c.x - p.x, c.y - p.y) <
                  Math.hypot(c.x - best.x, c.y - best.y)
                  ? p
                  : best,
              null,
            );
        if (target) {
          const length = Math.max(
            1,
            Math.hypot(target.x - c.x, target.y - c.y),
          );
          dx = (target.x - c.x) / length;
          dy = (target.y - c.y) / length;
        }
      } else {
        const p = owners.get(c.owner);
        if (p && this.time - p.seen < 2) {
          dx = p.input.x;
          dy = p.input.y;
        }
      }
      const speed = 175 / Math.pow(c.mass / 28, 0.18),
        r = radius(c.mass);
      c.x = Math.max(
        0,
        Math.min(this.size, c.x + (dx * speed + c.vx) * dt),
      );
      c.y = Math.max(
        0,
        Math.min(this.size, c.y + (dy * speed + c.vy) * dt),
      );
      c.vx *= Math.exp(-4 * dt);
      c.vy *= Math.exp(-4 * dt);
      c.mass = Math.min(
        MAX_CELL_MASS,
        Math.max(10, c.mass * (1 - 0.001 * dt)),
      );
      for (let i = this.food.length - 1; i >= 0; i--) {
        const p = this.food[i];
        if (
          (p.ready || 0) <= this.time &&
          Math.hypot(c.x - p.x, c.y - p.y) < r
        ) {
          c.mass = Math.min(MAX_CELL_MASS, c.mass + p.mass);
          this.food.splice(i, 1);
        }
      }
    }
    for (let i = 0; i < this.cells.length; i++)
      for (let j = this.cells.length - 1; j > i; j--) {
        const a = this.cells[i],
          b = this.cells[j],
          dist = Math.hypot(a.x - b.x, a.y - b.y),
          ra = radius(a.mass),
          rb = radius(b.mass);
        if (a.spawnShieldUntil > this.time || b.spawnShieldUntil > this.time)
          continue;
        if (a.owner === b.owner) {
          if (
            this.time >= Math.max(a.mergeAt, b.mergeAt) &&
            dist < Math.max(ra, rb)
          ) {
            a.mass = Math.min(MAX_CELL_MASS, a.mass + b.mass);
            this.cells.splice(j, 1);
          } else if (dist > 0 && dist < ra + rb) {
            const push = (ra + rb - dist) * Math.min(0.45, dt * 4),
              dx = (b.x - a.x) / dist,
              dy = (b.y - a.y) / dist;
            a.x -= dx * push;
            a.y -= dy * push;
            b.x += dx * push;
            b.y += dy * push;
          }
          continue;
        }
        const big = a.mass > b.mass ? a : b,
          small = big === a ? b : a;
        if (
          big.mass > small.mass * 1.25 &&
          dist < radius(big.mass) - radius(small.mass) * 0.35
        ) {
          big.mass = Math.min(MAX_CELL_MASS, big.mass + small.mass * 0.9);
          this.cells.splice(this.cells.indexOf(small), 1);
          if (small === a) {
            i--;
            break;
          }
        }
      }
    // Constrain centres, not radii: every cell can reach the same corner.
    // Reapply after sibling separation, which can otherwise push cells outside.
    for (const c of this.cells) {
      c.x = Math.max(0, Math.min(this.size, c.x));
      c.y = Math.max(0, Math.min(this.size, c.y));
    }
    for (const [key, p] of this.players) {
      if (
        this.cells.some(
          (c) =>
            c.owner === p.owner &&
            c.mass > 115 &&
            c.mergeAt < this.time &&
            this.viruses.some(
              (v) => Math.hypot(v.x - c.x, v.y - c.y) < radius(c.mass),
            ),
        )
      )
        this.action(key, "split");
    }
    for (let i = 0; i < 16; i++)
      if (!this.cells.some((c) => c.owner === "bot:" + i)) this.bot(i);
    this.restock();
  }
  snapshot(owner) {
    const player = [...this.players.values()].find((p) => p.owner === owner);
    return {
      type: "state",
      tick: this.tick,
      time: this.time,
      world: this.size,
      me: owner,
      respawnInMs: Math.max(
        0,
        Math.ceil((2 - this.time + (player?.lastJoin ?? -10)) * 1000),
      ),
      humans: [...this.players.values()].filter((p) => p.connected).length,
      cells: this.cells.map((c) => ({
        id: c.id,
        owner: c.owner,
        x: Math.round(c.x * 10) / 10,
        y: Math.round(c.y * 10) / 10,
        mass: Math.round(c.mass * 10) / 10,
        skin: c.skin,
        spawnShielded: c.spawnShieldUntil > this.time,
      })),
      food: this.food.map((p) => ({
        x: Math.round(p.x),
        y: Math.round(p.y),
        mass: p.mass,
      })),
      viruses: this.viruses,
    };
  }
}
function createFeedService({
  authenticate,
  profile,
  isAllowedOrigin,
  clientIp = (req) => req.socket.remoteAddress,
}) {
  const arena = new FeedArena(),
    connections = new Map(),
    ips = new Map();
  const send = (ws, data) => {
    if (ws.readyState === 1 && ws.bufferedAmount < 256000)
      ws.send(JSON.stringify(data));
  };
  const timer = setInterval(() => {
    arena.step();
    if (arena.tick % 2 === 0)
      for (const [key, ws] of connections) {
        const player = arena.players.get(key);
        if (player) send(ws, arena.snapshot(player.owner));
      }
  }, 50);
  timer.unref?.();
  return {
    arena,
    close() {
      clearInterval(timer);
      for (const ws of connections.values()) ws.close(1001, "Arena restarting");
    },
    attach(ws, req) {
      if (!req.headers.origin || !isAllowedOrigin(req.headers.origin)) {
        ws.close(1008, "Origin not allowed");
        return;
      }
      const ip = clientIp(req) || "unknown";
      if ((ips.get(ip) || 0) >= 8) {
        ws.close(1013, "Too many connections");
        return;
      }
      ips.set(ip, (ips.get(ip) || 0) + 1);
      ws.isAlive = true;
      ws.on("pong", () => (ws.isAlive = true));
      let key = null,
        ready = false,
        authBusy = false,
        count = 0,
        windowStart = Date.now(),
        sessionToken = null;
      const timeout = setTimeout(() => {
        if (!ready) ws.close(1008, "Connect first");
      }, 10000);
      const sessionCheck = setInterval(async () => {
        if (!ready || !sessionToken) return;
        try {
          if (!(await authenticate(sessionToken)))
            ws.close(1008, "Session expired");
        } catch {
          ws.close(1011, "Session check failed");
        }
      }, 60000);
      sessionCheck.unref?.();
      ws.on("message", async (raw) => {
        try {
          if (raw.length > 4096) {
            ws.close(1009, "Message too large");
            return;
          }
          if (Date.now() - windowStart > 1000) {
            count = 0;
            windowStart = Date.now();
          }
          if (++count > 35) {
            ws.close(1008, "Too many inputs");
            return;
          }
          const data = JSON.parse(raw.toString());
          if (data.type === "hello" && !ready && !authBusy) {
            authBusy = true;
            let skin = "clash";
            if (data.token) {
              const account = await authenticate(String(data.token));
              if (!account) throw new Error("Sign in again.");
              sessionToken = String(data.token);
              key = "account:" + account;
              skin = (await profile(account)).skin;
            } else key = "guest:" + crypto.randomUUID();
            if (ws.readyState !== 1) return;
            const p = arena.connect(key, skin);
            connections.get(key)?.close(1000, "Connected elsewhere");
            connections.set(key, ws);
            ready = true;
            clearTimeout(timeout);
            send(ws, { type: "ready", owner: p.owner });
            send(ws, arena.snapshot(p.owner));
            return;
          }
          if (!ready) return;
          if (data.type === "join") arena.join(key);
          if (data.type === "input") arena.input(key, data);
          if (data.type === "split" || data.type === "eject")
            arena.action(key, data.type);
          if (data.type === "leave") {
            arena.cells = arena.cells.filter(
              (c) => c.owner !== arena.players.get(key)?.owner,
            );
          }
        } catch (e) {
          send(ws, {
            type: "error",
            error:
              e.message === "Unexpected end of JSON input"
                ? "Invalid input."
                : ready
                  ? e.message
                  : "Unable to join. Sign in again or try as a guest.",
          });
          if (!ready) ws.close(1008, "Authentication failed");
        }
      });
      ws.on("close", () => {
        clearTimeout(timeout);
        clearInterval(sessionCheck);
        ips.set(ip, Math.max(0, (ips.get(ip) || 1) - 1));
        if (!ips.get(ip)) ips.delete(ip);
        if (key && connections.get(key) === ws) {
          connections.delete(key);
          arena.disconnect(key);
        }
      });
    },
  };
}
module.exports = {
  FeedArena,
  createFeedService,
  BOT_SKINS,
  MAX_CELL_MASS,
  SPAWN_CLEARANCE,
  SPAWN_SHIELD_SECONDS,
  radius,
};
