// Módulo Internet Archive potenciado para nexoratv
// Soporta filtro por década/año, orden por más recientes y búsqueda rápida sin quedar atrapado solo en cine antiguo.

const BASE = 'https://archive.org';
const FIELDS = ['identifier', 'title', 'year', 'description', 'subject'];
const VALID_ID = /^[A-Za-z0-9._-]{1,100}$/;
const PLAYABLE_EXT = /\.(mp4|m4v|webm)$/i;
const SUBTITLE_EXT = /\.(vtt|srt)$/i;
const FORMAT_RANK = ['h.264 hd', 'h.264', 'mpeg4', '512kb mpeg4'];

const PLAYABLE = 'format:("h.264" OR "MPEG4" OR "512Kb MPEG4" OR "h.264 HD" OR "WebM")';
const MOVIES_FILTER = 'mediatype:(movies) AND ' + PLAYABLE;
const NOT_ADULT = 'NOT subject:(sex OR sexy OR erotic OR erotica OR nudity OR nudist OR nude OR adult OR porn OR exploitation OR xxx OR sexuellement OR femdom OR joi OR hentai OR ecchi) AND NOT title:(sex OR sexy OR erotic OR nude OR nudist OR porn OR xxx OR sexuellement OR femdom OR joi OR hentai OR ecchi OR descargar OR "ver online" OR trailer OR teaser OR encartes OR multimedia OR podcast OR conferencia OR webinar OR noticiero OR audiolibro OR "libro completo")';

const BASE_COLLECTIONS = {
  movies: 'collection:(feature_films)',
  series: 'collection:(classic_tv)',
  kids: 'collection:(animationandcartoons)',
};

export const VOD_GENRES = {
  spanish: {
    label: '🇪🇸 En Español',
    query: '',
    customBase: '((collection:(feature_films) AND (language:(spa OR Spanish) OR title:(español OR espanol OR castellano OR latino OR subtitul))) OR (language:(spa OR Spanish) AND subject:("cine mexicano" OR "cine español" OR "cine argentino" OR "cine chileno" OR "pelicula" OR "peliculas" OR "feature_films")))',
  },
  docs: {
    label: '🌍 Documentales ES',
    query: '',
    customBase: '(language:(spa OR Spanish) AND subject:(documental OR documentales OR historia OR naturaleza OR ciencia OR universo))',
  },
  featured: { label: '⭐ Destacadas', query: '' },
  action: { label: '🔥 Acción / Sci-Fi', query: 'AND subject:(action OR sci-fi OR "science fiction" OR adventure OR western)' },
  horror: { label: '👻 Terror / Suspenso', query: 'AND subject:(horror OR thriller OR mystery OR noir)' },
  comedy: { label: '😂 Comedia', query: 'AND subject:(comedy OR romance OR family)' },
};

// Películas y cortos modernos HD de licencia abierta verificados en archive.org (con carátula vertical real 2:3)
export const CURATED_OPEN_MOVIES = [
  {
    id: 'Tears-of-Steel',
    imdbId: 'tt2285752',
    title: 'Tears of Steel (HD)',
    year: '2012',
    kind: 'movies',
    poster: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/70/Tos-poster.png/500px-Tos-poster.png',
    overview: 'Ciencia ficción futurista en Ámsterdam donde un grupo de guerreros y científicos intenta revertir un evento que liberó robots destructivos.',
    originName: 'Cine HD · Sub Español',
  },
  {
    id: 'Sintel',
    imdbId: 'tt1727587',
    title: 'Sintel (Fantasía HD)',
    year: '2010',
    kind: 'movies',
    poster: 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/8f/Sintel_poster.jpg/500px-Sintel_poster.jpg',
    overview: 'Una joven guerrera emprende un viaje peligroso en busca de un pequeño dragón que rescató y perdió.',
    originName: 'Cine HD · Sub Español',
  },
  {
    id: 'elephants_dream_voscastellano',
    imdbId: 'tt0807840',
    title: 'Elephants Dream (Sub Español)',
    year: '2006',
    kind: 'movies',
    poster: 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/e8/Elephants_Dream_s5_both.jpg/500px-Elephants_Dream_s5_both.jpg',
    overview: 'Dos personajes recorren una misteriosa máquina gigante en el primer cortometraje de animación abierta de Blender, con subtítulos en español.',
    originName: 'Sub Español · A la carta',
  },
  {
    id: 'CosmosLaundromatFirstCycle',
    imdbId: 'tt4314006',
    title: 'Cosmos Laundromat (HD)',
    year: '2015',
    kind: 'movies',
    poster: 'https://archive.org/services/img/CosmosLaundromatFirstCycle',
    overview: 'En una isla solitaria, una oveja conoce a un misterioso vendedor que le ofrece vivir infinitas vidas alternativas.',
    originName: 'Cine HD · A la carta',
  },
];

