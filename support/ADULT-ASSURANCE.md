# Adult assurance modes

Atlantis stores an age-assurance decision, not identity documents. There are two
separate concepts:

- **Certified** assurance is the configured vendor flow (currently Didit when
  its production variables are present).
- **Layer 0** is a manual, in-person attestation issued by an authorized staff
  operator. It is deliberately not an Illicit ID trust score, does not upgrade
  a user's identity trust, and never turns on adult mode by itself.

Layer 0 grants are backend-only. A staff operator must already be signed in to
an account with `players.is_admin = true`, provide a reason, and choose a
bounded lifetime (the default is 30 days; the maximum is controlled by
`MANUAL_ADULT_VERIFICATION_MAX_DAYS`, capped at 365). The audit record stores
the operator account, issuer type, reason, partner identifier when applicable,
issue time, and expiry in the existing `age_verifications.metadata` JSON. ID
images, selfies, birth dates, and other documents are never accepted or saved.

Trusted partners use `issuerType: "trusted_partner"` and must be present in the
comma-separated, server-only `MANUAL_ADULT_VERIFICATION_PARTNERS` allowlist.
Their account IDs must also be listed in
`MANUAL_ADULT_VERIFICATION_PARTNER_ACCOUNTS`. This is still an operator-issued
grant; a third-party client cannot self-verify.

The staff routes are:

- `POST /api/admin/adult-verification/manual` with `accountId` (or an exact
  username/vanity), `issuerType`, `reason`, optional `partnerId`, and optional
  `durationDays`.
- `POST /api/admin/adult-verification/manual/revoke` with the target account
  and an optional reason.

Both routes require the normal authenticated session and staff authorization.
Responses identify the assurance method and `layer: "zero"`, while reporting
`trustScoreImpact: "none"`. The normal adult-session proof is still required
before restricted integrations or channels can be used.
