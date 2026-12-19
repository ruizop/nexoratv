// Controlador principal de nexoratv — Estilo IPTVnator (Listas guardadas en IndexedDB, Xtream, M3U, Favoritos y VOD)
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
  PUBLIC_M3U_CATALOG,
  parseM3U,
  serializeM3U,
  fetchM3uFromUrl,
  getOwnServerConfig,
  saveOwnServerConfig,
} from './m3u.js';
import { fetchXtreamLivePlaylist, fetchXtreamVod } from './xtream.js';
import { fetchArchiveCollection, searchArchive, resolveArchiveItem } from './archive.js';
import { getEnhancedPosterUrl, getPosterProConfig, savePosterProConfig } from './poster-pro.js';
import { playLiveStream, destroyLivePlayer, playVodVideo } from './player.js';

const state = {
  view: 'live',
  search: '',
  playlists: [],
  activePlaylistId: null,
  chTab: 'all', // all | groups | favs | recents
  selectedGroup: 'Todos',
  visibleChannels: [],
  currentChannel: null,
  favorites: [],
  recents: [],
  favMedia: [],
  progressMap: {},
  settings: {
    mode: 'dark',
    theme: 'cyan',
    proxyMode: 'auto',
    ua: '',
  },
  movies: [],
  moviesPage: 1,
  series: [],
  seriesPage: 1,
  currentVod: null,
  pickedFileText: null,
  pickedFileName: '',
};

// ---- Helpers ----
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) {
  return escapeHtml(s);
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
}

function startClock() {
  const el = document.getElementById('liveClock');
  const tick = () => {
    el.textContent = new Date().toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false });
  };
  tick();
  setInterval(tick, 15000);
}

