// Auditor automático de canales vivos HTTPS+CORS para nexoratv
// Genera data/health.json para priorizar señales que sí reproducen en navegador y TV.

import fs from 'fs';
import path from 'path';
import { CURATED_M3U_LISTS, parseM3U } from '../js/m3u.js';

const CONCURRENCY = 24;
const TIMEOUT_MS = 3500;
const MAX_CHECK_PER_LIST = 90;

async function checkUrl(url) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Origin: 'https://ruizop.github.io', 'User-Agent': 'nexoratv-health/1.0' },
      signal: ac.signal,
    });
    const cors = res.headers.get('access-control-allow-origin');
    return res.ok && Boolean(cors);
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

  for (const list of CURATED_M3U_LISTS) {
    try {
      const res = await fetch(list.url);
      if (!res.ok) continue;
      const text = await res.text();
      const channels = parseM3U(text, list.name, list.id).filter((c) => /^https:\/\//i.test(c.url));
      const toCheck = channels.slice(0, MAX_CHECK_PER_LIST);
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
