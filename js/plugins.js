// Módulo directorio de listas y plugins para nexoratv
// Consume el índice vivo de kinotvapp/kino-plugins (Apache-2.0)

const INDEX_URL = 'https://raw.githubusercontent.com/kinotvapp/kino-plugins/HEAD/index.json';
const ACTIVE_KEY = 'nexoratv_active_plugins_v1';

export const CORE_PLUGINS = [
  {
    id: 'internet-archive',
    name: 'Internet Archive',
    address: 'kinotvapp/kino-plugin-archive',
    categories: ['movies', 'series'],
    version: '1.6.4',
    core: true,
    description: 'Películas de dominio público, TV clásica y animación directa desde archive.org.',
  },
  {
    id: 'poster-pro',
    name: 'Poster Pro',
    address: 'kinotvapp/kino-plugin-poster-pro',
    categories: ['utilities'],
    version: '1.0.0',
    core: true,
    description: 'Rellena pósters y fondos con calificaciones IMDb y Rotten Tomatoes (OpenPosterDB / RatingPosterDB).',
  },
  {
    id: 'own-server',
    name: 'Tu Servidor',
    address: 'kinotvapp/kino-plugin-own-server',
    categories: ['movies', 'series', 'live', 'utilities'],
    version: '1.5.0',
    core: true,
    description: 'Conecta tu propio servidor (Jellyfin, Emby, NAS) y canales en vivo M3U + XMLTV.',
  },
  {
    id: 'kino-plugins',
    name: 'Directorio de Plugins',
    address: 'kinotvapp/kino-plugins',
    categories: ['utilities'],
    version: '1.0.0',
    core: true,
    description: 'Índice maestro con más de 240 plugins comunitarios de cine, series, TV en vivo, anime y temas.',
  },
];

export const CATEGORY_LABELS = {
  all: 'Todos',
  core: 'Base (4)',
  live: 'TV en Vivo',
  movies: 'Películas',
  series: 'Series',
  anime: 'Anime',
  themes: 'Temas',
  radio: 'Radio',
  subtitles: 'Subtítulos',
  utilities: 'Utilidades',
};

export function getActivePluginIds() {
  try {
    const saved = JSON.parse(localStorage.getItem(ACTIVE_KEY) || 'null');
    if (Array.isArray(saved) && saved.length) return new Set(saved);
  } catch (_) {}
  return new Set(CORE_PLUGINS.map((p) => p.id));
}

export function saveActivePluginIds(set) {
  try { localStorage.setItem(ACTIVE_KEY, JSON.stringify([...set])); } catch (_) {}
}

export async function fetchPluginsDirectory() {
  try {
    const res = await fetch(INDEX_URL, { mode: 'cors' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const coreAddrs = new Set(CORE_PLUGINS.map((c) => c.address));
    const entries = (data.entries || [])
      .filter((e) => e && e.address && !(e.categories || []).includes('adult'))
      .filter((e) => !coreAddrs.has(e.address))
      .map((e) => ({
        id: e.id || e.address,
        name: e.name || e.id,
        address: e.address,
        categories: Array.isArray(e.categories) ? e.categories : [],
        version: e.version || '1.0',
        core: false,
        description: e.description || '',
      }));
    return {
      total: (data.entries || []).length,
      items: [...CORE_PLUGINS, ...entries],
      live: true,
    };
  } catch (_) {
    return {
      total: CORE_PLUGINS.length,
      items: CORE_PLUGINS,
      live: false,
    };
  }
}
