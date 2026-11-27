import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { isOfflinePagePath, prepareOfflinePage } from '../src/shared/offline/navigation-cache';

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const origin = 'https://crew.example.test';
const id = '08565396-8ab7-42f3-9b5a-cf2348fb0672';

class WorkerFetchEvent {
  response: Promise<Response> | undefined;
  constructor(readonly request: { url: string; method: string; mode: string; headers: Headers }) {}
  respondWith(response: Promise<Response>) { this.response = response; }
  waitUntil(promise: Promise<unknown>) { void promise.catch(() => undefined); }
}

class WorkerLifecycleEvent {
  private readonly operations: Promise<unknown>[] = [];
  waitUntil(operation: Promise<unknown>) { this.operations.push(operation); }
  async finished() { await Promise.all(this.operations); }
}

class WorkerClient { constructor(readonly url: string) {} }
class WorkerMessageEvent extends WorkerLifecycleEvent {
  constructor(readonly data: unknown, readonly source: unknown, readonly ports: { postMessage: (value: unknown) => void }[]) { super(); }
}

class MemoryCache {
  readonly entries = new Map<string, Response>();
  private key(request: Request | string) { return typeof request === 'string' ? request : request.url; }
  async keys() { return Array.from(this.entries.keys(), (url) => new Request(url)); }
  async match(request: Request | string) { return this.entries.get(this.key(request))?.clone(); }
  async delete(request: Request | string) { return this.entries.delete(this.key(request)); }
  async put(request: Request | string, response: Response) { this.entries.set(this.key(request), response.clone()); }
}

class MemoryCaches {
  readonly entries = new Map<string, MemoryCache>();
  async keys() { return Array.from(this.entries.keys()); }
  async delete(name: string) { return this.entries.delete(name); }
  async open(name: string) {
    const existing = this.entries.get(name);
    if (existing) return existing;
    const cache = new MemoryCache();
    this.entries.set(name, cache);
    return cache;
  }
}

function worker(overrides: { fetch?: (input: URL | { url: string }) => Promise<Response>; caches?: MemoryCaches; scope?: '/' | '/crew/' } = {}) {
  const listeners = new Map<string, (event: unknown) => void>();
  const lifecycle = { skippedWaiting: 0, claimedClients: 0 };
  class WorkerScope {
    readonly location = { origin, href: `${origin}${overrides.scope ?? '/'}sw.js` };
    readonly clients = { claim: () => { lifecycle.claimedClients++; return Promise.resolve(); } };
    addEventListener(type: string, listener: (event: unknown) => void) { listeners.set(type, listener); }
    skipWaiting() { lifecycle.skippedWaiting++; return Promise.resolve(); }
  }
  const context = createContext({
    self: new WorkerScope(), ServiceWorkerGlobalScope: WorkerScope, ExtendableEvent: WorkerLifecycleEvent,
    Client: WorkerClient, ExtendableMessageEvent: WorkerMessageEvent,
    URL, Response, Request, Headers, TextDecoder, AbortSignal, FetchEvent: WorkerFetchEvent,
    fetch: () => Promise.reject(new TypeError('Offline')),
    ...overrides,
  });
  runInContext(source, context);
  return { listeners, lifecycle, evaluate: (expression: string): unknown => { const value: unknown = runInContext(expression, context); return value; } };
}

void test('a worker update skips waiting, claims current clients and prunes only obsolete Crew caches', async () => {
  const caches = new MemoryCaches();
  await caches.open('mohd-crew-pages-v1');
  await caches.open('mohd-crew-static-v1');
  await caches.open('another-application');
  const pages = await caches.open('mohd-crew-pages-v2');
  for (let index = 0; index < 51; index++) await pages.put(`${origin}/visits?page=${index}`, new Response('shell'));
  const { listeners, lifecycle } = worker({ caches });
  const install = listeners.get('install');
  const activate = listeners.get('activate');
  assert.ok(install); assert.ok(activate);
  const installed = new WorkerLifecycleEvent();
  install(installed);
  await installed.finished();
  assert.equal(lifecycle.skippedWaiting, 1);
  const activated = new WorkerLifecycleEvent();
  activate(activated);
  await activated.finished();
  assert.equal(lifecycle.claimedClients, 1);
  assert.deepEqual((await caches.keys()).sort(), ['another-application', 'mohd-crew-pages-v2', 'mohd-crew-static-v2']);
  assert.equal((await pages.keys()).length, 50);
});

