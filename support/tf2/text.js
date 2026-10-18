'use strict';

function signed(seconds) {
  const value = Math.trunc(Number(seconds) || 0);
  const minutes = Math.round(Math.abs(value) / 60 * 10) / 10;
  if (!value) return 'no time change';
  return `${value > 0 ? '+' : '−'}${minutes}m ${value > 0 ? 'added' : 'removed'}`;
}

function classLine(stats) {
  const rows = Object.entries(stats?.classes || {})
    .filter(([, row]) => row && (row.seconds > 0 || row.played || row.spawns > 0))
    .sort((left, right) => (right[1].seconds - left[1].seconds) || (right[1].spawns - left[1].spawns));
  if (!rows.length) return '';
  const [name, row] = rows[0];
  if (row.seconds > 0) return `${name} ${Math.round(row.seconds / 60)}m`;
  return name;
}

function matchText(row) {
  const stats = row?.stats || {};
  const plan = row?.plan || {};
  const confirmed = Array.isArray(row?.applied_actions) ? row.applied_actions : [];
  const confirmedNet = confirmed.reduce((total, action) => {
    const seconds = Number(action?.seconds) || 0;
    if (action?.name === 'add_time') return total + seconds;
    if (action?.name === 'remove_time') return total - seconds;
    return total;
  }, 0);
  const time = row?.action_status === 'awaiting_approval'
    ? 'Time: waiting for keyholder approval'
    : confirmed.length ? `Time: ${signed(confirmedNet)}` : 'Time: not applied';
  const bits = [
    `${stats.kills || 0} K / ${stats.deaths || 0} D / ${stats.assists || 0} A`,
    stats.airshots ? `${stats.airshots} airshots` : '',
    stats.backstabs ? `${stats.backstabs} backstabs` : '',
    stats.headshots ? `${stats.headshots} headshots` : '',
    stats.caps ? `${stats.caps} caps` : '',
    stats.uberDrops ? `${stats.uberDrops} uber drops` : '',
    stats.damage ? `${stats.damage} damage` : ''
  ].filter(Boolean);
  return [
    `TF2 · ${stats.map || row.map_name || 'unknown map'} · ${String(row.source || stats.source || 'match').replace(/_/g, '.')}`,
    classLine(stats),
    bits.join(' · '),
    time,
    plan.netSeconds < 0 && row.action_status === 'awaiting_approval' ? 'Removing time needs the keyholder.' : ''
  ].filter(Boolean).join('\n');
}

function statsText(rows) {
  const list = Array.isArray(rows) ? rows.slice(0, 5) : [];
  if (!list.length) return 'No TF2 match recorded for this session yet. Send !status to check the session.';
  const kills = list.reduce((sum, row) => sum + (Number(row.stats?.kills) || 0), 0);
  const deaths = list.reduce((sum, row) => sum + (Number(row.stats?.deaths) || 0), 0);
  const assists = list.reduce((sum, row) => sum + (Number(row.stats?.assists) || 0), 0);
  return `Recent ${list.length} TF2 match${list.length === 1 ? '' : 'es'} (not lifetime):\n${kills} K / ${deaths} D / ${assists} A\nK/D: ${deaths ? (kills / deaths).toFixed(2) : '— (no deaths recorded)'}\nSend !tf2 last for the newest match.`;
}

function statusText({ active, pendingApproval = 0, last = null, sessionId = '', rules = null }) {
  if (!active) return null;
  const snapshot = rules
    ? `Snapshot: death ${rules.deathSeconds}s, kill ${rules.killSeconds}s, assist ${rules.assistSeconds}s.`
    : '';
  const lines = ['TF2: active session.', sessionId ? `Session: ${sessionId}` : '', snapshot, pendingApproval ? `Relief waiting on keyholder: ${pendingApproval}.` : '', last ? `Last: ${last.stats?.map || last.map_name || 'match'} · ${last.stats?.kills || 0} K / ${last.stats?.deaths || 0} D.` : 'No TF2 match recorded yet.', 'Send !tf2 for the last match or !tf2 stats for recent totals.'];
  return lines.filter(Boolean).join('\n');
}

module.exports = { matchText, statsText, statusText };
