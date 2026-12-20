// Controlador principal de nexoratv — Cinema Moderno · Smart TV + Celular · Filtros Compactos · 244 Plugins (incl. +18) con Confirmación
import {
  getAllPlaylists,
  savePlaylist,
  deletePlaylist,
  getMeta,
  setMeta,
  exportFullBackup,
  importFullBackup,
} from './storage.js';
import {
  CURATED_M3U_LISTS,
  parseM3U,
  serializeM3U,
  fetchM3uFromUrl,
  getOwnServerConfig,
  saveOwnServerConfig,
  hasLocalProxy,
} from './m3u.js';
import {
  fetchXtreamLivePlaylist,
  fetchXtreamVod,
  fetchXtreamSeries,
  fetchXtreamSeriesEpisodes,
} from './xtream.js';
import {
  fetchArchiveCollection,
  searchArchive,
  resolveArchiveItem,
  YEAR_FILTERS,
  CURATED_OPEN_MOVIES,
  CURATED_OPEN_KIDS,
} from './archive.js';
import { fetchSpanishFastCatalog, fetchGlobalFastCatalog } from './vod-live.js';
import {
  fetchPeertubeSpanishCatalog,
  searchPeertubeSpanish,
  resolvePeertubeItem,
} from './peertube.js';
import {
  fetchOpenSubtitles,
  loadSubtitleAsVttBlob,
  loadLocalSubtitleFile,
} from './subtitles.js';
import { fetchAllCommunityPlugins, PLUGIN_CATEGORIES } from './plugins.js';
import { fetchRadioStations } from './radio.js';
import { fetchThemeFromPluginRepo, applyCustomPluginTheme, clearCustomPluginTheme } from './themes.js';
import { getEnhancedPosterUrl, getPosterProConfig, savePosterProConfig } from './poster-pro.js';
import {
  playLiveStream,
  destroyLivePlayer,
  playVodVideo,
  clearSubtitleTracks,
  applySubtitleTrack,
} from './player.js';
import { initTvNavigation, isSmartTvEnvironment } from './tv-nav.js';

const THEME_KEY = 'nexoratv_theme_v1';

const SORT_OPTIONS = [
  { key: 'popular', label: 'Más populares' },
  { key: 'newest', label: 'Más recientes' },
  { key: 'az', label: 'A – Z' },
];

const state = {
  view: 'live',
  search: '',
  // Persisted TV lists (IndexedDB)
  savedLists: new Map(),
  // Live health check map (data/health.json)
  aliveUrls: new Set(),
  deadUrls: new Set(),
  // All community plugins (including +18, Themes, Radio, Stremio Subtitles)
  communityPlugins: [],
  activePluginIds: new Set(),
  customTheme: null,
  pluginsLoaded: false,
  pluginsCat: 'all',
  pluginsSearch: '',
  pluginsShown: 48,
  // Live TV filters
  sourceFilter: 'all',
  categoryFilter: 'Todas',
  onlyAlive: false,
  onlyFavs: false,
  onlyHd: false,
  sortAz: false,
  filteredChannels: [],
  currentChannel: null,
  lastChannel: null,
  forceProxy: false,
  // Dedicated Canales 24/7 view (Cine, Series, Anime continuos en vivo)
  live247Cat: 'movies_es',
  live247Query: '',
  live247Items: [],
  // Radio state
  radioCountry: 'CL',
  radioQuery: '',
  radioStations: [],
  currentRadio: null,
  // Sources view tabs
  srcTab: 'tv',
  listRegionFilter: 'Todas',
  // 100% On-Demand VOD state (play, pause, seek, chapters, subtitles)
  archiveEnabled: true,
  moviesGenre: 'spanish',
  movies: [],
  moviesPage: 1,
  moviesYear: 'all',
  moviesSort: 'popular',
  moviesQuery: '',
  seriesLang: 'es',
  series: [],
  seriesPage: 1,
  seriesYear: 'all',
  seriesSort: 'popular',
  seriesQuery: '',
  kidsLang: 'es',
  kids: [],
  kidsPage: 1,
  kidsQuery: '',
  // Favorites, subtitles & progress
  favChannels: [],
  favMedia: [],
  progressMap: {},
  currentVod: null,
  currentSubTracks: [],
  subReqSeq: 0,
  pendingConfirmAction: null,
  deferredInstallPrompt: null,
};

// ---- Helpers ----
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) {
  return escapeHtml(s);
}

// Encuadre inteligente de carátulas: nunca estira ni recorta carátulas horizontales/cuadradas
window.__nexoraFitPoster = function (img) {
  const box = img && img.closest('.poster-box');
  if (!box) return;
  const fb = box.querySelector('.poster-fallback');
  if (fb) fb.style.display = 'none';
  if (box.classList.contains('is-live-card')) return;
  const w = img.naturalWidth || 0;
  const h = img.naturalHeight || 0;
  if (w > 0 && h > 0 && w / h > 0.86) {
    box.classList.add('is-framed');
    const amb = box.querySelector('.poster-ambient');
    if (amb) amb.style.backgroundImage = `url("${(img.currentSrc || img.src).replace(/"/g, '%22')}")`;
  } else {
    box.classList.remove('is-framed');
  }
};

window.__nexoraPosterError = function (img, fallbackUrl) {
  if (fallbackUrl && img.dataset.tried !== '1' && img.src !== fallbackUrl) {
    img.dataset.tried = '1';
    img.src = fallbackUrl;
    return;
  }
  img.style.display = 'none';
  const box = img.closest('.poster-box');
  if (box) {
    box.classList.remove('is-framed');
    const fb = box.querySelector('.poster-fallback');
    if (fb) fb.style.display = 'flex';
  }
};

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
    if (el) el.textContent = new Date().toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false });
  };
  tick();
  setInterval(tick, 15000);
}

