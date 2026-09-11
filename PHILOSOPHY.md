# Philosophy

> September 11, 2026: Atlantis development has resumed on the private `atlantis` branch. `main` remains Omerta. Atlantis runs from `apps/atlantis`, with an independent database, session secret and deployment. Existing Neocities and Tumblr pages remain Omerta until a separate release is verified. See `PRODUCTS.md` for current capabilities and deployment settings; the broader pitch below includes future work.

## Omerta Chat, Atlantis Chat, Illicit API & ResupplyLocker

Product scope, pitch narrative, and operating charter · September 10, 2026

This is a working product document, not a promise that every ambition is already implemented. It records the founder's direction, distinguishes prototype capabilities from verified releases, and gives future maintainers a basis for building independent instances. The pitch sections can become slides without turning the engineering caveats into marketing claims.

## 1. The Pitch: A Place to Play, Belong, and Build

People should be able to arrive for a game, return for their collection, and stay for their community. The project brings those activities into a recognizable window: games, identity, conversation, items, and a persistent virtual economy.

The long-term ambition is broader than an arcade. It is a social and gaming home with some of the familiarity of a game launcher, a community server, and an older personal web. It should feel underground and distinctive without making ordinary actions confusing or unreliable.

The immediate opportunity is narrower and more credible: make a small set of enjoyable activities work well, make earned items feel personal, and make the same useful tools available to another community without requiring that community to inherit our entire experiment.

We are not claiming to have replaced Discord, Skype, TeamSpeak, or Facebook. That comparison describes ambition, not present scale, feature parity, or proven demand.

## 2. The Product Family

| Product | Purpose | Boundary |
| --- | --- | --- |
| **Omerta Chat** | The original experimental social, arcade, and economy network; the place to explore deeper integrations and new ideas. | A useful default experience, with optional adult functionality strictly separated and verified. |
| **Atlantis Chat** | The same recognizable core window and supported games, curated for a fully non-adult network. | Its own deployment, accounts, economy, and operating responsibility. No adult mode, adult integrations, or wagering games. |
| **Illicit API** | The backend and integration foundation: identity, virtual currency, item ownership, audited actions, and provider connections. | Reusable contracts must not imply shared production data or universal endpoint availability. |
| **ResupplyLocker** | The distribution and adapter family connecting supported runtimes and hosting surfaces to an instance. | A package identifies a specific runtime and maturity level; a downloadable archive is not proof of live compatibility. |

One code repository can contain multiple products. It must not silently turn them into one live network. Reusing an item definition, interface component, or endpoint convention is different from sharing a wallet, session, database, or administrative credential.

### The Critical Atlantis Clarification

Atlantis is **not intended to be a separate simplified arcade with unrelated game implementations**. It should look and behave like an alternate Omerta window: familiar navigation, proportions, controls, inventory conventions, and the same supported game experience. Deep-blue branding, yellow-accented light mode, and the trident distinguish the instance; they do not justify rebuilding familiar interactions differently.

The existing Atlantis home concept is worth keeping. Omerta should inherit that home composition as well, with its zap identity and **Welcome to the Family** in place of **Below the Surface**. Game previews should reflect actual game presentation and the player's equipped cosmetics, not generic illustrations that imply a different game.

Parity means reusing the supported experience, not importing every feature. Atlantis excludes Pachinko, Roulette, Crash, adult integrations, the adult toggle, and related restricted mechanics. It uses a straightforward daily coin claim rather than the daily spinner. Profile Badges remain part of its collection.

## 3. The Problem We Are Solving

Gaming communities commonly split identity, conversation, play, collections, and tools across disconnected services. Small communities also inherit a second problem: ambitious custom software is difficult to operate, move, or understand once its original developer steps away.

Our response has two parts:

- **For players:** a coherent home where familiar actions and personal progression belong together.
- **For operators:** understandable, documented utilities that can be configured for a new instance without copying production secrets or reverse-engineering the original owner's setup.

The value is not the number of buttons on a page. It is whether the connections between those buttons are useful, trustworthy, and worth returning to.

