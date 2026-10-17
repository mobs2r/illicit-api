"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function emptyState() {
  return { cases: [], accounts: {} };
}

function stripSignal(signal) {
  return {
    sourceKey: signal.sourceKey,
    category: signal.category,
    status: signal.status,
    permanent: Boolean(signal.permanent),
    durationClass: signal.durationClass || null,
    externalRef: signal.externalRef || "",
  };
}

function createStore(file) {
  let chain = Promise.resolve();
  function lock(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(() => {}, () => {});
    return run;
  }

  function read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!parsed || !Array.isArray(parsed.cases) || typeof parsed.accounts !== "object") return emptyState();
      return parsed;
    } catch {
      return emptyState();
    }
  }

  function write(state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  }

  return {
    snapshot() {
      return lock(async () => read());
    },

    replace(next) {
      return lock(async () => {
        const state = next && Array.isArray(next.cases) && next.accounts ? next : emptyState();
        for (const row of state.cases) {
          row.signals = (row.signals || []).map(stripSignal);
          delete row.reason;
          delete row.notes;
          delete row.player_name;
        }
        write(state);
        return state;
      });
    },

    queue({ target, scored, dbScore, bans }) {
      return lock(async () => {
        const state = read();
        const account = state.accounts[target.illicitId] || { seenRefs: [], confirmedRefs: [], dismissedRefs: [] };
        const now = new Date().toISOString();
        const signals = (bans || []).map((ban) => ({
          sourceKey: ban.sourceKey,
          category: ban.category,
          status: ban.status,
          permanent: Boolean(ban.permanent),
          durationClass: ban.durationClass,
          externalRef: ban.externalRef,
        }));
        let created = null;
        if (account.openCaseId) {
          const open = state.cases.find((row) => row.id === account.openCaseId);
          if (open) {
            open.updatedAt = now;
            open.score = scored.score;
            open.band = scored.band;
            open.dbScore = dbScore;
            open.signals = signals;
            open.breakdown = scored.lines;
          }
        } else {
          created = {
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
            breakdown: scored.lines,
            audit: [{ at: now, action: "queued" }],
          };
          state.cases.unshift(created);
          account.openCaseId = created.id;
        }
        account.band = scored.band;
        account.seenRefs = Array.from(new Set([...(account.seenRefs || []), ...signals.map((row) => row.externalRef)]));
        state.accounts[target.illicitId] = account;
        write(state);
        return { state, created };
      });
    },

    remember({ target, scored, bans }) {
      return lock(async () => {
        const state = read();
        const account = state.accounts[target.illicitId] || { seenRefs: [], confirmedRefs: [], dismissedRefs: [] };
        const refs = (bans || []).map((ban) => ban.externalRef);
        account.band = scored.band;
        account.seenRefs = Array.from(new Set([...(account.seenRefs || []), ...refs]));
        if (!account.openCaseId) account.openCaseId = null;
        state.accounts[target.illicitId] = account;
        write(state);
        return state;
      });
    },

    get(id) {
      return lock(async () => read().cases.find((row) => row.id === id) || null);
    },

    list() {
      return lock(async () => read().cases);
    },

    decide(id, { status, note }) {
      return lock(async () => {
        if (!["confirmed", "dismissed", "disputed"].includes(status)) {
          throw new Error("bad desk status");
        }
        const state = read();
        const row = state.cases.find((item) => item.id === id);
        if (!row) return null;
        const now = new Date().toISOString();
        const cleanNote = String(note || "").replace(/\s+/g, " ").trim().slice(0, 500);
        row.status = status;
        row.note = cleanNote;
        row.updatedAt = now;
        row.audit.push({ at: now, action: status });
        const account = state.accounts[row.illicitId] || { seenRefs: [], confirmedRefs: [], dismissedRefs: [] };
        const refs = (row.signals || []).map((signal) => signal.externalRef).filter(Boolean);
        if (status === "confirmed") account.confirmedRefs = Array.from(new Set([...(account.confirmedRefs || []), ...refs]));
        if (status === "dismissed") account.dismissedRefs = Array.from(new Set([...(account.dismissedRefs || []), ...refs]));
        if (account.openCaseId === row.id) account.openCaseId = null;
        state.accounts[row.illicitId] = account;
        write(state);
        return row;
      });
    },
  };
}

function decorateBans(bans, account) {
  const dismissed = new Set(account && account.dismissedRefs || []);
  const confirmed = new Set(account && account.confirmedRefs || []);
  return (bans || [])
    .filter((ban) => !dismissed.has(ban.externalRef))
    .map((ban) => ({ ...ban, reviewed: confirmed.has(ban.externalRef) }));
}

module.exports = { createStore, decorateBans, emptyState };
