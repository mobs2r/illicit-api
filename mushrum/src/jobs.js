export function utcDay(now, offsetDays) {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays));
  return day.toISOString().slice(0, 10);
}

// Refreshes mushrum.daily_trust_stats through the existing rollup. The service
// does not accept generic product events.
export async function runTrustRollup(db, now = new Date()) {
  const days = [utcDay(now, -1), utcDay(now, 0)];
  for (const day of days) await db.rollupDay(day);
  if (db.purgeExpired) await db.purgeExpired();
  return days;
}

export function startInlineCron(db, log = console, now = () => new Date()) {
  let lastRun = '';
  const timer = setInterval(async () => {
    const current = now();
    if (current.getUTCHours() !== 2 || current.getUTCMinutes() < 15) return;
    const stamp = current.toISOString().slice(0, 10);
    if (lastRun === stamp) return;
    lastRun = stamp;
    try {
      const days = await runTrustRollup(db, current);
      log.info?.({ days }, 'trust rollup finished');
    } catch (err) {
      lastRun = '';
      log.error?.({ err: err.message }, 'trust rollup failed');
    }
  }, 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
