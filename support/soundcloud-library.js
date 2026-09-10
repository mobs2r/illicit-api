'use strict';
function publicTrack(track) {
  if (!track || track.sharing !== 'public' || track.explicit === true) return null;
  let url;
  try { url = new URL(track.permalink_url); } catch (_) { return null; }
  if (url.protocol !== 'https:' || !['soundcloud.com', 'www.soundcloud.com'].includes(url.hostname) || url.username || url.password) return null;
  url.search = ''; url.hash = '';
  return { title: String(track.title || 'Untitled').slice(0, 180), artist: String(track.user?.username || '').slice(0, 160), url: url.toString() };
}
async function loadTracks(token, fetcher = fetch) {
  const response = await fetcher('https://api.soundcloud.com/me/tracks?limit=30&linked_partitioning=true', {
    headers: { Authorization: `OAuth ${token}`, Accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    const message = response.status === 401 ? 'Reconnect SoundCloud in Settings.' : response.status === 429 ? 'SoundCloud is busy. Please try again later.' : 'SoundCloud tracks are unavailable.';
    throw Object.assign(new Error(message), { status: response.status === 401 ? 409 : response.status === 429 ? 429 : 502 });
  }
  const data = await response.json();
  const rows = Array.isArray(data) ? data : data.collection;
  if (!Array.isArray(rows)) throw new Error('SoundCloud returned an unexpected track list.');
  return rows.slice(0, 30).map(publicTrack).filter(Boolean);
}
module.exports = { publicTrack, loadTracks };