void test('page warm acknowledgement follows storage success, supports SPA navigation and reports quota failure', async () => {
  const caches = new MemoryCaches();
  const { listeners } = worker({ caches, fetch: () => Promise.resolve(new Response('<html>Loading shell</html>', {
    headers: { 'Content-Type': 'text/html' },
  })) });
  const handler = listeners.get('message');
  assert.ok(handler);
  const replies: unknown[] = [];
  const port = { postMessage: (value: unknown) => { replies.push(value); } };
  const prepared = new WorkerMessageEvent({ type: 'CREW_WARM_PAGE', path: '/routes' }, new WorkerClient(`${origin}/routes`), [port]);
  handler(prepared);
  assert.deepEqual(replies, []);
  await prepared.finished();
  assert.equal(JSON.stringify(replies.at(-1)), JSON.stringify({ saved: true, reason: 'ready' }));
  assert.ok(await (await caches.open('mohd-crew-pages-v2')).match(`${origin}/routes`));
  // Client.url remains the initial document URL after Next Link changes history.
  const changed = new WorkerMessageEvent({ type: 'CREW_WARM_PAGE', path: '/routes' }, new WorkerClient(`${origin}/visits`), [port]);
  handler(changed);
  await changed.finished();
  assert.equal(JSON.stringify(replies.at(-1)), JSON.stringify({ saved: true, reason: 'ready' }));
  const pageCache = await caches.open('mohd-crew-pages-v2');
  pageCache.put = () => Promise.reject(new DOMException('Full', 'QuotaExceededError'));
  const denied = new WorkerMessageEvent({ type: 'CREW_WARM_PAGE', path: '/routes' }, new WorkerClient(`${origin}/routes`), [port]);
  handler(denied);
  await denied.finished();
  assert.equal(JSON.stringify(replies.at(-1)), JSON.stringify({ saved: true, reason: 'ready' }));
  assert.ok(await pageCache.match(`${origin}/routes`));
  await pageCache.delete(`${origin}/routes`);
  const missing = new WorkerMessageEvent({ type: 'CREW_WARM_PAGE', path: '/routes' }, new WorkerClient(`${origin}/routes`), [port]);
  handler(missing);
  await missing.finished();
  assert.equal(JSON.stringify(replies.at(-1)), JSON.stringify({ saved: false, reason: 'storage' }));
});

void test('worker and client agree on approved shell paths; only hashed local assets qualify', () => {
  const { evaluate } = worker();
  for (const path of ['/', '/visits', '/routes', `/visits/${id}`, `/routes/${id}`, '/login', '/auth/me', '/api/visits', '/documents/secret', '/visits/not-a-uuid']) {
    assert.equal(evaluate(`isShellPath(${JSON.stringify(path)})`), isOfflinePagePath(path), path);
  }
  for (const path of ['/_next/static/chunks/049wl9h4ar8cr.js', '/_next/static/chunks/1mjgknnzjsoui.css',
    '/_next/static/media/Geist_Variable-s.p.2hh2rqmrrgs5n.woff2', '/icon.svg', '/apple-icon.png']) {
    assert.equal(evaluate(`isStaticUrl(new URL(${JSON.stringify(origin + path)}))`), true, path);
  }
  for (const url of [`${origin}/_next/static/chunks/app.js`, `${origin}/_next/static/chunks/049wl9h4ar8cr.js.map`,
    `${origin}/api/visits`, `${origin}/documents/private.pdf`, `${origin}/_next/static/chunks/049wl9h4ar8cr.js?token=secret`,
    'https://tile.openstreetmap.org/1/1/1.png', 'https://routing.openstreetmap.de/route/v1/driving/1,1;2,2']) {
    assert.equal(evaluate(`isStaticUrl(new URL(${JSON.stringify(url)}))`), false, url);
  }
});

