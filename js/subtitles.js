// Motor de subtítulos en vivo para nexoratv
// Usa los addons Stremio reales del repositorio kino-plugins: Cinemeta (resolución IMDb) + OpenSubtitles v3 (SRT -> WebVTT en el navegador)

const CINEMETA_BASE = 'https://v3-cinemeta.strem.io';
const OPENSUBTITLES_BASE = 'https://opensubtitles-v3.strem.io';

const imdbCache = new Map();
const subListCache = new Map();
const vttBlobCache = new Map();

const LANG_LABELS = {
  spa: 'Español',
  es: 'Español',
  eng: 'Inglés',
  en: 'Inglés',
  por: 'Portugués',
  pt: 'Portugués',
  pob: 'Portugués (BR)',
  fre: 'Francés',
  fr: 'Francés',
  ita: 'Italiano',
  it: 'Italiano',
};

export function cleanMediaTitle(raw) {
  return String(raw || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\(([^)]*(hd|1080p|720p|480p|60fps|fantas[ií]a|sub\s*español|spanish|latino|audio|dual|complete|temporada|vos)[^)]*)\)/gi, ' ')
    .replace(/\b(1080p|720p|540p|480p|brrip|hdrip|dvdrip|x264|xvid|full\s*hd|audio\s*latino|español\s*latino|sub\s*español|pelicula\s*completa|serie\s*completa|temporada\s*\d+)\b/gi, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function resolveImdbViaCinemeta({ title, year = '', kind = 'movies' }) {
  const clean = cleanMediaTitle(title);
  if (!clean) return null;
  const type = kind === 'series' ? 'series' : 'movie';
  const cacheKey = `${type}|${clean.toLowerCase()}|${year}`;
  if (imdbCache.has(cacheKey)) return imdbCache.get(cacheKey);

  try {
    const url = `${CINEMETA_BASE}/catalog/${type}/top/search=${encodeURIComponent(clean)}.json`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const metas = Array.isArray(data.metas) ? data.metas : [];
    if (!metas.length) {
      imdbCache.set(cacheKey, null);
      return null;
    }
    const yStr = String(year || '').slice(0, 4);
    const byYear = yStr ? metas.find((m) => String(m.releaseInfo || '').includes(yStr)) : null;
    const exactTitle = metas.find((m) => String(m.name || '').toLowerCase() === clean.toLowerCase());
    const best = byYear || exactTitle || metas[0];
    const result = best && /^tt\d+$/i.test(best.id)
      ? { imdbId: best.id, name: best.name || clean, poster: best.poster || '', year: best.releaseInfo || yStr }
      : null;
    imdbCache.set(cacheKey, result);
    return result;
  } catch (_) {
    return null;
  }
}

export function srtToVtt(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!text) return 'WEBVTT\n\n';
  if (/^WEBVTT/i.test(text)) return text;

  const normalized = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Convertir timestamps SRT 00:01:23,456 --> 00:01:25,789 a WebVTT 00:01:23.456 --> 00:01:25.789
    .replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');

  return 'WEBVTT\n\n' + normalized + '\n';
}

export async function fetchOpenSubtitles({ imdbId, title = '', year = '', kind = 'movies', season = 1, episode = 1 }) {
  let id = imdbId && /^tt\d+$/i.test(imdbId) ? imdbId : null;
  if (!id && title) {
    const match = await resolveImdbViaCinemeta({ title, year, kind });
    if (match) id = match.imdbId;
  }
  if (!id) return { imdbId: null, tracks: [] };

  const type = kind === 'series' ? 'series' : 'movie';
  const lookupId = type === 'series' ? `${id}:${season}:${episode}` : id;
  if (subListCache.has(lookupId)) return subListCache.get(lookupId);

  try {
    const res = await fetch(`${OPENSUBTITLES_BASE}/subtitles/${type}/${encodeURIComponent(lookupId)}.json`);
    if (!res.ok) return { imdbId: id, tracks: [] };
    const data = await res.json();
    const raw = Array.isArray(data.subtitles) ? data.subtitles : [];

    const langRank = (code) => {
      const c = String(code || '').toLowerCase();
      if (c === 'spa' || c === 'es') return 0;
      if (c === 'eng' || c === 'en') return 1;
      if (c === 'por' || c === 'pt' || c === 'pob') return 2;
      return 3;
    };

    const sorted = raw
      .filter((s) => s && s.url && /^https?:\/\//i.test(s.url))
      .sort((a, b) => langRank(a.lang) - langRank(b.lang));

    const counts = {};
    const tracks = [];
    for (const s of sorted) {
      const code = String(s.lang || 'es').toLowerCase();
      if (langRank(code) > 2 && tracks.length >= 10) continue;
      counts[code] = (counts[code] || 0) + 1;
      if (counts[code] > 4) continue; // hasta 4 opciones por idioma para elegir mejor sincronización
      const baseLabel = LANG_LABELS[code] || code.toUpperCase();
      const shortLang = code === 'spa' ? 'es' : code === 'eng' ? 'en' : code === 'por' || code === 'pob' ? 'pt' : code.slice(0, 2);
      tracks.push({
        id: `os_${s.id || tracks.length}`,
        lang: shortLang,
        isSpanish: shortLang === 'es',
        label: `${baseLabel} #${counts[code]} (OpenSubtitles)`,
        url: s.url,
        fileName: s.subtitleFileName || '',
        source: 'OpenSubtitles v3',
      });
      if (tracks.length >= 12) break;
    }

    const out = { imdbId: id, tracks };
    subListCache.set(lookupId, out);
    return out;
  } catch (_) {
    return { imdbId: id, tracks: [] };
  }
}

export async function loadSubtitleAsVttBlob(url) {
  if (!url) throw new Error('URL de subtítulo vacía');
  if (vttBlobCache.has(url)) return vttBlobCache.get(url);

  const res = await fetch(url);
  if (!res.ok) throw new Error(`No se pudo descargar el subtítulo (HTTP ${res.status})`);
  const text = await res.text();
  const vtt = srtToVtt(text);
  const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt;charset=utf-8' }));
  vttBlobCache.set(url, blobUrl);
  return blobUrl;
}

export async function loadLocalSubtitleFile(file) {
  const text = await file.text();
  const vtt = srtToVtt(text);
  const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt;charset=utf-8' }));
  return {
    id: `local_${Date.now()}`,
    lang: 'es',
    isSpanish: true,
    label: `Archivo: ${file.name}`,
    blobUrl,
    source: 'Local',
  };
}
