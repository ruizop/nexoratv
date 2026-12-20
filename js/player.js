// Reproductor unificado HLS + MP4/WebM para nexoratv (soporta instancias independientes para TV en Vivo y Modal VOD/24-7)
import { buildProxyUrl, getOwnServerConfig, hasLocalProxy } from './m3u.js';

const hlsInstances = new WeakMap();

export function destroyLivePlayer(videoEl) {
  if (!videoEl) return;
  const existing = hlsInstances.get(videoEl);
  if (existing) {
    existing.destroy();
    hlsInstances.delete(videoEl);
  }
  videoEl.pause();
  videoEl.removeAttribute('src');
  videoEl.load();
}

function safeAutoPlay(videoEl, onStatus) {
  const p = videoEl.play();
  if (!p || typeof p.catch !== 'function') return;
  p.catch((err) => {
    if (err && err.name === 'NotAllowedError' && !videoEl.muted) {
      videoEl.muted = true;
      onStatus && onStatus('muted_autoplay');
      videoEl.play().catch(() => {});
    }
  });
}

export function playLiveStream(videoEl, rawUrl, { forceProxy = false, onStatus, onError } = {}) {
  destroyLivePlayer(videoEl);
  const ownCfg = getOwnServerConfig();
  const canProxy = hasLocalProxy();
  const useProxyNow = forceProxy && canProxy;
  const targetUrl = useProxyNow ? buildProxyUrl(rawUrl, ownCfg.ua) : rawUrl;
  let retriedWithProxy = useProxyNow || !canProxy;

  const tryStart = (url) => {
    const isHls = /\.m3u8(\?|$)/i.test(rawUrl) || /m3u8|hls|live/i.test(rawUrl);

    if (window.Hls && window.Hls.isSupported() && (isHls || !videoEl.canPlayType('application/vnd.apple.mpegurl'))) {
      const hls = new window.Hls({
        enableWorker: true,
        lowLatencyMode: true,
        startLevel: -1,
        capLevelToPlayerSize: true,
        abrEwmaDefaultEstimate: 1800000,
        backBufferLength: 15,
        maxBufferLength: 16,
        maxMaxBufferLength: 30,
        manifestLoadingTimeOut: 8000,
        fragLoadingTimeOut: 10000,
        levelLoadingTimeOut: 8000,
      });
      hlsInstances.set(videoEl, hls);
      let mediaRecoveries = 0;
      let netRecoveries = 0;

      hls.loadSource(url);
      hls.attachMedia(videoEl);

      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        onStatus && onStatus('ready');
        safeAutoPlay(videoEl, onStatus);
      });

      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (!data || !data.fatal) return;

        // Auto-recuperación en vivo ante microcortes de red o decodificación en Smart TV
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          mediaRecoveries++;
          hls.recoverMediaError();
          return;
        }
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR && netRecoveries < 1 && data.details !== 'manifestLoadError') {
          netRecoveries++;
          setTimeout(() => {
            if (hlsInstances.get(videoEl) === hls) hls.startLoad();
          }, 300);
          return;
        }

        if (!retriedWithProxy) {
          retriedWithProxy = true;
          onStatus && onStatus('retrying_proxy');
          hls.destroy();
          hlsInstances.delete(videoEl);
          tryStart(buildProxyUrl(rawUrl, ownCfg.ua));
          return;
        }
        onError && onError('Esta señal no respondió o está temporalmente fuera de línea.');
      });
      return;
    }

    // Fallback nativo (Safari / iOS / MP4 directo)
    videoEl.src = url;
    videoEl.onloadedmetadata = () => {
      onStatus && onStatus('ready');
      safeAutoPlay(videoEl, onStatus);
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

export function clearSubtitleTracks(videoEl) {
  if (!videoEl) return;
  if (videoEl.textTracks) {
    for (let i = 0; i < videoEl.textTracks.length; i++) {
      videoEl.textTracks[i].mode = 'disabled';
    }
  }
  videoEl.querySelectorAll('track').forEach((t) => t.remove());
}

export function applySubtitleTrack(videoEl, { blobUrl, label = 'Español', lang = 'es' } = {}) {
  clearSubtitleTracks(videoEl);
  if (!videoEl || !blobUrl) return;
  const track = document.createElement('track');
  track.kind = 'subtitles';
  track.label = label;
  track.srclang = lang;
  track.src = blobUrl;
  track.default = true;
  videoEl.appendChild(track);
  // Forzar modo 'showing' inmediatamente para que aparezcan en pantalla sin pasos extra
  const activate = () => {
    if (videoEl.textTracks && videoEl.textTracks.length) {
      for (let i = 0; i < videoEl.textTracks.length; i++) {
        videoEl.textTracks[i].mode = i === videoEl.textTracks.length - 1 ? 'showing' : 'disabled';
      }
    }
  };
  track.addEventListener('load', activate, { once: true });
  setTimeout(activate, 120);
}

export function playVodVideo(videoEl, { url, subtitles = [], resumeAt = 0 }) {
  destroyLivePlayer(videoEl);
  clearSubtitleTracks(videoEl);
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
