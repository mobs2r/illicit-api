'use strict';

const path = require('path');
const { spawn } = require('child_process');
const { app, BrowserWindow, Tray, Menu, ipcMain, shell } = require('electron');
const { loadConfigFiles, normalizeConfig } = require('../config');
const { createKeychain } = require('../keychain');
const { signInWithChaster } = require('../chaster-auth');
const { trayMenu, wireTrayMenu } = require('./menu');
const { accountsRemovedOnSignOut, parseChasterSession, parsePiShock } = require('./session');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
let windowRef = null;
let tray = null;
let dryRun = true;
let signedIn = false;

function iconPath() {
  const png = path.join(ROOT, 'ghost-32.png');
  return fs.existsSync(png) ? png : path.join(ROOT, 'ghost.svg');
}

function createWindow() {
  if (windowRef) return windowRef.show();
  windowRef = new BrowserWindow({
    width: 420,
    height: 760,
    icon: iconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  windowRef.loadFile(path.join(__dirname, 'index.html'));
  windowRef.on('closed', () => { windowRef = null; });
}

function appDataDir() {
  try {
    if (app.isPackaged) return app.getPath('userData');
  } catch { /* electron app is not ready */ }
  return ROOT;
}

function runCli(args) {
  const home = appDataDir();
  const child = spawn(process.execPath, [path.join(ROOT, 'cli.js'), ...args], {
    cwd: home,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CHASTERSTRIKE_HOME: home },
    detached: true,
    stdio: 'ignore'
  });
  child.unref();
}

function rebuildTray() {
  const template = wireTrayMenu(trayMenu({ signedIn, dryRun }), {
    open: () => createWindow(),
    signIn: () => { signIn().catch(() => {}); },
    beep: () => { if (signedIn) runCli(['--test-beep']); },
    calibrate: () => { if (signedIn) runCli(['--calibrate']); },
    testMode: () => { if (!signedIn) return; dryRun = !dryRun; rebuildTray(); },
    signOut: () => { signOut().catch(() => {}); },
    quit: () => app.quit()
  });
  tray.setContextMenu(Menu.buildFromTemplate(template.map(item => ({
    label: item.label,
    type: item.type,
    checked: item.checked,
    enabled: item.enabled !== false,
    click: item.click
  })).filter(item => item.type !== 'separator' || true)));
}

async function readSession() {
  const keychain = createKeychain();
  try { signedIn = parseChasterSession(await keychain.load('chaster')); } catch { signedIn = false; }
  return signedIn;
}

async function readPiShock() {
  try { return parsePiShock(await createKeychain().load('pishock')); } catch { return null; }
}

function settingsFrom(config, shock) {
  return {
    intensity: config.intensity,
    duration: config.duration,
    maxIntensity: config.maxIntensity,
    maxDuration: config.maxDuration,
    cooldownSeconds: config.cooldownSeconds,
    mode: config.mode,
    lockId: config.lockId,
    username: shock && shock.username || '',
    apiKey: shock && shock.apiKey || '',
    code: shock && shock.code || ''
  };
}

async function signIn() {
  const loaded = loadConfigFiles(appDataDir(), process.env);
  const tokens = await signInWithChaster({
    apiBase: loaded.config.apiBaseUrl,
    open: url => shell.openExternal(url)
  });
  await createKeychain().save('chaster', JSON.stringify({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresIn: tokens.expiresIn
  }));
  signedIn = true;
  rebuildTray();
  if (windowRef) windowRef.webContents.reload();
  return { signedIn: true, settings: settingsFrom(loaded.config, await readPiShock()) };
}

async function signOut() {
  const keychain = createKeychain();
  for (const account of accountsRemovedOnSignOut()) {
    try { await keychain.delete(account); } catch { /* already absent */ }
  }
  signedIn = false;
  rebuildTray();
  if (windowRef) windowRef.webContents.reload();
  return { signedIn: false };
}

app.whenReady().then(async () => {
  const loaded = loadConfigFiles(appDataDir(), process.env);
  dryRun = loaded.config.dryRun !== false;
  await readSession();
  tray = new Tray(iconPath());
  tray.setToolTip('Chaster-Strike');
  rebuildTray();
  tray.on('click', () => createWindow());
  createWindow();
});

ipcMain.handle('load', async () => {
  const loaded = loadConfigFiles(appDataDir(), process.env);
  dryRun = loaded.config.dryRun !== false;
  await readSession();
  rebuildTray();
  const shock = signedIn ? await readPiShock() : null;
  return { signedIn, settings: signedIn ? settingsFrom(loaded.config, shock) : {} };
});

ipcMain.handle('save-settings', async (_event, values) => {
  if (!signedIn) return { ok: false, reason: 'signed-out' };
  const current = loadConfigFiles(appDataDir(), process.env).config;
  const next = normalizeConfig({ ...current, ...values, dryRun: current.dryRun }).config;
  const previous = await readPiShock();
  const shock = {
    username: values.username || (previous && previous.username) || '',
    apiKey: values.apiKey || (previous && previous.apiKey) || '',
    code: values.code || (previous && previous.code) || ''
  };
  await createKeychain().save('pishock', JSON.stringify(shock));
  const file = path.join(appDataDir(), 'config.json');
  const saved = {
    dryRun: next.dryRun,
    mode: next.mode,
    intensity: next.intensity,
    duration: next.duration,
    maxIntensity: next.maxIntensity,
    maxDuration: next.maxDuration,
    cooldownSeconds: next.cooldownSeconds,
    lockId: next.lockId,
    apiBaseUrl: current.apiBaseUrl
  };
  fs.writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`);
  dryRun = next.dryRun !== false;
  rebuildTray();
  return { ok: true };
});

ipcMain.handle('sign-in', () => signIn());
ipcMain.handle('sign-out', () => signOut());
ipcMain.handle('clear-pishock', async () => {
  if (!signedIn) return { ok: false, reason: 'signed-out' };
  try { await createKeychain().delete('pishock'); } catch { /* already absent */ }
  return { ok: true };
});