function downloadFile(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function syncCustomThemeBtn() {
  const btn = document.getElementById('resetPluginThemeBtn');
  if (btn) btn.classList.toggle('hidden', !state.customTheme);
}

function applyTheme(name, clearCustom = true) {
  if (clearCustom) {
    clearCustomPluginTheme();
    state.customTheme = null;
    setMeta('customTheme', null).catch(() => {});
    syncCustomThemeBtn();
  }
  document.documentElement.setAttribute('data-theme', name);
  try { localStorage.setItem(THEME_KEY, name); } catch (_) {}
  document.querySelectorAll('[data-theme-pick]').forEach((b) => {
    b.classList.toggle('active', b.dataset.themePick === name && !state.customTheme);
  });
}

// ---- Mobile Drawer Helpers ----
function openMobileDrawer() {
  document.getElementById('appSidebar').classList.add('mobile-open');
  document.getElementById('drawerBackdrop').classList.remove('hidden');
}
function closeMobileDrawer() {
  document.getElementById('appSidebar').classList.remove('mobile-open');
  document.getElementById('drawerBackdrop').classList.add('hidden');
}

// ---- Collapsible Panel Helper (Works identically on Mobile Touch + Smart TV D-pad!) ----
function toggleCollapsible(panelId, triggerId, groupPanelIds = []) {
  const panel = document.getElementById(panelId);
  const trigger = document.getElementById(triggerId);
  const willOpen = panel.classList.contains('hidden');

  for (const id of groupPanelIds) {
    const p = document.getElementById(id);
    if (p && id !== panelId) p.classList.add('hidden');
  }
  document.querySelectorAll('.menu-trigger').forEach((b) => {
    if (b.id !== triggerId) {
      b.classList.remove('open');
      b.setAttribute('aria-expanded', 'false');
    }
  });

  panel.classList.toggle('hidden', !willOpen);
  if (trigger) {
    trigger.classList.toggle('open', willOpen);
    trigger.setAttribute('aria-expanded', String(willOpen));
  }
}

function closeAllLivePanels() {
  ['liveSourcePanel', 'liveCatPanel', 'filterDrawer'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
  ['liveSourceMenuBtn', 'liveCatMenuBtn', 'toggleFilterDrawerBtn'].forEach((id) => {
    const btn = document.getElementById(id);
    if (btn) {
      btn.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    }
  });
}

// ---- Confirmation Modal (Lists, Plugins, +18 Age Check, Archive Toggle) ----
function openConfirmModal({ badge = 'Confirmación', title, body, confirmText = '✓ Confirmar', isDanger = false, onConfirm }) {
  state.pendingConfirmAction = onConfirm;
  document.getElementById('confirmBadge').textContent = badge;
  document.getElementById('confirmTitle').textContent = title;
  document.getElementById('confirmBody').textContent = body;
  const btn = document.getElementById('acceptConfirmBtn');
  btn.textContent = confirmText;
  btn.className = isDanger ? 'btn btn-primary' : 'btn btn-save';
  document.getElementById('confirmModal').classList.remove('hidden');
}

function closeConfirmModal() {
  state.pendingConfirmAction = null;
  document.getElementById('confirmModal').classList.add('hidden');
}

// ---- Active Lists & Badges ----
const CURATED_IDS = new Set(CURATED_M3U_LISTS.map((c) => c.id));
const REMOVED_LEGACY_IDS = new Set(['cl_m3ucl']);

function getActiveLists() {
  return [...state.savedLists.values()].filter(
    (l) => l && l.active === true && Array.isArray(l.channels) && l.channels.length > 0
  );
}

function getAllActiveChannels() {
  const seen = new Set();
  const out = [];
  for (const list of getActiveLists()) {
    for (const ch of list.channels || []) {
      if (!ch || !ch.url || seen.has(ch.url)) continue;
      seen.add(ch.url);
      out.push({ ...ch, listId: list.id, source: list.name });
    }
  }
  return out;
}

function updateActiveBadges() {
  const activeTvLists = getActiveLists();
  const activeCount = activeTvLists.length;
  const badge = document.getElementById('activeListsNavBadge');
  if (badge) badge.textContent = String(activeCount);

  const tvCountSpan = document.getElementById('tvListsCountSpan');
  if (tvCountSpan) tvCountSpan.textContent = String(CURATED_M3U_LISTS.length);

  const sum = document.getElementById('listsSummaryText');
  if (sum) {
    const chCount = getAllActiveChannels().length;
    sum.textContent = `${activeCount} lista${activeCount === 1 ? '' : 's'} TV activa${activeCount === 1 ? '' : 's'} · ${chCount} canales guardados`;
  }
}

// ---- LIVE TV COMPACT COLLAPSIBLE FILTERS (Touch + TV Remote Friendly) ----
function renderLiveFilterControls() {
  const activeLists = getActiveLists();
  const allChannels = getAllActiveChannels();

  if (state.sourceFilter !== 'all' && state.sourceFilter !== 'favs' && !activeLists.some((l) => l.id === state.sourceFilter)) {
    state.sourceFilter = 'all';
  }

  // Label on Source button
  const srcLabel =
    state.sourceFilter === 'all'
      ? `Todas (${allChannels.length})`
      : state.sourceFilter === 'favs'
      ? `♥ Favoritos (${state.favChannels.length})`
      : `${state.savedLists.get(state.sourceFilter)?.name || 'Lista'} (${state.savedLists.get(state.sourceFilter)?.channels?.length || 0})`;
  document.getElementById('liveSourceLabel').textContent = srcLabel;

  // Source custom chips
  const srcOpts = [
    { id: 'all', label: `Todas activas (${allChannels.length})` },
    ...activeLists.map((l) => ({ id: l.id, label: `${l.name} (${(l.channels || []).length})` })),
    { id: 'favs', label: `♥ Favoritos (${state.favChannels.length})` },
  ];
  const srcWrap = document.getElementById('liveSourceOptions');
  srcWrap.innerHTML = srcOpts
    .map((o) => `<button type="button" class="mini-chip ${state.sourceFilter === o.id ? 'active' : ''}" data-pick-src="${escapeAttr(o.id)}">${escapeHtml(o.label)}</button>`)
    .join('');
  srcWrap.querySelectorAll('[data-pick-src]').forEach((b) => {
    b.addEventListener('click', () => {
      state.sourceFilter = b.dataset.pickSrc;
      state.categoryFilter = 'Todas';
      closeAllLivePanels();
      renderLiveFilterControls();
      renderChannels();
    });
  });

  // Categories computed from selected source
  const basePool =
    state.sourceFilter === 'favs'
      ? state.favChannels
      : state.sourceFilter === 'all'
      ? allChannels
      : (state.savedLists.get(state.sourceFilter)?.channels || []);

  const catCounts = new Map();
  for (const ch of basePool) {
    const g = ch.group || 'General';
    catCounts.set(g, (catCounts.get(g) || 0) + 1);
  }
  const sortedCats = [...catCounts.entries()].sort((a, b) => b[1] - a[1]);

  if (state.categoryFilter !== 'Todas' && !catCounts.has(state.categoryFilter)) {
    state.categoryFilter = 'Todas';
  }

  document.getElementById('liveCatLabel').textContent =
    state.categoryFilter === 'Todas'
      ? 'Categorías'
      : `${state.categoryFilter} (${catCounts.get(state.categoryFilter) || 0})`;

  const catWrap = document.getElementById('liveCatOptions');
  catWrap.innerHTML = [
    `<button type="button" class="mini-chip ${state.categoryFilter === 'Todas' ? 'active' : ''}" data-pick-cat="Todas">Todas (${basePool.length})</button>`,
    ...sortedCats.map(
      ([cat, n]) => `<button type="button" class="mini-chip ${state.categoryFilter === cat ? 'active' : ''}" data-pick-cat="${escapeAttr(cat)}">${escapeHtml(cat)} (${n})</button>`
    ),
  ].join('');
  catWrap.querySelectorAll('[data-pick-cat]').forEach((b) => {
    b.addEventListener('click', () => {
      state.categoryFilter = b.dataset.pickCat;
      closeAllLivePanels();
      renderLiveFilterControls();
      renderChannels();
    });
  });

  document.getElementById('chipOnlyAlive').classList.toggle('active', state.onlyAlive);
  document.getElementById('chipOnlyFavs').classList.toggle('active', state.onlyFavs);
  document.getElementById('chipOnlyHd').classList.toggle('active', state.onlyHd);
  document.getElementById('chipSortAz').classList.toggle('active', state.sortAz);
  const anyQuick = state.onlyAlive || state.onlyFavs || state.onlyHd || state.sortAz;
  document.getElementById('toggleFilterDrawerBtn').classList.toggle('active', anyQuick);
}

function renderChannels() {
  const basePool =
    state.sourceFilter === 'favs'
      ? state.favChannels
      : state.sourceFilter === 'all'
      ? getAllActiveChannels()
      : (state.savedLists.get(state.sourceFilter)?.channels || []);

  const favUrls = new Set(state.favChannels.map((c) => c.url));
  const q = state.search.trim().toLowerCase();

  let list = basePool.filter((ch) => {
    if (state.categoryFilter !== 'Todas' && (ch.group || 'General') !== state.categoryFilter) return false;
    if (state.onlyAlive && !state.aliveUrls.has(ch.url)) return false;
    if (state.onlyFavs && !favUrls.has(ch.url)) return false;
    if (state.onlyHd && !ch.hd && !/\b(1080p|720p|4k|hd)\b/i.test(ch.rawName || ch.name || '')) return false;
    if (!q) return true;
    return (ch.name || '').toLowerCase().includes(q) || (ch.group || '').toLowerCase().includes(q) || (ch.source || '').toLowerCase().includes(q);
  });

  if (state.sortAz) {
    list = [...list].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'es'));
  } else if (state.aliveUrls.size > 0) {
    // Priorizar canales verificados en línea 🟢 arriba y caídos al final
    const score = (c) => (state.aliveUrls.has(c.url) ? 0 : state.deadUrls.has(c.url) ? 2 : 1);
    list = [...list].sort((a, b) => score(a) - score(b));
  }

  state.filteredChannels = list;
  document.getElementById('channelCountText').textContent = `${list.length} canales`;

  const listEl = document.getElementById('channelList');
  if (!list.length) {
    listEl.innerHTML =
      getActiveLists().length === 0
        ? '<div class="empty-state">No hay listas TV activas. Ve a <strong>Listas y Plugins</strong> para activar Chile u otros países.</div>'
        : '<div class="empty-state">Sin canales con estos filtros. Prueba limpiar filtros o buscar otro nombre.</div>';
    return;
  }

  listEl.innerHTML = list
    .slice(0, 400)
    .map((ch, idx) => {
      const isPlaying = state.currentChannel && state.currentChannel.url === ch.url;
      const isAlive = state.aliveUrls.has(ch.url);
      const initials = (ch.name || 'TV').slice(0, 2).toUpperCase();
      return `
        <button type="button" class="channel-row ${isPlaying ? 'playing' : ''}" data-ch-idx="${idx}" role="option" aria-selected="${isPlaying}">
          <span class="ch-num">${idx + 1}</span>
          <span class="ch-logo">${ch.logo ? `<img src="${escapeAttr(ch.logo)}" alt="" loading="lazy" onerror="this.remove()">` : escapeHtml(initials)}</span>
          <span class="ch-info">
            <div class="ch-name">${isAlive ? '<span class="ch-alive" title="Verificado en línea"></span>' : ''}${escapeHtml(ch.name)}</div>
            <div class="ch-group">${escapeHtml(ch.group || 'General')}${state.sourceFilter === 'all' && getActiveLists().length > 1 ? ` · ${escapeHtml(ch.source || '')}` : ''}</div>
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

let tvZapOsdTimer = null;
let numericZapBuffer = '';
let numericZapTimer = null;

function showTvZapOsd(channelNumLabel, name, sub = 'EN VIVO', durationMs = 2400) {
  const osd = document.getElementById('tvZapOsd');
  if (!osd) return;
  document.getElementById('tvZapNum').textContent = channelNumLabel;
  document.getElementById('tvZapName').textContent = name;
  document.getElementById('tvZapSub').textContent = sub;
  osd.classList.add('visible');
  clearTimeout(tvZapOsdTimer);
  tvZapOsdTimer = setTimeout(() => osd.classList.remove('visible'), durationMs);
}

function syncPlayingChannelHighlight(ch) {
  const listEl = document.getElementById('channelList');
  if (!listEl) return;
  const rows = listEl.querySelectorAll('.channel-row');
  let activeRow = null;
  rows.forEach((row) => {
    const idx = Number(row.dataset.chIdx);
    const item = state.filteredChannels[idx];
    const isPlaying = Boolean(item && ch && item.url === ch.url);
    row.classList.toggle('playing', isPlaying);
    row.setAttribute('aria-selected', isPlaying ? 'true' : 'false');
    if (isPlaying) activeRow = row;
  });
  if (activeRow) {
    activeRow.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }
}

function handleNumericZapDigit(digit) {
  if (state.view !== 'live' || !state.filteredChannels.length) return;
  numericZapBuffer = (numericZapBuffer + digit).slice(-3);
  const num = Number(numericZapBuffer);
  const previewCh = num >= 1 && num <= state.filteredChannels.length ? state.filteredChannels[num - 1] : null;
  showTvZapOsd(
    `CH ${numericZapBuffer.padStart(2, '0')}`,
    previewCh ? previewCh.name : 'Sintonizando número...',
    previewCh ? `${previewCh.group || 'General'} · Esperando...` : `Canales disponibles: 1–${state.filteredChannels.length}`,
    1200
  );
  clearTimeout(numericZapTimer);
  numericZapTimer = setTimeout(() => {
    const targetNum = Number(numericZapBuffer);
    numericZapBuffer = '';
    if (targetNum >= 1 && targetNum <= state.filteredChannels.length) {
      selectChannel(state.filteredChannels[targetNum - 1]);
    }
  }, 850);
}

function selectChannel(ch) {
  state.currentChannel = ch;
  state.lastChannel = ch;
  setMeta('lastChannel', ch).catch(() => {});
  syncPlayingChannelHighlight(ch);

  const chIdx = state.filteredChannels.findIndex((c) => c.url === ch.url);
  const chNumLabel = chIdx >= 0 ? `CH ${String(chIdx + 1).padStart(2, '0')}` : 'TV';
  showTvZapOsd(chNumLabel, ch.name, `${ch.group || 'General'} · Conectando...`, 2600);

  // Pausar radio si estaba sonando
  const radioAudio = document.getElementById('radioAudio');
  if (radioAudio && !radioAudio.paused) radioAudio.pause();

  const video = document.getElementById('liveVideo');
  const overlay = document.getElementById('liveOverlay');
  const titleEl = document.getElementById('npTitle');
  const metaEl = document.getElementById('npMeta');
  const dot = document.getElementById('liveIndicator');
  const skipBtn = document.getElementById('skipNextOverlayBtn');

  overlay.classList.remove('hidden');
  document.getElementById('liveOverlayTitle').textContent = `Conectando con ${ch.name}...`;
  document.getElementById('liveOverlaySub').textContent = `${ch.group || 'General'} · ${ch.source || 'TV en Vivo'}`;
  document.getElementById('playFirstChannelBtn').classList.add('hidden');
  if (skipBtn) skipBtn.classList.add('hidden');

  titleEl.textContent = ch.name;
  const fsLiveTitle = document.getElementById('fsLiveTitle');
  if (fsLiveTitle) fsLiveTitle.textContent = ch.name;
  metaEl.textContent = `${ch.group || 'General'} · Conectando...`;
  dot.classList.remove('on');
  updateFavChannelBtn();

  playLiveStream(video, ch.url, {
    forceProxy: state.forceProxy,
    onStatus(status) {
      if (status === 'ready') {
        overlay.classList.add('hidden');
        dot.classList.add('on');
        metaEl.textContent = `${ch.group || 'General'} · En vivo`;
        showTvZapOsd(chNumLabel, ch.name, `${ch.group || 'General'} · EN VIVO`, 2200);
      } else if (status === 'muted_autoplay') {
        const muteBtn = document.getElementById('muteLiveBtn');
        const fsMuteBtn = document.getElementById('fsMuteLiveBtn');
        if (muteBtn) muteBtn.textContent = '🔇';
        if (fsMuteBtn) fsMuteBtn.textContent = '🔇';
        metaEl.textContent = `${ch.group || 'General'} · En vivo (pulsa 🔇 para sonido)`;
      } else if (status === 'retrying_proxy') {
        metaEl.textContent = `${ch.group || 'General'} · Reintentando con proxy...`;
      }
    },
    onError(msg) {
      dot.classList.remove('on');
      overlay.classList.remove('hidden');
      document.getElementById('liveOverlayTitle').textContent = ch.name;
      document.getElementById('liveOverlaySub').textContent = msg;
      if (skipBtn) skipBtn.classList.remove('hidden');
      metaEl.textContent = 'Señal fuera de línea — pulsa Siguiente canal';
    },
  });
}

function zapChannel(delta) {
  if (!state.filteredChannels.length) return;
  const idx = state.currentChannel ? state.filteredChannels.findIndex((c) => c.url === state.currentChannel.url) : -1;
  const next = idx === -1 ? 0 : (idx + delta + state.filteredChannels.length) % state.filteredChannels.length;
  selectChannel(state.filteredChannels[next]);
}

function updateFavChannelBtn() {
  const ch = state.currentChannel;
  const isFav = ch && state.favChannels.some((x) => x.url === ch.url);
  document.getElementById('favChannelBtn').textContent = isFav ? '♥ Guardado' : '♡ Favorito';
  const fsFav = document.getElementById('fsFavChannelBtn');
  if (fsFav) fsFav.textContent = isFav ? '♥' : '♡';
}

async function toggleFavChannel() {
  const ch = state.currentChannel;
  if (!ch) return showToast('Primero selecciona un canal.');
  const exists = state.favChannels.some((x) => x.url === ch.url);
  state.favChannels = exists ? state.favChannels.filter((x) => x.url !== ch.url) : [ch, ...state.favChannels].slice(0, 80);
  await setMeta('favorites', state.favChannels);
  updateFavChannelBtn();
  renderLiveFilterControls();
  if (state.sourceFilter === 'favs' || state.onlyFavs) renderChannels();
  showToast(exists ? 'Quitado de Mi Lista.' : `💾 ${ch.name} guardado en Mi Lista.`);
}

// ---- PERSISTENCE ----
async function persistAllState(explicitFeedback = false) {
  for (const list of state.savedLists.values()) {
    await savePlaylist(list);
  }
  await setMeta('activePluginIds', [...state.activePluginIds]);
  await setMeta('archiveEnabled', state.archiveEnabled);
  await setMeta('favorites', state.favChannels);
  await setMeta('favMedia', state.favMedia);
  await setMeta('progressMap', state.progressMap);
  if (explicitFeedback) {
    const chCount = getAllActiveChannels().length;
    showToast(`💾 Todo guardado: ${getActiveLists().length} lista(s) TV (${chCount} canales) + ${state.activePluginIds.size} plugin(s).`);
  }
}

// ---- TV LISTS TOGGLE (WITH CONFIRMATION) ----
const busyLists = new Set();

async function activateList(def) {
  if (busyLists.has(def.id)) return;
  busyLists.add(def.id);
  try {
    const existing = state.savedLists.get(def.id);
    showToast(`Activando ${def.name}...`);
    let channels = existing?.channels || [];

    if (!channels.length && def.url) {
      try {
        channels = await fetchM3uFromUrl(def.url, def.name, def.id, def.fallbackUrl || '');
      } catch (err) {
        showToast(`No se pudo descargar ${def.name}: ${err.message}`);
        return;
      }
    }

    if (!channels.length) {
      showToast(`${def.name} no devolvió canales disponibles.`);
      return;
    }

    const record = {
      ...(existing || {}),
      id: def.id,
      name: def.name,
      region: def.region || existing?.region || 'Personalizada',
      desc: def.desc || existing?.desc || '',
      type: def.type || existing?.type || 'url',
      url: def.url || existing?.url || '',
      xtream: def.xtream || existing?.xtream || null,
      active: true,
      channels,
      updatedAt: Date.now(),
    };

    await savePlaylist(record);
    state.savedLists.set(record.id, record);
    updateActiveBadges();
    renderLiveFilterControls();
    renderChannels();
    renderSourcesView();
    showToast(`✓ ${record.name} activada y guardada (${channels.length} canales).`);
  } finally {
    busyLists.delete(def.id);
  }
}

async function deactivateList(id) {
  const existing = state.savedLists.get(id);
  if (!existing) return;

  if (CURATED_IDS.has(id)) {
    // Eliminar la lista curada desactivada de IndexedDB: ahorra espacio y garantiza contador exacto
    await deletePlaylist(id);
    state.savedLists.delete(id);
  } else {
    const updated = { ...existing, active: false, updatedAt: Date.now() };
    await savePlaylist(updated);
    state.savedLists.set(id, updated);
  }

  if (state.sourceFilter === id) state.sourceFilter = 'all';
  updateActiveBadges();
  renderLiveFilterControls();
  renderChannels();
  renderSourcesView();
  showToast(`${existing.name} desactivada.`);
}

async function refreshListSafe(id) {
  const existing = state.savedLists.get(id);
  if (!existing) return;
  if (!existing.url && existing.type !== 'xtream') {
    await savePlaylist(existing);
    return showToast(`✓ ${existing.name} ya está guardada localmente.`);
  }
  showToast(`Actualizando ${existing.name}...`);
  try {
    const fresh =
      existing.type === 'xtream' && existing.xtream
        ? (await fetchXtreamLivePlaylist({ name: existing.name, ...existing.xtream, ua: getOwnServerConfig().ua })).channels
        : await fetchM3uFromUrl(existing.url, existing.name, existing.id, existing.fallbackUrl || '');
    if (!fresh.length) throw new Error('Sin canales');
    const updated = { ...existing, channels: fresh, updatedAt: Date.now() };
    await savePlaylist(updated);
    state.savedLists.set(id, updated);
    updateActiveBadges();
    renderLiveFilterControls();
    renderChannels();
    renderSourcesView();
    showToast(`✓ ${existing.name} actualizada (${fresh.length} canales).`);
  } catch (_) {
    showToast(`No se pudo actualizar ${existing.name}: se mantienen tus ${(existing.channels || []).length} canales guardados.`);
  }
}

function requestToggleList(def) {
  const active = Boolean(state.savedLists.get(def.id)?.active);
  openConfirmModal({
    badge: active ? 'Desactivar lista TV' : 'Activar lista TV',
    title: active ? `¿Desactivar ${def.name}?` : `¿Activar ${def.name}?`,
    body: active
      ? 'Sus canales se ocultarán de TV en Vivo hasta que vuelvas a activarla.'
      : `${def.desc || ''} Al confirmar, sus canales se descargarán y quedarán guardados en este dispositivo.`,
    confirmText: active ? 'Sí, desactivar' : '✓ Sí, activar y guardar',
    isDanger: active,
    onConfirm: () => (active ? deactivateList(def.id) : activateList(def)),
  });
}

// ---- ALL 244 COMMUNITY PLUGINS TOGGLE (WITH CONFIRMATION + 18+ AGE CHECK) ----
async function ensureCommunityPluginsLoaded() {
  if (state.pluginsLoaded) return;
  const stats = document.getElementById('pluginsStatsText');
  if (stats) stats.textContent = 'Cargando los 244 plugins desde GitHub...';
  const res = await fetchAllCommunityPlugins();
  state.communityPlugins = res.items;
  state.pluginsLoaded = true;
  document.getElementById('allPluginsCountSpan').textContent = String(res.total || 0);
  renderAllPluginsPanel();
}

function requestToggleCommunityPlugin(plugin) {
  const isActive = state.activePluginIds.has(plugin.id);

  if (isActive) {
    openConfirmModal({
      badge: 'Desactivar plugin',
      title: `¿Desactivar ${plugin.name}?`,
      body: `Se desactivará ${plugin.address}. Podrás volver a encenderlo cuando quieras.`,
      confirmText: 'Sí, desactivar',
      isDanger: true,
      onConfirm: async () => {
        state.activePluginIds.delete(plugin.id);
        await setMeta('activePluginIds', [...state.activePluginIds]);
        if (plugin.webType === 'theme' && state.customTheme?.address === plugin.address) {
          applyTheme('crimson', true);
        }
        updateActiveBadges();
        renderAllPluginsPanel();
        showToast(`${plugin.name} desactivado.`);
      },
    });
    return;
  }

  const webHint =
    plugin.webType === 'theme'
      ? ' Este tema se aplicará en vivo a toda la interfaz de nexoratv.'
      : plugin.webType === 'radio'
      ? ' Habilita miles de radios chilenas y mundiales en la pestaña Radio.'
      : plugin.webType === 'subtitles'
      ? ' Busca y aplica subtítulos en español (.SRT -> WebVTT) automáticamente en el reproductor de Películas y Series.'
      : plugin.webType === 'catalog'
      ? ' Identifica películas/series (IMDb) para buscar subtítulos en español automáticamente.'
      : plugin.webReady
      ? ' Compatible directo en el navegador.'
      : ' Nota: este plugin usa el motor nativo de Kino (Android/WebView); aquí quedará guardado en tu lista.';

  openConfirmModal({
    badge: plugin.adult ? '🔞 Confirmación +18' : plugin.webReady ? 'Activar plugin (Web ✓)' : 'Activar plugin',
    title: plugin.adult ? `¿Confirmas que eres mayor de 18 años para activar ${plugin.name}?` : `¿Activar ${plugin.name}?`,
    body: plugin.adult
      ? `Este plugin (${plugin.address}) contiene contenido exclusivo para adultos (+18). Al confirmar declaras ser mayor de edad y se guardará como activo.`
      : `${plugin.description || 'Plugin comunitario'} (${plugin.address}).${webHint}`,
    confirmText: plugin.adult ? '🔞 Sí, soy +18 y activar' : plugin.webType === 'theme' ? '🎨 Sí, activar y aplicar tema' : '✓ Sí, activar y guardar',
    isDanger: plugin.adult,
    onConfirm: async () => {
      state.activePluginIds.add(plugin.id);
      await setMeta('activePluginIds', [...state.activePluginIds]);
      if (plugin.webType === 'theme') {
        try {
          const themeObj = await fetchThemeFromPluginRepo(plugin.address);
          state.customTheme = themeObj;
          applyCustomPluginTheme(themeObj);
          await setMeta('customTheme', themeObj);
          syncCustomThemeBtn();
          showToast(`🎨 Tema "${themeObj.name}" aplicado en vivo.`);
        } catch (err) {
          showToast(`Plugin guardado, pero no se pudo leer su tema: ${err.message}`);
        }
      } else if (plugin.webType === 'radio') {
        showToast(`📻 ${plugin.name} activado — abre la pestaña Radio.`);
      } else if (plugin.webType === 'subtitles') {
        showToast(`💬 ${plugin.name} activo — los subtítulos en español ya corren en Películas y Series.`);
      } else {
        showToast(`✓ ${plugin.name} activado y guardado.`);
      }
      updateActiveBadges();
      renderAllPluginsPanel();
    },
  });
}

function renderAllPluginsPanel() {
  const catWrap = document.getElementById('pluginCatPills');
  catWrap.innerHTML = Object.entries(PLUGIN_CATEGORIES)
    .map(([k, label]) => {
      const isAdult = k === 'adult';
      return `<button type="button" class="pill ${isAdult ? 'adult-pill' : ''} ${state.pluginsCat === k ? 'active' : ''}" data-pcat="${k}">${label}</button>`;
    })
    .join('');

  catWrap.querySelectorAll('[data-pcat]').forEach((b) => {
    b.addEventListener('click', () => {
      state.pluginsCat = b.dataset.pcat;
      state.pluginsShown = 48;
      renderAllPluginsPanel();
    });
  });

  const q = (state.pluginsSearch || state.search).trim().toLowerCase();
  const filtered = state.communityPlugins.filter((p) => {
    if (state.pluginsCat === 'web' && !p.webReady) return false;
    if (state.pluginsCat === 'active' && !state.activePluginIds.has(p.id)) return false;
    if (state.pluginsCat !== 'all' && state.pluginsCat !== 'active' && state.pluginsCat !== 'web' && !p.categories.includes(state.pluginsCat)) return false;
    if (!q) return true;
    return `${p.name} ${p.address} ${p.description} ${p.categories.join(' ')}`.toLowerCase().includes(q);
  });

  const webCount = state.communityPlugins.filter((p) => p.webReady).length;
  document.getElementById('pluginsStatsText').textContent =
    `${filtered.length} de ${state.communityPlugins.length} plugins · ${webCount} Web ✓ · ${state.activePluginIds.size} activos`;

  const grid = document.getElementById('allPluginsGrid');
  if (!filtered.length) {
    grid.innerHTML = '<div class="empty-state">No se encontraron plugins con esa búsqueda o categoría.</div>';
    document.getElementById('pluginsLoadMoreBtn').classList.add('hidden');
    return;
  }

  const slice = filtered.slice(0, state.pluginsShown);
  grid.innerHTML = slice
    .map((p) => {
      const on = state.activePluginIds.has(p.id);
      const webTag = p.webReady ? '<span class="tag web">Web ✓</span>' : '<span class="tag">Solo app</span>';
      const tags =
        webTag +
        p.categories
          .slice(0, 2)
          .map((c) => `<span class="tag ${c === 'adult' ? 'adult' : ''}">${c === 'adult' ? '🔞 +18' : PLUGIN_CATEGORIES[c] || c}</span>`)
          .join('');
      return `
        <div class="plugin-card ${on ? 'active' : ''}">
          <div>
            <div class="plugin-top">
              <div>
                <div class="plugin-name">
                  ${escapeHtml(p.name)}
                  <span class="status-pill ${on ? '' : 'off'}">${on ? 'Activo' : 'Off'}</span>
                </div>
                <div class="plugin-addr">${escapeHtml(p.address)} · v${escapeHtml(p.version)}</div>
              </div>
              <button type="button" class="btn ${on ? 'btn-soft' : 'btn-save'}" data-toggle-plg="${escapeAttr(p.id)}">
                ${on ? 'Desactivar' : p.webType === 'theme' ? 'Aplicar' : 'Activar'}
              </button>
            </div>
            <p class="plugin-desc" style="margin-top:7px">${escapeHtml(p.description || 'Plugin compatible con nexoratv.')}</p>
          </div>
          <div class="plugin-foot">
            <div class="tag-list">${tags}</div>
            <a class="link-btn" href="https://github.com/${encodeURI(p.address)}" target="_blank" rel="noopener">GitHub ↗</a>
          </div>
        </div>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-toggle-plg]').forEach((b) => {
    b.addEventListener('click', () => {
      const plg = state.communityPlugins.find((x) => x.id === b.dataset.togglePlg);
      if (plg) requestToggleCommunityPlugin(plg);
    });
  });

  const moreBtn = document.getElementById('pluginsLoadMoreBtn');
  moreBtn.classList.toggle('hidden', filtered.length <= state.pluginsShown);
  moreBtn.textContent = `Mostrar más (${filtered.length - slice.length} restantes)`;
}