## 4. The Experience We Want to Sell

The simplest player journey is:

**Arrive → Sign In → Play → Earn → Collect → Equip → Return**

Community and integrations deepen this journey when they are ready. They should not be prerequisites for enjoying the core.

- Earning is understandable. The server determines rewards; the browser does not invent balances.
- Spending is deliberate. Prices, ownership, and outcomes are clear before a purchase.
- Equipment has visible meaning. The collection, game, profile, and preview should agree about what is equipped.
- Returning is rewarding without being coercive. A missed day may reset a streak, not erase a player's collection.
- Familiarity compounds. Improvements should make the existing window better, not require everyone to relearn it each week.

CrabCoin is an in-product virtual progression system. This pitch does not introduce cash redemption, investment returns, a blockchain token, or interoperability with cryptocurrency. Any future change of that kind would be a separate product decision, not an implied property of today's wallet.

## 5. The Two-Network Strategy

Omerta and Atlantis should share useful engineering while making independent product decisions.

Omerta can try an idea sooner, behind an appropriate boundary. Atlantis adopts the version that fits its audience and has passed its own checks. This is a review process, not an automatic Tuesday-to-Thursday code copy.

The intended relationship is:

```text
Reviewed components, contracts, and item definitions
                  /                 \
        Omerta configuration     Atlantis configuration
        Omerta application       Atlantis application
        Omerta database          Atlantis database
        Omerta economy           Atlantis economy
```

This is a target architecture. It does not claim that today's two applications already use a fully extracted common frontend or identical backend contracts.

The products can compete on experience without competing over the same database. A good Atlantis feature can return to Omerta; a successful Omerta experiment need not become an Atlantis feature.

## 6. What Exists, and What Does Not Yet Exist

The repository is evidence of implementation, not evidence that every deployment or third-party callback has been exercised successfully.

| Area | Present Foundation | Remaining Qualification |
| --- | --- | --- |
| Omerta interface | Window-style navigation, arcade, profiles, inventory, shop/market, gallery, guide, chat, and settings code. | Each affected journey still needs release-specific regression checks. |
| Omerta integrations | Provider connections, emote tooling, and multiple game-adapter packages. | Provider approval, scopes, entitlements, and live runtime support vary. |
| Atlantis prototype | Independent server and schema, provider sign-in paths, daily claims, collection, equipment, library, and local practice games. | The simplified frontend and practice implementations do not yet satisfy the newly clarified Omerta parity requirement. |
| Atlantis collection | 80 reviewed standard arcade items plus five Atlantis originals, including two Profile Badges; ownership-checked equipment. | Reusing definitions does not transfer ownership or balances from Omerta. |
| Atlantis bonuses | B1 and Super Animal Royale bonuses are desired carry-over features. | They are not implemented in the standalone prototype merely because Omerta supports them. |
| Atlantis social play | A future direction consistent with the product family. | Chat, multiplayer, account linking, and verified skill-game coin rewards are not established features of the current standalone app. |
| Hosting layers | Thin iframe wrappers and a dedicated Atlantis wrapper generator. | The public page, actual application origin, assets, frame policy, and account flow must all be checked together. |
| Reuse | Shared conventions, local modules, manifests, helpers, and testable utilities. | Much of Omerta remains a large application; extraction is work to do, not a completed SDK. |

Historical test counts describe a particular commit. They are not a permanent certification of security, reliability, age suitability, or provider compatibility.

## 7. Atlantis 1.0: A Prototype Release, With an Honest Boundary

**Founder-declared launch date: Thursday, September 10, 2026.** This is the Atlantis 1.0 prototype milestone, not a claim of general availability or complete parity.

The founder reports that Railway and Supabase are running and connected. Some third-party API credentials are temporarily shared with Omerta; dedicated developer applications and endpoint configuration are planned. Those reports update the earlier setup discussion, but this document alone does not verify a live login, deployment identity, or successful Neocities publication.

The latest launch report also identifies a broken Neocities presentation and a mismatch between Atlantis's games and Omerta's. Those are concrete launch issues, not reasons to silently redefine the intended product as a smaller unrelated app.

