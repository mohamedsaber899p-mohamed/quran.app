const CACHE_PREFIX = 'site-pwa';
const CACHE_VERSION = 'v1';
const STATIC_CACHE = `${CACHE_PREFIX}-static-${CACHE_VERSION}`;
const RUNTIME_CACHE = `${CACHE_PREFIX}-runtime-${CACHE_VERSION}`;

// عدّل قائمة الملفات حسب مشروعك (استخدم مسارات نسبية ./ لتعمل على أي دومين أو GitHub Pages)
const PRECACHE_URLS = [
  './',
  './index.html',
  './offline.html',
  './manifest.json'
];

// الدومينات الخارجية المسموح تخزين استجاباتها (مثل الخطوط أو الـ APIs)
const ALLOWED_EXTERNAL_HOSTS = [
  // 'fonts.googleapis.com',
  // 'fonts.gstatic.com'
];

// أقصى عدد عناصر في كاش التشغيل لتجنب تضخم المساحة
const MAX_RUNTIME_ENTRIES = 120;

async function trimCache(cacheName, maxItems) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length <= maxItems) return;
  const excess = keys.length - maxItems;
  await Promise.all(keys.slice(0, excess).map(req => cache.delete(req)));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(STATIC_CACHE);
    // addAllSettled-like behavior: يخزن المتاح حتى لو ملف واحد ناقص
    await Promise.all(
      PRECACHE_URLS.map(async url => {
        try {
          const res = await fetch(new Request(url, { cache: 'reload' }));
          if (res.ok) await cache.put(url, res);
        } catch {
          // تجاهل الملف غير الموجود أثناء التثبيت
        }
      })
    );
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter(key => key.startsWith(`${CACHE_PREFIX}-`) && ![STATIC_CACHE, RUNTIME_CACHE].includes(key))
        .map(key => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

// استقبال أوامر من الصفحة (مثل تحديث فوري أو مسح الكاش)
self.addEventListener('message', event => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }

  if (data.type === 'CLEAR_ALL_CACHES') {
    event.waitUntil((async () => {
      const keys = await caches.keys();
      await Promise.all(keys.map(key => caches.delete(key)));
    })());
  }
});

// استراتيجية Network First مع بديل من الكاش وصفحة offline.html للصفحات
async function handleNavigation(request) {
  const runtimeCache = await caches.open(RUNTIME_CACHE);
  const staticCache = await caches.open(STATIC_CACHE);

  try {
    const networkResponse = await fetch(request);
    if (networkResponse && networkResponse.ok) {
      await runtimeCache.put(request, networkResponse.clone());
      await trimCache(RUNTIME_CACHE, MAX_RUNTIME_ENTRIES);
      return networkResponse;
    }
    throw new Error('Bad network response');
  } catch {
    return (
      (await runtimeCache.match(request, { ignoreSearch: true })) ||
      (await staticCache.match(request, { ignoreSearch: true })) ||
      (await staticCache.match('./offline.html')) ||
      (await staticCache.match('./index.html')) ||
      new Response('أنت غير متصل بالإنترنت', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      })
    );
  }
}

// استراتيجية Stale-While-Revalidate للأصول الثابتة (CSS / JS / صور / خطوط)
async function handleStaleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cachedResponse = await cache.match(request);

  const fetchPromise = fetch(request)
    .then(async networkResponse => {
      if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
        await cache.put(request, networkResponse.clone());
        await trimCache(cacheName, MAX_RUNTIME_ENTRIES);
      }
      return networkResponse;
    })
    .catch(() => null);

  return cachedResponse || (await fetchPromise) || Response.error();
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (!['http:', 'https:'].includes(url.protocol)) return;

  // تجاهل طلبات Chrome extensions أو البيانات الخاصة بالتحليلات إن رغبت
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  const isSameOrigin = url.origin === self.location.origin;
  const isAllowedExternal = ALLOWED_EXTERNAL_HOSTS.includes(url.hostname);

  if (isSameOrigin || isAllowedExternal) {
    event.respondWith(handleStaleWhileRevalidate(request, RUNTIME_CACHE));
  }
});