// ---- SOURCES VIEW RENDERER ----
function switchSourceTab(tab) {
  state.srcTab = tab;
  document.querySelectorAll('[data-srctab]').forEach((b) => b.classList.toggle('active', b.dataset.srctab === tab));
  ['tv', 'plugins', 'custom'].forEach((k) => {
    document.getElementById('srcPanel-' + k).classList.toggle('hidden', k !== tab);
  });
  if (tab === 'plugins') ensureCommunityPluginsLoaded();
}

function renderSourcesView() {
  updateActiveBadges();
  const regions = ['Todas', 'Activas', 'Chile', 'Argentina', 'México', 'Colombia', 'Perú', 'España', 'Internacional', 'Temática'];
  const pillWrap = document.getElementById('listsRegionPills');
  pillWrap.innerHTML = regions
    .map((r) => `<button type="button" class="pill ${state.listRegionFilter === r ? 'active' : ''}" data-lreg="${escapeAttr(r)}">${escapeHtml(r)}</button>`)
    .join('');
  pillWrap.querySelectorAll('[data-lreg]').forEach((b) => {
    b.addEventListener('click', () => {
      state.listRegionFilter = b.dataset.lreg;
      renderSourcesView();
    });
  });

  const q = state.search.trim().toLowerCase();
  const visible = CURATED_M3U_LISTS.filter((def) => {
    const active = Boolean(state.savedLists.get(def.id)?.active);
    if (state.listRegionFilter === 'Activas' && !active) return false;
    if (state.listRegionFilter !== 'Todas' && state.listRegionFilter !== 'Activas' && def.region !== state.listRegionFilter) return false;
    if (!q) return true;
    return `${def.name} ${def.desc} ${def.region}`.toLowerCase().includes(q);
  });

  const grid = document.getElementById('curatedListsGrid');
  grid.innerHTML = visible.length
    ? visible
        .map((def) => {
          const saved = state.savedLists.get(def.id);
          const active = Boolean(saved?.active);
          const count = saved?.channels?.length || 0;
          return `
            <div class="plugin-card ${active ? 'active' : ''}">
              <div>
                <div class="plugin-top">
                  <div>
                    <div class="plugin-name">
                      ${escapeHtml(def.name)}
                      <span class="status-pill ${active ? '' : 'off'}">${active ? `Activa · ${count}` : 'Off'}</span>
                    </div>
                    <div class="plugin-addr">${escapeHtml(def.region)}</div>
                  </div>
                  <button type="button" class="btn ${active ? 'btn-soft' : 'btn-save'}" data-toggle-curated="${escapeAttr(def.id)}">
                    ${active ? 'Desactivar' : 'Activar'}
                  </button>
                </div>
                <p class="plugin-desc" style="margin-top:7px">${escapeHtml(def.desc)}</p>
              </div>
              <div class="plugin-foot">
                <span class="tag">${active ? '✓ Guardada' : 'Con confirmación'}</span>
                <div style="display:flex;gap:8px">
                  ${active ? `<button type="button" class="link-btn" data-refresh-list="${escapeAttr(def.id)}">↻ Actualizar</button>` : ''}
                  ${count ? `<button type="button" class="link-btn" data-export-list="${escapeAttr(def.id)}">⬇ .m3u</button>` : ''}
                </div>
              </div>
            </div>
          `;
        })
        .join('')
    : '<div class="empty-state">No hay listas en esta región.</div>';

  grid.querySelectorAll('[data-toggle-curated]').forEach((b) => {
    b.addEventListener('click', () => {
      const def = CURATED_M3U_LISTS.find((x) => x.id === b.dataset.toggleCurated);
      if (def) requestToggleList(def);
    });
  });
  grid.querySelectorAll('[data-refresh-list]').forEach((b) => {
    b.addEventListener('click', () => refreshListSafe(b.dataset.refreshList));
  });
  grid.querySelectorAll('[data-export-list]').forEach((b) => {
    b.addEventListener('click', () => {
      const pl = state.savedLists.get(b.dataset.exportList);
      if (pl) downloadFile(`${pl.id}.m3u`, serializeM3U(pl.channels), 'audio/x-mpegurl');
    });
  });

  // Custom saved lists
  const curatedIds = new Set(CURATED_M3U_LISTS.map((c) => c.id));
  const customLists = [...state.savedLists.values()].filter((l) => !curatedIds.has(l.id));
  const cWrap = document.getElementById('customListsWrap');
  cWrap.innerHTML = customLists.length
    ? customLists
        .map((l) => `
          <div class="saved-item">
            <span><strong>${escapeHtml(l.name)}</strong> · ${(l.channels || []).length} canales · ${l.active ? 'Activa' : 'Off'}</span>
            <div style="display:flex;gap:8px">
              <button type="button" class="link-btn" data-toggle-custom="${escapeAttr(l.id)}">${l.active ? 'Desactivar' : 'Activar'}</button>
              <button type="button" class="link-btn" data-del-custom="${escapeAttr(l.id)}">Borrar</button>
            </div>
          </div>
        `)
        .join('')
    : '<p class="muted">Sin listas personalizadas aún. Agrega una URL, archivo .m3u o Xtream.</p>';

  cWrap.querySelectorAll('[data-toggle-custom]').forEach((b) => {
    b.addEventListener('click', () => {
      const item = state.savedLists.get(b.dataset.toggleCustom);
      if (item) requestToggleList(item);
    });
  });
  cWrap.querySelectorAll('[data-del-custom]').forEach((b) => {
    b.addEventListener('click', () => {
      const item = state.savedLists.get(b.dataset.delCustom);
      if (!item) return;
      openConfirmModal({
        badge: 'Eliminar lista',
        title: `¿Eliminar "${item.name}"?`,
        body: 'Esta lista personalizada se borrará de este dispositivo.',
        confirmText: 'Sí, eliminar',
        isDanger: true,
        onConfirm: async () => {
          await deletePlaylist(item.id);
          state.savedLists.delete(item.id);
          updateActiveBadges();
          renderLiveFilterControls();
          renderChannels();
          renderSourcesView();
          showToast(`"${item.name}" eliminada.`);
        },
      });
    });
  });
}

