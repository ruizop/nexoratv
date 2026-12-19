// Controlador principal de nexoratv — Diseño Cinema Moderno + Filtros Compactos + Listas Activables con Confirmación + IndexedDB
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
} from './m3u.js';
import { fetchXtreamLivePlaylist, fetchXtreamVod } from './xtream.js';
import { fetchArchiveCollection, searchArchive, resolveArchiveItem } from './archive.js';
import { getEnhancedPosterUrl, getPosterProConfig, savePosterProConfig } from './poster-pro.js';
import { playLiveStream, destroyLivePlayer, playVodVideo } from './player.js';

const THEME_KEY = 'nexoratv_theme_v1';

const state = {
  view: 'live',
  search: '',
  // Persisted lists map: id -> { id, name, active, type, url, fallbackUrl, region, xtream, channels, updatedAt }
  savedLists: new Map(),
  // Live TV compact filters
  sourceFilter: 'all', // 'all' | 'favs' | listId
  categoryFilter: 'Todas',
  onlyFavs: false,
  onlyHd: false,
  sortAz: false,
  filteredChannels: [],
  currentChannel: null,
  forceProxy: false,
  // Lists tab region filter
  listRegionFilter: 'Todas',
  // VOD
  movies: [],
  moviesPage: 1,
  moviesSort: 'default',
  series: [],
  seriesPage: 1,
  seriesSort: 'default',
  kids: [],
  kidsPage: 1,
  // Favorites & progress
  favChannels: [],
  favMedia: [],
  progressMap: {},
  currentVod: null,
  // Confirmation modal pending action
  pendingConfirmAction: null,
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

function applyTheme(name) {
  document.documentElement.setAttribute('data-theme', name);
  try { localStorage.setItem(THEME_KEY, name); } catch (_) {}
  document.querySelectorAll('[data-theme-pick]').forEach((b) => {
    b.classList.toggle('active', b.dataset.themePick === name);
  });
}

// ---- Confirmation Modal (for activating / deactivating every list) ----
function openConfirmModal({ badge = 'Confirmación', title, body, confirmText = '✓ Confirmar', isDeactivate = false, onConfirm }) {
  state.pendingConfirmAction = onConfirm;
  document.getElementById('confirmBadge').textContent = badge;
  document.getElementById('confirmTitle').textContent = title;
  document.getElementById('confirmBody').textContent = body;
  const btn = document.getElementById('acceptConfirmBtn');
  btn.textContent = confirmText;
  btn.className = isDeactivate ? 'btn btn-primary' : 'btn btn-save';
  document.getElementById('confirmModal').classList.remove('hidden');
}

function closeConfirmModal() {
  state.pendingConfirmAction = null;
  document.getElementById('confirmModal').classList.add('hidden');
}

// ---- Active Lists & Combined Channel Pool ----
function getActiveLists() {
  return [...state.savedLists.values()].filter((l) => l.active);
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

function updateActiveListsBadge() {
  const activeCount = getActiveLists().length;
  document.getElementById('activeListsNavBadge').textContent = String(activeCount);
  const sum = document.getElementById('listsSummaryText');
  if (sum) {
    const totalCh = getAllActiveChannels().length;
    sum.textContent = `${activeCount} lista${activeCount === 1 ? '' : 's'} activa${activeCount === 1 ? '' : 's'} · ${totalCh} canales guardados`;
  }
}

// ---- Compact Space-Saving Live Filters ----
function renderLiveFilterControls() {
  const activeLists = getActiveLists();
  const allChannels = getAllActiveChannels();

  // 1. Source selector (Todas activas / each active list / Favoritos)
  const srcSel = document.getElementById('liveSourceSelect');
  if (state.sourceFilter !== 'all' && state.sourceFilter !== 'favs' && !activeLists.some((l) => l.id === state.sourceFilter)) {
    state.sourceFilter = 'all';
  }
  const srcOptions = [
    `<option value="all" ${state.sourceFilter === 'all' ? 'selected' : ''}>Todas (${allChannels.length})</option>`,
    ...activeLists.map(
      (l) => `<option value="${escapeAttr(l.id)}" ${state.sourceFilter === l.id ? 'selected' : ''}>${escapeHtml(l.name)} (${(l.channels || []).length})</option>`
    ),
    `<option value="favs" ${state.sourceFilter === 'favs' ? 'selected' : ''}>♥ Favoritos (${state.favChannels.length})</option>`,
  ];
  srcSel.innerHTML = srcOptions.join('');

  // 2. Category selector (computed from currently selected source, sorted by count)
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

  const catSel = document.getElementById('liveCategorySelect');
  catSel.innerHTML = [
    `<option value="Todas" ${state.categoryFilter === 'Todas' ? 'selected' : ''}>Todas cat. (${basePool.length})</option>`,
    ...sortedCats.map(
      ([cat, n]) => `<option value="${escapeAttr(cat)}" ${state.categoryFilter === cat ? 'selected' : ''}>${escapeHtml(cat)} (${n})</option>`
    ),
  ].join('');

  // 3. Drawer quick category chips (top 8)
  const quickWrap = document.getElementById('drawerQuickCats');
  quickWrap.innerHTML = ['Todas', ...sortedCats.slice(0, 8).map((x) => x[0])]
    .map(
      (cat) => `<button type="button" class="mini-chip ${state.categoryFilter === cat ? 'active' : ''}" data-qcat="${escapeAttr(cat)}">${escapeHtml(cat)}</button>`
    )
    .join('');

  quickWrap.querySelectorAll('[data-qcat]').forEach((b) => {
    b.addEventListener('click', () => {
      state.categoryFilter = b.dataset.qcat;
      renderLiveFilterControls();
      renderChannels();
    });
  });

  // Sync quick filter chip active states
  document.getElementById('chipOnlyFavs').classList.toggle('active', state.onlyFavs);
  document.getElementById('chipOnlyHd').classList.toggle('active', state.onlyHd);
  document.getElementById('chipSortAz').classList.toggle('active', state.sortAz);
  const anyActive = state.onlyFavs || state.onlyHd || state.sortAz || state.categoryFilter !== 'Todas';
  document.getElementById('toggleFilterDrawerBtn').classList.toggle('active', anyActive);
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
    if (state.onlyFavs && !favUrls.has(ch.url)) return false;
    if (state.onlyHd && !ch.hd && !/\b(1080p|720p|4k|hd)\b/i.test(ch.rawName || ch.name || '')) return false;
    if (!q) return true;
    return (ch.name || '').toLowerCase().includes(q) || (ch.group || '').toLowerCase().includes(q) || (ch.source || '').toLowerCase().includes(q);
  });

  if (state.sortAz) {
    list = [...list].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'es'));
  }

  state.filteredChannels = list;
  document.getElementById('channelCountText').textContent = `${list.length} canales disponibles`;

  const listEl = document.getElementById('channelList');
  if (!list.length) {
    listEl.innerHTML =
      getActiveLists().length === 0
        ? '<div class="empty-state">No hay listas activas. Ve a <strong>Listas</strong> para activar Chile u otros países.</div>'
        : '<div class="empty-state">No hay canales con estos filtros. Prueba limpiar filtros o activar más listas.</div>';
    return;
  }

  listEl.innerHTML = list
    .slice(0, 400)
    .map((ch, idx) => {
      const isPlaying = state.currentChannel && state.currentChannel.url === ch.url;
      const initials = (ch.name || 'TV').slice(0, 2).toUpperCase();
      return `
        <button type="button" class="channel-row ${isPlaying ? 'playing' : ''}" data-ch-idx="${idx}" role="option" aria-selected="${isPlaying}">
          <span class="ch-num">${idx + 1}</span>
          <span class="ch-logo">${ch.logo ? `<img src="${escapeAttr(ch.logo)}" alt="" loading="lazy" onerror="this.remove()">` : escapeHtml(initials)}</span>
          <span class="ch-info">
            <div class="ch-name">${escapeHtml(ch.name)}</div>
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
  document.getElementById('liveOverlaySub').textContent = `${ch.group || 'General'} · ${ch.source || 'TV en Vivo'}`;
  document.getElementById('playFirstChannelBtn').classList.add('hidden');

  titleEl.textContent = ch.name;
  metaEl.textContent = `${ch.group || 'General'} · Conectando señal...`;
  dot.classList.remove('on');
  updateFavChannelBtn();

  playLiveStream(video, ch.url, {
    forceProxy: state.forceProxy,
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
  if (!state.filteredChannels.length) return;
  const idx = state.currentChannel
    ? state.filteredChannels.findIndex((c) => c.url === state.currentChannel.url)
    : -1;
  const next = idx === -1 ? 0 : (idx + delta + state.filteredChannels.length) % state.filteredChannels.length;
  selectChannel(state.filteredChannels[next]);
}

function updateFavChannelBtn() {
  const ch = state.currentChannel;
  const isFav = ch && state.favChannels.some((x) => x.url === ch.url);
  document.getElementById('favChannelBtn').textContent = isFav ? '♥ En Mi Lista' : '♡ Favorito';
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
  showToast(exists ? 'Canal quitado de Mi Lista.' : `💾 ${ch.name} guardado en Mi Lista.`);
}

// ---- LIST ACTIVATION / DEACTIVATION WITH CONFIRMATION + INDEXEDDB PERSISTENCE ----
async function persistAllState(explicitFeedback = false) {
  for (const list of state.savedLists.values()) {
    await savePlaylist(list);
  }
  await setMeta('favorites', state.favChannels);
  await setMeta('favMedia', state.favMedia);
  await setMeta('progressMap', state.progressMap);
  if (explicitFeedback) {
    const active = getActiveLists().length;
    const total = getAllActiveChannels().length;
    const topBtn = document.getElementById('saveStateTopBtn');
    const old = topBtn.textContent;
    topBtn.textContent = '✓ Guardado';
    setTimeout(() => { topBtn.textContent = old; }, 1800);
    showToast(`💾 Guardado permanente: ${active} lista${active === 1 ? '' : 's'} activa${active === 1 ? '' : 's'} (${total} canales).`);
  }
}

async function activateList(def) {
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

  const record = {
    ...(existing || {}),
    id: def.id,
    name: def.name,
    region: def.region || existing?.region || 'Personalizada',
    desc: def.desc || existing?.desc || '',
    type: def.type || existing?.type || 'url',
    url: def.url || existing?.url || '',
    fallbackUrl: def.fallbackUrl || existing?.fallbackUrl || '',
    xtream: def.xtream || existing?.xtream || null,
    active: true,
    channels,
    updatedAt: Date.now(),
  };

  await savePlaylist(record);
  state.savedLists.set(record.id, record);
  updateActiveListsBadge();
  renderLiveFilterControls();
  renderChannels();
  renderSourcesView();
  showToast(`✓ ${record.name} activada y guardada (${channels.length} canales).`);
}

async function deactivateList(id) {
  const existing = state.savedLists.get(id);
  if (!existing) return;
  const updated = { ...existing, active: false, updatedAt: Date.now() };
  await savePlaylist(updated);
  state.savedLists.set(id, updated);
  updateActiveListsBadge();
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
    return showToast(`✓ ${existing.name} ya está guardada localmente (${existing.channels.length} canales).`);
  }

  showToast(`Actualizando ${existing.name}...`);
  try {
    let fresh = [];
    if (existing.type === 'xtream' && existing.xtream) {
      const res = await fetchXtreamLivePlaylist({ name: existing.name, ...existing.xtream, ua: getOwnServerConfig().ua });
      fresh = res.channels;
    } else {
      fresh = await fetchM3uFromUrl(existing.url, existing.name, existing.id, existing.fallbackUrl || '');
    }
    if (!fresh.length) throw new Error('Sin canales devueltos');
    const updated = { ...existing, channels: fresh, updatedAt: Date.now() };
    await savePlaylist(updated);
    state.savedLists.set(id, updated);
    updateActiveListsBadge();
    renderLiveFilterControls();
    renderChannels();
    renderSourcesView();
    showToast(`✓ ${existing.name} actualizada y guardada (${fresh.length} canales).`);
  } catch (_) {
    // Nunca borra tus canales guardados si falla la actualización
    showToast(`No se pudo actualizar ${existing.name}: se mantienen tus ${(existing.channels || []).length} canales guardados.`);
  }
}

function requestToggleList(def) {
  const existing = state.savedLists.get(def.id);
  const currentlyActive = Boolean(existing?.active);

  if (currentlyActive) {
    openConfirmModal({
      badge: 'Desactivar lista',
      title: `¿Desactivar ${def.name}?`,
      body: 'Sus canales dejarán de aparecer en TV en Vivo. Podrás volver a activarla cuando quieras sin perder tus otras listas.',
      confirmText: 'Sí, desactivar',
      isDeactivate: true,
      onConfirm: () => deactivateList(def.id),
    });
  } else {
    openConfirmModal({
      badge: 'Activar lista',
      title: `¿Activar ${def.name}?`,
      body: `${def.desc || 'Lista IPTV'} Al confirmar, sus canales se descargarán, se guardarán en tu dispositivo y aparecerán en TV en Vivo.`,
      confirmText: '✓ Sí, activar y guardar',
      isDeactivate: false,
      onConfirm: () => activateList(def),
    });
  }
}

// ---- SOURCES / LISTS VIEW ----
function renderSourcesView() {
  updateActiveListsBadge();

  // Region filter pills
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

  // Curated lists grid
  const q = state.search.trim().toLowerCase();
  const visible = CURATED_M3U_LISTS.filter((def) => {
    const saved = state.savedLists.get(def.id);
    const active = Boolean(saved?.active);
    if (state.listRegionFilter === 'Activas' && !active) return false;
    if (state.listRegionFilter !== 'Todas' && state.listRegionFilter !== 'Activas' && def.region !== state.listRegionFilter) return false;
    if (!q) return true;
    return (def.name + ' ' + def.desc + ' ' + def.region).toLowerCase().includes(q);
  });

  const grid = document.getElementById('curatedListsGrid');
  if (!visible.length) {
    grid.innerHTML = '<div class="empty-state">No hay listas en esta categoría.</div>';
  } else {
    grid.innerHTML = visible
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
                    <span class="status-pill ${active ? '' : 'off'}">${active ? `Activa · ${count}` : 'Desactivada'}</span>
                  </div>
                  <div class="plugin-addr">${escapeHtml(def.region)}</div>
                </div>
                <button type="button" class="btn ${active ? 'btn-soft' : 'btn-save'}" data-toggle-curated="${escapeAttr(def.id)}">
                  ${active ? 'Desactivar' : 'Activar'}
                </button>
              </div>
              <p class="plugin-desc" style="margin-top:8px">${escapeHtml(def.desc)}</p>
            </div>
            <div class="plugin-foot">
              <span class="tag">${active ? '✓ Guardada en dispositivo' : 'Requiere confirmación'}</span>
              <div style="display:flex;gap:8px">
                ${active ? `<button type="button" class="link-btn" data-refresh-list="${escapeAttr(def.id)}">↻ Actualizar</button>` : ''}
                ${count ? `<button type="button" class="link-btn" data-export-list="${escapeAttr(def.id)}">⬇ .m3u</button>` : ''}
              </div>
            </div>
          </div>
        `;
      })
      .join('');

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
        if (!pl) return;
        downloadFile(`${pl.id}.m3u`, serializeM3U(pl.channels), 'audio/x-mpegurl');
      });
    });
  }

  // Custom saved lists (user M3U / File / Xtream)
  const curatedIds = new Set(CURATED_M3U_LISTS.map((c) => c.id));
  const customLists = [...state.savedLists.values()].filter((l) => !curatedIds.has(l.id));
  const cWrap = document.getElementById('customListsWrap');
  if (!customLists.length) {
    cWrap.innerHTML = '<p class="muted">Aún no agregas listas personalizadas. Usa los botones de arriba para agregar una URL, archivo .m3u o Xtream.</p>';
  } else {
    cWrap.innerHTML = customLists
      .map((l) => `
        <div class="saved-item">
          <span><strong>${escapeHtml(l.name)}</strong> · ${(l.channels || []).length} canales · ${l.active ? 'Activa' : 'Inactiva'}</span>
          <div style="display:flex;gap:8px">
            <button type="button" class="link-btn" data-toggle-custom="${escapeAttr(l.id)}">${l.active ? 'Desactivar' : 'Activar'}</button>
            <button type="button" class="link-btn" data-del-custom="${escapeAttr(l.id)}">Borrar</button>
          </div>
        </div>
      `)
      .join('');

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
          body: 'Esta lista personalizada se borrará permanentemente de este dispositivo.',
          confirmText: 'Sí, eliminar',
          isDeactivate: true,
          onConfirm: async () => {
            await deletePlaylist(item.id);
            state.savedLists.delete(item.id);
            updateActiveListsBadge();
            renderLiveFilterControls();
            renderChannels();
            renderSourcesView();
            showToast(`"${item.name}" eliminada.`);
          },
        });
      });
    });
  }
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
    let xtItems = [];
    if (!append && kind === 'movies') {
      const xtPl = getActiveLists().find((l) => l.type === 'xtream' && l.xtream);
      if (xtPl) {
        xtItems = await fetchXtreamVod({ ...xtPl.xtream, ua: getOwnServerConfig().ua }).catch(() => []);
      }
    }
    const items = await fetchArchiveCollection(kind, state[pageKey], 24);
    state[kind] = append ? [...state[kind], ...items] : [...xtItems, ...items];
    renderVodGrid(kind, state[kind]);
  } catch (err) {
    if (!append) grid.innerHTML = `<div class="empty-state">No se pudo cargar el catálogo: ${escapeHtml(err.message)}</div>`;
  }
}

