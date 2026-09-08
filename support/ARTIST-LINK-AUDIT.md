# Artist Link Audit

Checked 2026-09-08T17:50:53.363Z. All 36 credited artists and 55 distinct destinations were included.

This is a point-in-time audit, not a guarantee of future availability or proof of account ownership. `profile-resolved` means Bluesky returned a profile identity; `reachable` means an HTTP page loaded without a detected challenge. `unverified` includes login walls, bot protection and client-rendered social pages. A generic HTTP 200 from X does not prove a profile exists.

Four X URLs repeatedly returned HTTP 404 and are suppressed from discovery and gallery bylines, while artist credits remain: cycringz, jorowalksontwo, SoftCritterz and tikovka_pumpkin. Searches did not establish reliable replacement ownership. Tikovka's existing [Fur Affinity profile](https://www.furaffinity.net/user/tikovkapumpkin/) remains available. A similarly named SoftCritterz Fur Affinity profile was not substituted without a verified cross-link. Restore suppressed URLs only after a manual profile check.

The audit also found explicit adult-only notices on the existing wolfspell and RykeTF Bluesky profiles. Those URLs now use the same gate as other restricted destinations, including the gallery byline; artwork credits remain visible.

Run `node support/audit-artist-links.js` to repeat the read-only audit. Live network checks are deliberately separate from the deterministic test suite.

