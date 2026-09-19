# Illicit Corporation commerce architecture

Status: Phase 1 audit, Phase 2/3 gated implementation, and an initial Phase 4 operator billing screen (September 2026). This is an engineering boundary document, not a tax, payments, custody, or regulatory opinion.

## Current map

| Layer | Existing implementation | Remaining gap |
| --- | --- | --- |
| Illicit ID | `server.js` owns local/OAuth identities, account linking/unlinking, sessions, TOTP, profile privacy, age assurance, and now one-use SIWE wallet proof with owner-only chain/last-verification metadata. New wallet identities are private on profiles unless their owner opts in. | Scoped claims still need a dedicated contract; financial history must stay out of identity and anti-cheat claims. |
| Arcade economy | `players.balance`, `transactions`, `user_inventory`, shop rotation, market/trade, games, rewards, and bonds use server-side PostgreSQL transactions. | These are game-currency records, not fiat accounting, purchased credits, or a general entitlement service. Never equate a coin balance with a financial balance. |
| Payments/donations | External tip links; chain-matched Crypto Ball donation quotes and independently verified BTC/ETH/SOL receipts; a gated order/checkout/settlement/ledger kernel. Stripe, PayPal, and Coinbase entries are OAuth *identity connections*, not payment processors. | No operational refund/reversal workflow, provider webhook inbox, or finance-grade reconciliation. A donation receipt cannot be treated as a checkout payment for another product. |
| Resupply Locker | Downloadable connectors, user-scoped WEBFISHING integration tokens, server-authoritative game events, plus owner-scoped server credentials, plan entitlements, and a capability check. | Usage metering and production connector rollout remain incomplete. The older global API secret is not a customer license. |
| LockLink/marketplace | Existing Arcade item market and trade code. | No publisher product, version/license entitlement, fee allocation, refund or payout liability. Do not reuse the Arcade item market as financial accounting. |
| Frontends | Omerta and isolated Atlantis render account/game features. Omerta now has a gated `/?billing` Faked CC/Resupply operator view using shared Illicit API contracts and the regular iframe route relay. | The view is not a general wallet/payment console. Atlantis must not import Omerta's adult/game-money features. |
| Events/admin | Domain-specific events and staff APIs, plus a durable commerce outbox, admin order view, anomaly overview, and audited entitlement revocation. | Outbox delivery, payment reconciliation workflow, refunds, and finance adjustments remain incomplete. |

The root server remains the shared modular Node/Railway backend. `support/atlantis` is isolated, with its own database and no commerce migration in this pass. The duplicate root schema bootstrap blocks in `server.js` and the broad global `/api/private/*` credential are migration risks: commerce should not copy either pattern.

## Ownership boundaries

```text
Illicit ID: identity, verified wallet ownership, scoped assurance claims
          │ account_id only
          ▼
Illicit API / commerce: products → offers → orders → verified payments
          │                           ↘ immutable ledger + audit outbox
          └→ entitlements / licenses → product-specific capability checks
                                           ├─ Resupply Locker adapter
                                           ├─ LockLink install authorization
                                           ├─ game server fulfillment
                                           └─ Omerta / Atlantis presentation
Faked CC: consumer-facing quotes, checkout, receipts, transaction history
Illicit AC: anti-cheat signals only; no wallet balance or purchase-score feed
```

Faked CC presents commerce but does not own canonical order state. Resupply and games consume only scoped entitlements or fulfillment events. Illicit ID may attest `wallet_verified` but never expose transaction history as a general profile/anti-cheat claim.

The current implementation stays in the existing modular server: `support/commerce.js` holds credential and settlement rules, `support/commerce/crypto-transfer-provider.js` implements the first payment-provider contract, `support/crypto-donations.js` verifies chain data, and `server.js` owns authenticated HTTP orchestration and short PostgreSQL transactions. The SQL migration owns durable state. The first Faked CC screen in `support/faked-cc/` calls these APIs without processor-specific writes in the frontend. A separate service is not justified yet.

## Minimal kernel entities