void test('the preparation client validates bounded JSON and distinguishes an uncontrolled HTML response', async (t) => {
  let response = Response.json({ saved: true, reason: 'ready' });
  let requests = 0;
  t.mock.method(globalThis, 'fetch', (url: RequestInfo | URL, init?: RequestInit) => {
    requests++;
    assert.equal(url, '/routes');
    assert.equal(init?.method, 'GET');
    assert.equal(new Headers(init?.headers).get('X-Crew-Offline-Action'), 'prepare');
    assert.ok(init?.signal instanceof AbortSignal);
    return Promise.resolve(response);
  });
  assert.deepEqual(await prepareOfflinePage('/routes'), { saved: true, reason: 'ready' });
  response = new Response('<html>Uncontrolled shell</html>', { headers: { 'Content-Type': 'text/html' } });
  assert.deepEqual(await prepareOfflinePage('/routes'), { saved: false, reason: 'content_type' });
  response = Response.json({ saved: true, reason: 'network' });
  assert.deepEqual(await prepareOfflinePage('/routes'), { saved: false, reason: 'content_type' });
  response = Response.json({ saved: true, reason: 'unknown' });
  assert.deepEqual(await prepareOfflinePage('/routes'), { saved: false, reason: 'content_type' });
  const count = requests;
  assert.deepEqual(await prepareOfflinePage('/api/visits'), { saved: false, reason: 'path' });
  assert.equal(requests, count);
});

void test('same-origin fetch handshake prepares a SPA page and clears only page caches without message ports', async () => {
  const caches = new MemoryCaches();
  await caches.open('mohd-crew-static-v2');
  const { listeners } = worker({ caches, fetch: () => Promise.resolve(new Response('<html>Loading shell</html>', {
    headers: { 'Content-Type': 'text/html' },
  })) });
  const handler = listeners.get('fetch');
  assert.ok(handler);
  const prepare = new WorkerFetchEvent({ url: `${origin}/routes`, method: 'GET', mode: 'cors',
    headers: new Headers({ 'X-Crew-Offline-Action': 'prepare' }) });
  handler(prepare);
  assert.ok(prepare.response);
  const response = await prepare.response;
  const result: unknown = await response.json();
  assert.equal(JSON.stringify(result), JSON.stringify({ saved: true, reason: 'ready' }));
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.ok(await (await caches.open('mohd-crew-pages-v2')).match(`${origin}/routes`));
  const clear = new WorkerFetchEvent({ url: `${origin}/sw.js`, method: 'GET', mode: 'cors',
    headers: new Headers({ 'X-Crew-Offline-Action': 'clear' }) });
  handler(clear);
  assert.ok(clear.response);
  await clear.response;
  assert.equal(caches.entries.has('mohd-crew-pages-v2'), false);
  assert.equal(caches.entries.has('mohd-crew-static-v2'), true);
  const privateRequest = new WorkerFetchEvent({ url: `${origin}/api/visits`, method: 'GET', mode: 'cors',
    headers: new Headers({ 'X-Crew-Offline-Action': 'prepare' }) });
  handler(privateRequest);
  assert.equal(privateRequest.response, undefined);
});

void test('warm snapshots detach from network streams and remove stale encoding headers before cache.put', async () => {
  class NetworkResponse extends Response {}
  const caches = new MemoryCaches();
  const pageCache = await caches.open('mohd-crew-pages-v2');
  const assetCache = await caches.open('mohd-crew-static-v2');
  for (const cache of [pageCache, assetCache]) {
    const put = cache.put.bind(cache);
    cache.put = async (request, response) => {
      assert.equal(response instanceof NetworkResponse, false);
      assert.equal(response.headers.has('Content-Encoding'), false);
      assert.equal(response.headers.has('Content-Length'), false);
      assert.equal(response.headers.has('Transfer-Encoding'), false);
      await put(request, response);
    };
  }
  const html = '<html><script src="/_next/static/chunks/049wl9h4ar8cr.js"></script></html>';
  const { evaluate } = worker({ caches, fetch: (input) => {
    const url = input instanceof URL ? input : new URL(input.url);
    return Promise.resolve(new NetworkResponse(url.pathname === '/routes' ? html : 'asset', { headers: {
      'Content-Type': url.pathname === '/routes' ? 'text/html' : 'application/javascript',
      'Content-Encoding': 'gzip', 'Content-Length': '999', 'Transfer-Encoding': 'chunked', Vary: 'Accept-Encoding',
    } }));
  } });
  const result = await evaluate('warmPage("/routes")');
  assert.equal(JSON.stringify(result), JSON.stringify({ saved: true, reason: 'ready' }));
  assert.equal(await (await pageCache.match(`${origin}/routes`))?.text(), html);
  assert.equal((await assetCache.match(`${origin}/_next/static/chunks/049wl9h4ar8cr.js`))?.headers.has('Vary'), false);
});

