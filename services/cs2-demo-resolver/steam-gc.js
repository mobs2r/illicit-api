'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { extractValveReplay, normalizeShareCode, uint64Text } = require('./resolver');

// 30s, 90s, then 3min. Transient failures stay on the last step instead of
// stopping; a hung login used to leave /health at 503 until process restart.
const LOGIN_RETRY_DELAYS_MS = Object.freeze([30000, 90000, 180000]);
const SESSION_CONFLICTS = new Set(['LoggedInElsewhere', 'LogonSessionReplaced']);
const AUTH_REJECTIONS = new Set(['InvalidPassword', 'Expired', 'AccessDenied', 'AccountLogonDenied']);
const STEAM_GUARD_CHARS = '23456789BCDFGHJKMNPQRTVWXY';

function generateSteamGuardTotp(sharedSecret, nowSeconds = Math.floor(Date.now() / 1000)) {
  const clean = String(sharedSecret || '').trim();
  if (!clean) return '';
  const key = Buffer.from(clean, 'base64');
  if (!key.length) return '';
  const counter = Buffer.alloc(8);
  const step = Math.floor(nowSeconds / 30);
  counter.writeUInt32BE(Math.floor(step / 0x100000000), 0);
  counter.writeUInt32BE(step >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[19] & 0x0f;
  let fullCode = ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  let code = '';
  for (let i = 0; i < 5; i += 1) {
    code += STEAM_GUARD_CHARS[fullCode % STEAM_GUARD_CHARS.length];
    fullCode = Math.floor(fullCode / STEAM_GUARD_CHARS.length);
  }
  return code;
}

class SteamGcResolver {
  constructor(options = {}) {
    this.envRefreshToken = String(options.refreshToken || '').trim();
    this.refreshToken = this.envRefreshToken;
    this.refreshTokenFile = String(options.refreshTokenFile || '').trim();
    this.accountName = String(options.accountName || '').trim();
    this.password = String(options.password || '');
    this.sharedSecret = String(options.sharedSecret || '').trim();
    this.tokenSource = this.envRefreshToken ? 'env' : null;
    this.triedEnvFallback = false;
    this.credentialRefreshInFlight = false;
    this.credentialRefreshAttempts = 0;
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
    this.logOnInFlight = false;
    this.playingBlocked = false;
    this.reclaimingSession = false;
    this.gcTimer = null;
    this.gcRetries = 0;
    this.gcConnectTimeoutMs = Math.max(5000, Number(options.gcConnectTimeoutMs) || 20000);
    this.logOnResults = null;
    this.schedule = options.setTimeout || setTimeout;
    this.cancel = options.clearTimeout || clearTimeout;
    this.warn = options.warn || (message => console.warn(message));
    this.SteamUser = options.SteamUser;
    this.GlobalOffensive = options.GlobalOffensive;
    this.LoginSession = options.LoginSession;
    this.EAuthTokenPlatformType = options.EAuthTokenPlatformType;
  }

  hasCredentials() {
    return Boolean(this.accountName && this.password);
  }

  configured() {
    return Boolean(this.envRefreshToken || this.refreshTokenFile || this.hasCredentials());
  }

  loadToken() {
    if (this.refreshTokenFile) {
      try {
        const fromFile = fs.readFileSync(this.refreshTokenFile, 'utf8').trim();
        if (fromFile) {
          this.tokenSource = 'file';
          return fromFile;
        }
      } catch (error) {
        // A missing file is the first boot: fall through to STEAM_REFRESH_TOKEN.
        // Any other read error means the volume is unusable, so do not silently
        // log in with a token that may already have been replaced.
        if (error.code !== 'ENOENT') throw error;
      }
    }
    this.tokenSource = this.envRefreshToken ? 'env' : null;
    return this.envRefreshToken;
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

  isAuthRejection(error, results = {}) {
    if (!error) return false;
    return [...AUTH_REJECTIONS].some(name => (results && results[name] !== undefined && error.eresult === results[name]) || error.message === name);
  }

  async acquireTokenFromCredentials() {
    if (this.closing || !this.hasCredentials() || this.credentialRefreshInFlight) return;
    this.credentialRefreshInFlight = true;
    this.credentialRefreshAttempts += 1;
    try {
      const steamSession = (!this.LoginSession || !this.EAuthTokenPlatformType) ? require('steam-session') : null;
      const LoginSession = this.LoginSession || steamSession.LoginSession;
      const EAuthTokenPlatformType = this.EAuthTokenPlatformType || steamSession.EAuthTokenPlatformType;
      const session = new LoginSession(EAuthTokenPlatformType.SteamClient);
      const token = await new Promise((resolve, reject) => {
        const timeout = this.schedule(() => finish(new Error('Steam credential sign-in timed out.')), this.loginTimeoutMs);
        timeout.unref?.();
        const finish = (error, value) => {
          this.cancel(timeout);
          try { session.cancelLoginAttempt?.(); } catch (_) {}
          error ? reject(error) : resolve(value);
        };
        session.on('authenticated', () => {
          const minted = String(session.refreshToken || '').trim();
          if (!minted) finish(new Error('Steam authenticated without returning a refresh token.'));
          else finish(null, minted);
        });
        session.on('error', err => finish(err || new Error('Steam credential login failed.')));
        session.on('timeout', () => finish(new Error('Steam credential sign-in timed out.')));
        const steamGuardCode = this.sharedSecret ? generateSteamGuardTotp(this.sharedSecret) : undefined;
        Promise.resolve(session.startWithCredentials({
          accountName: this.accountName,
          password: this.password,
          ...(steamGuardCode ? { steamGuardCode } : {})
        })).then(result => {
          if (result && result.actionRequired) {
            finish(new Error('Steam Guard confirmation required. Set STEAM_SHARED_SECRET or run pnpm generate-token -- --credentials.'));
          }
        }).catch(err => finish(err));
      });
      if (this.closing) return;
      if (this.refreshTokenFile) {
        try { this.persistToken(token); }
        catch (error) { this.lastError = `Could not persist Steam token: ${error.message}`; }
      }
      this.refreshToken = token;
      this.tokenSource = 'credentials';
      if (!String(this.lastError || '').startsWith('Could not persist')) this.lastError = null;
      this.attemptLogOn();
    } catch (error) {
      if (!this.closing) {
        const safe = String(error?.message || 'Steam credential login failed.').slice(0, 160);
        this.lastError = safe;
      }
    } finally {
      this.credentialRefreshInFlight = false;
    }
  }

  start() {
    if (this.loginStarted) return;
    const token = this.loadToken();
    if (!token && !this.hasCredentials()) {
      throw new Error('STEAM_REFRESH_TOKEN, STEAM_REFRESH_TOKEN_FILE, or STEAM_ACCOUNT_NAME + STEAM_PASSWORD is required.');
    }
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
    // globaloffensive emits disconnectedFromGC from its own Steam disconnect
    // listener. Mark the CM down first so that echo does not relaunch CS2 on
    // a socket that is already gone.
    this.steam.on('disconnected', () => {
      this.steamOnline = false;
      this.ready = false;
      this.logOnInFlight = false;
    });
    this.gc = new GlobalOffensive(this.steam);
    this.loginStarted = true;
    this.steam.on('loggedOn', () => {
      if (this.closing) return;
      this.logOnInFlight = false;
      this.clearLoginWatchdog();
      this.cancel(this.retryTimer);
      this.retryTimer = null;
      this.cancel(this.stableTimer);
      this.stableTimer = this.schedule(() => {
        this.retryAttempts = 0;
        this.credentialRefreshAttempts = 0;
        this.triedEnvFallback = false;
        this.stableTimer = null;
      }, 120000);
      this.stableTimer.unref?.();
      this.steamOnline = true;
      this.lastError = null;
      try { this.persistToken(this.refreshToken); }
      catch (error) { this.lastError = `Could not persist Steam token: ${error.message}`; }
      this.steam.setPersona(SteamUser.EPersonaState.Online);
      // globaloffensive only sends ClientHello after appLaunched(730).
      // gamesPlayed emits that locally; a blocked playing session never reaches the GC.
      this.launchCs2(false);
    });
    this.steam.on('playingState', blocked => {
      this.playingBlocked = blocked === true;
      if (!this.playingBlocked || !this.steamOnline || this.closing || this.reclaimingSession) return;
      this.reclaimingSession = true;
      this.lastError = 'Another Steam session is playing a game; reclaiming CS2.';
      this.launchCs2(true);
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
      this.logOnInFlight = false;
      this.clearLoginWatchdog();
      this.clearGcWatchdog();
      this.steamOnline = false;
      this.ready = false;
      this.lastError = error.message;
      this.cancel(this.stableTimer);
      this.stableTimer = null;
      if (!this.closing && this.isAuthRejection(error, SteamUser.EResult)) {
        // A stale revoked file on a persistent Railway volume should not block
        // a newly updated STEAM_REFRESH_TOKEN environment variable.
        if (this.tokenSource === 'file' && this.envRefreshToken && this.envRefreshToken !== this.refreshToken && !this.triedEnvFallback) {
          this.triedEnvFallback = true;
          this.refreshToken = this.envRefreshToken;
          this.tokenSource = 'env';
          this.attemptLogOn();
          return;
        }
        if (this.hasCredentials() && this.credentialRefreshAttempts < 2 && !this.credentialRefreshInFlight) {
          void this.acquireTokenFromCredentials();
          return;
        }
      }
      this.scheduleLoginRetry(error, SteamUser.EResult);
    });
    this.steam.on('disconnected', () => {
      this.logOnInFlight = false;
      this.clearGcWatchdog();
      this.ready = false;
      this.steamOnline = false;
      // steam-user reconnects on its own after a non-fatal disconnect, and a
      // second logOn while _connecting is still true throws asynchronously
      // ("Already attempting to log on") from inside process.nextTick, which
      // a try/catch around logOn cannot see and which crashes the process.
      // Wait for that reconnect. If it stalls, the login watchdog logs off
      // and starts one new attempt.
      if (!this.closing && !this.suppressDisconnectRetry) {
        this.lastError = 'Steam connection closed; reconnecting.';
        this.armLoginWatchdog();
      }
    });
    this.gc.on('connectedToGC', () => {
      this.ready = true;
      this.gcRetries = 0;
      this.reclaimingSession = false;
      this.clearGcWatchdog();
      // A failed token write is not cleared by the Game Coordinator connecting.
      // Health should keep reporting it until a later write succeeds.
      if (!String(this.lastError || '').startsWith('Could not persist')) this.lastError = null;
    });
    this.gc.on('disconnectedFromGC', () => {
      this.ready = false;
      if (this.steamOnline && !this.closing) {
        this.lastError = 'CS2 Game Coordinator disconnected; relaunching.';
        this.launchCs2(this.playingBlocked);
      }
    });
    this.gc.on('error', error => { this.ready = false; this.lastError = error.message; });
    if (this.refreshToken) this.attemptLogOn();
    else void this.acquireTokenFromCredentials();
  }

  attemptLogOn() {
    if (this.closing || this.steamOnline || this.logOnInFlight || !this.refreshToken) return;
    // steam-user sets _connecting inside the next tick and throws
    // "Already attempting to log on, cannot log on again" from that tick if
    // logOn runs again. The Error is constructed at this call site, so the
    // crash stack points here even though try/catch has already returned.
    if (this.steam?.steamID || this.steam?._connecting) {
      this.armLoginWatchdog();
      return;
    }
    this.logOnInFlight = true;
    this.armLoginWatchdog();
    try { this.steam.logOn({ refreshToken: this.refreshToken }); }
    catch (error) {
      this.logOnInFlight = false;
      this.clearLoginWatchdog();
      this.lastError = error.message;
      this.scheduleLoginRetry(error, this.logOnResults);
    }
  }

  launchCs2(force) {
    if (!this.steam || this.closing || !this.steamOnline) return;
    try {
      // Drop the app first so steam-user emits appLaunched again. A second
      // gamesPlayed(730) while 730 is already in _playingAppIds does not emit
      // appLaunched, and globaloffensive then never sends ClientHello.
      this.steam.gamesPlayed([]);
      if (force) this.steam.gamesPlayed(730, true);
      else this.steam.gamesPlayed(730);
    } catch (error) {
      this.lastError = `Could not start CS2: ${String(error.message || 'gamesPlayed failed').slice(0, 120)}`;
    }
    this.armGcWatchdog();
  }

  armGcWatchdog() {
    this.clearGcWatchdog();
    this.gcTimer = this.schedule(() => {
      this.gcTimer = null;
      if (this.closing || !this.steamOnline || this.ready) return;
      this.gcRetries += 1;
      if (this.gcRetries > 8) {
        this.lastError = 'CS2 Game Coordinator did not connect.';
        this.gcTimer = this.schedule(() => {
          this.gcTimer = null;
          if (this.closing || !this.steamOnline || this.ready) return;
          this.gcRetries = 0;
          this.launchCs2(this.playingBlocked);
        }, 120000);
        this.gcTimer.unref?.();
        return;
      }
      this.lastError = 'CS2 Game Coordinator has not connected; relaunching.';
      this.launchCs2(this.playingBlocked);
    }, this.gcConnectTimeoutMs);
    this.gcTimer.unref?.();
  }

  clearGcWatchdog() {
    this.cancel(this.gcTimer);
    this.gcTimer = null;
  }

  armLoginWatchdog() {
    this.clearLoginWatchdog();
    this.loginTimer = this.schedule(() => {
      this.loginTimer = null;
      if (this.closing || this.steamOnline) return;
      // Neither loggedOn nor error arrived. Drop the stuck attempt so the
      // next logOn is accepted, then keep backing off. This does not stop
      // after three tries: a hung login used to leave steamOnline false,
      // /health at 503, and Steam commands down until the process restarted.
      this.lastError = 'Steam login timed out; retrying.';
      this.logOnInFlight = false;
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
    if (!known || this.closing || this.retryTimer) return;
    const sessionConflict = SESSION_CONFLICTS.has(error.message)
      || [...SESSION_CONFLICTS].some(name => results[name] !== undefined && error.eresult === results[name]);
    // Another live Steam session stops after three tries so two clients do
    // not fight forever. Hung logins and transient CM failures keep the last
    // backoff and try again; they used to give up for the life of the process.
    if (sessionConflict && this.retryAttempts >= LOGIN_RETRY_DELAYS_MS.length) return;
    const delay = LOGIN_RETRY_DELAYS_MS[Math.min(this.retryAttempts, LOGIN_RETRY_DELAYS_MS.length - 1)];
    this.retryAttempts += 1;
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
    this.clearGcWatchdog();
    this.logOnInFlight = false;
    this.retryTimer = this.stableTimer = null;
    try { this.steam?.gamesPlayed([]); } catch (_) {}
    try { this.steam?.logOff(); } catch (_) {}
  }
}

module.exports = { SteamGcResolver, generateSteamGuardTotp };
