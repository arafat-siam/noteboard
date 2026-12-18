// Retires the app's old offline copy. Until the app moved to /app/, its service worker lived
// here (/sw.js, scope "/") and would keep serving the old app at the site root. Browsers fetch
// this file to look for updates; this version deletes that old copy, removes itself and reloads
// the open pages, which then get the home page (and a Home Screen app is sent on to /app/).
// The app's own service worker is /app/sw.js (scope /app/), with separate caches: leave those.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const rootScope = self.registration.scope; // e.g. https://mynoteboard.vercel.app/
      for (const name of await caches.keys()) {
        // Workbox names its precache "workbox-precache-v2-<scope>"; only the root scope's goes.
        if (name.endsWith('-' + rootScope)) await caches.delete(name);
      }
      await self.registration.unregister();
      const windows = await self.clients.matchAll({ type: 'window' });
      for (const client of windows) client.navigate(client.url);
    })(),
  );
});
