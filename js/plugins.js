// Módulo directorio completo de plugins para nexoratv
// Marca automáticamente qué plugins corren en vivo en el navegador (Web ✓: Temas, Radio, Archive, Poster Pro, Tu Servidor)

const INDEX_URL = 'https://raw.githubusercontent.com/kinotvapp/kino-plugins/HEAD/index.json';

export const PLUGIN_CATEGORIES = {
  all: 'Todos',
  web: 'Web ✓',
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

function detectWebSupport(entry, cats) {
  const addr = String(entry.address || '').toLowerCase();
  const stremio = String(entry.stremio || '').toLowerCase();
  if (stremio.includes('opensubtitles-v3.strem.io') || entry.id === 'opensubtitles-v3') {
    return { webReady: true, webType: 'subtitles' };
  }
  if (stremio.includes('v3-cinemeta.strem.io') || entry.id === 'cinemeta') {
    return { webReady: true, webType: 'catalog' };
  }
  if (cats.includes('themes')) return { webReady: true, webType: 'theme' };
  if (cats.includes('radio') || addr.includes('kino-plugin-radio')) return { webReady: true, webType: 'radio' };
  if (addr === 'kinotvapp/kino-plugin-archive') return { webReady: true, webType: 'archive' };
  if (addr === 'kinotvapp/kino-plugin-poster-pro') return { webReady: true, webType: 'poster' };
  if (addr === 'kinotvapp/kino-plugin-own-server') return { webReady: true, webType: 'server' };
  return { webReady: false, webType: stremio ? 'stremio' : null };
}

export async function fetchAllCommunityPlugins() {
  try {
    const res = await fetch(INDEX_URL, { mode: 'cors' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const entries = (data.entries || [])
      .filter((e) => e && (e.address || e.stremio))
      .map((e) => {
        const cats = Array.isArray(e.categories) ? e.categories : [];
        const targetAddr = e.address || e.stremio;
        const isAdult =
          cats.includes('adult') ||
          /\+18|adult|pornhub|xvideos|xxx|erotic|boyfriend tv/i.test(`${e.name || ''} ${e.description || ''}`);
        const web = detectWebSupport(e, cats);
        return {
          id: 'plg_' + (e.id || targetAddr).replace(/[^a-zA-Z0-9_-]/g, '_'),
          rawId: e.id || targetAddr,
          name: e.name || e.id || targetAddr,
          address: targetAddr,
          isStremio: Boolean(e.stremio),
          categories: isAdult && !cats.includes('adult') ? [...cats, 'adult'] : cats,
          adult: isAdult,
          webReady: web.webReady,
          webType: web.webType,
          version: e.version || '1.0',
          author: e.author || (e.address ? e.address.split('/')[0] : 'Stremio Addon'),
          icon: e.icon || '',
          description: e.description || '',
          popularity: Number(e.popularity || (e.recommended ? 100 : 0)),
        };
      })
      // Priorizar primero los plugins que SÍ funcionan en vivo en navegador (Web ✓)
      .sort((a, b) => Number(b.webReady) - Number(a.webReady) || b.popularity - a.popularity);
    return { total: entries.length, items: entries, live: true };
  } catch (_) {
    return { total: 0, items: [], live: false };
  }
}
