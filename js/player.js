// Reproductor unificado HLS + MP4/WebM para nexoratv
import { buildProxyUrl, getOwnServerConfig } from './m3u.js';

let liveHls = null;

export function destroyLivePlayer(videoEl) {
  if (liveHls) {
    liveHls.destroy();
    liveHls = null;
  }
  if (videoEl) {
    videoEl.pause();
    videoEl.removeAttribute('src');
    videoEl.load();
  }
}

export function playLiveStream(videoEl, rawUrl, { forceProxy = false, onStatus, onError } = {}) {
  destroyLivePlayer(videoEl);
  const ownCfg = getOwnServerConfig();
  const targetUrl = forceProxy ? buildProxyUrl(rawUrl, ownCfg.ua) : rawUrl;
  let retriedWithProxy = forceProxy;

  const tryStart = (url) => {
    const isHls = /\.m3u8(\?|$)/i.test(rawUrl) || /m3u8|hls|live/i.test(rawUrl);

    if (window.Hls && window.Hls.isSupported() && (isHls || !videoEl.canPlayType('application/vnd.apple.mpegurl'))) {
      const hls = new window.Hls({
        enableWorker: true,
        lowLatencyMode: true,
        backBufferLength: 30,
        maxBufferLength: 20,
      });
      liveHls = hls;
      hls.loadSource(url);
      hls.attachMedia(videoEl);

      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        onStatus && onStatus('ready');
        videoEl.play().catch(() => {});
      });

      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (!data || !data.fatal) return;
        if (!retriedWithProxy) {
          retriedWithProxy = true;
          onStatus && onStatus('retrying_proxy');
          hls.destroy();
          liveHls = null;
          tryStart(buildProxyUrl(rawUrl, ownCfg.ua));
          return;
        }
        onError && onError('Este canal no respondió o está temporalmente fuera de línea.');
      });
      return;
    }

    // Fallback nativo (Safari / iOS / MP4 directo)
    videoEl.src = url;
    videoEl.onloadedmetadata = () => {
      onStatus && onStatus('ready');
      videoEl.play().catch(() => {});
    };
    videoEl.onerror = () => {
      if (!retriedWithProxy) {
        retriedWithProxy = true;
        onStatus && onStatus('retrying_proxy');
        tryStart(buildProxyUrl(rawUrl, ownCfg.ua));
        return;
      }
      onError && onError('No se pudo reproducir esta señal en el navegador.');
    };
  };

  tryStart(targetUrl);
}

export function playVodVideo(videoEl, { url, subtitles = [], resumeAt = 0 }) {
  videoEl.pause();
  videoEl.querySelectorAll('track').forEach((t) => t.remove());
  videoEl.src = url;

  for (const sub of subtitles) {
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = sub.label;
    track.srclang = sub.lang;
    track.src = sub.url;
    if (sub.lang === 'es') track.default = true;
    videoEl.appendChild(track);
  }

  videoEl.onloadedmetadata = () => {
    if (resumeAt > 10 && Number.isFinite(videoEl.duration) && resumeAt < videoEl.duration - 20) {
      videoEl.currentTime = resumeAt;
    }
    videoEl.play().catch(() => {});
  };
}