export const CURATED_OPEN_KIDS = [
  {
    id: 'BigBuckBunnyFULLHD60FPS',
    imdbId: 'tt1254207',
    title: 'Big Buck Bunny (Full HD 60fps)',
    year: '2008',
    kind: 'kids',
    poster: 'https://upload.wikimedia.org/wikipedia/commons/thumb/c/c5/Big_buck_bunny_poster_big.jpg/500px-Big_buck_bunny_poster_big.jpg',
    overview: 'Un conejo gigante y bonachón decide darles una lección divertida a tres roedores traviesos del bosque.',
    originName: 'Animación HD · A la carta',
  },
  {
    id: 'spring_blenderopenmovie',
    imdbId: 'tt9461334',
    title: 'Spring (Animación HD)',
    year: '2019',
    kind: 'kids',
    poster: 'https://archive.org/services/img/spring_blenderopenmovie',
    overview: 'Una joven pastora y su perro se enfrentan a antiguos espíritus del bosque para permitir el regreso de la primavera.',
    originName: 'Animación HD · A la carta',
  },
  {
    id: 'CaminandesLlamigos',
    imdbId: 'tt5474518',
    title: 'Caminandes 3: Llamigos',
    year: '2016',
    kind: 'kids',
    poster: 'https://archive.org/services/img/CaminandesLlamigos',
    overview: 'En la Patagonia sudamericana, la llama Koro se enfrenta a un pingüino hambriento por unas bayas en pleno invierno.',
    originName: 'Animación HD · Patagonia',
  },
  {
    id: 'elephants_dream_voscastellano',
    imdbId: 'tt0807840',
    title: 'Elephants Dream (Sub Español)',
    year: '2006',
    kind: 'kids',
    poster: 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/e8/Elephants_Dream_s5_both.jpg/500px-Elephants_Dream_s5_both.jpg',
    overview: 'Animación 3D abierta con subtítulos en español.',
    originName: 'Sub Español · A la carta',
  },
  {
    id: 'Sintel',
    imdbId: 'tt1727587',
    title: 'Sintel (Fantasía Animada HD)',
    year: '2010',
    kind: 'kids',
    poster: 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/8f/Sintel_poster.jpg/500px-Sintel_poster.jpg',
    overview: 'Aventura animada de fantasía sobre una joven y su pequeño dragón.',
    originName: 'Animación HD · Sub Español',
  },
  {
    id: 'GlassHalf1080p',
    title: 'Glass Half (1080p)',
    year: '2015',
    kind: 'kids',
    poster: 'https://archive.org/services/img/GlassHalf1080p',
    overview: 'Dos críticos de arte discuten de forma hilarante frente a las obras de una galería.',
    originName: 'Animación HD · A la carta',
  },
];

export const YEAR_FILTERS = {
  all: { label: 'Todos los años', query: '' },
  '2020s': { label: '2020 – 2026', query: 'AND year:[2020 TO 2026]' },
  '2010s': { label: '2010 – 2019', query: 'AND year:[2010 TO 2019]' },
  '2000s': { label: '2000 – 2009', query: 'AND year:[2000 TO 2009]' },
  '1990s': { label: '1990 – 1999', query: 'AND year:[1990 TO 1999]' },
  '1980s': { label: '1980 – 1989', query: 'AND year:[1980 TO 1989]' },
  '1970s': { label: '1970 – 1979', query: 'AND year:[1970 TO 1979]' },
  classic: { label: 'Clásicas (< 1970)', query: 'AND year:[1900 TO 1969]' },
};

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
  HorrorExpresswithSpanishSubtitles: 'tt0068713',
  TheTorch: 'tt0043059',
  Star_Wreck_In_the_Pirkinning_VOScastellano: 'tt0472566',
  viridiana_202108: 'tt0055601',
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

