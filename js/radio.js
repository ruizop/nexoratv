// Módulo Radio en Vivo para nexoratv (vía Radio Browser API abierta con CORS)
// Miles de emisoras de Chile, Latinoamérica y el mundo reproducibles directo en el navegador y TV.

const RADIO_MIRRORS = [
  'https://de1.api.radio-browser.info',
  'https://at1.api.radio-browser.info',
  'https://nl1.api.radio-browser.info',
];

async function fetchRadioJson(path) {
  let lastErr = null;
  for (const base of RADIO_MIRRORS) {
    try {
      const res = await fetch(`${base}${path}`);
      if (res.ok) return await res.json();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('No se pudo conectar con el directorio de radios.');
}

function normalizeStation(s) {
  return {
    id: s.stationuuid || s.url_resolved || s.url,
    name: String(s.name || 'Radio').trim(),
    url: s.url_resolved || s.url || '',
    favicon: s.favicon || '',
    country: s.country || '',
    countrycode: s.countrycode || '',
    tags: String(s.tags || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(' · '),
    bitrate: Number(s.bitrate || 0),
    votes: Number(s.votes || 0),
  };
}

export async function fetchRadioStations({ country = 'CL', query = '', limit = 60 } = {}) {
  const q = String(query || '').trim();
  let path;
  if (q) {
    path = `/json/stations/search?name=${encodeURIComponent(q)}&limit=${limit}&hidebroken=true&order=clickcount&reverse=true`;
  } else if (country === 'TOP') {
    path = `/json/stations/topclick/${limit}?hidebroken=true`;
  } else {
    path = `/json/stations/bycountrycodeexact/${encodeURIComponent(country)}?limit=${limit}&hidebroken=true&order=clickcount&reverse=true`;
  }

  const raw = await fetchRadioJson(path);
  const seen = new Set();
  const list = [];
  for (const s of Array.isArray(raw) ? raw : []) {
    const item = normalizeStation(s);
    if (!item.url || seen.has(item.url)) continue;
    if (typeof location !== 'undefined' && location.protocol === 'https:' && !/^https:\/\//i.test(item.url)) {
      continue;
    }
    seen.add(item.url);
    list.push(item);
  }
  return list;
}
