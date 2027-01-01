// Verkko ensin, välimuisti varalla: päivitykset näkyvät heti ja sovellus toimii ilman nettiä.
const CACHE = 'biisilista-v11';
const FILES = ['./', 'index.html', 'manual.html', 'peli.js', 'peli.css', 'firebase-config.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  // Poista vain tämän sovelluksen vanhat välimuistit (sama osoite on muillakin GitHub-sivuillasi)
  .then(ks => Promise.all(ks.filter(k => k.startsWith('biisilista-') && k !== CACHE).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  // cache: 'no-cache' = kysy aina palvelimelta, onko tiedosto muuttunut (GitHub Pages pitäisi muuten 10 min vanhaa kopiota)
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return r;
  }).catch(() => caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || Response.error())));
});