void test('warm messages accept a same-origin browser Client shape and reject foreign or non-client sources', async () => {
  const caches = new MemoryCaches();
  let fetched = 0;
  const { listeners } = worker({ caches, fetch: () => {
    fetched++;
    return Promise.resolve(new Response('<html>Loading shell</html>', { headers: { 'Content-Type': 'text/html' } }));
  } });
  const handler = listeners.get('message');
  assert.ok(handler);
  const replies: unknown[] = [];
  const port = { postMessage: (value: unknown) => { replies.push(value); } };
  for (const source of [null, {}, { scriptURL: `${origin}/sw.js` }, { url: 42 }, { url: 'invalid' }, { url: 'https://foreign.test/visits' }]) {
    const event = new WorkerMessageEvent({ type: 'CREW_WARM_PAGE', path: '/routes' }, source, [port]);
    handler(event);
    await event.finished();
  }
  assert.equal(fetched, 0);
  assert.deepEqual(replies, []);
  const event = new WorkerMessageEvent({ type: 'CREW_WARM_PAGE', path: '/routes' }, { url: `${origin}/visits` }, [port]);
  handler(event);
  await event.finished();
  assert.equal(JSON.stringify(replies.at(-1)), JSON.stringify({ saved: true, reason: 'ready' }));
  assert.ok(await (await caches.open('mohd-crew-pages-v2')).match(`${origin}/routes`));
});

void test('preparing a visited HTML shell loads only approved hashed assets and supports offline reopening', async () => {
  const caches = new MemoryCaches();
  const requested: string[] = [];
  let offline = false;
  const html = `<html><head><script src="/_next/static/chunks/049wl9h4ar8cr.js"></script>
    <link href="/_next/static/chunks/1mjgknnzjsoui.css"><script src="/api/visits"></script>
    <link href="/documents/private.pdf"><img src="https://tile.openstreetmap.org/1/1/1.png"></head><body>Client loading shell</body></html>`;
  const { listeners, evaluate } = worker({ caches, fetch: async (input) => {
    if (offline) throw new TypeError('Offline');
    const url = input instanceof URL ? input : new URL(input.url);
    requested.push(url.href);
    if (url.pathname === '/visits') return new Response(html, { headers: { 'Content-Type': 'text/html' } });
    if (url.pathname.endsWith('.css')) return new Response('@font-face{src:url(../media/Geist.p.2hh2rqmrrgs5n.woff2)}');
    return new Response('Static asset');
  } });
  await evaluate('warmPage("/visits")');
  assert.ok(requested.includes(`${origin}/visits`));
  assert.ok(requested.includes(`${origin}/_next/static/media/Geist.p.2hh2rqmrrgs5n.woff2`));
  assert.equal(requested.some((url) => url.includes('/api/') || url.includes('/documents/') || url.includes('openstreetmap')), false);
  offline = true;
  const rechecked = await evaluate('warmPage("/visits")');
  assert.equal(JSON.stringify(rechecked), JSON.stringify({ saved: true, reason: 'ready' }));
  const unprepared = await evaluate('warmPage("/routes")');
  assert.equal(JSON.stringify(unprepared), JSON.stringify({ saved: false, reason: 'network' }));
  const handler = listeners.get('fetch');
  assert.ok(handler);
  const event = new WorkerFetchEvent({ url: `${origin}/visits`, method: 'GET', mode: 'navigate', headers: new Headers() });
  handler(event);
  assert.ok(event.response);
  const response = await event.response;
  assert.equal(response.status, 200);
  assert.equal(await response.text(), html);
  await (await caches.open('mohd-crew-static-v2')).delete(`${origin}/_next/static/media/Geist.p.2hh2rqmrrgs5n.woff2`);
  const incomplete = await evaluate('warmPage("/visits")');
  assert.equal(JSON.stringify(incomplete), JSON.stringify({ saved: false, reason: 'network' }));
});

