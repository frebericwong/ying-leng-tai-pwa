const SHELL_CACHE = 'ying-leng-tai-shell-v3.2.0';
const AI_CACHE = 'ying-leng-tai-ai-v3.0.0';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/pwa-install.js',
  './js/imu-sensor.js',
  './js/cv-engine.js',
  './js/coach-rules.js',
  './js/audio-coach.js',
  './js/sim-scene.js',
  './js/photo-vault.js',
  './js/ar-hud.js',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/icon.svg',
  './icons/install-qr.svg',
  './icons/favicon-32.png',
  './vendor/mediapipe/vision_bundle.mjs'
];

// MediaPipe Tasks Vision 1.4.0 ships vision_wasm_internal.* and vision_wasm_module_internal.*
const AI_OFFLINE_ASSETS = [
  './vendor/mediapipe/wasm/vision_wasm_internal.js',
  './vendor/mediapipe/wasm/vision_wasm_internal.wasm',
  './vendor/mediapipe/wasm/vision_wasm_module_internal.js',
  './vendor/mediapipe/wasm/vision_wasm_module_internal.wasm',
  './models/pose_landmarker_lite.task',
  './models/face_landmarker.task'
];

let warmingPromise = null;

function resolveAssetUrl(assetPath) {
  return new URL(assetPath, self.registration.scope).href;
}

function getAiAssetUrlSet() {
  return new Set(AI_OFFLINE_ASSETS.map(resolveAssetUrl));
}

async function broadcastProgress(payload) {
  const clients = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true
  });
  for (const client of clients) {
    client.postMessage({
      type: 'OFFLINE_CACHE_PROGRESS',
      ...payload
    });
  }
}

async function checkAiCacheStatus() {
  const cache = await caches.open(AI_CACHE);
  const total = AI_OFFLINE_ASSETS.length;
  let cached = 0;

  for (const asset of AI_OFFLINE_ASSETS) {
    const url = resolveAssetUrl(asset);
    const match = await cache.match(url, { ignoreSearch: true });
    if (match) cached += 1;
  }

  const ready = cached === total;
  await broadcastProgress({ cached, total, ready });
  return { cached, total, ready };
}

async function warmAiAssets() {
  if (warmingPromise) return warmingPromise;

  warmingPromise = (async () => {
    const cache = await caches.open(AI_CACHE);
    const total = AI_OFFLINE_ASSETS.length;
    const missingUrls = [];
    let cached = 0;

    for (const asset of AI_OFFLINE_ASSETS) {
      const url = resolveAssetUrl(asset);
      const existing = await cache.match(url, { ignoreSearch: true });
      if (existing) {
        cached += 1;
      } else {
        missingUrls.push(url);
      }
    }

    await broadcastProgress({
      cached,
      total,
      ready: cached === total
    });

    if (missingUrls.length === 0) {
      return { cached, total, ready: true };
    }

    try {
      for (const url of missingUrls) {
        const request = new Request(url, { credentials: 'same-origin' });
        const response = await fetch(request);
        if (!response || !response.ok) {
          throw new Error(`Failed to fetch ${url} (${response ? response.status : 'no response'})`);
        }
        await cache.put(request, response.clone());
        cached += 1;
        await broadcastProgress({
          cached,
          total,
          ready: cached === total
        });
      }
      return { cached, total, ready: cached === total };
    } catch (err) {
      await broadcastProgress({
        cached,
        total,
        ready: false,
        error: err && err.message ? err.message : 'AI asset cache failed'
      });
      return { cached, total, ready: false };
    } finally {
      warmingPromise = null;
    }
  })();

  return warmingPromise;
}

async function fetchWithTimeout(request, timeoutMs = 2500) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timerId = null;

  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      if (controller) {
        try {
          controller.abort();
        } catch (_) {}
      }
      reject(new Error('Network fetch timeout'));
    }, timeoutMs);
  });

  try {
    const fetchPromise =
      controller && request.mode !== 'navigate'
        ? fetch(request, { signal: controller.signal })
        : fetch(request);
    fetchPromise.catch(() => {});
    return await Promise.race([fetchPromise, timeoutPromise]);
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(
      APP_SHELL_ASSETS.map(async (p) => {
        const assetUrl = resolveAssetUrl(p);
        const req = new Request(assetUrl, { cache: 'reload' });
        const response = await fetch(req);
        if (!response || !response.ok) {
          throw new Error(`Failed to precache ${assetUrl} (${response ? response.status : 'no response'})`);
        }
        await cache.put(assetUrl, response);
      })
    );
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const validCaches = new Set([SHELL_CACHE, AI_CACHE]);
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => !validCaches.has(key))
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'WARM_AI_ASSETS') {
    event.waitUntil(warmAiAssets());
  } else if (data.type === 'CHECK_AI_CACHE') {
    event.waitUntil(checkAiCacheStatus());
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;

  const reqUrl = new URL(request.url);
  if (reqUrl.origin !== self.location.origin) return;

  const scopeUrl = new URL(self.registration.scope);
  if (!reqUrl.pathname.startsWith(scopeUrl.pathname)) return;

  const cleanUrl = `${reqUrl.origin}${reqUrl.pathname}`;
  const isAiAsset = getAiAssetUrlSet().has(cleanUrl);

  event.respondWith((async () => {
    if (isAiAsset) {
      const aiCache = await caches.open(AI_CACHE);
      const cachedAi =
        (await aiCache.match(request, { ignoreSearch: true })) ||
        (await caches.match(request, { ignoreSearch: true }));
      if (cachedAi) {
        return cachedAi;
      }

      const networkResponse = await fetch(request);
      if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
        await aiCache.put(cleanUrl, networkResponse.clone());
      }
      return networkResponse;
    }

    try {
      const networkResponse = await fetchWithTimeout(request, 2500);
      if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
        const shellCache = await caches.open(SHELL_CACHE);
        await shellCache.put(request, networkResponse.clone());
        return networkResponse;
      }
      const cachedFallback = await caches.match(request, { ignoreSearch: true });
      if (cachedFallback) {
        return cachedFallback;
      }
      return networkResponse;
    } catch (err) {
      const cachedResponse = await caches.match(request, { ignoreSearch: true });
      if (cachedResponse) {
        return cachedResponse;
      }
      if (request.mode === 'navigate') {
        const fallback =
          (await caches.match(resolveAssetUrl('./index.html'), { ignoreSearch: true })) ||
          (await caches.match(resolveAssetUrl('./'), { ignoreSearch: true }));
        if (fallback) return fallback;
      }
      throw err;
    }
  })());
});
