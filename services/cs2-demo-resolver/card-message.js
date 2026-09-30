'use strict';
const { randomBytes } = require('node:crypto');
const sessions = new WeakMap();
const CHAT = 'https://steamcommunity.com/chat/';
const validCard = url => typeof url === 'string' && /^https:\/\/illicit\.up\.railway\.app\/api\/chasterstrike\/cards\/[a-f0-9]{64}\.png$/.test(url);

function attachCardSession(steam, fetchImpl = fetch) {
  if (sessions.has(steam)) return sessions.get(steam);
  const state = { sessionId: null, cookie: null, pending: null, fetch: fetchImpl };
  sessions.set(steam, state);
  steam.on('webSession', (sessionId, cookies) => {
    state.sessionId = sessionId;
    state.cookie = cookies.map(cookie => cookie.split(';')[0]).join('; ');
    if (process.env.CARD_UPLOAD_DIAGNOSTIC_ONCE === '1' && !state.probeScheduled) {
      state.probeScheduled = true;
      setTimeout(() => probeCardUpload(steam).catch(() => {}), 45000).unref?.();
    }
  });
  const clear = () => { state.sessionId = state.cookie = null; };
  steam.on('disconnected', clear);
  steam.on('error', clear);
  return state;
}

async function webSession(steam, state) {
  if (state.cookie) return;
  if (!state.pending) {
    state.pending = new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        steam.removeListener('webSession', onSession);
        error ? reject(error) : resolve();
      };
      const onSession = () => finish();
      const timer = setTimeout(() => finish(Error('Steam image session unavailable')), 8000);
      steam.once('webSession', onSession);
      try { steam.webLogOn(); } catch { finish(Error('Steam image session unavailable')); }
    }).finally(() => { state.pending = null; });
  }
  await state.pending;
}

async function readBounded(response, limit) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw Error('Image response too large');
  }
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > limit) throw Error('Image response too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function uploadURL(result) {
  const url = new URL(`https://${result.url_host}${result.url_path}`);
  if (!result.use_https || url.username || url.password || url.port || !String(result.url_path).startsWith('/')
    || !/^(?:steamugc[a-z0-9-]*\.blob\.core\.windows\.net|steamcloud-[a-z0-9-]+\.storage\.googleapis\.com|[a-z0-9-]+\.steamusercontent\.com|[a-z0-9-]+\.steamcontent\.com)$/.test(url.hostname)) {
    throw Error('Untrusted Steam upload destination');
  }
  return url.href;
}