// ---- CANALES 24/7 (Categoría dedicada para emisión continua de Cine, Series y Anime en vivo) ----
async function loadLive247View() {
  const grid = document.getElementById('live247Grid');
  if (!grid) return;
  grid.innerHTML = '<div class="empty-state">Cargando canales 24/7 en vivo...</div>';
  const [kind, scope] = String(state.live247Cat || 'movies_es').split('_');
  try {
    state.live247Items = scope === 'global'
      ? await fetchGlobalFastCatalog(kind)
      : await fetchSpanishFastCatalog(kind);
    renderLive247Grid();
  } catch (err) {
    grid.innerHTML = `<div class="empty-state">No se pudo cargar Canales 24/7: ${escapeHtml(err.message)}</div>`;
  }
}

function renderLive247Grid() {
  const grid = document.getElementById('live247Grid');
  if (!grid) return;
  const q = (state.live247Query || state.search || '').trim().toLowerCase();
  let list = q
    ? state.live247Items.filter((x) => `${x.title || ''} ${x.group || ''} ${x.originName || ''}`.toLowerCase().includes(q))
    : [...state.live247Items];

  // Ocultar automáticamente señales que fallaron la auditoría CORS/HLS si hay señales activas disponibles
  if (list.some((x) => state.aliveUrls.has(x.streamUrl))) {
    list = list.filter((x) => !state.deadUrls.has(x.streamUrl));
  }
  // Priorizar señales verificadas activas (● 24/7) arriba
  list.sort((a, b) => (state.aliveUrls.has(b.streamUrl) ? 1 : 0) - (state.aliveUrls.has(a.streamUrl) ? 1 : 0));

  if (!list.length) {
    grid.innerHTML = '<div class="empty-state">No se encontraron canales 24/7 con ese filtro.</div>';
    return;
  }

  grid.innerHTML = list
    .map((item) => {
      const isAlive = state.aliveUrls.has(item.streamUrl);
      const isPlaying = state.currentVod && state.currentVod.id === item.id;
      const icon = item.kind === 'series' ? '📺' : item.kind === 'kids' ? '✨' : '🎬';
      return `
        <button type="button" class="media-card ${isPlaying ? 'playing' : ''}" data-l247-id="${escapeAttr(item.id)}">
          <div class="poster-box is-live-card">
            <div class="poster-fallback" aria-hidden="true">
              <span class="poster-fallback-icon">${icon}</span>
              <span class="poster-fallback-title">${escapeHtml(item.title)}</span>
            </div>
            ${item.poster ? `<img src="${escapeAttr(item.poster)}" alt="${escapeAttr(item.title)}" loading="lazy" onload="window.__nexoraFitPoster(this)" onerror="window.__nexoraPosterError(this,'')" />` : ''}
            <span class="poster-year ${isAlive ? 'is-alive' : ''}">${isAlive ? '● 24/7' : '24/7'}</span>
            <div class="poster-play"><span>▶</span></div>
          </div>
          <div class="media-body">
            <div class="media-title">${escapeHtml(item.title)}</div>
            <div class="media-meta">${escapeHtml(isAlive ? `En vivo · ${item.originName || '24/7'}` : (item.originName || 'Canal 24/7'))}</div>
          </div>
        </button>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-l247-id]').forEach((card) => {
    card.addEventListener('click', () => {
      const found = list.find((x) => x.id === card.dataset.l247Id);
      if (found) openVodModal(found);
    });
  });
}

// ---- VOD A LA CARTA (Películas, Series y Animación: empezar, pausar, adelantar y retomar) ----
function syncArchiveToggleButtons() {
  ['moviesArchiveToggle', 'seriesArchiveToggle', 'kidsArchiveToggle'].forEach((id) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.classList.toggle('active', state.archiveEnabled);
    btn.textContent = state.archiveEnabled ? 'Archive: ON' : 'Archive: OFF';
  });
  const chk = document.getElementById('archiveEnabledCheck');
  if (chk) chk.checked = state.archiveEnabled;
}

function requestToggleArchive() {
  const next = !state.archiveEnabled;
  openConfirmModal({
    badge: next ? 'Activar catálogo Archive' : 'Desactivar catálogo Archive',
    title: next ? '¿Activar películas y series a la carta de Internet Archive?' : '¿Desactivar Internet Archive en Películas y Series?',
    body: next
      ? 'Se mostrarán los títulos gratuitos a la carta de archive.org junto a tus fuentes Xtream.'
      : 'Se ocultarán los títulos de archive.org para mostrar solo películas HD abiertas y tus fuentes Xtream.',
    confirmText: next ? '✓ Sí, activar' : 'Sí, desactivar',
    isDanger: !next,
    onConfirm: async () => {
      state.archiveEnabled = next;
      await setMeta('archiveEnabled', next);
      syncArchiveToggleButtons();
      state.movies = [];
      state.series = [];
      state.kids = [];
      if (['movies', 'series', 'kids'].includes(state.view)) loadVodSection(state.view);
      showToast(next ? 'Catálogo Internet Archive activado.' : 'Archive desactivado y guardado.');
    },
  });
}

function renderVodFilterPanels(kind) {
  if (kind !== 'movies' && kind !== 'series') return;
  const yearKey = state[kind + 'Year'];
  const sortKey = state[kind + 'Sort'];

  document.getElementById(kind + 'YearLabel').textContent = `Año: ${YEAR_FILTERS[yearKey]?.label || 'Todos'}`;
  document.getElementById(kind + 'SortLabel').textContent = SORT_OPTIONS.find((s) => s.key === sortKey)?.label || 'Más populares';

  const yWrap = document.getElementById(kind + 'YearOptions');
  yWrap.innerHTML = Object.entries(YEAR_FILTERS)
    .map(([k, def]) => `<button type="button" class="mini-chip ${yearKey === k ? 'active' : ''}" data-vod-year="${k}">${escapeHtml(def.label)}</button>`)
    .join('');
  yWrap.querySelectorAll('[data-vod-year]').forEach((b) => {
    b.addEventListener('click', () => {
      state[kind + 'Year'] = b.dataset.vodYear;
      document.getElementById(kind + 'YearPanel').classList.add('hidden');
      renderVodFilterPanels(kind);
      loadVodSection(kind, false);
    });
  });

  const sWrap = document.getElementById(kind + 'SortOptions');
  sWrap.innerHTML = SORT_OPTIONS.map(
    (o) => `<button type="button" class="mini-chip ${sortKey === o.key ? 'active' : ''}" data-vod-sort="${o.key}">${escapeHtml(o.label)}</button>`
  ).join('');
  sWrap.querySelectorAll('[data-vod-sort]').forEach((b) => {
    b.addEventListener('click', () => {
      state[kind + 'Sort'] = b.dataset.vodSort;
      document.getElementById(kind + 'SortPanel').classList.add('hidden');
      renderVodFilterPanels(kind);
      loadVodSection(kind, false);
    });
  });
}

async function loadVodSection(kind, append = false) {
  const grid = document.getElementById(kind + 'Grid');
  const pageKey = kind + 'Page';
  const queryText = (state[kind + 'Query'] || '').trim();
  const yearFilter = state[kind + 'Year'] || 'all';
  const sortMode = state[kind + 'Sort'] || 'popular';
  const genre = kind === 'movies' ? (state.moviesGenre || 'spanish') : 'featured';
  const lang = kind === 'series' ? (state.seriesLang || 'es') : kind === 'kids' ? (state.kidsLang || 'es') : 'es';

  if (!append) {
    state[pageKey] = 1;
    grid.innerHTML = '<div class="empty-state">Cargando catálogo a la carta...</div>';
  } else {
    state[pageKey] += 1;
  }

  try {
    let xtItems = [];
    if (!append) {
      const xtPl = getActiveLists().find((l) => l.type === 'xtream' && l.xtream);
      if (xtPl) {
        if (kind === 'movies') {
          xtItems = await fetchXtreamVod({ ...xtPl.xtream, ua: getOwnServerConfig().ua }).catch(() => []);
        } else if (kind === 'series') {
          xtItems = await fetchXtreamSeries({ ...xtPl.xtream, ua: getOwnServerConfig().ua }).catch(() => []);
        }
      }
    }

    // Destacadas HD de licencia abierta en la página 1 (si no hay búsqueda ni filtro de año antiguo)
    let curatedItems = [];
    if (!append && !queryText && (yearFilter === 'all' || yearFilter === '2010s' || yearFilter === '2000s')) {
      if (kind === 'movies' && (genre === 'featured' || genre === 'spanish')) curatedItems = CURATED_OPEN_MOVIES;
      else if (kind === 'kids') curatedItems = CURATED_OPEN_KIDS;
    }

    // Fuentes abiertas PeerTube en Español (películas completas, documentales y animación MP4 directo)
    let ptPromise = Promise.resolve([]);
    if (!append) {
      if (queryText) {
        ptPromise = searchPeertubeSpanish(queryText, kind).catch(() => []);
      } else if (kind === 'movies' && (genre === 'spanish' || genre === 'docs') && yearFilter === 'all') {
        ptPromise = fetchPeertubeSpanishCatalog('movies', genre).catch(() => []);
      } else if (kind === 'kids' && lang === 'es') {
        ptPromise = fetchPeertubeSpanishCatalog('kids', 'spanish').catch(() => []);
      }
    }

    let archPromise = Promise.resolve([]);
    if (state.archiveEnabled) {
      archPromise = queryText
        ? searchArchive(queryText, 30, { kind, year: yearFilter })
        : fetchArchiveCollection(kind, state[pageKey], 24, { year: yearFilter, sort: sortMode, genre, lang });
    }

    const [ptItems, archItems] = await Promise.all([ptPromise, archPromise]);

    const base = append ? [...state[kind], ...archItems] : [...xtItems, ...curatedItems, ...ptItems, ...archItems];
    // Evitar duplicados por id
    const seen = new Set();
    const merged = base.filter((x) => {
      if (!x || !x.id || seen.has(x.id)) return false;
      seen.add(x.id);
      return true;
    });

    state[kind] = merged;
    renderVodGrid(kind, merged);
  } catch (err) {
    if (!append) grid.innerHTML = `<div class="empty-state">No se pudo cargar: ${escapeHtml(err.message)}</div>`;
  }
}

function renderVodGrid(kind, items) {
  const grid = document.getElementById(kind + 'Grid');
  grid.classList.remove('is-live-grid');

  const q = (state[kind + 'Query'] || state.search || '').trim().toLowerCase();
  let list = q
    ? items.filter((x) => `${x.title || ''} ${x.year || ''} ${x.originName || ''}`.toLowerCase().includes(q))
    : [...items];

  const sortMode = state[kind + 'Sort'] || 'popular';
  if (sortMode === 'newest') list.sort((a, b) => Number(b.year || 0) - Number(a.year || 0));
  else if (sortMode === 'az') list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'es'));

  if (!list.length) {
    if (!state.archiveEnabled) {
      grid.innerHTML = `
        <div class="empty-state">
          <p style="margin:0 0 10px">El catálogo gratuito de Internet Archive está <strong>desactivado</strong>.</p>
          <p class="muted" style="margin-bottom:12px">Agrega tu cuenta <strong>Xtream Codes</strong> en Listas y Plugins, reactiva Archive arriba, o mira cine y series en vivo en <strong>Canales 24/7</strong>.</p>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
            <button type="button" class="btn btn-primary" id="emptyGo247Btn">🕒 Ir a Canales 24/7</button>
            <button type="button" class="btn btn-soft" id="emptyGoXtreamBtn">Ir a Listas y Plugins</button>
          </div>
        </div>`;
      const b247 = document.getElementById('emptyGo247Btn');
      if (b247) b247.addEventListener('click', () => switchView('live247'));
      const btn = document.getElementById('emptyGoXtreamBtn');
      if (btn) btn.addEventListener('click', () => switchView('sources'));
      return;
    }
    grid.innerHTML = '<div class="empty-state">Sin resultados para este filtro. Prueba elegir "Todos los años" o buscar otro título.</div>';
    return;
  }

  const fallbackIcon = kind === 'series' ? '📼' : kind === 'kids' ? '✨' : '🎬';

  grid.innerHTML = list
    .map((item) => {
      const enhanced = getEnhancedPosterUrl(item);
      const rawFallback = escapeAttr(item.poster || '');
      const isPlaying = state.currentVod && state.currentVod.id === item.id;
      return `
        <button type="button" class="media-card ${isPlaying ? 'playing' : ''}" data-vod-id="${escapeAttr(item.id)}">
          <div class="poster-box">
            <div class="poster-ambient" aria-hidden="true"></div>
            <div class="poster-fallback" aria-hidden="true">
              <span class="poster-fallback-icon">${fallbackIcon}</span>
              <span class="poster-fallback-title">${escapeHtml(item.title)}</span>
            </div>
            ${enhanced ? `<img src="${escapeAttr(enhanced)}" alt="${escapeAttr(item.title)}" loading="lazy" onload="window.__nexoraFitPoster(this)" onerror="window.__nexoraPosterError(this,'${rawFallback}')" />` : ''}
            ${item.year ? `<span class="poster-year">${escapeHtml(item.year)}</span>` : ''}
            <div class="poster-play"><span>▶</span></div>
          </div>
          <div class="media-body">
            <div class="media-title">${escapeHtml(item.title)}</div>
            <div class="media-meta">${escapeHtml(item.originName || item.sourceTag || 'A la carta')}</div>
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

function highlightPlayingMediaCard(activeId) {
  document.querySelectorAll('.media-card').forEach((card) => {
    const id = card.dataset.vodId || card.dataset.l247Id || card.dataset.favVod;
    card.classList.toggle('playing', Boolean(activeId && id === activeId));
  });
}

function renderVodSubSelect(selectedId = '') {
  const opts = ['<option value="">💬 Subtítulos: Desactivados</option>'];
  for (const t of state.currentSubTracks) {
    opts.push(`<option value="${escapeAttr(t.id)}" ${t.id === selectedId ? 'selected' : ''}>💬 ${escapeHtml(t.label)}</option>`);
  }
  const html = opts.join('');
  const sel = document.getElementById('vodSubSelect');
  if (sel) sel.innerHTML = html;
  const fsSel = document.getElementById('fsSubSelect');
  if (fsSel) fsSel.innerHTML = html;
}

async function selectVodSubtitleById(trackId) {
  const video = document.getElementById('vodVideo');
  const statusEl = document.getElementById('vodSubStatus');
  const sel = document.getElementById('vodSubSelect');
  const fsSel = document.getElementById('fsSubSelect');
  if (sel && sel.value !== trackId) sel.value = trackId;
  if (fsSel && fsSel.value !== trackId) fsSel.value = trackId;

  if (!trackId) {
    clearSubtitleTracks(video);
    if (statusEl) {
      statusEl.textContent = 'Subtítulos desactivados.';
      statusEl.classList.remove('hidden');
    }
    return;
  }
  const found = state.currentSubTracks.find((t) => t.id === trackId);
  if (!found) return;
  if (statusEl) {
    statusEl.textContent = `Cargando subtítulo: ${found.label}...`;
    statusEl.classList.remove('hidden');
  }
  try {
    const blobUrl = found.blobUrl || (await loadSubtitleAsVttBlob(found.url));
    found.blobUrl = blobUrl;
    applySubtitleTrack(video, { blobUrl, label: found.label, lang: found.lang || 'es' });
    if (statusEl) {
      statusEl.textContent = `✓ Subtítulo activo: ${found.label}`;
      statusEl.classList.remove('hidden');
    }
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `No se pudo cargar este subtítulo (${err.message}). Prueba otra opción.`;
      statusEl.classList.remove('hidden');
    }
  }
}

async function loadSubtitlesForCurrentVod(item, embeddedSubs = [], customQueryTitle = '') {
  const subWrap = document.getElementById('vodSubWrap');
  const statusEl = document.getElementById('vodSubStatus');
  const fsSubSel = document.getElementById('fsSubSelect');
  const fsSubSearch = document.getElementById('fsSubSearchBtn');
  if (!subWrap || !statusEl) return;

  const reqId = ++state.subReqSeq;
  subWrap.classList.remove('hidden');
  statusEl.classList.remove('hidden');
  if (fsSubSel) fsSubSel.classList.remove('hidden');
  if (fsSubSearch) fsSubSearch.classList.remove('hidden');
  statusEl.textContent = 'Buscando subtítulos en español (OpenSubtitles v3)...';

  const baseTracks = (embeddedSubs || []).map((s, idx) => ({
    id: `emb_${idx}`,
    lang: s.lang || 'es',
    isSpanish: /^(es|spa)/i.test(s.lang || ''),
    label: `${s.label || 'Subtítulo'} (Integrado)`,
    url: s.url,
    source: 'Integrado',
  }));
  state.currentSubTracks = baseTracks;
  renderVodSubSelect('');

  try {
    const res = await fetchOpenSubtitles({
      imdbId: customQueryTitle ? null : item.imdbId,
      title: customQueryTitle || item.title,
      year: customQueryTitle ? '' : item.year,
      kind: item.kind,
    });
    if (reqId !== state.subReqSeq) return; // el usuario ya cambió de título

    const merged = [...baseTracks, ...(res.tracks || [])];
    state.currentSubTracks = merged;
    if (!merged.length) {
      renderVodSubSelect('');
      statusEl.textContent = 'Sin subtítulos automáticos para este título. Usa 🔍 para buscar por otro nombre o carga un .SRT.';
      return;
    }

    const bestEs = merged.find((t) => t.isSpanish) || merged[0];
    renderVodSubSelect(bestEs.id);
    const esCount = merged.filter((t) => t.isSpanish).length;
    await selectVodSubtitleById(bestEs.id);
    if (reqId === state.subReqSeq && esCount > 1) {
      statusEl.textContent = `✓ Activo: ${bestEs.label} (${esCount} opciones en español disponibles)`;
    }
  } catch (_) {
    if (reqId !== state.subReqSeq) return;
    renderVodSubSelect('');
    statusEl.textContent = 'No se pudo consultar OpenSubtitles ahora. Puedes cargar un archivo .SRT local.';
  }
}

async function openVodModal(item, episodeName = null) {
  state.currentVod = item;
  state.subReqSeq += 1;
  state.currentSubTracks = [];

  const pane = document.getElementById('vodSidePane');
  const backdrop = document.getElementById('vodSideBackdrop');
  const emptyBox = document.getElementById('vodSideEmpty');
  const activeBox = document.getElementById('vodSideActive');
  const video = document.getElementById('vodVideo');
  const loading = document.getElementById('vodLoading');
  const epsWrap = document.getElementById('vodEpisodesWrap');
  const epsList = document.getElementById('vodEpisodesList');
  const fsEpsBtn = document.getElementById('fsEpisodesBtn');
  const fsEpsDrawer = document.getElementById('fsEpisodesDrawer');
  const fsEpsList = document.getElementById('fsEpisodesList');
  const fsSubSel = document.getElementById('fsSubSelect');
  const fsSubSearch = document.getElementById('fsSubSearchBtn');
  const subWrap = document.getElementById('vodSubWrap');
  const subStatus = document.getElementById('vodSubStatus');

  destroyLivePlayer(document.getElementById('liveVideo'));
  const radioAudio = document.getElementById('radioAudio');
  if (radioAudio && !radioAudio.paused) radioAudio.pause();

  video.ontimeupdate = null;
  destroyLivePlayer(video);
  clearSubtitleTracks(video);

  // Mostrar el panel lateral integrado con difuminado ambiental de carátula (estilo Netflix)
  pane.classList.remove('hidden', 'is-idle');
  emptyBox.classList.add('hidden');
  activeBox.classList.remove('hidden');
  highlightPlayingMediaCard(item.id);

  const bgPoster = item.isLiveStream ? (item.poster || '') : (getEnhancedPosterUrl(item) || item.poster || '');
  if (backdrop && bgPoster) {
    backdrop.style.backgroundImage = `url("${bgPoster.replace(/"/g, '%22')}")`;
    pane.classList.add('has-backdrop');
  } else if (backdrop) {
    backdrop.style.backgroundImage = '';
    pane.classList.remove('has-backdrop');
  }

  const badgeText = item.originName || (item.kind === 'series' ? 'Serie · VOD' : item.kind === 'kids' ? 'Animación · VOD' : 'Película · VOD');
  document.getElementById('vodBadge').textContent = badgeText;
  document.getElementById('vodTitle').textContent = item.title;
  document.getElementById('vodDesc').textContent = item.overview || '';
  const fsBadge = document.getElementById('fsBadge');
  const fsTitle = document.getElementById('fsTitle');
  if (fsBadge) fsBadge.textContent = badgeText;
  if (fsTitle) fsTitle.textContent = item.title;

  loading.classList.remove('hidden');
  loading.textContent = item.isLiveStream ? 'Conectando canal 24/7 en vivo...' : 'Cargando video a la carta...';
  epsWrap.classList.add('hidden');
  if (fsEpsBtn) fsEpsBtn.classList.add('hidden');
  if (fsEpsDrawer) fsEpsDrawer.classList.add('hidden');
  if (fsSubSel) fsSubSel.classList.add('hidden');
  if (fsSubSearch) fsSubSearch.classList.add('hidden');
  if (subWrap) subWrap.classList.add('hidden');
  if (subStatus) subStatus.classList.add('hidden');
  updateVodFavBtn();

  // Canales 24/7 en vivo (HLS)
  if (item.isLiveStream && item.streamUrl) {
    playLiveStream(video, item.streamUrl, {
      forceProxy: state.forceProxy,
      onStatus: (st) => {
        if (st === 'ready') {
          loading.classList.add('hidden');
        } else if (st === 'retrying_proxy') {
          loading.classList.remove('hidden');
          loading.textContent = 'Reintentando señal vía proxy...';
        }
      },
      onError: (msg) => {
        loading.classList.remove('hidden');
        loading.textContent = `${msg} Prueba otro canal con punto verde (● 24/7).`;
      },
    });
    return;
  }

  try {
    let resolved;
    if (item.directUrl) {
      resolved = { url: item.directUrl, subtitles: [], episodes: [], activeEpisode: 'main' };
    } else if (item.peertubeUuid) {
      resolved = await resolvePeertubeItem(item);
    } else if (item.xtreamSeriesId) {
      resolved = await fetchXtreamSeriesEpisodes(item, episodeName);
    } else {
      resolved = await resolveArchiveItem(item.id, episodeName);
    }
    loading.classList.add('hidden');

    const pKey = `${item.id}|${resolved.activeEpisode || 'main'}`;
    const resumeAt = Number(state.progressMap[pKey] || 0);
    if (resolved.isHls) {
      playLiveStream(video, resolved.url, { forceProxy: state.forceProxy });
    } else {
      playVodVideo(video, { url: resolved.url, subtitles: [], resumeAt });
    }

    // Buscar y activar subtítulos en español automáticamente vía OpenSubtitles v3 + Cinemeta
    loadSubtitlesForCurrentVod(item, resolved.subtitles || []);

    video.ontimeupdate = () => {
      if (video.currentTime > 8) {
        state.progressMap[pKey] = Math.floor(video.currentTime);
        setMeta('progressMap', state.progressMap);
      }
    };

    if (resolved.episodes && resolved.episodes.length) {
      const epButtonsHtml = resolved.episodes
        .map((ep) => `<button type="button" class="ep-btn ${ep.name === resolved.activeEpisode ? 'active' : ''}" data-ep="${escapeAttr(ep.name)}">${ep.index}. ${escapeHtml(ep.title)}</button>`)
        .join('');
      epsWrap.classList.remove('hidden');
      epsList.innerHTML = epButtonsHtml;
      epsList.querySelectorAll('[data-ep]').forEach((btn) => {
        btn.addEventListener('click', () => openVodModal(item, btn.dataset.ep));
      });
      if (fsEpsBtn && fsEpsList) {
        fsEpsBtn.classList.remove('hidden');
        fsEpsList.innerHTML = epButtonsHtml;
        fsEpsList.querySelectorAll('[data-ep]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (fsEpsDrawer) fsEpsDrawer.classList.add('hidden');
            openVodModal(item, btn.dataset.ep);
          });
        });
      }
    }
  } catch (err) {
    loading.textContent = err.message || 'No se pudo cargar este video.';
  }
}

