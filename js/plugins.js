// Módulo directorio completo de plugins para nexoratv
// Carga TODOS los plugins de kinotvapp/kino-plugins/index.json (incluyendo +18 con confirmación de edad)

const INDEX_URL = 'https://raw.githubusercontent.com/kinotvapp/kino-plugins/HEAD/index.json';

export const PLUGIN_CATEGORIES = {
  all: 'Todos',
  active: 'Activos',
  live: 'TV en Vivo',
  movies: 'Películas',
  series: 'Series',
  anime: 'Anime',
  themes: 'Temas',
  radio: 'Radio',
  subtitles: 'Subtítulos',
  utilities: 'Utilidades',
  adult: '🔞 +18',
};

export async function fetchAllCommunityPlugins() {
  try {
    const res = await fetch(INDEX_URL, { mode: 'cors' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const entries = (data.entries || [])
      .filter((e) => e && e.address)
      .map((e) => {
        const cats = Array.isArray(e.categories) ? e.categories : [];
        const isAdult =
          cats.includes('adult') ||
          /\+18|adult|pornhub|xvideos|xxx|erotic|boyfriend tv/i.test(`${e.name || ''} ${e.description || ''}`);
        return {
          id: 'plg_' + (e.id || e.address).replace(/[^a-zA-Z0-9_-]/g, '_'),
          rawId: e.id || e.address,
          name: e.name || e.id || e.address,
          address: e.address,
          categories: isAdult && !cats.includes('adult') ? [...cats, 'adult'] : cats,
          adult: isAdult,
          version: e.version || '1.0',
          author: e.author || e.address.split('/')[0],
          icon: e.icon || '',
          description: e.description || '',
          popularity: Number(e.popularity || 0),
        };
      });
    return { total: entries.length, items: entries, live: true };
  } catch (_) {
    return { total: 0, items: [], live: false };
  }
}
