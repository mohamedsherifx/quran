'use strict';
/* المصحف — service worker
   - shell: cache-first, so the app opens with no connection
   - audio: only the surahs the user downloaded; served from Cache Storage,
     with Range support so seeking works offline
*/
const SHELL = 'mushaf-shell-v28';
const AUDIO = 'mushaf-audio-v1';
const SHELL_FILES = [
  './', './index.html', './styles.css', './app.js', './data.js',
  './manifest.webmanifest', './icon-192.png', './icon-512.png', './favicon.svg',
  './fonts/noto-kufi-arabic-arabic.woff2', './fonts/noto-kufi-arabic-latin.woff2',
  './fonts/amiri-quran-arabic.woff2', './fonts/amiri-quran-latin.woff2',
  './fonts/amiri-quran-full.ttf',
  './mushaf.json', './timings.json'
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    // cache:'reload' bypasses the HTTP cache, so a fresh install never picks up
    // a stale copy of a file GitHub Pages is still serving from its own cache
    await c.addAll(SHELL_FILES.map(u => new Request(u, { cache: 'reload' })));
    self.skipWaiting();
  })());
});

self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== SHELL && k !== AUDIO).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'cdn.mp3quran.net') {
    e.respondWith(audioResponse(req));
    return;
  }
  if (url.origin === self.location.origin) {
    e.respondWith(shellResponse(req));
  }
});

async function audioResponse(req) {
  let cache;
  try { cache = await caches.open(AUDIO); } catch (err) { return fetch(req); }
  let hit = null;
  try { hit = await cache.match(req.url); } catch (err) {}
  if (!hit) return fetch(req);
  let blob;
  try { blob = await hit.blob(); } catch (err) { return fetch(req); }
  const range = req.headers.get('range');
  if (!range) {
    return new Response(blob, {
      status: 200,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(blob.size),
        'Accept-Ranges': 'bytes'
      }
    });
  }
  const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
  let start = m[1] ? parseInt(m[1], 10) : 0;
  let end = m[2] ? parseInt(m[2], 10) : blob.size - 1;
  if (!isFinite(start) || start < 0) start = 0;
  if (!isFinite(end) || end >= blob.size) end = blob.size - 1;
  if (start > end) return new Response('', { status: 416, headers: { 'Content-Range': 'bytes */' + blob.size } });
  const chunk = blob.slice(start, end + 1);
  return new Response(chunk, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': 'audio/mpeg',
      'Content-Length': String(chunk.size),
      'Content-Range': 'bytes ' + start + '-' + end + '/' + blob.size,
      'Accept-Ranges': 'bytes'
    }
  });
}

/* ---------------- daily wird reminder ---------------- */
async function wirdSettings() {
  try {
    const c = await caches.open('mushaf-meta');
    const r = await c.match('./wird.json');
    if (!r) return null;
    return await r.json();
  } catch (e) { return null; }
}
function dayKey(d) {
  const t = d || new Date();
  return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
}
async function maybeNotifyWird() {
  const w = await wirdSettings();
  if (!w || !w.on || !w.at) return;
  const now = new Date();
  const hm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  if (hm < w.at || w.last === dayKey(now)) return;
  w.last = dayKey(now);
  try {
    const c = await caches.open('mushaf-meta');
    await c.put('./wird.json', new Response(JSON.stringify(w), { headers: { 'Content-Type': 'application/json' } }));
  } catch (e) {}
  await self.registration.showNotification('وردك مستنيك', {
    body: 'لسه ما سمعتش ورد النهاردة. دوس تكمّل من حيث وقفت.',
    icon: 'icon-192.png', badge: 'icon-192.png', tag: 'wird', dir: 'rtl', lang: 'ar'
  });
}
self.addEventListener('periodicsync', e => {
  if (e.tag === 'wird') e.waitUntil(maybeNotifyWird());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) { try { await c.focus(); return; } catch (err) {} } }
    await clients.openWindow('./');
  })());
});

async function shellResponse(req) {
  let cache;
  try { cache = await caches.open(SHELL); } catch (err) { return fetch(req); }
  let hit = null;
  try { hit = await cache.match(req, { ignoreSearch: true }); } catch (err) {}
  if (hit) return hit;
  try {
    return await fetch(req);
  } catch (err) {
    if (req.mode === 'navigate') {
      const fallback = await cache.match('./index.html');
      if (fallback) return fallback;
    }
    return new Response('', { status: 504, statusText: 'offline' });
  }
}
