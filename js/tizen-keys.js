// Puente de control remoto Samsung Tizen TV para nexoratv
// Se activa solo cuando corre dentro de una Smart TV Samsung Tizen.
(function () {
  if (typeof window === 'undefined' || !window.tizen || !window.tizen.tvinputdevice) return;
  try {
    [
      'ChannelUp',
      'ChannelDown',
      'MediaPlay',
      'MediaPause',
      'MediaPlayPause',
      'MediaStop',
      'MediaFastForward',
      'MediaRewind',
      'ColorF1Green',
      'Info',
    ].forEach((k) => {
      try { window.tizen.tvinputdevice.registerKey(k); } catch (_) {}
    });
  } catch (_) {}

  document.addEventListener('keydown', (e) => {
    // Tecla Return / Back en control Samsung (keyCode 10009)
    if (e.keyCode === 10009) {
      e.preventDefault();
      if (typeof window.__nexoraBack === 'function' && window.__nexoraBack()) {
        return;
      }
      try { window.tizen.application.getCurrentApplication().exit(); } catch (_) {}
    }
  });
})();
