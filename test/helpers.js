// Minimal browser globals so the app's ES modules can be imported and unit-tested under Node without a DOM.
// Tests opt into individual stubs; nothing here touches real storage or the network.
export function installBrowserGlobals() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
  if (!('navigator' in globalThis) || !globalThis.navigator) {
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
  }
  if (!globalThis.location) {
    globalThis.location = { href: 'http://localhost:5173/', hash: '' };
  }
  if (!('window' in globalThis)) {
    globalThis.window = globalThis;
    globalThis.window.devicePixelRatio = 1;
  }
  if (typeof globalThis.innerHeight !== 'number') globalThis.innerHeight = 900;
  if (typeof globalThis.innerWidth !== 'number') globalThis.innerWidth = 1600;
  if (!globalThis.matchMedia) globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  if (!globalThis.addEventListener) globalThis.addEventListener = () => {};
  if (!globalThis.dispatchEvent) globalThis.dispatchEvent = () => true;
  if (!globalThis.requestIdleCallback) globalThis.requestIdleCallback = (fn) => setTimeout(() => fn({ timeRemaining: () => 50 }), 0);
  return { store };
}

/** A controllable fetch mock: routes URL → handler, records calls, resolves on demand. */
export function mockFetch(routes = {}) {
  const calls = [];
  const pending = new Map();
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    calls.push({ url: u, opts });
    for (const [match, handler] of Object.entries(routes)) {
      if (u.includes(match)) {
        const res = await handler(u, opts);
        return res;
      }
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) };
  };
  return {
    calls,
    pending,
    restore() {
      delete globalThis.fetch;
    },
  };
}

export const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
  arrayBuffer: async () => new ArrayBuffer(0),
});

export const textResponse = (text, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => JSON.parse(text),
  text: async () => text,
  arrayBuffer: async () => new TextEncoder().encode(text).buffer,
});

let failures = 0;
let passes = 0;
export function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passes++;
      console.log(`  ✓ ${name}`);
    })
    .catch((err) => {
      failures++;
      console.error(`  ✗ ${name}\n    ${err?.stack || err}`);
    });
}

export function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
export const eq = (a, b, msg) => assert(Object.is(a, b), `${msg || 'eq'}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

export async function report() {
  console.log(`\n${passes} passing, ${failures} failing`);
  if (failures) process.exitCode = 1;
}