- `commerce_products`: owner application, slug, descriptive metadata, active state. No processor ID on the product.
- `commerce_offers`: product, exact integer USD cents, billing period, entitlement key, availability. Pricing is operator-configured, not hardcoded in a frontend.
- `commerce_orders`: customer account, immutable offer/price snapshot, idempotency key, pending/settled/refunded state.
- `commerce_payment_intents` and `commerce_payments`: provider/rail, exact quote and expiry, independently verified external reference, settlement status. One external transaction may settle only one intent globally.
- `commerce_ledger_entries`: immutable, balanced lines with transaction/correlation IDs and typed accounts; corrections are reversing entries.
- `commerce_entitlements`: account or operator/server scope, feature key, valid interval, source order/grant, revocation. Capability checks read this table, never the payment row.
- `commerce_event_outbox`: versioned, sanitized events written inside the order transaction; a separate publisher can retry without duplicate fulfillment.
- `commerce_operator_servers`: the first Resupply operator scope. A server credential is scoped, hashed, rotatable, and not the root API secret. Billing-account and usage-meter tables are **not implemented yet**; they require a concrete non-exploitative pricing and retention policy before adding schema.

Later phases add refunds, subscriptions with renewal state, provider webhooks/inbox, marketplace publishers and payout liabilities, purchased/promotional credits, and reconciled creator shares. They should use the same order/entitlement/ledger core, not new product-specific balance fields.

## Lifecycle and API contract

1. `GET /api/commerce/products` returns the available Resupply offer and supported payment chains only when all checkout gates are open.
2. `POST /api/me/commerce/checkouts` accepts `{offerId, serverId, idempotencyKey, chain}` from an authenticated Illicit ID. The server snapshots price and creates a pending order/payment intent. An account cannot choose its own price, entitlement, or owner. Retrying the same key and selection returns the original exact quote, including after a concurrent insert race; an expired or settled quote cannot be replayed as payable.
3. Faked CC presents the server quote. A browser return URL is informational only. A signed processor webhook or independently verified blockchain transaction settles the payment. The provider adapter validates amount, currency, recipient, chain, confirmations, quote window, and globally unique external reference.
4. Settlement atomically records the payment, balanced ledger lines, an entitlement, and a sanitized outbox event. Retries return the original result; a different order cannot reuse the transaction.
5. `GET /api/me/commerce/orders` and `GET /api/me/commerce/entitlements` expose only the caller's data. `GET /api/integrations/resupply/capabilities` returns active `resupply.*` feature keys and expiry to the scoped server credential; its legacy `capabilities.pro` and `proUntil` fields remain for older connectors. It never returns orders, payments, or wallet details.
6. Future refund/chargeback handling must create a reversing ledger group and adjust the entitlement under a documented policy; it must not delete the original payment or grant. This workflow is **not implemented yet**.

Candidate outbox events: `commerce.checkout.created.v1`, `commerce.order.settled.v1`, `entitlement.granted.v1`, `entitlement.revoked.v1`. They carry IDs and feature keys, not wallet balances, billing addresses, private keys, or full payment-provider payloads.

## First paid slice and activation gates

The first Resupply Locker plan is a 30-day **prepaid operator license** at the operator-approved **$5 USD**, renewable by another checkout, not an automatic subscription. The code uses independently verified BTC/ETH/SOL exact quotes. A server credential is generated once, persisted only as a hash, and may be rotated. The capability endpoint accepts only that scoped credential, never the global API secret. Checkout is gated by `RESUPPLY_OPERATOR_CHECKOUT_ENABLED=true`, active product/offer database flags, **and** a configured paid-commerce receiving address for the selected chain. These addresses are intentionally separate from the user-supplied donation addresses and remain blank pending the operator's explicit choice. All gates remain off pending a real paid staging transaction and reconciliation. An operator registering a server label is not proof of external server ownership: possession of the scoped credential in a deployed connector is the operational proof. Do not advertise a recurring charge or live payment while these gates remain closed.

Implemented API surface:

- `GET /api/commerce/products` — available server offers only.
- `GET/POST /api/me/commerce/servers` and `POST /api/me/commerce/servers/:id/rotate` — owner-scoped server records and one-time credential issuance.
- `POST /api/me/commerce/checkouts` — authenticated, idempotent order and chain quote; accepts `{offerId, serverId, idempotencyKey, chain}`. No client price or entitlement fields.
- `POST /api/me/commerce/orders/:id/verify` — independently fetches a finalized matching chain transfer; atomically records global transaction claim, payment, balanced ledger movement, entitlement and outbox events. Accepts `{transactionId}` only.
- `GET /api/me/commerce/orders`, `GET /api/me/commerce/entitlements` — caller-owned billing history and access.
- `GET /api/integrations/resupply/capabilities` — `Authorization: Bearer resupply_v1_...` returns active Resupply entitlements and expiries, plus the backward-compatible `pro` boolean and expiry. The generic Node connector can call this with **only** the scoped credential; broad `/api/private/*` economy operations still require the root API key.
- `GET /api/admin/commerce/overview`, `/api/admin/commerce/orders`, and `/api/admin/commerce/reconciliation` — administrator-only counts, queued outbox events, recent orders and structural settlement anomalies.
- `POST /api/admin/commerce/entitlements/:id/revoke` — audited administrator-only access revocation with a required reason. It does **not** send or record a refund; the original order, payment and ledger remain intact.

