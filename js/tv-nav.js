// Motor de navegación espacial D-Pad (Control Remoto Samsung Tizen / Xiaomi TV Box / Google TV / Teclado)
// y optimizador de fluidez 60 FPS para Smart TV en nexoratv

const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not(.hidden)',
  'a[href]:not(.hidden)',
  'select:not([disabled]):not(.hidden)',
  'input:not([disabled]):not([type="hidden"]):not(.hidden)',
  '[tabindex]:not([tabindex="-1"]):not(.hidden)',
].join(',');

export function isSmartTvEnvironment() {
  if (typeof window === 'undefined') return false;
  if (window.tizen) return true;
  const ua = navigator.userAgent || '';
  if (/Tizen|SMART-TV|SmartTV|Android TV|AFT|BRAVIA|MiBOX|Xiaomi|nexoratv-android|Web0S|NetCast/i.test(ua)) {
    return true;
  }
  return /[?&]tv=1\b/i.test(location.search || '');
}

function isElementVisible(el) {
  if (!el || !el.isConnected) return false;
  if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
  const style = getComputedStyle(el);
  if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
  const r = el.getBoundingClientRect();
  return r.width > 4 && r.height > 4;
}

function getActiveScope() {
  // Prioridad de foco: Modal abierto -> Pantalla Completa -> Drawer móvil -> App completa
  const openModal = document.querySelector('.modal:not(.hidden)');
  if (openModal) return openModal;

  const fsWrap = document.querySelector('.is-fs-active') || document.fullscreenElement;
  if (fsWrap) {
    if (typeof fsWrap.__showFsHud === 'function') fsWrap.__showFsHud();
    const drawer = fsWrap.querySelector('.fs-episodes-drawer:not(.hidden)');
    if (drawer) return drawer;
    return fsWrap;
  }

  const sidebar = document.getElementById('appSidebar');
  if (sidebar && sidebar.classList.contains('mobile-open')) return sidebar;

  return document.body;
}

function getFocusableElements(scope) {
  const list = [];
  const nodes = scope.querySelectorAll(FOCUSABLE_SELECTOR);
  for (const el of nodes) {
    if (!isElementVisible(el)) continue;
    // Evitar enfocar elementos dentro de vistas inactivas
    const parentView = el.closest('.view');
    if (parentView && !parentView.classList.contains('active')) continue;
    list.push(el);
  }
  return list;
}