### Launch Acceptance

Before calling the Neocities experience working:

1. Confirm the served application is Atlantis, connected to its own database and wallet—not an Omerta deployment renamed in a dashboard.
2. Verify the iframe targets the actual Atlantis HTTPS origin. All its scripts, styles, images, and route changes must resolve correctly.
3. Back up the existing Neocities entry page before replacing it. Publish the intended wrapper, not a frontend document whose asset paths depend on another directory.
4. Test both the embedded guest experience and the first-party account flow. The current wrapper intentionally opens account actions in a separate tab; do not call this a shared iframe session.
5. Confirm a real sign-in, daily claim, purchase, equipment change, and refresh preserve the correct account state.
6. Confirm forbidden Atlantis routes and APIs are unavailable, including direct requests—not only absent from menus.
7. Record the release commit, known gaps, and recovery procedure. Leave unavailable features clearly unavailable.

The date creates focus, not permission to bypass these checks. If a feature is not ready, describe the limitation. Do not expose the other network's database or restricted application to meet the date.

## 8. Shared Endpoints, Separate Authority

The desired convention is the same supported route shape under a different instance base URL. That makes clients and adapters easier to move.

However, changing only a Railway URL works **only when both instances implement the same contract**. An Omerta-specific account response, inventory model, private game API, or websocket event cannot be assumed to exist in the standalone Atlantis backend.

For each portable endpoint, document its method, path, authentication, request/response shape, error behavior, limits, and supported product/version. Unsupported operations must fail closed. No automatic fallback should send Atlantis traffic to Omerta when an endpoint is missing.

Temporary shared provider credentials are migration debt, not a shared economy. They can couple quotas, callback configuration, provider enforcement, and credential rotation. Record which credentials are shared and migrate them deliberately; never put their values in this document.

The migration order is:

1. Inventory provider applications, allowed callbacks, scopes, quotas, and the instances currently using them.
2. Create the dedicated developer applications where needed and register exact Atlantis callback URLs.
3. Configure Atlantis's provider variables, validate success/denial/replay behavior, and retain a rollback path.
4. Remove the old Atlantis references once verified. Do not revoke a credential still required by Omerta.

Database credentials, session-signing secrets, and privileged instance administration are separate concerns. Sharing a third-party application temporarily does not authorize sharing these boundaries. Callback path similarity also does not make OAuth providers interchangeable.

## 9. The Non-Negotiable Content Boundary

Omerta's default experience remains usable without adult mode. Restricted identities, links, language, rewards, and mechanics must not leak into its default discovery, guide, or game previews. Adult features require the appropriate verified access, not a frontend boolean alone.

Atlantis has no adult mode at all. Its release must not ingest `READEM.md`, route users into adult providers, or ship a hidden restricted experience waiting to be enabled. A shared source repository does not require a shared browser bundle.

A one-to-one visual relationship is compatible with a strict feature boundary. A one-to-one unfiltered bundle is not the goal.

Family-friendly positioning is a design commitment, not proof of child-safety compliance. Public conversation and user-generated media need appropriate reporting, moderation, privacy, and operator policies before expansion. Do not describe missing safeguards as solved by the theme or brand name.

## 10. Release Rhythm: Tuesday and Thursday

| Day | Product | Normal Release Focus |
| --- | --- | --- |
| Tuesday | Omerta Chat | Reviewed experiments, integration fixes, economy correctness, and focused QoL. |
| Thursday | Atlantis Chat | Compatible improvements, launch reliability, parity fixes, and a tightly curated stable experience. |

The next regular dates after this launch are **Tuesday, September 15** and **Thursday, September 17, 2026**. An exact deployment hour is not set here. This charter does not create an automatic deployment or scheduled task.

Use the days to structure review, not to force a feature through. A failed check moves a change out of the release; it does not become acceptable because it is Thursday.

