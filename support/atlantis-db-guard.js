"use strict";
// Fail-closed guard that keeps Atlantis off the Omerta Supabase project.
//
// The Omerta project ref is not a secret, but the repo no longer stores refs in
// plain text, so the built-in denylist keeps a SHA-256 digest of it instead.
// OMERTA_SUPABASE_PROJECT_REF (comma-separated) only ADDS refs to the denylist;
// leaving it unset or blank never disables the check.
const { createHash } = require("node:crypto");

const REF_LENGTH = 20;
const REF_PATTERN = /^[a-z0-9]{20}$/;
// sha256 of the Omerta Supabase project ref that used to be hard-coded here.
const BUILT_IN_DENIED_REF_DIGESTS = Object.freeze([
  "bfc1f21edd6d45acdc6722ff374e63f4664605148e72aa07943b558e97dbc43a",
]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

const digest = (value) => createHash("sha256").update(value).digest("hex");

function listRefs(value) {
  return String(value || "")
    .split(",")
    .map((ref) => ref.trim().toLowerCase())
    .filter(Boolean);
}

function deniedDigests(env) {
  const digests = new Set(BUILT_IN_DENIED_REF_DIGESTS);
  for (const ref of listRefs(env.OMERTA_SUPABASE_PROJECT_REF)) digests.add(digest(ref));
  return digests;
}

// Returns the Supabase project ref named by a Postgres or Supabase URL, or null.
function supabaseProjectRef(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || ""));
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  let match = /^(?:db\.)?([a-z0-9]{20})\.supabase\.(?:co|com|in|net)$/.exec(host);
  if (match) return match[1];
  if (/\.pooler\.supabase\.com$/.test(host)) {
    let user = "";
    try {
      user = decodeURIComponent(url.username).toLowerCase();
    } catch {
      return null;
    }
    match = /^[a-z_][a-z0-9_]*\.([a-z0-9]{20})$/.exec(user);
    if (match) return match[1];
  }
  return null;
}

function containsDeniedRef(text, digests) {
  const value = String(text || "").toLowerCase();
  for (let i = 0; i + REF_LENGTH <= value.length; i++) {
    const candidate = value.slice(i, i + REF_LENGTH);
    if (REF_PATTERN.test(candidate) && digests.has(digest(candidate))) return true;
  }
  return false;
}

// Throws unless databaseUrl provably points at a non-Omerta Supabase project.
// Error messages never include the URL or any project ref, so neither
// passwords nor project refs leak into logs.
function assertNotOmertaDatabase(databaseUrl, env = process.env) {
  const digests = deniedDigests(env);
  let url;
  try {
    url = new URL(String(databaseUrl || ""));
  } catch {
    throw new Error("Atlantis refuses to start: ATLANTIS_DATABASE_URL is not a valid URL");
  }
  if (containsDeniedRef(url.href, digests))
    throw new Error("Atlantis must not use the Omerta database");
  const ref = supabaseProjectRef(url.href);
  if (!ref) {
    const local =
      env.NODE_ENV !== "production" && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
    if (local) return null;
    throw new Error(
      "Atlantis refuses to start: cannot read a Supabase project ref from ATLANTIS_DATABASE_URL, so it cannot prove this is not the Omerta database",
    );
  }
  if (digests.has(digest(ref))) throw new Error("Atlantis must not use the Omerta database");
  const expected = listRefs(env.ATLANTIS_SUPABASE_PROJECT_REF)[0];
  if (expected && expected !== ref)
    throw new Error(
      "Atlantis refuses to start: ATLANTIS_DATABASE_URL does not point at the Supabase project named by ATLANTIS_SUPABASE_PROJECT_REF",
    );
  return ref;
}

module.exports = {
  assertNotOmertaDatabase,
  supabaseProjectRef,
  deniedDigests,
  BUILT_IN_DENIED_REF_DIGESTS,
};
