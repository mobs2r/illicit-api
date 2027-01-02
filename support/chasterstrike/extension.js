'use strict';

const crypto = require('crypto');
const { isPunishmentPreset, normalizeContract } = require('./rules');
const { normalizeRank } = require('./ranks');
const { MODES } = require('./modes');
const { publicBotProfile } = require('./bot-profile');
const { publicSteamProfile } = require('./steam-profiles');

const DEFAULT_EXTENSION_CONFIGURATION = Object.freeze({
  preset: 'balanced',
  officialOnly: true,
  clutchFreeze: true,
  manualApproval: false,
  dailyReliefCapSeconds: 1800
});

const WEBHOOK_EVENTS = new Set([
  'extension_session.created',
  'extension_session.updated',
  'extension_session.deleted',
  'action_log.created'
]);

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function cleanExtensionToken(value) {
  const token = String(value || '').trim();
  if (token.length < 8 || token.length > 4096 || /[\u0000-\u001f\u007f]/.test(token)) return null;
  return token;
}

function cleanIdentifier(value, maxLength = 180) {
  const id = String(value || '').trim();
  if (!id || id.length > maxLength || /[\u0000-\u001f\u007f]/.test(id)) return null;
  return id;
}

function normalizeExtensionConfiguration(value) {
  const source = plainObject(value);
  if(source.scoring==='rank_v2'||Object.keys(source).length===0)return {
    ...normalizeContract({...source,scoring:'rank_v2'}),
    manualApproval:source.manualApproval===true,leaderboardEnabled:source.leaderboardEnabled!==false
  };
  const preset = isPunishmentPreset(source.preset) ? source.preset : DEFAULT_EXTENSION_CONFIGURATION.preset;
  const requestedCap = Number(source.dailyReliefCapSeconds);
  const dailyReliefCapSeconds = source.dailyReliefCapSeconds === null ? null : [0, 900, 1800].includes(requestedCap)
    ? requestedCap
    : DEFAULT_EXTENSION_CONFIGURATION.dailyReliefCapSeconds;
  return {
    ...normalizeContract({ preset, scoring: source.scoring === 'rank_v1' || !source.preset && source.scoring !== 'legacy' ? 'rank_v1' : 'legacy',
      killCredit: Math.max(0, Math.min(600, Number(source.killCredit ?? ({ merciful: 120, balanced: 150, strict: 150 }[preset])) || 0)),
      deathTax: Math.max(0, Math.min(1200, Number(source.deathTax ?? ({ merciful: 120, balanced: 180, strict: 300 }[preset])) || 0)),
      assistFraction: Math.max(0, Math.min(1, Number(source.assistFraction ?? ({ merciful: .35, balanced: .3, strict: .25 }[preset])) || 0)),
      kickPenaltySeconds: Math.max(0, Math.min(7200, Number(source.kickPenaltySeconds) || 0)),
      coopBonusSeconds: Math.max(0, Math.min(900, Number(source.coopBonusSeconds) || 0)) }),
    preset,
    officialOnly: source.officialOnly !== false,
    clutchFreeze: source.clutchFreeze !== undefined
      ? source.clutchFreeze === true
      : preset !== 'merciful',
    manualApproval: source.manualApproval === true,
    dailyReliefCapSeconds,
    leaderboardEnabled: source.leaderboardEnabled !== false
  };
}

function timingSafeTextEqual(left, right) {
  const supplied = Buffer.from(String(left || ''), 'utf8');
  const expected = Buffer.from(String(right || ''), 'utf8');
  return supplied.length === expected.length
    && expected.length > 0
    && crypto.timingSafeEqual(supplied, expected);
}

function webhookAuthorizationMatches(header, username, password) {
  if (!username || !password || !String(header || '').startsWith('Basic ')) return false;
  let decoded = '';
  try {
    decoded = Buffer.from(String(header).slice(6), 'base64').toString('utf8');
  } catch (_) {
    return false;
  }
  const separator = decoded.indexOf(':');
  if (separator < 0) return false;
  return timingSafeTextEqual(decoded.slice(0, separator), username)
    && timingSafeTextEqual(decoded.slice(separator + 1), password);
}

function webhookEnvelope(value) {
  const body = plainObject(value);
  const nested = plainObject(body.payload);
  return nested.event ? nested : body;
}