The founder explicitly approved an immediate Omerta QoL exception for the current launch: Tumblr's reported return, cleaner header search controls, consistent sound and a volume slider, stopping off-screen Crash audio, and authentic equipment-aware game discovery. This exception should go into the current PR rather than waiting until Tuesday.

After the launch corrections, avoid major frontend redesigns. Preserve the common window, navigation, and learned interactions. Changes should be scoped to correctness, accessibility, responsiveness, performance, consistency, and useful small refinements. A future structural redesign requires its own explicit decision.

Security incidents, broken sign-in, corrupted balances, content-boundary failures, or a failed public entry page justify an off-cycle fix. Keep that fix narrow, verify it, and document it in both affected product records when necessary.

## 11. What a Release Must Prove

Every release should have an identifiable commit, product-specific notes, tests proportionate to its risk, and a known previous version to restore.

- **Identity:** login, logout, denied callbacks, and identity isolation behave correctly.
- **Economy:** the server controls prices and rewards; repeat requests cannot duplicate grants; failures do not partially debit a wallet.
- **Equipment:** ownership, selected items, game appearance, and previews agree. Cosmetics do not silently change game rules.
- **Interface:** desktop, portrait, keyboard access, scrolling, focus, contrast, and overlays remain usable.
- **Audio:** one documented effects volume, reliable mute, and no game-specific effects from inactive views. Music/provider player volume is a separate contract unless explicitly integrated.
- **Content:** Atlantis never enables excluded features; Omerta's default view does not inherit adult discovery accidentally.
- **Integrations:** a configured key, an implemented adapter, and a verified live integration are recorded as different states.
- **Recovery:** app rollback is known; database rollback compatibility is considered separately. Rolling back a frontend does not undo a ledger transaction.

## 12. The Utilities Are Products Too

The tools created while building the networks should remain understandable beyond the demo that first used them.

| Utility Family | Reusable Value | Extraction Rule |
| --- | --- | --- |
| Window shell and navigation | Familiar tabs, search, collapsible directories, focus and responsive layout. | Separate instance configuration from markup and interaction rules. |
| Home and game discovery | Recognizable welcome panel, accessible game tiles, equipment-aware previews. | Use real renderer/loadout inputs; no live reward simulation or background game audio for a thumbnail. |
| Catalog and item rendering | Stable IDs, consistent labels, shared visual geometry and filtering. | Share definitions where reviewed; keep ownership and balances instance-local. |
| Equipment and inventory | Predictable inspection, selection and persistence. | Document slot semantics, ownership checks, and unsupported item types. |
| Provider/emote tools | Normalized provider metadata, search, grouping, and large-list browsing. | Preserve entitlement checks, provenance, failure states, and applicable provider restrictions. |
| Hosting wrappers | Small entry pages on static hosts that display a maintained application. | Pin a trusted origin, validate messages, document account behavior, and provide an escape link. |
| Backend economy helpers | Auditable claims, purchases, idempotency and transaction boundaries. | Port the contract with its tests; never copy a production database as a template. |
| Game adapters | Practical bridges for specific runtimes. | Publish each runtime independently and state whether it is source-only, tested, or operationally verified. |
| Diagnostics and manifests | Repeatable checks and traceable downloadable artifacts. | Make prerequisites and failure meanings understandable to another operator. |

These are candidate reusable boundaries, not a claim that each is already a polished standalone library. Start extraction where duplication causes real bugs. Do not introduce a framework solely to make the architecture diagram look cleaner.

## 13. The Instance and Fork Contract

An instance should be reproducible without access to the original founder's personal accounts. The minimum operator package is:

1. A clear purpose, supported feature list, and excluded features.
2. Source version, runtime requirements, a lockfile, setup commands, and tests.
3. Environment variable names with safe placeholders; separate public URLs from secrets.
4. Fresh database installation instructions, versioned schema requirements, and a recovery plan.
5. Provider setup and exact callback documentation for that instance.
6. A feature/endpoint compatibility matrix, including guest, offline, and unsupported states.
7. Theme and identity configuration without unexplained hard-coded original-owner URLs.
8. Asset provenance, attribution, dependency notices, and an explicit source license when distribution is authorized.
9. Operational notes: moderation responsibility, retention choices, backups, cost assumptions, and known limitations.
10. A clean-install check that does not depend on an existing developer browser session or seeded production user.

