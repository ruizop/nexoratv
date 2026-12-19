// Runtime y Sandbox de Plugins para nexoratv
// Ejecuta plugins locales y plugins reales de GitHub bajo el Protocolo de Kino (apiVersion 20–35)

import { ProtocolBroker, validateManifest, stripRepoRef } from './protocol.js';
import { fetchArchiveCollection, searchArchive, resolveArchiveItem } from './archive.js';
import { getEnhancedPosterUrl, getPosterProConfig, savePosterProConfig } from './poster-pro.js';
import {
  loadPresetChannels,
  loadAllCustomChannels,
  parseM3U,
  buildProxyUrl,
  getOwnServerConfig,
  saveOwnServerConfig,
} from './m3u.js';

const INSTALLED_STORAGE_KEY = 'nexoratv_installed_ext_v1';
const CONFIG_PREFIX = 'nexoratv_plg_cfg_';
const DATA_PREFIX = 'nexoratv_plg_data_';

function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch (_) { return fallback; }
}
function writeJson(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
}

// ---- Verificación de hosts declarados por el plugin ----
function hostAllowed(targetUrl, manifest, pluginConfig) {
  let u;
  try { u = new URL(targetUrl); } catch (_) { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;

  if (manifest.fetchHosts === 'any' || manifest.liveStreamHosts === 'any') return true;
  const hosts = Array.isArray(manifest.hosts) ? manifest.hosts : [];

  // También permitir hosts escritos por la persona en ajustes de tipo "url"
  const extraHosts = [];
  for (const s of manifest.settings || []) {
    if (s.type === 'url' && pluginConfig[s.key]) {
      try { extraHosts.push(new URL(pluginConfig[s.key]).hostname.toLowerCase()); } catch (_) {}
    }
  }

  const allAllowed = [...hosts, ...extraHosts];
  if (!allAllowed.length) return false;
  const hostname = u.hostname.toLowerCase();

  return allAllowed.some((pattern) => {
    const p = String(pattern || '').trim().toLowerCase();
    if (!p) return false;
    if (p.startsWith('*.')) {
      const suffix = p.slice(2);
      return hostname === suffix || hostname.endsWith('.' + suffix);
    }
    return hostname === p;
  });
}

// ---- API `kino` aislada que recibe cada plugin ----
function createScopedKino(manifest, broker) {
  const pluginId = manifest.id;
  const cfgKey = CONFIG_PREFIX + pluginId;
  const dataKey = DATA_PREFIX + pluginId;

  const getCfgObj = () => {
    const defaults = {};
    for (const s of manifest.settings || []) {
      if (s.key && s.default !== undefined) defaults[s.key] = s.default;
    }
    return { ...defaults, ...readJson(cfgKey, {}) };
  };

  const getDataObj = () => readJson(dataKey, {});

  return {
    lang: 'es-CL',
    log(...args) {
      broker.recordEvent({ kind: 'log', provider: pluginId, msg: args.map(String).join(' ').slice(0, 140) });
    },
    error(code, message) {
      const e = new Error(message || code);
      e.code = code;
      return e;
    },
    sleep(ms) {
      return new Promise((r) => setTimeout(r, Math.min(Math.max(0, Number(ms) || 0), 10_000)));
    },
    config: {
      get(key) {
        return getCfgObj()[key];
      },
      set(key, val) {
        const cur = getCfgObj();
        cur[key] = val;
        writeJson(cfgKey, cur);
      },
      all() {
        return getCfgObj();
      },
    },
    storage: {
      get(key) {
        const entry = getDataObj()[key];
        if (!entry) return null;
        if (entry.exp && Date.now() > entry.exp) return null;
        return entry.v;
      },
      set(key, val, opts = {}) {
        const obj = getDataObj();
        obj[key] = { v: String(val), exp: opts.ttlMs ? Date.now() + Number(opts.ttlMs) : 0 };
        writeJson(dataKey, obj);
      },
      delete(key) {
        const obj = getDataObj();
        delete obj[key];
        writeJson(dataKey, obj);
      },
    },
    async fetch(url, opts = {}) {
      const cfg = getCfgObj();
      if (!hostAllowed(url, manifest, cfg)) {
        throw new Error(`Host no declarado en el manifiesto de ${manifest.name}: ${url}`);
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), Math.min(Number(opts.timeoutMs) || 12_000, 15_000));
      try {
        try {
          const direct = await fetch(url, {
            method: opts.method || 'GET',
            headers: opts.headers,
            body: opts.body,
            signal: controller.signal,
          });
          if (direct.ok || direct.status >= 400) return direct;
        } catch (_) {
          // Reintenta por proxy de nexoratv cuando hay CORS
        }
        const ua = (opts.headers && (opts.headers['User-Agent'] || opts.headers['user-agent'])) || cfg.userAgent || '';
        return await fetch(buildProxyUrl(url, ua), {
          method: opts.method || 'GET',
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
    },
    rank: {
      filterRelevant(items, titles) {
        const words = titles.join(' ').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
        if (!words.length) return items;
        return items.filter((it) => {
          const t = String(it.title || '').toLowerCase();
          return words.some((w) => t.includes(w));
        });
      },
      sortBySimilarity(items, titles) {
        const target = String(titles[0] || '').toLowerCase();
        return [...items].sort((a, b) => {
          const sa = String(a.title || '').toLowerCase().includes(target) ? 0 : 1;
          const sb = String(b.title || '').toLowerCase().includes(target) ? 0 : 1;
          return sa - sb;
        });
      },
    },
    plugins: {
      call: (alias, callName, arg) => broker.callAs(pluginId, alias, callName, arg),
      callAll: (alias, callName, arg, opts) => broker.callAllAs(pluginId, alias, callName, arg, opts),
      providers: (alias) => broker.providersAs(pluginId, alias),
    },
  };
}

// ---- Compilación segura en sandbox de un plugin ES Module ----
async function loadPluginExportsFromCode(code, kinoApi) {
  const transformed = String(code || '').replace(/\bimport\s+[^;]+;?/g, '');
  // Inyecta `kino` como constante léxica local del módulo Blob sin contaminar window
  const sandboxId = '__nx_kino_' + Math.random().toString(36).slice(2);
  Object.defineProperty(globalThis, sandboxId, { value: kinoApi, configurable: true, writable: false });

  const wrapped = `const kino = globalThis[${JSON.stringify(sandboxId)}];\n${transformed}`;
  const blob = new Blob([wrapped], { type: 'application/javascript' });
  const blobUrl = URL.createObjectURL(blob);
  try {
    const mod = await import(/* @vite-ignore */ blobUrl);
    return { ...mod };
  } finally {
    URL.revokeObjectURL(blobUrl);
    delete globalThis[sandboxId];
  }
}

export function computeNeedsSetup(manifest, configValues) {
  const settings = Array.isArray(manifest.settings) ? manifest.settings : [];
  for (const s of settings) {
    if (s.required && !String(configValues[s.key] ?? '').trim()) return true;
  }
  return false;
}

// ---- Registro de los 4 Proveedores Base de nexoratv ----
function registerBuiltInProviders(broker) {
  // 1. Internet Archive (kinotvapp/kino-plugin-archive)
  broker.register({
    repo: 'kinotvapp/kino-plugin-archive',
    builtin: true,
    manifest: {
      id: 'internet-archive',
      name: 'Internet Archive',
      version: '1.6.4',
      apiVersion: 20,
      description: 'Películas de dominio público, TV clásica y animación desde archive.org.',
      hosts: ['archive.org', '*.archive.org'],
      capabilities: ['home', 'search', 'resolve', 'episodes'],
      categories: ['movies', 'series'],
      provides: {
        catalog: {
          summary: 'Películas, TV clásica y animación libre desde archive.org',
          types: {
            MediaItem: {
              id: 'string',
              title: 'string',
              year: 'string?',
              kind: 'string',
              imdbId: 'string?',
              poster: 'string',
              overview: 'string?',
            },
          },
          calls: {
            list: { in: { kind: 'string', page: 'number?', rows: 'number?' }, out: { items: 'MediaItem[]' } },
            search: { in: { q: 'string', rows: 'number?' }, out: { items: 'MediaItem[]' } },
            resolve: {
              in: { id: 'string', episode: 'string?' },
              out: { url: 'string', format: 'string?', title: 'string', activeEpisode: 'string?', subtitles: 'any[]?', episodes: 'any[]?' },
            },
          },
          streams: {
            featured: { out: 'MediaItem', everySeconds: 180 },
          },
        },
      },
    },
    exports: {
      async proto_catalog_list({ kind = 'movies', page = 1, rows = 24 }) {
        const items = await fetchArchiveCollection(kind, page, rows);
        return { items };
      },
      async proto_catalog_search({ q, rows = 24 }) {
        const items = await searchArchive(q, rows);
        return { items };
      },
      async proto_catalog_resolve({ id, episode }) {
        return resolveArchiveItem(id, episode || null);
      },
      async proto_catalog_featured(cursor) {
        const page = Number(cursor?.page || 1);
        const items = await fetchArchiveCollection('movies', page, 6);
        return { items, cursor: { page: page >= 5 ? 1 : page + 1 } };
      },
    },
  });

  // 2. Poster Pro (kinotvapp/kino-plugin-poster-pro)
  broker.register({
    repo: 'kinotvapp/kino-plugin-poster-pro',
    builtin: true,
    manifest: {
      id: 'poster-pro',
      name: 'Poster Pro',
      version: '1.0.0',
      apiVersion: 20,
      description: 'Completa pósters con calificaciones IMDb y Rotten Tomatoes (OpenPosterDB / RatingPosterDB).',
      hosts: ['openposterdb.com', 'api.ratingposterdb.com'],
      capabilities: ['meta'],
      categories: ['utilities'],
      settings: [
        {
          key: 'service',
          label: 'Servidor de imágenes',
          type: 'select',
          default: 'openposterdb',
          options: [
            { value: 'openposterdb', label: 'OpenPosterDB (gratis)' },
            { value: 'rpdb', label: 'RatingPosterDB' },
            { value: 'off', label: 'Desactivado' },
          ],
        },
        { key: 'key', label: 'Clave del servidor', type: 'text', default: 't0-free-rpdb' },
      ],
      provides: {
        artwork: {
          summary: 'Pósters enriquecidos con notas IMDb y Rotten Tomatoes',
          calls: {
            poster: {
              in: { imdbId: 'string?', poster: 'string?' },
              out: { url: 'string', provider: 'string' },
            },
          },
        },
      },
    },
    exports: {
      async proto_artwork_poster(item) {
        const cfg = getPosterProConfig();
        return {
          url: getEnhancedPosterUrl(item),
          provider: cfg.service || 'openposterdb',
        };
      },
    },
  });

  // 3. Tu Servidor y M3U (kinotvapp/kino-plugin-own-server)
  broker.register({
    repo: 'kinotvapp/kino-plugin-own-server',
    builtin: true,
    manifest: {
      id: 'own-server',
      name: 'Tu Servidor y M3U',
      version: '1.5.0',
      apiVersion: 20,
      description: 'Canales en vivo M3U/XMLTV y conexión a servidor propio (Jellyfin, Emby, NAS).',
      hosts: ['iptv-org.github.io', 'www.m3u.cl'],
      liveStreamHosts: 'any',
      capabilities: ['channels', 'resolve'],
      categories: ['live', 'movies', 'series', 'utilities'],
      settings: [
        { key: 'server', label: 'Dirección del servidor (opcional)', type: 'url', hint: 'http://192.168.1.10:8096' },
        { key: 'user', label: 'Usuario', type: 'text' },
        { key: 'ua', label: 'User-Agent para canales en vivo', type: 'text', hint: 'VLC/3.0.20 LibVLC/3.0.20' },
      ],
      provides: {
        live: {
          summary: 'Canales de TV en vivo y parser de listas M3U',
          calls: {
            channels: {
              in: { preset: 'string?', page: 'number?', limit: 'number?' },
              out: { channels: 'any[]', total: 'number', page: 'number', hasMore: 'boolean' },
            },
            parseM3u: { in: { text: 'string', source: 'string?' }, out: { channels: 'any[]' } },
          },
        },
      },
    },
    exports: {
      async proto_live_channels({ preset = 'chile', page = 1, limit = 80 }) {
        const all = preset === 'custom' ? await loadAllCustomChannels() : await loadPresetChannels(preset);
        const safeLimit = Math.min(Math.max(1, Number(limit) || 80), 90);
        const safePage = Math.max(1, Number(page) || 1);
        const start = (safePage - 1) * safeLimit;
        const slice = all.slice(start, start + safeLimit);
        return {
          channels: slice,
          total: all.length,
          page: safePage,
          hasMore: start + safeLimit < all.length,
        };
      },
      async proto_live_parseM3u({ text, source = 'M3U' }) {
        return { channels: parseM3U(text, source).slice(0, 90) };
      },
    },
  });

  // 4. Resolutor Base (role: "resolver", apiVersion 34)
  broker.register({
    repo: 'ruizop/nexoratv-resolver',
    builtin: true,
    manifest: {
      id: 'nexora-resolver',
      name: 'Resolutor Nexora',
      version: '1.0.0',
      apiVersion: 34,
      description: 'Abre streams directos HLS/MP4 y rescata páginas embed cuando un plugin lo necesita.',
      hosts: [],
      categories: ['utilities'],
      provides: {
        resolver: {
          summary: 'Resuelve enlaces directos y rescata streams HLS/MP4',
          types: {
            Stream: {
              url: 'string',
              kind: 'string?',
              quality: 'string?',
              server: 'string?',
              referer: 'string?',
            },
          },
          calls: {
            resolve: {
              in: { url: 'string', referer: 'string?' },
              out: { streams: 'Stream[]', error: 'string?' },
            },
          },
        },
      },
    },
    exports: {
      async proto_resolver_resolve({ url, referer }) {
        const raw = String(url || '').trim();
        if (!/^https?:\/\//i.test(raw)) return { streams: [] };
        if (/\.(m3u8|mp4|webm|m4v)(\?|$)/i.test(raw)) {
          return {
            streams: [
              {
                url: raw,
                kind: /\.m3u8(\?|$)/i.test(raw) ? 'hls' : 'mp4',
                quality: 'Auto',
                server: 'Directo',
                referer: referer || undefined,
              },
            ],
          };
        }
        // Página desconocida: responde [] inmediato según la regla del protocolo
        return { streams: [] };
      },
    },
  });
}

// ---- Gestor Principal del Runtime ----
export class PluginRuntime {
  constructor({ onEvent } = {}) {
    this.broker = new ProtocolBroker({ onLog: onEvent });
    registerBuiltInProviders(this.broker);
    this.syncBuiltInSettings();
  }

  syncBuiltInSettings() {
    const pp = getPosterProConfig();
    this.setPluginConfig('poster-pro', pp, false);
    const own = getOwnServerConfig();
    this.setPluginConfig('own-server', own, false);
  }

  getPluginConfig(pluginId) {
    const rec = this.broker.plugins.get(pluginId);
    if (!rec) return {};
    const defaults = {};
    for (const s of rec.manifest.settings || []) {
      if (s.key && s.default !== undefined) defaults[s.key] = s.default;
    }
    return { ...defaults, ...readJson(CONFIG_PREFIX + pluginId, {}) };
  }

  setPluginConfig(pluginId, values, persistBridge = true) {
    writeJson(CONFIG_PREFIX + pluginId, values);
    const rec = this.broker.plugins.get(pluginId);
    if (rec) {
      this.broker.setNeedsSetup(pluginId, computeNeedsSetup(rec.manifest, values));
    }
    if (persistBridge && pluginId === 'poster-pro') savePosterProConfig(values);
    if (persistBridge && pluginId === 'own-server') saveOwnServerConfig(values);
  }

  // Inspeccionar un plugin remoto de GitHub ANTES de instalar (Hoja de Consentimiento)
  async inspectRemoteRepo(repoInput) {
    const repo = stripRepoRef(repoInput).replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new Error('Escribe el repositorio en formato usuario/repositorio.');
    }
    const manifestUrl = `https://raw.githubusercontent.com/${repo}/HEAD/kino-plugin.json`;
    const res = await fetch(manifestUrl, { mode: 'cors' });
    if (!res.ok) throw new Error(`No se encontró kino-plugin.json en ${repo} (HTTP ${res.status}).`);
    const manifest = await res.json();
    const validation = validateManifest(manifest);
    const provides = manifest.provides || manifest.enhancements?.['20']?.provides || {};
    const consumes = manifest.consumes || manifest.enhancements?.['20']?.consumes || {};
    return { repo, manifest, validation, provides, consumes };
  }

  // Instalar realmente un plugin remoto de GitHub y registrarlo en el broker
  async installRemoteRepo(repoInput) {
    const inspected = await this.inspectRemoteRepo(repoInput);
    const { repo, manifest, validation } = inspected;
    if (!validation.ok) {
      throw new Error('Manifiesto inválido: ' + validation.errors.join('; '));
    }

    const entryFile = manifest.entry || 'plugin.js';
    const codeUrl = `https://raw.githubusercontent.com/${repo}/HEAD/${entryFile}`;
    const codeRes = await fetch(codeUrl, { mode: 'cors' });
    if (!codeRes.ok) throw new Error(`No se pudo descargar ${entryFile} desde ${repo}.`);
    const code = await codeRes.text();

    const rec = await this.mountExternalPlugin({ repo, manifest, code, enabled: true });

    const saved = readJson(INSTALLED_STORAGE_KEY, []).filter((x) => x.repo !== repo && x.manifest?.id !== manifest.id);
    saved.push({ repo, manifest, code, enabled: true });
    writeJson(INSTALLED_STORAGE_KEY, saved);
    return rec;
  }

  async mountExternalPlugin({ repo, manifest, code, enabled = true }) {
    const kinoApi = createScopedKino(manifest, this.broker);
    let exportsObj = {};
    let loadError = null;
    try {
      exportsObj = await loadPluginExportsFromCode(code, kinoApi);
    } catch (err) {
      loadError = err.message || 'Error al cargar plugin.js en el navegador';
    }

    const cfg = this.getPluginConfig(manifest.id);
    const needsSetup = computeNeedsSetup(manifest, cfg);
    const rec = this.broker.register({
      repo,
      builtin: false,
      manifest,
      exports: exportsObj,
      enabled,
      needsSetup,
      loadError,
    });
    return rec;
  }

  async restoreInstalledPlugins() {
    const saved = readJson(INSTALLED_STORAGE_KEY, []);
    for (const item of saved) {
      if (item && item.manifest && item.code) {
        try {
          await this.mountExternalPlugin(item);
        } catch (_) {}
      }
    }
  }

  togglePlugin(pluginId) {
    const rec = this.broker.plugins.get(pluginId);
    if (!rec) return null;
    const next = !rec.enabled;
    this.broker.setEnabled(pluginId, next);
    if (!rec.builtin) {
      const saved = readJson(INSTALLED_STORAGE_KEY, []).map((x) =>
        x.manifest?.id === pluginId ? { ...x, enabled: next } : x
      );
      writeJson(INSTALLED_STORAGE_KEY, saved);
    }
    return next;
  }

  uninstallPlugin(pluginId) {
    const rec = this.broker.plugins.get(pluginId);
    if (!rec || rec.builtin) return false;
    this.broker.unregister(pluginId);
    const saved = readJson(INSTALLED_STORAGE_KEY, []).filter((x) => x.manifest?.id !== pluginId);
    writeJson(INSTALLED_STORAGE_KEY, saved);
    return true;
  }

  // ---- Integración automática de plugins instalados en las vistas de nexoratv ----
  async collectExternalChannels() {
    const channels = [];
    for (const rec of this.broker.listPlugins()) {
      if (rec.builtin || !rec.enabled || rec.needsSetup) continue;
      if (typeof rec.exports?.channels !== 'function') continue;
      try {
        const res = await rec.exports.channels();
        const rawList = Array.isArray(res) ? res : Array.isArray(res?.channels) ? res.channels : [];
        for (const ch of rawList) {
          if (!ch || !ch.name) continue;
          channels.push({
            id: ch.id || `${rec.manifest.id}-${channels.length}`,
            name: ch.name,
            group: ch.group || ch.category || rec.manifest.name,
            logo: ch.logo || ch.poster || '',
            source: rec.manifest.name,
            url: ch.url || '',
            pluginId: rec.manifest.id,
            ref: ch.ref || ch.id || null,
            uid: `${rec.manifest.id}|${ch.name}|${ch.url || ch.ref || ''}`,
          });
        }
      } catch (_) {}
    }
    return channels;
  }

  async searchExternalPlugins(q) {
    const results = [];
    const tasks = this.broker
      .listPlugins()
      .filter((r) => !r.builtin && r.enabled && !r.needsSetup && typeof r.exports?.search === 'function')
      .map(async (rec) => {
        try {
          const found = await rec.exports.search({ q });
          const list = Array.isArray(found) ? found : [];
          for (const item of list.slice(0, 12)) {
            results.push({
              id: item.id || item.ref,
              ref: item.ref || item.id,
              title: item.title || 'Sin título',
              year: item.year ? String(item.year) : '',
              kind: item.kind === 'series' ? 'series' : 'movies',
              poster: item.poster || '',
              overview: item.overview || `Desde el plugin ${rec.manifest.name}`,
              originPluginId: rec.manifest.id,
              originName: rec.manifest.name,
            });
          }
        } catch (_) {}
      });
    await Promise.all(tasks);
    return results;
  }

  // Resolución de reproducción con soporte `embed` y Rescate por `role: "resolver"` (apiVersion 34)
  async resolvePlayback({ pluginId, ref, url, referer, episode }) {
    // Caso 1: Internet Archive (vía protocolo catalog.resolve)
    if (!pluginId || pluginId === 'internet-archive') {
      return this.broker.hostCall('internet-archive', 'catalog', 'resolve', { id: ref, episode: episode || undefined });
    }

    // Caso 2: Plugin externo instalado
    const rec = this.broker.plugins.get(pluginId);
    if (!rec || !rec.enabled) throw new Error('El plugin de origen está apagado o desinstalado.');
    if (typeof rec.exports?.resolve !== 'function') throw new Error(`${rec.manifest.name} no provee reproducción directa.`);

    const raw = await rec.exports.resolve(ref);
    if (raw && raw.url) {
      return { url: raw.url, subtitles: raw.subtitles || [], episodes: [], title: raw.label || ref };
    }
    if (raw && raw.embed) {
      const rescued = await this.broker.callResolverRole(null, { url: raw.embed, referer: raw.referer || referer });
      if (rescued.streams && rescued.streams.length) {
        return { url: rescued.streams[0].url, subtitles: raw.subtitles || [], episodes: [], title: raw.label || ref };
      }
      throw new Error('Ningún resolutor instalado pudo abrir el servidor de este título.');
    }

    // Rescate automático si había URL de respaldo
    if (url) {
      const rescued = await this.broker.callResolverRole(null, { url, referer });
      if (rescued.streams && rescued.streams.length) {
        return { url: rescued.streams[0].url, subtitles: [], episodes: [], title: ref || url };
      }
    }
    throw new Error('Este plugin no devolvió un enlace reproducible.');
  }
}
