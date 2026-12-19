// Controlador principal de nexoratv — experiencia simple estilo MagisTV / XuperTV
import { fetchArchiveCollection, searchArchive, resolveArchiveItem } from './archive.js';
import { getEnhancedPosterUrl, getPosterProConfig, savePosterProConfig } from './poster-pro.js';
import {
  loadPresetChannels,
  loadAllCustomChannels,
  getCustomM3uLists,
  saveCustomM3uList,
  deleteCustomM3uList,
  getOwnServerConfig,
  saveOwnServerConfig,
} from './m3u.js';
import {
  fetchPluginsDirectory,
  CATEGORY_LABELS,
  getActivePluginIds,
  saveActivePluginIds,
} from './plugins.js';
import { playLiveStream, destroyLivePlayer, playVodVideo } from './player.js';

const FAV_CHANNELS_KEY = 'nexoratv_fav_channels_v1';
const FAV_MEDIA_KEY = 'nexoratv_fav_media_v1';
const PROGRESS_KEY = 'nexoratv_progress_v1';
const THEME_KEY = 'nexoratv_theme_v1';

const state = {
  view: 'live',
  search: '',
  m3uPreset: 'chile',
  channelGroup: 'Todos',
  channels: [],
  filteredChannels: [],
  currentChannel: null,
  forceProxy: false,
  movies: [],
  moviesPage: 1,
  series: [],
  seriesPage: 1,
  kids: [],
  kidsPage: 1,
  plugins: [],
  pluginsTotal: 0,
  pluginCategory: 'all',
  activePlugins: getActivePluginIds(),
  currentVod: null,
};

// ---- Helpers de almacenamiento ----
function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch (_) { return fallback; }
}
function writeJson(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
}

let favChannels = readJson(FAV_CHANNELS_KEY, []);
let favMedia = readJson(FAV_MEDIA_KEY, []);
let progressMap = readJson(PROGRESS_KEY, {});

// ---- UI Toast & Clock ----
let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
}

function startClock() {
  const el = document.getElementById('liveClock');
  const tick = () => {
    const now = new Date();
    el.textContent = now.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false });
  };
  tick();
  setInterval(tick, 15000);
}

// ---- Theme Switcher ----
function applyTheme(name) {
  document.documentElement.setAttribute('data-theme', name);
  try { localStorage.setItem(THEME_KEY, name); } catch (_) {}
  document.querySelectorAll('[data-theme-pick]').forEach((b) => {
    b.classList.toggle('active', b.dataset.themePick === name);
  });
}

// ---- View Navigation ----
function switchView(view) {
  state.view = view;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    const active = btn.dataset.view === view;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.view').forEach((sec) => {
    sec.classList.toggle('active', sec.id === 'view-' + view);
  });

  if (view === 'movies' && !state.movies.length) loadVodSection('movies');
  if (view === 'series' && !state.series.length) loadVodSection('series');
  if (view === 'kids' && !state.kids.length) loadVodSection('kids');
  if (view === 'favorites') renderFavorites();
  if (view === 'sources' && !state.plugins.length) loadPlugins();
}

// ---- LIVE TV ----
async function loadChannels(preset = state.m3uPreset) {
  state.m3uPreset = preset;
  state.channelGroup = 'Todos';

  document.querySelectorAll('[data-m3u-preset]').forEach((b) => {
    b.classList.toggle('active', b.dataset.m3uPreset === preset);
  });

  const countEl = document.getElementById('channelCountText');
  const listEl = document.getElementById('channelList');
  countEl.textContent = 'Cargando canales...';
  listEl.innerHTML = '<div class="empty-state">Cargando lista de canales...</div>';

  try {
    state.channels = preset === 'custom'
      ? await loadAllCustomChannels()
      : await loadPresetChannels(preset);
  } catch (_) {
    state.channels = [];
  }

  renderChannelGroups();
  renderChannels();

  if (!state.channels.length && preset === 'custom') {
    listEl.innerHTML = '<div class="empty-state">Aún no tienes listas M3U propias. Pulsa <strong>+ Lista M3U</strong> arriba para agregar una en 1 clic.</div>';
  }
}