The one-use transfer registry spans donation rewards and paid checkout. Each order grants one 30-day entitlement. A second successful purchase extends from the current expiration rather than overlapping it. An administrator can revoke access with an immutable audit record; this is distinct from returning funds. The outbox is durable but **not yet delivered to a downstream event bus**; the live Resupply capability check reads canonical entitlements. Refunds/chargebacks, processor webhook inbox, and reconciliation workflow remain future work. The `/?billing` Faked CC view can register/rotate server credentials and display access/orders now, but it hides checkout while the backend gates are closed; it does not prove the live payment path. `/billing` only redirects to the query route for old links.

Native-chain quotes use integer atomic-unit rounding and a small unique amount marker; the amount sent can be marginally above the $5 offer price. The quote must display the exact native amount before a customer transfers funds. The ledger records the contracted $5 order value, not yet a separately reconciled FX/rounding gain. This is another reason the live checkout gate remains closed until finance and refund handling are reviewed. Bitcoin confirmation delays beyond the quote/grace window can leave a transfer unclaimable; a production invoice-address or payment-processor adapter is preferable before accepting general traffic.

`support/commerce-schema-smoke.sql` exercises a complete order/payment/ledger/entitlement shape inside an explicit transaction and rolls it all back. It has passed on the Omerta database with zero persisted smoke servers. It is **not** a live chain-payment test and does not clear the launch gates.

For a later true recurring subscription, add an explicit renewal schedule, provider mandate, retry/grace policy, cancellation, proration, refund rules, and invoice history. A UI label must not promise recurring billing before those exist.

## Threat and compliance checkpoints

- Replay: one-use SIWE nonce; one external payment reference globally; idempotent checkout and fulfillment keys.
- Forgery: no browser-supplied “paid” state; raw signed webhook verification before JSON parsing; independently query public chains; never trust a transaction hash alone.
- Concurrency: verify external state before a short row-locked database transaction; unique constraints defend races; lock order consistently.
- Precision: USD in integer cents; crypto in integer atomic units; exchange rates as decimal strings; no JavaScript float for settlement.
- Separation: Arcade coins are not refundable payment balances; purchased/promotional credits need distinct buckets and explicit transfer restrictions.
- Revocation: expire capabilities at `valid_until`; refund/chargeback uses explicit reversal and audit, never silent record deletion.
- Abuse: coupon/referral/self-dealing limits, marketplace payout holds, sanctions/AML/tax/money-transmission review, consumer disclosures, and custody assessment are required before enabling those surfaces. No fake compliance flags.
- Privacy: first-party minimal conversion telemetry; no financial history in public events, profiles, or Illicit AC.

## Migration sequence

1. SIWE, donation receipts, and private database permissions are implemented. The operator-supplied Reown Project ID is configured on Omerta Railway with deployment skipped. Before releasing wallet sign-in, deploy the reviewed code, allowlist the iframe's actual `https://illicit.up.railway.app` origin in Reown (the `https://omerta.chat` Neocities wrapper alone is insufficient), and run a real wallet sign-in/link/unlink smoke test. Reown reports allowlist changes can take up to 15 minutes.
2. Add the commerce kernel and private migration without changing Arcade balance paths. Backfill nothing from gameplay `transactions`.
3. Configure an operator-approved offer price and scoped server registration, then exercise full quote → verified payment → entitlement → connector check on a staging account before accepting live charges.
4. Expand the initial Faked CC operator UX and add provider-specific webhook inboxes behind feature gates. Reconcile against provider records; test duplicate, under/overpaid, late, refunded, and disputed cases.
5. Only then expand to marketplace/game/creator billing and accounting exports.

Rollback can disable new checkout creation while retaining immutable receipts, orders, ledger, and entitlements for reconciliation. Never roll back by deleting financial history.