// Body event wins. The header only names a delivery whose body has no event.
// Test deliveries are never handled: Chaster says to acknowledge them and do nothing.
function chasterWebhookDelivery(body, headers) {
  const root = plainObject(body);
  const envelope = webhookEnvelope(body);
  const headerSource = plainObject(headers);
  const fromBody = String(envelope.event || '').trim();
  const fromHeader = String(headerSource['x-chaster-event'] || headerSource['X-Chaster-Event'] || '').trim();
  const test = root.test === true || envelope.test === true;
  return {
    event: fromBody || fromHeader,
    test,
    handled: !test && WEBHOOK_EVENTS.has(fromBody)
  };
}

function webhookEvent(value) {
  const payload = webhookEnvelope(value);
  const event = String(payload.event || '').trim();
  if (!WEBHOOK_EVENTS.has(event)) throw new Error('Unsupported Chaster webhook event');
  const data = plainObject(payload.data);
  const session = plainObject(data.session);
  const lock = plainObject(session.lock);
  const actionLog = plainObject(data.actionLog);
  const extension = plainObject(data.extension);
  const sessionId = cleanIdentifier(session.sessionId || session._id || data.sessionId);
  if (!sessionId) throw new Error('Chaster webhook is missing its extension session ID');
  return {
    event,
    requestId: cleanIdentifier(payload.requestId, 240),
    sentAt: String(payload.sentAt || '').trim() || null,
    extensionSlug: cleanIdentifier(extension.slug || session.slug) || null,
    sessionId,
    lockId: cleanIdentifier(lock._id || actionLog.lock) || null,
    chasterUserId: cleanIdentifier(plainObject(lock.user)._id) || null,
    config: normalizeExtensionConfiguration(session.config),
    data: plainObject(session.data)
  };
}

function publicLock(lockValue) {
  const lock = plainObject(lockValue);
  const user = plainObject(lock.user);
  const keyholder = plainObject(lock.keyholder);
  const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  const visible = lock.isAllowedToViewTime === true;
  const endDate = visible ? date(lock.endDate) : null;
  const frozenAt = visible && lock.isFrozen === true ? date(lock.frozenAt) : null;
  const reference = lock.isFrozen === true ? (frozenAt ? Date.parse(frozenAt) : null) : Date.now();
  const remainingSeconds = endDate && reference !== null ? Math.max(0, Math.floor((Date.parse(endDate) - reference) / 1000)) : null;
  const startDate=date(lock.startDate);
  const elapsedRunning=lock.status==='locked';
  const elapsedEnd=elapsedRunning?Date.now():Date.parse(date(lock.unlockedAt)||(lock.status==='deserted'?date(lock.archivedAt):null));
  const elapsedSeconds=startDate&&Number.isFinite(elapsedEnd)&&elapsedEnd>=Date.parse(startDate)?Math.floor((elapsedEnd-Date.parse(startDate))/1000):null;
  const profile = person => {
    if (!person.username) return null;
    let avatarUrl = null;
    try {
      const url = new URL(person.avatarUrl);
      if (url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048) avatarUrl = url.href;
    } catch (_) {}
    return {username:String(person.username).slice(0,80), avatarUrl};
  };
  return {
    id: cleanIdentifier(lock._id) || null,
    title: String(lock.title || 'Chaster lock').slice(0, 160),
    status: String(lock.status || '').slice(0, 40) || null,
    role: String(lock.role || '').slice(0, 40) || null,
    isFrozen: lock.isFrozen === true,
    isTestLock: typeof lock.isTestLock === 'boolean' ? lock.isTestLock : null,
    endDate,
    timer: {
      state: !visible ? 'hidden' : lock.isFrozen === true ? 'frozen' : remainingSeconds === null ? 'unavailable' : 'active',
      remainingSeconds
    },
    elapsed: {state:elapsedSeconds===null?'unavailable':elapsedRunning?'running':'stopped',seconds:elapsedSeconds},
    wearer: profile(user),
    keyholder: profile(keyholder)
  };
}