function closeVodModal() {
  const video = document.getElementById('vodVideo');
  const pane = document.getElementById('vodSidePane');
  const backdrop = document.getElementById('vodSideBackdrop');
  const emptyBox = document.getElementById('vodSideEmpty');
  const activeBox = document.getElementById('vodSideActive');
  const fsEpsDrawer = document.getElementById('fsEpisodesDrawer');
  state.subReqSeq += 1;
  state.currentSubTracks = [];
  video.ontimeupdate = null;
  destroyLivePlayer(video);
  clearSubtitleTracks(video);
  state.currentVod = null;
  highlightPlayingMediaCard(null);
  if (fsEpsDrawer) fsEpsDrawer.classList.add('hidden');
  if (activeBox) activeBox.classList.add('hidden');
  if (emptyBox) emptyBox.classList.remove('hidden');
  if (backdrop) backdrop.style.backgroundImage = '';
  if (pane) {
    pane.classList.remove('has-backdrop');
    pane.classList.add('is-idle');
    if (!['live247', 'movies', 'series', 'kids'].includes(state.view)) {
      pane.classList.add('hidden');
    }
  }
}

function updateVodFavBtn() {
  const item = state.currentVod;
  const isFav = item && state.favMedia.some((x) => x.id === item.id);
  const label = isFav ? '♥ En Mi Lista' : '♡ Mi Lista';
  document.getElementById('vodFavBtn').textContent = label;
  const fsFav = document.getElementById('fsFavBtn');
  if (fsFav) fsFav.textContent = label;
}

