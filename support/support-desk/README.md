# Illicit support desk

`https://illicit.up.railway.app/support/desk` is the private support interface
embedded by illicit.page. Sign in with an existing Omerta account. Verified
owner/admin accounts get **Staff inbox**, the status filter, **Assign to me**,
replies, close and reopen controls. Display names never grant staff access.

Each ticket is its own private conversation, not a public Omerta chat room.
Guest access is a random browser-held capability, hashed in Postgres. Signing
in links only that browser's guest tickets to the verified account and removes
their guest capability. Keep browser storage to revisit unlinked guest tickets.
Support messages reuse the existing chat term filter, account restrictions and
owned-emote resolver. Guest names are unverified; account and staff labels are
server-assigned. Transcripts are rendered as text, never user-supplied HTML.

All `/api/support/*` data is private/no-store. Requests use an explicit bearer
session or `X-Support-Guest`, never tokens in a URL. Sign-in reuses the full
Omerta login/MFA flow in a same-origin popup; the handoff checks origin, popup
identity and a one-time random nonce. The corporate host never receives tokens
or ticket bodies. If iframe storage is restricted, use the standalone link.

Tickets and messages persist in `support_desk_tickets` / `support_desk_messages`.
The migration runs through `npm run migrate` in Railway's existing predeploy,
not at API boot. RLS denies public/anon/authenticated access; the trusted
`omerta_app` role uses explicit API ownership checks. No new role or credential
is needed. Guest and account sends are bounded and rate limited; request UUIDs
make ticket creation and message retries idempotent. Status changes are stored
as system messages. No email transport or email collection is added.

Test: `node --test support/support-desk.test.js` (also included in `npm test`).
