// API/customer responses never enter CacheStorage. Approved pages contain a client-only shell.
const STATIC_CACHE = 'mohd-crew-static-v2';
const PAGE_CACHE = 'mohd-crew-pages-v2';
const scopePath = new URL('.', self.location.href).pathname;
const workerPath = `${scopePath}sw.js`;
let pageGeneration = 0;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const shellPath = new RegExp(`^/(?:visits|routes)(?:/${UUID})?$`, 'i');
const offlinePage = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="theme-color" content="#f5f7fa">
<title>Connection unavailable · crew mobile</title><style>
:root{color-scheme:light dark;--bg:#f5f7fa;--card:#fff;--fg:#161c29;--muted:#506077;--line:#dce3ed;--blue:#0b56ca;--on-blue:#fff;--warm:#805010;--warm-bg:#fff2d9}
*{box-sizing:border-box}body{margin:0;min-height:100svh;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{width:min(100%,30rem);margin:0 auto;padding:max(2rem,env(safe-area-inset-top)) 1.25rem max(2rem,env(safe-area-inset-bottom))}
.brand{display:flex;align-items:center;gap:.6rem;font-size:.82rem;font-weight:650;letter-spacing:.01em;margin-bottom:clamp(2rem,10vh,5rem)}.brand b{letter-spacing:.16em;font-size:1rem}.brand span{color:var(--muted);border-left:1px solid var(--line);padding-left:.65rem}
.card{padding:1.5rem;border:1px solid var(--line);border-radius:20px;background:var(--card);box-shadow:0 8px 30px #12244408}
.symbol{width:3.5rem;height:3.5rem;display:grid;place-items:center;border-radius:16px;background:var(--warm-bg);color:var(--warm);margin-bottom:1.25rem}.symbol svg{width:1.75rem;height:1.75rem}
.eyebrow{display:flex;align-items:center;gap:.45rem;color:var(--warm);font-size:.78rem;font-weight:650;margin:0 0 .5rem}.dot{width:.4rem;height:.4rem;border-radius:50%;background:currentColor}
h1{font-size:clamp(1.6rem,6vw,1.9rem);line-height:1.2;letter-spacing:-.045em;margin:0 0 .8rem;font-weight:650}p{margin:0;color:var(--muted);font-size:.9rem}.actions{display:grid;gap:.65rem;margin-top:1.5rem}
a{display:flex;min-height:46px;align-items:center;justify-content:center;padding:.65rem .9rem;border-radius:10px;border:1px solid var(--line);color:var(--fg);text-decoration:none;font-size:.875rem;font-weight:650}a.primary{background:var(--blue);border-color:var(--blue);color:var(--on-blue)}a:focus-visible{outline:3px solid var(--blue);outline-offset:4px}.saved{display:grid;grid-template-columns:1fr 1fr;gap:.65rem}.hint{margin-top:1rem;font-size:.78rem}.foot{margin-top:1.25rem;text-align:center;font-size:.75rem}
@media(prefers-color-scheme:dark){:root{--bg:#11141a;--card:#191e28;--fg:#ecf0f7;--muted:#adbbcf;--line:#343d4c;--blue:#88b8ff;--on-blue:#13223b;--warm:#f3d092;--warm-bg:#3c2e19}.card{box-shadow:none}}
</style></head><body><main><div class="brand"><b>MOHD</b><span>crew mobile</span></div>
<section class="card" aria-labelledby="offline-heading"><div class="symbol" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m3 3 18 18M8.5 8.5A12.5 12.5 0 0 1 21 9M3 9a12.5 12.5 0 0 1 2.1-1.5M6.5 12.5a8 8 0 0 1 2.7-1.7M13.8 11a8 8 0 0 1 3.7 1.5M10 16a3 3 0 0 1 4 0M12 20h.01"/></svg></div>
<p class="eyebrow"><span class="dot" aria-hidden="true"></span>Connection unavailable</p><h1 id="offline-heading">Cannot connect to Crew</h1>
<p>This page isn't ready for offline use. Only previously opened pages and saved assignments are available offline.</p>
<nav class="actions" aria-label="Offline options"><a class="primary" href="">Try again</a><div class="saved"><a href="${scopePath}visits">Saved visits</a><a href="${scopePath}routes">Saved routes</a></div></nav>
<p class="hint">When you're connected, open the pages you need to make them available on this device.</p></section><p class="foot">Your connection may return in a moment.</p></main></body></html>`;

/** @param {string} path */
function isShellPath(path) {
  if (!path.startsWith(scopePath)) return false;
  const route = path.slice(scopePath.length - 1);
  return route === '/' || shellPath.test(route);
}
/** @param {URL} url */
function isStaticUrl(url) {
  if (url.origin !== self.location.origin || url.search || !url.pathname.startsWith(scopePath)) return false;
  const path = url.pathname.slice(scopePath.length - 1);
  return (
    /^\/_next\/static\/(?:chunks|media)\/[a-zA-Z0-9_./-]*[a-zA-Z0-9_-]{8,}\.(?:js|css|woff2?|ttf|otf|png|svg|ico|webp)$/.test(path)
    || ['/icon.svg', '/apple-icon.png'].includes(path));
}
/** @param {string} name @param {number} maximum */
async function prune(name, maximum) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - maximum)).map((key) => cache.delete(key)));
}
/** @param {string} name @param {Request|string} request @param {Response} response @param {number} maximum @param {number} [generation] */
async function store(name, request, response, maximum, generation = pageGeneration) {
  try {
    const cache = await caches.open(name);
    if (name === PAGE_CACHE && generation !== pageGeneration) return false;
    await cache.put(request, response);
    await prune(name, maximum);
    return true;
  } catch (error) {
    const allowed = ['QuotaExceededError', 'SecurityError', 'InvalidStateError', 'AbortError', 'TypeError', 'NotSupportedError', 'UnknownError'];
    const name = typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string'
      && allowed.includes(error.name) ? error.name : 'StorageError';
    console.warn(`Crew offline storage: ${name}`);
    return false;
  }
}
/** @param {BodyInit} body @param {Response} original @param {boolean} [immutable] */
function materializedResponse(body, original, immutable = false) {
  const headers = new Headers(original.headers);
  for (const name of ['Content-Encoding', 'Content-Length', 'Transfer-Encoding']) headers.delete(name);
  if (immutable) headers.delete('Vary');
  return new Response(body, { status: original.status, statusText: original.statusText, headers });
}
/** @param {string} address @param {AbortSignal} [signal] */
async function warmStatic(address, signal) {
  const url = new URL(address, self.location.origin);
  if (!isStaticUrl(url)) return;
  try {
    const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal });
    if (!response.ok || response.type === 'opaque') return;
    const body = await response.clone().arrayBuffer();
    if (body.byteLength > 5 * 1024 * 1024) return;
    await store(STATIC_CACHE, url.href, materializedResponse(body, response, true), 180);
    if (url.pathname.endsWith('.css')) {
      const css = new TextDecoder().decode(body);
      await Promise.allSettled(Array.from(css.matchAll(/url\(["']?([^)'"\s]+)["']?\)/g)).slice(0, 30)
        .map((match) => warmStatic(new URL(match[1], url).href, signal)));
    }
  } catch { /* Preserve the previous complete cache. */ }
}
/** @param {string} html */
async function preparedAssetsExist(html) {
  try {
    if (html.length > 2 * 1024 * 1024) return false;
    const staticCache = await caches.open(STATIC_CACHE);
    const assets = new Set(Array.from(html.matchAll(/(?:src|href)=["']([^"']+)["']/g), (match) => match[1]));
    for (const address of assets) {
      const url = new URL(address, self.location.origin);
      if (!isStaticUrl(url)) continue;
      const asset = await staticCache.match(url.href);
      if (!asset) return false;
      if (url.pathname.endsWith('.css')) {
        const css = await asset.text();
        for (const match of Array.from(css.matchAll(/url\(["']?([^)'"\s]+)["']?\)/g)).slice(0, 30)) {
          const font = new URL(match[1], url);
          if (isStaticUrl(font) && !await staticCache.match(font.href)) return false;
        }
      }
    }
    return true;
  } catch { return false; }
}
/** @param {string} path */
async function preparedPageExists(path) {
  try {
    const response = await (await caches.open(PAGE_CACHE)).match(new URL(path, self.location.origin).href);
    return Boolean(response?.headers.get('content-type')?.includes('text/html') && await preparedAssetsExist(await response.text()));
  } catch { return false; }
}
/** @param {string} path */
async function warmPage(path) {
  if (!isShellPath(path)) return { saved: false, reason: 'path' };
  const generation = pageGeneration;
  const signal = AbortSignal.timeout(8000);
  try {
    const response = await fetch(new URL(path, self.location.origin), {
      headers: { Accept: 'text/html' }, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
    });
    if (!response.ok) return { saved: false, reason: 'http' };
    if (!response.headers.get('content-type')?.includes('text/html')) return { saved: false, reason: 'content_type' };
    const html = await response.clone().text();
    if (html.length > 2 * 1024 * 1024) return { saved: false, reason: 'too_large' };
    const assets = new Set(Array.from(html.matchAll(/(?:src|href)=["']([^"']+)["']/g), (match) => match[1]));
    assets.add(`${scopePath}icon.svg`); assets.add(`${scopePath}apple-icon.png`);
    await Promise.allSettled(Array.from(assets).slice(0, 100).map((address) => warmStatic(address, signal)));
    if (generation !== pageGeneration) return { saved: false, reason: 'changed' };
    if (!await preparedAssetsExist(html)) {
      const saved = await preparedPageExists(path);
      return { saved, reason: saved ? 'ready' : 'storage' };
    }
    await store(PAGE_CACHE, new URL(path, self.location.origin).href, materializedResponse(html, response), 50, generation);
    const saved = generation === pageGeneration && await preparedPageExists(path);
    return { saved, reason: saved ? 'ready' : 'storage' };
  } catch {
    const saved = generation === pageGeneration && await preparedPageExists(path);
    return { saved, reason: saved ? 'ready' : 'network' };
  }
}

self.addEventListener('install', (event) => {
  if (!(event instanceof ExtendableEvent)) return;
  // Update the offline worker promptly without reloading pages or interrupting forms.
  if (typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope) {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('activate', (event) => {
  if (!(event instanceof ExtendableEvent)) return;
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('mohd-crew-') && name !== PAGE_CACHE && name !== STATIC_CACHE).map((name) => caches.delete(name)));
    await Promise.all([prune(PAGE_CACHE, 50), prune(STATIC_CACHE, 180)]);
    if (typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope) await self.clients.claim();
  })().catch(() => undefined));
});

self.addEventListener('message', (event) => {
  if (!(event instanceof ExtendableMessageEvent)) return;
  const source = event.source;
  if (source === null || !('url' in source) || typeof source.url !== 'string') return;
  try {
    const client = new URL(source.url);
    if (client.origin !== self.location.origin || !client.pathname.startsWith(scopePath)) return;
  } catch { return; }
  const data = /** @type {unknown} */ (event.data);
  if (typeof data !== 'object' || data === null || !('type' in data)) return;
  if (data.type === 'CREW_CLEAR_PAGE_CACHE') {
    pageGeneration += 1;
    event.waitUntil(caches.delete(PAGE_CACHE).then(() => { event.ports[0]?.postMessage({ cleared: true }); }));
  }
  if (data.type === 'CREW_WARM_PAGE' && 'path' in data && typeof data.path === 'string') {
    // Client.url is the document's creation URL; Next client navigation does not
    // change it. Origin validation above and warmPage's exact path allowlist apply.
    event.waitUntil(warmPage(data.path).then((result) => { event.ports[0]?.postMessage(result); }));
  }
});

self.addEventListener('fetch', (event) => {
  if (!(event instanceof FetchEvent)) return;
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('range')) return;
  if (url.search || request.headers.has('RSC') || request.headers.has('Next-Router-State-Tree')) return;
  const action = request.headers.get('X-Crew-Offline-Action');
  if (action === 'prepare' && isShellPath(url.pathname)) {
    event.respondWith(warmPage(url.pathname).then((result) => Response.json(result, { headers: { 'Cache-Control': 'no-store' } })));
    return;
  }
  if (action === 'clear' && url.pathname === workerPath) {
    pageGeneration += 1;
    event.respondWith(caches.delete(PAGE_CACHE).then(() => Response.json({ cleared: true }, { headers: { 'Cache-Control': 'no-store' } })));
    return;
  }
  if (request.mode === 'navigate' && !url.search && isShellPath(url.pathname)) {
    const generation = pageGeneration;
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok && !response.redirected && response.headers.get('content-type')?.includes('text/html')) {
          const html = await response.clone().text();
          if (generation === pageGeneration && html.length <= 2 * 1024 * 1024) event.waitUntil(store(PAGE_CACHE, url.href, new Response(html, {
            status: response.status, statusText: response.statusText, headers: response.headers,
          }), 50, generation));
        }
        return response;
      } catch {
        try { const cached = await (await caches.open(PAGE_CACHE)).match(url.href); if (cached) return cached; } catch { /* storage unavailable */ }
        return new Response(offlinePage, { status: 503, headers: {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        } });
      }
    })());
  } else if (isStaticUrl(url)) {
    event.respondWith((async () => {
      try { const cached = await (await caches.open(STATIC_CACHE)).match(request); if (cached) return cached; } catch { /* storage unavailable */ }
      const response = await fetch(request);
      if (response.ok && !response.redirected) {
        const copy = response.clone();
        event.waitUntil(copy.arrayBuffer().then((body) => body.byteLength <= 5 * 1024 * 1024
          ? store(STATIC_CACHE, request, response.clone(), 180) : undefined).catch(() => undefined));
      }
      return response;
    })());
  }
});