function toCard(doc, kind, langTag = 'A la carta') {
  const desc = [].concat(doc.description || []).join(' ').replace(/<[^>]*>/g, '').trim();
  const id = doc.identifier;
  const rawYear = doc.year ? Number(String(first(doc.year)).slice(0, 4)) : 0;
  const cleanYear = rawYear >= 1900 && rawYear <= 2026 ? String(rawYear) : '';
  return {
    id,
    title: String(first(doc.title) || id),
    year: cleanYear,
    kind,
    imdbId: KNOWN_IMDB[id] || null,
    poster: `${BASE}/services/img/${encodeURIComponent(id)}`,
    overview: desc ? desc.slice(0, 320) : 'Disponible a la carta en Internet Archive.',
    sourceTag: langTag,
  };
}

export async function fetchArchiveCollection(kind = 'movies', page = 1, rows = 24, { year = 'all', sort = 'popular', genre = 'spanish', lang = 'es' } = {}) {
  let col = BASE_COLLECTIONS[kind] || BASE_COLLECTIONS.movies;
  let genreClause = '';
  let tag = 'A la carta';

  if (kind === 'movies') {
    const gDef = VOD_GENRES[genre];
    if (gDef && gDef.customBase) {
      col = gDef.customBase;
      tag = genre === 'docs' ? 'Documental · ES' : 'Español · VOD';
    } else if (gDef && gDef.query) {
      genreClause = gDef.query;
    }
  } else if (kind === 'series' && lang === 'es') {
    col = '((collection:(classic_tv) AND (language:(spa OR Spanish) OR title:(español OR espanol OR latino OR capitulo OR episodio))) OR (language:(spa OR Spanish) AND subject:(series OR telenovela OR telenovelas OR "series en español" OR "televisión argentina" OR "television mexicana")))';
    tag = 'Español · Serie';
  } else if (kind === 'kids' && lang === 'es') {
    col = '((collection:(animationandcartoons) AND (language:(spa OR Spanish) OR title:(español OR espanol OR latino OR caricaturas OR dibujos))) OR (language:(spa OR Spanish) AND (subject:(caricaturas OR "dibujos animados" OR animacion OR anime) OR title:("audio latino" OR "español latino"))))';
    tag = 'Español · Animación';
  }

  let yearClause = (YEAR_FILTERS[year] && YEAR_FILTERS[year].query) || '';
  if (!yearClause && sort === 'newest') yearClause = 'AND year:[1920 TO 2026]';
  const query = `${col} AND ${MOVIES_FILTER} ${genreClause} ${yearClause} AND ${NOT_ADULT}`.trim();
  const sortExpr = sort === 'newest' ? 'year desc' : sort === 'added' ? 'addeddate desc' : 'downloads desc';

  const res = await fetch(advancedUrl(query, rows, page, sortExpr));
  if (!res.ok) throw new Error('Internet Archive respondió ' + res.status);
  const data = await res.json();
  if (!data.response || !Array.isArray(data.response.docs)) return [];
  return data.response.docs
    .filter((d) => VALID_ID.test(d.identifier))
    .map((d) => toCard(d, kind, tag));
}

export async function searchArchive(rawQuery, rows = 28, { kind = 'movies', year = 'all' } = {}) {
  const clean = String(rawQuery || '').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim();
  if (!clean) return [];
  const yearClause = (YEAR_FILTERS[year] && YEAR_FILTERS[year].query) || '';
  const q = `(title:(${clean}) OR subject:(${clean})) AND ${MOVIES_FILTER} ${yearClause} AND ${NOT_ADULT}`;
  const res = await fetch(advancedUrl(q, rows, 1, 'downloads desc'));
  if (!res.ok) throw new Error('Error al buscar en Internet Archive');
  const data = await res.json();
  if (!data.response || !Array.isArray(data.response.docs)) return [];
  return data.response.docs
    .filter((d) => VALID_ID.test(d.identifier))
    .map((d) => toCard(d, kind));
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
    const playableAll = files
      .filter((f) => PLAYABLE_EXT.test(f.name))
      .sort((a, b) => formatRank(a) - formatRank(b));
    const fallback = playableAll[0] || files.find((f) => /\.ogv$/i.test(f.name));
    if (!fallback) throw new Error('Este título no tiene un archivo MP4/WebM reproducible.');
    return {
      url: downloadUrl(id, fallback.name),
      format: fallback.format || 'MP4',
      subtitles: [],
      episodes: [],
      activeEpisode: fallback.name,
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
