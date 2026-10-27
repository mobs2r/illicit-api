'use strict';

const path = require('path');
const { spawn } = require('child_process');
const { app, BrowserWindow, Tray, Menu, ipcMain, shell } = require('electron');
const { loadConfigFiles, normalizeConfig } = require('../config');
const { createKeychain } = require('../keychain');
const { signInWithChaster } = require('../chaster-auth');
const { trayMenu, wireTrayMenu } = require('./menu');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
let windowRef = null;
let tray = null;
let dryRun = true;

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

function runCli(args) {
  const child = spawn('node', [path.join(ROOT, 'cli.js'), ...args], { cwd: ROOT, detached: true, stdio: 'ignore' });
  child.unref();
}

function rebuildTray() {
  const template = wireTrayMenu(trayMenu({ status: dryRun ? 'Test mode' : 'Live', dryRun }), {
    open: () => createWindow(),
    beep: () => runCli(['--test-beep']),
    calibrate: () => runCli(['--calibrate']),
    testMode: () => { dryRun = !dryRun; rebuildTray(); },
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

app.whenReady().then(() => {
  const loaded = loadConfigFiles(ROOT, process.env);
  dryRun = loaded.config.dryRun !== false;
  tray = new Tray(iconPath());
  tray.setToolTip('Chaster-Strike');
  rebuildTray();
  tray.on('click', () => createWindow());
  createWindow();
});

ipcMain.handle('load', async () => {
  const loaded = loadConfigFiles(ROOT, process.env);
  const keychain = createKeychain();
  let signedIn = false;
  try { signedIn = Boolean(await keychain.load('chaster')); } catch { signedIn = false; }
  return {
    signedIn,
    settings: {
      username: loaded.config.username,
      intensity: loaded.config.intensity,
      duration: loaded.config.duration,
      maxIntensity: loaded.config.maxIntensity,
      maxDuration: loaded.config.maxDuration,
      cooldownSeconds: loaded.config.cooldownSeconds,
      mode: loaded.config.mode,
      lockId: loaded.config.lockId
    }
  };
});

ipcMain.handle('save-settings', async (_event, values) => {
  const current = loadConfigFiles(ROOT, process.env).config;
  const next = normalizeConfig({ ...current, ...values, dryRun: current.dryRun }).config;
  const file = path.join(ROOT, 'config.json');
  const saved = {
    dryRun: next.dryRun,
    mode: next.mode,
    intensity: next.intensity,
    duration: next.duration,
    maxIntensity: next.maxIntensity,
    maxDuration: next.maxDuration,
    cooldownSeconds: next.cooldownSeconds,
    lockId: next.lockId,
    username: values.username || '',
    apiKey: values.apiKey || current.apiKey,
    code: values.code || current.code,
    apiBaseUrl: current.apiBaseUrl
  };
  fs.writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`);
  dryRun = next.dryRun !== false;
  rebuildTray();
  return { ok: true };
});

ipcMain.handle('sign-in', async () => {
  const loaded = loadConfigFiles(ROOT, process.env);
  const tokens = await signInWithChaster({
    apiBase: loaded.config.apiBaseUrl,
    open: url => shell.openExternal(url)
  });
  await createKeychain().save('chaster', JSON.stringify({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresIn: tokens.expiresIn
  }));
  return { signedIn: true };
});
