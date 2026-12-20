// Módulo de Películas, Series y Animación/Anime 24/7 en Español y Global para nexoratv
// Consume canales FAST / abiertos HTTPS+CORS (Pluto, Runtime, 13 Kids, Anime Vision, Cine, Series)

import { parseM3U } from './m3u.js';

const URLS = {
  spa: 'https://iptv-org.github.io/iptv/languages/spa.m3u',
  movies: 'https://iptv-org.github.io/iptv/categories/movies.m3u',
  series: 'https://iptv-org.github.io/iptv/categories/series.m3u',
  kids: 'https://iptv-org.github.io/iptv/categories/animation.m3u',
};

const cache = new Map();

async function loadM3uRaw(key) {
  if (cache.has(key)) return cache.get(key);
  const res = await fetch(URLS[key]);
  if (!res.ok) throw new Error(`Error cargando catálogo (${res.status})`);
  const text = await res.text();
  let items = parseM3U(text, key, 'vod_' + key);

  // Conservar solo señales HTTPS reproducibles en navegador (sin FLV/MPD, geo-bloqueo ni fuera de horario)
  items = items.filter((c) => {
    if (!/^https:\/\//i.test(c.url)) return false;
    if (/\.(flv|mpd)(\?|$)/i.test(c.url)) return false;
    if (/\[geo-blocked\]|\[not 24\/7\]/i.test(c.rawName || '')) return false;
    return true;
  });
  cache.set(key, items);
  return items;
}

function toVodCard(ch, kind, tag) {
  return {
    id: `livevod_${kind}_${btoa(unescape(encodeURIComponent(ch.url))).replace(/[^a-zA-Z0-9]/g, '').slice(0, 22)}`,
    title: ch.name,
    year: '24/7',
    kind,
    poster: ch.logo || '',
    overview: `Señal continua 24/7 (${ch.group || tag}) lista para ver en vivo con un clic.`,
    streamUrl: ch.url,
    isLiveStream: true,
    originName: tag,
    group: ch.group || tag,
  };
}

export async function fetchSpanishFastCatalog(kind = 'movies') {
  const spa = await loadM3uRaw('spa');
  let matched = [];

  if (kind === 'movies') {
    matched = spa.filter((c) => /cine|movie|pel[ií]c|film|cinema|runtime|adrenalina|cl[aá]sic/i.test(`${c.group} ${c.name}`));
  } else if (kind === 'series') {
    matched = spa.filter((c) => /serie|novela|drama|comedia|humor|sitcom|telenovela|entretenimiento/i.test(`${c.group} ${c.name}`));
  } else if (kind === 'kids') {
    matched = spa.filter((c) => /anim|anime|infantil|kids|cartoon|ni[nñ]os|dibujo/i.test(`${c.group} ${c.name}`));
  }

  // Si hubo pocos en spa, complementar desde la categoría internacional
  if (matched.length < 15) {
    const extra = await loadM3uRaw(kind === 'kids' ? 'kids' : kind);
    const seen = new Set(matched.map((x) => x.url));
    for (const c of extra) {
      if (!seen.has(c.url)) {
        seen.add(c.url);
        matched.push(c);
      }
      if (matched.length >= 60) break;
    }
  }

  const tag = kind === 'movies' ? 'Cine 24/7 ES' : kind === 'series' ? 'Series 24/7 ES' : 'Anime / Kids ES';
  return matched.slice(0, 120).map((c) => toVodCard(c, kind, tag));
}

export async function fetchGlobalFastCatalog(kind = 'movies') {
  const key = kind === 'kids' ? 'kids' : kind;
  const list = await loadM3uRaw(key);
  const tag = kind === 'movies' ? 'Cine 24/7' : kind === 'series' ? 'Series 24/7' : 'Animación 24/7';
  return list.slice(0, 150).map((c) => toVodCard(c, kind, tag));
}
