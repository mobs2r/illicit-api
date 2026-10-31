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
    this.retryTimer = null;
    this.stableTimer = null;
    this.loginTimer = null;
    this.loginTimeoutMs = Math.max(15000, Number(options.loginTimeoutMs) || 60000);
    this.retryAttempts = 0;
    this.closing = false;
    this.suppressDisconnectRetry = false;
    this.logOnResults = null;
    this.schedule = options.setTimeout || setTimeout;
    this.cancel = options.clearTimeout || clearTimeout;
    this.warn = options.warn || (message => console.warn(message));
    this.SteamUser = options.SteamUser;
    this.GlobalOffensive = options.GlobalOffensive;
  }

  configured() {
    return Boolean(this.refreshToken || this.refreshTokenFile);
  }

  loadToken() {
    if (this.refreshTokenFile) {
      try {
        const fromFile = fs.readFileSync(this.refreshTokenFile, 'utf8').trim();
        if (fromFile) return fromFile;
      } catch (error) {
        // A missing file is the first boot: fall through to STEAM_REFRESH_TOKEN.
        // Any other read error means the volume is unusable, so do not silently
        // log in with a token that may already have been replaced.
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return this.refreshToken;
  }

  persistToken(value) {
    if (!this.refreshTokenFile || !value) return;
    fs.mkdirSync(path.dirname(this.refreshTokenFile), { recursive: true });
    const temporary = `${this.refreshTokenFile}.${process.pid}.${Date.now()}.tmp`;
    const payload = Buffer.from(`${value}\n`, 'utf8');
    const fd = fs.openSync(temporary, 'w', 0o600);
    try {
      let offset = 0;
      while (offset < payload.length) {
        const wrote = fs.writeSync(fd, payload, offset);
        if (wrote <= 0) throw new Error('Could not persist Steam token.');
        offset += wrote;
      }
      // writeFile mode is masked by umask; force 0600 before the file is visible.
      fs.fchmodSync(fd, 0o600);
      fs.fsyncSync(fd);
    } catch (error) {
      try { fs.closeSync(fd); } catch (_) {}
      try { fs.unlinkSync(temporary); } catch (_) {}
      throw error;
    }
    fs.closeSync(fd);
    try {
      fs.renameSync(temporary, this.refreshTokenFile);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch (_) {}
      throw error;
    }
  }

  start() {
    if (this.loginStarted) return;
    const token = this.loadToken();
    if (!token) throw new Error('STEAM_REFRESH_TOKEN or STEAM_REFRESH_TOKEN_FILE is required.');
    const SteamUser = this.SteamUser || require('steam-user');
    const GlobalOffensive = this.GlobalOffensive || require('globaloffensive');
    this.refreshToken = token;
    this.logOnResults = SteamUser.EResult;
    // steam-user 5.3.0 only emits refreshToken for an existing token when
    // renewRefreshTokens is set, and a successful renewal invalidates the old
    // token. Leave renewal off when there is nowhere durable to store the new
    // one, or the environment token dies on the next restart.
    if (!this.refreshTokenFile) {
      this.warn('STEAM_REFRESH_TOKEN_FILE is unset, so Steam refresh-token renewals stay off. A renewal cannot be kept and would invalidate the configured token.');
    }
    const steamOptions = { enablePicsCache: false, changelistUpdateInterval: 0 };
    if (this.refreshTokenFile) steamOptions.renewRefreshTokens = true;
    this.steam = new SteamUser(steamOptions);
    require('./card-message').attachCardSession(this.steam);
    this.gc = new GlobalOffensive(this.steam);
    this.loginStarted = true;
    this.steam.on('loggedOn', () => {
      if (this.closing) return;
      this.clearLoginWatchdog();
      this.cancel(this.retryTimer);
      this.retryTimer = null;
      this.cancel(this.stableTimer);
      this.stableTimer = this.schedule(() => { this.retryAttempts = 0; this.stableTimer = null; }, 120000);
      this.stableTimer.unref?.();
      this.steamOnline = true;
      this.lastError = null;
      try { this.persistToken(this.refreshToken); }
      catch (error) { this.lastError = `Could not persist Steam token: ${error.message}`; }
      this.steam.setPersona(SteamUser.EPersonaState.Online);
      this.steam.gamesPlayed(730);
    });
    this.steam.on('refreshToken', nextToken => {
      const token = String(nextToken || '').trim();
      if (!token) return;
      if (this.refreshTokenFile) {
        try { this.persistToken(token); }
        catch (error) {
          this.lastError = `Could not persist refreshed Steam token: ${error.message}`;
          return;
        }
        if (String(this.lastError || '').startsWith('Could not persist')) this.lastError = null;
      }
      this.refreshToken = token;
    });
    this.steam.on('error', error => {
      this.clearLoginWatchdog();
      this.steamOnline = false;
      this.ready = false;
      this.lastError = error.message;
      this.cancel(this.stableTimer);
      this.stableTimer = null;
      this.scheduleLoginRetry(error, SteamUser.EResult);
    });
    this.steam.on('disconnected', () => {
      this.clearLoginWatchdog();
      this.ready = false;
      this.steamOnline = false;
      // Steam can close the socket without emitting an error (for example
      // after a mobile-auth/session rotation). Keep the worker recoverable
      // instead of leaving health stuck at starting forever.
      if (!this.closing && !this.suppressDisconnectRetry) {
        this.lastError = 'Steam connection closed; reconnecting.';
        this.scheduleLoginRetry(new Error('NoConnection'), SteamUser.EResult);
      }
    });
    this.gc.on('connectedToGC', () => {
      this.ready = true;
      // A failed token write is not cleared by the Game Coordinator connecting.
      // Health should keep reporting it until a later write succeeds.
      if (!String(this.lastError || '').startsWith('Could not persist')) this.lastError = null;
    });
    this.gc.on('disconnectedFromGC', () => { this.ready = false; });
    this.gc.on('error', error => { this.ready = false; this.lastError = error.message; });
    this.attemptLogOn();
  }

  attemptLogOn() {
    this.armLoginWatchdog();
    try { this.steam.logOn({ refreshToken: this.refreshToken }); }
    catch (error) {
      this.clearLoginWatchdog();
      this.lastError = error.message;
      this.scheduleLoginRetry(error, this.logOnResults);
    }
  }

  armLoginWatchdog() {
    this.clearLoginWatchdog();
    this.loginTimer = this.schedule(() => {
      this.loginTimer = null;
      if (this.closing || this.steamOnline) return;
      // Neither loggedOn nor error arrived. Drop the stuck attempt so the
      // next logOn is accepted, then use the same backoff as other recoverable
      // login failures. Health otherwise stays steamOnline false with no retry.
      this.lastError = 'Steam login timed out; retrying.';
      this.suppressDisconnectRetry = true;
      try { this.steam?.logOff(); } catch (_) {}
      this.suppressDisconnectRetry = false;
      this.scheduleLoginRetry(new Error('LoginTimeout'), this.logOnResults);
      if (!this.retryTimer) this.lastError = 'Steam login timed out.';
    }, this.loginTimeoutMs);
    this.loginTimer.unref?.();
  }

  clearLoginWatchdog() {
    this.cancel(this.loginTimer);
    this.loginTimer = null;
  }

  scheduleLoginRetry(error, results = {}) {
    const recoverable = ['LoggedInElsewhere','LogonSessionReplaced','Fail','NoConnection','ServiceUnavailable','TryAnotherCM','RateLimitExceeded','LoginTimeout'];
    const known = recoverable.some(name => (results[name] !== undefined && error.eresult === results[name]) || error.message === name);
    if (!known || this.closing || this.retryTimer || this.retryAttempts >= 3) return;
    const delay = [30000, 90000, 180000][this.retryAttempts++];
    this.retryTimer = this.schedule(() => {
      this.retryTimer = null;
      if (this.closing || this.steamOnline) return;
      this.lastError = null;
      this.attemptLogOn();
    }, delay);
    this.retryTimer.unref?.();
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
    this.closing = true;
    this.cancel(this.retryTimer);
    this.cancel(this.stableTimer);
    this.clearLoginWatchdog();
    this.retryTimer = this.stableTimer = null;
    try { this.steam?.gamesPlayed([]); } catch (_) {}
    try { this.steam?.logOff(); } catch (_) {}
  }
}

module.exports = { SteamGcResolver };
