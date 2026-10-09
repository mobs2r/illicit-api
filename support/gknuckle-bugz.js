'use strict';

const BUGZ_CAP = 999;
const BUGZ_TO_COINS = 1;

function boundedInteger(value, { minimum = 0, maximum = BUGZ_CAP, label = 'Value' } = {}) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw new Error(`${label} must be a whole number from ${minimum} to ${maximum}`);
  }
  return number;
}

function planBugzCashIn(currentBugz, incomingBugz) {
  const current = boundedInteger(currentBugz, { label: 'Current BUGZ' });
  const incoming = boundedInteger(incomingBugz, { minimum: 1, label: 'Cash-in amount' });
  const deposited = Math.min(incoming, BUGZ_CAP - current);
  const overflow = incoming - deposited;
  return {
    before: current,
    after: current + deposited,
    deposited,
    overflow,
    coinsAwarded: overflow * BUGZ_TO_COINS
  };
}

module.exports = {
  BUGZ_CAP,
  BUGZ_TO_COINS,
  boundedInteger,
  planBugzCashIn
};
