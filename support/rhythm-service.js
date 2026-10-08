"use strict";
// Riff Rush server: community beat maps, signed run tickets, leaderboards and
// capped coin rewards. Charts are validated with the same core the game uses.
const crypto = require("node:crypto");
const core = require("./arcade-lab/rhythm-core");
const songs = require("./arcade-lab/rhythm-songs");

const fail = (status, message) => Object.assign(new Error(message), { status });
const DAILY_CAP = 400;
const RUN_CAP = 60;
const CHART_BYTES = 240000;
const OWNER_LIMIT = 100;
const WEIGHT = { expert: 1, hard: 0.85, medium: 0.7, easy: 0.55 };
const validId = (id) => /^[a-f0-9]{16}$/.test(String(id || ""));
// Built-in songs: the demo and the bi-* setlist, synthesized in the browser.
const builtinId = (id) => id === "demo" || songs.has(id);
const unavailable = (err) => err && (err.code === "42P01" || err.code === "42501");

// Per-run reward, before account bonuses and the daily cap:
//   notes      = sqrt(hits / 2) for a completed run (10 coins at 200 notes,
//                ~17 at 600, ~22 at 1000: long, dense charts earn more, with
//                diminishing returns), or min(0.05 * hits, that) for a run
//                that was quit, so quitting early never pays better.
//   completion = 12 * accuracy^3, and a full combo adds 5; both scale with
//                min(1, seconds / 45) so very short charts cannot farm them.
//   reward     = (notes + completion + combo) * difficulty weight, capped at
//                RUN_CAP (60). Weights: expert 1, hard 0.85, medium 0.7, easy 0.55.
function rewardFor({ hits, total, completed, fullCombo, difficulty, seconds }) {
  if (!total) return 0;
  const accuracy = hits / total;
  const notes = completed ? Math.sqrt(hits / 2) : Math.min(0.05 * hits, Math.sqrt(hits / 2));
  const length = Number.isFinite(seconds) ? Math.max(0, Math.min(1, seconds / 45)) : 1;
  const base = notes + length * ((completed ? 12 * accuracy ** 3 : 0) + (fullCombo ? 5 : 0));
  return Math.min(RUN_CAP, Math.round(base * (WEIGHT[difficulty] || 0.5) * 1000) / 1000);
}

