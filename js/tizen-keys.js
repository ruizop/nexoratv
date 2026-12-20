// Puente de control remoto Samsung Tizen TV para nexoratv
// Se activa solo cuando corre dentro de una Smart TV Samsung Tizen.
(function () {
  if (typeof window === 'undefined' || !window.tizen || !window.tizen.tvinputdevice) return;
  try {
    ['ChannelUp', 'ChannelDown', 'MediaPlay', 'MediaPause', 'MediaStop', 'Info'].forEach((k) => {
      try { window.tizen.tvinputdevice.registerKey(k); } catch (_) {}
    });
  } catch (_) {}

  document.addEventListener('keydown', (e) => {
    // Tecla Return / Back en control Samsung (keyCode 10009)
    if (e.keyCode === 10009) {
      const openModal = document.querySelector('.modal:not(.hidden)');
      if (openModal) {
        e.preventDefault();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      } else {
        try { window.tizen.application.getCurrentApplication().exit(); } catch (_) {}
      }
    }
    // ChannelUp (427) / ChannelDown (428)
    if (e.keyCode === 427) {
      e.preventDefault();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    }
    if (e.keyCode === 428) {
      e.preventDefault();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    }
  });
})();
