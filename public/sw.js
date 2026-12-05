/*
 * ClipAnything app-shell service worker.
 *
 * It caches only same-origin shell assets (HTML, JS, CSS, icons, fonts) so the
 * editor UI can reopen offline. Model weights, FFmpeg/ONNX WASM runtimes,
 * Hugging Face and online video resolvers are deliberately NOT cached here:
 * they are large, versioned by their providers and need network on first use.
 */
const CACHE_NAME = 'clipanything-shell-v1'
const scopeUrl = self.registration.scope

function shellUrls() {
  return [
    scopeUrl,
    new URL('index.html', scopeUrl).href,
    new URL('favicon.svg', scopeUrl).href,
    new URL('manifest.webmanifest', scopeUrl).href,
    new URL('fonts/NotoSansArabic.ttf', scopeUrl).href,
  ]
}

function isShellAsset(url) {
  if (url.origin !== self.location.origin) return false
  const path = url.pathname.toLowerCase()
  // Large WASM runtimes are loaded on demand and stay network-only.
  if (path.endsWith('.wasm')) return false
  return ['.html', '.js', '.css', '.svg', '.png', '.ttf', '.webmanifest', '.json']
    .some(extension => path.endsWith(extension))
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(shellUrls()))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith('clipanything-shell-') && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

async function cacheShellResponse(request, response) {
  if (response.ok && response.type === 'basic') {
    const cache = await caches.open(CACHE_NAME)
    await cache.put(request, response.clone())
  }
  return response
}

async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request)
    await cacheShellResponse(request, response)
    return response
  } catch {
    return (await caches.match(new URL('index.html', scopeUrl).href))
      || (await caches.match(scopeUrl))
      || Response.error()
  }
}

async function cacheFirstAsset(request) {
  const cached = await caches.match(request)
  if (cached) return cached
  const response = await fetch(request)
  await cacheShellResponse(request, response)
  return response
}

self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request))
  } else if (isShellAsset(url)) {
    event.respondWith(cacheFirstAsset(request))
  }
})
