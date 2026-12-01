// Source-resolution cache tests: per-edition key isolation, miss TTL, in-flight de-duplication and the
// owned-catalogue editions map (the shape used by the offline sample).
import { installBrowserGlobals, mockFetch, jsonResponse, test, assert, eq, report } from './helpers.js';

installBrowserGlobals();
const { sourceFor, resolveKey, clearSourceCache, sourceCacheSize, ownedEditions, loadCatalog } = await import('../js/sources.js');

const m = { id: 999001, idMal: 999001, format: 'ONA', episodes: 2, status: 'RELEASING' };

function gatewayResponse(track) {
  return jsonResponse({
    available: true,
    src: `https://hls.example.test/${track}/master.m3u8`,
    provider: 'zoko',
    track,
    subtitles: [],
    segment: 10,
  });
}

await test('resolveKey includes the edition so sub/dub never share a cache entry', () => {
  const kSub = resolveKey(m, 1, 'sub');
  const kDub = resolveKey(m, 1, 'dub');
  assert(kSub.endsWith(':1:sub'), kSub);
  assert(kDub.endsWith(':1:dub'), kDub);
  assert(kSub !== kDub);
  // Episode is part of the key too.
  assert(resolveKey(m, 2, 'sub') !== kSub);
});

await test('same episode, two editions produce two independent resolutions', async () => {
  clearSourceCache();
  const fetchMock = mockFetch({
    '/zoko/best': (u) => gatewayResponse(new URL('http://x' + u).searchParams.get('track')),
  });
  const sub = await sourceFor(m, 1, 'sub');
  const dub = await sourceFor(m, 1, 'dub');
  eq(sub.src.includes('/sub/'), true);
  eq(dub.src.includes('/dub/'), true);
  eq(sourceCacheSize(), 2, 'one cache entry per edition');
  const tracks = fetchMock.calls.map((c) => new URL('http://x' + c.url).searchParams.get('track'));
  assert(tracks.includes('sub') && tracks.includes('dub'));
  // A second call for each edition is served from cache (no extra fetch).
  const before = fetchMock.calls.length;
  await sourceFor(m, 1, 'sub');
  await sourceFor(m, 1, 'dub');
  eq(fetchMock.calls.length, before, 'cache hits perform no network');
  fetchMock.restore();
});

await test('a 404 (version missing) is cached separately from the available edition', async () => {
  clearSourceCache();
  const fetchMock = mockFetch({
    '/zoko/best': (u) => {
      const track = new URL('http://x' + u).searchParams.get('track');
      return track === 'dub' ? jsonResponse({ available: false }, 404) : gatewayResponse('sub');
    },
  });
  const sub = await sourceFor(m, 1, 'sub');
  const dub = await sourceFor(m, 1, 'dub');
  eq(!!sub, true);
  eq(dub, null, 'missing edition resolves to null');
  const calls = fetchMock.calls.length;
  eq(await sourceFor(m, 1, 'dub'), null, 'cached miss still null');
  eq(await sourceFor(m, 1, 'sub').then((s) => !!s), true, 'the other edition remains playable');
  eq(fetchMock.calls.length, calls, 'both answers cached independently');
  fetchMock.restore();
});

await test('transient failures are not cached and can be retried', async () => {
  clearSourceCache();
  let n = 0;
  const fetchMock = mockFetch({
    '/zoko/best': () => {
      n++;
      return n === 1 ? jsonResponse({ error: 'boom' }, 502) : gatewayResponse('sub');
    },
  });
  eq(await sourceFor(m, 1, 'sub'), null, 'first attempt fails');
  const retry = await sourceFor(m, 1, 'sub');
  eq(!!retry, true, 'retry succeeds because the failure was not cached');
  eq(n, 2);
  fetchMock.restore();
});

await test('concurrent calls for one edition de-duplicate to a single fetch', async () => {
  clearSourceCache();
  const fetchMock = mockFetch({ '/zoko/best': () => gatewayResponse('sub') });
  const [a, b, c] = await Promise.all([sourceFor(m, 1, 'sub'), sourceFor(m, 1, 'sub'), sourceFor(m, 1, 'sub')]);
  eq(fetchMock.calls.length, 1, 'in-flight promise shared');
  eq(a.src, b.src);
  eq(b.src, c.src);
  fetchMock.restore();
});

await test('owned catalogue editions map: exact edition match, fallback absence, shared markers', async () => {
  // Point loadCatalog at in-memory fixtures by pre-seeding fetch for the two JSON files.
  const catalog = {
    featured: [],
    titles: {
      '999001': {
        episodes: {
          1: {
            intro: [2, 6],
            credits: 18,
            editions: {
              sub: { src: 'streams/sample/e01/sub/master.m3u8', subtitles: [{ lang: 'en', src: 'streams/sample/e01/sub/en.vtt' }] },
              dub: { src: 'streams/sample/e01/dub/master.m3u8', subtitles: [{ lang: 'en', src: 'streams/sample/e01/dub/en.vtt' }] },
            },
          },
          2: {
            editions: { sub: { src: 'streams/sample/e02/sub/master.m3u8', subtitles: [] } },
          },
        },
      },
    },
  };
  const fetchMock = mockFetch({
    'streams/catalog.json': () => jsonResponse(catalog),
    'streams/zoko.json': () => jsonResponse({ titles: {}, missing: [] }),
  });
  await loadCatalog();
  fetchMock.restore();

  const e1sub = await sourceFor(m, 1, 'sub');
  const e1dub = await sourceFor(m, 1, 'dub');
  eq(e1sub.src.includes('/sub/'), true);
  eq(e1dub.src.includes('/dub/'), true);
  eq(e1sub.intro[0], 2, 'shared intro marker inherited by the sub edition');
  eq(e1dub.credits, 18, 'shared credits marker inherited by the dub edition');
  eq(e1sub.track, 'sub');
  eq(e1dub.track, 'dub');

  const e2dub = await sourceFor(m, 2, 'dub');
  eq(e2dub, null, 'episode 2 has no dub edition → null, never a cross-edition leak');
  const e2sub = await sourceFor(m, 2, 'sub');
  eq(!!e2sub, true);

  const editions = ownedEditions(m, 1);
  assert(editions.includes('sub') && editions.includes('dub'));
  eq(ownedEditions(m, 2).includes('dub'), false);
});

await report();
