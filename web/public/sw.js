// The service worker lets the page open with no connection, like an installed app. It keeps
// only the page itself: its HTML, scripts, styles and icons. The match shown offline is the
// copy the page keeps for itself (web/src/savedMatch.ts). The API and the live feed always
// go to the network.
const CACHE = 'krikbuzz-page-v1';
const KEPT = ['/', '/ball.svg', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(keepThePage().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' || KEPT.includes(url.pathname)) {
    // The newest copy when online, the kept one when not. The site is a single page.
    const key = request.mode === 'navigate' ? '/' : url.pathname;
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Only a real answer for that address is kept, never a 404 for a mistyped one.
          if (response.ok && url.pathname === key) keep(key, response.clone());
          return response;
        })
        .catch(() => caches.match(key).then((kept) => kept ?? Response.error())),
    );
  } else if (url.pathname.startsWith('/assets/')) {
    // An asset's name changes whenever its contents do, so a kept copy is never out of date.
    event.respondWith(
      caches.match(request).then(
        (kept) =>
          kept ??
          fetch(request).then((response) => {
            if (response.ok) keep(request, response.clone());
            return response;
          }),
      ),
    );
  }
});

/** Keep the page and every script and style it loads, so it can open offline. */
async function keepThePage() {
  const cache = await caches.open(CACHE);
  const page = await fetch('/', { cache: 'no-cache' });
  const html = await page.clone().text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
  await cache.put('/', page);
  await cache.addAll([...KEPT.slice(1), ...assets]);
}

function keep(key, response) {
  caches.open(CACHE).then((cache) => cache.put(key, response)).catch(() => {});
}