function renderChannelGroups() {
  const bar = document.getElementById('channelGroupPills');
  const counts = new Map();
  for (const ch of state.channels) {
    counts.set(ch.group, (counts.get(ch.group) || 0) + 1);
  }
  const topGroups = ['Todos', ...[...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map((x) => x[0])];

  bar.innerHTML = topGroups
    .map((g) => `<button type="button" class="pill ${state.channelGroup === g ? 'active' : ''}" data-group="${escapeAttr(g)}">${escapeHtml(g)}</button>`)
    .join('');

  bar.querySelectorAll('[data-group]').forEach((b) => {
    b.addEventListener('click', () => {
      state.channelGroup = b.dataset.group;
      renderChannelGroups();
      renderChannels();
    });
  });
}

function renderChannels() {
  const q = state.search.toLowerCase();
  state.filteredChannels = state.channels.filter((ch) => {
    if (state.channelGroup !== 'Todos' && ch.group !== state.channelGroup) return false;
    if (!q) return true;
    return ch.name.toLowerCase().includes(q) || ch.group.toLowerCase().includes(q);
  });

  document.getElementById('channelCountText').textContent = `${state.filteredChannels.length} canales disponibles`;
  const listEl = document.getElementById('channelList');

  if (!state.filteredChannels.length) {
    listEl.innerHTML = '<div class="empty-state">No hay canales que coincidan con tu búsqueda.</div>';
    return;
  }

  listEl.innerHTML = state.filteredChannels
    .map((ch, idx) => {
      const isPlaying = state.currentChannel && state.currentChannel.uid === ch.uid;
      const initials = ch.name.slice(0, 2).toUpperCase();
      return `
        <button type="button" class="channel-row ${isPlaying ? 'playing' : ''}" data-ch-idx="${idx}" role="option" aria-selected="${isPlaying}">
          <span class="ch-num">${idx + 1}</span>
          <span class="ch-logo">${ch.logo ? `<img src="${escapeAttr(ch.logo)}" alt="" loading="lazy" onerror="this.remove()">` : escapeHtml(initials)}</span>
          <span class="ch-info">
            <div class="ch-name">${escapeHtml(ch.name)}</div>
            <div class="ch-group">${escapeHtml(ch.group)}</div>
          </span>
          ${isPlaying ? '<span class="ch-badge">VIVO</span>' : ''}
        </button>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-ch-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ch = state.filteredChannels[Number(btn.dataset.chIdx)];
      if (ch) selectChannel(ch);
    });
  });
}

function selectChannel(ch) {
  state.currentChannel = ch;
  renderChannels();

  const video = document.getElementById('liveVideo');
  const overlay = document.getElementById('liveOverlay');
  const titleEl = document.getElementById('npTitle');
  const metaEl = document.getElementById('npMeta');
  const dot = document.getElementById('liveIndicator');

  overlay.classList.remove('hidden');
  document.getElementById('liveOverlayTitle').textContent = `Conectando con ${ch.name}...`;
  document.getElementById('liveOverlaySub').textContent = `${ch.group} · ${ch.source}`;
  document.getElementById('playFirstChannelBtn').classList.add('hidden');

  titleEl.textContent = ch.name;
  metaEl.textContent = `${ch.group} · Conectando señal...`;
  dot.classList.remove('on');
  updateFavChannelBtn();

  playLiveStream(video, ch.url, {
    forceProxy: state.forceProxy,
    onStatus(status) {
      if (status === 'ready') {
        overlay.classList.add('hidden');
        dot.classList.add('on');
        metaEl.textContent = `${ch.group} · En vivo`;
      } else if (status === 'retrying_proxy') {
        metaEl.textContent = `${ch.group} · Reintentando con proxy...`;
      }
    },
    onError(msg) {
      dot.classList.remove('on');
      overlay.classList.remove('hidden');
      document.getElementById('liveOverlayTitle').textContent = ch.name;
      document.getElementById('liveOverlaySub').textContent = msg;
      metaEl.textContent = 'Señal no disponible — prueba el siguiente canal';
    },
  });
}

function zapChannel(delta) {
  if (!state.filteredChannels.length) return;
  const idx = state.currentChannel
    ? state.filteredChannels.findIndex((c) => c.uid === state.currentChannel.uid)
    : -1;
  const nextIdx = idx === -1 ? 0 : (idx + delta + state.filteredChannels.length) % state.filteredChannels.length;
  selectChannel(state.filteredChannels[nextIdx]);
}

function updateFavChannelBtn() {
  const btn = document.getElementById('favChannelBtn');
  const ch = state.currentChannel;
  const isFav = ch && favChannels.some((x) => x.uid === ch.uid);
  btn.textContent = isFav ? '♥ En Mi Lista' : '♡ Favorito';
}

function toggleFavChannel() {
  const ch = state.currentChannel;
  if (!ch) return showToast('Primero selecciona un canal.');
  const exists = favChannels.some((x) => x.uid === ch.uid);
  favChannels = exists ? favChannels.filter((x) => x.uid !== ch.uid) : [ch, ...favChannels].slice(0, 40);
  writeJson(FAV_CHANNELS_KEY, favChannels);
  updateFavChannelBtn();
  showToast(exists ? 'Canal quitado de Mi Lista.' : `${ch.name} guardado en Mi Lista.`);
}

// ---- VOD SECTIONS (Películas, Series, Animación) ----
async function loadVodSection(kind, append = false) {
  const grid = document.getElementById(kind + 'Grid');
  const pageKey = kind + 'Page';
  if (!append) {
    state[pageKey] = 1;
    grid.innerHTML = '<div class="empty-state">Cargando catálogo...</div>';
  } else {
    state[pageKey] += 1;
  }

  try {
    const items = await fetchArchiveCollection(kind, state[pageKey], 24);
    state[kind] = append ? [...state[kind], ...items] : items;
    renderVodGrid(kind, state[kind]);
  } catch (err) {
    if (!append) grid.innerHTML = `<div class="empty-state">No se pudo cargar el catálogo: ${escapeHtml(err.message)}</div>`;
  }
}

function renderVodGrid(kind, items) {
  const grid = document.getElementById(kind + 'Grid');
  const q = state.search.toLowerCase();
  const list = q ? items.filter((x) => x.title.toLowerCase().includes(q) || (x.year || '').includes(q)) : items;

  if (!list.length) {
    grid.innerHTML = '<div class="empty-state">Sin resultados aquí. Pulsa Enter en el buscador para buscar en todo Internet Archive.</div>';
    return;
  }

  grid.innerHTML = list
    .map((item) => {
      const enhanced = getEnhancedPosterUrl(item);
      return `
        <button type="button" class="media-card" data-vod-id="${escapeAttr(item.id)}" data-vod-kind="${kind}">
          <div class="poster-box">
            <div class="poster-fallback" aria-hidden="true">
              <span class="poster-fallback-icon">🎬</span>
              <span class="poster-fallback-title">${escapeHtml(item.title)}</span>
            </div>
            <img src="${escapeAttr(enhanced)}" alt="${escapeAttr(item.title)}" loading="lazy" onerror="if(this.dataset.tried!=='1'&&this.src!=='${escapeAttr(item.poster)}'){this.dataset.tried='1';this.src='${escapeAttr(item.poster)}';}else{this.style.display='none';}" />
            ${item.year ? `<span class="poster-year">${escapeHtml(item.year)}</span>` : ''}
            <div class="poster-play"><span>▶</span></div>
          </div>
          <div class="media-body">
            <div class="media-title">${escapeHtml(item.title)}</div>
            <div class="media-meta">${item.kind === 'series' ? 'Serie · Capítulos' : 'Dominio público'}</div>
          </div>
        </button>
      `;
    })
    .join('');

  grid.querySelectorAll('.media-card').forEach((card) => {
    card.addEventListener('click', () => {
      const found = list.find((x) => x.id === card.dataset.vodId);
      if (found) openVodModal(found);
    });
  });
}

async function openVodModal(item, episodeName = null) {
  state.currentVod = item;
  const modal = document.getElementById('vodModal');
  const video = document.getElementById('vodVideo');
  const loading = document.getElementById('vodLoading');
  const epsWrap = document.getElementById('vodEpisodesWrap');
  const epsList = document.getElementById('vodEpisodesList');

  // Pausar TV en vivo para no mezclar audio
  destroyLivePlayer(document.getElementById('liveVideo'));

  modal.classList.remove('hidden');
  document.getElementById('vodBadge').textContent = item.kind === 'series' ? 'Serie' : item.kind === 'kids' ? 'Animación' : 'Película';
  document.getElementById('vodTitle').textContent = item.title;
  document.getElementById('vodDesc').textContent = item.overview || '';
  loading.classList.remove('hidden');
  loading.textContent = 'Buscando mejor calidad de video...';
  epsWrap.classList.add('hidden');
  updateVodFavBtn();

  try {
    const resolved = await resolveArchiveItem(item.id, episodeName);
    loading.classList.add('hidden');

    const progressKey = `${item.id}|${resolved.activeEpisode || 'main'}`;
    const resumeAt = Number(progressMap[progressKey] || 0);
    playVodVideo(video, { url: resolved.url, subtitles: resolved.subtitles, resumeAt });

    // Guardar progreso cada pocos segundos
    video.ontimeupdate = () => {
      if (video.currentTime > 8) {
        progressMap[progressKey] = Math.floor(video.currentTime);
        writeJson(PROGRESS_KEY, progressMap);
      }
    };

    if (resolved.episodes.length) {
      epsWrap.classList.remove('hidden');
      epsList.innerHTML = resolved.episodes
        .map((ep) => `<button type="button" class="ep-btn ${ep.name === resolved.activeEpisode ? 'active' : ''}" data-ep="${escapeAttr(ep.name)}">${ep.index}. ${escapeHtml(ep.title)}</button>`)
        .join('');
      epsList.querySelectorAll('[data-ep]').forEach((btn) => {
        btn.addEventListener('click', () => openVodModal(item, btn.dataset.ep));
      });
    }
  } catch (err) {
    loading.textContent = err.message || 'No se pudo cargar este video.';
  }
}

function closeVodModal() {
  const modal = document.getElementById('vodModal');
  const video = document.getElementById('vodVideo');
  video.pause();
  video.removeAttribute('src');
  video.load();
  modal.classList.add('hidden');
}

function updateVodFavBtn() {
  const item = state.currentVod;
  const isFav = item && favMedia.some((x) => x.id === item.id);
  document.getElementById('vodFavBtn').textContent = isFav ? '♥ En Mi Lista' : '♡ Mi Lista';
}

function toggleFavVod() {
  const item = state.currentVod;
  if (!item) return;
  const exists = favMedia.some((x) => x.id === item.id);
  favMedia = exists ? favMedia.filter((x) => x.id !== item.id) : [item, ...favMedia].slice(0, 60);
  writeJson(FAV_MEDIA_KEY, favMedia);
  updateVodFavBtn();
  showToast(exists ? 'Quitado de Mi Lista.' : `${item.title} guardado en Mi Lista.`);
}

// ---- FAVORITES VIEW ----
function renderFavorites() {
  const chGrid = document.getElementById('favChannelsGrid');
  if (!favChannels.length) {
    chGrid.innerHTML = '<div class="empty-state">Todavía no marcas canales favoritos en TV en Vivo.</div>';
  } else {
    chGrid.innerHTML = favChannels
      .map((ch, i) => `
        <div class="plugin-card">
          <div class="plugin-top">
            <div>
              <div class="plugin-name">${escapeHtml(ch.name)}</div>
              <div class="plugin-addr">${escapeHtml(ch.group)}</div>
            </div>
            <button type="button" class="btn btn-primary" data-play-fav-ch="${i}">▶ Ver</button>
          </div>
        </div>
      `)
      .join('');
    chGrid.querySelectorAll('[data-play-fav-ch]').forEach((b) => {
      b.addEventListener('click', () => {
        const ch = favChannels[Number(b.dataset.playFavCh)];
        switchView('live');
        selectChannel(ch);
      });
    });
  }

  const mGrid = document.getElementById('favMediaGrid');
  if (!favMedia.length) {
    mGrid.innerHTML = '<div class="empty-state">Guarda películas o series con el botón ♡ Mi Lista para verlas aquí.</div>';
  } else {
    mGrid.innerHTML = favMedia
      .map((item) => `
        <button type="button" class="media-card" data-fav-vod="${escapeAttr(item.id)}">
          <div class="poster-box">
            <img src="${escapeAttr(getEnhancedPosterUrl(item))}" alt="${escapeAttr(item.title)}" loading="lazy" onerror="this.src='${escapeAttr(item.poster)}'" />
            <div class="poster-play"><span>▶</span></div>
          </div>
          <div class="media-body">
            <div class="media-title">${escapeHtml(item.title)}</div>
            <div class="media-meta">${escapeHtml(item.year || 'Guardado')}</div>
          </div>
        </button>
      `)
      .join('');
    mGrid.querySelectorAll('[data-fav-vod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = favMedia.find((x) => x.id === btn.dataset.favVod);
        if (item) openVodModal(item);
      });
    });
  }
}

// ---- SOURCES & PLUGINS VIEW ----
function renderSavedM3u() {
  const wrap = document.getElementById('savedM3uList');
  const lists = getCustomM3uLists();
  if (!lists.length) {
    wrap.innerHTML = '<p class="muted">Aún no hay listas guardadas. Agrega una arriba o usa el botón + Lista M3U.</p>';
    return;
  }
  wrap.innerHTML = lists
    .map((item) => `
      <div class="saved-item">
        <span><strong>${escapeHtml(item.name)}</strong> · ${item.url ? 'URL' : 'Archivo/Texto'}</span>
        <div style="display:flex;gap:6px">
          <button type="button" class="link-btn" data-open-custom>Ver</button>
          <button type="button" class="link-btn" data-del-m3u="${escapeAttr(item.id)}">Borrar</button>
        </div>
      </div>
    `)
    .join('');

  wrap.querySelectorAll('[data-open-custom]').forEach((b) => {
    b.addEventListener('click', () => {
      switchView('live');
      loadChannels('custom');
    });
  });
  wrap.querySelectorAll('[data-del-m3u]').forEach((b) => {
    b.addEventListener('click', () => {
      deleteCustomM3uList(b.dataset.delM3u);
      renderSavedM3u();
      if (state.m3uPreset === 'custom') loadChannels('custom');
      showToast('Lista eliminada.');
    });
  });
}

async function loadPlugins() {
  const stats = document.getElementById('pluginsStatsText');
  stats.textContent = 'Sincronizando kinotvapp/kino-plugins/index.json...';
  const res = await fetchPluginsDirectory();
  state.plugins = res.items;
  state.pluginsTotal = res.total;
  stats.textContent = res.live
    ? `${res.total} plugins en el índice vivo · ${state.activePlugins.size} activos en nexoratv`
    : 'Mostrando los 4 módulos base (sin conexión al índice remoto)';
  renderPluginCategories();
  renderPlugins();
}

function renderPluginCategories() {
  const wrap = document.getElementById('pluginCatPills');
  wrap.innerHTML = Object.entries(CATEGORY_LABELS)
    .map(([k, label]) => `<button type="button" class="pill ${state.pluginCategory === k ? 'active' : ''}" data-pcat="${k}">${label}</button>`)
    .join('');
  wrap.querySelectorAll('[data-pcat]').forEach((b) => {
    b.addEventListener('click', () => {
      state.pluginCategory = b.dataset.pcat;
      renderPluginCategories();
      renderPlugins();
    });
  });
}

function renderPlugins() {
  const grid = document.getElementById('pluginsGrid');
  const q = state.search.toLowerCase();
  const list = state.plugins.filter((p) => {
    if (state.pluginCategory === 'core' && !p.core) return false;
    if (state.pluginCategory !== 'all' && state.pluginCategory !== 'core' && !(p.categories || []).includes(state.pluginCategory)) return false;
    if (!q) return true;
    return (p.name + ' ' + p.address + ' ' + p.description).toLowerCase().includes(q);
  });

  if (!list.length) {
    grid.innerHTML = '<div class="empty-state">No se encontraron plugins con ese filtro.</div>';
    return;
  }

  grid.innerHTML = list
    .slice(0, 60)
    .map((p) => {
      const on = state.activePlugins.has(p.id);
      const tags = (p.categories || []).slice(0, 3).map((c) => `<span class="tag">${CATEGORY_LABELS[c] || c}</span>`).join('');
      return `
        <div class="plugin-card ${on ? 'active' : ''}">
          <div>
            <div class="plugin-top">
              <div>
                <div class="plugin-name">${escapeHtml(p.name)}</div>
                <div class="plugin-addr">${escapeHtml(p.address)}</div>
              </div>
              <button type="button" class="btn ${on ? 'btn-primary' : 'btn-soft'}" data-toggle-p="${escapeAttr(p.id)}">${on ? 'Activo ✓' : '+ Activar'}</button>
            </div>
            <p class="plugin-desc" style="margin-top:8px">${escapeHtml(p.description)}</p>
          </div>
          <div class="plugin-foot">
            <div class="tag-list">${tags}</div>
            <a class="link-btn" href="https://github.com/${encodeURI(p.address)}" target="_blank" rel="noopener">GitHub ↗</a>
          </div>
        </div>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-toggle-p]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleP;
      if (state.activePlugins.has(id)) state.activePlugins.delete(id);
      else state.activePlugins.add(id);
      saveActivePluginIds(state.activePlugins);
      renderPlugins();
    });
  });
}