function findNextSpatial(current, dir, candidates) {
  if (!candidates.length) return null;
  if (!current || !candidates.includes(current)) {
    const preferred =
      candidates.find((el) => el.classList.contains('nav-item') && el.classList.contains('active')) ||
      candidates.find((el) => el.classList.contains('channel-row') && el.classList.contains('playing')) ||
      candidates.find((el) => el.classList.contains('media-card')) ||
      candidates[0];
    return preferred;
  }

  // Transición inteligente estilo Netflix/MagisTV entre barra lateral y contenido principal
  const inSidebar = Boolean(current.closest('#appSidebar'));
  if (inSidebar && dir === 'ArrowRight') {
    const contentTarget =
      candidates.find((el) => el.classList.contains('channel-row') && el.classList.contains('playing')) ||
      candidates.find((el) => el.classList.contains('channel-row')) ||
      candidates.find((el) => el.classList.contains('media-card') && el.classList.contains('playing')) ||
      candidates.find((el) => el.classList.contains('media-card')) ||
      candidates.find((el) => !el.closest('#appSidebar') && !el.closest('.topbar'));
    if (contentTarget) return contentTarget;
  }

  const curRect = current.getBoundingClientRect();
  const cx = curRect.left + curRect.width / 2;
  const cy = curRect.top + curRect.height / 2;

  let best = null;
  let bestScore = Infinity;

  for (const el of candidates) {
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const ex = r.left + r.width / 2;
    const ey = r.top + r.height / 2;
    const dx = ex - cx;
    const dy = ey - cy;

    let primary = 0;
    let secondary = 0;

    if (dir === 'ArrowRight') {
      if (dx <= 6) continue;
      primary = dx;
      secondary = Math.abs(dy);
    } else if (dir === 'ArrowLeft') {
      if (dx >= -6) continue;
      primary = -dx;
      secondary = Math.abs(dy);
    } else if (dir === 'ArrowDown') {
      if (dy <= 6) continue;
      primary = dy;
      secondary = Math.abs(dx);
    } else if (dir === 'ArrowUp') {
      if (dy >= -6) continue;
      primary = -dy;
      secondary = Math.abs(dx);
    }

    // Penalizar desalineación perpendicular para mantener filas y columnas firmes como Netflix/MagisTV
    const score = primary + secondary * 2.4;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  // Si salimos hacia la izquierda desde el contenido hacia la barra lateral, aterrizar en el tab activo
  if (!inSidebar && dir === 'ArrowLeft' && best && best.closest('#appSidebar')) {
    const activeTab = candidates.find((el) => el.classList.contains('nav-item') && el.classList.contains('active'));
    if (activeTab) return activeTab;
  }

  return best;
}

export function initTvNavigation({ onBack, onZap, onDigit, onToggleFullscreen } = {}) {
  const enableTvMode = () => {
    if (!document.documentElement.classList.contains('tv-mode')) {
      document.documentElement.classList.add('tv-mode');
    }
  };

  if (isSmartTvEnvironment()) {
    enableTvMode();
  }

  // Puente global para botón Atrás de Android TV (MainActivity) y Samsung Tizen (10009)
  window.__nexoraBack = () => {
    if (typeof onBack === 'function') {
      return Boolean(onBack());
    }
    return false;
  };

  const handleMediaVideo = (action) => {
    const vodVideo = document.getElementById('vodVideo');
    const vodActive = document.getElementById('vodSideActive');
    const liveVideo = document.getElementById('liveVideo');
    const vodReady =
      vodVideo &&
      (vodVideo.currentSrc || vodVideo.src) &&
      vodActive &&
      !vodActive.classList.contains('hidden');
    const target = vodReady ? vodVideo : liveVideo;
    if (!target) return;
    if (action === 'play') target.play().catch(() => {});
    else if (action === 'pause') target.pause();
    else if (action === 'toggle') {
      if (target.paused) target.play().catch(() => {});
      else target.pause();
    } else if (action === 'stop') {
      target.pause();
    } else if (action === 'ff' && Number.isFinite(target.duration) && target.duration > 0) {
      target.currentTime = Math.min(target.duration, target.currentTime + 15);
    } else if (action === 'rw' && Number.isFinite(target.duration) && target.duration > 0) {
      target.currentTime = Math.max(0, target.currentTime - 15);
    }
  };

  document.addEventListener('keydown', (e) => {
    const key = e.key;
    const code = e.keyCode;
    const active = document.activeElement;
    const tag = (active && active.tagName) || '';
    const isTextField = tag === 'INPUT' || tag === 'TEXTAREA';

    // Alias de botón Atrás en controles Bluetooth/Android TV
    if (key === 'GoBack' || key === 'BrowserBack' || key === 'XF86Back') {
      if (typeof window.__nexoraBack === 'function' && window.__nexoraBack()) {
        e.preventDefault();
      }
      return;
    }

    // Zapping numérico directo (0-9 en control remoto de TV o teclado)
    if (!isTextField && tag !== 'SELECT' && !e.ctrlKey && !e.metaKey && !e.altKey && /^[0-9]$/.test(key)) {
      if (typeof onDigit === 'function') {
        e.preventDefault();
        onDigit(key);
        return;
      }
    }

    // Controles multimedia universales de control remoto TV
    if (key === 'MediaPlayPause' || code === 179 || code === 10252) {
      e.preventDefault();
      handleMediaVideo('toggle');
      return;
    }
    if (key === 'MediaPlay' || code === 415) {
      e.preventDefault();
      handleMediaVideo('play');
      return;
    }
    if (key === 'MediaPause' || code === 19) {
      e.preventDefault();
      handleMediaVideo('pause');
      return;
    }
    if (key === 'MediaStop' || code === 413) {
      e.preventDefault();
      handleMediaVideo('stop');
      return;
    }
    if (key === 'MediaFastForward' || code === 417) {
      e.preventDefault();
      handleMediaVideo('ff');
      return;
    }
    if (key === 'MediaRewind' || code === 412) {
      e.preventDefault();
      handleMediaVideo('rw');
      return;
    }

    // ChannelUp / ChannelDown dedicados en TV
    if (key === 'ChannelUp' || code === 427) {
      e.preventDefault();
      if (typeof onZap === 'function') onZap(-1);
      return;
    }
    if (key === 'ChannelDown' || code === 428) {
      e.preventDefault();
      if (typeof onZap === 'function') onZap(1);
      return;
    }

    // Navegación espacial 4-way D-Pad (flechas del control remoto)
    if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') {
      // Dejar que los campos de texto muevan el cursor horizontalmente
      if (isTextField && (key === 'ArrowLeft' || key === 'ArrowRight')) return;
      // Dejar que un <select> abierto use flechas arriba/abajo nativas
      if (tag === 'SELECT' && (key === 'ArrowUp' || key === 'ArrowDown')) return;

      enableTvMode();

      // En TV en Vivo en pantalla completa, Arriba/Abajo hace zapping directo si el HUD no está enfocado
      const liveFs = document.getElementById('livePlayerBox');
      if (
        liveFs &&
        (document.fullscreenElement === liveFs || liveFs.classList.contains('is-fs-active')) &&
        (key === 'ArrowUp' || key === 'ArrowDown') &&
        (!active || !active.closest('#liveFsHud'))
      ) {
        e.preventDefault();
        if (typeof onZap === 'function') onZap(key === 'ArrowDown' ? 1 : -1);
        return;
      }

      const scope = getActiveScope();
      const candidates = getFocusableElements(scope);
      const next = findNextSpatial(active, key, candidates);
      if (next) {
        e.preventDefault();
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
      }
      return;
    }

    // Botón OK / Enter en control remoto en tarjetas o enlaces
    if ((key === 'Enter' || code === 13) && active && active.getAttribute('role') === 'button') {
      e.preventDefault();
      active.click();
    }

    // Tecla Verde para pantalla completa rápida en TV
    if (code === 404 && typeof onToggleFullscreen === 'function') {
      e.preventDefault();
      onToggleFullscreen();
    }
  });

  // Si el usuario vuelve a usar mouse/touch, mantener todo igual de fluido
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.pointerType === 'mouse') {
      if (!isSmartTvEnvironment()) {
        document.documentElement.classList.remove('tv-mode');
      }
    }
  }, { passive: true });
}
