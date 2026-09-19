# Illicit Corporation — product boundaries

The company site should explain the ecosystem without masquerading as one of its products. Omerta Chat and Atlantis Chat are separate worlds; neither is the default template for every future Illicit service.

## The three long-lived branches

- **`main`** is the corporate and developer entry point. It will gradually hold reusable contracts and neutral platform modules. The inherited backend is transitional and must not be advertised as a completed extraction.
- **`omerta`** is the experimental social and arcade product. Its optional adult features, wagers, and product-specific policies stay here.
- **`atlantis`** is an independent PG social and arcade product. Its account data and economy remain separate from Omerta's, even when interfaces and safe mechanics are shared.

Feature work belongs on a short-lived branch targeting one of those three branches. A change can be ported to another product only after its policy boundary and tests are reviewed. Avoid merging either entire product branch into `main`.

## Platform responsibilities

| Capability | Responsibility |
| --- | --- |
| Illicit ID | Identity links, wallet proof, and minimal scoped claims |
| Illicit API | Auditable server-side contracts for connected products |
| Faked CC | Payment experience and payment-to-entitlement orchestration |
| Resupply Locker | Game and server integration packages |
| LockLink | Future extension and plugin surface |
| Illicit AC | Game-integrity signals, not financial eligibility |

These names are product boundaries, not a reason to split every capability into a separate microservice. The current Node/Railway backend can be modularized in place before any infrastructure split is justified.

## Operating rules

1. A public page never contains a private API key, provider secret, or production database URL.
2. A linked identity is not proof of a balance, purchase, subscription, or trust score.
3. Payment confirmation, order settlement, and entitlement issuance are separate events. Earned arcade coins remain a separate economy.
4. Omerta-only adult and wager features never reach Atlantis through a shared module or public configuration response.
5. A downloadable integration kit does not imply that it has passed live-server validation.
6. A branch or deployment name never changes where production users' accounts live. Data migration requires its own reviewed plan.

The next code milestone is a modular shared API boundary: move neutral identity, integration, commerce, and entitlement contracts out of Omerta-specific routes while preserving the deployed behavior. The corporate site can be published in a separate mmm.page widget after its own origin and embed policy are ready.
