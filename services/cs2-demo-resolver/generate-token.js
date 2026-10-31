'use strict';

const fs = require('fs');
const path = require('path');
const qrcode = require('qrcode-terminal');
const { EAuthTokenPlatformType, LoginSession } = require('steam-session');

const output = path.resolve(process.argv[2] || 'steam-refresh-token.txt');
const session = new LoginSession(EAuthTokenPlatformType.SteamClient);

session.on('authenticated', () => {
  if (!session.refreshToken) throw new Error('Steam authenticated without returning a refresh token.');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${session.refreshToken}\n`, { mode: 0o600 });
  console.log(`Authenticated as SteamID ${session.steamID}. Token written to ${output}.`);
  console.log('Move this file to the resolver volume or copy its value into STEAM_REFRESH_TOKEN, then remove the local file.');
  console.log('On Railway, mount a 1 GB volume at /data and set STEAM_REFRESH_TOKEN_FILE=/data/steam-refresh-token.');
  process.exit(0);
});
session.on('error', error => {
  console.error(`Steam login failed: ${error.message}`);
  process.exit(1);
});

(async () => {
  const result = await session.startWithQR();
  console.log('Scan this QR code with the Steam mobile app for the dedicated resolver account:');
  qrcode.generate(result.qrChallengeUrl, { small: true });
})().catch(error => {
  console.error(`Could not start Steam QR login: ${error.message}`);
  process.exit(1);
});
