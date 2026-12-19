// Almacenamiento persistente en IndexedDB para nexoratv (soporta miles de canales sin límite de 5 MB)
// Con respaldo automático a localStorage si IndexedDB no está disponible.

const DB_NAME = 'nexoratv_db_v1';
const DB_VERSION = 1;
const STORE_PLAYLISTS = 'playlists';
const STORE_META = 'meta';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_PLAYLISTS)) {
          db.createObjectStore(STORE_PLAYLISTS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
  return dbPromise;
}

function readLS(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch (_) { return fallback; }
}
function writeLS(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
}

export async function getAllPlaylists() {
  const db = await openDb();
  if (!db) return readLS('nexoratv_playlists_fallback', []);
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_PLAYLISTS, 'readonly');
    const req = tx.objectStore(STORE_PLAYLISTS).getAll();
    req.onsuccess = () => {
      const list = Array.isArray(req.result) ? req.result : [];
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      resolve(list);
    };
    req.onerror = () => resolve([]);
  });
}

export async function savePlaylist(playlist) {
  const record = {
    ...playlist,
    id: playlist.id || 'pl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    updatedAt: Date.now(),
    count: Array.isArray(playlist.channels) ? playlist.channels.length : Number(playlist.count || 0),
  };
  const db = await openDb();
  if (!db) {
    const all = readLS('nexoratv_playlists_fallback', []).filter((p) => p.id !== record.id);
    all.unshift(record);
    writeLS('nexoratv_playlists_fallback', all);
    return record;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PLAYLISTS, 'readwrite');
    tx.objectStore(STORE_PLAYLISTS).put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error || new Error('No se pudo guardar la lista'));
  });
}

export async function deletePlaylist(id) {
  const db = await openDb();
  if (!db) {
    const all = readLS('nexoratv_playlists_fallback', []).filter((p) => p.id !== id);
    writeLS('nexoratv_playlists_fallback', all);
    return;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_PLAYLISTS, 'readwrite');
    tx.objectStore(STORE_PLAYLISTS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function getMeta(key, fallback = null) {
  const db = await openDb();
  if (!db) return readLS('nexoratv_meta_' + key, fallback);
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : fallback);
    req.onerror = () => resolve(fallback);
  });
}

export async function setMeta(key, value) {
  const db = await openDb();
  if (!db) {
    writeLS('nexoratv_meta_' + key, value);
    return;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function exportFullBackup() {
  const playlists = await getAllPlaylists();
  const favorites = await getMeta('favorites', []);
  const recents = await getMeta('recents', []);
  const favMedia = await getMeta('favMedia', []);
  const settings = await getMeta('settings', {});
  return {
    app: 'nexoratv',
    version: 1,
    exportedAt: new Date().toISOString(),
    playlists,
    favorites,
    recents,
    favMedia,
    settings,
  };
}

export async function importFullBackup(data) {
  if (!data || data.app !== 'nexoratv' || !Array.isArray(data.playlists)) {
    throw new Error('Archivo de respaldo inválido.');
  }
  for (const pl of data.playlists) {
    if (pl && pl.name && Array.isArray(pl.channels)) {
      await savePlaylist(pl);
    }
  }
  if (Array.isArray(data.favorites)) await setMeta('favorites', data.favorites);
  if (Array.isArray(data.recents)) await setMeta('recents', data.recents);
  if (Array.isArray(data.favMedia)) await setMeta('favMedia', data.favMedia);
  if (data.settings && typeof data.settings === 'object') await setMeta('settings', data.settings);
  return data.playlists.length;
}
