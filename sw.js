// Service worker — offline shell cache.
// CACHE_VERSION must match APP_BUILD in memento.html; bump both together.
const CACHE_VERSION = '2026-12-07.1';
const CACHE_NAME = 'memento-v' + CACHE_VERSION;

const SHELL = [
  './',
  './memento.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-180.png',
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap',
];

// How long the page may take from the network before the cached copy is shown instead. Long enough
// for a slow phone connection, short enough that no signal never means a blank screen.
const PAGE_TIMEOUT_MS = 3000;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k.startsWith('memento-v') && k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// The app itself: the page you navigate to (memento.html, or the folder URL that serves it).
function isPage(req, url) {
  return req.mode === 'navigate' || url.pathname.endsWith('/memento.html');
}

// Network-first for the page, so an update shows on the very next load instead of the one after
// (cache-first served the old page while it fetched the new one, so every change needed two
// reloads). cache:'no-cache' makes the browser revalidate with the server rather than answer from
// its own HTTP cache: the local server sends no Cache-Control and GitHub Pages sends max-age=600,
// so without it "network" could still be a stale copy. The cache is the fallback: offline, or
// slower than PAGE_TIMEOUT_MS — and a late response still refreshes the cache for next time.
async function pageNetworkFirst(req) {
  const cache = await caches.open(CACHE_NAME);
  // A navigate-mode Request can't be re-issued with options, so fetch by URL.
  const network = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(resp => {
    if (resp.ok) cache.put(req.url, resp.clone());
    return resp;
  });
  network.catch(() => {});   // a late failure after the cached copy was served is nobody's error
  // ignoreSearch: ?clip=… launches must still find the cached page offline. './memento.html' covers
  // the folder URL ('./') and any query when nothing was cached under the exact URL.
  const cached = () => cache.match(req, { ignoreSearch: true })
    .then(r => r || cache.match('./memento.html'))
    .then(r => r || caches.match(req, { ignoreSearch: true }));
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(resolve, PAGE_TIMEOUT_MS, 'timeout'); });
  try {
    const first = await Promise.race([network, timeout]);
    if (first !== 'timeout') return first;
    return (await cached()) || (await network);   // slow: cached copy now; nothing cached: keep waiting
  } catch (err) {
    const hit = await cached();                    // offline: the cached copy, or the browser's error
    if (hit) return hit;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Only cache same-origin requests and the Google Fonts CSS; let everything else (API calls, GitHub, etc.) go to network.
  const cacheable = url.origin === self.location.origin || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (!cacheable) return;

  if (url.origin === self.location.origin && isPage(e.request, url)) {
    e.respondWith(pageNetworkFirst(e.request));
    return;
  }

  // Everything else (vendored scripts, icons, fonts, images) stays cache-first: it changes rarely,
  // and a CACHE_VERSION bump replaces it.
  e.respondWith(
    caches.match(e.request).then(cached => {
      if (cached) return cached;
      return fetch(e.request).then(resp => {
        if (resp.ok) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then(c => c.put(e.request, clone));
        }
        return resp;
      });
    })
  );
});
