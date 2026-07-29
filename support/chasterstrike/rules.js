'use strict';

const PRESETS = Object.freeze({
  merciful: { death: 120, loss: 300, lowKd: 300, win: -900, greatKd: -1200, mvp: -120, cap: 5400 },
  balanced: { death: 180, loss: 600, lowKd: 900, win: -600, greatKd: -1200, mvp: -120, cap: 10800 },
  strict: { death: 300, loss: 1200, lowKd: 900, win: -300, greatKd: -600, mvp: -60, cap: 21600 }
});

function isPunishmentPreset(value) {
  return Object.prototype.hasOwnProperty.call(PRESETS, value);
}

function buildPunishmentPlan(stats, preset = 'balanced') {
  if (!isPunishmentPreset(preset)) throw new Error('Unknown Chaster-Strike preset');
  const rules = PRESETS[preset];
  const breakdown = [];

  if (stats.deaths > 0) breakdown.push({ label: `${stats.deaths} deaths`, seconds: stats.deaths * rules.death });
  if (stats.result === 'loss') breakdown.push({ label: 'Match loss', seconds: rules.loss });
  if (stats.kdRatio < 0.75) breakdown.push({ label: 'K/D below 0.75', seconds: rules.lowKd });
  if (stats.result === 'win') breakdown.push({ label: 'Win reward', seconds: rules.win });
  if (stats.kdRatio >= 1.5) breakdown.push({ label: '1.50+ K/D reward', seconds: rules.greatKd });
  if (stats.mvps > 0) breakdown.push({ label: `${stats.mvps} MVP reward`, seconds: stats.mvps * rules.mvp });

  const rawSeconds = breakdown.reduce((total, item) => total + item.seconds, 0);
  const netSeconds = Math.max(-1800, Math.min(rules.cap, rawSeconds));
  const actions = [];
  if (netSeconds > 0) actions.push({ name: 'add_time', seconds: netSeconds, reason: 'CS2 performance penalty' });
  if (netSeconds < 0) actions.push({ name: 'remove_time', seconds: Math.abs(netSeconds), reason: 'CS2 performance reward' });
  if (stats.result === 'loss' && stats.kdRatio < 0.6 && stats.deaths >= 16) {
    actions.push({ name: 'freeze', reason: 'Severe loss: below 0.60 K/D with 16+ deaths' });
  }

  return {
    preset,
    actions,
    netSeconds,
    breakdown,
    summary: netSeconds > 0
      ? 'Time will be added to the selected lock.'
      : netSeconds < 0
        ? 'This performance earned temporary relief.'
        : 'Performance balanced out - no time change is planned.'
  };
}

module.exports = { PRESETS, buildPunishmentPlan, isPunishmentPreset };