| Artist | Destination | Result | HTTP | Display |
| --- | --- | --- | --- | --- |
| applieio | [applieicomm.carrd.co](https://applieicomm.carrd.co/) | reachable | 200 | Gated |
| applieio | [bsky.app](https://bsky.app/profile/applieio.bsky.social) | profile-resolved | 200 | Gated |
| applieio | [x.com](https://x.com/applieio) | unverified | 200 | Retained |
| asdfh_sketch | [www.fiverr.com](https://www.fiverr.com/asdfh_sketch) | unverified | 403 | Gated |
| asdfh_sketch | [x.com](https://x.com/sw3etDemon) | unverified | 200 | Retained |
| Aussie_Kitten | [bsky.app](https://bsky.app/profile/aussiekitten.com) | profile-resolved | 200 | Retained |
| Aussie_Kitten | [ko-fi.com](https://ko-fi.com/aussiekitten) | unverified | 403 | Retained |
| Aussie_Kitten | [vgen.co](https://vgen.co/aussiekitten) | reachable | 200 | Retained |
| Aussie_Kitten | [www.instagram.com](https://www.instagram.com/aussie_kitten_/) | unverified | 200 | Retained |
| Aussie_Kitten | [www.twitch.tv](https://www.twitch.tv/aussiekitten) | unverified | 200 | Retained |
| Aussie_Kitten | [x.com](https://x.com/aussiecatto) | unverified | 200 | Retained |
| BerrySlush1 | [x.com](https://x.com/BerrySpaghettio) | unverified | 200 | Retained |
| BlackFreemanArt | [x.com](https://x.com/BlackFreemanArt) | unverified | 200 | Retained |
| blepsssss | [x.com](https://x.com/blepsssss) | unverified | 200 | Retained |
| cedar_yote | [x.com](https://x.com/cedar_yote) | unverified | 200 | Retained |
| celestiqsuu | [x.com](https://x.com/celestiqsuu) | unverified | 200 | Retained |
| chuan_tld | [x.com](https://x.com/chuan_tld) | unverified | 200 | Retained |
| Claushowx | [vgen.co](https://vgen.co/claushowx) | reachable | 200 | Retained |
| Claushowx | [x.com](https://x.com/Claushowx) | unverified | 200 | Retained |
| cycringz | [x.com](https://x.com/cycringz) | unavailable | 404 | Suppressed |
| dexystuff | [x.com](https://x.com/dexystuff) | unverified | 200 | Retained |
| ENOKIIP | [bsky.app](https://bsky.app/profile/enokiip.bsky.social/) | profile-resolved | 200 | Retained |
| fizzlefer | [ko-fi.com](https://ko-fi.com/fizzlefer/commissions) | unverified | 403 | Retained |
| fizzlefer | [x.com](https://x.com/fizzlefer) | unverified | 200 | Retained |
| Fluxpy_ | [x.com](https://x.com/Fluxpy_) | unverified | 200 | Retained |
| fraankieck | [www.furaffinity.net](https://www.furaffinity.net/user/fraankieck) | reachable | 200 | Retained |
| ghoshouse | [x.com](https://x.com/ghoshouse) | unverified | 200 | Retained |
| jorowalksontwo | [x.com](https://x.com/jorowalksontwo) | unavailable | 404 | Suppressed |
| Ketchup | [www.furaffinity.net](https://www.furaffinity.net/user/itsketchup/) | reachable | 200 | Retained |
| kyio_uwu | [x.com](https://x.com/kyio_uwu) | unverified | 200 | Retained |
| LashSleeper | [bsky.app](https://bsky.app/profile/lashsleeper.bsky.social) | profile-resolved | 200 | Gated |
| LashSleeper | [www.patreon.com](https://www.patreon.com/cw/lashsleeper) | unverified | 200 | Gated |
| LashSleeper | [x.com](https://x.com/LashSleeper) | unverified | 200 | Retained |
| LLivael | [ko-fi.com](https://ko-fi.com/lichtvonhell) | unverified | 403 | Retained |
| LLivael | [livonell.carrd.co](https://livonell.carrd.co/) | reachable | 200 | Gated |
| LLivael | [x.com](https://x.com/LLivael) | unverified | 200 | Retained |
| meowiyoru | [x.com](https://x.com/meowiyoru) | unverified | 200 | Retained |
| MolchiBerry | [x.com](https://x.com/MolchiBerry) | unverified | 200 | Retained |
| NiixARTs | [bsky.app](https://bsky.app/profile/niixarts.bsky.social) | profile-resolved | 200 | Retained |
| NiixARTs | [niixarts.itch.io](https://niixarts.itch.io/) | reachable | 200 | Retained |
| NiixARTs | [x.com](https://x.com/NiixARTs) | unverified | 200 | Retained |
| pinkc3metry | [x.com](https://x.com/pinkc3metry) | unverified | 200 | Retained |
| RykeTF | [bsky.app](https://bsky.app/profile/ryketf.bsky.social) | profile-resolved | 200 | Gated |
| scstrangevt | [bsky.app](https://bsky.app/profile/scstrangevt.bsky.social) | profile-resolved | 200 | Retained |
| scstrangevt | [strangeimmortalvt.carrd.co](https://strangeimmortalvt.carrd.co/) | reachable | 200 | Retained |
| scstrangevt | [vgen.co](https://vgen.co/scstrangevt) | reachable | 200 | Retained |
| Sealeaz | [www.tiktok.com](https://www.tiktok.com/@sealeaz) | unverified | 200 | Retained |
| Softcritterz | [x.com](https://x.com/SoftCritterz) | unavailable | 404 | Suppressed |
| SoulFullHyena | [x.com](https://x.com/soulfullhyena) | unverified | 200 | Retained |
| squish_box | [x.com](https://x.com/squish_box) | unverified | 200 | Retained |
| Tfiredoggo | [x.com](https://x.com/Tfiredoggo) | unverified | 200 | Retained |
| tikovka_pumpkin | [www.furaffinity.net](https://www.furaffinity.net/user/tikovkapumpkin/) | reachable | 200 | Retained |
| tikovka_pumpkin | [x.com](https://x.com/tikovka_pumpkin) | unavailable | 404 | Suppressed |
| Wahredpand89997 | [bsky.app](https://bsky.app/profile/wahredpanda89997.bsky.social) | profile-resolved | 200 | Retained |
| wolfspell | [bsky.app](https://bsky.app/profile/wolfspell.bsky.social) | profile-resolved | 200 | Gated |

