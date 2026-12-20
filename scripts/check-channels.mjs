// Auditor automático de canales vivos HTTPS+CORS para nexoratv
// Genera data/health.json para priorizar señales que sí reproducen en navegador y TV.

import fs from 'fs';
import path from 'path';
import { CURATED_M3U_LISTS, parseM3U } from '../js/m3u.js';

const CONCURRENCY = 24;
const TIMEOUT_MS = 3500;
const MAX_CHECK_PER_LIST = 90;

const ORIGIN = 'https://ruizop.github.io';
const UNPLAYABLE_EXT = /\.(flv|mpd)(\?|$)/i;

function isCorsAllowed(res) {
  const acao = (res.headers.get('access-control-allow-origin') || '').trim();
  return acao === '*' || acao === ORIGIN;
}

async function fetchWithStrictCors(url, signal) {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(current, {
      method: 'GET',
      redirect: 'manual',
      headers: { Origin: ORIGIN, 'User-Agent': 'nexoratv-health/1.0' },
      signal,
    });
    if (!isCorsAllowed(res)) return null;
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return null;
      current = new URL(loc, current).href;
      if (!/^https:\/\//i.test(current)) return null;
      continue;
    }
    return res.ok ? { res, finalUrl: current } : null;
  }
  return null;
}

async function checkUrl(url) {
  if (!/^https:\/\//i.test(url) || UNPLAYABLE_EXT.test(url)) return false;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const first = await fetchWithStrictCors(url, ac.signal);
    if (!first) return false;
    const text = await first.res.text();
    const trimmed = text.trim();
    if (!trimmed.startsWith('#EXTM3U')) return false;

    // Verificar también el primer sub-playlist o segmento dentro del #EXTM3U
    const subLine = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    if (!subLine) return true;
    const subUrl = new URL(subLine, first.finalUrl).href;
    if (!/^https:\/\//i.test(subUrl)) return false;
    const subRes = await fetchWithStrictCors(subUrl, ac.signal);
    return Boolean(subRes);
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let idx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const cur = idx++;
      results[cur] = await worker(items[cur], cur);
    }
  });
  await Promise.all(runners);
  return results;
}

async function main() {
  const aliveUrls = [];
  const deadUrls = [];
  const stats = {};

  const vodExtraSources = [
    { id: 'vod_spa_movies', url: 'https://iptv-org.github.io/iptv/languages/spa.m3u', filter: (c) => /cine|movie|pel[ií]c|film|cinema|runtime|adrenalina|cl[aá]sic/i.test(`${c.group} ${c.name}`) },
    { id: 'vod_spa_series', url: 'https://iptv-org.github.io/iptv/languages/spa.m3u', filter: (c) => /serie|novela|drama|comedia|humor|sitcom|telenovela|entretenimiento/i.test(`${c.group} ${c.name}`) },
    { id: 'vod_spa_kids', url: 'https://iptv-org.github.io/iptv/languages/spa.m3u', filter: (c) => /anim|anime|infantil|kids|cartoon|ni[nñ]os|dibujo/i.test(`${c.group} ${c.name}`) },
    { id: 'vod_global_movies', url: 'https://iptv-org.github.io/iptv/categories/movies.m3u', limit: 60 },
    { id: 'vod_global_series', url: 'https://iptv-org.github.io/iptv/categories/series.m3u', limit: 60 },
    { id: 'vod_global_kids', url: 'https://iptv-org.github.io/iptv/categories/animation.m3u', limit: 60 },
  ];

  const checkedSet = new Set();
  const textCache = new Map();

  const allTargets = [
    ...CURATED_M3U_LISTS.map((l) => ({ id: l.id, name: l.name, url: l.url, limit: MAX_CHECK_PER_LIST })),
    ...vodExtraSources.map((v) => ({ id: v.id, name: v.id, url: v.url, filter: v.filter, limit: v.limit || MAX_CHECK_PER_LIST })),
  ];

  for (const list of allTargets) {
    try {
      let text = textCache.get(list.url);
      if (!text) {
        const res = await fetch(list.url);
        if (!res.ok) continue;
        text = await res.text();
        textCache.set(list.url, text);
      }
      let channels = parseM3U(text, list.name, list.id).filter(
        (c) => /^https:\/\//i.test(c.url) && !/\[geo-blocked\]|\[not 24\/7\]/i.test(c.rawName || '')
      );
      if (list.filter) channels = channels.filter(list.filter);
      const toCheck = channels.filter((c) => !checkedSet.has(c.url)).slice(0, list.limit);
      toCheck.forEach((c) => checkedSet.add(c.url));
      const flags = await mapLimit(toCheck, CONCURRENCY, (ch) => checkUrl(ch.url));

      let aliveCount = 0;
      flags.forEach((ok, i) => {
        if (ok) {
          aliveCount++;
          aliveUrls.push(toCheck[i].url);
        } else {
          deadUrls.push(toCheck[i].url);
        }
      });

      stats[list.id] = { checked: toCheck.length, alive: aliveCount, totalHttps: channels.length };
      console.log(`${list.id}: ${aliveCount}/${toCheck.length} alive (${channels.length} HTTPS total)`);
    } catch (err) {
      console.warn(`Failed ${list.id}:`, err.message);
    }
  }

  const outDir = path.resolve('data');
  fs.mkdirSync(outDir, { recursive: true });
  const payload = {
    generatedAt: new Date().toISOString(),
    stats,
    alive: [...new Set(aliveUrls)],
    dead: [...new Set(deadUrls)],
  };
  fs.writeFileSync(path.join(outDir, 'health.json'), JSON.stringify(payload));
  console.log(`Saved data/health.json (${payload.alive.length} alive, ${payload.dead.length} dead)`);
}

main();
