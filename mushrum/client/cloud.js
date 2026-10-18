// Drop-in helpers for sister services and Mushrum Cloud operators.
// No dependencies. Do not log steam ids, notes, or bearer tokens.

const ADVISORY = 'Trust shown here is advisory. Use it for human review. It is not an automatic ban.';

async function send(url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error || 'mushrum_request_failed');
    error.status = response.status;
    error.code = body.error || 'error';
    throw error;
  }
  return body;
}

export function createCloudClient({ baseUrl, apiKey }) {
  const root = String(baseUrl || '').replace(/\/$/, '');
  return {
    advisory: ADVISORY,
    lookup(steamId64) {
      return send(`${root}/v1/cloud/lookup`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ steamId64: String(steamId64) })
      });
    }
  };
}

export function createConsentClient({ baseUrl, product, secret }) {
  const root = String(baseUrl || '').replace(/\/$/, '');
  const headers = {
    authorization: `Bearer cs_${product}.${secret}`,
    'content-type': 'application/json'
  };
  const accountQuery = (productAccountId) => `productAccountId=${encodeURIComponent(productAccountId)}`;
  return {
    getSharing(productAccountId) {
      return send(`${root}/v1/sharing?${accountQuery(productAccountId)}`, { headers });
    },
    operatorView(productAccountId) {
      return send(`${root}/v1/sharing/operator-view?${accountQuery(productAccountId)}`, { headers });
    },
    setSharing(productAccountId, mushrumCloud) {
      return send(`${root}/v1/sharing`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ productAccountId, mushrumCloud: mushrumCloud === true })
      });
    },
    appeal(productAccountId, note) {
      return send(`${root}/v1/sharing/appeal`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ productAccountId, note: String(note || '') })
      });
    }
  };
}