function formatDate(ts) {
  if (!ts) return 'Guardada';
  try {
    return new Date(ts).toLocaleDateString('es-CL', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch (_) {
    return 'Guardada';
  }
}

function getActivePlaylist() {
  return state.playlists.find((p) => p.id === state.activePlaylistId) || state.playlists[0] || null;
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

// ---- Theme & Dark/Light Mode ----
function applyAppearance() {
  document.documentElement.setAttribute('data-mode', state.settings.mode || 'dark');
  document.documentElement.setAttribute('data-theme', state.settings.theme || 'cyan');
  document.getElementById('modeToggleBtn').textContent = state.settings.mode === 'light' ? '☀️' : '🌙';
  document.querySelectorAll('[data-theme-pick]').forEach((b) => {
    b.classList.toggle('active', b.dataset.themePick === (state.settings.theme || 'cyan'));
  });
  document.getElementById('proxyToggleBtn').textContent =
    state.settings.proxyMode === 'always' ? 'Proxy: Forzado' : 'Proxy: Auto';
}

async function persistSettings() {
  await setMeta('settings', state.settings);
  saveOwnServerConfig({ ...getOwnServerConfig(), ua: state.settings.ua || '' });
}

// ---- View Switching ----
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

  if (view === 'playlists') renderPlaylistsView();
  if (view === 'movies' && !state.movies.length) loadVodSection('movies');
  if (view === 'series' && !state.series.length) loadVodSection('series');
  if (view === 'favorites') renderFavoritesView();
  if (view === 'settings') hydrateSettingsForm();
}

// ---- Active Playlist Switcher & Channel Rendering ----
function renderPlaylistSwitcher() {
  const sel = document.getElementById('activePlaylistSelect');
  if (!state.playlists.length) {
    sel.innerHTML = '<option value="">Sin listas guardadas</option>';
    return;
  }
  sel.innerHTML = state.playlists
    .map((pl) => `<option value="${escapeAttr(pl.id)}" ${pl.id === state.activePlaylistId ? 'selected' : ''}>${escapeHtml(pl.name)} (${pl.channels?.length || 0})</option>`)
    .join('');
}

function getBaseChannelPool() {
  if (state.chTab === 'favs') return state.favorites;
  if (state.chTab === 'recents') return state.recents;
  const pl = getActivePlaylist();
  return pl && Array.isArray(pl.channels) ? pl.channels : [];
}

function renderChannelGroups() {
  const bar = document.getElementById('channelGroupPills');
  const showGroups = state.chTab === 'groups';
  bar.classList.toggle('hidden', !showGroups);
  if (!showGroups) return;

  const pool = getBaseChannelPool();
  const counts = new Map();
  for (const ch of pool) {
    const g = ch.group || 'General';
    counts.set(g, (counts.get(g) || 0) + 1);
  }
  const groups = ['Todos', ...[...counts.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0])];

  bar.innerHTML = groups
    .map((g) => `<button type="button" class="pill ${state.selectedGroup === g ? 'active' : ''}" data-grp="${escapeAttr(g)}">${escapeHtml(g)} ${g === 'Todos' ? `(${pool.length})` : `(${counts.get(g)})`}</button>`)
    .join('');

  bar.querySelectorAll('[data-grp]').forEach((b) => {
    b.addEventListener('click', () => {
      state.selectedGroup = b.dataset.grp;
      renderChannelGroups();
      renderChannels();
    });
  });
}

function renderChannels() {
  const pool = getBaseChannelPool();
  const q = state.search.trim().toLowerCase();

  state.visibleChannels = pool.filter((ch) => {
    if (state.chTab === 'groups' && state.selectedGroup !== 'Todos' && (ch.group || 'General') !== state.selectedGroup) {
      return false;
    }
    if (!q) return true;
    return (ch.name || '').toLowerCase().includes(q) || (ch.group || '').toLowerCase().includes(q);
  });

  document.getElementById('channelCountText').textContent = `${state.visibleChannels.length} canales`;
  const listEl = document.getElementById('channelList');

  if (!state.visibleChannels.length) {
    const emptyMsg =
      state.chTab === 'favs'
        ? 'Aún no guardas canales favoritos. Pulsa ♡ Favorito mientras ves un canal.'
        : state.chTab === 'recents'
        ? 'Aquí aparecerán los últimos canales que reproduzcas.'
        : !state.playlists.length
        ? 'No tienes listas guardadas. Pulsa <strong>+ Agregar lista</strong> para empezar.'
        : 'No se encontraron canales con ese filtro.';
    listEl.innerHTML = `<div class="empty-state">${emptyMsg}</div>`;
    return;
  }

  listEl.innerHTML = state.visibleChannels
    .slice(0, 400)
    .map((ch, idx) => {
      const playing = state.currentChannel && state.currentChannel.uid === ch.uid;
      const initials = (ch.name || 'TV').slice(0, 2).toUpperCase();
      return `
        <button type="button" class="channel-row ${playing ? 'playing' : ''}" data-ch-i="${idx}" role="option" aria-selected="${playing}">
          <span class="ch-num">${idx + 1}</span>
          <span class="ch-logo">${ch.logo ? `<img src="${escapeAttr(ch.logo)}" alt="" loading="lazy" onerror="this.remove()">` : escapeHtml(initials)}</span>
          <span class="ch-info">
            <div class="ch-name">${escapeHtml(ch.name)}</div>
            <div class="ch-group">${escapeHtml(ch.group || 'General')}</div>
          </span>
          ${playing ? '<span class="ch-badge">VIVO</span>' : ''}
        </button>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-ch-i]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ch = state.visibleChannels[Number(btn.dataset.chI)];
      if (ch) selectChannel(ch);
    });
  });
}

async function selectChannel(ch) {
  state.currentChannel = ch;
  renderChannels();

  // Guardar en recientes automáticamente
  state.recents = [ch, ...state.recents.filter((x) => x.uid !== ch.uid)].slice(0, 30);
  setMeta('recents', state.recents);

  const video = document.getElementById('liveVideo');
  const overlay = document.getElementById('liveOverlay');
  const titleEl = document.getElementById('npTitle');
  const metaEl = document.getElementById('npMeta');
  const dot = document.getElementById('liveIndicator');

  overlay.classList.remove('hidden');
  document.getElementById('liveOverlayTitle').textContent = `Conectando con ${ch.name}...`;
  document.getElementById('liveOverlaySub').textContent = `${ch.group || 'General'} · ${ch.source || 'IPTV'}`;
  document.getElementById('playFirstChannelBtn').classList.add('hidden');

  titleEl.textContent = ch.name;
  metaEl.textContent = `${ch.group || 'General'} · Conectando...`;
  dot.classList.remove('on');
  updateFavChannelBtn();

  playLiveStream(video, ch.url, {
    forceProxy: state.settings.proxyMode === 'always',
    onStatus(status) {
      if (status === 'ready') {
        overlay.classList.add('hidden');
        dot.classList.add('on');
        metaEl.textContent = `${ch.group || 'General'} · En vivo`;
      } else if (status === 'retrying_proxy') {
        metaEl.textContent = `${ch.group || 'General'} · Reintentando con proxy...`;
      }
    },
    onError(msg) {
      dot.classList.remove('on');
      overlay.classList.remove('hidden');
      document.getElementById('liveOverlayTitle').textContent = ch.name;
      document.getElementById('liveOverlaySub').textContent = msg;
      metaEl.textContent = 'Señal fuera de línea — prueba el siguiente canal';
    },
  });
}

function zapChannel(delta) {
  if (!state.visibleChannels.length) return;
  const idx = state.currentChannel
    ? state.visibleChannels.findIndex((c) => c.uid === state.currentChannel.uid)
    : -1;
  const next = idx === -1 ? 0 : (idx + delta + state.visibleChannels.length) % state.visibleChannels.length;
  selectChannel(state.visibleChannels[next]);
}

function updateFavChannelBtn() {
  const ch = state.currentChannel;
  const isFav = ch && state.favorites.some((x) => x.uid === ch.uid);
  document.getElementById('favChannelBtn').textContent = isFav ? '♥ En Favoritos' : '♡ Favorito';
}

async function toggleFavChannel() {
  const ch = state.currentChannel;
  if (!ch) return showToast('Selecciona primero un canal.');
  const exists = state.favorites.some((x) => x.uid === ch.uid);
  state.favorites = exists
    ? state.favorites.filter((x) => x.uid !== ch.uid)
    : [ch, ...state.favorites].slice(0, 100);
  await setMeta('favorites', state.favorites);
  updateFavChannelBtn();
  if (state.chTab === 'favs') renderChannels();
  showToast(exists ? 'Canal quitado de Favoritos.' : `💾 ${ch.name} guardado en Favoritos.`);
}

// ---- Playlist Persistence Actions ----
async function reloadPlaylistsFromDb(selectId = null) {
  state.playlists = await getAllPlaylists();
  if (selectId && state.playlists.some((p) => p.id === selectId)) {
    state.activePlaylistId = selectId;
  } else if (!state.playlists.some((p) => p.id === state.activePlaylistId)) {
    state.activePlaylistId = state.playlists[0]?.id || null;
  }
  await setMeta('activePlaylistId', state.activePlaylistId);
  renderPlaylistSwitcher();
  renderChannelGroups();
  renderChannels();
  if (state.view === 'playlists') renderPlaylistsView();
}

async function addAndPersistPlaylist(playlistObj) {
  const saved = await savePlaylist(playlistObj);
  await reloadPlaylistsFromDb(saved.id);
  showToast(`💾 "${saved.name}" guardada (${saved.channels.length} canales).`);
  return saved;
}

async function refreshPlaylistById(id) {
  const pl = state.playlists.find((p) => p.id === id);
  if (!pl) return;
  if (pl.type === 'file' || pl.type === 'text' || pl.type === 'favorites') {
    await savePlaylist(pl);
    showToast(`✓ "${pl.name}" está guardada localmente (${pl.channels.length} canales).`);
    return;
  }

  showToast(`Actualizando "${pl.name}"...`);
  try {
    let freshChannels = [];
    if (pl.type === 'xtream' && pl.xtream) {
      const res = await fetchXtreamLivePlaylist({
        name: pl.name,
        ...pl.xtream,
        ua: state.settings.ua,
      });
      freshChannels = res.channels;
    } else if (pl.url) {
      freshChannels = await fetchM3uFromUrl(pl.url, pl.name, pl.fallbackUrl || '');
    }

    if (!freshChannels.length) {
      throw new Error('La fuente respondió sin canales.');
    }
    await savePlaylist({ ...pl, channels: freshChannels });
    await reloadPlaylistsFromDb(pl.id);
    showToast(`✓ "${pl.name}" actualizada y guardada (${freshChannels.length} canales).`);
  } catch (err) {
    // Nunca borra los canales ya guardados si falla la red/CORS
    showToast(`No se pudo actualizar "${pl.name}": se mantienen tus ${pl.channels.length} canales guardados.`);
  }
}

async function savePublicCatalogItem(pubId) {
  const item = PUBLIC_M3U_CATALOG.find((x) => x.id === pubId);
  if (!item) return;
  showToast(`Descargando ${item.name}...`);
  try {
    const channels = await fetchM3uFromUrl(item.url, item.name, item.fallbackUrl || '');
    await addAndPersistPlaylist({
      id: item.id,
      name: item.name,
      type: 'url',
      url: item.url,
      fallbackUrl: item.fallbackUrl || '',
      channels,
    });
    closeAddPlaylistModal();
    switchView('live');
  } catch (err) {
    showToast(`Error al descargar ${item.name}: ${err.message}`);
  }
}

// ---- MIS LISTAS VIEW ----
function renderPlaylistsView() {
  const savedGrid = document.getElementById('savedPlaylistsGrid');
  if (!state.playlists.length) {
    savedGrid.innerHTML = '<div class="empty-state">Aún no tienes listas guardadas. Agrega una arriba o elige una de las listas públicas abajo.</div>';
  } else {
    savedGrid.innerHTML = state.playlists
      .map((pl) => {
        const isActive = pl.id === state.activePlaylistId;
        const typeLabel = pl.type === 'xtream' ? 'Xtream' : pl.type === 'file' ? 'Archivo .m3u' : pl.type === 'text' ? 'Texto M3U' : 'URL M3U';
        return `
          <article class="playlist-card ${isActive ? 'active-pl' : ''}">
            <div class="pl-head">
              <div>
                <div class="pl-title">${escapeHtml(pl.name)}</div>
                <div class="pl-meta">${pl.channels?.length || 0} canales · ${typeLabel} · ${formatDate(pl.updatedAt)}</div>
              </div>
              <span class="pl-badge saved">✓ Guardada</span>
            </div>
            <div class="pl-actions">
              <button type="button" class="btn btn-primary" data-pl-open="${escapeAttr(pl.id)}">▶ Ver canales</button>
              ${pl.url || pl.type === 'xtream' ? `<button type="button" class="btn btn-soft" data-pl-refresh="${escapeAttr(pl.id)}">↻ Actualizar</button>` : ''}
              <button type="button" class="btn btn-soft" data-pl-export="${escapeAttr(pl.id)}">⬇ .m3u</button>
              <button type="button" class="btn btn-danger" data-pl-del="${escapeAttr(pl.id)}">🗑 Quitar</button>
            </div>
          </article>
        `;
      })
      .join('');

    savedGrid.querySelectorAll('[data-pl-open]').forEach((b) => {
      b.addEventListener('click', async () => {
        state.activePlaylistId = b.dataset.plOpen;
        state.chTab = 'all';
        await setMeta('activePlaylistId', state.activePlaylistId);
        renderPlaylistSwitcher();
        syncSubtabs();
        renderChannelGroups();
        renderChannels();
        switchView('live');
      });
    });
    savedGrid.querySelectorAll('[data-pl-refresh]').forEach((b) => {
      b.addEventListener('click', () => refreshPlaylistById(b.dataset.plRefresh));
    });
    savedGrid.querySelectorAll('[data-pl-export]').forEach((b) => {
      b.addEventListener('click', () => {
        const pl = state.playlists.find((x) => x.id === b.dataset.plExport);
        if (!pl) return;
        const slug = pl.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'nexoratv';
        downloadFile(`${slug}.m3u`, serializeM3U(pl.channels), 'audio/x-mpegurl');
        showToast(`Descargado ${slug}.m3u`);
      });
    });
    savedGrid.querySelectorAll('[data-pl-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        await deletePlaylist(b.dataset.plDel);
        await reloadPlaylistsFromDb();
        showToast('Lista eliminada de este dispositivo.');
      });
    });
  }

  // Public catalog cards
  const savedIds = new Set(state.playlists.map((p) => p.id));
  const pubHtml = PUBLIC_M3U_CATALOG.map((item) => {
    const has = savedIds.has(item.id);
    return `
      <article class="playlist-card">
        <div class="pl-head">
          <div>
            <div class="pl-title">${escapeHtml(item.name)}</div>
            <div class="pl-meta">${escapeHtml(item.desc)}</div>
          </div>
          ${has ? '<span class="pl-badge saved">✓ Guardada</span>' : '<span class="pl-badge">Pública</span>'}
        </div>
        <div class="pl-actions">
          <button type="button" class="btn ${has ? 'btn-soft' : 'btn-save'}" data-save-pub="${escapeAttr(item.id)}">${has ? '↻ Actualizar y Guardar' : '💾 Guardar en Mis Listas'}</button>
        </div>
      </article>
    `;
  }).join('');

  document.getElementById('publicPlaylistsGrid').innerHTML = pubHtml;
  document.getElementById('modalPublicList').innerHTML = pubHtml;
  document.querySelectorAll('[data-save-pub]').forEach((b) => {
    b.addEventListener('click', () => savePublicCatalogItem(b.dataset.savePub));
  });
}

// ---- ADD PLAYLIST MODAL ----
function openAddPlaylistModal(tab = 'url') {
  renderPlaylistsView();
  document.getElementById('addPlaylistModal').classList.remove('hidden');
  switchAddTab(tab);
}
function closeAddPlaylistModal() {
  document.getElementById('addPlaylistModal').classList.add('hidden');
}
function switchAddTab(tab) {
  document.querySelectorAll('[data-addtab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.addtab === tab);
  });
  document.querySelectorAll('.add-tab-panel').forEach((p) => {
    p.classList.toggle('hidden', p.dataset.panel !== tab);
  });
}

// ---- VOD SECTIONS (Xtream VOD + Internet Archive + Poster Pro) ----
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
    let xtItems = [];
    if (!append && kind === 'movies') {
      const xtPl = state.playlists.find((p) => p.type === 'xtream' && p.xtream);
      if (xtPl) {
        xtItems = await fetchXtreamVod({ ...xtPl.xtream, ua: state.settings.ua }).catch(() => []);
      }
    }
    const archItems = await fetchArchiveCollection(kind, state[pageKey], 24);
    const merged = append ? [...state[kind], ...archItems] : [...xtItems, ...archItems];
    state[kind] = merged;
    renderVodGrid(kind, merged);
  } catch (err) {
    if (!append) grid.innerHTML = `<div class="empty-state">No se pudo cargar el catálogo: ${escapeHtml(err.message)}</div>`;
  }
}

function renderVodGrid(kind, items) {
  const grid = document.getElementById(kind + 'Grid');
  const q = state.search.trim().toLowerCase();
  const list = q ? items.filter((x) => x.title.toLowerCase().includes(q) || (x.year || '').includes(q)) : items;

  if (!list.length) {
    grid.innerHTML = '<div class="empty-state">Sin resultados aquí. Pulsa Enter en el buscador para buscar en Internet Archive.</div>';
    return;
  }

  grid.innerHTML = list
    .map((item) => {
      const enhanced = getEnhancedPosterUrl(item);
      return `
        <button type="button" class="media-card" data-vod-id="${escapeAttr(item.id)}">
          <div class="poster-box">
            <div class="poster-fallback" aria-hidden="true">
              <span class="poster-fallback-icon">🎬</span>
              <span class="poster-fallback-title">${escapeHtml(item.title)}</span>
            </div>
            ${enhanced ? `<img src="${escapeAttr(enhanced)}" alt="${escapeAttr(item.title)}" loading="lazy" onerror="if(this.dataset.tried!=='1'&&this.src!=='${escapeAttr(item.poster || '')}'){this.dataset.tried='1';this.src='${escapeAttr(item.poster || '')}';}else{this.style.display='none';}" />` : ''}
            ${item.year ? `<span class="poster-year">${escapeHtml(item.year)}</span>` : ''}
            <div class="poster-play"><span>▶</span></div>
          </div>
          <div class="media-body">
            <div class="media-title">${escapeHtml(item.title)}</div>
            <div class="media-meta">${escapeHtml(item.originName || (item.kind === 'series' ? 'Serie · Capítulos' : 'Dominio público'))}</div>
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

  destroyLivePlayer(document.getElementById('liveVideo'));
  modal.classList.remove('hidden');
  document.getElementById('vodBadge').textContent = item.originName || (item.kind === 'series' ? 'Serie' : 'Película');
  document.getElementById('vodTitle').textContent = item.title;
  document.getElementById('vodDesc').textContent = item.overview || '';
  loading.classList.remove('hidden');
  loading.textContent = 'Preparando video...';
  epsWrap.classList.add('hidden');
  updateVodFavBtn();

  try {
    let resolved;
    if (item.directUrl) {
      resolved = { url: item.directUrl, subtitles: [], episodes: [], activeEpisode: 'main' };
    } else {
      resolved = await resolveArchiveItem(item.id, episodeName);
    }
    loading.classList.add('hidden');

    const pKey = `${item.id}|${resolved.activeEpisode || 'main'}`;
    const resumeAt = Number(state.progressMap[pKey] || 0);
    playVodVideo(video, { url: resolved.url, subtitles: resolved.subtitles || [], resumeAt });

    video.ontimeupdate = () => {
      if (video.currentTime > 8) {
        state.progressMap[pKey] = Math.floor(video.currentTime);
        setMeta('progressMap', state.progressMap);
      }
    };

    if (resolved.episodes && resolved.episodes.length) {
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
  const video = document.getElementById('vodVideo');
  video.pause();
  video.removeAttribute('src');
  video.load();
  document.getElementById('vodModal').classList.add('hidden');
}

function updateVodFavBtn() {
  const item = state.currentVod;
  const isFav = item && state.favMedia.some((x) => x.id === item.id);
  document.getElementById('vodFavBtn').textContent = isFav ? '♥ Guardada' : '♡ Favorito';
}

async function toggleFavVod() {
  const item = state.currentVod;
  if (!item) return;
  const exists = state.favMedia.some((x) => x.id === item.id);
  state.favMedia = exists
    ? state.favMedia.filter((x) => x.id !== item.id)
    : [item, ...state.favMedia].slice(0, 60);
  await setMeta('favMedia', state.favMedia);
  updateVodFavBtn();
  showToast(exists ? 'Quitada de Favoritos.' : `💾 ${item.title} guardada en Favoritos.`);
}

// ---- FAVORITES VIEW ----
function renderFavoritesView() {
  const renderChCards = (el, arr, emptyTxt) => {
    if (!arr.length) {
      el.innerHTML = `<div class="empty-state">${emptyTxt}</div>`;
      return;
    }
    el.innerHTML = arr
      .map((ch, i) => `
        <div class="playlist-card">
          <div class="pl-head">
            <div>
              <div class="pl-title">${escapeHtml(ch.name)}</div>
              <div class="pl-meta">${escapeHtml(ch.group || 'General')} · ${escapeHtml(ch.source || 'IPTV')}</div>
            </div>
            <button type="button" class="btn btn-primary" data-play-idx="${i}">▶ Ver</button>
          </div>
        </div>
      `)
      .join('');
    el.querySelectorAll('[data-play-idx]').forEach((b) => {
      b.addEventListener('click', () => {
        const ch = arr[Number(b.dataset.playIdx)];
        switchView('live');
        selectChannel(ch);
      });
    });
  };

  renderChCards(document.getElementById('favChannelsGrid'), state.favorites, 'No tienes canales favoritos todavía.');
  renderChCards(document.getElementById('recentChannelsGrid'), state.recents, 'Aún no has reproducido canales.');

  const mGrid = document.getElementById('favMediaGrid');
  if (!state.favMedia.length) {
    mGrid.innerHTML = '<div class="empty-state">Guarda películas o series con ♡ Favorito para encontrarlas rápido aquí.</div>';
  } else {
    mGrid.innerHTML = state.favMedia
      .map((item) => `
        <button type="button" class="media-card" data-fav-vod="${escapeAttr(item.id)}">
          <div class="poster-box">
            <div class="poster-fallback" aria-hidden="true">
              <span class="poster-fallback-icon">🎬</span>
              <span class="poster-fallback-title">${escapeHtml(item.title)}</span>
            </div>
            <img src="${escapeAttr(getEnhancedPosterUrl(item))}" alt="${escapeAttr(item.title)}" loading="lazy" onerror="this.style.display='none'" />
            <div class="poster-play"><span>▶</span></div>
          </div>
          <div class="media-body">
            <div class="media-title">${escapeHtml(item.title)}</div>
            <div class="media-meta">${escapeHtml(item.year || 'Guardada')}</div>
          </div>
        </button>
      `)
      .join('');
    mGrid.querySelectorAll('[data-fav-vod]').forEach((b) => {
      b.addEventListener('click', () => {
        const item = state.favMedia.find((x) => x.id === b.dataset.favVod);
        if (item) openVodModal(item);
      });
    });
  }
}

// ---- COMMAND PALETTE (Ctrl+K) ----
function openPalette() {
  const modal = document.getElementById('paletteModal');
  const input = document.getElementById('paletteInput');
  modal.classList.remove('hidden');
  input.value = '';
  renderPaletteResults('');
  setTimeout(() => input.focus(), 20);
}
function closePalette() {
  document.getElementById('paletteModal').classList.add('hidden');
}
function renderPaletteResults(query) {
  const q = query.trim().toLowerCase();
  const hits = [];
  for (const pl of state.playlists) {
    for (const ch of pl.channels || []) {
      if (!q || (ch.name || '').toLowerCase().includes(q) || (ch.group || '').toLowerCase().includes(q)) {
        hits.push({ ch, pl });
        if (hits.length >= 25) break;
      }
    }
    if (hits.length >= 25) break;
  }

  const wrap = document.getElementById('paletteResults');
  if (!hits.length) {
    wrap.innerHTML = '<div class="empty-state">No hay canales guardados que coincidan.</div>';
    return;
  }
  wrap.innerHTML = hits
    .map((h, i) => `
      <button type="button" class="palette-item" data-pal-i="${i}">
        <div>
          <div style="font-weight:700;font-size:.88rem">${escapeHtml(h.ch.name)}</div>
          <div class="muted" style="font-size:.75rem">${escapeHtml(h.ch.group || 'General')} · ${escapeHtml(h.pl.name)}</div>
        </div>
        <span class="pl-badge">▶ Ver</span>
      </button>
    `)
    .join('');

  wrap.querySelectorAll('[data-pal-i]').forEach((b) => {
    b.addEventListener('click', async () => {
      const hit = hits[Number(b.dataset.palI)];
      closePalette();
      state.activePlaylistId = hit.pl.id;
      await setMeta('activePlaylistId', state.activePlaylistId);
      renderPlaylistSwitcher();
      switchView('live');
      selectChannel(hit.ch);
    });
  });
}

// ---- SETTINGS VIEW ----
function hydrateSettingsForm() {
  const pp = getPosterProConfig();
  document.getElementById('setUaInput').value = state.settings.ua || '';
  document.getElementById('setProxyMode').value = state.settings.proxyMode || 'auto';
  document.getElementById('setPosterService').value = pp.service || 'openposterdb';
  document.getElementById('setPosterKey').value = pp.key || 't0-free-rpdb';
}

function syncSubtabs() {
  document.querySelectorAll('[data-chtab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.chtab === state.chTab);
  });
}

async function handleExportBackup() {
  const backup = await exportFullBackup();
  downloadFile(`nexoratv-respaldo-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup, null, 2), 'application/json');
  showToast(`💾 Respaldo exportado (${backup.playlists.length} listas).`);
}

// ---- INIT ----
async function init() {
  startClock();

  // Restaurar estado persistido desde IndexedDB
  const [savedSettings, favs, recents, favMedia, progressMap, savedActiveId] = await Promise.all([
    getMeta('settings', null),
    getMeta('favorites', []),
    getMeta('recents', []),
    getMeta('favMedia', []),
    getMeta('progressMap', {}),
    getMeta('activePlaylistId', null),
  ]);

  if (savedSettings) state.settings = { ...state.settings, ...savedSettings };
  state.favorites = Array.isArray(favs) ? favs : [];
  state.recents = Array.isArray(recents) ? recents : [];
  state.favMedia = Array.isArray(favMedia) ? favMedia : [];
  state.progressMap = progressMap && typeof progressMap === 'object' ? progressMap : {};
  state.activePlaylistId = savedActiveId;

  applyAppearance();

  // Cargar listas guardadas en IndexedDB; si es la primera vez, guardar Chile TV Abierta automáticamente
  state.playlists = await getAllPlaylists();
  if (!state.playlists.length) {
    const chile = PUBLIC_M3U_CATALOG[0];
    document.getElementById('channelCountText').textContent = 'Descargando y guardando Chile TV...';
    try {
      const channels = await fetchM3uFromUrl(chile.url, chile.name, chile.fallbackUrl);
      const saved = await savePlaylist({
        id: chile.id,
        name: chile.name,
        type: 'url',
        url: chile.url,
        fallbackUrl: chile.fallbackUrl,
        channels,
      });
      state.playlists = [saved];
      state.activePlaylistId = saved.id;
      await setMeta('activePlaylistId', saved.id);
    } catch (_) {}
  } else if (!state.playlists.some((p) => p.id === state.activePlaylistId)) {
    state.activePlaylistId = state.playlists[0].id;
  }

  renderPlaylistSwitcher();
  renderChannelGroups();
  renderChannels();

  // Sidebar nav
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.getElementById('brandHomeBtn').addEventListener('click', () => switchView('live'));
  document.getElementById('goPlaylistsFromOverlayBtn').addEventListener('click', () => switchView('playlists'));

  // Theme & dark/light toggle
  document.querySelectorAll('[data-theme-pick]').forEach((b) => {
    b.addEventListener('click', async () => {
      state.settings.theme = b.dataset.themePick;
      applyAppearance();
      await persistSettings();
    });
  });
  document.getElementById('modeToggleBtn').addEventListener('click', async () => {
    state.settings.mode = state.settings.mode === 'light' ? 'dark' : 'light';
    applyAppearance();
    await persistSettings();
  });

  // Active playlist switcher & explicit SAVE button
  document.getElementById('activePlaylistSelect').addEventListener('change', async (e) => {
    state.activePlaylistId = e.target.value;
    state.selectedGroup = 'Todos';
    await setMeta('activePlaylistId', state.activePlaylistId);
    renderChannelGroups();
    renderChannels();
  });

  document.getElementById('saveCurrentPlaylistBtn').addEventListener('click', async () => {
    const pl = getActivePlaylist();
    if (!pl) return openAddPlaylistModal('url');
    await savePlaylist(pl);
    await reloadPlaylistsFromDb(pl.id);
    const btn = document.getElementById('saveCurrentPlaylistBtn');
    const old = btn.textContent;
    btn.textContent = '✓ Guardado';
    setTimeout(() => { btn.textContent = old; }, 1800);
    showToast(`💾 "${pl.name}" guardada permanentemente (${pl.channels.length} canales).`);
  });

  // Channel subtabs (Todos / Grupos / Favoritos / Recientes)
  document.querySelectorAll('[data-chtab]').forEach((b) => {
    b.addEventListener('click', () => {
      state.chTab = b.dataset.chtab;
      state.selectedGroup = 'Todos';
      syncSubtabs();
      renderChannelGroups();
      renderChannels();
    });
  });

  document.getElementById('refreshActivePlaylistBtn').addEventListener('click', () => {
    const pl = getActivePlaylist();
    if (pl) refreshPlaylistById(pl.id);
  });

  // Live player controls
  document.getElementById('playFirstChannelBtn').addEventListener('click', () => {
    if (state.visibleChannels.length) selectChannel(state.visibleChannels[0]);
  });
  document.getElementById('prevChannelBtn').addEventListener('click', () => zapChannel(-1));
  document.getElementById('nextChannelBtn').addEventListener('click', () => zapChannel(1));
  document.getElementById('favChannelBtn').addEventListener('click', toggleFavChannel);
  document.getElementById('proxyToggleBtn').addEventListener('click', async () => {
    state.settings.proxyMode = state.settings.proxyMode === 'always' ? 'auto' : 'always';
    applyAppearance();
    await persistSettings();
    if (state.currentChannel) selectChannel(state.currentChannel);
  });
  document.getElementById('fullscreenLiveBtn').addEventListener('click', () => {
    const box = document.getElementById('livePlayerBox');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else box.requestFullscreen && box.requestFullscreen().catch(() => {});
  });

  // Add Playlist modal triggers & tabs
  ['openAddPlaylistTopBtn', 'openAddPlaylistSideBtn', 'openAddPlaylistViewBtn'].forEach((id) => {
    document.getElementById(id).addEventListener('click', () => openAddPlaylistModal('url'));
  });
  document.getElementById('closeAddPlaylistBtn').addEventListener('click', closeAddPlaylistModal);
  document.getElementById('addPlaylistModal').addEventListener('click', (e) => {
    if (e.target.id === 'addPlaylistModal') closeAddPlaylistModal();
  });
  document.querySelectorAll('[data-addtab]').forEach((b) => {
    b.addEventListener('click', () => switchAddTab(b.dataset.addtab));
  });

  document.getElementById('fillM3uClBtn').addEventListener('click', () => {
    document.getElementById('addUrlName').value = 'Chile m3u.cl';
    document.getElementById('addUrlHref').value = 'https://www.m3u.cl/lista/CL.m3u';
  });

  // Add by URL
  document.getElementById('addUrlForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('addUrlName').value.trim();
    const url = document.getElementById('addUrlHref').value.trim();
    showToast(`Descargando "${name}"...`);
    try {
      const channels = await fetchM3uFromUrl(url, name);
      await addAndPersistPlaylist({ name, type: 'url', url, channels });
      e.target.reset();
      closeAddPlaylistModal();
      switchView('live');
    } catch (err) {
      showToast(`No se pudo cargar: ${err.message}`);
    }
  });

  // Add by File
  document.getElementById('addFileInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    state.pickedFileText = await file.text();
    state.pickedFileName = file.name.replace(/\.(m3u8?|txt)$/i, '');
    document.getElementById('addFilePickedName').textContent = `Archivo listo: ${file.name}`;
    if (!document.getElementById('addFileName').value.trim()) {
      document.getElementById('addFileName').value = state.pickedFileName;
    }
  });
  document.getElementById('addFileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.pickedFileText) return showToast('Elige primero un archivo .m3u o .m3u8.');
    const name = document.getElementById('addFileName').value.trim() || state.pickedFileName || 'Mi archivo M3U';
    const channels = parseM3U(state.pickedFileText, name);
    if (!channels.length) return showToast('No se encontraron canales válidos en el archivo.');
    await addAndPersistPlaylist({ name, type: 'file', channels });
    state.pickedFileText = null;
    document.getElementById('addFilePickedName').textContent = 'Ningún archivo seleccionado';
    e.target.reset();
    closeAddPlaylistModal();
    switchView('live');
  });

  // Add by Text (#EXTM3U or 1 URL per line)
  document.getElementById('addTextForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('addTextName').value.trim();
    const raw = document.getElementById('addTextRaw').value.trim();
    let channels = parseM3U(raw, name);
    if (!channels.length) {
      // Permitir pegar URLs sueltas (una por línea)
      const urls = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^https?:\/\//i.test(l));
      channels = urls.map((u, i) => ({
        id: `raw-${i + 1}`,
        name: `${name} ${i + 1}`,
        group: 'General',
        logo: '',
        source: name,
        url: u,
        uid: `${name}|${u}`,
      }));
    }
    if (!channels.length) return showToast('Pega una lista #EXTM3U o al menos una URL http(s).');
    await addAndPersistPlaylist({ name, type: 'text', channels });
    e.target.reset();
    closeAddPlaylistModal();
    switchView('live');
  });

  // Add by Xtream Codes
  document.getElementById('addXtreamForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('xtName').value.trim();
    const server = document.getElementById('xtServer').value.trim();
    const username = document.getElementById('xtUser').value.trim();
    const password = document.getElementById('xtPass').value.trim();
    showToast(`Conectando con ${name}...`);
    try {
      const pl = await fetchXtreamLivePlaylist({ name, server, username, password, ua: state.settings.ua });
      await addAndPersistPlaylist(pl);
      e.target.reset();
      closeAddPlaylistModal();
      switchView('live');
    } catch (err) {
      showToast(err.message || 'No se pudo conectar con Xtream.');
    }
  });

  // Add Single Channel modal
  const chModal = document.getElementById('addChannelModal');
  document.getElementById('addSingleChannelBtn').addEventListener('click', () => chModal.classList.remove('hidden'));
  document.getElementById('closeAddChannelBtn').addEventListener('click', () => chModal.classList.add('hidden'));
  document.getElementById('addChannelForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('newChName').value.trim();
    const group = document.getElementById('newChGroup').value.trim() || 'General';
    const url = document.getElementById('newChUrl').value.trim();
    const logo = document.getElementById('newChLogo').value.trim();
    const pl = getActivePlaylist() || { name: 'Mis Canales', type: 'text', channels: [] };
    const newCh = { id: 'ch_' + Date.now(), name, group, url, logo, source: pl.name, uid: `${name}|${url}` };
    const updated = { ...pl, channels: [newCh, ...(pl.channels || [])] };
    await addAndPersistPlaylist(updated);
    e.target.reset();
    chModal.classList.add('hidden');
  });

  // Save Favorites as permanent playlist
  document.getElementById('saveFavoritesAsPlaylistBtn').addEventListener('click', async () => {
    if (!state.favorites.length) return showToast('Marca primero algunos canales como Favorito.');
    await addAndPersistPlaylist({
      id: 'pl_favorites',
      name: '⭐ Mis Canales Favoritos',
      type: 'favorites',
      channels: [...state.favorites],
    });
    switchView('playlists');
  });

  // Backup Export / Import
  document.getElementById('exportBackupBtn').addEventListener('click', handleExportBackup);
  document.getElementById('exportBackupSettingsBtn').addEventListener('click', handleExportBackup);
  document.getElementById('importBackupInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const json = JSON.parse(await file.text());
      const count = await importFullBackup(json);
      state.favorites = await getMeta('favorites', []);
      state.recents = await getMeta('recents', []);
      state.favMedia = await getMeta('favMedia', []);
      await reloadPlaylistsFromDb();
      showToast(`✓ Respaldo importado (${count} listas guardadas).`);
    } catch (err) {
      showToast(err.message || 'No se pudo importar el respaldo.');
    }
    e.target.value = '';
  });

  // VOD controls
  document.getElementById('moviesLoadMore').addEventListener('click', () => loadVodSection('movies', true));
  document.getElementById('seriesLoadMore').addEventListener('click', () => loadVodSection('series', true));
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
  document.getElementById('closeVodBtn').addEventListener('click', closeVodModal);
  document.getElementById('vodFavBtn').addEventListener('click', toggleFavVod);
  document.getElementById('vodModal').addEventListener('click', (e) => {
    if (e.target.id === 'vodModal') closeVodModal();
  });

  // Settings form
  document.getElementById('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.settings.ua = document.getElementById('setUaInput').value.trim();
    state.settings.proxyMode = document.getElementById('setProxyMode').value;
    savePosterProConfig({
      service: document.getElementById('setPosterService').value,
      key: document.getElementById('setPosterKey').value,
    });
    await persistSettings();
    applyAppearance();
    syncPosterBtn();
    showToast('💾 Ajustes guardados.');
  });
  document.getElementById('clearRecentsBtn').addEventListener('click', async () => {
    state.recents = [];
    await setMeta('recents', []);
    if (state.chTab === 'recents') renderChannels();
    showToast('Historial de recientes limpiado.');
  });

  // Global search
  const searchInput = document.getElementById('globalSearch');
  const clearBtn = document.getElementById('clearSearchBtn');
  searchInput.addEventListener('input', () => {
    state.search = searchInput.value;
    clearBtn.classList.toggle('hidden', !state.search);
    if (state.view === 'live') renderChannels();
    else if (state.view === 'movies') renderVodGrid('movies', state.movies);
    else if (state.view === 'series') renderVodGrid('series', state.series);
  });
  searchInput.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' && (state.view === 'movies' || state.view === 'series')) {
      const q = state.search.trim();
      if (!q) return;
      const grid = document.getElementById(state.view + 'Grid');
      grid.innerHTML = `<div class="empty-state">Buscando "${escapeHtml(q)}"...</div>`;
      try {
        const found = await searchArchive(q);
        renderVodGrid(state.view, found);
      } catch (_) {
        showToast('Error al buscar películas.');
      }
    }
  });
  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    state.search = '';
    clearBtn.classList.add('hidden');
    if (state.view === 'live') renderChannels();
    else if (state.view === 'movies') renderVodGrid('movies', state.movies);
    else if (state.view === 'series') renderVodGrid('series', state.series);
  });

  // Command Palette (Ctrl+K)
  document.getElementById('openPaletteBtn').addEventListener('click', openPalette);
  document.getElementById('closePaletteBtn').addEventListener('click', closePalette);
  document.getElementById('paletteModal').addEventListener('click', (e) => {
    if (e.target.id === 'paletteModal') closePalette();
  });
  document.getElementById('paletteInput').addEventListener('input', (e) => renderPaletteResults(e.target.value));

  // Keyboard / TV Remote Shortcuts
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openPalette();
      return;
    }
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'Escape') {
      closeVodModal();
      closeAddPlaylistModal();
      closePalette();
      chModal.classList.add('hidden');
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
}

init();