async function uploadCard(steam, steamId, url, progress, probeHost = null) {
  if (!probeHost && (!validCard(url) || !/^7656119\d{10}$/.test(steamId))) throw Error('Invalid card');
  const chatBase = probeHost === 'steam-chat.com' ? 'https://steam-chat.com/chat/' : CHAT;
  const signal = AbortSignal.timeout(20000);
  const state = attachCardSession(steam);
  await webSession(steam, state);
  const request = async (url, options = {}) => {
    const response = await state.fetch(url, { ...options, redirect: 'error', signal });
    if (!response.ok) { await response.body?.cancel(); throw Object.assign(Error('Image request rejected'), { httpStatus: response.status }); }
    return response;
  };
  const post = async (route, values, refresh = true) => {
    const body = new FormData();
    for (const [key, value] of Object.entries({ sessionid: state.sessionId, l: 'english', ...values })) body.set(key, String(value));
    const response = await state.fetch(chatBase + route + '/', {
      method: 'POST', headers: { Cookie: state.cookie, Origin: new URL(chatBase).origin, Referer: chatBase },
      body, redirect: 'error', signal
    });
    if (response.status === 401 || response.status === 403) {
      state.cookie = state.sessionId = null;
      if (route === 'beginfileupload' && refresh) {
        await response.body?.cancel();
        await webSession(steam, state);
        return post(route, values, false);
      }
    }
    if (!response.ok) {
      let detail;
      try { detail = JSON.parse((await readBounded(response, 65536)).toString('utf8')); } catch {}
      const reason = typeof detail?.message === 'string' ? detail.message.replace(/https?:\S+|[A-Za-z0-9_%+\/-]{24,}/g, '[redacted]').replace(/[\r\n\t]/g, ' ').slice(0, 180) : null;
      throw Object.assign(Error('Steam image request rejected'), { httpStatus: response.status, steamResult: Number.isInteger(detail?.success) ? detail.success : null, steamReason: reason });
    }
    return JSON.parse((await readBounded(response, 65536)).toString('utf8'));
  };
  progress.stage = 'card';
  let bytes;
  if (probeHost) {
    bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPV8AAAAASUVORK5CYII=', 'base64');
  } else {
    const response = await request(url);
    if (response.headers.get('content-type')?.split(';')[0] !== 'image/png') { await response.body?.cancel(); throw Error('Invalid card image type'); }
    bytes = await readBounded(response, 4 * 1024 * 1024);
  }
  const width = probeHost ? 1 : 1200, height = probeHost ? 1 : 630;
  if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) throw Error('Invalid card image');
  const newFile = () => {
    const uploadId = randomBytes(20).toString('hex');
    return {file_name:`${Date.now()}_${uploadId.slice(0,12)}_chaster-strike.png`,file_sha:uploadId,
      file_type:'image/png',file_image_width:width,file_image_height:height};
  };
  let file = newFile(), begin;
  progress.stage = 'authorize';
  try { begin = await post('beginfileupload', { ...file, file_size: bytes.length }); }
  catch (error) {
    // Steam sometimes rejects authorization with EResult 16. No image has
    // been delivered at this point. Refresh once, inside the original timeout;
    // never replay a commit or turn an uncertain delivery into a duplicate.
    if (probeHost || error.steamResult !== 16 || error.httpStatus !== 400 || signal.aborted) throw error;
    state.cookie = state.sessionId = null;
    await webSession(steam,state);
    file = newFile();
    begin = await post('beginfileupload',{...file,file_size:bytes.length},false);
  }
  const result = begin.result;
  if (!result || !/^\d+$/.test(String(result.ugcid)) || !begin.hmac || !Number.isFinite(Number(begin.timestamp))) throw Error('Invalid Steam upload authorization');
  const target = uploadURL(result);
  progress.host = new URL(target).hostname;
  const headers = {};
  for (const header of result.request_headers || []) {
    if (!/^(host|content-length|cookie|cookie2|proxy-authorization|connection|transfer-encoding)$/i.test(header.name)) headers[header.name] = header.value;
  }
  progress.headers = Object.keys(headers).filter(name => /^[a-z0-9-]+$/i.test(name));
  progress.stage = 'upload';
  const uploaded = await request(target, { method: 'PUT', headers, body: bytes });
  await uploaded.body?.cancel();
  if (probeHost) {
    progress.stage = 'cleanup';
    await post('commitfileupload', { ...file, success: 0, ugcid: result.ugcid, timestamp: begin.timestamp, hmac: begin.hmac });
    return { image: true, sent: false };
  }
  if (!state.cookie || !steam.steamID || steam.myFriends?.[steamId] !== 3) throw Error('Image recipient unavailable');
  progress.stage = 'commit';
  const committed = await post('commitfileupload', { ...file, success: 1, ugcid: result.ugcid,
    timestamp: begin.timestamp, hmac: begin.hmac, friend_steamid: steamId, spoiler: 0 });
  if (committed.success !== 1) throw Error('Steam image delivery unconfirmed');
  return { image: true, sent: true };
}

async function probeCardUpload(steam) {
  for (const host of ['steam-chat.com', 'steamcommunity.com']) {
    const progress = { stage: 'session' };
    try {
      await uploadCard(steam, null, null, progress, host);
      console.info('[playercard-probe]', JSON.stringify({ host, uploaded: true, sent: false }));
    } catch (error) {
      console.warn('[playercard-probe]', JSON.stringify({ host, stage: progress.stage, status: error.httpStatus,
        steamResult: error.steamResult, steamReason: error.steamReason, uploadHost: progress.host,
        headers: progress.headers, reason: error.message === 'Untrusted Steam upload destination' ? 'destination' : error.name === 'TimeoutError' ? 'timeout' : 'request' }));
    }
  }
}

async function sendCard(steam, steamId, url) {
  const progress = { stage: 'session' };
  try {
    const result = await uploadCard(steam, steamId, url, progress);
    console.info('[playercard] Steam attachment committed');
    return result;
  } catch (error) {
    error.beforeDelivery = progress.stage !== 'commit';
    console.warn('[playercard] Steam attachment unconfirmed', JSON.stringify({ stage: progress.stage,
      status: Number.isInteger(error.httpStatus) ? error.httpStatus : null,
      steamResult: error.steamResult, steamReason: error.steamReason,
      reason: error.name === 'TimeoutError' ? 'timeout' : error.message === 'Untrusted Steam upload destination' ? 'destination' : 'request',
      host: progress.host, headers: progress.headers }));
    throw error;
  }
}

module.exports = { validCard, sendCard, attachCardSession, probeCardUpload };
