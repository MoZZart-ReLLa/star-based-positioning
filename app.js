(() => {
  'use strict';

  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;

  navigator.serviceWorker.register('./sw.js').catch((error) => {
    console.error('Service Worker konnte nicht registriert werden:', error);
  });
})();