function renderVodGrid(kind, items) {
  const grid = document.getElementById(kind + 'Grid');
  const q = state.search.trim().toLowerCase();
  let list = q ? items.filter((x) => x.title.toLowerCase().includes(q) || (x.year || '').includes(q)) : [...items];

  const sortMode = kind === 'movies' ? state.moviesSort : kind === 'series' ? state.seriesSort : 'default';
  if (sortMode === 'newest') list.sort((a, b) => Number(b.year || 0) - Number(a.year || 0));
  else if (sortMode === 'az') list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'es'));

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
  document.getElementById('vodBadge').textContent = item.originName || (item.kind === 'series' ? 'Serie' : item.kind === 'kids' ? 'Animación' : 'Película');
  document.getElementById('vodTitle').textContent = item.title;
  document.getElementById('vodDesc').textContent = item.overview || '';
  loading.classList.remove('hidden');
  loading.textContent = 'Buscando mejor calidad de video...';
  epsWrap.classList.add('hidden');
  updateVodFavBtn();

  try {
    const resolved = item.directUrl
      ? { url: item.directUrl, subtitles: [], episodes: [], activeEpisode: 'main' }
      : await resolveArchiveItem(item.id, episodeName);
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
  document.getElementById('vodFavBtn').textContent = isFav ? '♥ En Mi Lista' : '♡ Mi Lista';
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
  if (!state.favChannels.length) {
    chGrid.innerHTML = '<div class="empty-state">Todavía no marcas canales favoritos en TV en Vivo.</div>';
  } else {
    chGrid.innerHTML = state.favChannels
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
      .join('');
    chGrid.querySelectorAll('[data-play-fav-ch]').forEach((b) => {
      b.addEventListener('click', () => {
        const ch = state.favChannels[Number(b.dataset.playFavCh)];
        switchView('live');
        selectChannel(ch);
      });
    });
  }

  const mGrid = document.getElementById('favMediaGrid');
  if (!state.favMedia.length) {
    mGrid.innerHTML = '<div class="empty-state">Guarda películas o series con ♡ Mi Lista para verlas aquí.</div>';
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
            <div class="media-meta">${escapeHtml(item.year || 'Guardado')}</div>
          </div>
        </button>
      `)
      .join('');
    mGrid.querySelectorAll('[data-fav-vod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = state.favMedia.find((x) => x.id === btn.dataset.favVod);
        if (item) openVodModal(item);
      });
    });
  }
}

// ---- VIEW NAVIGATION ----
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
  if (view === 'sources') renderSourcesView();
}

// ---- INIT ----
async function init() {
  startClock();

  // Restore theme
  const savedTheme = (() => { try { return localStorage.getItem(THEME_KEY); } catch (_) { return null; } })();
  if (savedTheme) applyTheme(savedTheme);
  document.querySelectorAll('[data-theme-pick]').forEach((b) => {
    b.addEventListener('click', () => applyTheme(b.dataset.themePick));
  });

  // Restore saved lists & favorites from IndexedDB
  const [storedPlaylists, favs, favMedia, progressMap] = await Promise.all([
    getAllPlaylists(),
    getMeta('favorites', []),
    getMeta('favMedia', []),
    getMeta('progressMap', {}),
  ]);

  state.favChannels = Array.isArray(favs) ? favs : [];
  state.favMedia = Array.isArray(favMedia) ? favMedia : [];
  state.progressMap = progressMap && typeof progressMap === 'object' ? progressMap : {};

  for (const pl of storedPlaylists) {
    if (!pl || !pl.id) continue;
    // Limpiar entradas legacy pub_* de la prueba anterior para evitar duplicados con Chile
    if (String(pl.id).startsWith('pub_')) {
      deletePlaylist(pl.id).catch(() => {});
      continue;
    }
    state.savedLists.set(pl.id, { ...pl, active: pl.active !== false });
  }

  // Asegurar que Chile esté activada por defecto en primera carga (y solo Chile!)
  const chileDef = CURATED_M3U_LISTS[0];
  if (!state.savedLists.has(chileDef.id)) {
    document.getElementById('channelCountText').textContent = 'Cargando y guardando Chile TV...';
    try {
      const channels = await fetchM3uFromUrl(chileDef.url, chileDef.name, chileDef.id, chileDef.fallbackUrl);
      const record = { ...chileDef, type: 'url', active: true, channels, updatedAt: Date.now() };
      await savePlaylist(record);
      state.savedLists.set(record.id, record);
    } catch (_) {}
  }

  updateActiveListsBadge();
  renderLiveFilterControls();
  renderChannels();

  // Navigation
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.getElementById('brandHomeBtn').addEventListener('click', () => switchView('live'));
  document.getElementById('goActivateMoreBtn').addEventListener('click', () => switchView('sources'));

  // Explicit Save buttons
  document.getElementById('saveStateTopBtn').addEventListener('click', () => persistAllState(true));
  document.getElementById('saveListsBtn').addEventListener('click', () => persistAllState(true));

  // Compact Live TV Filters
  document.getElementById('liveSourceSelect').addEventListener('change', (e) => {
    state.sourceFilter = e.target.value;
    state.categoryFilter = 'Todas';
    renderLiveFilterControls();
    renderChannels();
  });
  document.getElementById('liveCategorySelect').addEventListener('change', (e) => {
    state.categoryFilter = e.target.value;
    renderLiveFilterControls();
    renderChannels();
  });
  document.getElementById('toggleFilterDrawerBtn').addEventListener('click', () => {
    const drawer = document.getElementById('filterDrawer');
    const open = drawer.classList.toggle('hidden');
    document.getElementById('toggleFilterDrawerBtn').setAttribute('aria-expanded', String(!open));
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
    state.onlyFavs = false;
    state.onlyHd = false;
    state.sortAz = false;
    renderLiveFilterControls();
    renderChannels();
  });

  document.getElementById('refreshChannelsBtn').addEventListener('click', async () => {
    const active = getActiveLists();
    for (const l of active) {
      await refreshListSafe(l.id);
    }
  });

  // Player controls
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

  // Confirmation modal actions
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

  // Add Custom M3U / Xtream modal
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
    let channels = [];
    try {
      if (raw) {
        channels = parseM3U(raw, name, id);
      } else {
        showToast(`Descargando "${name}"...`);
        channels = await fetchM3uFromUrl(url, name, id);
      }
      if (!channels.length) return showToast('No se encontraron canales válidos.');
      const rec = { id, name, region: 'Personalizada', type: raw ? 'text' : 'url', url, active: true, channels, updatedAt: Date.now() };
      await savePlaylist(rec);
      state.savedLists.set(id, rec);
      updateActiveListsBadge();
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
      updateActiveListsBadge();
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

  // File .m3u upload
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
    updateActiveListsBadge();
    renderLiveFilterControls();
    renderChannels();
    renderSourcesView();
    showToast(`💾 Archivo "${file.name}" guardado (${channels.length} canales).`);
    e.target.value = '';
  });

  // Own Server & Poster Pro settings
  const ownCfg = getOwnServerConfig();
  const ppCfg = getPosterProConfig();
  document.getElementById('ownServerUrl').value = ownCfg.server || '';
  document.getElementById('ownServerUa').value = ownCfg.ua || '';
  document.getElementById('posterProServerSelect').value = ppCfg.service || 'openposterdb';
  document.getElementById('posterProKeyInput').value = ppCfg.key || 't0-free-rpdb';

  document.getElementById('ownServerForm').addEventListener('submit', (e) => {
    e.preventDefault();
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
      updateActiveListsBadge();
      renderLiveFilterControls();
      renderChannels();
      renderFavorites();
      showToast('✓ Respaldo importado y guardado.');
    } catch (err) {
      showToast(err.message || 'Archivo de respaldo inválido.');
    }
    e.target.value = '';
  });

  // VOD controls
  document.getElementById('moviesSortSelect').addEventListener('change', (e) => {
    state.moviesSort = e.target.value;
    renderVodGrid('movies', state.movies);
  });
  document.getElementById('seriesSortSelect').addEventListener('change', (e) => {
    state.seriesSort = e.target.value;
    renderVodGrid('series', state.series);
  });
  document.getElementById('moviesLoadMore').addEventListener('click', () => loadVodSection('movies', true));
  document.getElementById('seriesLoadMore').addEventListener('click', () => loadVodSection('series', true));
  document.getElementById('kidsLoadMore').addEventListener('click', () => loadVodSection('kids', true));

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

  // Global search
  const searchInput = document.getElementById('globalSearch');
  const clearBtn = document.getElementById('clearSearchBtn');
  searchInput.addEventListener('input', () => {
    state.search = searchInput.value;
    clearBtn.classList.toggle('hidden', !state.search);
    if (state.view === 'live') renderChannels();
    else if (state.view === 'movies') renderVodGrid('movies', state.movies);
    else if (state.view === 'series') renderVodGrid('series', state.series);
    else if (state.view === 'kids') renderVodGrid('kids', state.kids);
    else if (state.view === 'sources') renderSourcesView();
  });
  searchInput.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' && (state.view === 'movies' || state.view === 'series' || state.view === 'kids')) {
      const q = state.search.trim();
      if (!q) return;
      const grid = document.getElementById(state.view + 'Grid');
      grid.innerHTML = `<div class="empty-state">Buscando "${escapeHtml(q)}"...</div>`;
      try {
        const found = await searchArchive(q);
        renderVodGrid(state.view, found);
      } catch (_) {
        showToast('Error al buscar.');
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
    else if (state.view === 'kids') renderVodGrid('kids', state.kids);
    else if (state.view === 'sources') renderSourcesView();
  });

  // Keyboard / TV Remote shortcuts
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
      closeVodModal();
      closeConfirmModal();
      qModal.classList.add('hidden');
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
