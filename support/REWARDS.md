# Omerta Rewards v1

Rewards replaces the Daily tab label. Existing `?arcade=daily` links remain valid.
The welcome banner and profile tile are reused from Navigation. Both tiles share
the selected profile name color/font, avatar, coin balance, B1, SAR and Arcade
bonuses. Bonus percentages apply to eligible gameplay, not these fixed payouts.

## Rotation and milestones

- Six challenges per account per reward day: a fixed 20-coin check-in, a typing
  challenge, a community challenge, and three deterministically shuffled entries.
- Rotations use the existing Regina daily-reset clock. Refreshes, devices and
  server restarts do not reroll objectives; the next period does.
- While visible, Rewards refreshes progress every 15 seconds. Unchanged results
  do not rebuild the list; changed results retain keyboard focus. Hidden pages
  do not poll, and failed requests back off before retrying.
- The pool includes typing, clean typing, public chat, other-person reactions,
  tracked Pool, Pachinko, Crash, Roulette and the welcome zap. Higher typing,
  Pool and zap targets rotate too. No all-complete bonus requires wagering.
- Twenty one-time milestones cover the five Arcade games, 8/9-ball Pool, clean
  and fast typing, check-in days, chat, reactions and the zap. Total one-time
  issuance from this catalog is 1,265 coins. The daily catalog is conservatively
  bounded by 130 coins per rotation, separate from the existing wheel.
- Wagering entries have small, fixed participation rewards. Neither losses,
  larger stakes nor riskier play increase achievement payouts.
- The daily wheel remains available and retains its own eligibility/streak rules.

## Evidence and trust boundary

The browser sends only reward ID, kind and period. It cannot submit an amount or
progress counter. The server reads completed typing results, settled Pool/Crash
sessions, Pachinko score records, debited Roulette entries, confirmed zap credits,
visible public messages and distinct eligible reaction targets.

Pool requires a settled server session lasting at least 30 seconds; bare practice
reports are not rewarded. These are existing server-tracked sessions, not a new
authoritative Pool physics/replay validator. Roulette participation is recorded at
accepted paid entry, not at a claimed winning outcome. No external-library title
gets achievements merely for opening its card: those need verified integrations.
Chat removals and reaction removals affect unclaimed progress; claimed milestones
stay claimed. Past retained activity can unlock lifetime milestones retroactively.

Legacy `/api/engagement/daily`, `/api/quests/*` and `/api/achievements` remain for
older clients. Their pre-existing rewards are not included in the new catalog's
budget above. The current UI exclusively uses `/api/rewards` and
`/api/rewards/claim`; it does not mix the legacy catalogs into this rotation.

## Atomic claims and deployment

`support/rewards-schema.sql` creates `reward_claims`, with a compound unique key
over account/kind/period/reward, RLS enabled and no public-client grants/policies.
The API's trusted database role is the only intended access path. Supabase's
“RLS enabled, no policy” informational notice is intentional for this private
table; see [RLS and grants](https://supabase.com/docs/guides/database/postgres/row-level-security).

The claim transaction locks the player, rechecks eligibility, inserts its receipt,
credits the fixed amount, and writes the transaction log together. Failure rolls
everything back. A repeated successful claim returns zero additional reward and
the current balance. Old-period requests and unassigned IDs are rejected.
Deletion cleanup includes receipts; the foreign key also cascades account deletion.

Applied to Omerta's Supabase project as `omerta_rewards_claim_receipts_v1` on
2026-09-11. Verified the activity query, RLS/client grants, unique-receipt behavior
and rollback cleanup; probes left no records and did not alter wallets. Atlantis
was not changed. Other instances need the schema before deploying this feature.

## Checks

- `support/rewards.test.js`: deterministic rotations, catalog boundaries, source
  eligibility, duplicate claims, stale/unassigned claims and transactional rollback.
- `support/rewards-browser-check.cjs`: mocked account/API only, shared profile
  styling and balance updates, daily/achievement navigation, mobile light mode and
  controls with chat open. Playwright is optional development tooling, not a new
  production dependency; set `PLAYWRIGHT_MODULE` and optionally
  `PLAYWRIGHT_CHANNEL` (default `msedge`). Screenshots are optional via
  `QA_SCREENSHOTS`. Real API requests are never sent by this check.
