// Vercel Serverless Proxy para listas M3U y streams HLS con CORS / User-Agent en nexoratv

const PRIVATE_HOST_RE = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[::1\]|172\.(1[6-9]|2\d|3[01])\.)/i;

function isSafeHttpUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (PRIVATE_HOST_RE.test(u.hostname)) return null;
    return u;
  } catch (_) {
    return null;
  }
}

function rewriteHlsPlaylist(text, baseUrl, ua) {
  const uaParam = ua ? `&ua=${encodeURIComponent(ua)}` : '';
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // Reescribir URI="..." en etiquetas como #EXT-X-KEY o #EXT-X-MAP
        return line.replace(/URI="([^"]+)"/g, (_, uri) => {
          try {
            const abs = new URL(uri, baseUrl).toString();
            return `URI="/api/proxy?url=${encodeURIComponent(abs)}${uaParam}"`;
          } catch (_) {
            return `URI="${uri}"`;
          }
        });
      }
      try {
        const abs = new URL(trimmed, baseUrl).toString();
        return `/api/proxy?url=${encodeURIComponent(abs)}${uaParam}`;
      } catch (_) {
        return line;
      }
    })
    .join('\n');
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const targetRaw = String(req.query.url || '').trim();
  const ua = String(req.query.ua || '').trim().slice(0, 180);
  const target = isSafeHttpUrl(targetRaw);

  if (!target) {
    res.status(400).json({ error: 'URL inválida o no permitida.' });
    return;
  }

  const headers = {
    'User-Agent': ua || 'Mozilla/5.0 (compatible; nexoratv/1.0)',
    Accept: '*/*',
  };
  if (req.headers.range) headers.Range = req.headers.range;

  try {
    const upstream = await fetch(target.toString(), {
      headers,
      redirect: 'follow',
    });

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store');

    const isM3u8 =
      /mpegurl/i.test(contentType) ||
      /\.m3u8(\?|$)/i.test(target.pathname);

    if (isM3u8 && upstream.ok) {
      const body = await upstream.text();
      const rewritten = rewriteHlsPlaylist(body, upstream.url || target.toString(), ua);
      res.send(rewritten);
      return;
    }

    const arrayBuf = await upstream.arrayBuffer();
    res.send(Buffer.from(arrayBuf));
  } catch (err) {
    res.status(502).json({ error: 'No se pudo conectar con la fuente remota.' });
  }
}
