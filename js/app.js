// Controlador principal de nexoratv — UX simple estilo MagisTV/XuperTV + Protocolo real de plugins
import { PluginRuntime } from './plugin-runtime.js';
import { getEnhancedPosterUrl, getPosterProConfig, savePosterProConfig } from './poster-pro.js';
import {
  getCustomM3uLists,
  saveCustomM3uList,
  deleteCustomM3uList,
  getOwnServerConfig,
  saveOwnServerConfig,
} from './m3u.js';
import { fetchPluginsDirectory, CATEGORY_LABELS } from './plugins.js';
import { playLiveStream, destroyLivePlayer, playVodVideo } from './player.js';

const FAV_CHANNELS_KEY = 'nexoratv_fav_channels_v1';
const FAV_MEDIA_KEY = 'nexoratv_fav_media_v1';
const PROGRESS_KEY = 'nexoratv_progress_v1';
const THEME_KEY = 'nexoratv_theme_v1';

const runtime = new PluginRuntime({
  onEvent() {
    if (!document.getElementById('protocolModal').classList.contains('hidden')) {
      renderProtocolLogs();
    }
  },
});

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
  currentVod: null,
  pendingConsent: null,
  editingPluginId: null,
  streamUnsub: null,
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
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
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
  if (view === 'sources') {
    renderInstalledPlugins();
    if (!state.plugins.length) loadPlugins();
  }
}

