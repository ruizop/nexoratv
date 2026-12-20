// Soporte Xtream Codes API para nexoratv (estilo IPTVnator)
import { buildProxyUrl } from './m3u.js';

async function fetchJsonWithFallback(url, ua = '') {
  try {
    const r = await fetch(url);
    if (r.ok) return await r.json();
  } catch (_) {}
  const p = await fetch(buildProxyUrl(url, ua));
  if (!p.ok) throw new Error(`El servidor Xtream respondió HTTP ${p.status}`);
  return await p.json();
}

export function normalizeServerUrl(raw) {
  const u = new URL(String(raw || '').trim());
  return u.origin + u.pathname.replace(/\/+$/, '');
}

export async function fetchXtreamLivePlaylist({ name, server, username, password, ua = '' }) {
  const base = normalizeServerUrl(server);
  const auth = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;

  const [cats, streams] = await Promise.all([
    fetchJsonWithFallback(`${base}/player_api.php?${auth}&action=get_live_categories`, ua).catch(() => []),
    fetchJsonWithFallback(`${base}/player_api.php?${auth}&action=get_live_streams`, ua),
  ]);

  if (!Array.isArray(streams)) {
    throw new Error('No se encontraron canales en esta cuenta Xtream (verifica usuario/contraseña).');
  }

  const catMap = new Map();
  if (Array.isArray(cats)) {
    for (const c of cats) catMap.set(String(c.category_id), c.category_name || 'General');
  }

  const channels = streams.slice(0, 1500).map((s, idx) => {
    const streamId = s.stream_id ?? s.num ?? idx;
    const url = `${base}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${streamId}.m3u8`;
    return {
      id: `xt-${streamId}`,
      name: String(s.name || `Canal ${idx + 1}`).trim(),
      group: catMap.get(String(s.category_id)) || 'Xtream',
      logo: s.stream_icon || '',
      source: name || 'Xtream',
      url,
      uid: `xt|${base}|${streamId}`,
    };
  });

  return {
    name: name || `Xtream (${new URL(base).hostname})`,
    type: 'xtream',
    xtream: { server: base, username, password },
    channels,
  };
}

export async function fetchXtreamVod({ server, username, password, ua = '' }) {
  const base = normalizeServerUrl(server);
  const auth = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  const items = await fetchJsonWithFallback(`${base}/player_api.php?${auth}&action=get_vod_streams`, ua);
  if (!Array.isArray(items)) return [];
  return items.slice(0, 80).map((v) => ({
    id: `xtvod-${v.stream_id}`,
    title: String(v.name || 'Película'),
    year: v.year ? String(v.year).slice(0, 4) : '',
    kind: 'movies',
    poster: v.stream_icon || '',
    overview: 'Película a la carta desde tu cuenta Xtream Codes.',
    directUrl: `${base}/movie/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${v.stream_id}.${v.container_extension || 'mp4'}`,
    originName: 'Xtream VOD',
  }));
}

export async function fetchXtreamSeries({ server, username, password, ua = '' }) {
  const base = normalizeServerUrl(server);
  const auth = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  const items = await fetchJsonWithFallback(`${base}/player_api.php?${auth}&action=get_series`, ua);
  if (!Array.isArray(items)) return [];
  return items.slice(0, 80).map((s) => ({
    id: `xtser-${s.series_id}`,
    xtreamSeriesId: s.series_id,
    xtreamCfg: { server: base, username, password, ua },
    title: String(s.name || 'Serie'),
    year: s.releaseDate ? String(s.releaseDate).slice(0, 4) : '',
    kind: 'series',
    poster: s.cover || '',
    overview: String(s.plot || 'Serie a la carta con capítulos desde tu cuenta Xtream Codes.').slice(0, 320),
    originName: 'Xtream Series',
  }));
}

export async function fetchXtreamSeriesEpisodes(item, selectedEpId = null) {
  const { server, username, password, ua = '' } = item.xtreamCfg || {};
  const base = normalizeServerUrl(server);
  const auth = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  const data = await fetchJsonWithFallback(
    `${base}/player_api.php?${auth}&action=get_series_info&series_id=${encodeURIComponent(item.xtreamSeriesId)}`,
    ua
  );
  const epMap = data && data.episodes && typeof data.episodes === 'object' ? data.episodes : {};
  const flat = [];
  for (const [seasonNum, list] of Object.entries(epMap)) {
    if (!Array.isArray(list)) continue;
    for (const ep of list) {
      flat.push({
        name: String(ep.id),
        title: `T${seasonNum}E${ep.episode_num || ''} ${ep.title || ''}`.trim(),
        url: `${base}/series/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${ep.id}.${ep.container_extension || 'mp4'}`,
      });
    }
  }
  if (!flat.length) throw new Error('Esta serie Xtream no tiene capítulos disponibles.');
  const chosen = selectedEpId ? flat.find((e) => e.name === String(selectedEpId)) || flat[0] : flat[0];
  return {
    url: chosen.url,
    subtitles: [],
    activeEpisode: chosen.name,
    episodes: flat.map((e, i) => ({ index: i + 1, name: e.name, title: e.title })),
    title: item.title,
  };
}
