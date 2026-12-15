// bibo.run — PWA Service Worker Registration & 1-Tap Home Screen Install Helper

let _registered = false;
let _deferredPrompt = null;

function isStandaloneMode() {
  return (
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true
  );
}

export function initPWA({ installButtonId = 'btn-install-pwa' } = {}) {
  if (_registered) return;
  _registered = true;

  // 1) Register Service Worker for instant launches & offline sprite/comic caching
  const canUseSW =
    'serviceWorker' in navigator &&
    (window.location.protocol === 'https:' ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1');

  if (canUseSW) {
    const register = () => {
      navigator.serviceWorker
        .register('./sw.js', { scope: './' })
        .then((reg) => {
          // If a new SW is waiting, activate it smoothly
          if (reg.waiting) {
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          }
          reg.addEventListener('updatefound', () => {
            const nw = reg.installing;
            if (!nw) return;
            nw.addEventListener('statechange', () => {
              if (nw.state === 'installed' && navigator.serviceWorker.controller) {
                nw.postMessage({ type: 'SKIP_WAITING' });
              }
            });
          });
        })
        .catch((err) => {
          console.warn('[PWA] Service Worker registration skipped:', err);
        });
    };

    if (document.readyState === 'complete') {
      register();
    } else {
      window.addEventListener('load', register, { once: true });
    }
  }

  // 2) Wire optional unobtrusive "INSTALL" pill on title screen when browser offers install
  const btn = document.getElementById(installButtonId);
  if (!btn || isStandaloneMode()) return;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    _deferredPrompt = e;
    btn.classList.remove('hidden');
  });

  btn.addEventListener('click', async () => {
    if (!_deferredPrompt) {
      btn.classList.add('hidden');
      return;
    }
    const promptEvt = _deferredPrompt;
    _deferredPrompt = null;
    // A BeforeInstallPromptEvent can only be used once — hide immediately so a dismissed prompt
    // never leaves an unresponsive button behind (a future beforeinstallprompt re-shows it!).
    btn.classList.add('hidden');
    try {
      await promptEvt.prompt();
      await promptEvt.userChoice;
    } catch {
      // ignore user/browser dismissal errors
    }
  });

  window.addEventListener('appinstalled', () => {
    _deferredPrompt = null;
    btn.classList.add('hidden');
  });
}
