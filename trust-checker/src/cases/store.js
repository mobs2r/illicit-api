"use strict";

const crypto = require("crypto");

function signalsFrom(list) {
  return (list || []).map((signal) => ({
    sourceKey: signal.sourceKey,
    category: signal.category,
    status: signal.status,
    permanent: Boolean(signal.permanent),
    durationClass: signal.durationClass || null,
    externalRef: signal.externalRef || "",
  }));
}

function accountFromCases(cases) {
  if (!cases || !cases.length) return null;
  const seen = new Set();
  const confirmed = new Set();
  const dismissed = new Set();
  let openCaseId = null;
  let band = null;
  let updated = -1;
  for (const row of cases) {
    for (const signal of row.signals || []) {
      if (!signal.externalRef) continue;
      seen.add(signal.externalRef);
      if (row.status === "confirmed") confirmed.add(signal.externalRef);
      if (row.status === "dismissed") dismissed.add(signal.externalRef);
    }
    if (row.status === "pending") openCaseId = row.id;
    const at = Date.parse(row.updatedAt || row.updated_at || 0);
    if (at >= updated) {
      updated = Number.isFinite(at) ? at : updated;
      band = row.band;
    }
  }
  return {
    seenRefs: Array.from(seen),
    confirmedRefs: Array.from(confirmed),
    dismissedRefs: Array.from(dismissed),
    openCaseId,
    band,
  };
}

function decorateBans(bans, account) {
  const dismissed = new Set(account && account.dismissedRefs || []);
  const confirmed = new Set(account && account.confirmedRefs || []);
  return (bans || [])
    .filter((ban) => !dismissed.has(ban.externalRef))
    .map((ban) => ({ ...ban, reviewed: confirmed.has(ban.externalRef) }));
}

function cleanNote(note) {
  return String(note || "").replace(/\s+/g, " ").trim().slice(0, 500);
}

function createMemoryStore() {
  const cases = [];

  function pendingFor(illicitId) {
    return cases.find((row) => row.illicitId === illicitId && row.status === "pending") || null;
  }

  return {
    async account(illicitId) {
      return accountFromCases(cases.filter((row) => row.illicitId === illicitId));
    },

    async list() {
      return cases.slice();
    },

    async get(id) {
      return cases.find((row) => row.id === id) || null;
    },

    async queue({ target, scored, dbScore, bans }) {
      const now = new Date().toISOString();
      const signals = signalsFrom(bans);
      const pending = pendingFor(target.illicitId);
      if (pending) {
        pending.updatedAt = now;
        pending.score = scored.score;
        pending.band = scored.band;
        pending.dbScore = dbScore;
        pending.signals = signals;
        pending.breakdown = scored.lines || [];
        pending.steamId64 = target.steamId64;
        return { created: null };
      }
      const created = {
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        illicitId: target.illicitId,
        steamId64: target.steamId64,
        score: scored.score,
        band: scored.band,
        dbScore,
        status: "pending",
        note: "",
        signals,
        breakdown: scored.lines || [],
        audit: [{ at: now, action: "queued" }],
      };
      cases.unshift(created);
      return { created };
    },

    async remember({ target, scored }) {
      const pending = pendingFor(target.illicitId);
      if (!pending) return;
      pending.band = scored.band;
      pending.updatedAt = new Date().toISOString();
    },

    async decide(id, { status, note }) {
      if (!["confirmed", "dismissed", "disputed"].includes(status)) {
        throw new Error("bad desk status");
      }
      const row = cases.find((item) => item.id === id);
      if (!row || row.status !== "pending") return null;
      const now = new Date().toISOString();
      row.status = status;
      row.note = cleanNote(note);
      row.updatedAt = now;
      row.audit.push({ at: now, action: status });
      return row;
    },

    async savePending(input) {
      const existing = input.id ? cases.find((row) => row.id === input.id) : null;
      if (existing && existing.status !== "pending") return { created: null, ignored: true };
      const pending = pendingFor(input.illicitId);
      const now = new Date().toISOString();
      const signals = signalsFrom(input.signals || []);
      if (pending) {
        pending.updatedAt = now;
        pending.score = input.score;
        pending.band = input.band;
        pending.dbScore = input.dbScore;
        pending.signals = signals;
        pending.breakdown = input.breakdown || [];
        pending.steamId64 = input.steamId64;
        return { created: null, ignored: false, id: pending.id };
      }
      const created = {
        id: input.id || crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        illicitId: input.illicitId,
        steamId64: input.steamId64,
        score: input.score,
        band: input.band,
        dbScore: input.dbScore ?? null,
        status: "pending",
        note: "",
        signals,
        breakdown: input.breakdown || [],
        audit: [{ at: now, action: "queued" }],
      };
      cases.unshift(created);
      return { created, ignored: false, id: created.id };
    },
  };
}

function createDbStore(db) {
  return {
    account(illicitId) {
      return db.caseAccount(illicitId);
    },
    list() {
      return db.listCases();
    },
    get(id) {
      return db.getCase(id);
    },
    queue(input) {
      return db.queueCase(input);
    },
    remember(input) {
      return db.rememberCase(input);
    },
    decide(id, body) {
      return db.decideCase(id, body);
    },
    savePending(input) {
      return db.savePendingCase(input);
    },
  };
}

module.exports = {
  createMemoryStore,
  createDbStore,
  decorateBans,
  accountFromCases,
  signalsFrom,
};