The current operator rule keeps development SQL in `continued-dev.sql` outside Git. That private file must never be silently included in a public export. A future self-hosting package still needs reviewed, non-secret schema/install material: resolving that distribution gap is an explicit release gate, not permission to publish the private continuation file.

**Forkable is an engineering direction; open source is a distribution and licensing decision.** Omerta and Atlantis remain private for now. A future Atlantis public release should be a deliberately reviewed export, not a public fork exposing Omerta history, unrelated restricted modules, credentials, or private operational notes. Third-party artwork, logos, and emotes need their own rights review; owning the repository does not settle those rights.

## 14. Costs, Sustainability, and Success

Track Omerta and Atlantis separately, as if each operator had to justify the instance independently. Shared billing today must not hide the standalone cost tomorrow.

Maintain two views: actual paid invoices, and estimated independent-instance costs. Mark currency, billing interval, tax treatment if known, and whether a figure is paid, quoted, estimated, or unconfirmed. Do not count the same shared bill twice as an actual payment; a hypothetical independent allocation belongs in the estimate view.

The founder supplied SoundCloud Artist Pro at CAD 125/year and a current ChatGPT subscription figure of approximately CAD 25. Confirm the latter's billing interval before annualizing it. Provider API usage is not automatically included in an interactive AI subscription. Neither figure belongs in every fork's mandatory budget unless that fork actually needs the service.

Judge progress through evidence rather than invented traction:

- Can a first-time visitor reach a working activity without assistance?
- Do returning users choose to play, collect, and interact again?
- Do claims and purchases succeed without duplicate rewards or lost balances?
- Can operators identify a failed integration and disable it safely?
- Can a new instance be installed from the documented package?
- Are support burden, provider failures, operating costs, and accessibility defects becoming manageable?

Define measurement and consent before adding analytics. This document claims no user count, retention rate, revenue, funding, partnership, or performance target that has not been measured.

## 15. The Pivotal Decision

The project has reached the point where unrestricted feature accumulation will make every new instance harder to trust. The answer is not to erase Omerta's personality or turn Atlantis into an unrelated generic site.

Keep the common experience recognizable. Make product boundaries explicit. Treat the demos as places where useful software is exercised, documented, and eventually made portable. Protect the ability to experiment by reducing the cost of a failed experiment.

The near-term sequence is:

1. Repair the Atlantis entry page and establish the intended shared-window/game parity without importing excluded functionality.
2. Complete the approved Omerta launch QoL exception, including the matching welcome panel and authentic game discovery.
3. Verify the Atlantis 1.0 prototype's real supported journeys and publish its limitations alongside its release record.
4. Migrate temporary provider credentials and document actual endpoint compatibility.
5. Settle into Tuesday Omerta / Thursday Atlantis releases without weekly visual reinvention.
6. Extract and document proven utilities, then prepare a clean independent-instance export when licensing and operational requirements are ready.

The pitch to a player is a place worth returning to. The pitch to a community operator is a foundation they can understand and own. The promise to ourselves is to distinguish the two from the excitement of merely adding another feature.

## Repository References

- [Project overview](README.md) — broad Omerta scope; individual historical claims require checking against the implementation.
- [Atlantis implementation notes](apps/atlantis/README.md) — current standalone prototype, setup, and its known gaps; the parity direction above supersedes treating it as the final intended frontend.
- [Deployment layers](support/EMBED-LAYERS.md) — hosting-wrapper responsibilities and origin boundaries.
- [Distribution](support/DISTRIBUTION.md) — artifact packaging and runtime-specific release expectations.
- [Integration sources](support/integrations/README.md) — adapter contracts and server/client credential boundaries.
- [Development workflow](support/DEVELOPMENT.md) — repository checks and local development practices.

This charter changes when the product decision changes. Release notes and test evidence change when the code changes. Keep both; neither substitutes for the other.
