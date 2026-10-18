"use strict";

const { SERIOUS } = require("../scoring/trust");

const RANK = { trusted: 3, normal: 2, watch: 1, review: 0 };

function planCase({ previous, scored, bans }) {
  const prior = previous || null;
  const seen = new Set(prior && prior.seenRefs || []);
  const seriousNew = (bans || []).filter((ban) => (
    ban.status === "active" && SERIOUS.has(ban.category) && !seen.has(ban.externalRef)
  ));
  const low = scored.band === "watch" || scored.band === "review";
  const worsened = Boolean(prior && prior.band && low && RANK[scored.band] < RANK[prior.band]);
  const firstLow = Boolean(!prior && low);
  const open = Boolean(prior && prior.openCaseId);
  return {
    queue: !open && (seriousNew.length > 0 || firstLow || worsened),
    serious: seriousNew.length > 0,
    openCaseId: prior ? prior.openCaseId : null,
  };
}

module.exports = { planCase, RANK };