// ---- Global Search ----
async function handleGlobalSearchSubmit() {
  const q = state.search.trim();
  if (!q) return;
  if (state.view === 'movies' || state.view === 'series' || state.view === 'kids') {
    const grid = document.getElementById(state.view + 'Grid');
    grid.innerHTML = `<div class="empty-state">Buscando "${escapeHtml(q)}" en Internet Archive...</div>`;
    try {
      const found = await searchArchive(q);
      renderVodGrid(state.view, found);
    } catch (_) {
      showToast('Error al buscar en Internet Archive.');
    }
  }
}

// ---- Escaping Helpers ----
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) {
  return escapeHtml(s);
}

// ---- Event Wiring ----
function init() {
  startClock();

  // Theme
  const savedTheme = (() => { try { return localStorage.getItem(THEME_KEY); } catch (_) { return null; } })();
  if (savedTheme) applyTheme(savedTheme);
  document.querySelectorAll('[data-theme-pick]').forEach((b) => {
    b.addEventListener('click', () => applyTheme(b.dataset.themePick));
  });

  // Nav
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.getElementById('brandHomeBtn').addEventListener('click', () => switchView('live'));

  // Presets & Live controls
  document.querySelectorAll('[data-m3u-preset]').forEach((b) => {
    b.addEventListener('click', () => loadChannels(b.dataset.m3uPreset));
  });
  document.getElementById('refreshChannelsBtn').addEventListener('click', () => loadChannels(state.m3uPreset));
  document.getElementById('playFirstChannelBtn').addEventListener('click', () => {
    if (state.filteredChannels.length) selectChannel(state.filteredChannels[0]);
  });
  document.getElementById('prevChannelBtn').addEventListener('click', () => zapChannel(-1));
  document.getElementById('nextChannelBtn').addEventListener('click', () => zapChannel(1));
  document.getElementById('favChannelBtn').addEventListener('click', toggleFavChannel);
  document.getElementById('proxyToggleBtn').addEventListener('click', () => {
    state.forceProxy = !state.forceProxy;
    document.getElementById('proxyToggleBtn').textContent = state.forceProxy ? 'Proxy: Forzado' : 'Proxy: Auto';
    if (state.currentChannel) selectChannel(state.currentChannel);
  });
  document.getElementById('fullscreenLiveBtn').addEventListener('click', () => {
    const box = document.getElementById('livePlayerBox');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else box.requestFullscreen && box.requestFullscreen().catch(() => {});
  });

  // VOD controls
  document.getElementById('moviesLoadMore').addEventListener('click', () => loadVodSection('movies', true));
  document.getElementById('seriesLoadMore').addEventListener('click', () => loadVodSection('series', true));
  document.getElementById('kidsLoadMore').addEventListener('click', () => loadVodSection('kids', true));

  const syncPosterBtn = () => {
    const cfg = getPosterProConfig();
    const btn = document.getElementById('moviesPosterToggle');
    const on = cfg.service !== 'off';
    btn.classList.toggle('active', on);
    btn.textContent = on ? 'Poster Pro: ON' : 'Poster Pro: OFF';
  };
  syncPosterBtn();
  document.getElementById('moviesPosterToggle').addEventListener('click', () => {
    const cfg = getPosterProConfig();
    savePosterProConfig({ ...cfg, service: cfg.service === 'off' ? 'openposterdb' : 'off' });
    syncPosterBtn();
    if (state.movies.length) renderVodGrid('movies', state.movies);
  });

  // VOD modal
  document.getElementById('closeVodBtn').addEventListener('click', closeVodModal);
  document.getElementById('vodFavBtn').addEventListener('click', toggleFavVod);
  document.getElementById('vodModal').addEventListener('click', (e) => {
    if (e.target.id === 'vodModal') closeVodModal();
  });

  // Favorites clear
  document.getElementById('clearHistoryBtn').addEventListener('click', () => {
    favChannels = [];
    favMedia = [];
    progressMap = {};
    writeJson(FAV_CHANNELS_KEY, []);
    writeJson(FAV_MEDIA_KEY, []);
    writeJson(PROGRESS_KEY, {});
    renderFavorites();
    showToast('Mi Lista y progreso limpiados.');
  });

  // Search bar
  const searchInput = document.getElementById('globalSearch');
  const clearBtn = document.getElementById('clearSearchBtn');
  searchInput.addEventListener('input', () => {
    state.search = searchInput.value;
    clearBtn.classList.toggle('hidden', !state.search);
    if (state.view === 'live') renderChannels();
    else if (state.view === 'movies') renderVodGrid('movies', state.movies);
    else if (state.view === 'series') renderVodGrid('series', state.series);
    else if (state.view === 'kids') renderVodGrid('kids', state.kids);
    else if (state.view === 'sources') renderPlugins();
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleGlobalSearchSubmit();
  });
  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    state.search = '';
    clearBtn.classList.add('hidden');
    if (state.view === 'live') renderChannels();
    else if (state.view === 'movies') renderVodGrid('movies', state.movies);
    else if (state.view === 'series') renderVodGrid('series', state.series);
    else if (state.view === 'kids') renderVodGrid('kids', state.kids);
    else if (state.view === 'sources') renderPlugins();
  });

  // Quick M3U Modal
  const qModal = document.getElementById('quickM3uModal');
  document.getElementById('quickAddM3uBtn').addEventListener('click', () => qModal.classList.remove('hidden'));
  document.getElementById('closeQuickM3uBtn').addEventListener('click', () => qModal.classList.add('hidden'));
  qModal.addEventListener('click', (e) => { if (e.target.id === 'quickM3uModal') qModal.classList.add('hidden'); });

  document.getElementById('loadChileM3uClBtn').addEventListener('click', () => {
    document.getElementById('quickM3uName').value = 'Chile m3u.cl';
    document.getElementById('quickM3uUrl').value = 'https://www.m3u.cl/lista/CL.m3u';
  });

  document.getElementById('quickM3uForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('quickM3uName').value.trim();
    const url = document.getElementById('quickM3uUrl').value.trim();
    const raw = document.getElementById('quickM3uRaw').value.trim();
    if (!url && !raw) return showToast('Ingresa una URL o pega texto #EXTM3U.');
    saveCustomM3uList({ id: 'm3u_' + Date.now(), name, url, raw });
    renderSavedM3u();
    qModal.classList.add('hidden');
    e.target.reset();
    switchView('live');
    loadChannels('custom');
    showToast(`Lista "${name}" cargada.`);
  });

  // Sources tab M3U form & file upload
  document.getElementById('m3uForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('m3uName').value.trim();
    const url = document.getElementById('m3uUrl').value.trim();
    if (!url) return showToast('Ingresa una URL M3U o sube un archivo .m3u.');
    saveCustomM3uList({ id: 'm3u_' + Date.now(), name, url, raw: '' });
    renderSavedM3u();
    e.target.reset();
    switchView('live');
    loadChannels('custom');
    showToast(`Lista "${name}" guardada.`);
  });

  document.getElementById('m3uFileInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const name = file.name.replace(/\.(m3u8?|txt)$/i, '');
    saveCustomM3uList({ id: 'm3u_' + Date.now(), name, url: '', raw: text });
    renderSavedM3u();
    switchView('live');
    loadChannels('custom');
    showToast(`Archivo "${file.name}" cargado en Mis M3U.`);
    e.target.value = '';
  });

  // Own Server & Poster Pro settings form
  const ownCfg = getOwnServerConfig();
  const ppCfg = getPosterProConfig();
  document.getElementById('ownServerUrl').value = ownCfg.server || '';
  document.getElementById('ownServerUser').value = ownCfg.user || '';
  document.getElementById('ownServerUa').value = ownCfg.ua || '';
  document.getElementById('posterProServerSelect').value = ppCfg.service || 'openposterdb';
  document.getElementById('posterProKeyInput').value = ppCfg.key || 't0-free-rpdb';

  document.getElementById('ownServerForm').addEventListener('submit', (e) => {
    e.preventDefault();
    saveOwnServerConfig({
      server: document.getElementById('ownServerUrl').value,
      user: document.getElementById('ownServerUser').value,
      ua: document.getElementById('ownServerUa').value,
    });
    savePosterProConfig({
      service: document.getElementById('posterProServerSelect').value,
      key: document.getElementById('posterProKeyInput').value,
    });
    syncPosterBtn();
    showToast('Ajustes de servidor y Poster Pro guardados.');
  });

  // TV Remote / Keyboard Shortcuts (MagisTV / XuperTV feel)
  document.addEventListener('keydown', (e) => {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'Escape') {
      if (!document.getElementById('vodModal').classList.contains('hidden')) closeVodModal();
      if (!qModal.classList.contains('hidden')) qModal.classList.add('hidden');
      return;
    }
    if (state.view === 'live' && document.getElementById('vodModal').classList.contains('hidden')) {
      if (e.key === 'ArrowDown' || e.key === 'ChannelUp') { e.preventDefault(); zapChannel(1); }
      if (e.key === 'ArrowUp' || e.key === 'ChannelDown') { e.preventDefault(); zapChannel(-1); }
      if (e.key === 'f' || e.key === 'F') {
        const box = document.getElementById('livePlayerBox');
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else box.requestFullscreen && box.requestFullscreen().catch(() => {});
      }
    }
  });

  // Carga inicial instantánea
  renderSavedM3u();
  loadChannels('chile');
}

init();
