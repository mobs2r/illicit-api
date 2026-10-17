'use strict';

const { spawn } = require('child_process');
const path = require('path');
const deployedProduct = require('./deployed-product');
const signInProviders = new Set(deployedProduct.signInProviders);

const root = path.resolve(__dirname, '..');
const port = 32000 + (process.pid % 1000);
const baseUrl = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server.js'], {
  cwd: root,
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(port),
    API_BASE_URL: baseUrl,
    FRONTEND_URL: baseUrl,
    WALLETCONNECT_PROJECT_ID: 'smoke-wallet-project',
    GOOGLE_CLIENT_ID: 'smoke-google-client',
    GOOGLE_CLIENT_SECRET: 'smoke-google-secret',
    GOOGLE_CALLBACK_URL: baseUrl,
    DISCORD_CLIENT_ID: 'smoke-discord-client',
    DISCORD_CLIENT_SECRET: 'smoke-discord-secret',
    YANDEX_CLIENT_ID: 'smoke-yandex-client',
    YANDEX_CLIENT_SECRET: 'smoke-yandex-secret',
    VK_CLIENT_ID: '123456',
    TELEGRAM_BOT_TOKEN: '123456789:AAFakeTokenForTestsOnly',
    TELEGRAM_BOT_USERNAME: 'vandam_login_bot',
    BATTLENET_CLIENT_ID: 'smoke-battlenet-client',
    BATTLENET_CLIENT_SECRET: 'smoke-battlenet-secret',
    OSU_CLIENT_ID: '12345',
    OSU_CLIENT_SECRET: 'smoke-osu-secret',
    STRAVA_CLIENT_ID: '67890',
    STRAVA_CLIENT_SECRET: 'smoke-strava-secret',
    BITBUCKET_CLIENT_ID: 'smoke-bitbucket-client',
    BITBUCKET_CLIENT_SECRET: 'smoke-bitbucket-secret',
    PATREON_CLIENT_ID: 'smoke-patreon-client',
    PATREON_CLIENT_SECRET: 'smoke-patreon-secret',
    TIKTOK_CLIENT_KEY: 'smoke-tiktok-key',
    TIKTOK_CLIENT_SECRET: 'smoke-tiktok-secret',
    RIOT_CLIENT_ID: 'smoke-riot-client',
    RIOT_CLIENT_SECRET: 'smoke-riot-secret',
    GITLAB_CLIENT_ID: 'smoke-gitlab-client',
    GITLAB_CLIENT_SECRET: 'smoke-gitlab-secret',
    DIGITALOCEAN_CLIENT_ID: 'smoke-digitalocean-client',
    DIGITALOCEAN_CLIENT_SECRET: 'smoke-digitalocean-secret',
    HEROKU_CLIENT_ID: 'smoke-heroku-client',
    HEROKU_CLIENT_SECRET: 'smoke-heroku-secret',
    LINKEDIN_CLIENT_ID: 'smoke-linkedin-client',
    LINKEDIN_CLIENT_SECRET: 'smoke-linkedin-secret',
    ENTRA_CLIENT_ID: 'smoke-entra-client',
    ENTRA_CLIENT_SECRET: 'smoke-entra-secret',
    SLACK_CLIENT_ID: 'smoke-slack-client',
    SLACK_CLIENT_SECRET: 'smoke-slack-secret',
    ATLASSIAN_CLIENT_ID: 'smoke-atlassian-client',
    ATLASSIAN_CLIENT_SECRET: 'smoke-atlassian-secret',
    STRIPE_CONNECT_CLIENT_ID: 'smoke-stripe-client',
    STRIPE_CONNECT_CLIENT_SECRET: 'smoke-stripe-secret',
    PAYPAL_CLIENT_ID: 'smoke-paypal-client',
    PAYPAL_CLIENT_SECRET: 'smoke-paypal-secret',
    COINBASE_CLIENT_ID: 'smoke-coinbase-client',
    COINBASE_CLIENT_SECRET: 'smoke-coinbase-secret',
    PINTEREST_CLIENT_ID: 'smoke-pinterest-client',
    PINTEREST_CLIENT_SECRET: 'smoke-pinterest-secret',
    LINE_CLIENT_ID: 'smoke-line-client',
    LINE_CLIENT_SECRET: 'smoke-line-secret',
    APPLE_CLIENT_ID: 'smoke.apple.service',
    APPLE_CLIENT_SECRET: 'smoke-apple-signed-jwt',
    BUNGIE_CLIENT_ID: 'smoke-bungie-client',
    BUNGIE_CLIENT_SECRET: 'smoke-bungie-secret',
    EVE_CLIENT_ID: 'smoke-eve-client',
    EVE_CLIENT_SECRET: 'smoke-eve-secret',
    HUGGINGFACE_CLIENT_ID: 'smoke-huggingface-client',
    HUGGINGFACE_CLIENT_SECRET: 'smoke-huggingface-secret',
    NETLIFY_CLIENT_ID: 'smoke-netlify-client',
    NETLIFY_CLIENT_SECRET: 'smoke-netlify-secret',
    LINEAR_CLIENT_ID: 'smoke-linear-client',
    LINEAR_CLIENT_SECRET: 'smoke-linear-secret',
    SCHOOL42_CLIENT_ID: 'smoke-school42-client',
    SCHOOL42_CLIENT_SECRET: 'smoke-school42-secret',
    NAVER_CLIENT_ID: 'smoke-naver-client',
    NAVER_CLIENT_SECRET: 'smoke-naver-secret',
    KAKAO_CLIENT_ID: 'smoke-kakao-client',
    KAKAO_CLIENT_SECRET: 'smoke-kakao-secret',
    SALESFORCE_CLIENT_ID: 'smoke-salesforce-client',
    SALESFORCE_CLIENT_SECRET: 'smoke-salesforce-secret',
    NOTION_CLIENT_ID: 'smoke-notion-client',
    NOTION_CLIENT_SECRET: 'smoke-notion-secret',
    BOX_CLIENT_ID: 'smoke-box-client',
    BOX_CLIENT_SECRET: 'smoke-box-secret',
    DROPBOX_CLIENT_ID: 'smoke-dropbox-client',
    DROPBOX_CLIENT_SECRET: 'smoke-dropbox-secret',
    ETSY_CLIENT_ID: 'smoke-etsy-client',
    ETSY_CLIENT_SECRET: 'smoke-etsy-secret',
    DIDIT_AGE_API_KEY: 'smoke-didit-api-key',
    DIDIT_AGE_WORKFLOW_ID: '11111111-2222-3333-4444-555555555555',
    DIDIT_AGE_WEBHOOK_SECRET: 'smoke-didit-webhook-secret',
    AGE_VERIFICATION_ALLOW_SELF_ATTESTATION: 'false',
    RAILWAY_GIT_BRANCH: 'smoke-check',
    RAILWAY_GIT_COMMIT_SHA: '0123456789abcdef',
    ALLOWED_ORIGINS: 'https://allowed-smoke.example',
    EMBED_ALLOWED_ORIGINS: 'https://relay-smoke.example',
    DATABASE_URL: 'postgresql://invalid:invalid@127.0.0.1:1/invalid',
    SUPABASE_DB_URL: '',
    POSTGRES_URL: '',
    API_SECRET: 'smoke-api-secret-0000000000000000',
    SESSION_SECRET: 'smoke-session-secret-000000000000'
  },
  stdio: ['ignore', 'ignore', 'ignore']
});

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitForServer() {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Smoke server exited with code ${child.exitCode}`);
    try {
      await fetch(`${baseUrl}/health`);
      return;
    } catch (err) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  throw new Error('Smoke server did not become reachable');
}

async function stopServer() {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise(resolve => child.once('exit', resolve)),
    new Promise(resolve => setTimeout(resolve, 2500))
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function run() {
  await waitForServer();
  const unsignedKick = await fetch(`${baseUrl}/webhooks/kick`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sender: { identity: { badges: [{ type: 'subscriber' }] } } })
  });
  assert(unsignedKick.status === 401, 'Kick webhook must reject unsigned subscription claims before database access');
  const allowed = await fetch(`${baseUrl}/api/auth/config`, {
    headers: { Origin: 'https://allowed-smoke.example' }
  });
  const allowedBody = await allowed.text();
  assert(allowed.status === 200, `Expected public auth config 200, received ${allowed.status}`);
  assert(!/(?:chaster|e621|lovense|pishock)/i.test(allowedBody), 'Public auth config exposed an adult provider');
  const authConfig = JSON.parse(allowedBody);
  assert(authConfig.product?.id === deployedProduct.id, 'Auth config did not name this product');
  assert((authConfig.providers?.wallet?.enabled === true) === signInProviders.has('wallet'), 'Wallet sign-in did not follow this product allowlist');
  if (signInProviders.has('wallet')) {
    const walletChallenge = await fetch(`${baseUrl}/api/auth/wallet/challenge`, {
      method: 'POST',
      headers: { Origin: 'https://allowed-smoke.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: '0x0000000000000000000000000000000000000001', chainId: 1 })
    });
    assert(walletChallenge.status === 200, `Expected SIWE challenge 200, received ${walletChallenge.status}`);
    const siwe = await walletChallenge.json();
    assert(siwe.message.startsWith('allowed-smoke.example wants you to sign in with your Ethereum account:'), 'SIWE did not bind the trusted browser origin');
    assert(siwe.message.includes('URI: https://allowed-smoke.example'), 'SIWE URI did not bind the trusted browser origin');
    const invalidProof = await fetch(`${baseUrl}/api/auth/wallet/verify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: siwe.challengeId, message: 'tampered', signature: '0x' })
    });
    assert(invalidProof.status === 400, 'A tampered SIWE challenge was accepted');
    const replayedProof = await fetch(`${baseUrl}/api/auth/wallet/verify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: siwe.challengeId, message: siwe.message, signature: '0x' })
    });
    assert(replayedProof.status === 400, 'A rejected SIWE challenge was not consumed');
  } else {
    const walletChallenge = await fetch(`${baseUrl}/api/auth/wallet/challenge`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: '0x0000000000000000000000000000000000000001', chainId: 1 })
    });
    assert(walletChallenge.status === 404, 'Wallet sign-in stayed available on a product that does not offer it');
  }
  assert(authConfig.recovery?.recoveryKeys === true, 'One-time recovery keys are not advertised');
  assert(authConfig.recovery?.emailEnabled === false, 'Email recovery enabled without a configured sender');
  assert(authConfig.recovery?.smsEnabled === false, 'SMS recovery enabled without a configured provider');
  assert(authConfig.providers?.google?.callbackUrl === `${baseUrl}/auth/google/callback`, 'OAuth callback fallback did not repair a homepage callback');

  const ageProvidersResponse = await fetch(`${baseUrl}/api/adult-verification/providers`);
  assert(ageProvidersResponse.status === 200, `Expected age-provider catalog 200, received ${ageProvidersResponse.status}`);
  const ageProviders = await ageProvidersResponse.json();
  assert(ageProviders.certifiedRequired === true && ageProviders.selfAttestationEnabled === false, 'Production-style age-provider catalog allowed self-attestation');
  assert(ageProviders.providers?.length === 1 && ageProviders.providers[0]?.id === 'didit', 'Configured Didit adapter was not exposed in the age-provider chooser');
  assert(!JSON.stringify(ageProviders).includes('smoke-didit'), 'Age-provider catalog exposed a server credential');
  for (const provider of ['steam', 'google', 'discord', 'yandex', 'vk', 'telegram', 'battlenet', 'osu', 'strava', 'bitbucket', 'patreon', 'tiktok', 'riot', 'gitlab', 'digitalocean', 'heroku', 'linkedin', 'entra', 'slack', 'atlassian', 'stripe', 'paypal', 'coinbase', 'pinterest', 'line', 'apple', 'bungie', 'eve', 'huggingface', 'netlify', 'linear', 'school42', 'naver', 'kakao', 'salesforce', 'notion', 'box', 'dropbox', 'etsy']) {
    const config = authConfig.providers?.[provider];
    const offered = signInProviders.has(provider);
    assert((config?.enabled === true) === offered, `${provider} enablement did not follow the ${deployedProduct.id} sign-in list`);
    if (provider !== 'steam') assert(config?.callbackUrl === `${baseUrl}/auth/${provider}/callback`, `${provider} callback fallback is incorrect`);
  }
  const blockedProvider = signInProviders.has('vk') ? 'google' : 'vk';
  const blocked = await fetch(`${baseUrl}/auth/${blockedProvider}`, { redirect: 'manual' });
  assert(blocked.status === 302, `${blockedProvider} should redirect instead of starting`);
  assert(new RegExp(`${blockedProvider}_not_configured`).test(blocked.headers.get('location') || ''), `${blockedProvider} redirect did not explain that it is unavailable`);
  for (const provider of ['stripe', 'paypal', 'coinbase', 'linear', 'notion', 'dropbox', 'etsy']) {
    assert(authConfig.providers?.[provider]?.linkOnly === true, `${provider} must stay account-link-only`);
  }
  assert(authConfig.providers?.riot?.approvalRequired === true, 'Riot RSO approval requirement is not surfaced');
  assert(authConfig.providers?.coinbase?.approvalRequired === true, 'Coinbase client approval requirement is not surfaced');
  for (const provider of ['psn', 'wechat']) {
    assert(authConfig.providers?.[provider]?.enabled === false, `${provider} must stay disabled until its partner or SDK flow is real`);
  }
  assert(allowed.headers.get('cache-control') === 'no-store', 'API response was cacheable');
  for (const profilePath of ['/api/public/profile/username/smoke', '/api/public/profile/id/smoke', '/api/public/profile/uid/1', '/api/public/profile/76561199041513241']) {
    const profileResponse = await fetch(`${baseUrl}${profilePath}`, { redirect: 'manual' });
    assert(profileResponse.headers.get('cache-control') === 'no-store', 'Profile response or redirect entered a shared cache');
  }
  assert(Boolean(allowed.headers.get('x-request-id')), 'API response omitted its request id');

  const unauthenticatedPlayerSearch = await fetch(`${baseUrl}/api/public/players/search?q=smoke`, {
    headers: { Origin: 'https://allowed-smoke.example' }
  });
  assert([401, 503].includes(unauthenticatedPlayerSearch.status), `Expected recipient search to require authentication or report database readiness, received ${unauthenticatedPlayerSearch.status}`);

  const b1CollectorsResponse = await fetch(`${baseUrl}/api/public/b1-collectors`);
  const codcityCatalogResponse = await fetch(`${baseUrl}/api/codcity/catalog`);
  assert(codcityCatalogResponse.status === 200, 'Cod.City catalog should not need a database');
  const codcityCatalog = await codcityCatalogResponse.json();
  const codcityMaxAge = Number((codcityCatalogResponse.headers.get('cache-control') || '').match(/max-age=(\d+)/)?.[1]);
  assert(codcityCatalog.shop?.items?.length === 6, 'Cod.City shop should list six pieces');
  assert(codcityMaxAge >= 0 && codcityMaxAge <= 300 && codcityMaxAge * 1000 <= new Date(codcityCatalog.shop.refreshes_at).getTime() - Date.now() + 1000, 'Cod.City catalog must not be cached past the shop turnover');
  const codcityStatusResponse = await fetch(`${baseUrl}/api/codcity/status`);
  assert(codcityStatusResponse.status === 200, 'Cod.City status should answer without a database');
  assert((await codcityStatusResponse.json()).launch_available === false, 'Cod.City launch stays closed until it is configured');
  for (const [rewardPath, method] of [['/api/rewards','GET'],['/api/rewards/claim','POST']]) {
    const response = await fetch(`${baseUrl}${rewardPath}`, { method, headers: { Origin: 'https://allowed-smoke.example' } });
    assert([401,503].includes(response.status), `Rewards must require authentication: ${method} ${rewardPath} returned ${response.status}`);
  }
  const b1Collectors = await b1CollectorsResponse.json();
  assert(b1CollectorsResponse.status === 200, `Expected hidden B1 collector leaderboard 200, received ${b1CollectorsResponse.status}`);
  assert(Array.isArray(b1Collectors.collectors) && b1Collectors.collectors.length === 9, 'Hidden B1 collector leaderboard did not return the curated SteamID64 registry');
  assert(b1Collectors.collectors.every(collector => /^\d{17}$/.test(collector.steam_id) && collector.claimed === false), 'Disconnected B1 collector fallback did not preserve unclaimed SteamID64 identities');
  assert(b1Collectors.collectors.some(collector => collector.steam_id === '76561199041513241' && collector.username === 'mobs2r'), 'mobs2r is missing from the hidden B1 collector leaderboard');
  assert(b1Collectors.collectors.every(collector => collector.b1_count === null), 'Disconnected collectors must not display unsynced inventories as zero');
  assert(!JSON.stringify(b1Collectors).includes('steamcommunity.com/id/'), 'Hidden B1 collector payload exposed mutable Steam vanity URLs');
  assert(!JSON.stringify(b1Collectors).includes('balance'), 'Hidden B1 collector payload exposed normal leaderboard economy fields');

  const ownOriginLogin = await fetch(`${baseUrl}/api/auth/local`, {
    method: 'POST',
    headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: 'smoke-user', password: 'not-a-real-password' })
  });
  assert(ownOriginLogin.status === 503, `Expected same-origin local auth to reach database readiness, received ${ownOriginLogin.status}`);
  assert(ownOriginLogin.headers.get('access-control-allow-origin') === baseUrl, 'Railway/API origin was not allowed through CORS');
  assert(ownOriginLogin.headers.get('access-control-allow-credentials') === 'true', 'Railway/API origin was not trusted for credentialed auth');

  const recoveryWithoutDatabase = await fetch(`${baseUrl}/api/auth/recovery/request`, {
    method: 'POST',
    headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'email', identifier: 'nobody@example.com' })
  });
  assert(recoveryWithoutDatabase.status === 503, `Expected recovery to respect database readiness, received ${recoveryWithoutDatabase.status}`);

  const blockedOrigin = await fetch(`${baseUrl}/api/auth/config`, {
    headers: { Origin: 'https://blocked-smoke.example' }
  });
  assert(blockedOrigin.status === 403, `Expected unknown CORS origin 403, received ${blockedOrigin.status}`);
  assert((await blockedOrigin.json()).error === 'Request blocked', 'Blocked CORS response was not normalized');

  const integrationCatalogResponse = await fetch(`${baseUrl}/api/integrations/catalog`, {
    headers: { Origin: 'https://allowed-smoke.example' }
  });
  const integrationCatalog = await integrationCatalogResponse.json();
  assert(integrationCatalogResponse.status === 200, `Expected integration catalog 200, received ${integrationCatalogResponse.status}`);
  const integrationIds = new Set((integrationCatalog.providers || []).map(provider => provider.id));
  for (const provider of ['monkeytype', 'lastfm', 'listenbrainz', 'yandexmusic', 'youtube', 'battlenet', 'riot', 'mastodon', 'plex', 'trakt', 'strava', 'anilist', 'homeassistant']) {
    assert(integrationIds.has(provider), `Integration catalog omitted ${provider}`);
  }
  const integrationMap = new Map((integrationCatalog.providers || []).map(provider => [provider.id, provider]));
  for (const provider of ['battlenet', 'osu', 'strava', 'bitbucket', 'patreon', 'tiktok']) {
    assert(integrationMap.get(provider)?.connectProvider === provider, `${provider} catalog entry is not wired to shared OAuth`);
  }
  assert(!JSON.stringify(integrationCatalog).includes('credential_cipher'), 'Integration catalog exposed a credential field');

  const downloadsResponse = await fetch(`${baseUrl}/api/integrations/downloads`);
  const downloads = await downloadsResponse.json();
  assert(downloadsResponse.status === 200, `Expected integration downloads 200, received ${downloadsResponse.status}`);
  const downloadMap = new Map((downloads.packages || []).map(download => [download.id, download]));
  for (const packageId of [
    'resupplylocker-mmm-page',
    'resupplylocker-neocities',
    'resupplylocker-tumblr',
    'resupplylocker-github-pages',
    'resupplylocker-cloudflare-pages',
    'resupplylocker-hot-page',
    'resupplylocker-static-host',
    'resupplylocker-netlify',
    'resupplylocker-gitlab-pages',
    'resupplylocker-codeberg-pages',
    'resupplylocker-vercel',
    'resupplylocker-render-static',
    'resupplylocker-firebase-hosting',
    'resupplylocker-surge',
    'resupplylocker-azure-static',
    'resupplylocker-tilde',
    'resupplylocker-nekoweb',
    'resupplylocker-webfishing-gdweave',
    'resupplylocker-counter-strike-sourcemod',
    'resupplylocker-counter-strike-sharp',
    'resupplylocker-counter-strike-node',
    'resupplylocker-fivem',
    'resupplylocker-redm',
    'resupplylocker-altv',
    'resupplylocker-project-zomboid',
    'resupplylocker-minecraft-paper',
    'resupplylocker-minecraft-fabric',
    'resupplylocker-minecraft-forge',
    'resupplylocker-minecraft-bedrock',
    'resupplylocker-http-lua',
    'resupplylocker-http-node'
  ]) {
    assert(downloadMap.has(packageId), `Download manifest omitted ${packageId}`);
  }
  const downloadsText = JSON.stringify(downloads);
  assert(!downloadsText.includes('directFile') && !downloadsText.includes('sourcePath'), 'Download manifest exposed local source paths');
  assert((downloads.packages || []).every(download => /^\/support\//.test(download.guideUrl || '')), 'Download manifest omitted a public installation guide');
  assert((downloads.packages || []).every(download => /^ResupplyLocker/.test(download.title || '')), 'A package title does not use the ResupplyLocker suite name');
  assert((downloads.packages || []).every(download => /^ResupplyLocker/.test(download.downloadFileName || '')), 'A package filename does not use the ResupplyLocker suite name');
  assert((downloads.packages || []).every(download => download.iconUrl && download.iconLabel), 'A package is missing its game/runtime icon metadata');
  assert(!downloadMap.has('minecraft-server-kit') && !downloadMap.has('fivem-redm-altv-server-kit'), 'Legacy mixed-runtime packages are still advertised');
  assert(downloadMap.get('resupplylocker-webfishing-gdweave')?.requiresServerSecret === false, 'WEBFISHING public package was marked as requiring a server secret');
  assert(downloadMap.get('resupplylocker-tumblr')?.status === 'test', 'Tumblr relay must await renewed publication verification');
  assert(/restored/i.test(downloadMap.get('resupplylocker-tumblr')?.riskNote || ''), 'Tumblr restoration status missing');
  assert(downloadMap.get('resupplylocker-hot-page')?.status === 'test', 'Unpublished Hot Page relay was advertised as live-verified');
  assert(downloadMap.get('resupplylocker-vercel')?.status === 'restricted', 'Vercel Hobby relay omitted its non-commercial restriction');
  assert(downloadMap.get('resupplylocker-azure-static')?.status === 'restricted', 'Azure Static Web Apps relay omitted its personal-project warning');
  assert(downloadMap.get('resupplylocker-counter-strike-sharp')?.status === 'developer', 'Unverified CounterStrikeSharp kit was advertised as ready');
  assert(downloadMap.get('resupplylocker-minecraft-fabric')?.contents.length === 1, 'Fabric package contains files from another loader');
  assert(downloadMap.get('resupplylocker-minecraft-forge')?.contents.length === 1, 'Forge package contains files from another loader');

  for (const download of downloads.packages.filter(candidate => candidate.format === 'html')) {
    const response = await fetch(`${baseUrl}${download.downloadUrl}`);
    const source = await response.text();
    assert(response.status === 200, `Expected ${download.id} HTML download 200, received ${response.status}`);
    assert(new RegExp(`attachment; filename="${download.downloadFileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'i').test(response.headers.get('content-disposition') || ''), `${download.id} did not use its stable ResupplyLocker filename`);
    assert(source.includes('omerta:route'), `${download.id} omitted deep-link forwarding`);
    if (download.embedId) {
      assert(source.includes(`?embed=${download.embedId}`), `${download.id} did not receive its host-specific embed mode`);
      assert(source.includes(`const EMBED_ID = '${download.embedId}'`), `${download.id} did not receive its host-specific route-sync ID`);
    }
  }

  const distributionGuide = await fetch(`${baseUrl}${downloads.distributionGuide}`);
  assert(distributionGuide.status === 200, `Expected distribution guide 200, received ${distributionGuide.status}`);
  assert((await distributionGuide.text()).includes('Best publishing destination'), 'Distribution guide omitted publishing destinations');
  const embedLayerGuide = await fetch(`${baseUrl}/support/embed-layers`);
  assert(embedLayerGuide.status === 200, `Expected embed-layer guide 200, received ${embedLayerGuide.status}`);
  assert((await embedLayerGuide.text()).includes('EMBED_ALLOWED_ORIGINS'), 'Embed-layer guide omitted the Railway origin allowlist');

  for (const download of downloads.packages.filter(candidate => candidate.format === 'zip')) {
    const response = await fetch(`${baseUrl}${download.downloadUrl}`);
    const archive = Buffer.from(await response.arrayBuffer());
    assert(response.status === 200, `Expected ${download.id} package 200, received ${response.status}`);
    assert(archive.length > 22 && archive.readUInt32LE(0) === 0x04034B50, `${download.id} is not a ZIP archive`);
    if (download.id === 'resupplylocker-webfishing-thunderstore') {
      // Mod-manager layout: package metadata at the root, the mod under GDWeave/mods.
      for (const entry of ['manifest.json', 'icon.png', 'README.md', 'GDWeave/mods/ResupplyLocker/IllicitWebfishingBridge.dll']) {
        assert(archive.includes(Buffer.from(entry)), `${download.id} omitted ${entry}`);
      }
      assert(!archive.includes(Buffer.from('ResupplyLocker/INSTALL.md')), `${download.id} must not add files outside the Thunderstore layout`);
    } else {
      assert(archive.includes(Buffer.from('ResupplyLocker/INSTALL.md')), `${download.id} omitted installation instructions at the suite root`);
    }
    assert(new RegExp(`attachment; filename="${download.downloadFileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'i').test(response.headers.get('content-disposition') || ''), `${download.id} did not use its ResupplyLocker filename`);
  }

  const webfishingDownload = await fetch(`${baseUrl}${downloadMap.get('resupplylocker-webfishing-gdweave').downloadUrl}`);
  const webfishingArchive = Buffer.from(await webfishingDownload.arrayBuffer());
  assert(webfishingDownload.status === 200, `Expected WEBFISHING package 200, received ${webfishingDownload.status}`);
  assert(webfishingArchive.readUInt32LE(0) === 0x04034B50, 'WEBFISHING package is not a ZIP archive');
  assert(webfishingArchive.includes(Buffer.from('ResupplyLocker/IllicitWebfishingBridge.dll')), 'WEBFISHING ZIP omitted the canonical DLL path');
  assert(webfishingArchive.includes(Buffer.from('INSTALL.md')), 'WEBFISHING ZIP omitted installation instructions');

  const adultProofPreflight = await fetch(`${baseUrl}/api/chat/history`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://allowed-smoke.example',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization,x-adult-session'
    }
  });
  assert(adultProofPreflight.status === 204, `Expected adult-session preflight 204, received ${adultProofPreflight.status}`);
  assert(/x-adult-session/i.test(adultProofPreflight.headers.get('access-control-allow-headers') || ''), 'CORS preflight rejected the adult-session header');

  const publicTenant = await fetch(`${baseUrl}/api/auth/config`, {
    headers: { Origin: 'https://attacker.mmm.page' }
  });
  assert(publicTenant.status === 200, `Expected public mmm.page tenant access 200, received ${publicTenant.status}`);
  assert(publicTenant.headers.get('access-control-allow-origin') === 'https://attacker.mmm.page', 'Public mmm.page tenant origin was not reflected');
  assert(!publicTenant.headers.get('access-control-allow-credentials'), 'Untrusted mmm.page tenant was allowed credentialed CORS');

  const frameOnlyOrigin = await fetch(`${baseUrl}/api/auth/config`, {
    headers: { Origin: 'https://relay-smoke.example' }
  });
  assert(frameOnlyOrigin.status === 403, `Expected iframe-only origin to remain outside CORS trust, received ${frameOnlyOrigin.status}`);

  const malformed = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { Origin: 'https://allowed-smoke.example', 'Content-Type': 'application/json' },
    body: '{'
  });
  assert(malformed.status === 400, `Expected malformed JSON 400, received ${malformed.status}`);
  assert((await malformed.text()).includes('Malformed JSON body'), 'Malformed JSON response was not normalized');

  for (const request of [
    { path: '/api/inventory/overview', init: {} },
    { path: '/api/inventory/salvage/quote', init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instanceIds: [] }) } },
    { path: '/api/inventory/workshop/craft', init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipeId: 'field-repair-kit' }) } },
    { path: '/api/game/typing/start', init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' } },
    { path: '/api/game/typing/stats', init: {} },
    { path: '/api/adult-verification/didit/start', init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' } },
    { path: '/api/chasterstrike/dashboard', init: {} }
  ]) {
    const response = await fetch(`${baseUrl}${request.path}`, request.init);
    assert(response.status === 503, `Expected disconnected ${request.path} to stop at readiness with 503, received ${response.status}`);
  }

  const missing = await fetch(`${baseUrl}/api/not-a-route`, {
    headers: { Origin: 'https://allowed-smoke.example' }
  });
  assert(missing.status === 404, `Expected unknown API route 404, received ${missing.status}`);
  const missingBody = await missing.json();
  assert(missingBody.error === 'Not found', 'Unknown API route did not return JSON');
  assert(missingBody.request_id === missing.headers.get('x-request-id'), 'Unknown API route did not return its trace id');

  const retiredAiOpinion = await fetch(`${baseUrl}/api/ai-opinion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'deepseek' })
  });
  assert(retiredAiOpinion.status === 404, `Expected retired AI-opinion route 404, received ${retiredAiOpinion.status}`);

  const health = await fetch(`${baseUrl}/health`);
  const healthBody = await health.json();
  assert(health.status === 200, `Expected live server health 200, received ${health.status}`);
  assert(healthBody.liveness === 'ok' && healthBody.status === 'degraded' && healthBody.db === 'disconnected', 'Liveness payload did not preserve degraded database state');
  assert(healthBody.product === deployedProduct.id, 'Health payload did not name this product');
  const readiness = await fetch(`${baseUrl}/ready`);
  const readinessBody = await readiness.json();
  assert(readiness.status === 503, `Expected disconnected strict readiness 503, received ${readiness.status}`);
  assert(readiness.headers.get('retry-after') === '10', 'Degraded readiness omitted its retry hint');
  assert(readiness.headers.get('x-app-version') === '1.0.0', 'Response omitted the application version');
  assert(readinessBody.readiness === 'degraded' && readinessBody.db === 'disconnected', 'Strict readiness payload did not report degraded database state');
  assert(healthBody.release?.branch === 'smoke-check', 'Readiness payload omitted the release branch');
  assert(healthBody.release?.commit === '0123456789ab', 'Readiness payload omitted the release commit');
  assert(healthBody.release?.capabilities?.typing === true && healthBody.release?.capabilities?.music === true, 'Readiness payload omitted release capabilities');
  assert(healthBody.database_checks?.arcade_economy_schema?.state === 'failed', 'Readiness payload omitted the failed local schema check');
  assert(healthBody.database_checks?.postgres_parameter_reuse?.state === 'pending', 'Readiness payload did not preserve the pending PostgreSQL query checks');
  assert(healthBody.database_checks?.auth_session_round_trip?.state === 'pending', 'Readiness payload did not preserve the pending auth-session check');
  assert(healthBody.database_checks?.webfishing_item_catalog?.state === 'pending', 'Readiness payload omitted the pending WEBFISHING catalog check');
  assert(!Object.hasOwn(healthBody.database_checks, 'webfishing_item_withdrawal'), 'Readiness still advertises the retired destructive withdrawal');
  assert(healthBody.integrations?.chaster_offline_access_requested === true, 'Readiness must report durable Chaster OAuth scope');
  assert(typeof healthBody.integrations?.chaster_oauth_configured === 'boolean', 'Readiness omitted Chaster OAuth configuration state');
  assert(typeof healthBody.integrations?.cs2_demo_resolver_configured === 'boolean', 'Readiness omitted CS2 resolver configuration state');

  const billingRedirect = await fetch(`${baseUrl}/billing`, { redirect: 'manual' });
  assert(billingRedirect.status === 308 && billingRedirect.headers.get('location') === '/?billing', 'Legacy operator billing path did not redirect into Omerta');
  const billingPage = await fetch(`${baseUrl}/?billing`);
  const billingMarkup = await billingPage.text();
  assert(billingPage.status === 200 && billingMarkup.includes('id="billingView"') && billingMarkup.includes('class="billing-hero-mark"') && billingMarkup.includes('/billing/app.js'),
    'Embedded Omerta billing view is unavailable');
  for (const asset of ['app.js', 'style.css']) {
    const response = await fetch(`${baseUrl}/billing/${asset}`);
    assert(response.status === 200, `Operator billing ${asset} is unavailable`);
  }
  const hiddenBillingAsset = await fetch(`${baseUrl}/billing/secret.txt`);
  assert(hiddenBillingAsset.status === 404, 'Operator billing asset route exposed an unlisted file');
  const rootOnlyCapability = await fetch(`${baseUrl}/api/integrations/resupply/capabilities`, {
    headers: { 'X-Api-Key': 'smoke-root-key' }
  });
  assert(rootOnlyCapability.status === 401, 'A broad root API key must not grant a scoped Resupply capability read');

  const manifestResponse = await fetch(`${baseUrl}/api/integrations/webfishing/manifest`);
  assert(manifestResponse.status === 200, 'Public WEBFISHING bootstrap manifest is unavailable');
  const manifest = await manifestResponse.json();
  assert(manifest.session?.required_for_mutations === true && manifest.session?.authoritative_events === true, 'Manifest omitted authoritative session requirements');
  assert(manifest.endpoints?.event_commit === '/api/integrations/webfishing/events/commit', 'Manifest omitted the authoritative event endpoint');
  assert(manifest.retired_endpoints?.includes('/api/integrations/webfishing/shop-purchase'), 'Manifest no longer marks unsigned purchases retired');
  for (const forbidden of ['token', 'access_token', 'account_id', 'balance', 'api_secret']) {
    assert(!Object.hasOwn(manifest, forbidden), `Public manifest exposed ${forbidden}`);
  }
  assert(Array.isArray(healthBody.configuration?.oauth_callback_fallbacks) && healthBody.configuration.oauth_callback_fallbacks.includes('google'), 'Readiness payload omitted repaired OAuth callbacks');
  assert(Array.isArray(healthBody.configuration?.embed_allowed_origins) && healthBody.configuration.embed_allowed_origins.includes('https://relay-smoke.example'), 'Readiness payload omitted normalized embed origins');

  const embeddedApp = await fetch(`${baseUrl}/?embed=mmm`, {
    headers: { 'Accept-Encoding': 'gzip' }
  });
  const embeddedHtml = await embeddedApp.text();
  assert(embeddedApp.status === 200, `Expected mmm.page application 200, received ${embeddedApp.status}`);
  assert(embeddedApp.headers.get('content-encoding') === 'gzip', 'Large application document was not gzip compressed');
  assert(/launchParams\.get\(["']embed["']\)\s*===\s*["']mmm["']/.test(embeddedHtml), 'Served application omitted mmm.page embed mode');
  assert(/frame-ancestors[^;]*https:\/\/\*\.mmm\.page/i.test(embeddedApp.headers.get('content-security-policy') || ''), 'CSP does not allow published mmm.page frames');
  assert((embeddedApp.headers.get('content-security-policy') || '').includes('https://www.tumblr.com'), 'CSP omitted the Tumblr theme-editor preview origin');
  assert((embeddedApp.headers.get('content-security-policy') || '').includes('https://mobs2r.tumblr.com'), 'CSP omitted the published first-party Tumblr relay');
  assert((embeddedApp.headers.get('content-security-policy') || '').includes('https://relay-smoke.example'), 'CSP omitted the exact EMBED_ALLOWED_ORIGINS relay');
  for (const origin of ['www.youtube-nocookie.com', 'embed.music.apple.com', 'widget.deezer.com', 'www.mixcloud.com']) {
    assert((embeddedApp.headers.get('content-security-policy') || '').includes(origin), `CSP omitted music player origin ${origin}`);
  }
  for (const origin of ['verify.walletconnect.com', 'verify.walletconnect.org', 'secure.walletconnect.com', 'secure.walletconnect.org']) {
    assert((embeddedApp.headers.get('content-security-policy') || '').includes(origin), `CSP omitted WalletConnect verification origin ${origin}`);
  }
  const walletIcon = await fetch(`${baseUrl}/assets/social/omerta-zap-dark.png`);
  assert(walletIcon.status === 200 && (walletIcon.headers.get('content-type') || '').includes('image/png'), 'WalletConnect Omerta icon is not served as a PNG');

  const artRoute = await fetch(`${baseUrl}/?art`);
  const artHtml = await artRoute.text();
  assert(artRoute.status === 200, `Expected naked art query route 200, received ${artRoute.status}`);
  const retired = new Set(deployedProduct.retiredSurfaces || []);
  if (retired.has('art')) {
    assert(!/\bart:\s*["']furry["']/.test(artHtml), 'Served application still opens the art gallery');
    assert(!artHtml.includes('id="tabFurry"') && !artHtml.includes('id="furryView"'), 'Art navigation was still served');
    assert((await fetch(`${baseUrl}/api/art/contributions`)).status === 404, 'Art API stayed available');
    assert((await fetch(`${baseUrl}/art`)).status === 404, 'Art page route stayed available');
  } else {
    assert(/\bart:\s*["']furry["']/.test(artHtml), 'Served application omitted the art route alias');
  }
  if (retired.has('donations')) {
    assert(!artHtml.includes('id="tabDonations"') && !artHtml.includes('id="donationsView"'), 'Donation navigation was still served');
    assert((await fetch(`${baseUrl}/api/public/crypto-donations/config`)).status === 404, 'Donation API stayed available');
  }
  if (retired.has('guide') || retired.has('alyx')) {
    assert(!artHtml.includes('id="assistantToggle"') && !artHtml.includes('id="omertaAssistant"'), 'Alyx guide was still served');
    assert((await fetch(`${baseUrl}/api/guide`)).status === 404, 'Alyx guide API stayed available');
    assert(!/\bAlyx\b/.test(artHtml) && !/lepine/i.test(artHtml), 'Founder name was still served');
    const languageScript = await fetch(`${baseUrl}/interface-languages.js`);
    assert(languageScript.status === 200 && !/\bAlyx\b/.test(await languageScript.text()), 'Language catalog still names the founder');
  }
  if (retired.has('legal')) {
    assert(!artHtml.includes('id="tabInfo"') && !artHtml.includes('id="infoView"') && !artHtml.includes("id: 'info'"), 'Legal and about navigation was still served');
    assert((await fetch(`${baseUrl}/info`)).status === 404, 'Info page route stayed available');
    assert((await fetch(`${baseUrl}/legal`)).status === 404, 'Legal page route stayed available');
    assert((await fetch(`${baseUrl}/faq`)).status === 404, 'FAQ page route stayed available');
  }

  const chasterStrikeApp = await fetch(`${baseUrl}/chaster-strike`);
  const chasterStrikeHtml = await chasterStrikeApp.text();
  assert(chasterStrikeApp.status === 200, `Expected Chaster-Strike application route 200, received ${chasterStrikeApp.status}`);
  assert(/if\s*\(routeWordFromLocation\(\)\s*===\s*["']chaster-strike["']\)\s*return\s*["']cs2["']/.test(chasterStrikeHtml), 'Chaster-Strike route does not open the CS2 app');

  console.log('HTTP smoke tests ok: CORS, one-use SIWE challenges, WalletConnect frame policy, certified age-provider catalog, adult-session preflight, SFW config, hidden B1 collectors, integration/download catalogs, generated packages, protected readiness, app routes, web-embed compression/frame policy, JSON errors, 404s, and readiness.');
}

run()
  .catch(error => {
    console.error(`HTTP smoke tests failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(stopServer);