function publicMainSession(value, analyses = [], context = {}) {
  const source = plainObject(value);
  const session = plainObject(source.session);
  const lockForUser = publicLock(source.lockForUser);
  const readiness = plainObject(context.readiness);
  const steam = plainObject(readiness.steam);
  const fullLock = plainObject(session.lock);
  const wearerId = cleanIdentifier(plainObject(fullLock.user)._id);
  const holderId = cleanIdentifier(plainObject(fullLock.keyholder)._id);
  const selfLock = source.role === 'wearer' && Boolean(wearerId) && wearerId === source.userId && !holderId;
  const holder = plainObject(context.holder);
  const visibleHolder = plainObject(plainObject(source.lockForUser).keyholder);
  const holderLinks = holderId && visibleHolder._id === holderId ? {
    steam: /^7656119\d{10}$/.test(String(holder.steamId || '')) ? `https://steamcommunity.com/profiles/${holder.steamId}` : null,
    chaster: cleanIdentifier(visibleHolder.username, 80) ? `https://chaster.app/user/${encodeURIComponent(visibleHolder.username)}` : null
  } : null;
  const steamProfile = (profile, id) => publicSteamProfile(profile?.profileUrl === `https://steamcommunity.com/profiles/${id}`
    ? {steamId:id,username:profile.username,avatar:profile.avatarUrl} : null,id);
  const actions = value => (Array.isArray(value) ? value : []).filter(action => ['add_time', 'remove_time', 'freeze'].includes(action?.name)).map(action => ({ name: action.name, seconds: Math.max(0, Math.min(31536000, Number(action.seconds) || 0)) }));
  return {
    auth: {
      required: context.auth?.required !== false,
      signedIn: context.auth?.signedIn === true
    },
    identity: {
      steamId: /^7656119\d{10}$/.test(String(context.identity?.steamId || '')) ? context.identity.steamId : null,
      steamProfile: context.auth?.signedIn === true ? steamProfile(context.identity?.profile,context.identity?.steamId) : null,
      wearerLinked: context.identity?.wearerLinked === true,
      holderLinked: context.identity?.holderLinked === true
    },
    role: ['wearer', 'keyholder'].includes(source.role) ? source.role : 'viewer',
    selfLock,
    holderLinks,
    holderSteamProfile: holderLinks?.steam ? steamProfile(holder.profile,holder.steamId) : null,
    netTimeSeconds: typeof context.netTimeSeconds === 'number' && Number.isFinite(context.netTimeSeconds) && Math.abs(context.netTimeSeconds) <= Number.MAX_SAFE_INTEGER ? context.netTimeSeconds : null,
    unconfirmedChanges: Number.isSafeInteger(context.unconfirmedChanges) && context.unconfirmedChanges > 0 ? context.unconfirmedChanges : 0,
    notifications: ['wearer','keyholder'].includes(source.role) && context.notifications ? {
      enabled: context.notifications.enabled === true,
      discreet: context.notifications.discreet !== false,
      identityOnly: context.notifications.identityOnly === true,
      shareConnection: context.notifications.shareConnection === true,
      publicFeed: context.notifications.publicFeed === true,
      xReports: context.notifications.xReports ? {
        dm: context.notifications.xReports.dm === true,
        public: context.notifications.xReports.public === true,
        linked: context.notifications.xReports.linked === true,
        available: context.notifications.xReports.available === true,
        canPublish: context.notifications.xReports.canPublish === true,
        deliveries: (context.notifications.xReports.deliveries || []).slice(0,2).map(row => ({
          channel: row.channel === 'public' ? 'public' : 'dm',
          status: ['queued','preparing','sending','sent','unknown','cancelled','rejected','expired'].includes(row.status) ? row.status : 'unknown',
          sentAt: row.sentAt || null
        }))
      } : null,
      bot: publicBotProfile(context.notifications.bot),
      xBot: {
        handle: 'ChasterStrike',
        configured: context.notifications.xBot?.configured === true,
        connected: context.notifications.xBot?.connected === true,
        inbox: context.notifications.xBot?.inbox === 'enabled' ? 'enabled' : 'paused',
        posts: context.notifications.xBot?.posts === 'enabled' ? 'enabled' : 'paused',
        health: ['ready', 'paused', 'offline', 'unavailable'].includes(context.notifications.xBot?.health) ? context.notifications.xBot.health : 'unavailable'
      },
      discordBot: {
        name: 'ChasterStrike',
        configured: context.notifications.discordBot?.configured === true,
        connected: context.notifications.discordBot?.connected === true,
        commands: context.notifications.discordBot?.commands === 'enabled' ? 'enabled' : 'paused',
        health: ['ready', 'paused', 'offline', 'unavailable'].includes(context.notifications.discordBot?.health) ? context.notifications.discordBot.health : 'unavailable',
        username: String(context.notifications.discordBot?.username || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32) || null,
        applicationId: /^[0-9]{17,20}$/.test(String(context.notifications.discordBot?.applicationId || '')) ? String(context.notifications.discordBot.applicationId) : null,
        linked: context.notifications.discordBot?.linked === true
      },
      omertaBot: {
        name: 'ChasterStrike',
        configured: context.notifications.omertaBot?.configured === true,
        connected: context.notifications.omertaBot?.connected === true,
        commands: context.notifications.omertaBot?.commands === 'enabled' ? 'enabled' : 'paused',
        health: ['ready', 'paused', 'offline', 'unavailable'].includes(context.notifications.omertaBot?.health) ? context.notifications.omertaBot.health : 'unavailable',
        username: String(context.notifications.omertaBot?.username || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) || null
      },
      performance: context.notifications.performance !== false,
      options: {
        disputes: context.notifications.options?.disputes === true,
        processing: context.notifications.options?.processing === true,
        deliveryErrors: context.notifications.options?.deliveryErrors === true
      },
      available: context.notifications.available === true,
      delivery: context.notifications.delivery ? {
        status: String(context.notifications.delivery.status || '').slice(0, 30),
        reason: String(context.notifications.delivery.last_result || '').slice(0, 30),
        sentAt: context.notifications.delivery.sent_at || null
      } : null
    } : null,
    presentation: {
      deliveries: Object.fromEntries((Array.isArray(analyses)?analyses:[]).slice(0,30).map(item=>[String(item.id),
        (Array.isArray(context.presentation?.deliveries?.[item.id])?context.presentation.deliveries[item.id]:[]).slice(0,2)
          .filter(row=>['wearer','keyholder'].includes(row?.role)).map(row=>({
            role:row.role,
            status:['queued','sending','sent','unknown','cancelled','expired','rejected','disabled','not_connected','not_queued'].includes(row.status)?row.status:'unknown',
            phase:['review','result'].includes(row.phase)?row.phase:null,
            reason:['offline','add_friend','rate_limited','busy','unavailable','waiting'].includes(row.reason)?row.reason:null,
            own:row.own===true,
            retryId:row.own===true&&['queued','expired'].includes(row.status)&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(row.retryId||'')?row.retryId:null
          }))])),
      queue:(Array.isArray(context.presentation?.queue)?context.presentation.queue:[]).slice(0,8)
        .filter(row=>['queued','analyzing','failed','expired'].includes(row?.status)).map(row=>({status:row.status,waiting:row.waiting===true,preSession:row.preSession===true}))
    },
    disputes: (Array.isArray(context.disputes) ? context.disputes : []).slice(0, 30),
    session: {
      id: cleanIdentifier(session.sessionId || session._id) || null,
      displayName: String(session.displayName || 'Chaster-Strike').slice(0, 120),
      mode: String(session.mode || 'unlimited').slice(0, 40),
      config: normalizeExtensionConfiguration(session.config)
    },
    lock: lockForUser,
    recap: {locktoberYear: require('./recap-periods').locktoberYear(fullLock)},
    readiness: {
      steam: {
        linked: steam.linked === true,
        username: String(steam.username || '').slice(0, 80) || null,
        idSuffix: /^\d{1,17}$/.test(String(steam.idSuffix || '')) ? String(steam.idSuffix).slice(-4) : null
      },
      matchHistoryConnected: readiness.matchHistoryConnected === true,
      matchHistoryConfigured: readiness.matchHistoryConfigured === true || readiness.matchHistoryConnected === true,
      steamId: source.role === 'wearer' && /^7656119\d{10}$/.test(String(readiness.steamId || '')) ? readiness.steamId : null,
      connectionError: source.role === 'wearer' ? String(readiness.connectionError || '').slice(0, 240) : '',
      resolverConfigured: readiness.resolverConfigured === true,
      resolverOnline: readiness.resolverOnline === true,
      automationEnabled: readiness.automationEnabled === true,
      lastRunAt: readiness.lastRunAt || null,
      queuedMatches: Math.max(0, Math.min(999, Number.parseInt(readiness.queuedMatches, 10) || 0)),
      pendingJudgements: Math.max(0, Math.min(999, Number.parseInt(readiness.pendingJudgements, 10) || 0))
    },
    analyses: (Array.isArray(analyses) ? analyses : []).slice(0, 30).map(item => ({
      id: String(item.id || ''),
      playerName: String(item.player_name || item.playerName || '').slice(0, 120),
      mapName: String(item.map_name || item.mapName || '').slice(0, 120) || null,
      preset: String(item.preset || '').slice(0, 40),
      actionStatus: String(item.action_status || item.actionStatus || '').slice(0, 40),
      severeLoss: (Array.isArray(item.stats?.judgement?.actions) ? item.stats.judgement.actions : []).concat(Array.isArray(item.applied_actions) ? item.applied_actions : []).some(action => action?.name === 'freeze' && /^Severe loss:/i.test(String(action.reason || ''))),
      analyzedAt: item.analyzed_at || item.analyzedAt || null,
      playedAt: Number.isFinite(item.stats?.matchTime) && item.stats.matchTime > 0 && item.stats.matchTime < 4102444800 ? new Date(item.stats.matchTime * 1000).toISOString() : null,
      appliedAt: item.applied_at || item.appliedAt || null,
      plannedActions: actions(item.planned_actions || item.plannedActions),
      appliedActions: actions(item.applied_actions || item.appliedActions),
      stats: publicMatchStats(item.stats)
    }))
  };
}

