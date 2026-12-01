// Prefetch cache tests: warm results are isolated by master URL (edition), tagged with edition/episode key,
// expire on TTL, and are invalidated when the viewer switches version or jumps episodes.
import { installBrowserGlobals, textResponse, test, assert, eq, report } from './helpers.js';

installBrowserGlobals();
globalThis.performance = globalThis.performance || { now: () => Date.now(), getEntriesByName: () => [] };
Object.defineProperty(globalThis.navigator, 'connection', { value: undefined, configurable: true, writable: true });

const prefetch = await import('../js/prefetch.js');
const { prefetchStream, warmedBitrate, invalidateWarm, warmEntries, ageWarmEntry } = prefetch;

const MASTER = (edition) =>
  [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720',
    `media-${edition}.m3u8`,
    '',
  ].join('\n');

const MEDIA = [
  '#EXTM3U',
  '#EXTINF:2.0,',
  'seg0.m4s',
  '#EXTINF:2.0,',
  'seg1.m4s',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

function routeFetch() {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('master.m3u8')) return textResponse(MASTER(/sub|dub/.exec(u)?.[0] || 'sub'));
    if (u.includes('media-')) return textResponse(MEDIA);
    if (u.endsWith('.m4s')) return textResponse('');
    return textResponse('', 404);
  };
}

await test('a warm entry records the edition and episode key it was fetched for', async () => {
  invalidateWarm();
  routeFetch();
  await prefetchStream('https://cdn.test/e01/sub/master.m3u8', { edition: 'sub', key: '1:1', segments: 1 });
  const entries = warmEntries();
  const meta = entries.get('https://cdn.test/e01/sub/master.m3u8');
  assert(meta, 'warm metadata stored');
  eq(meta.edition, 'sub');
  eq(meta.key, '1:1');
  eq(typeof warmedBitrate('https://cdn.test/e01/sub/master.m3u8', 0, { edition: 'sub', key: '1:1' }), 'number');
});

await test('different editions have different master URLs and never share a warm bitrate', async () => {
  invalidateWarm();
  routeFetch();
  const sub = 'https://cdn.test/ep1/sub/master.m3u8';
  const dub = 'https://cdn.test/ep1/dub/master.m3u8';
  await Promise.all([
    prefetchStream(sub, { edition: 'sub', key: '1:1' }),
    prefetchStream(dub, { edition: 'dub', key: '1:1' }),
  ]);
  assert(warmedBitrate(sub, 0, { edition: 'sub' }) > 0);
  assert(warmedBitrate(dub, 0, { edition: 'dub' }) > 0);
  // Asking the sub URL with the dub context must not match.
  eq(warmedBitrate(sub, 0, { edition: 'dub' }), null);
  eq(warmedBitrate(dub, 0, { edition: 'sub' }), null);
});

await test('invalidateWarm({edition}) drops only the other edition’s entries', async () => {
  invalidateWarm();
  routeFetch();
  await Promise.all([
    prefetchStream('https://cdn.test/a/sub/master.m3u8', { edition: 'sub', key: '1:1' }),
    prefetchStream('https://cdn.test/a/dub/master.m3u8', { edition: 'dub', key: '1:1' }),
  ]);
  invalidateWarm({ edition: 'dub' }); // viewer switched to dub: sub warm-up is now stale
  eq(warmedBitrate('https://cdn.test/a/sub/master.m3u8', 0, { edition: 'sub' }), null);
  assert(warmedBitrate('https://cdn.test/a/dub/master.m3u8', 0, { edition: 'dub' }) > 0, 'dub entry kept');
});

await test('invalidateWarm({key}) isolates warm-up across episode jumps', async () => {
  invalidateWarm();
  routeFetch();
  await prefetchStream('https://cdn.test/ep1/sub/master.m3u8', { edition: 'sub', key: '1:1' });
  await prefetchStream('https://cdn.test/ep2/sub/master.m3u8', { edition: 'sub', key: '1:2' });
  invalidateWarm({ key: '1:2' });
  eq(warmedBitrate('https://cdn.test/ep1/sub/master.m3u8', 0, { key: '1:1' }), null, 'old episode warm-up dropped');
});

await test('a stale slow prefetch cannot repopulate an invalidated entry', async () => {
  invalidateWarm();
  let resolveMedia;
  const gate = new Promise((r) => (resolveMedia = r));
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('master.m3u8')) return textResponse(MASTER('sub'));
    if (u.includes('media-')) {
      await gate;
      return textResponse(MEDIA);
    }
    return textResponse('');
  };
  const url = 'https://cdn.test/slow/sub/master.m3u8';
  const p = prefetchStream(url, { edition: 'sub', key: '1:1' });
  await new Promise((r) => setTimeout(r, 5));
  invalidateWarm(); // user switched away before the warm-up finished
  resolveMedia();
  await p;
  eq(warmEntries().has(url), false, 'late result discarded, cache stays empty');
});

await test('warmedBitrate ignores expired entries', async () => {
  invalidateWarm();
  routeFetch();
  const url = 'https://cdn.test/ttl/sub/master.m3u8';
  await prefetchStream(url, { edition: 'sub', key: '1:1' });
  assert(warmEntries().has(url), 'entry exists before expiry check');
  // Backdate the metadata beyond the 10-minute TTL.
  ageWarmEntry(url, 11 * 60 * 1000);
  eq(warmedBitrate(url, 0, { edition: 'sub' }), null, 'expired warm result not used');
});

await report();
