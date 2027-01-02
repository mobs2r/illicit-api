'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const qrcode = require('qrcode-terminal');
const { EAuthSessionGuardType, EAuthTokenPlatformType, LoginSession } = require('steam-session');

const args = process.argv.slice(2);
const useCredentials = args.includes('--credentials') || args.includes('-c');
const outputArg = args.find(arg => !arg.startsWith('-'));
const output = path.resolve(outputArg || 'steam-refresh-token.txt');
const session = new LoginSession(EAuthTokenPlatformType.SteamClient);

function promptLine(question, hidden = false) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      const originalWrite = rl._writeToOutput.bind(rl);
      rl._writeToOutput = chunk => {
        if (rl.stdoutMuted) {
          if (chunk === '\r\n' || chunk === '\n' || chunk === '\r') originalWrite(chunk);
        } else {
          originalWrite(chunk);
        }
      };
      rl.stdoutMuted = false;
      process.stdout.write(question);
      rl.stdoutMuted = true;
      rl.question('', answer => {
        rl.stdoutMuted = false;
        process.stdout.write('\n');
        rl.close();
        resolve(answer);
      });
    } else {
      rl.question(question, answer => {
        rl.close();
        resolve(answer);
      });
    }
  });
}

session.on('authenticated', () => {
  if (!session.refreshToken) throw new Error('Steam authenticated without returning a refresh token.');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${session.refreshToken}\n`, { mode: 0o600 });
  console.log(`Authenticated as SteamID ${session.steamID}. Token written to ${output}.`);
  console.log('Copy its value into Railway STEAM_REFRESH_TOKEN, then remove the local file.');
  console.log('With STEAM_REFRESH_TOKEN_FILE=/data/steam-refresh-token on a Railway volume, a revoked file automatically falls back to a newer STEAM_REFRESH_TOKEN.');
  process.exit(0);
});
session.on('error', error => {
  console.error(`Steam login failed: ${error.message}`);
  process.exit(1);
});

(async () => {
  if (useCredentials) {
    const accountName = (await promptLine('Steam account name (e.g. Chaster-Strike resolver account): ')).trim();
    const password = await promptLine('Steam password (hidden): ', true);
    if (!accountName || !password) throw new Error('Account name and password are required.');
    const result = await session.startWithCredentials({ accountName, password });
    if (result.actionRequired) {
      const actions = Array.isArray(result.validActions) ? result.validActions : [];
      const emailAction = actions.find(a => a.type === EAuthSessionGuardType.EmailCode);
      const deviceCodeAction = actions.find(a => a.type === EAuthSessionGuardType.DeviceCode);
      if (deviceCodeAction || emailAction) {
        const label = deviceCodeAction ? 'Steam Guard authenticator code: ' : `Steam Guard email code (${emailAction.detail || 'check inbox'}): `;
        const code = (await promptLine(label)).trim();
        await session.submitSteamGuardCode(code);
      } else {
        console.log('Approve the sign-in request in your Steam mobile app or email confirmation link…');
      }
    }
    return;
  }
  const result = await session.startWithQR();
  console.log('Scan this QR code with the Steam mobile app for the dedicated resolver account (or run with --credentials for username/password):');
  qrcode.generate(result.qrChallengeUrl, { small: true });
})().catch(error => {
  console.error(`Could not start Steam login: ${error.message}`);
  process.exit(1);
});
