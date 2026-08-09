// ==========================================================================
// SERVICE WORKER — offline support for the static app shell
//
// This app stores everything in localStorage and never calls a remote API,
// so there's no data-sync concern here — caching is purely about letting
// the HTML/CSS/JS/icons load without a network connection. Bump CACHE_NAME
// whenever any precached file changes, so the old cache gets cleaned up and
// the new files actually get fetched instead of serving stale ones forever.
// ==========================================================================

const CACHE_NAME = 'ledger-shell-v2';
const RUNTIME_CACHE = 'ledger-runtime-v1';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './assets/css/variables.css',
  './assets/css/layout.css',
  './assets/css/components.css',
  './assets/css/dashboard.css',
  './assets/css/wallet.css',
  './assets/css/transaction.css',
  './assets/css/animations.css',
  './assets/css/responsive.css',
  './assets/js/app.js',
  './assets/js/analytics.js',
  './assets/js/automationEngine.js',
  './assets/js/billEngine.js',
  './assets/js/budgetEngine.js',
  './assets/js/charts.js',
  './assets/js/debtEngine.js',
  './assets/js/goalEngine.js',
  './assets/js/lockEngine.js',
  './assets/js/reportEngine.js',
  './assets/js/settings.js',
  './assets/js/storage.js',
  './assets/js/transactionEngine.js',
  './assets/js/utilities.js',
  './assets/js/vendorLoader.js',
  './assets/js/walletEngine.js',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png',
  './assets/icons/favicon-32.png',
  './assets/icons/favicon-16.png',
];

// Third-party libraries the app can't function without, but which live on a
// CDN — cached opportunistically (best-effort; install doesn't fail if one
// of these can't be reached right now) rather than blocking install.
const CDN_ASSETS = [ 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css', 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.5.0/chart.umd.js', 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/Sortable/1.15.2/Sortable.min.js', ];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(APP_SHELL);
      // Best-effort: don't let a single unreachable CDN asset block install.
      await Promise.all(CDN_ASSETS.map(async (url) => {
        try { await cache.add(new Request(url, { mode: 'no-cors' })); } catch (e) { /* will be fetched at runtime instead */ }
      }));
      self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter(k => k !== CACHE_NAME && k !== RUNTIME_CACHE).map(k => caches.delete(k))
      );
      self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;

  if (req.method !== 'GET') return;

  const isCdn = CDN_ASSETS.some(
    url => req.url.split('?')[0] === url
  );

  if (isCdn) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(RUNTIME_CACHE);
        const cached = await cache.match(req);

        // Refresh in the background.
        const network = fetch(req)
          .then((res) => {
            if (res.ok || res.type === 'opaque') {
              cache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => null);

        return cached || network || Response.error();
      })()
    );

    return;
  }

  // App shell: cache first.
  event.respondWith(
    (async () => {
      const cached = await caches.match(req);

      if (cached) {
        return cached;
      }

      try {
        const res = await fetch(req);

        if (
          res.ok &&
          req.url.startsWith(self.location.origin)
        ) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(req, res.clone());
        }

        return res;
      } catch (e) {
        if (req.mode === 'navigate') {
          const shell = await caches.match('./index.html');

          if (shell) {
            return shell;
          }
        }

        throw e;
      }
    })()
  );
});