function publicMatchStats(value) {
  const s = plainObject(value);
  const result = {};
  for (const key of ['kills','deaths','assists','headshots','headshotPercent','kdRatio','mvps','roundsWon','roundsLost','clutchesWon','teamKills','humiliationDeaths','lossStreak']) {
    result[key] = Math.max(0, Math.min(100000, Number(s[key]) || 0));
  }
  result.topFragger = s.topFragger === true;
  result.bottomFragger = s.bottomFragger === true;
  result.result = ['win','loss','tie'].includes(s.result) ? s.result : 'unknown';
  result.gameMode = MODES.includes(s.gameMode) ? s.gameMode : 'unknown';
  result.rank = normalizeRank(s.rank, s.mapName);
  result.kicked = s.kick?.verified === true;
  result.coop = s.coop?.verified === true;
  result.chasterParticipants = (Array.isArray(s.chasterParticipants) ? s.chasterParticipants : []).slice(0, 16).map(row => ({ username: String(row.username || 'Chaster user').slice(0, 80), role: String(row.role || 'Player').slice(0, 24) }));
  result.modeWarning = String(s.judgement?.modeWarning||'').slice(0,240);
  result.breakdown = (Array.isArray(s.judgement?.breakdown) ? s.judgement.breakdown : []).slice(0,100).map(row => ({ label: String(row.label || '').slice(0,180), seconds: Math.max(-31536000,Math.min(31536000,Number(row.seconds)||0)) }));
  const tapes=new Map((Array.isArray(s.judgement?.roundEvents)?s.judgement.roundEvents:[]).map(round=>[round.n,round.events]));
  result.rounds = (Array.isArray(s.rounds) ? s.rounds : []).slice(0,100).map(r=>({ n:Number(r.n)||0, won:r.won === true ? true : r.won === false ? false : null, kills:Number(r.kills)||0, deaths:Number(r.deaths)||0, assists:Number(r.assists)||0,
    eventsTruncated:r.eventsTruncated===true,
    events:(Array.isArray(tapes.get(r.n))?tapes.get(r.n):Array.isArray(r.events)?r.events:[]).slice(0,513).map(event=>({
      kind:String(event.kind||'').slice(0,40),headshot:event.headshot===true,
      involved:event.ownActor===true||event.ownTarget===true||event.ownAssist===true,
      tick:Math.max(0,Number(event.tick)||0),label:String(event.label||'Event').slice(0,80),actor:String(event.actor||'').slice(0,80),target:String(event.target||'').slice(0,80),weapon:String(event.weapon||'').slice(0,80),assistName:String(event.assistName||'').slice(0,80),
      seconds:typeof event.seconds==='number'&&Number.isFinite(event.seconds)?Math.max(-31536000,Math.min(31536000,event.seconds)):null
    }))
  }));
  return result;
}

module.exports = {
  DEFAULT_EXTENSION_CONFIGURATION,
  WEBHOOK_EVENTS,
  cleanExtensionToken,
  normalizeExtensionConfiguration,
  publicMainSession,
  publicLock,
  chasterWebhookDelivery,
  webhookAuthorizationMatches,
  webhookEvent
};
