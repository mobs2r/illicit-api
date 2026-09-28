'use strict';

const fs = require('fs');
const path = require('path');
const { extractValveReplay, normalizeShareCode, uint64Text } = require('./resolver');

class SteamGcResolver {
  constructor(options = {}) {
    this.refreshToken = String(options.refreshToken || '').trim();
    this.refreshTokenFile = String(options.refreshTokenFile || '').trim();
    this.requestTimeoutMs = Math.max(5000, Number(options.requestTimeoutMs) || 45000);
    this.ready = false;
    this.steamOnline = false;
    this.loginStarted = false;
    this.queue = Promise.resolve();
    this.lastError = null;
  }

  configured() {
    return Boolean(this.refreshToken || this.refreshTokenFile);
  }

  loadToken() {
    if (this.refreshTokenFile) {
      const fromFile = fs.readFileSync(this.refreshTokenFile, 'utf8').trim();
      if (fromFile) return fromFile;
    }
    return this.refreshToken;
  }

  persistToken(value) {
    if (!this.refreshTokenFile || !value) return;
    fs.mkdirSync(path.dirname(this.refreshTokenFile), { recursive: true });
    const temporary = `${this.refreshTokenFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${value}\n`, { mode: 0o600 });
    fs.renameSync(temporary, this.refreshTokenFile);
  }

  start() {
    if (this.loginStarted) return;
    const token = this.loadToken();
    if (!token) throw new Error('STEAM_REFRESH_TOKEN or STEAM_REFRESH_TOKEN_FILE is required.');
    const SteamUser = require('steam-user');
    const GlobalOffensive = require('globaloffensive');
    this.steam = new SteamUser({ enablePicsCache: false, changelistUpdateInterval: 0 });
    this.gc = new GlobalOffensive(this.steam);
    this.loginStarted = true;
    this.steam.on('loggedOn', () => {
      this.steamOnline = true;
      this.lastError = null;
      this.steam.setPersona(SteamUser.EPersonaState.Online);
      this.steam.gamesPlayed(730);
    });
    this.steam.on('refreshToken', nextToken => {
      this.refreshToken = String(nextToken || '').trim() || this.refreshToken;
      try { this.persistToken(this.refreshToken); } catch (error) { this.lastError = `Could not persist refreshed Steam token: ${error.message}`; }
    });
    this.steam.on('error', error => {
      this.steamOnline = false;
      this.ready = false;
      this.lastError = error.message;
    });
    this.steam.on('disconnected', () => { this.ready = false; this.steamOnline = false; });
    this.gc.on('connectedToGC', () => { this.ready = true; this.lastError = null; });
    this.gc.on('disconnectedFromGC', () => { this.ready = false; });
    this.gc.on('error', error => { this.ready = false; this.lastError = error.message; });
    this.steam.logOn({ refreshToken: token });
  }

  waitUntilReady() {
    if (this.ready) return Promise.resolve();
    this.start();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(new Error('Steam Game Coordinator did not become ready in time.')), this.requestTimeoutMs);
      const interval = setInterval(() => {
        if (this.ready) finish();
        else if (this.lastError) finish(new Error(this.lastError));
      }, 250);
      const finish = error => {
        clearTimeout(timeout);
        clearInterval(interval);
        error ? reject(error) : resolve();
      };
    });
  }

  resolve(shareCode) {
    const task = this.queue.then(() => this.resolveOne(shareCode));
    this.queue = task.catch(() => {});
    return task;
  }

  async resolveOne(input) {
    const shareCode = normalizeShareCode(input);
    await this.waitUntilReady();
    const { ShareCode } = require('globaloffensive-sharecode');
    const decoded = new ShareCode(shareCode).decode();
    const expectedMatchId = uint64Text(decoded.matchId);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(Object.assign(new Error('Valve did not return match details in time.'), { statusCode: 504 })), this.requestTimeoutMs);
      const onMatchList = matches => {
        const match = (Array.isArray(matches) ? matches : []).find(item => uint64Text(item?.matchid) === expectedMatchId);
        if (!match) return;
        try { finish(null, extractValveReplay(match)); } catch (error) { finish(error); }
      };
      const finish = (error, value) => {
        clearTimeout(timeout);
        this.gc.removeListener('matchList', onMatchList);
        error ? reject(error) : resolve(value);
      };
      this.gc.on('matchList', onMatchList);
      try { this.gc.requestGame(decoded); } catch (error) { finish(error); }
    });
  }

  close() {
    try { this.steam?.gamesPlayed([]); } catch (_) {}
    try { this.steam?.logOff(); } catch (_) {}
  }
}

module.exports = { SteamGcResolver };
