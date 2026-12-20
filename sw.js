/* ============================================================
 * ChronoRévision — Service Worker (PWA hors-ligne)
 * ============================================================ */
'use strict';

const CACHE_NAME = 'chronorevision-shell-v5';

// Fichiers locaux essentiels (chemins relatifs compatibles Netlify & GitHub Pages)
const LOCAL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png'
];

// Librairies CDN mises en cache au mieux pour fonctionner aussi hors-ligne
const CDN_ASSETS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js',
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Cache les fichiers locaux individuellement pour éviter l'échec global
    await Promise.all(
      LOCAL_ASSETS.map(async (url) => {
        try {
          const res = await fetch(url, { cache: 'reload' });
          if (res && res.ok && !res.redirected) await cache.put(url, res);
        } catch (_err) {
          // Ignorer silencieusement si un asset optionnel est temporairement indisponible
        }
      })
    );
    // Cache les librairies CDN en mode tolérant
    await Promise.all(
      CDN_ASSETS.map(async (url) => {
        try {
          const res = await fetch(url, { mode: 'cors' });
          if (res && res.ok) await cache.put(url, res);
        } catch (_err) {
          // Sera mis en cache au premier chargement réseau réussi
        }
      })
    );
    // Activation immédiate uniquement à la 1re installation ;
    // les mises à jour suivantes attendent le clic sur « Actualiser » (SKIP_WAITING).
    if (!self.registration.active) {
      await self.skipWaiting();
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith('chronorevision-') && key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

/* ------------------------------------------------------------
 * Notifications : Web Push (VAPID), clic, balayage
 * ------------------------------------------------------------ */
const LIVE_TIMER_TAG = 'chrono-live-timer';

// Réception d'un Push serveur (alertes pg_cron / test). Titre toujours fixe.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (_err) {
    try { data = { body: event.data ? event.data.text() : '' }; } catch (_e) { data = {}; }
  }
  const body = String(data.body || 'Nouvelle notification');
  const options = {
    body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: String(data.tag || 'chrono-push'),
    data: { url: String(data.url || './'), kind: String(data.kind || 'push') }
  };
  event.waitUntil(self.registration.showNotification('ChronoRévision', options));
});

// Clic : fermer la notification, ramener un onglet existant au premier plan ou ouvrir l'app
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const scopeUrl = new URL('./', self.registration.scope).href;
    // Respecte l'URL transportée par la notification, sans jamais sortir du scope de l'appli
    let targetUrl = scopeUrl;
    try {
      const rel = event.notification.data && event.notification.data.url;
      const candidate = new URL(String(rel || './'), scopeUrl).href;
      if (candidate.startsWith(scopeUrl)) targetUrl = candidate;
    } catch (_err) { /* repli : racine de l'appli */ }
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of all) {
      if (client.url && client.url.startsWith(scopeUrl) && 'focus' in client) {
        try {
          const focused = await client.focus();
          if (targetUrl !== scopeUrl && focused && 'navigate' in focused) {
            try { await focused.navigate(targetUrl); } catch (_e) { /* noop */ }
          }
          return focused;
        } catch (_err) { /* on tente l'ouverture */ }
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    return undefined;
  })());
});

// Balayage / suppression de la notification du minuteur : prévenir les onglets ouverts
self.addEventListener('notificationclose', (event) => {
  const notif = event.notification;
  if (!notif || notif.tag !== LIVE_TIMER_TAG) return;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of all) {
      try { client.postMessage({ type: 'LIVE_TIMER_NOTIF_DISMISSED' }); } catch (_err) { /* noop */ }
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_err) {
    return;
  }

  // Ne traiter que HTTP/HTTPS
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return;
  }

  // Ne JAMAIS intercepter ni mettre en cache les appels API / Realtime Supabase
  if (url.hostname.endsWith('.supabase.co') || url.hostname.endsWith('.supabase.in')) {
    return;
  }

  // Ne JAMAIS intercepter ni mettre en cache les vérifications de mise à jour (?vcheck=...)
  if (url.origin === self.location.origin && url.searchParams.has('vcheck')) {
    return;
  }

  // Navigation HTML : Network-first avec repli cache instantané hors-ligne
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const netRes = await fetch(req);
        if (netRes && netRes.ok && !netRes.redirected) {
          const copy1 = netRes.clone();
          const copy2 = netRes.clone();
          event.waitUntil(
            Promise.all([
              cache.put('./index.html', copy1),
              cache.put('./', copy2)
            ]).catch(() => {})
          );
        }
        return netRes;
      } catch (_err) {
        const cached =
          (await cache.match('./index.html')) ||
          (await cache.match(req)) ||
          (await cache.match('./'));
        if (cached) return cached;
        return new Response(
          '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ChronoRévision hors-ligne</title></head><body style="font-family:system-ui,sans-serif;padding:2rem;text-align:center;"><h1>ChronoRévision</h1><p>Hors-ligne. Reconnecte-toi une première fois pour mettre l\'application en cache.</p></body></html>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }
    })());
    return;
  }

  // Fichiers statiques locaux & CDN jsDelivr : Stale-while-revalidate
  const isSameOrigin = url.origin === self.location.origin;
  const isTrustedCdn = url.hostname === 'cdn.jsdelivr.net';
  if (!isSameOrigin && !isTrustedCdn) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req);

    const fetchPromise = fetch(req)
      .then((netRes) => {
        if (netRes && (netRes.ok || netRes.type === 'opaque')) {
          cache.put(req, netRes.clone()).catch(() => {});
        }
        return netRes;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(fetchPromise);
      return cached;
    }

    const netRes = await fetchPromise;
    return netRes || new Response('', { status: 504, statusText: 'Offline' });
  })());
});
