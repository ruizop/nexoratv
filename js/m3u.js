// Módulo M3U / IPTV potenciado para nexoratv
// Incluye limpieza inteligente de nombres (stripCountryPrefix), cabeceras #EXTVLCOPT,
// exportación .m3u y catálogo completo de listas (solo Chile activa por defecto).

const OWN_SERVER_KEY = 'nexoratv_own_server_v1';

// Catálogo auditado (12 listas vigentes con HTTP 200, CORS abierto y streams HTTPS verificados).
// SOLO Chile viene activada por defecto; las demás se activan/desactivan con confirmación.
export const CURATED_M3U_LISTS = [
  {
    id: 'cl_abierta',
    name: '🇨🇱 Chile TV Abierta',
    region: 'Chile',
    desc: 'Canales nacionales y regionales de Chile en vivo (activada por defecto).',
    url: 'https://iptv-org.github.io/iptv/countries/cl.m3u',
    defaultActive: true,
  },
  {
    id: 'latam_spa',
    name: '🌎 TV en Español (Latam y España)',
    region: 'Internacional',
    desc: 'Directorio abierto de canales en español (streams HTTPS verificados).',
    url: 'https://iptv-org.github.io/iptv/languages/spa.m3u',
    defaultActive: false,
  },
  {
    id: 'ar_abierta',
    name: '🇦🇷 Argentina TV Abierta',
    region: 'Argentina',
    desc: 'Canales públicos, noticias y señales regionales de Argentina.',
    url: 'https://iptv-org.github.io/iptv/countries/ar.m3u',
    defaultActive: false,
  },
  {
    id: 'mx_abierta',
    name: '🇲🇽 México TV Abierta',
    region: 'México',
    desc: 'Canales abiertos, noticias y entretenimiento de México.',
    url: 'https://iptv-org.github.io/iptv/countries/mx.m3u',
    defaultActive: false,
  },
  {
    id: 'co_abierta',
    name: '🇨🇴 Colombia TV Abierta',
    region: 'Colombia',
    desc: 'Señales abiertas y regionales de Colombia.',
    url: 'https://iptv-org.github.io/iptv/countries/co.m3u',
    defaultActive: false,
  },
  {
    id: 'pe_abierta',
    name: '🇵🇪 Perú TV Abierta',
    region: 'Perú',
    desc: 'Canales abiertos nacionales y regionales de Perú.',
    url: 'https://iptv-org.github.io/iptv/countries/pe.m3u',
    defaultActive: false,
  },
  {
    id: 'es_abierta',
    name: '🇪🇸 España TDT Abierta',
    region: 'España',
    desc: 'Canales públicos y autonómicos de España.',
    url: 'https://iptv-org.github.io/iptv/countries/es.m3u',
    defaultActive: false,
  },
  {
    id: 'cat_noticias',
    name: '📰 Noticias 24/7',
    region: 'Temática',
    desc: 'Señales de noticias en vivo de todo el mundo.',
    url: 'https://iptv-org.github.io/iptv/categories/news.m3u',
    defaultActive: false,
  },
  {
    id: 'cat_deportes',
    name: '⚽ Deportes Abiertos',
    region: 'Temática',
    desc: 'Canales deportivos de acceso abierto.',
    url: 'https://iptv-org.github.io/iptv/categories/sports.m3u',
    defaultActive: false,
  },
  {
    id: 'cat_musica',
    name: '🎵 Música y Videos 24/7',
    region: 'Temática',
    desc: 'Canales musicales y videoclips continuos.',
    url: 'https://iptv-org.github.io/iptv/categories/music.m3u',
    defaultActive: false,
  },
  {
    id: 'cat_cine',
    name: '🎬 Cine y Series Abiertas',
    region: 'Temática',
    desc: 'Canales temáticos de películas y clásicos en vivo.',
    url: 'https://iptv-org.github.io/iptv/categories/movies.m3u',
    defaultActive: false,
  },
  {
    id: 'cat_infantil',
    name: '🧸 Infantil y Animación',
    region: 'Temática',
    desc: 'Canales infantiles y dibujos animados abiertos.',
    url: 'https://iptv-org.github.io/iptv/categories/kids.m3u',
    defaultActive: false,
  },
];

// Limpia prefijos ruidosos de país/etiqueta ("CL | TVN", "US: CNN", "4K-ES - Canal")
const DASH_SEPS = [' - ', '- ', ' -'];
const TAG_RE = /^(?:(?=[0-9+]*[A-Z])[A-Z0-9+]{2,5}(?:-(?=[0-9+]*[A-Z])[A-Z0-9+]{2,6}){1,2}|(?=[0-9+]*[A-Z])[A-Z0-9+]{2,3})$/;
const COLON_TAG_RE = /^(?=[0-9+]*[A-Z])[A-Z0-9+]{2,3}$/;

export function stripCountryPrefix(rawName) {
  const trimmed = String(rawName || '').trim();
  if (!trimmed) return trimmed;
  let best = null;
  const pipe = trimmed.indexOf('|');
  if (pipe !== -1) best = { index: pipe, length: 1 };

  for (const sep of [...DASH_SEPS, ': ']) {
    const idx = trimmed.indexOf(sep);
    if (idx === -1 || (best && best.index <= idx)) continue;
    const pat = sep === ': ' ? COLON_TAG_RE : TAG_RE;
    if (!pat.test(trimmed.slice(0, idx).trim())) continue;
    best = { index: idx, length: sep.length };
  }
  if (!best) return trimmed;
  const prefix = trimmed.slice(0, best.index).trim();
  const rest = trimmed.slice(best.index + best.length).trim();
  if (!rest) return trimmed;
  return prefix ? rest : stripCountryPrefix(rest);
}

