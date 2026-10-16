# Cod.City developer access

Set `CODCITY_DEVELOPER_ACCOUNT_IDS` on **Omerta Chat only** to explicit immutable
Illicit account IDs. The official deployment grants the existing mobs2r account
(`76561199041513241`, UID 1) access. Display names and administrator roles do not
grant this capability. Self-hosted forks default to no developer accounts.

The keyed developer endpoint resolves an active Cod.City link and rechecks the
account for deletion/bans. Cod.City grants instance-level testing access for 60
seconds per check, including the protected playable-pack route. This does not
fabricate Xbox, Steam, PSN, Game Pass or third-party DLC ownership records.

The developer locker exposes every current catalog item plus the exclusive
Developer Spectrum Cape, using deterministic account-bound virtual instance IDs.
Equips persist in `codcity_loadout`. No `user_inventory` items, coins, XP, drops
or tradable supply are created. The cape is excluded from shop, drop and trade-up
pools. Removing the allowlist entry or banning/deleting/unlinking the account
revokes access; virtual equipped items then fall back to normal owned defaults.

The spectrum cape uses the existing fitted cloth geometry and weave, with a
continuous 18-second rainbow color cycle. Reduced-motion previews remain static.

Tests: `node --test support/codcity-developer.test.js support/codcity-items.test.js
support/codcity-ui.test.js` plus Cod.City developer access, onboarding, preview,
customization and Xbox-license regression tests. No schema migration is needed.
