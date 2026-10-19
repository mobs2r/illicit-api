(() => {
  'use strict';
  const key = 'illicit_support_login';
  const parameter = new URL(location.href).searchParams.get('supportLogin');
  let nonce = '';
  try {
    if (/^[a-f0-9]{32}$/.test(parameter || '')) sessionStorage.setItem(key, JSON.stringify({ nonce: parameter, at: Date.now() }));
    const saved = JSON.parse(sessionStorage.getItem(key) || '{}');
    if (/^[a-f0-9]{32}$/.test(saved.nonce || '') && Date.now() - saved.at < 15 * 60 * 1000) nonce = saved.nonce;
  } catch { nonce = /^[a-f0-9]{32}$/.test(parameter || '') ? parameter : ''; }
  const active = !!nonce && !!window.opener;
  window.IllicitSupportLogin = {
    active,
    complete(token) {
      if (!active || !token || !window.opener || window.opener.closed) return false;
      window.opener.postMessage({ type: 'omerta-support-auth', nonce, token }, location.origin);
      try { sessionStorage.removeItem(key); } catch {}
      window.setTimeout(() => window.close(), 150);
      return true;
    }
  };
})();
