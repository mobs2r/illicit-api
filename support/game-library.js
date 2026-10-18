'use strict';

const GAMES = Object.freeze({
  webfishing_lure: { name: 'WEBFISHING', steamId: '3146520' },
  super_animal_royale: { name: 'Super Animal Royale', steamId: '843380' },
  gmod: { name: "Garry's Mod", steamId: '4000' },
  cs2: { name: 'Counter-Strike 2', steamId: '730' },
  tf2: { name: 'Team Fortress 2', steamId: '440', youtube: 'YHf7e67T54Y' },
  css: { name: 'Counter-Strike: Source', steamId: '240' },
  cs16: { name: 'Counter-Strike 1.6', steamId: '10' },
  csgo: { name: 'Counter-Strike: Global Offensive', steamId: '4465480' },
  l4d: { name: 'Left 4 Dead', steamId: '500' },
  l4d2: { name: 'Left 4 Dead 2', steamId: '550' },
  sbox: { name: 's&box', steamId: '590830' },
  treason: { name: "Klaus Veen's Treason", steamId: '1786950' },
  wardogs: { name: 'WARDOGS', steamId: '1867240' },
  gta_iii: { name: 'Grand Theft Auto III', steamId: '12100' },
  gta_vice_city: { name: 'Grand Theft Auto: Vice City', steamId: '12110' },
  gta_san_andreas: { name: 'Grand Theft Auto: San Andreas', steamId: '12120' },
  gta_v: { name: 'Grand Theft Auto V', steamId: '271590' },
  red_dead_redemption_2: { name: 'Red Dead Redemption 2', steamId: '1174180' },
  eve_online: { name: 'EVE Online', steamId: '8500' },
  project_zomboid: { name: 'Project Zomboid', steamId: '108600' },
  minecraft: { name: 'Minecraft', youtube: 'MmB9b5njVbA', developer: 'Mojang Studios',
    description: 'Build, explore, and survive in a block-built world. Play solo or join friends in Java and Bedrock Edition.',
    headerImage: 'https://cdn.mos.cms.futurecdn.net/etXuXYf3qsbitV5x5X9kWW.jpg',
    official: 'https://www.minecraft.net/en-us/about-minecraft', source: 'Minecraft', genres: ['Sandbox', 'Survival'] },
  osu: { name: 'osu!', youtube: '0V5GwzmMhpU', developer: 'ppy',
    description: 'A free-to-play rhythm game built around community beatmaps, precise input, and global competition.',
    headerImage: 'https://cdn2.steamgriddb.com/grid/17dd92eb04070ee9e11fe037e115495c.png',
    official: 'https://osu.ppy.sh/', source: 'osu!', genres: ['Rhythm', 'Competitive'] }
});
function mediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password
      && (url.hostname.endsWith('.steamstatic.com') || url.hostname.endsWith('.steamcontent.com')) ? url.href : '';
  } catch (_) { return ''; }
}
const text = value => String(value || '').replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').slice(0, 700);
const list = value => Array.isArray(value) ? value : [];
function steamMetadata(data, game) {
  data = data && typeof data === 'object' ? data : {};
  return { name: game.name, source: 'Steam', sourceUrl: `https://store.steampowered.com/app/${game.steamId}/`,
    description: text(data.short_description), developer: list(data.developers).slice(0,6).map(text).join(', '),
    publisher: list(data.publishers).slice(0,6).map(text).join(', '), releaseDate: text(data.release_date?.date),
    genres: list(data.genres).slice(0, 6).map(g => text(g?.description)), headerImage: mediaUrl(data.header_image),
    screenshots: list(data.screenshots).slice(0, 12).map(s => ({ image: mediaUrl(s?.path_full), thumbnail: mediaUrl(s?.path_thumbnail) })).filter(s => s.image),
    videos: game.youtube ? [{ youtube: game.youtube, name: 'Official trailer' }] : [],
    // Steam now supplies HLS. Keep its format explicit; DASH is not an MP4 file.
    movies: list(data.movies).slice(0, 3).map(m => ({ name: text(m?.name),
      url: mediaUrl(m?.hls_h264 || m?.mp4?.max || m?.mp4?.['480']),
      format: m?.hls_h264 ? 'hls' : 'mp4', thumbnail: mediaUrl(m?.thumbnail) })).filter(m => m.url) };
}
function createLibrary({ fetchImpl = fetch, now = Date.now } = {}) {
  const cache = new Map();
  async function metadata(key) {
    if (!Object.hasOwn(GAMES, key)) throw Object.assign(new Error('Game not found'), { status: 404 });
    const game = GAMES[key];
    if (!game.steamId) return { ...game, source: game.source || game.name, sourceUrl: game.official, screenshots: [],
      videos: game.youtube ? [{ youtube: game.youtube, name: `${game.name} trailer` }] : [], movies: [], genres: game.genres || [] };
    const existing = cache.get(key);
    if (existing?.until > now()) return existing.promise;
    const entry = { until: now() + 6 * 60 * 60 * 1000 };
    entry.promise = (async () => {
      const response = await fetchImpl(`https://store.steampowered.com/api/appdetails?appids=${game.steamId}&l=english`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error('Store metadata unavailable');
      const payload = await response.json();
      if (!payload[game.steamId]?.success) throw new Error('Store metadata unavailable');
      return steamMetadata(payload[game.steamId].data, game);
    })().catch(error => { entry.until = now() + 60000; throw error; });
    cache.set(key, entry);
    return entry.promise;
  }
  return { metadata };
}
module.exports = { GAMES, createLibrary, steamMetadata, mediaUrl };