async function toggleFavVod() {
  const item = state.currentVod;
  if (!item) return;
  const exists = state.favMedia.some((x) => x.id === item.id);
  state.favMedia = exists ? state.favMedia.filter((x) => x.id !== item.id) : [item, ...state.favMedia].slice(0, 60);
  await setMeta('favMedia', state.favMedia);
  updateVodFavBtn();
  showToast(exists ? 'Quitado de Mi Lista.' : `💾 ${item.title} guardado en Mi Lista.`);
}

// ---- FAVORITES VIEW ----
function renderFavorites() {
  const chGrid = document.getElementById('favChannelsGrid');
  chGrid.innerHTML = state.favChannels.length
    ? state.favChannels
        .map((ch, i) => `
          <div class="plugin-card">
            <div class="plugin-top">
              <div>
                <div class="plugin-name">${escapeHtml(ch.name)}</div>
                <div class="plugin-addr">${escapeHtml(ch.group || 'General')} · ${escapeHtml(ch.source || '')}</div>
              </div>
              <button type="button" class="btn btn-primary" data-play-fav-ch="${i}">▶ Ver</button>
            </div>
          </div>
        `)
        .join('')
    : '<div class="empty-state">Todavía no marcas canales favoritos en TV en Vivo.</div>';

  chGrid.querySelectorAll('[data-play-fav-ch]').forEach((b) => {
    b.addEventListener('click', () => {
      const ch = state.favChannels[Number(b.dataset.playFavCh)];
      switchView('live');
      selectChannel(ch);
    });
  });

  const mGrid = document.getElementById('favMediaGrid');
  mGrid.innerHTML = state.favMedia.length
    ? state.favMedia
        .map((item) => `
          <button type="button" class="media-card" data-fav-vod="${escapeAttr(item.id)}">
            <div class="poster-box ${item.isLiveStream ? 'is-live-card' : ''}">
              <div class="poster-ambient" aria-hidden="true"></div>
              <div class="poster-fallback" aria-hidden="true">
                <span class="poster-fallback-icon">🎬</span>
                <span class="poster-fallback-title">${escapeHtml(item.title)}</span>
              </div>
              <img src="${escapeAttr(item.isLiveStream ? (item.poster || '') : getEnhancedPosterUrl(item))}" alt="${escapeAttr(item.title)}" loading="lazy" onload="window.__nexoraFitPoster(this)" onerror="window.__nexoraPosterError(this,'${escapeAttr(item.poster || '')}')" />
              <div class="poster-play"><span>▶</span></div>
            </div>
            <div class="media-body">
              <div class="media-title">${escapeHtml(item.title)}</div>
              <div class="media-meta">${escapeHtml(item.year || 'Guardado')}</div>
            </div>
          </button>
        `)
        .join('')
    : '<div class="empty-state">Guarda películas o series con ♡ Mi Lista para verlas aquí.</div>';

  mGrid.querySelectorAll('[data-fav-vod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.favMedia.find((x) => x.id === btn.dataset.favVod);
      if (item) openVodModal(item);
    });
  });
}

// ---- RADIO EN VIVO (Chile, Latam y Mundo vía Radio Browser) ----
async function loadRadioView() {
  const grid = document.getElementById('radioGrid');
  grid.innerHTML = '<div class="empty-state">Cargando emisoras en vivo...</div>';
  try {
    state.radioStations = await fetchRadioStations({ country: state.radioCountry, query: state.radioQuery, limit: 60 });
    renderRadioGrid();
  } catch (err) {
    grid.innerHTML = `<div class="empty-state">No se pudo cargar Radio Browser: ${escapeHtml(err.message)}</div>`;
  }
}

