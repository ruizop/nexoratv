// Módulo M3U / IPTV para nexoratv (estilo IPTVnator — carga rápida, exportación .m3u y listas públicas listas)

const OWN_SERVER_KEY = 'nexoratv_own_server_v1';

export const PUBLIC_M3U_CATALOG = [
  {
    id: 'pub_chile',
    name: '🇨🇱 Chile TV Abierta',
    desc: 'Canales abiertos y regionales de Chile (iptv-org)',
    url: 'https://iptv-org.github.io/iptv/countries/cl.m3u',
    fallbackUrl: 'https://www.m3u.cl/lista/CL.m3u',
  },
  {
    id: 'pub_espanol',
    name: '🌎 TV en Español',
    desc: 'Canales abiertos en español de Latinoamérica y España',
    url: 'https://iptv-org.github.io/iptv/languages/spa.m3u',
  },
  {
    id: 'pub_argentina',
    name: '🇦🇷 Argentina TV Abierta',
    desc: 'Señales públicas y regionales de Argentina',
    url: 'https://iptv-org.github.io/iptv/countries/ar.m3u',
  },
  {
    id: 'pub_mexico',
    name: '🇲🇽 México TV Abierta',
    desc: 'Canales abiertos y noticias de México',
    url: 'https://iptv-org.github.io/iptv/countries/mx.m3u',
  },
  {
    id: 'pub_espana',
    name: '🇪🇸 España TV Abierta',
    desc: 'Canales TDT y autonómicos públicos de España',
    url: 'https://iptv-org.github.io/iptv/countries/es.m3u',
  },
  {
    id: 'pub_noticias',
    name: '📰 Noticias Internacionales',
    desc: 'Canales de noticias 24/7 en vivo',
    url: 'https://iptv-org.github.io/iptv/categories/news.m3u',
  },
  {
    id: 'pub_musica',
    name: '🎵 Música y Videos',
    desc: 'Canales musicales gratuitos 24/7',
    url: 'https://iptv-org.github.io/iptv/categories/music.m3u',
  },
  {
    id: 'pub_deportes',
    name: '⚽ Deportes Abiertos',
    desc: 'Señales deportivas libres en vivo',
    url: 'https://iptv-org.github.io/iptv/categories/sports.m3u',
  },
];

export function parseM3U(text, sourceLabel = 'M3U') {
  const lines = String(text || '').split(/\r?\n/);
  const channels = [];
  let pending = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF')) {
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const idMatch = line.match(/tvg-id="([^"]*)"/i);
      const comma = line.lastIndexOf(',');
      const name = (comma >= 0 ? line.slice(comma + 1) : 'Canal').trim() || 'Canal sin nombre';
      const group = (groupMatch && groupMatch[1] ? groupMatch[1].split(';')[0] : 'General').trim() || 'General';
      pending = {
        id: (idMatch && idMatch[1]) || `${sourceLabel}-${channels.length + 1}`,
        name,
        group,
        logo: logoMatch ? logoMatch[1].trim() : '',
        source: sourceLabel,
        url: '',
      };
    } else if (!line.startsWith('#') && pending) {
      if (/^https?:\/\//i.test(line)) {
        pending.url = line;
        pending.uid = `${pending.name}|${line}`;
        channels.push(pending);
      }
      pending = null;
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

export function buildProxyUrl(targetUrl, userAgent = '') {
  const params = new URLSearchParams({ url: targetUrl });
  if (userAgent) params.set('ua', userAgent);
  return `/api/proxy?${params.toString()}`;
}

export async function fetchM3uFromUrl(url, sourceName = 'M3U', fallbackUrl = '') {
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

      if (!text) {
        const proxied = await fetch(buildProxyUrl(target, ownCfg.ua));
        if (proxied.ok) text = await proxied.text();
      }

      if (text) {
        const channels = parseM3U(text, sourceName);
        if (channels.length) return channels;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('No se pudo descargar la lista (verifica la URL o si requiere proxy en Vercel).');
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
