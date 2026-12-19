// Módulo Poster Pro para nexoratv
// Basado en kinotvapp/kino-plugin-poster-pro (Apache-2.0)

const SERVERS = {
  openposterdb: 'https://openposterdb.com',
  rpdb: 'https://api.ratingposterdb.com',
};
const DEFAULT_KEY = 't0-free-rpdb';
const STORE_KEY = 'nexoratv_poster_pro_v1';

export function getPosterProConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      return {
        service: saved.service || 'openposterdb',
        key: (saved.key || DEFAULT_KEY).trim(),
      };
    }
  } catch (_) {}
  return { service: 'openposterdb', key: DEFAULT_KEY };
}

export function savePosterProConfig(cfg) {
  const clean = {
    service: cfg.service || 'openposterdb',
    key: (cfg.key || DEFAULT_KEY).trim() || DEFAULT_KEY,
  };
  try { localStorage.setItem(STORE_KEY, JSON.stringify(clean)); } catch (_) {}
  return clean;
}

export function getEnhancedPosterUrl(item) {
  const cfg = getPosterProConfig();
  if (cfg.service === 'off' || !item || !item.imdbId) {
    return item ? item.poster : '';
  }
  const base = SERVERS[cfg.service] || SERVERS.openposterdb;
  const key = encodeURIComponent(cfg.key || DEFAULT_KEY);
  const id = encodeURIComponent(item.imdbId);
  if (cfg.service === 'openposterdb') {
    return `${base}/${key}/imdb/poster-default/${id}.jpg?lang=es-MX&ratings_order=imdb,rt&ratings_limit=2`;
  }
  return `${base}/${key}/imdb/poster-default/${id}.jpg`;
}
