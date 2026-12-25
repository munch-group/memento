// The service worker serves the PAGE network-first (so an update shows on the next load, not the
// one after) and falls back to its cache offline or when the network is too slow. Everything else
// stays cache-first. Runs the real sw.js against fake caches/fetch.
import fs from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
const eq = (a, b, msg) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A === B) { pass++; console.log(`  ✓ ${msg}`); }
  else { fail++; console.log(`  ✗ ${msg}\n      expected ${B}\n      actual   ${A}`); }
};

const SRC = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const ORIGIN = 'http://127.0.0.1:8765';
const BASE = ORIGIN + '/';
const res = body => ({ ok: true, body, clone() { return res(body); } });

// net: url -> body | 'offline' | 'hang'. Cache keys are absolute URLs, like the real Cache API.
function boot({ net = {}, cached = {} } = {}) {
  const store = new Map(Object.entries(cached).map(([k, v]) => [new URL(k, BASE).href, res(v)]));
  const key = (r, ignoreSearch) => {
    const u = new URL(typeof r === 'string' ? r : r.url, BASE);
    if (ignoreSearch) u.search = '';
    return u.href;
  };
  const cache = {
    async match(r, opts = {}) {
      const want = key(r, opts.ignoreSearch);
      for (const [k, v] of store) if (key(k, opts.ignoreSearch) === want) return v;
      return undefined;
    },
    async put(r, v) { store.set(key(r), v); },
    async addAll() {},
  };
  const fetches = [];
  const fetch = (url, opts) => {
    const u = typeof url === 'string' ? url : url.url;
    fetches.push({ url: u, cache: opts && opts.cache });
    const v = net[u];
    if (v === 'offline' || v === undefined) return Promise.reject(new TypeError('Failed to fetch'));
    if (v === 'hang') return new Promise(() => {});
    return Promise.resolve(res(v));
  };
  const handlers = {};
  const self = { location: { origin: ORIGIN }, addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {}, clients: { claim() {} } };
  vm.runInNewContext(SRC, {
    self, fetch, URL, Promise,
    caches: { open: async () => cache, match: (r, o) => cache.match(r, o), keys: async () => [], delete: async () => true },
    // The page timeout, compressed: these tests are about the order of events, not about 3 seconds.
    setTimeout: (fn, ms, ...a) => setTimeout(fn, Math.min(ms, 20), ...a), clearTimeout,
  });
  const request = async (path, mode = 'navigate') => {
    let p = null;
    handlers.fetch({ request: { url: new URL(path, BASE).href, mode }, respondWith(x) { p = x; } });
    if (!p) return 'not handled';
    try { return (await p).body; } catch (e) { return 'error: ' + e.message; }
  };
  return { request, fetches, store, tick: () => new Promise(r => setTimeout(r, 30)) };
}

const PAGE = BASE + 'memento.html';

console.log('\nThe page is network-first');
{
  const sw = boot({ net: { [PAGE]: 'NEW' }, cached: { './memento.html': 'OLD' } });
  eq(await sw.request('memento.html'), 'NEW', 'online: the new page, not the cached one (the whole point)');
  eq(sw.fetches[0].cache, 'no-cache', "...fetched with cache:'no-cache', so the browser's HTTP cache can't hand back a stale copy");
  await sw.tick();
  eq(sw.store.get(PAGE).body, 'NEW', '...and the cache is refreshed for offline use');
}
{
  const sw = boot({ net: { [BASE]: 'NEW-ROOT' }, cached: { './': 'OLD' } });
  eq(await sw.request('./'), 'NEW-ROOT', 'a navigation to the folder URL is the page too');
}

console.log('\nOffline or slow, the cached page');
{
  const sw = boot({ net: { [PAGE]: 'offline' }, cached: { './memento.html': 'OLD' } });
  eq(await sw.request('memento.html'), 'OLD', 'offline: the cached page');
}
{
  const sw = boot({ net: {}, cached: { './memento.html': 'OLD' } });
  eq(await sw.request('memento.html?clip=abc'), 'OLD', 'offline with a ?clip= query: still the cached page');
}
{
  const sw = boot({ net: { [PAGE]: 'hang' }, cached: { './memento.html': 'OLD' } });
  eq(await sw.request('memento.html'), 'OLD', 'network too slow: the cached page after the timeout');
}
{
  const sw = boot({ net: {}, cached: {} });
  eq(await sw.request('memento.html'), 'error: Failed to fetch', 'offline with nothing cached: the browser gets the network error');
}

console.log('\nEverything else stays cache-first');
{
  const sw = boot({ net: { [BASE + 'vendor/katex.min.js']: 'NEW' }, cached: { './vendor/katex.min.js': 'OLD' } });
  eq(await sw.request('vendor/katex.min.js', 'no-cors'), 'OLD', 'a vendored script comes from the cache');
  eq(sw.fetches.length, 0, '...without touching the network');
}
{
  const sw = boot({ net: { [BASE + 'icons/icon-192.png']: 'ICON' } });
  eq(await sw.request('icons/icon-192.png', 'no-cors'), 'ICON', 'not cached yet: fetched');
  await sw.tick();
  eq(sw.store.get(BASE + 'icons/icon-192.png').body, 'ICON', '...and cached');
}
{
  const sw = boot();
  eq(await sw.request('https://api.github.com/repos/x/y', 'cors'), 'not handled', 'GitHub API calls are left to the browser');
}

console.log('\nBuild stamps agree');
{
  const html = fs.readFileSync(new URL('../memento.html', import.meta.url), 'utf8');
  const app = html.match(/const APP_BUILD = '([^']+)'/)[1];
  const swv = SRC.match(/const CACHE_VERSION = '([^']+)'/)[1];
  eq(swv, app, 'sw.js CACHE_VERSION matches memento.html APP_BUILD');
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