function createRhythmService({ pool, secret, product = "omerta", normalizeCoinAmount, applyB1BonusAmount, getB1BonusForSteamId, coinMax, assertText = () => {}, afterReward = () => {} }) {
  const sign = (payload) => crypto.createHmac("sha256", secret).update(`rhythm:${payload}`).digest("base64url");
  function ticket(data) {
    const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
    return `${payload}.${sign(payload)}`;
  }
  function readTicket(token, steamId) {
    const [payload, signature, ...extra] = String(token || "").split(".");
    if (!payload || !signature || extra.length || payload.length > 4000) return null;
    const a = Buffer.from(signature);
    const b = Buffer.from(sign(payload));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      if (data.v !== 1 || data.steamId !== String(steamId) || Number(data.expiresAt) <= Date.now()) return null;
      return data;
    } catch {
      return null;
    }
  }
  function cleanText(chart) {
    for (const value of [chart.title, chart.artist, chart.charter, ...chart.sections.map((s) => s.name)]) {
      if (/(?:https?:\/\/|www\.|\.(?:com|net|org|gg|io)\b)/i.test(value)) throw fail(400, "Chart names cannot contain links.");
      try {
        assertText(value);
      } catch {
        throw fail(400, "Keep song, artist and section names friendly for everyone.");
      }
    }
  }
  async function loadChart(id, { owner } = {}) {
    if (id === "demo") return { id: "demo", chart: core.demoChart(product), owner_id: null, published: true, hidden: false };
    if (songs.has(id)) return { id, chart: songs.chart(id), owner_id: null, published: true, hidden: false };
    if (!validId(id)) throw fail(404, "Chart not found.");
    const row = (await pool.query("SELECT id, owner_id, chart, published, hidden, updated_at FROM rhythm_charts WHERE id = $1", [id])).rows[0];
    if (!row || ((!row.published || row.hidden) && row.owner_id !== owner)) throw fail(404, "Chart not found.");
    return row;
  }
  const meta = (row) => ({
    id: row.id,
    title: row.title,
    artist: row.artist,
    charter: row.charter,
    audioName: row.audio_name,
    duration: Number(row.duration_ms) / 1000,
    bpm: Number(row.bpm),
    difficulties: row.summary?.difficulties || {},
    plays: Number(row.plays) || 0,
    owner: row.username || "",
    updatedAt: row.updated_at,
  });

  return {
    async list(query = {}) {
      const q = String(query.q || "").trim().slice(0, 60);
      const rows = (
        await pool.query(
          `SELECT c.id, c.title, c.artist, c.charter, c.audio_name, c.duration_ms, c.bpm, c.summary, c.plays, c.updated_at, p.username
           FROM rhythm_charts c LEFT JOIN players p ON p.steam_id = c.owner_id
           WHERE c.published AND NOT c.hidden AND p.deleted_at IS NULL
             AND ($1 = '' OR c.title ILIKE '%' || $1 || '%' OR c.artist ILIKE '%' || $1 || '%' OR c.charter ILIKE '%' || $1 || '%')
           ORDER BY c.plays DESC, c.updated_at DESC LIMIT 80`,
          [q.replace(/[%_\\]/g, "")],
        )
      ).rows;
      return { charts: rows.map(meta) };
    },
    async read(id) {
      const row = await loadChart(id);
      return { id: row.id, chart: core.normalizeChart(row.chart) };
    },
    async save(steamId, body = {}) {
      const chart = core.normalizeChart(body.chart);
      if (chart.audio.builtin) throw fail(400, "Only charts for your own audio can be published.");
      if (!chart.audio.sha256) throw fail(400, "Load the song's audio before publishing so players can match it.");
      if (JSON.stringify(chart).length > CHART_BYTES) throw fail(413, "This chart is too large to publish. Trim notes or difficulties.");
      cleanText(chart);
      const summary = core.chartSummary(chart);
      const fields = [chart.title, chart.artist, chart.charter, chart.audio.sha256, chart.audio.name, Math.round(summary.duration * 1000), summary.bpmMax, JSON.stringify({ difficulties: summary.difficulties }), JSON.stringify(chart), body.published !== false];
      if (body.id != null) {
        if (!validId(body.id)) throw fail(404, "Chart not found.");
        const result = await pool.query(
          `UPDATE rhythm_charts SET title=$3, artist=$4, charter=$5, audio_sha256=$6, audio_name=$7, duration_ms=$8, bpm=$9, summary=$10, chart=$11, published=$12, updated_at=now()
           WHERE id=$1 AND owner_id=$2 RETURNING id`,
          [body.id, steamId, ...fields],
        );
        if (!result.rowCount) throw fail(404, "Chart not found.");
        return { id: body.id, published: fields[9] };
      }
      const count = (await pool.query("SELECT count(*)::integer AS n FROM rhythm_charts WHERE owner_id=$1", [steamId])).rows[0].n;
      if (count >= OWNER_LIMIT) throw fail(409, `You can publish up to ${OWNER_LIMIT} charts. Unpublish or delete one first.`);
      const id = crypto.randomBytes(8).toString("hex");
      await pool.query(
        `INSERT INTO rhythm_charts (id, owner_id, title, artist, charter, audio_sha256, audio_name, duration_ms, bpm, summary, chart, published)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id, steamId, ...fields],
      );
      return { id, published: fields[9] };
    },
    async unpublish(steamId, id, isAdmin) {
      if (!validId(id)) throw fail(404, "Chart not found.");
      // Staff takedowns hide the chart so its owner cannot simply republish it.
      const result = isAdmin
        ? await pool.query("UPDATE rhythm_charts SET published=false, hidden=(owner_id<>$2), updated_at=now() WHERE id=$1 RETURNING id", [id, steamId])
        : await pool.query("UPDATE rhythm_charts SET published=false, updated_at=now() WHERE id=$1 AND owner_id=$2 RETURNING id", [id, steamId]);
      if (!result.rowCount) throw fail(404, "Chart not found.");
      return { success: true };
    },
    async scores(id, difficulty) {
      if (!builtinId(id) && !validId(id)) throw fail(404, "Chart not found.");
      const diff = core.DIFFICULTIES.includes(difficulty) ? difficulty : "expert";
      const rows = (
        await pool.query(
          `SELECT b.score, b.stars, b.full_combo, b.accuracy, p.username, p.avatar
           FROM (SELECT DISTINCT ON (steam_id) steam_id, score, stars, full_combo, accuracy, created_at
                 FROM rhythm_scores WHERE chart_id=$1 AND difficulty=$2 AND completed
                 ORDER BY steam_id, score DESC, created_at ASC) b
           JOIN players p ON p.steam_id=b.steam_id AND p.deleted_at IS NULL
           ORDER BY b.score DESC, b.created_at ASC LIMIT 10`,
          [id, diff],
        )
      ).rows;
      return { scores: rows.map((r) => ({ username: r.username, avatar: /^https:\/\//.test(r.avatar || "") ? r.avatar : "", score: r.score, stars: r.stars, fullCombo: r.full_combo, accuracy: Number(r.accuracy) })) };
    },
    async start(steamId, body = {}) {
      const id = String(body.chartId || "");
      const difficulty = String(body.difficulty || "");
      if (!core.DIFFICULTIES.includes(difficulty)) throw fail(400, "Choose a difficulty.");
      const row = await loadChart(id, { owner: steamId });
      const summary = core.chartSummary(core.normalizeChart(row.chart));
      const d = summary.difficulties[difficulty];
      if (!d) throw fail(400, "That difficulty is not charted.");
      const issuedAt = Date.now();
      return {
        token: ticket({ v: 1, id: crypto.randomUUID(), steamId: String(steamId), chartId: row.id, difficulty, total: d.notes, base: d.base, max: d.max, start: d.start, end: d.end, issuedAt, expiresAt: issuedAt + (d.end + 900) * 1000 }),
        notes: d.notes,
      };
    },
    async submit(steamId, body = {}) {
      const run = readTicket(body.token, steamId);
      if (!run) throw fail(400, "This run expired or was changed. Play again to rank.");
      const hits = Math.round(Number(body.hits));
      const misses = Math.round(Number(body.misses));
      const maxStreak = Math.round(Number(body.maxStreak));
      const score = Math.round(Number(body.score));
      const completed = body.completed !== false;
      if (![hits, misses, maxStreak, score].every((n) => Number.isInteger(n) && n >= 0) || hits > run.total || hits + misses > run.total || maxStreak > hits || score > run.max) throw fail(400, "That result does not match the chart.");
      const elapsed = (Date.now() - run.issuedAt) / 1000;
      // A run cannot finish faster than the song, or hit notes it never reached.
      if (completed && elapsed < run.end - 3) throw fail(400, "That run finished before the song did.");
      if (!completed && hits > Math.ceil((run.total * Math.max(0, elapsed - run.start + 2)) / Math.max(1, run.end - run.start)) + 3) throw fail(400, "That result does not match the chart.");
      const accuracy = run.total ? hits / run.total : 0;
      const fullCombo = completed && hits === run.total && maxStreak === hits;
      const stars = core.starsFor(score, run.base);
      const device = ["guitar", "keyboard", "touch"].includes(body.inputDevice) ? body.inputDevice : "keyboard";
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const player = await client.query("SELECT balance FROM players WHERE steam_id=$1 FOR UPDATE", [steamId]);
        if (!player.rows.length) throw fail(404, "Player not found.");
        const today = await client.query("SELECT COALESCE(SUM(reward),0)::numeric AS total FROM rhythm_scores WHERE steam_id=$1 AND created_at >= CURRENT_DATE", [steamId]);
        const earned = normalizeCoinAmount(today.rows[0].total, 0);
        const base = rewardFor({ hits, total: run.total, completed, fullCombo, difficulty: run.difficulty, seconds: run.end - run.start });
        const bonus = await getB1BonusForSteamId(steamId, client);
        const reward = normalizeCoinAmount(Math.min(Math.max(0, DAILY_CAP - earned), applyB1BonusAmount(base, bonus)), 0);
        const inserted = await client.query(
          `INSERT INTO rhythm_scores (run_id, chart_id, steam_id, difficulty, score, accuracy, hits, total, max_streak, stars, full_combo, completed, input_device, reward)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (run_id) DO NOTHING RETURNING id`,
          [run.id, run.chartId, steamId, run.difficulty, score, accuracy.toFixed(4), hits, run.total, maxStreak, stars, fullCombo, completed, device, reward],
        );
        if (!inserted.rowCount) throw fail(409, "This run was already saved.");
        let newBalance = Number(player.rows[0].balance) || 0;
        if (reward > 0) {
          newBalance = normalizeCoinAmount(newBalance + reward, -coinMax, coinMax);
          await client.query("UPDATE players SET balance=$1 WHERE steam_id=$2", [newBalance, steamId]);
          await client.query("INSERT INTO transactions (steam_id, amount, reason) VALUES ($1,$2,$3)", [steamId, reward, "rhythm_reward"]);
        }
        if (validId(run.chartId)) await client.query("UPDATE rhythm_charts SET plays=plays+1 WHERE id=$1", [run.chartId]);
        const rank = completed
          ? (
              await client.query(
                `SELECT count(*)::integer + 1 AS rank FROM (SELECT steam_id, max(score) AS best FROM rhythm_scores
                 WHERE chart_id=$1 AND difficulty=$2 AND completed AND steam_id<>$3 GROUP BY steam_id) b WHERE b.best > $4`,
                [run.chartId, run.difficulty, steamId, score],
              )
            ).rows[0].rank
          : null;
        await client.query("COMMIT");
        if (reward > 0) afterReward(steamId);
        return { success: true, reward, balance: newBalance, stars, accuracy, fullCombo, rank, dailyRemaining: Math.max(0, DAILY_CAP - earned - reward), dailyCap: DAILY_CAP };
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

function registerRhythmRoutes(app, { service, requireUser, rateLimit, setNoStore, isAdmin = async () => false, log = () => {} }) {
  const send = (res, promise, fallback) =>
    promise.then(
      (data) => res.json(data),
      (err) => {
        if (unavailable(err)) return res.status(503).json({ error: "Online charts are being set up. Your local songs still work." });
        if (err.status) return res.status(err.status).json({ error: err.message });
        log(err);
        res.status(500).json({ error: fallback });
      },
    );
  app.get("/api/rhythm/charts", (req, res) => {
    if (!rateLimit(`rhythm-list:${req.ip}`, 60000, 40)) return res.status(429).json({ error: "Please wait." });
    res.setHeader("Cache-Control", "public, max-age=15");
    send(res, service.list(req.query), "Charts are unavailable.");
  });
  app.get("/api/rhythm/charts/:id", (req, res) => {
    if (!rateLimit(`rhythm-read:${req.ip}`, 60000, 60)) return res.status(429).json({ error: "Please wait." });
    res.setHeader("Cache-Control", "public, max-age=30");
    send(res, service.read(req.params.id), "That chart is unavailable.");
  });
  app.get("/api/rhythm/charts/:id/scores", (req, res) => {
    if (!rateLimit(`rhythm-scores:${req.ip}`, 60000, 60)) return res.status(429).json({ error: "Please wait." });
    setNoStore(res);
    send(res, service.scores(req.params.id, String(req.query.difficulty || "")), "Scores are unavailable.");
  });
  app.post("/api/rhythm/charts", requireUser, (req, res) => {
    setNoStore(res);
    if (!rateLimit(`rhythm-save:${req.steamId}`, 60000, 10)) return res.status(429).json({ error: "Please wait before publishing again." });
    send(res, service.save(req.steamId, req.body), "The chart could not be published.");
  });
  app.post("/api/rhythm/charts/:id/unpublish", requireUser, async (req, res) => {
    setNoStore(res);
    send(res, isAdmin(req.steamId).then((admin) => service.unpublish(req.steamId, req.params.id, admin)), "The chart could not be unpublished.");
  });
  app.post("/api/rhythm/runs/start", requireUser, (req, res) => {
    setNoStore(res);
    if (!rateLimit(`rhythm-start:${req.steamId}`, 60000, 20)) return res.status(429).json({ error: "Too many songs started. Take a short break." });
    send(res, service.start(req.steamId, req.body), "The run could not start.");
  });
  app.post("/api/rhythm/runs/submit", requireUser, (req, res) => {
    setNoStore(res);
    if (!rateLimit(`rhythm-submit:${req.steamId}`, 60000, 20)) return res.status(429).json({ error: "Please wait." });
    send(res, service.submit(req.steamId, req.body), "Your score could not be saved.");
  });
}

module.exports = { createRhythmService, registerRhythmRoutes, rewardFor, builtinId, DAILY_CAP, RUN_CAP };
