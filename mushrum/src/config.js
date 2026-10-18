export const PRODUCTS = Object.freeze([
  'omerta',
  'atlantis',
  'codcity',
  'gknuckle',
  'cs2',
  'vandambash',
  'vandamebash'
]);

const PRODUCT_ENV = Object.freeze({
  omerta: 'OMERTA',
  atlantis: 'ATLANTIS',
  codcity: 'CODCITY',
  gknuckle: 'GKNUCKLE',
  cs2: 'CS2',
  vandambash: 'VANDAMBASH',
  vandamebash: 'VANDAMEBASH'
});

export function consentSecretEnv(product) {
  const suffix = PRODUCT_ENV[product];
  if (!suffix) return '';
  return `MUSHRUM_CONSENT_SECRET_${suffix}`;
}

// Fail closed. Only an explicit truthy value turns the default to shared.
export function parseDefaultShare(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

export function loadConfig(env = process.env) {
  const port = Number(env.PORT || 3000);
  const consentSecrets = {};
  for (const product of PRODUCTS) {
    consentSecrets[product] = String(env[consentSecretEnv(product)] || '');
  }
  return {
    port: Number.isInteger(port) && port > 0 ? port : 3000,
    databaseUrl: String(env.MUSHRUM_DATABASE_URL || ''),
    readerDatabaseUrl: String(env.MUSHRUM_READER_DATABASE_URL || ''),
    dashAdminHash: String(env.MUSHRUM_DASH_ADMIN_HASH || ''),
    defaultShare: parseDefaultShare(env.MUSHRUM_CLOUD_DEFAULT_SHARE),
    auditPepper: String(env.MUSHRUM_AUDIT_PEPPER || ''),
    consentSecrets,
    inlineCron: env.MUSHRUM_INLINE_CRON !== '0',
    secureCookies: env.NODE_ENV === 'production',
    bodyLimit: 16 * 1024
  };
}
