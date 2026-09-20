# Vandambash and Vandamebash groundwork

These are **not deployed forks**. `world-fork-profiles.js` defines testable defaults for future isolated deployments, without changing Omerta or Atlantis behavior.

| World | Locale | Primary sign-in order | Identity scope | Emote default |
| --- | --- | --- | --- | --- |
| Vandambash | Russian (`ru`) | Steam, VK, Yandex | Separate `vandambash` account scope | Steam only; Twitch/Kick off pending regional review |
| Vandamebash | Ukrainian (`uk`) | Steam, VK, Yandex | Separate `vandamebash` account scope | Steam, Twitch, Kick when configured |

The existing API already has [Steam OpenID](https://partner.steamgames.com/doc/features/auth), [VK](https://dev.vk.com/) and [Yandex ID](https://yandex.com/dev/id/doc/en/) login routes. A future fork must validate its own callback domains and credentials, keep wallets and accounts scoped per world, and use separate moderation and age-safety policy. Never infer local legal permission from network reachability. Review current regional rules and provider terms before turning on Twitch/Kick in Vandambash. Discord emojis also require a supported application/bot entitlement path; connecting an account alone is insufficient.

Next steps before either public launch: domain ownership and DNS, provider callback registration, localized legal/community copy, independent account/economy namespace, accessibility and browser QA, and an explicit emote-permission review. A China profile is deliberately not configured yet.
