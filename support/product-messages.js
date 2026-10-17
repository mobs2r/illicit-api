'use strict';

function fill(template, vars) {
  return String(template || '').replace(/\{(\w+)\}/g, (_, key) => String(vars[key] ?? ''));
}

function recoveryEmail(product, { verificationCode = '', resetUrl = '', safeUrl = '', minutes = 30 } = {}) {
  const name = product.name;
  if (verificationCode) {
    return {
      subject: fill(product.messages.recoveryEmailSubjectVerify, { name }),
      text: fill(product.messages.recoveryEmailTextVerify, { name, code: verificationCode }),
      html: fill(product.messages.recoveryEmailHtmlVerify, { name, code: verificationCode })
    };
  }
  return {
    subject: fill(product.messages.recoveryEmailSubjectReset, { name }),
    text: fill(product.messages.recoveryEmailTextReset, { name, url: resetUrl, minutes }),
    html: fill(product.messages.recoveryEmailHtmlReset, { name, url: safeUrl, minutes })
  };
}

function recoverySms(product, code, minutes) {
  return fill(product.messages.recoverySms, { name: product.name, code, minutes });
}

function phoneSms(product, code, minutes) {
  return fill(product.messages.phoneSms, { name: product.name, code, minutes });
}

function applyProductSignInPolicy(snapshot, product) {
  const allowed = new Set(product.signInProviders);
  for (const [id, config] of Object.entries(snapshot?.providers || {})) {
    if (!config || id === 'local') continue;
    if (!allowed.has(id)) {
      config.enabled = false;
      config.productDisabled = true;
    }
  }
  snapshot.product = {
    id: product.id,
    domain: product.domain,
    locale: product.defaultLocale,
    locales: [...product.locales],
    signInProviders: [...product.signInProviders]
  };
  return snapshot;
}

function productAllowsSignIn(product, provider) {
  return provider === 'local' || product.signInProviders.includes(provider);
}

module.exports = {
  fill, recoveryEmail, recoverySms, phoneSms, applyProductSignInPolicy, productAllowsSignIn
};
