'use strict';

const CACHE_PREFIX = 'position-';
const LEGACY_CACHE_PREFIX = 'offline-notes-';
const CACHE_NAME = `${CACHE_PREFIX}v65`;
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './calibration.js',
  './star_positioning.js',
  './sky_check.js',
  './gallery.js',
  './app.js',
  './manifest.webmanifest',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    await Promise.all(
      cacheNames
        .filter((name) => name !== CACHE_NAME && (
          name.startsWith(CACHE_PREFIX) || name.startsWith(LEGACY_CACHE_PREFIX)
        ))
        .map((name) => caches.delete(name)),
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigationen: immer frisch vom Netz, Offline-Fallback aus dem Cache
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const indexUrl = new URL('./index.html', self.registration.scope).href;
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(indexUrl, response.clone());
        return response;
      } catch (error) {
        return (await cache.match(indexUrl)) ||
          (await cache.match(new URL('./', self.registration.scope).href)) ||
          Response.error();
      }
    })());
    return;
  }

  // Assets: Network-First (Updates erscheinen sofort), Offline-Fallback aus dem Cache
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    } catch (error) {
      const cached = await cache.match(request);
      if (cached) return cached;
      throw error;
    }
  })());
});