void test('worker never intercepts API mutations, RSC responses, auth, private documents or external maps', () => {
  const { listeners } = worker();
  const handler = listeners.get('fetch');
  assert.ok(handler);
  const cases: { path: string; mode: string; method?: string; headers?: HeadersInit }[] = [
    { path: '/api/visits', mode: 'cors' }, { path: '/visits', method: 'POST', mode: 'navigate' },
    { path: '/visits?_rsc=abc', mode: 'cors' }, { path: '/visits', mode: 'cors', headers: { RSC: '1' } },
    { path: '/visits', mode: 'navigate', headers: { RSC: '1' } },
    { path: '/visits', mode: 'navigate', headers: { 'Next-Router-State-Tree': '[]' } },
    { path: '/login', mode: 'navigate' }, { path: '/documents/private.pdf', mode: 'navigate' },
    { path: 'https://tile.openstreetmap.org/1/1/1.png', mode: 'cors' },
  ];
  for (const item of cases) {
    const event = new WorkerFetchEvent({ url: new URL(item.path, origin).href, method: item.method ?? 'GET',
      mode: item.mode, headers: new Headers(item.headers) });
    handler(event);
    assert.equal(event.response, undefined, item.path);
  }
});

void test('an unprepared approved page has an explicit offline fallback instead of stale private HTML', async () => {
  const { listeners } = worker();
  const handler = listeners.get('fetch');
  assert.ok(handler);
  const event = new WorkerFetchEvent({ url: `${origin}/visits/${id}`, method: 'GET', mode: 'navigate', headers: new Headers() });
  handler(event);
  assert.ok(event.response);
  const response = await event.response;
  assert.equal(response.status, 503);
  assert.match(await response.text(), /Only previously opened pages/);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

void test('a mounted Crew worker serves its own shell and leaves Backoffice and Crew API requests on the network', async () => {
  const caches = new MemoryCaches();
  const { evaluate, listeners } = worker({ scope: '/crew/', caches });
  const handler = listeners.get('fetch');
  assert.ok(handler);

  assert.equal(evaluate('isShellPath("/crew/routes")'), true);
  assert.equal(evaluate('isShellPath("/routes")'), false);
  assert.equal(evaluate('isShellPath("/crew-other/routes")'), false);
  assert.equal(evaluate(`isStaticUrl(new URL("${origin}/crew/_next/static/chunks/049wl9h4ar8cr.js"))`), true);
  assert.equal(evaluate(`isStaticUrl(new URL("${origin}/_next/static/chunks/049wl9h4ar8cr.js"))`), false);
  for (const path of ['/routes', '/crew/api/crew/routes', '/crew/login']) {
    const event = new WorkerFetchEvent({ url: origin + path, method: 'GET', mode: 'navigate', headers: new Headers() });
    handler(event);
    assert.equal(event.response, undefined, path);
  }

  const navigation = new WorkerFetchEvent({ url: `${origin}/crew/routes`, method: 'GET', mode: 'navigate', headers: new Headers() });
  handler(navigation);
  assert.ok(navigation.response);
  const response = await navigation.response;
  assert.equal(response.status, 503);
  const fallback = await response.text();
  assert.match(fallback, /href="\/crew\/visits"/);
  assert.match(fallback, /href="\/crew\/routes"/);

  const pages = await caches.open('mohd-crew-pages-v2');
  await pages.put(`${origin}/crew/routes`, new Response('Cached Crew shell'));
  const saved = new WorkerFetchEvent({ url: `${origin}/crew/routes`, method: 'GET', mode: 'navigate', headers: new Headers() });
  handler(saved);
  assert.equal(await (await saved.response)?.text(), 'Cached Crew shell');

  const clear = new WorkerFetchEvent({ url: `${origin}/crew/sw.js`, method: 'GET', mode: 'cors',
    headers: new Headers({ 'X-Crew-Offline-Action': 'clear' }) });
  handler(clear);
  assert.ok(clear.response);
  await clear.response;
  assert.equal(caches.entries.has('mohd-crew-pages-v2'), false);
});
