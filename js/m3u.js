// Módulo M3U / IPTV y Tu Servidor para nexoratv
// Compatible con listas abiertas M3U y configuración de kinotvapp/kino-plugin-own-server (Apache-2.0)

const CUSTOM_LISTS_KEY = 'nexoratv_custom_m3u_v1';
const OWN_SERVER_KEY = 'nexoratv_own_server_v1';

export const M3U_PRESETS = {
  chile: {
    id: 'chile',
    name: 'Chile TV Abierta',
    urls: [
      'https://iptv-org.github.io/iptv/countries/cl.m3u',
      'https://www.m3u.cl/lista/CL.m3u',
    ],
  },
  espanol: {
    id: 'espanol',
    name: 'Español TV Abierta',
    urls: [
      'https://iptv-org.github.io/iptv/languages/spa.m3u',
    ],
  },
};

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

export function buildProxyUrl(targetUrl, userAgent = '') {
  const params = new URLSearchParams({ url: targetUrl });
  if (userAgent) params.set('ua', userAgent);
  return `/api/proxy?${params.toString()}`;
}

export async function fetchTextWithFallback(url, userAgent = '') {
  try {
    const direct = await fetch(url);
    if (direct.ok) return await direct.text();
  } catch (_) {
    // Intenta vía proxy Vercel si está disponible
  }
  const proxied = await fetch(buildProxyUrl(url, userAgent));
  if (!proxied.ok) throw new Error(`No se pudo cargar la lista (${proxied.status})`);
  return await proxied.text();
}

const presetCache = new Map();
const PRESET_TTL_MS = 3 * 60 * 1000;

export async function loadPresetChannels(presetKey = 'chile', { force = false } = {}) {
  const preset = M3U_PRESETS[presetKey];
  if (!preset) return [];
  const cached = presetCache.get(presetKey);
  if (!force && cached && Date.now() - cached.at < PRESET_TTL_MS) {
    return cached.list;
  }
  const ownCfg = getOwnServerConfig();

  for (const url of preset.urls) {
    try {
      const text = await fetchTextWithFallback(url, ownCfg.ua);
      const list = parseM3U(text, preset.name);
      if (list.length) {
        const sliced = list.slice(0, 350);
        presetCache.set(presetKey, { at: Date.now(), list: sliced });
        return sliced;
      }
    } catch (_) {
      // Prueba siguiente URL del preset
    }
  }
  return [];
}

export function getCustomM3uLists() {
  try {
    const arr = JSON.parse(localStorage.getItem(CUSTOM_LISTS_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

export function saveCustomM3uList(entry) {
  const lists = getCustomM3uLists().filter((x) => x.id !== entry.id);
  lists.unshift(entry);
  try { localStorage.setItem(CUSTOM_LISTS_KEY, JSON.stringify(lists.slice(0, 12))); } catch (_) {}
  return lists;
}

export function deleteCustomM3uList(id) {
  const lists = getCustomM3uLists().filter((x) => x.id !== id);
  try { localStorage.setItem(CUSTOM_LISTS_KEY, JSON.stringify(lists)); } catch (_) {}
  return lists;
}

export async function loadAllCustomChannels() {
  const lists = getCustomM3uLists();
  const ownCfg = getOwnServerConfig();
  const out = [];

  for (const item of lists) {
    if (item.raw) {
      out.push(...parseM3U(item.raw, item.name));
    } else if (item.url) {
      try {
        const text = await fetchTextWithFallback(item.url, ownCfg.ua);
        out.push(...parseM3U(text, item.name));
      } catch (_) {}
    }
  }
  return out;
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
