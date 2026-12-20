// Módulo PeerTube / SepiaSearch en Español para nexoratv
// Aporta películas completas, documentales y cortometrajes animados abiertos en español (CORS abierto, MP4 directo)

const SEPIA_API = 'https://sepiasearch.org/api/v1/search/videos';
const listCache = new Map();
const resolveCache = new Map();

const NOISE_RE = /\b(master\s*class|webinar|dom[oó]tica|podcast|charla|conferencia|tutorial|curso|clase\s+\d|linux|okular|software\s+libre|gnu|noticiero|avance\s+semanal|gameplay|vhs-rip|tr[aá]iler|teaser)\b/i;

function normalizeTitleKey(title) {
  return String(title || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\[(][^\])]*[\])]/g, ' ')
    .replace(/\b(19\d{2}|20[0-2]\d|pelicula|completa|hd|1080p|720p)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 28);
}

function formatDuration(sec) {
  const mins = Math.round(Number(sec || 0) / 60);
  if (!mins) return '';
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}h ${m ? m + 'm' : ''}`.trim();
  }
  return `${mins}m`;
}

function toPeertubeCard(v, kind, originTag) {
  const host = (v.account && v.account.host) || '';
  if (!host || !v.uuid) return null;
  const name = String(v.name || '').trim();
  if (!name || NOISE_RE.test(name)) return null;

  const yearMatch = name.match(/\b(19\d{2}|20[0-2]\d)\b/) || String(v.publishedAt || '').match(/^(20[0-2]\d)/);
  const dur = formatDuration(v.duration);
  const desc = String(v.description || v.truncatedDescription || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    id: `pt_${v.uuid}`,
    peertubeHost: host,
    peertubeUuid: v.uuid,
    title: name,
    year: yearMatch ? yearMatch[1] : '',
    kind,
    poster: v.thumbnailUrl || v.previewUrl || '',
    overview: (dur ? `Duración: ${dur}. ` : '') + (desc ? desc.slice(0, 280) : 'Disponible a la carta en español desde red abierta PeerTube.'),
    originName: dur ? `${originTag} · ${dur}` : originTag,
    sourceTag: originTag,
  };
}

async function querySepia(params) {
  const qs = new URLSearchParams({
    nsfw: 'false',
    languageOneOf: 'es',
    sort: '-views',
    ...params,
  });
  const url = `${SEPIA_API}?${qs.toString()}`;
  if (listCache.has(url)) return listCache.get(url);

  const res = await fetch(url);
  if (!res.ok) return [];
  const data = await res.json();
  const rows = Array.isArray(data.data) ? data.data : [];
  listCache.set(url, rows);
  return rows;
}

export async function fetchPeertubeSpanishCatalog(kind = 'movies', genre = 'spanish') {
  try {
    let raw = [];
    let tag = 'Cine Abierto · ES';

    if (kind === 'movies' && genre === 'docs') {
      tag = 'Documental · ES';
      raw = await querySepia({ search: 'documental completo', durationMin: '1800', count: '24' });
    } else if (kind === 'movies') {
      const [filmsCat, fullMovies] = await Promise.all([
        querySepia({ categoryOneOf: '2', durationMin: '2400', count: '18' }),
        querySepia({ search: 'película completa', durationMin: '2400', count: '18' }),
      ]);
      raw = [...fullMovies, ...filmsCat];
    } else if (kind === 'kids') {
      tag = 'Animación · ES';
      const [shorts, anime] = await Promise.all([
        querySepia({ search: 'cortometraje animacion', durationMin: '180', count: '12' }),
        querySepia({ search: 'anime español', durationMin: '600', count: '12' }),
      ]);
      raw = [...shorts, ...anime];
    } else {
      return [];
    }

    const seen = new Set();
    const out = [];
    for (const v of raw) {
      const card = toPeertubeCard(v, kind, tag);
      if (!card) continue;
      const key = normalizeTitleKey(card.title);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(card);
      if (out.length >= 16) break;
    }
    return out;
  } catch (_) {
    return [];
  }
}

export async function searchPeertubeSpanish(query, kind = 'movies') {
  const clean = String(query || '').trim();
  if (!clean) return [];
  try {
    const rows = await querySepia({
      search: clean,
      durationMin: kind === 'movies' ? '1500' : '300',
      count: '14',
    });
    const tag = kind === 'kids' ? 'Animación · ES' : kind === 'series' ? 'Serie Abierta · ES' : 'Cine Abierto · ES';
    const seen = new Set();
    const out = [];
    for (const v of rows) {
      const card = toPeertubeCard(v, kind, tag);
      if (!card) continue;
      const key = normalizeTitleKey(card.title);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(card);
      if (out.length >= 10) break;
    }
    return out;
  } catch (_) {
    return [];
  }
}

export async function resolvePeertubeItem(item) {
  const host = item && item.peertubeHost;
  const uuid = item && item.peertubeUuid;
  if (!host || !uuid) throw new Error('Video PeerTube inválido.');

  const key = `${host}/${uuid}`;
  if (resolveCache.has(key)) return resolveCache.get(key);

  const [detailRes, captionsRes] = await Promise.all([
    fetch(`https://${host}/api/v1/videos/${encodeURIComponent(uuid)}`),
    fetch(`https://${host}/api/v1/videos/${encodeURIComponent(uuid)}/captions`).catch(() => null),
  ]);
  if (!detailRes.ok) throw new Error(`El servidor de video (${host}) respondió HTTP ${detailRes.status}.`);
  const detail = await detailRes.json();

  // Preferir MP4 progresivo directo (reproduce nativamente en <video> sin problemas de CORS)
  const directFiles = Array.isArray(detail.files) ? detail.files : [];
  const playlistFiles = Array.isArray(detail.streamingPlaylists && detail.streamingPlaylists[0] && detail.streamingPlaylists[0].files)
    ? detail.streamingPlaylists[0].files
    : [];
  const allMp4 = [...directFiles, ...playlistFiles]
    .map((f) => ({
      url: f.fileDownloadUrl || f.fileUrl || '',
      res: Number((f.resolution && f.resolution.id) || 0),
    }))
    .filter((f) => /^https:\/\//i.test(f.url))
    .sort((a, b) => {
      // Ideal 720p-1080p primero
      const rank = (r) => (r === 720 ? 3 : r === 1080 ? 2 : r >= 480 ? 1 : 0);
      return rank(b.res) - rank(a.res) || b.res - a.res;
    });

  const hlsUrl = detail.streamingPlaylists && detail.streamingPlaylists[0] && detail.streamingPlaylists[0].playlistUrl;
  const bestUrl = (allMp4[0] && allMp4[0].url) || hlsUrl;
  if (!bestUrl) throw new Error('Este título no tiene un archivo de video reproducible en el navegador.');

  let subtitles = [];
  if (captionsRes && captionsRes.ok) {
    try {
      const cData = await captionsRes.json();
      subtitles = (cData.data || [])
        .filter((c) => c && c.captionPath)
        .map((c) => ({
          lang: (c.language && c.language.id) || 'es',
          label: (c.language && c.language.label) || 'Español',
          url: new URL(c.captionPath, `https://${host}`).href,
        }));
    } catch (_) {}
  }

  const out = {
    url: bestUrl,
    isHls: !allMp4.length && Boolean(hlsUrl),
    subtitles,
    episodes: [],
    activeEpisode: 'main',
    title: detail.name || item.title,
  };
  resolveCache.set(key, out);
  return out;
}
