"use strict";

function casePayload(publicBase, row) {
  const payload = {
    event: "trust_case_queued",
    case_url: `${String(publicBase || "").replace(/\/$/, "")}/cases/${row.id}`,
    band: row.band,
  };
  assertNoSteam(payload);
  return payload;
}

function assertNoSteam(payload) {
  const text = JSON.stringify(payload);
  if (/\b7656119\d{10}\b/.test(text) || /STEAM_[0-5]:/i.test(text) || /\[U:1:\d+\]/.test(text)) {
    throw new Error("refusing to send a steam id");
  }
}

async function notify({ config, row, fetch, userAgent }) {
  const sent = { webhook: false, ingest: false };
  if (config.webhookUrl && config.publicBase) {
    const payload = casePayload(config.publicBase, row);
    const response = await fetch(config.webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": userAgent,
      },
      body: JSON.stringify(payload),
    });
    sent.webhook = Boolean(response && response.ok);
  }
  return sent;
}

module.exports = { casePayload, assertNoSteam, notify };