function renderRadioGrid() {
  const grid = document.getElementById('radioGrid');
  const q = (state.radioQuery || state.search || '').trim().toLowerCase();
  const list = q
    ? state.radioStations.filter((s) => `${s.name} ${s.tags} ${s.country}`.toLowerCase().includes(q))
    : state.radioStations;

  if (!list.length) {
    grid.innerHTML = '<div class="empty-state">No se encontraron emisoras. Prueba buscar otro nombre o país.</div>';
    return;
  }

  grid.innerHTML = list
    .map((s, idx) => {
      const playing = state.currentRadio && state.currentRadio.url === s.url;
      return `
        <div class="plugin-card ${playing ? 'active' : ''}">
          <div class="plugin-top">
            <div>
              <div class="plugin-name">${escapeHtml(s.name)} ${playing ? '<span class="status-pill">Al aire</span>' : ''}</div>
              <div class="plugin-addr">${escapeHtml(s.country || state.radioCountry)}${s.bitrate ? ` · ${s.bitrate} kbps` : ''}</div>
            </div>
            <button type="button" class="btn ${playing ? 'btn-soft' : 'btn-primary'}" data-play-radio="${idx}">${playing ? '⏸' : '▶ Escuchar'}</button>
          </div>
          ${s.tags ? `<p class="plugin-desc">${escapeHtml(s.tags)}</p>` : ''}
        </div>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-play-radio]').forEach((b) => {
    b.addEventListener('click', () => {
      const station = list[Number(b.dataset.playRadio)];
      if (station) playRadioStation(station);
    });
  });
}

function playRadioStation(station) {
  destroyLivePlayer(document.getElementById('liveVideo'));
  const bar = document.getElementById('radioPlayerBar');
  const audio = document.getElementById('radioAudio');
  if (state.currentRadio && state.currentRadio.url === station.url && !audio.paused) {
    audio.pause();
    return;
  }
  state.currentRadio = station;
  bar.classList.remove('hidden');
  document.getElementById('radioNowTitle').textContent = station.name;
  document.getElementById('radioNowMeta').textContent = `${station.country || 'En vivo'}${station.tags ? ' · ' + station.tags : ''}`;
  audio.src = station.url;
  audio.play().catch(() => showToast('Pulsa Play en la barra de audio para iniciar la radio.'));
  renderRadioGrid();
}

async function loadHealthData() {
  const applyData = (data) => {
    if (!data) return;
    state.aliveUrls = new Set(Array.isArray(data.alive) ? data.alive : []);
    state.deadUrls = new Set(Array.isArray(data.dead) ? data.dead : []);
    if (state.view === 'live') renderChannels();
    else if (state.view === 'live247' && state.live247Items.length) renderLive247Grid();
  };
  if (typeof window !== 'undefined' && window.__NEXORA_HEALTH__) {
    applyData(window.__NEXORA_HEALTH__);
    if (location.protocol === 'file:') return;
  }
  try {
    const res = await fetch('./data/health.json', { cache: 'no-cache' });
    if (!res.ok) return;
    applyData(await res.json());
  } catch (_) {}
}

// ---- NAVIGATION (Synced across Desktop Sidebar + Mobile Bottom Nav + Mobile Drawer) ----
function switchView(view) {
  state.view = view;
  closeMobileDrawer();
  closeAllLivePanels();

  document.querySelectorAll('.nav-item, .mb-item[data-view]').forEach((btn) => {
    const active = btn.dataset.view === view;
    btn.classList.toggle('active', active);
    if (btn.getAttribute('role') === 'tab') btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.view').forEach((sec) => {
    sec.classList.toggle('active', sec.id === 'view-' + view);
  });

  // Mostrar panel lateral de vista previa en 24/7, Películas, Series y Animación; ocultarlo en TV en Vivo / Radio / Listas
  const usesSidePreview = ['live247', 'movies', 'series', 'kids'].includes(view);
  const pane = document.getElementById('vodSidePane');
  if (pane) {
    if (usesSidePreview) {
      pane.classList.remove('hidden');
    } else {
      closeVodModal();
      pane.classList.add('hidden');
    }
  }

  if (view === 'live247' && !state.live247Items.length) loadLive247View();
  if (view === 'movies') {
    renderVodFilterPanels('movies');
    if (!state.movies.length) loadVodSection('movies');
  }
  if (view === 'series') {
    renderVodFilterPanels('series');
    if (!state.series.length) loadVodSection('series');
  }
  if (view === 'kids' && !state.kids.length) loadVodSection('kids');
  if (view === 'radio' && !state.radioStations.length) loadRadioView();
  if (view === 'favorites') renderFavorites();
  if (view === 'sources') {
    renderSourcesView();
    if (state.srcTab === 'plugins') ensureCommunityPluginsLoaded();
  }
}

// ---- INIT ----
async function init() {
  startClock();

  // Registrar Service Worker para PWA instalable
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    const btn = document.getElementById('installPwaBtn');
    if (btn) btn.classList.remove('hidden');
  });

  const savedTheme = (() => { try { return localStorage.getItem(THEME_KEY); } catch (_) { return null; } })();
  if (savedTheme) applyTheme(savedTheme, false);
  document.querySelectorAll('[data-theme-pick]').forEach((b) => {
    b.addEventListener('click', () => applyTheme(b.dataset.themePick, true));
  });
  document.getElementById('resetPluginThemeBtn').addEventListener('click', () => {
    applyTheme('crimson', true);
    showToast('Volviste al tema clásico de nexoratv.');
  });

  // Restore saved state from IndexedDB
  const [storedPlaylists, savedPluginIds, savedArchiveEnabled, favs, favMedia, progressMap, savedLastCh, savedCustomTheme] = await Promise.all([
    getAllPlaylists(),
    getMeta('activePluginIds', []),
    getMeta('archiveEnabled', true),
    getMeta('favorites', []),
    getMeta('favMedia', []),
    getMeta('progressMap', {}),
    getMeta('lastChannel', null),
    getMeta('customTheme', null),
  ]);

  state.activePluginIds = new Set(Array.isArray(savedPluginIds) ? savedPluginIds : []);
  state.archiveEnabled = savedArchiveEnabled !== false;
  state.favChannels = Array.isArray(favs) ? favs : [];
  state.favMedia = Array.isArray(favMedia) ? favMedia : [];
  state.progressMap = progressMap && typeof progressMap === 'object' ? progressMap : {};
  state.lastChannel = savedLastCh;

  if (savedCustomTheme && savedCustomTheme.colors) {
    state.customTheme = savedCustomTheme;
    applyCustomPluginTheme(savedCustomTheme);
    syncCustomThemeBtn();
  }

  for (const pl of storedPlaylists) {
    if (!pl || !pl.id) continue;
    const idStr = String(pl.id);
    if (idStr.startsWith('pub_') || idStr.startsWith('pl_') || REMOVED_LEGACY_IDS.has(idStr)) {
      deletePlaylist(pl.id).catch(() => {});
      continue;
    }
    if (CURATED_IDS.has(idStr) && pl.active === false) {
      deletePlaylist(pl.id).catch(() => {});
      continue;
    }
    state.savedLists.set(pl.id, { ...pl, active: pl.active === true });
  }

  // En primera visita (sin ninguna lista guardada), activar y guardar solo Chile TV Abierta
  const chileDef = CURATED_M3U_LISTS[0];
  const initializedOnce = await getMeta('initializedV2', false);
  if (!initializedOnce && !state.savedLists.has(chileDef.id)) {
    document.getElementById('channelCountText').textContent = 'Cargando Chile TV...';
    try {
      const channels = await fetchM3uFromUrl(chileDef.url, chileDef.name, chileDef.id);
      const record = { ...chileDef, type: 'url', active: true, channels, updatedAt: Date.now() };
      await savePlaylist(record);
      state.savedLists.set(record.id, record);
      await setMeta('initializedV2', true);
    } catch (_) {}
  } else if (!initializedOnce) {
    await setMeta('initializedV2', true);
  }

  // Ocultar botón Proxy en entornos estáticos (GitHub Pages / Samsung Tizen file://) donde no hay /api/proxy
  if (!hasLocalProxy()) {
    const proxyBtn = document.getElementById('proxyToggleBtn');
    if (proxyBtn) proxyBtn.classList.add('hidden');
  }

  const dismissSplash = () => {
    const sp = document.getElementById('appSplash');
    if (sp && !sp.classList.contains('is-hidden')) {
      sp.classList.add('is-hidden');
      setTimeout(() => { if (sp.parentNode) sp.remove(); }, 340);
    }
  };
  setTimeout(dismissSplash, 2200);

  // Cargar verificación diaria de canales vivos (data/health.json)
  await loadHealthData();

  syncArchiveToggleButtons();
  updateActiveBadges();
  renderLiveFilterControls();
  renderChannels();

  // Mostrar botón de retomar último canal si existe
  if (state.lastChannel && state.lastChannel.name) {
    document.getElementById('playFirstChannelBtn').textContent = `▶ Retomar: ${state.lastChannel.name}`;
  }

  // En Smart TV (Samsung Tizen / Xiaomi TV Box / ?tv=1), arrancar directo sintonizando el último canal o primero en vivo
  if (isSmartTvEnvironment() && state.filteredChannels.length) {
    const startCh =
      (state.lastChannel && state.filteredChannels.find((c) => c.url === state.lastChannel.url)) ||
      state.filteredChannels.find((c) => state.aliveUrls.has(c.url)) ||
      state.filteredChannels[0];
    if (startCh) {
      selectChannel(startCh);
      const playingRow = document.querySelector('.channel-row.playing');
      if (playingRow) playingRow.focus({ preventScroll: true });
    }
  }

  dismissSplash();

  // Mobile Drawer controls
  document.getElementById('openMobileMenuBtn').addEventListener('click', openMobileDrawer);
  document.getElementById('mobileBottomMoreBtn').addEventListener('click', openMobileDrawer);
  document.getElementById('closeMobileMenuBtn').addEventListener('click', closeMobileDrawer);
  document.getElementById('drawerBackdrop').addEventListener('click', closeMobileDrawer);

  // Navigation buttons (sidebar + mobile bottom nav)
  document.querySelectorAll('.nav-item, .mb-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.getElementById('brandHomeBtn').addEventListener('click', () => switchView('live'));
  document.getElementById('goActivateMoreBtn').addEventListener('click', () => switchView('sources'));

  // Explicit Save buttons
  document.getElementById('saveStateTopBtn').addEventListener('click', () => persistAllState(true));
  document.getElementById('saveListsBtn').addEventListener('click', () => persistAllState(true));

  // PWA Install button
  document.getElementById('installPwaBtn').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    document.getElementById('installPwaBtn').classList.add('hidden');
  });

  // Live TV Collapsible Menu Triggers
  const livePanels = ['liveSourcePanel', 'liveCatPanel', 'filterDrawer'];
  document.getElementById('liveSourceMenuBtn').addEventListener('click', () =>
    toggleCollapsible('liveSourcePanel', 'liveSourceMenuBtn', livePanels)
  );
  document.getElementById('liveCatMenuBtn').addEventListener('click', () =>
    toggleCollapsible('liveCatPanel', 'liveCatMenuBtn', livePanels)
  );
  document.getElementById('toggleFilterDrawerBtn').addEventListener('click', () =>
    toggleCollapsible('filterDrawer', 'toggleFilterDrawerBtn', livePanels)
  );

  document.getElementById('chipOnlyAlive').addEventListener('click', () => {
    state.onlyAlive = !state.onlyAlive;
    renderLiveFilterControls();
    renderChannels();
  });
  document.getElementById('chipOnlyFavs').addEventListener('click', () => {
    state.onlyFavs = !state.onlyFavs;
    renderLiveFilterControls();
    renderChannels();
  });
  document.getElementById('chipOnlyHd').addEventListener('click', () => {
    state.onlyHd = !state.onlyHd;
    renderLiveFilterControls();
    renderChannels();
  });
  document.getElementById('chipSortAz').addEventListener('click', () => {
    state.sortAz = !state.sortAz;
    renderLiveFilterControls();
    renderChannels();
  });
  document.getElementById('chipResetFilters').addEventListener('click', () => {
    state.sourceFilter = 'all';
    state.categoryFilter = 'Todas';
    state.onlyAlive = false;
    state.onlyFavs = false;
    state.onlyHd = false;
    state.sortAz = false;
    closeAllLivePanels();
    renderLiveFilterControls();
    renderChannels();
  });

  document.getElementById('refreshChannelsBtn').addEventListener('click', async () => {
    for (const l of getActiveLists()) await refreshListSafe(l.id);
  });

  // Live player controls (Resume last, Next on error, Mute, PiP, Fullscreen)
  document.getElementById('playFirstChannelBtn').addEventListener('click', () => {
    if (state.lastChannel && state.lastChannel.url) selectChannel(state.lastChannel);
    else if (state.filteredChannels.length) selectChannel(state.filteredChannels[0]);
  });
  document.getElementById('skipNextOverlayBtn').addEventListener('click', () => zapChannel(1));
  document.getElementById('prevChannelBtn').addEventListener('click', () => zapChannel(-1));
  document.getElementById('nextChannelBtn').addEventListener('click', () => zapChannel(1));
  document.getElementById('muteLiveBtn').addEventListener('click', () => {
    const v = document.getElementById('liveVideo');
    v.muted = !v.muted;
    const icon = v.muted ? '🔇' : '🔊';
    document.getElementById('muteLiveBtn').textContent = icon;
    const fsMute = document.getElementById('fsMuteLiveBtn');
    if (fsMute) fsMute.textContent = icon;
  });
  document.getElementById('pipLiveBtn').addEventListener('click', async () => {
    const v = document.getElementById('liveVideo');
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (v.requestPictureInPicture) await v.requestPictureInPicture();
      else showToast('Picture-in-Picture no disponible en este navegador.');
    } catch (_) {
      showToast('Reproduce primero un canal para usar ventana flotante.');
    }
  });
  document.getElementById('favChannelBtn').addEventListener('click', toggleFavChannel);
  document.getElementById('proxyToggleBtn').addEventListener('click', () => {
    state.forceProxy = !state.forceProxy;
    document.getElementById('proxyToggleBtn').textContent = state.forceProxy ? 'Proxy: Forzado' : 'Proxy: Auto';
    if (state.currentChannel) selectChannel(state.currentChannel);
  });
  document.getElementById('fullscreenLiveBtn').addEventListener('click', () => {
    const box = document.getElementById('livePlayerBox');
    if (typeof box.__toggleFs === 'function') box.__toggleFs();
  });

  // Radio controls
  document.querySelectorAll('[data-rcountry]').forEach((b) => {
    b.addEventListener('click', () => {
      state.radioCountry = b.dataset.rcountry;
      state.radioQuery = '';
      document.getElementById('radioSearchInput').value = '';
      document.querySelectorAll('[data-rcountry]').forEach((x) => x.classList.toggle('active', x === b));
      loadRadioView();
    });
  });
  document.getElementById('radioSearchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    state.radioQuery = document.getElementById('radioSearchInput').value.trim();
    loadRadioView();
  });

  // Sources 3-tab switcher & Plugins Search
  document.querySelectorAll('[data-srctab]').forEach((b) => {
    b.addEventListener('click', () => switchSourceTab(b.dataset.srctab));
  });
  document.getElementById('pluginsSearchInput').addEventListener('input', (e) => {
    state.pluginsSearch = e.target.value;
    state.pluginsShown = 48;
    renderAllPluginsPanel();
  });
  document.getElementById('pluginsLoadMoreBtn').addEventListener('click', () => {
    state.pluginsShown += 48;
    renderAllPluginsPanel();
  });

  // Canales 24/7 controls (Cine, Series, Anime continuos en vivo)
  document.querySelectorAll('[data-live247-cat]').forEach((b) => {
    b.addEventListener('click', () => {
      state.live247Cat = b.dataset.live247Cat;
      state.live247Query = '';
      document.getElementById('live247SearchInput').value = '';
      document.querySelectorAll('[data-live247-cat]').forEach((x) => x.classList.toggle('active', x === b));
      loadLive247View();
    });
  });
  document.getElementById('live247SearchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    state.live247Query = document.getElementById('live247SearchInput').value.trim();
    renderLive247Grid();
  });
  document.getElementById('live247SearchInput').addEventListener('input', (e) => {
    state.live247Query = e.target.value;
    renderLive247Grid();
  });

  // Películas VOD genre pills (En Español, Destacadas, Acción, Terror, Comedia)
  document.querySelectorAll('[data-movie-genre]').forEach((b) => {
    b.addEventListener('click', () => {
      state.moviesGenre = b.dataset.movieGenre;
      state.moviesQuery = '';
      document.getElementById('moviesSearchInput').value = '';
      document.querySelectorAll('[data-movie-genre]').forEach((x) => x.classList.toggle('active', x === b));
      loadVodSection('movies', false);
    });
  });

  // Series y Animación language pills (En Español / Clásicas)
  document.querySelectorAll('[data-series-lang]').forEach((b) => {
    b.addEventListener('click', () => {
      state.seriesLang = b.dataset.seriesLang;
      state.seriesQuery = '';
      document.getElementById('seriesSearchInput').value = '';
      document.querySelectorAll('[data-series-lang]').forEach((x) => x.classList.toggle('active', x === b));
      loadVodSection('series', false);
    });
  });
  document.querySelectorAll('[data-kids-lang]').forEach((b) => {
    b.addEventListener('click', () => {
      state.kidsLang = b.dataset.kidsLang;
      state.kidsQuery = '';
      document.getElementById('kidsSearchInput').value = '';
      document.querySelectorAll('[data-kids-lang]').forEach((x) => x.classList.toggle('active', x === b));
      loadVodSection('kids', false);
    });
  });

  // VOD inline search, year/sort collapsible menus, and Archive toggle
  ['movies', 'series'].forEach((kind) => {
    const panels = [kind + 'YearPanel', kind + 'SortPanel'];
    document.getElementById(kind + 'YearBtn').addEventListener('click', () =>
      toggleCollapsible(kind + 'YearPanel', kind + 'YearBtn', panels)
    );
    document.getElementById(kind + 'SortBtn').addEventListener('click', () =>
      toggleCollapsible(kind + 'SortPanel', kind + 'SortBtn', panels)
    );
    document.getElementById(kind + 'SearchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      state[kind + 'Query'] = document.getElementById(kind + 'SearchInput').value.trim();
      loadVodSection(kind, false);
    });
    document.getElementById(kind + 'SearchInput').addEventListener('input', (e) => {
      state[kind + 'Query'] = e.target.value;
      renderVodGrid(kind, state[kind]);
    });
    document.getElementById(kind + 'LoadMore').addEventListener('click', () => loadVodSection(kind, true));
    document.getElementById(kind + 'ArchiveToggle').addEventListener('click', requestToggleArchive);
  });

  document.getElementById('kidsSearchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    state.kidsQuery = document.getElementById('kidsSearchInput').value.trim();
    loadVodSection('kids', false);
  });
  document.getElementById('kidsSearchInput').addEventListener('input', (e) => {
    state.kidsQuery = e.target.value;
    renderVodGrid('kids', state.kids);
  });
  document.getElementById('kidsLoadMore').addEventListener('click', () => loadVodSection('kids', true));
  document.getElementById('kidsArchiveToggle').addEventListener('click', requestToggleArchive);

  const syncPosterBtn = () => {
    const on = getPosterProConfig().service !== 'off';
    const btn = document.getElementById('moviesPosterToggle');
    btn.classList.toggle('active', on);
    btn.textContent = on ? 'Poster Pro: ON' : 'Poster Pro: OFF';
  };
  syncPosterBtn();
  document.getElementById('moviesPosterToggle').addEventListener('click', () => {
    const cur = getPosterProConfig();
    savePosterProConfig({ ...cur, service: cur.service === 'off' ? 'openposterdb' : 'off' });
    syncPosterBtn();
    if (state.movies.length) renderVodGrid('movies', state.movies);
  });

  // Confirmation modal
  document.getElementById('closeConfirmBtn').addEventListener('click', closeConfirmModal);
  document.getElementById('cancelConfirmBtn').addEventListener('click', closeConfirmModal);
  document.getElementById('confirmModal').addEventListener('click', (e) => {
    if (e.target.id === 'confirmModal') closeConfirmModal();
  });
  document.getElementById('acceptConfirmBtn').addEventListener('click', async () => {
    const fn = state.pendingConfirmAction;
    closeConfirmModal();
    if (typeof fn === 'function') await fn();
  });

  // Custom M3U / Xtream modal
  const qModal = document.getElementById('quickM3uModal');
  const openAddCustom = () => qModal.classList.remove('hidden');
  document.getElementById('quickAddM3uBtn').addEventListener('click', openAddCustom);
  document.getElementById('openCustomM3uBtn').addEventListener('click', openAddCustom);
  document.getElementById('openAddUrlBtn').addEventListener('click', openAddCustom);
  document.getElementById('closeQuickM3uBtn').addEventListener('click', () => qModal.classList.add('hidden'));
  qModal.addEventListener('click', (e) => { if (e.target.id === 'quickM3uModal') qModal.classList.add('hidden'); });

  document.querySelectorAll('[data-addmode]').forEach((b) => {
    b.addEventListener('click', () => {
      const mode = b.dataset.addmode;
      document.querySelectorAll('[data-addmode]').forEach((x) => x.classList.toggle('active', x === b));
      document.getElementById('quickM3uForm').classList.toggle('hidden', mode !== 'm3u');
      document.getElementById('quickXtreamForm').classList.toggle('hidden', mode !== 'xtream');
    });
  });

  document.getElementById('quickM3uForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('quickM3uName').value.trim();
    const url = document.getElementById('quickM3uUrl').value.trim();
    const raw = document.getElementById('quickM3uRaw').value.trim();
    if (!url && !raw) return showToast('Ingresa una URL o pega texto #EXTM3U.');

    const id = 'custom_' + Date.now();
    try {
      const channels = raw ? parseM3U(raw, name, id) : await fetchM3uFromUrl(url, name, id);
      if (!channels.length) return showToast('No se encontraron canales válidos.');
      const rec = { id, name, region: 'Personalizada', type: raw ? 'text' : 'url', url, active: true, channels, updatedAt: Date.now() };
      await savePlaylist(rec);
      state.savedLists.set(id, rec);
      updateActiveBadges();
      renderLiveFilterControls();
      renderChannels();
      if (state.view === 'sources') renderSourcesView();
      qModal.classList.add('hidden');
      e.target.reset();
      showToast(`💾 "${name}" guardada y activada (${channels.length} canales).`);
    } catch (err) {
      showToast(`No se pudo cargar: ${err.message}`);
    }
  });

  document.getElementById('quickXtreamForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('xtName').value.trim();
    const server = document.getElementById('xtServer').value.trim();
    const username = document.getElementById('xtUser').value.trim();
    const password = document.getElementById('xtPass').value.trim();
    showToast(`Conectando con ${name}...`);
    try {
      const pl = await fetchXtreamLivePlaylist({ name, server, username, password, ua: getOwnServerConfig().ua });
      const id = 'xt_' + Date.now();
      const rec = { ...pl, id, region: 'Personalizada', active: true, updatedAt: Date.now() };
      await savePlaylist(rec);
      state.savedLists.set(id, rec);
      updateActiveBadges();
      renderLiveFilterControls();
      renderChannels();
      if (state.view === 'sources') renderSourcesView();
      qModal.classList.add('hidden');
      e.target.reset();
      showToast(`💾 "${name}" conectada y guardada (${rec.channels.length} canales).`);
    } catch (err) {
      showToast(err.message || 'No se pudo conectar con Xtream.');
    }
  });

  document.getElementById('m3uFileInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const name = file.name.replace(/\.(m3u8?|txt)$/i, '');
    const id = 'file_' + Date.now();
    const channels = parseM3U(text, name, id);
    if (!channels.length) return showToast('No se encontraron canales válidos en el archivo.');
    const rec = { id, name, region: 'Personalizada', type: 'file', active: true, channels, updatedAt: Date.now() };
    await savePlaylist(rec);
    state.savedLists.set(id, rec);
    updateActiveBadges();
    renderLiveFilterControls();
    renderChannels();
    renderSourcesView();
    showToast(`💾 "${file.name}" guardado (${channels.length} canales).`);
    e.target.value = '';
  });

  // Own Server & Poster Pro settings
  const ownCfg = getOwnServerConfig();
  const ppCfg = getPosterProConfig();
  document.getElementById('ownServerUrl').value = ownCfg.server || '';
  document.getElementById('ownServerUa').value = ownCfg.ua || '';
  document.getElementById('posterProServerSelect').value = ppCfg.service || 'openposterdb';
  document.getElementById('posterProKeyInput').value = ppCfg.key || 't0-free-rpdb';

  document.getElementById('ownServerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.archiveEnabled = document.getElementById('archiveEnabledCheck').checked;
    await setMeta('archiveEnabled', state.archiveEnabled);
    syncArchiveToggleButtons();
    saveOwnServerConfig({
      server: document.getElementById('ownServerUrl').value,
      ua: document.getElementById('ownServerUa').value,
    });
    savePosterProConfig({
      service: document.getElementById('posterProServerSelect').value,
      key: document.getElementById('posterProKeyInput').value,
    });
    syncPosterBtn();
    showToast('💾 Ajustes guardados.');
  });

  // Backup Export / Import
  document.getElementById('exportBackupBtn').addEventListener('click', async () => {
    const data = await exportFullBackup();
    downloadFile(`nexoratv-respaldo-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
    showToast(`💾 Respaldo exportado (${data.playlists.length} listas).`);
  });
  document.getElementById('importBackupInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const json = JSON.parse(await file.text());
      await importFullBackup(json);
      const reloaded = await getAllPlaylists();
      state.savedLists.clear();
      for (const pl of reloaded) state.savedLists.set(pl.id, { ...pl, active: pl.active !== false });
      state.favChannels = await getMeta('favorites', []);
      state.favMedia = await getMeta('favMedia', []);
      updateActiveBadges();
      renderLiveFilterControls();
      renderChannels();
      renderFavorites();
      showToast('✓ Respaldo importado y guardado.');
    } catch (err) {
      showToast(err.message || 'Respaldo inválido.');
    }
    e.target.value = '';
  });

  // Fullscreen universal: nativo cuando está disponible + Cinema Fullscreen automático (iPhone/WebView/TV)
  const exitAnyFullscreen = (wrapEl = null) => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    const targets = wrapEl ? [wrapEl] : [document.getElementById('vodPlayerWrap'), document.getElementById('livePlayerBox')];
    targets.forEach((el) => {
      if (!el) return;
      el.classList.remove('is-fs-active', 'fs-hud-visible');
      const drawer = el.querySelector('.fs-episodes-drawer');
      if (drawer) drawer.classList.add('hidden');
    });
  };

  const toggleCinemaFullscreen = async (wrapEl) => {
    if (!wrapEl) return;
    if (document.fullscreenElement === wrapEl || wrapEl.classList.contains('is-fs-active')) {
      exitAnyFullscreen(wrapEl);
      return;
    }
    wrapEl.classList.add('is-fs-active', 'fs-hud-visible');
    if (typeof wrapEl.__showFsHud === 'function') wrapEl.__showFsHud();
    if (wrapEl.requestFullscreen) {
      try {
        await wrapEl.requestFullscreen();
      } catch (_) {
        // Mantener modo Cinema Fullscreen en viewport si el navegador/WebView bloquea fullscreen nativo
      }
    }
  };

  // Side Preview VOD player controls & Subtitles (OpenSubtitles v3 + local .SRT/.VTT)
  document.getElementById('closeVodBtn').addEventListener('click', () => {
    exitAnyFullscreen(document.getElementById('vodPlayerWrap'));
    closeVodModal();
  });
  document.getElementById('vodFavBtn').addEventListener('click', toggleFavVod);
  document.getElementById('vodFullscreenBtn').addEventListener('click', () => {
    toggleCinemaFullscreen(document.getElementById('vodPlayerWrap'));
  });

  const promptSubtitleSearch = () => {
    if (!state.currentVod) return;
    const suggested = state.currentVod.title || '';
    const custom = window.prompt('Escribe el título de la película o serie para buscar subtítulos en OpenSubtitles:', suggested);
    if (custom && custom.trim()) {
      loadSubtitlesForCurrentVod(state.currentVod, [], custom.trim());
    }
  };

  document.getElementById('vodSubSelect').addEventListener('change', (e) => {
    selectVodSubtitleById(e.target.value);
  });
  document.getElementById('vodSubSearchBtn').addEventListener('click', promptSubtitleSearch);
  document.getElementById('vodSubFileInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const track = await loadLocalSubtitleFile(file);
      state.currentSubTracks = [track, ...state.currentSubTracks];
      renderVodSubSelect(track.id);
      await selectVodSubtitleById(track.id);
      showToast(`💬 Subtítulo "${file.name}" cargado.`);
    } catch (err) {
      showToast(`No se pudo leer el subtítulo: ${err.message}`);
    }
    e.target.value = '';
  });

  // Fullscreen Cinema HUD (VOD/24-7 + TV en Vivo) con auto-ocultado suave tipo Netflix
  const bindFullscreenHud = (wrapEl) => {
    if (!wrapEl) return;
    let hideTimer = null;
    let nativeEnteredAt = 0;
    const showHud = () => {
      wrapEl.classList.add('fs-hud-visible');
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        const drawer = wrapEl.querySelector('.fs-episodes-drawer');
        const drawerOpen = drawer && !drawer.classList.contains('hidden');
        const focusedInside = wrapEl.querySelector('.fs-hud:hover, .fs-controls select:focus');
        if (!drawerOpen && !focusedInside) wrapEl.classList.remove('fs-hud-visible');
      }, 3200);
    };
    wrapEl.__showFsHud = showHud;
    wrapEl.__toggleFs = () => toggleCinemaFullscreen(wrapEl);
    ['mousemove', 'touchstart', 'pointerdown', 'keydown'].forEach((ev) => {
      wrapEl.addEventListener(ev, () => {
        if (document.fullscreenElement === wrapEl || wrapEl.classList.contains('is-fs-active')) showHud();
      }, { passive: true });
    });
    document.addEventListener('fullscreenchange', () => {
      const active = document.fullscreenElement === wrapEl;
      if (active) {
        nativeEnteredAt = Date.now();
        wrapEl.classList.add('is-fs-active');
        showHud();
      } else if (nativeEnteredAt > 0) {
        const elapsed = Date.now() - nativeEnteredAt;
        nativeEnteredAt = 0;
        // Solo cerrar Cinema Fullscreen si el usuario realmente estuvo en fullscreen nativo (>450ms)
        if (elapsed > 450) {
          clearTimeout(hideTimer);
          wrapEl.classList.remove('is-fs-active', 'fs-hud-visible');
          const drawer = wrapEl.querySelector('.fs-episodes-drawer');
          if (drawer) drawer.classList.add('hidden');
        }
      }
    });
  };
  bindFullscreenHud(document.getElementById('vodPlayerWrap'));
  bindFullscreenHud(document.getElementById('livePlayerBox'));

  // Controles del HUD en Pantalla Completa (VOD / 24-7)
  document.getElementById('fsSubSelect').addEventListener('change', (e) => selectVodSubtitleById(e.target.value));
  document.getElementById('fsSubSearchBtn').addEventListener('click', promptSubtitleSearch);
  document.getElementById('fsFavBtn').addEventListener('click', toggleFavVod);
  document.getElementById('fsExitBtn').addEventListener('click', () => exitAnyFullscreen(document.getElementById('vodPlayerWrap')));
  document.getElementById('fsEpisodesBtn').addEventListener('click', () => {
    document.getElementById('fsEpisodesDrawer').classList.toggle('hidden');
  });
  document.getElementById('fsCloseEpisodesBtn').addEventListener('click', () => {
    document.getElementById('fsEpisodesDrawer').classList.add('hidden');
  });

  // Controles del HUD en Pantalla Completa (TV en Vivo)
  document.getElementById('fsPrevChannelBtn').addEventListener('click', () => zapChannel(-1));
  document.getElementById('fsNextChannelBtn').addEventListener('click', () => zapChannel(1));
  document.getElementById('fsMuteLiveBtn').addEventListener('click', () => {
    const v = document.getElementById('liveVideo');
    v.muted = !v.muted;
    const icon = v.muted ? '🔇' : '🔊';
    document.getElementById('muteLiveBtn').textContent = icon;
    document.getElementById('fsMuteLiveBtn').textContent = icon;
  });
  document.getElementById('fsFavChannelBtn').addEventListener('click', toggleFavChannel);
  document.getElementById('fsExitLiveBtn').addEventListener('click', () => exitAnyFullscreen(document.getElementById('livePlayerBox')));

  // Global topbar search (con debounce 140ms para cero tirones en TV y celular)
  const searchInput = document.getElementById('globalSearch');
  const clearBtn = document.getElementById('clearSearchBtn');
  let searchDebounce = null;
  const applyCurrentViewSearch = () => {
    if (state.view === 'live') renderChannels();
    else if (state.view === 'live247') renderLive247Grid();
    else if (state.view === 'radio') renderRadioGrid();
    else if (state.view === 'movies') renderVodGrid('movies', state.movies);
    else if (state.view === 'series') renderVodGrid('series', state.series);
    else if (state.view === 'kids') renderVodGrid('kids', state.kids);
    else if (state.view === 'sources') {
      if (state.srcTab === 'plugins') renderAllPluginsPanel();
      else renderSourcesView();
    }
  };
  searchInput.addEventListener('input', () => {
    state.search = searchInput.value;
    clearBtn.classList.toggle('hidden', !state.search);
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(applyCurrentViewSearch, 140);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && ['movies', 'series', 'kids'].includes(state.view)) {
      state[state.view + 'Query'] = state.search.trim();
      loadVodSection(state.view, false);
    }
  });
  clearBtn.addEventListener('click', () => {
    clearTimeout(searchDebounce);
    searchInput.value = '';
    state.search = '';
    clearBtn.classList.add('hidden');
    applyCurrentViewSearch();
  });

  // Navegación inteligente Smart TV (Samsung Tizen + Xiaomi TV Box + Teclado) y jerarquía del botón Atrás
  const handleBackNavigation = () => {
    const fsDrawer = document.getElementById('fsEpisodesDrawer');
    if (fsDrawer && !fsDrawer.classList.contains('hidden')) {
      fsDrawer.classList.add('hidden');
      return true;
    }
    if (document.querySelector('.is-fs-active') || document.fullscreenElement) {
      exitAnyFullscreen();
      return true;
    }
    if (!document.getElementById('confirmModal').classList.contains('hidden')) {
      closeConfirmModal();
      return true;
    }
    if (!qModal.classList.contains('hidden')) {
      qModal.classList.add('hidden');
      return true;
    }
    const sidebar = document.getElementById('appSidebar');
    if (sidebar && sidebar.classList.contains('mobile-open')) {
      closeMobileDrawer();
      return true;
    }
    const openPanel = document.querySelector('.collapsible-panel:not(.hidden)');
    if (openPanel) {
      closeAllLivePanels();
      openPanel.classList.add('hidden');
      return true;
    }
    if (state.currentVod) {
      closeVodModal();
      return true;
    }
    if (state.view !== 'live') {
      switchView('live');
      return true;
    }
    return false;
  };

  initTvNavigation({
    onBack: handleBackNavigation,
    onZap: zapChannel,
    onDigit: handleNumericZapDigit,
    onToggleFullscreen: () => {
      if (state.view === 'live') toggleCinemaFullscreen(document.getElementById('livePlayerBox'));
      else if (state.currentVod) toggleCinemaFullscreen(document.getElementById('vodPlayerWrap'));
    },
  });

  // Keyboard shortcuts complementarios (Ctrl+K, Escape, F)
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'Escape') {
      handleBackNavigation();
      return;
    }
    if (e.key === 'f' || e.key === 'F') {
      if (state.view === 'live') toggleCinemaFullscreen(document.getElementById('livePlayerBox'));
      else if (state.currentVod) toggleCinemaFullscreen(document.getElementById('vodPlayerWrap'));
    }
  });
}

init();