// ---- LIVE TV (conectado al protocolo own-server + plugins externos) ----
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
    if (preset === 'plugins') {
      state.channels = await runtime.collectExternalChannels();
    } else {
      const collected = [];
      let page = 1;
      let hasMore = true;
      while (hasMore && page <= 5) {
        const res = await runtime.broker.hostCall('own-server', 'live', 'channels', { preset, page, limit: 80 });
        if (Array.isArray(res?.channels)) collected.push(...res.channels);
        hasMore = Boolean(res?.hasMore);
        page++;
      }
      state.channels = collected;
    }
  } catch (err) {
    state.channels = [];
    if (err && err.code === 'provider_missing') {
      showToast('El proveedor "Tu Servidor y M3U" está apagado. Enciéndelo en Listas.');
    }
  }

  renderChannelGroups();
  renderChannels();

  if (!state.channels.length && preset === 'custom') {
    listEl.innerHTML = '<div class="empty-state">Aún no tienes listas M3U propias. Pulsa <strong>+ Lista M3U</strong> arriba para agregar una en 1 clic.</div>';
  } else if (!state.channels.length && preset === 'plugins') {
    listEl.innerHTML = '<div class="empty-state">Instala un plugin de TV en vivo desde <strong>Listas</strong> (por ejemplo <code>efraynns-stack/Kinoiptv</code>) y sus canales aparecerán aquí automáticamente.</div>';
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

async function selectChannel(ch) {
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

  let streamUrl = ch.url;
  if (!streamUrl && ch.pluginId && ch.ref) {
    try {
      const resolved = await runtime.resolvePlayback({ pluginId: ch.pluginId, ref: ch.ref });
      streamUrl = resolved.url;
    } catch (err) {
      document.getElementById('liveOverlayTitle').textContent = ch.name;
      document.getElementById('liveOverlaySub').textContent = err.message || 'No se pudo resolver este canal.';
      metaEl.textContent = 'Error al resolver canal del plugin';
      return;
    }
  }

  playLiveStream(video, streamUrl, {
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
    async onError(msg) {
      // Rescate automático vía role: "resolver" antes de rendirse
      try {
        const rescue = await runtime.broker.callResolverRole(null, { url: streamUrl });
        if (rescue?.streams?.length && rescue.streams[0].url !== streamUrl) {
          playLiveStream(video, rescue.streams[0].url, {
            forceProxy: true,
            onStatus(s) {
              if (s === 'ready') {
                overlay.classList.add('hidden');
                dot.classList.add('on');
                metaEl.textContent = `${ch.group} · Rescatado por resolutor`;
              }
            },
            onError() {
              dot.classList.remove('on');
              overlay.classList.remove('hidden');
              document.getElementById('liveOverlayTitle').textContent = ch.name;
              document.getElementById('liveOverlaySub').textContent = msg;
              metaEl.textContent = 'Señal no disponible — prueba el siguiente canal';
            },
          });
          return;
        }
      } catch (_) {}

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

// ---- VOD SECTIONS (vía ProtocolBroker -> internet-archive + poster-pro) ----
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
    const res = await runtime.broker.hostCall('internet-archive', 'catalog', 'list', {
      kind,
      page: state[pageKey],
      rows: 24,
    });
    const items = Array.isArray(res?.items) ? res.items : [];
    state[kind] = append ? [...state[kind], ...items] : items;
    renderVodGrid(kind, state[kind]);
  } catch (err) {
    const msg =
      err?.code === 'provider_missing'
        ? 'Internet Archive está apagado. Enciéndelo en Listas y Plugins.'
        : `No se pudo cargar el catálogo: ${err.message}`;
    if (!append) grid.innerHTML = `<div class="empty-state">${escapeHtml(msg)}</div>`;
  }
}

function renderVodGrid(kind, items) {
  const grid = document.getElementById(kind + 'Grid');
  const q = state.search.toLowerCase();
  const list = q ? items.filter((x) => x.title.toLowerCase().includes(q) || (x.year || '').includes(q)) : items;

  if (!list.length) {
    grid.innerHTML = '<div class="empty-state">Sin resultados aquí. Pulsa Enter en el buscador para buscar en todos tus plugins activos.</div>';
    return;
  }

  grid.innerHTML = list
    .map((item) => {
      const enhanced = getEnhancedPosterUrl(item);
      const subtitle = item.originName ? item.originName : item.kind === 'series' ? 'Serie · Capítulos' : 'Dominio público';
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
            <div class="media-meta">${escapeHtml(subtitle)}</div>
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
  loading.textContent = 'Resolviendo mejor calidad de video...';
  epsWrap.classList.add('hidden');
  updateVodFavBtn();

  try {
    const resolved = await runtime.resolvePlayback({
      pluginId: item.originPluginId || 'internet-archive',
      ref: item.ref || item.id,
      episode: episodeName,
    });
    loading.classList.add('hidden');

    const progressKey = `${item.id}|${resolved.activeEpisode || 'main'}`;
    const resumeAt = Number(progressMap[progressKey] || 0);
    playVodVideo(video, { url: resolved.url, subtitles: resolved.subtitles || [], resumeAt });

    video.ontimeupdate = () => {
      if (video.currentTime > 8) {
        progressMap[progressKey] = Math.floor(video.currentTime);
        writeJson(PROGRESS_KEY, progressMap);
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
        const item = favMedia.find((x) => x.id === btn.dataset.favVod);
        if (item) openVodModal(item);
      });
    });
  }
}

// ---- INSTALLED PLUGINS + CONSENT SHEET + DYNAMIC SETTINGS ----
function renderInstalledPlugins() {
  const grid = document.getElementById('installedPluginsGrid');
  const installed = runtime.broker.listPlugins();

  grid.innerHTML = installed
    .map((rec) => {
      const doors = Object.keys(rec.provides || {});
      const hasSettings = Array.isArray(rec.manifest.settings) && rec.manifest.settings.length > 0;
      const statusBadge = !rec.enabled
        ? '<span class="status-pill off">Apagado</span>'
        : rec.needsSetup
        ? '<span class="status-pill warn">Falta configurar</span>'
        : rec.loadError
        ? '<span class="status-pill warn">Solo metadatos</span>'
        : '<span class="status-pill">Activo</span>';

      return `
        <div class="plugin-card ${rec.enabled ? 'active' : ''}">
          <div>
            <div class="plugin-top">
              <div>
                <div class="plugin-name">${escapeHtml(rec.manifest.name)} ${statusBadge}</div>
                <div class="plugin-addr">${escapeHtml(rec.repo)} · v${escapeHtml(rec.manifest.version || '1.0')}</div>
              </div>
              <button type="button" class="btn ${rec.enabled ? 'btn-soft' : 'btn-primary'}" data-power-plg="${escapeAttr(rec.manifest.id)}">${rec.enabled ? 'Apagar' : 'Encender'}</button>
            </div>
            <p class="plugin-desc" style="margin-top:8px">${escapeHtml(rec.manifest.description || '')}</p>
          </div>
          <div class="plugin-foot">
            <div class="tag-list">
              ${doors.length ? doors.map((d) => `<span class="tag">puerta: ${escapeHtml(d)}</span>`).join('') : '<span class="tag">sin puertas</span>'}
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              ${hasSettings ? `<button type="button" class="link-btn" data-cfg-plg="${escapeAttr(rec.manifest.id)}">Configurar</button>` : ''}
              ${!rec.builtin ? `<button type="button" class="link-btn" data-uninst-plg="${escapeAttr(rec.manifest.id)}">Quitar</button>` : ''}
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-power-plg]').forEach((b) => {
    b.addEventListener('click', () => {
      const next = runtime.togglePlugin(b.dataset.powerPlg);
      renderInstalledPlugins();
      showToast(next ? 'Plugin encendido.' : 'Plugin apagado.');
    });
  });
  grid.querySelectorAll('[data-cfg-plg]').forEach((b) => {
    b.addEventListener('click', () => openPluginSettings(b.dataset.cfgPlg));
  });
  grid.querySelectorAll('[data-uninst-plg]').forEach((b) => {
    b.addEventListener('click', () => {
      runtime.uninstallPlugin(b.dataset.uninstPlg);
      renderInstalledPlugins();
      renderPlugins();
      showToast('Plugin desinstalado.');
    });
  });
}

async function openConsentForRepo(repo) {
  const modal = document.getElementById('consentModal');
  const titleEl = document.getElementById('consentTitle');
  const bodyEl = document.getElementById('consentBody');
  const confirmBtn = document.getElementById('confirmConsentBtn');

  titleEl.textContent = `Analizando ${repo}...`;
  bodyEl.innerHTML = '<p class="muted">Leyendo kino-plugin.json y validando puertas del protocolo...</p>';
  confirmBtn.disabled = true;
  modal.classList.remove('hidden');

  try {
    const info = await runtime.inspectRemoteRepo(repo);
    state.pendingConsent = info;
    const { manifest, validation, provides, consumes } = info;
    titleEl.textContent = `${manifest.name} (v${manifest.version || '1.0'})`;

    const hosts = Array.isArray(manifest.hosts) ? manifest.hosts : [];
    const hostsText =
      manifest.fetchHosts === 'any'
        ? 'Cualquier dirección HTTPS pública (fetchHosts: "any")'
        : hosts.length
        ? hosts.join(', ')
        : 'Ningún sitio propio (hosts: [])';

    const doorEntries = Object.entries(provides);
    const consumesEntries = Object.entries(consumes);
    const installedMap = runtime.broker.getInstalledMap();
    const missingRecs = (manifest.recommends || []).filter((r) => !installedMap[r]);

    bodyEl.innerHTML = `
      <p class="muted">${escapeHtml(manifest.description || 'Sin descripción.')}</p>
      <div class="consent-box">
        <strong>Repositorio y validación</strong>
        <code>${escapeHtml(info.repo)}</code> · API v${escapeHtml(manifest.apiVersion || 1)} · ${validation.ok ? '<span class="status-pill">✓ Manifiesto válido</span>' : '<span class="status-pill warn">✗ Manifiesto con errores</span>'}
      </div>
      <div class="consent-box">
        <strong>Sitios a los que se conecta (hosts)</strong>
        <div>${escapeHtml(hostsText)}</div>
      </div>
      ${doorEntries.length ? `
        <div class="consent-box">
          <strong>Puertas que ofrece (provides)</strong>
          ${doorEntries.map(([d, def]) => `<div><code>${escapeHtml(d)}</code>${def.summary ? ` — ${escapeHtml(def.summary)}` : ''}</div>`).join('')}
        </div>` : ''}
      ${consumesEntries.length ? `
        <div class="consent-box">
          <strong>Datos de otros plugins que usa (consumes)</strong>
          ${consumesEntries.map(([a, spec]) => `<div><code>${escapeHtml(a)}</code> → ${escapeHtml(spec.role ? 'Resolutor instalado' : spec.repo || spec.author)}</div>`).join('')}
        </div>` : ''}
      ${missingRecs.length ? `
        <div class="consent-box">
          <strong>Plugins recomendados que faltan (puerta de instalación)</strong>
          <div>${missingRecs.map((r) => `<code>${escapeHtml(r)}</code>`).join(', ')}</div>
        </div>` : ''}
      ${validation.warnings.length ? `<div class="consent-warn">Avisos: ${escapeHtml(validation.warnings.join(' · '))}</div>` : ''}
      ${!validation.ok ? `<div class="consent-warn">Errores de manifiesto: ${escapeHtml(validation.errors.join(' · '))}</div>` : ''}
    `;

    confirmBtn.disabled = !validation.ok;
    confirmBtn.textContent = installedMap[info.repo] ? 'Reinstalar / Actualizar' : 'Aprobar e Instalar';
  } catch (err) {
    state.pendingConsent = null;
    titleEl.textContent = 'No se pudo inspeccionar';
    bodyEl.innerHTML = `<p class="consent-warn">${escapeHtml(err.message)}</p>`;
    confirmBtn.disabled = true;
  }
}

function openPluginSettings(pluginId) {
  const rec = runtime.broker.plugins.get(pluginId);
  if (!rec) return;
  state.editingPluginId = pluginId;
  const modal = document.getElementById('pluginSettingsModal');
  const form = document.getElementById('pluginSettingsForm');
  document.getElementById('pluginSettingsTitle').textContent = rec.manifest.name;

  const cfg = runtime.getPluginConfig(pluginId);
  const fields = (rec.manifest.settings || []).filter((s) => !['section', 'status', 'action', 'list'].includes(s.type));

  if (!fields.length) {
    form.innerHTML = '<p class="muted">Este plugin no requiere ajustes adicionales.</p>';
  } else {
    form.innerHTML =
      fields
        .map((s) => {
          const val = cfg[s.key] ?? s.default ?? '';
          if (s.type === 'toggle') {
            return `<label style="display:flex;align-items:center;gap:8px;font-size:.88rem"><input type="checkbox" name="${escapeAttr(s.key)}" ${val ? 'checked' : ''} style="width:auto" /> ${escapeHtml(s.label || s.key)}</label>`;
          }
          if (s.type === 'select' && Array.isArray(s.options)) {
            return `
              <label style="display:flex;flex-direction:column;gap:4px;font-size:.84rem">
                <span class="muted">${escapeHtml(s.label || s.key)}</span>
                <select name="${escapeAttr(s.key)}">
                  ${s.options.map((o) => `<option value="${escapeAttr(o.value)}" ${String(val) === String(o.value) ? 'selected' : ''}>${escapeHtml(o.label || o.value)}</option>`).join('')}
                </select>
              </label>
            `;
          }
          const inputType = s.type === 'password' ? 'password' : s.type === 'url' ? 'url' : 'text';
          return `
            <label style="display:flex;flex-direction:column;gap:4px;font-size:.84rem">
              <span class="muted">${escapeHtml(s.label || s.key)}${s.required ? ' *' : ''}</span>
              <input type="${inputType}" name="${escapeAttr(s.key)}" value="${escapeAttr(val)}" placeholder="${escapeAttr(s.hint || '')}" ${s.required ? 'required' : ''} />
            </label>
          `;
        })
        .join('') +
      '<button type="submit" class="btn btn-primary">Guardar configuración</button>';
  }
  modal.classList.remove('hidden');
}

// ---- PROTOCOL INSPECTOR MODAL ----
function openProtocolModal() {
  const modal = document.getElementById('protocolModal');
  const doorsList = document.getElementById('protocolDoorsList');
  const select = document.getElementById('protoDoorSelect');

  const options = [];
  const cards = [];
  for (const rec of runtime.broker.listPlugins()) {
    for (const [doorName, door] of Object.entries(rec.provides || {})) {
      const calls = Object.keys(door.calls || {});
      const streams = Object.keys(door.streams || {});
      cards.push(`
        <div class="plugin-card ${rec.enabled ? 'active' : ''}">
          <div>
            <div class="plugin-name">${escapeHtml(rec.manifest.name)} · <code>${escapeHtml(doorName)}</code></div>
            <p class="plugin-desc" style="margin-top:6px">${escapeHtml(door.summary || 'Puerta del protocolo')}</p>
          </div>
          <div class="tag-list">
            ${calls.map((c) => `<span class="tag">call: ${escapeHtml(c)}</span>`).join('')}
            ${streams.map((s) => `<span class="tag">stream: ${escapeHtml(s)}</span>`).join('')}
          </div>
        </div>
      `);
      for (const c of calls) {
        options.push(`<option value="${escapeAttr(`${rec.manifest.id}|${doorName}|${c}`)}">${escapeHtml(rec.manifest.id)} → ${escapeHtml(doorName)}.${escapeHtml(c)}</option>`);
      }
    }
  }

  doorsList.innerHTML = cards.join('');
  select.innerHTML = options.join('');
  renderProtocolLogs();
  modal.classList.remove('hidden');
}

function renderProtocolLogs() {
  const wrap = document.getElementById('protoLogList');
  if (!runtime.broker.eventLog.length) {
    wrap.innerHTML = '<div class="proto-log-row">Sin llamadas registradas todavía.</div>';
    return;
  }
  wrap.innerHTML = runtime.broker.eventLog
    .slice(0, 14)
    .map((e) => `<div class="proto-log-row">[${e.at.slice(11, 19)}] ${escapeHtml(e.kind)} · ${escapeHtml(e.provider || '')} ${escapeHtml(e.door || e.msg || '')} ${e.count ? `(${e.count} ítems)` : ''}</div>`)
    .join('');
}

// ---- SAVED M3U & COMMUNITY DIRECTORY ----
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
    ? `${res.total} plugins en el directorio · Pulsa Instalar para revisar permisos y conectarlo`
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
  const installedMap = runtime.broker.getInstalledMap();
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
      const isInstalled = Boolean(installedMap[p.address]);
      const tags = (p.categories || []).slice(0, 3).map((c) => `<span class="tag">${CATEGORY_LABELS[c] || c}</span>`).join('');
      return `
        <div class="plugin-card ${isInstalled ? 'active' : ''}">
          <div>
            <div class="plugin-top">
              <div>
                <div class="plugin-name">${escapeHtml(p.name)}</div>
                <div class="plugin-addr">${escapeHtml(p.address)}</div>
              </div>
              <button type="button" class="btn ${isInstalled ? 'btn-soft' : 'btn-primary'}" data-install-dir="${escapeAttr(p.address)}">${isInstalled ? 'Instalado ✓' : 'Instalar'}</button>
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

  grid.querySelectorAll('[data-install-dir]').forEach((btn) => {
    btn.addEventListener('click', () => openConsentForRepo(btn.dataset.installDir));
  });
}

// ---- Global Search (Internet Archive + todos los plugins instalados en paralelo) ----
async function handleGlobalSearchSubmit() {
  const q = state.search.trim();
  if (!q) return;
  if (state.view === 'movies' || state.view === 'series' || state.view === 'kids') {
    const grid = document.getElementById(state.view + 'Grid');
    grid.innerHTML = `<div class="empty-state">Buscando "${escapeHtml(q)}" en Internet Archive y plugins instalados...</div>`;
    try {
      const [archRes, extItems] = await Promise.all([
        runtime.broker.hostCall('internet-archive', 'catalog', 'search', { q, rows: 20 }).catch(() => ({ items: [] })),
        runtime.searchExternalPlugins(q),
      ]);
      const combined = [...extItems, ...(archRes.items || [])];
      renderVodGrid(state.view, combined);
    } catch (_) {
      showToast('Error al buscar en los plugins.');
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
async function init() {
  startClock();
  await runtime.restoreInstalledPlugins();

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
    const next = { ...cfg, service: cfg.service === 'off' ? 'openposterdb' : 'off' };
    runtime.setPluginConfig('poster-pro', next);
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

  // Install by repo form
  document.getElementById('installByRepoForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const repo = document.getElementById('installRepoInput').value.trim();
    if (repo) openConsentForRepo(repo);
  });

  // Consent Modal actions
  const closeConsent = () => document.getElementById('consentModal').classList.add('hidden');
  document.getElementById('closeConsentBtn').addEventListener('click', closeConsent);
  document.getElementById('cancelConsentBtn').addEventListener('click', closeConsent);
  document.getElementById('confirmConsentBtn').addEventListener('click', async () => {
    if (!state.pendingConsent) return;
    const btn = document.getElementById('confirmConsentBtn');
    btn.disabled = true;
    btn.textContent = 'Instalando...';
    try {
      const rec = await runtime.installRemoteRepo(state.pendingConsent.repo);
      closeConsent();
      document.getElementById('installRepoInput').value = '';
      renderInstalledPlugins();
      renderPlugins();
      showToast(`${rec.manifest.name} instalado y conectado al protocolo.`);
      if (rec.needsSetup) openPluginSettings(rec.manifest.id);
    } catch (err) {
      showToast(err.message || 'Error al instalar plugin.');
      btn.disabled = false;
      btn.textContent = 'Aprobar e Instalar';
    }
  });

  // Dynamic Plugin Settings Modal
  const closePlgSettings = () => document.getElementById('pluginSettingsModal').classList.add('hidden');
  document.getElementById('closePluginSettingsBtn').addEventListener('click', closePlgSettings);
  document.getElementById('pluginSettingsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!state.editingPluginId) return;
    const rec = runtime.broker.plugins.get(state.editingPluginId);
    const data = {};
    for (const s of rec?.manifest?.settings || []) {
      const input = e.target.elements[s.key];
      if (!input) continue;
      data[s.key] = s.type === 'toggle' ? Boolean(input.checked) : input.value;
    }
    runtime.setPluginConfig(state.editingPluginId, data);
    closePlgSettings();
    renderInstalledPlugins();
    syncPosterBtn();
    showToast('Ajustes del plugin guardados.');
  });

  // Protocol Inspector Modal
  const closeProto = () => document.getElementById('protocolModal').classList.add('hidden');
  document.getElementById('openProtocolBtn').addEventListener('click', openProtocolModal);
  document.getElementById('closeProtocolBtn').addEventListener('click', closeProto);
  document.getElementById('protoRunBtn').addEventListener('click', async () => {
    const val = document.getElementById('protoDoorSelect').value;
    const out = document.getElementById('protoOutput');
    if (!val) return;
    const [pluginId, door, callName] = val.split('|');
    let arg = {};
    try {
      const rawArg = document.getElementById('protoArgInput').value.trim();
      if (rawArg) arg = JSON.parse(rawArg);
    } catch (_) {
      out.textContent = 'Error: el argumento debe ser JSON válido.';
      return;
    }
    out.textContent = `Ejecutando ${pluginId} → ${door}.${callName}...`;
    try {
      const res = await runtime.broker.hostCall(pluginId, door, callName, arg);
      out.textContent = JSON.stringify(res, null, 2).slice(0, 4000);
      renderProtocolLogs();
    } catch (err) {
      out.textContent = `✗ [${err.code || 'error'}] ${err.message}`;
    }
  });

  document.getElementById('protoStreamToggleBtn').addEventListener('click', () => {
    const btn = document.getElementById('protoStreamToggleBtn');
    if (state.streamUnsub) {
      state.streamUnsub();
      state.streamUnsub = null;
      btn.textContent = 'Flujo Destacados: OFF';
      showToast('Suscripción de flujo detenida.');
      return;
    }
    btn.textContent = 'Flujo Destacados: ON';
    state.streamUnsub = runtime.broker.subscribeStream({
      providerIdOrRepo: 'internet-archive',
      doorName: 'catalog',
      streamName: 'featured',
      onItems(items) {
        showToast(`Flujo en vivo: ${items.length} destacados recibidos (${items[0]?.title || ''}).`);
        renderProtocolLogs();
      },
      onError(err) {
        btn.textContent = 'Flujo Destacados: OFF';
        state.streamUnsub = null;
        showToast(`Flujo detenido: ${err.message}`);
      },
    });
  });

  // Own Server & Poster Pro quick settings form
  const ownCfg = getOwnServerConfig();
  const ppCfg = getPosterProConfig();
  document.getElementById('ownServerUrl').value = ownCfg.server || '';
  document.getElementById('ownServerUser').value = ownCfg.user || '';
  document.getElementById('ownServerUa').value = ownCfg.ua || '';
  document.getElementById('posterProServerSelect').value = ppCfg.service || 'openposterdb';
  document.getElementById('posterProKeyInput').value = ppCfg.key || 't0-free-rpdb';

  document.getElementById('ownServerForm').addEventListener('submit', (e) => {
    e.preventDefault();
    runtime.setPluginConfig('own-server', {
      server: document.getElementById('ownServerUrl').value,
      user: document.getElementById('ownServerUser').value,
      ua: document.getElementById('ownServerUa').value,
    });
    runtime.setPluginConfig('poster-pro', {
      service: document.getElementById('posterProServerSelect').value,
      key: document.getElementById('posterProKeyInput').value,
    });
    syncPosterBtn();
    renderInstalledPlugins();
    showToast('Ajustes de servidor y Poster Pro guardados.');
  });

  // TV Remote / Keyboard Shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'Escape') {
      if (!document.getElementById('vodModal').classList.contains('hidden')) closeVodModal();
      if (!qModal.classList.contains('hidden')) qModal.classList.add('hidden');
      closeConsent();
      closePlgSettings();
      closeProto();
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

  renderSavedM3u();
  renderInstalledPlugins();
  loadChannels('chile');
}

init();