// Normaliza nombres de categorías a español limpio para ahorrar espacio en filtros
const GROUP_MAP = {
  news: 'Noticias',
  sports: 'Deportes',
  music: 'Música',
  movies: 'Cine',
  entertainment: 'Entretenimiento',
  kids: 'Infantil',
  documentary: 'Documentales',
  education: 'Educación',
  religious: 'Religión',
  culture: 'Cultura',
  general: 'General',
  lifestyle: 'Estilo de vida',
  classic: 'Clásicos',
  comedy: 'Comedia',
  animation: 'Animación',
  legislative: 'Legislativo',
  outdoor: 'Aire libre',
  cooking: 'Cocina',
  business: 'Negocios',
  travel: 'Viajes',
  weather: 'Clima',
  science: 'Ciencia',
  shop: 'Compras',
  auto: 'Motor',
  undefined: 'General',
};

function normalizeGroup(rawGroup) {
  const first = String(rawGroup || 'General').split(';')[0].trim();
  if (!first) return 'General';
  return GROUP_MAP[first.toLowerCase()] || first;
}

export function parseM3U(text, sourceLabel = 'M3U', listId = 'custom') {
  const lines = String(text || '').split(/\r?\n/);
  const channels = [];
  const seenUrls = new Set();
  let pending = null;
  let pendingUa = '';
  let pendingRef = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF')) {
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const idMatch = line.match(/tvg-id="([^"]*)"/i);
      const comma = line.lastIndexOf(',');
      const rawTitle = (comma >= 0 ? line.slice(comma + 1) : 'Canal').trim() || 'Canal sin nombre';
      const cleanName = stripCountryPrefix(rawTitle);
      const isHd = /\b(1080p|720p|4k|uhd|fhd|hd)\b/i.test(rawTitle);

      pending = {
        id: (idMatch && idMatch[1]) || `${listId}-${channels.length + 1}`,
        name: cleanName,
        rawName: rawTitle,
        group: normalizeGroup(groupMatch && groupMatch[1]),
        logo: logoMatch ? logoMatch[1].trim() : '',
        source: sourceLabel,
        listId,
        hd: isHd,
        url: '',
      };
      pendingUa = '';
      pendingRef = '';
    } else if (line.startsWith('#EXTVLCOPT:')) {
      const val = line.slice('#EXTVLCOPT:'.length).trim();
      if (/^http-user-agent=/i.test(val)) pendingUa = val.split('=').slice(1).join('=').trim();
      if (/^http-referrer=/i.test(val)) pendingRef = val.split('=').slice(1).join('=').trim();
    } else if (!line.startsWith('#') && pending) {
      if (/^https?:\/\//i.test(line) && !seenUrls.has(line)) {
        seenUrls.add(line);
        pending.url = line;
        pending.uid = `${listId}|${line}`;
        if (pendingUa) pending.ua = pendingUa;
        if (pendingRef) pending.referer = pendingRef;
        channels.push(pending);
      }
      pending = null;
      pendingUa = '';
      pendingRef = '';
    }
  }
  return channels;
}

export function serializeM3U(channels) {
  const lines = ['#EXTM3U'];
  for (const ch of channels || []) {
    const logo = ch.logo ? ` tvg-logo="${String(ch.logo).replace(/"/g, '')}"` : '';
    const grp = ch.group ? ` group-title="${String(ch.group).replace(/"/g, '')}"` : '';
    lines.push(`#EXTINF:-1${logo}${grp},${ch.name || 'Canal'}`);
    lines.push(ch.url);
  }
  return lines.join('\n') + '\n';
}

export function hasLocalProxy() {
  if (typeof location === 'undefined') return false;
  if (location.protocol === 'file:') return false;
  if (/\.github\.io$/i.test(location.hostname)) return false;
  return true;
}

export function buildProxyUrl(targetUrl, userAgent = '') {
  const params = new URLSearchParams({ url: targetUrl });
  if (userAgent) params.set('ua', userAgent);
  return `/api/proxy?${params.toString()}`;
}

export async function fetchM3uFromUrl(url, sourceName = 'M3U', listId = 'custom', fallbackUrl = '') {
  const ownCfg = getOwnServerConfig();
  const urls = [url, fallbackUrl].filter(Boolean);
  let lastErr = null;

  for (const target of urls) {
    try {
      let text = null;
      try {
        const direct = await fetch(target);
        if (direct.ok) text = await direct.text();
      } catch (_) {}

      if (!text && hasLocalProxy()) {
        const proxied = await fetch(buildProxyUrl(target, ownCfg.ua));
        if (proxied.ok) text = await proxied.text();
      }

      if (text) {
        let channels = parseM3U(text, sourceName, listId);
        // En páginas HTTPS (como GitHub Pages), los navegadores bloquean streams http:// por contenido mixto
        if (typeof location !== 'undefined' && location.protocol === 'https:') {
          const httpsOnly = channels.filter((c) => /^https:\/\//i.test(c.url));
          if (httpsOnly.length) channels = httpsOnly;
        }
        if (channels.length) return channels.slice(0, 400);
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('No se pudo descargar esta lista ahora.');
}

export function getOwnServerConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(OWN_SERVER_KEY) || 'null');
    if (saved && typeof saved === 'object') return saved;
  } catch (_) {}
  return { server: '', user: '', ua: '' };
}

export function saveOwnServerConfig(cfg) {
  const clean = {
    server: String(cfg.server || '').trim(),
    user: String(cfg.user || '').trim(),
    ua: String(cfg.ua || '').trim(),
  };
  try { localStorage.setItem(OWN_SERVER_KEY, JSON.stringify(clean)); } catch (_) {}
  return clean;
}
