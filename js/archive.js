// Módulo Internet Archive para nexoratv
// Basado en la lógica de kinotvapp/kino-plugin-archive (Apache-2.0)

const BASE = 'https://archive.org';
const FIELDS = ['identifier', 'title', 'year', 'description', 'subject'];
const VALID_ID = /^[A-Za-z0-9._-]{1,100}$/;
const PLAYABLE_EXT = /\.(mp4|m4v|webm)$/i;
const SUBTITLE_EXT = /\.(vtt|srt)$/i;
const FORMAT_RANK = ['h.264 hd', 'h.264', 'mpeg4', '512kb mpeg4'];

const PLAYABLE = 'format:("h.264" OR "MPEG4" OR "512Kb MPEG4" OR "h.264 HD" OR "WebM")';
const MOVIES_FILTER = 'mediatype:(movies) AND ' + PLAYABLE;
const PUBLIC_DOMAIN = '(licenseurl:(*publicdomain*) OR (year:[1900 TO 1963] AND -licenseurl:[* TO *]))';
const NOT_ADULT = 'NOT subject:(sex OR sexy OR erotic OR erotica OR nudity OR nudist OR nude OR adult OR porn OR exploitation OR xxx) AND NOT title:(sex OR sexy OR erotic OR nude OR nudist OR porn OR xxx)';
const CURATED = ' AND ' + MOVIES_FILTER + ' AND ' + PUBLIC_DOMAIN + ' AND ' + NOT_ADULT;

export const ARCHIVE_QUERIES = {
  movies: 'collection:(feature_films)' + CURATED,
  series: 'collection:(classic_tv)' + CURATED,
  kids: 'collection:(animationandcartoons)' + CURATED,
};

// ImDb IDs conocidos para títulos clásicos populares (enriquecidos por Poster Pro)
const KNOWN_IMDB = {
  night_of_the_living_dead: 'tt0063350',
  Charade1963: 'tt0056923',
  his_girl_friday: 'tt0032599',
  the_general_1926: 'tt0017925',
  house_on_haunted_hill_ipod: 'tt0051744',
  carnival_of_souls: 'tt0055830',
  nosferatu_1922: 'tt0013442',
  plan_9_from_outer_space: 'tt0052077',
  detour: 'tt0037638',
  d_o_a_1949: 'tt0042369',
};

function first(v) {
  return Array.isArray(v) ? v[0] : v;
}

function advancedUrl(query, rows = 24, page = 1, sort = 'downloads desc') {
  const parts = ['q=' + encodeURIComponent(query)];
  for (const f of FIELDS) parts.push('fl%5B%5D=' + f);
  parts.push('sort%5B%5D=' + encodeURIComponent(sort), 'rows=' + rows, 'page=' + page, 'output=json');
  return BASE + '/advancedsearch.php?' + parts.join('&');
}

function toCard(doc, kind) {
  const desc = [].concat(doc.description || []).join(' ').replace(/<[^>]*>/g, '').trim();
  const id = doc.identifier;
  return {
    id,
    title: String(first(doc.title) || id),
    year: doc.year ? String(first(doc.year)).slice(0, 4) : '',
    kind,
    imdbId: KNOWN_IMDB[id] || null,
    poster: `${BASE}/services/img/${encodeURIComponent(id)}`,
    overview: desc ? desc.slice(0, 360) : 'Disponible gratis en dominio público vía Internet Archive.',
  };
}

export async function fetchArchiveCollection(kind = 'movies', page = 1, rows = 24) {
  const query = ARCHIVE_QUERIES[kind] || ARCHIVE_QUERIES.movies;
  const res = await fetch(advancedUrl(query, rows, page));
  if (!res.ok) throw new Error('Internet Archive respondió ' + res.status);
  const data = await res.json();
  if (!data.response || !Array.isArray(data.response.docs)) return [];
  return data.response.docs
    .filter((d) => VALID_ID.test(d.identifier))
    .map((d) => toCard(d, kind));
}

export async function searchArchive(rawQuery, rows = 24) {
  const clean = String(rawQuery || '').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim();
  if (!clean) return [];
  const q = `title:(${clean}) AND ${MOVIES_FILTER} AND ${NOT_ADULT}`;
  const res = await fetch(advancedUrl(q, rows, 1));
  if (!res.ok) throw new Error('Error al buscar en Internet Archive');
  const data = await res.json();
  if (!data.response || !Array.isArray(data.response.docs)) return [];
  return data.response.docs
    .filter((d) => VALID_ID.test(d.identifier))
    .map((d) => toCard(d, 'movies'));
}

function naturalSort(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function videoOriginals(files) {
  const playable = new Set();
  for (const f of files) {
    if (!PLAYABLE_EXT.test(f.name)) continue;
    const from = f.source === 'original' ? f.name : f.original;
    if (from) playable.add(from);
  }
  return files
    .filter((f) => f.source === 'original' && playable.has(f.name))
    .sort((a, b) => naturalSort(a.name, b.name));
}

function formatRank(f) {
  const idx = FORMAT_RANK.indexOf(String(f.format || '').toLowerCase());
  return idx === -1 ? FORMAT_RANK.length : idx;
}

function downloadUrl(id, name) {
  return `${BASE}/download/${encodeURIComponent(id)}/${name.split('/').map(encodeURIComponent).join('/')}`;
}

export async function resolveArchiveItem(id, selectedOriginalName = null) {
  const res = await fetch(`${BASE}/metadata/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error('No se pudo obtener el video desde archive.org');
  const meta = await res.json();
  const files = Array.isArray(meta.files) ? meta.files : [];
  const originals = videoOriginals(files);

  if (!originals.length) {
    const fallback = files.find((f) => PLAYABLE_EXT.test(f.name));
    if (!fallback) throw new Error('Este título no tiene un archivo MP4/WebM reproducible.');
    return {
      url: downloadUrl(id, fallback.name),
      subtitles: [],
      episodes: [],
      title: String(first(meta.metadata && meta.metadata.title) || id),
    };
  }

  const chosen = selectedOriginalName
    ? originals.find((o) => o.name === selectedOriginalName) || originals[0]
    : originals[0];

  const family = files
    .filter((f) => (f.name === chosen.name || f.original === chosen.name) && PLAYABLE_EXT.test(f.name))
    .sort((a, b) => formatRank(a) - formatRank(b));

  const best = family[0] || chosen;
  const stem = chosen.name.replace(/\.[^./]+$/, '') + '.';
  const subtitles = files
    .filter((f) => SUBTITLE_EXT.test(f.name) && f.name.startsWith(stem) && /\.vtt$/i.test(f.name))
    .map((f) => ({
      lang: /[._](es|spa|spanish)[._]/i.test(f.name) ? 'es' : 'en',
      label: /[._](es|spa|spanish)[._]/i.test(f.name) ? 'Español' : 'English',
      url: downloadUrl(id, f.name),
    }));

  const episodes = originals.length > 1
    ? originals.map((f, i) => ({
        index: i + 1,
        name: f.name,
        title: f.title || f.name.replace(/\.[^./]+$/, '').replace(/[_-]+/g, ' '),
      }))
    : [];

  return {
    url: downloadUrl(id, best.name),
    format: best.format || 'MP4',
    subtitles,
    episodes,
    activeEpisode: chosen.name,
    title: String(first(meta.metadata && meta.metadata.title) || id),
  };
}
