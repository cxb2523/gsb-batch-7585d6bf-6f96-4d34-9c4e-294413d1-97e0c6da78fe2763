/**
 * Component-level acceptance tests for PlayerScreen's continuity/resume fix.
 *
 * The real PlayerScreen is rendered with react-test-renderer; only the native
 * boundaries are mocked (react-native, react-native-video, navigation,
 * storage, theme, i18n). Quality parsing runs the REAL src/player modules
 * against a mocked fetch returning hand-built master playlists.
 *
 * These tests drive the actual button handlers / Video callbacks, so they
 * verify the wiring described by acceptance A1–A5, not just the helper
 * modules (which are covered by src/player/__tests__ and the Node harness
 * scripts/verify/verify-player.mjs).
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { PlayerScreen } from '../PlayerScreen';
import { buildResumeKey } from '../../player';

// Hand-written CJS mocks — require() keeps the raw exports (the mock modules
// set __esModule but do not provide a default export).
const RN = require('../../../test-support/rn-mock');
const navigationMock = require('../../../test-support/navigation-mock');
const videoMock = require('../../../test-support/video-mock');
const { store } = require('../../../test-support/memory-store');
const { saveSettings, getSettings } = require('../../../test-support/storage-index-mock');

jest.mock('react-native', () => require('../../../test-support/rn-mock'));
jest.mock('react-native-video', () => require('../../../test-support/video-mock'));
jest.mock('@react-navigation/native', () => require('../../../test-support/navigation-mock'));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
}));
jest.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      background: '#000000', surface: '#111111', border: '#333333',
      text: '#ffffff', primary: '#E53935', error: '#ff0000',
    },
  }),
}));
jest.mock('../../storage/Storage', () => require('../../../test-support/storage-mock'));
jest.mock('../../storage', () => require('../../../test-support/storage-index-mock'));
jest.mock('react-native-immersive-mode', () => ({
  default: { fullLayout: jest.fn(), setBarMode: jest.fn() },
}));

const { videoState } = videoMock;
const flush = (ms = 10) => new Promise((r) => setTimeout(r, ms));

// ── Playlist fixtures (fetch is mocked; URLs are synthetic but distinct) ─────
const S1_MASTER = 'https://source-a.example/server1/master.m3u8';
const S2_MASTER = 'https://source-b.example/server2/master.m3u8';
const S1_720 = 'https://source-a.example/server1/720p/index.m3u8';
const S1_1080 = 'https://source-a.example/server1/1080p/index.m3u8';
const S2_2160 = 'https://source-b.example/server2/2160p/index.m3u8';
const S2_720 = 'https://source-b.example/server2/720p/index.m3u8';

const s1MasterBody = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080
${S1_1080}
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720
${S1_720}
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=854x480
https://source-a.example/server1/480p/index.m3u8
`;
const s2MasterBody = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=3840x2160
${S2_2160}
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720
${S2_720}
`;
const mediaBody = `#EXTM3U
#EXTINF:10,
seg0.ts
#EXT-X-ENDLIST
`;

function installFetchMock(routes: Record<string, { body: string; delay?: number }>) {
  const mockFetch = jest.fn(async (input: any) => {
    const url: string = typeof input === 'string' ? input : input?.url;
    const route = routes[url];
    if (route?.delay) await flush(route.delay);
    const body = route ? route.body : mediaBody;
    return { ok: true, status: 200, text: async () => body };
  });
  (global as any).fetch = mockFetch;
  return mockFetch;
}

// ── Tree helpers ────────────────────────────────────────────────────────────
function collectText(children: any): string {
  if (children === null || children === undefined || typeof children === 'boolean') return '';
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(collectText).join('');
  if (typeof children === 'object' && 'props' in children) return collectText(children.props?.children);
  return '';
}

function textMatches(text: string, matcher: string | RegExp) {
  return typeof matcher === 'string' ? text.includes(matcher) : matcher.test(text);
}

/**
 * Find TouchableOpacity nodes whose label text matches. We start from matching
 * Text instances and climb to their nearest TouchableOpacity ancestor — this
 * avoids the modal backdrop Touchable (whose collected text contains every
 * option label) and avoids the findAll self-inclusion trap.
 */
function touchablesByText(root: any, matcher: string | RegExp) {
  const found = new Set<any>();
  for (const textNode of root.findAllByType(RN.Text)) {
    const text = collectText(textNode.props.children);
    if (!textMatches(text, matcher)) continue;
    let parent = textNode.parent;
    while (parent && parent.type !== RN.TouchableOpacity) {
      parent = parent.parent;
    }
    if (parent) found.add(parent);
  }
  return Array.from(found);
}

function texts(root: any): string[] {
  return root.findAllByType(RN.Text).map((n) => collectText(n.props.children));
}

async function press(node: any, waitMs = 20) {
  await act(async () => {
    node.props.onPress?.();
    await flush(waitMs);
  });
}

let renderer: any = null;

async function renderPlayer(params: any) {
  navigationMock.__setRouteParams(params);
  await act(async () => {
    renderer = TestRenderer.create(<PlayerScreen />);
    await flush(60); // let the quality parse promise chain settle
  });
  return renderer!.root;
}

async function fireVideo(callback: 'onLoad' | 'onProgress' | 'onEnd', payload: any, waitMs = 0) {
  await act(async () => {
    videoState.props?.[callback]?.(payload);
    if (waitMs) await flush(waitMs);
  });
}

beforeEach(() => {
  store.clear();
  videoState.seek.mockClear();
  videoState.props = null;
  navigationMock.__resetNavigationMocks();
});

afterEach(async () => {
  if (renderer) {
    await act(async () => {
      try { renderer!.unmount(); } catch { /* already unmounted */ }
      await flush(20);
    });
    renderer = null;
  }
  jest.restoreAllMocks();
});

// ── A1: quality switch restores the pre-switch moment after reload ───────────
test('A1 component: switching Auto → 720p at 120s re-seeks the child load to 120 and keeps the bar at 2:00', async () => {
  installFetchMock({ [S1_MASTER]: { body: s1MasterBody } });
  const root = await renderPlayer({ url: S1_MASTER, servers: [S1_MASTER], title: 'Component Movie' });

  expect(videoState.props.source.uri).toBe(S1_MASTER);

  // Initial master load + playback to 120s.
  await fireVideo('onLoad', { duration: 600 });
  await fireVideo('onProgress', { currentTime: 120, playableDuration: 600 });
  expect(texts(root)).toContain('02:00');

  // Open quality picker (badge label is the Auto option).
  const badges = touchablesByText(root, 'Auto');
  expect(badges.length).toBeGreaterThanOrEqual(1);
  await press(badges[0]);

  // Pick 720p → URI swaps to the child playlist.
  const options = touchablesByText(root, '720p');
  expect(options.length).toBe(1);
  await press(options[0], 30);
  expect(videoState.props.source.uri).toBe(S1_720);

  // Child playlist loads: onLoad re-asserts the pending 120s restore.
  videoState.seek.mockClear();
  await fireVideo('onLoad', { duration: 600 }, 600); // let 0/150/450ms seek retries run

  expect(videoState.seek).toHaveBeenCalledWith(120);
  expect(texts(root)).toContain('02:00');

  // Fresh child clock reports ~0 before the seek lands — bar must not jump.
  await fireVideo('onProgress', { currentTime: 0.1 });
  expect(texts(root).filter((t) => t === '00:00').length).toBe(0); // time row still pinned at 2:00

  // Seek arrival confirms and normal tracking resumes.
  await fireVideo('onProgress', { currentTime: 120.2 });
  expect(texts(root)).toContain('02:00');
});

// ── A2: rapid server switch — late server-1 parse cannot win ────────────────
test('A2 component: switching server1→server2 while server1 parse is slow leaves options/URI on server2', async () => {
  installFetchMock({
    [S1_MASTER]: { body: s1MasterBody, delay: 250 }, // server1's parse is the slow one
    [S2_MASTER]: { body: s2MasterBody },
  });
  const root = await renderPlayer({
    url: S1_MASTER,
    servers: [S1_MASTER, S2_MASTER],
    title: 'Race Title',
  });

  // Server1 parse still pending (250ms delay). Open the server picker via S1 badge.
  const serverBadge = touchablesByText(root, 'S1');
  expect(serverBadge.length).toBe(1);
  await press(serverBadge[0]);

  const server2Option = touchablesByText(root, /server 2/i);
  expect(server2Option.length).toBe(1);
  await press(server2Option[0]);

  // Wait out server1's delayed (late) resolution and server2's resolution.
  await act(async () => { await flush(500); });

  // activeUri must be server2's master (server1's late apply was dropped).
  expect(videoState.props.source.uri).toBe(S2_MASTER);

  // Quality options must be server2's (2160p/720p), never server1's 480p.
  const qualityBadge = touchablesByText(root, 'Auto');
  await press(qualityBadge[0]);
  const allTexts = texts(root);
  expect(allTexts.some((t) => t.includes('2160p'))).toBe(true);
  expect(allTexts.some((t) => t.includes('720p'))).toBe(true);
  expect(allTexts.some((t) => t.includes('480p'))).toBe(false);
});

// ── A3 + A4: per-source resume records, independent re-entry ───────────────
test('A3/A4 component: same title on two sources saves/reads isolated positions; re-entering source1 resumes at 300', async () => {
  installFetchMock({ [S1_MASTER]: { body: mediaBody }, [S2_MASTER]: { body: mediaBody } });
  const keyS1 = buildResumeKey({ title: 'Same Title', sourceUrl: S1_MASTER });
  const keyS2 = buildResumeKey({ title: 'Same Title', sourceUrl: S2_MASTER });

  // ── Session A: server/source 1 watched to 300s then unmount (flush save) ──
  let root = await renderPlayer({ url: S1_MASTER, servers: [S1_MASTER], title: 'Same Title' });
  await fireVideo('onLoad', { duration: 600 });
  await fireVideo('onProgress', { currentTime: 300 });
  await act(async () => { renderer!.unmount(); await flush(20); });
  renderer = null;

  expect(store.has(keyS1)).toBe(true);
  expect(store.has(keyS2)).toBe(false);
  expect(JSON.parse(store.get(keyS1)!).position).toBe(300);

  // ── Session B: same title, source 2 — must NOT see source1's record ──────
  root = await renderPlayer({ url: S2_MASTER, servers: [S2_MASTER], title: 'Same Title' });
  await fireVideo('onLoad', { duration: 600 });
  expect(texts(root)).not.toContain('resume_toast');
  expect(store.has(keyS2)).toBe(false);

  await fireVideo('onProgress', { currentTime: 120 });
  await act(async () => { renderer!.unmount(); await flush(20); });
  renderer = null;

  expect(store.has(keyS2)).toBe(true);
  expect(JSON.parse(store.get(keyS2)!).position).toBe(120);
  expect(JSON.parse(store.get(keyS1)!).position).toBe(300);

  // ── Session C: re-enter source 1 → auto-resume at 300 and seek there ──────
  videoState.seek.mockClear();
  root = await renderPlayer({ url: S1_MASTER, servers: [S1_MASTER], title: 'Same Title' });
  await fireVideo('onLoad', { duration: 600 }, 600);
  expect(videoState.seek).toHaveBeenCalledWith(300);
  expect(texts(root)).toContain('resume_toast'); // auto-resume toast (t returns the i18n key)
  expect(texts(root)).toContain('05:00'); // 300s
});

// ── A5: near-end record is cleared on load and playback starts fresh ─────────
test('A5 component: a 96%-watched record is deleted on entry with no resume prompt/toast', async () => {
  installFetchMock({ [S1_MASTER]: { body: mediaBody } });
  const keyS1 = buildResumeKey({ title: 'Ending Movie', sourceUrl: S1_MASTER });
  store.set(keyS1, JSON.stringify({ position: 576, duration: 600, savedAt: 1 }));

  const root = await renderPlayer({ url: S1_MASTER, servers: [S1_MASTER], title: 'Ending Movie' });
  await fireVideo('onLoad', { duration: 600 });

  expect(store.has(keyS1)).toBe(false);
  expect(texts(root)).not.toContain('resume_toast');
  expect(texts(root)).not.toContain('continue_watching');
});

// ── Resume prompt (askBeforeResume=ON): Resume seeks; Start over deletes ────
test('A4 prompt: choosing Resume seeks to the saved position; Start Over clears the record and seeks 0', async () => {
  installFetchMock({ [S1_MASTER]: { body: mediaBody } });
  saveSettings({ ...getSettings(), askBeforeResume: true });
  const keyS1 = buildResumeKey({ title: 'Prompt Movie', sourceUrl: S1_MASTER });
  store.set(keyS1, JSON.stringify({ position: 240, duration: 600, savedAt: 1 }));

  // First session: prompt → Resume.
  let root = await renderPlayer({ url: S1_MASTER, servers: [S1_MASTER], title: 'Prompt Movie' });
  await fireVideo('onLoad', { duration: 600 });
  expect(texts(root)).toContain('continue_watching');

  videoState.seek.mockClear();
  const resumeBtn = touchablesByText(root, /resume/).find((n) => collectText(n.props.children).includes('resume'));
  expect(resumeBtn).toBeTruthy();
  await press(resumeBtn!, 600);
  expect(videoState.seek).toHaveBeenCalledWith(240);
  expect(store.has(keyS1)).toBe(true); // resuming does not delete the record

  await act(async () => { renderer!.unmount(); await flush(20); });
  renderer = null;

  // Second session: prompt → Start over.
  root = await renderPlayer({ url: S1_MASTER, servers: [S1_MASTER], title: 'Prompt Movie' });
  await fireVideo('onLoad', { duration: 600 });
  const startOverBtn = touchablesByText(root, 'start_over');
  expect(startOverBtn.length).toBe(1);
  videoState.seek.mockClear();
  await press(startOverBtn[0], 600);
  expect(store.has(keyS1)).toBe(false);
  expect(videoState.seek).toHaveBeenCalledWith(0);
});

// ── Requirement 4 (end): onEnd clears the active source record ──────────────
test('end-of-playback clears the current source resume record', async () => {
  installFetchMock({ [S1_MASTER]: { body: mediaBody } });
  const keyS1 = buildResumeKey({ title: 'Finish Movie', sourceUrl: S1_MASTER });
  const root = await renderPlayer({ url: S1_MASTER, servers: [S1_MASTER], title: 'Finish Movie' });
  await fireVideo('onLoad', { duration: 600 });
  await fireVideo('onProgress', { currentTime: 599 });
  // Simulate the periodic/unmount save having written a near-end record...
  store.set(keyS1, JSON.stringify({ position: 599, duration: 600 }));
  // ...then playback actually ends.
  await fireVideo('onEnd', {});
  expect(store.has(keyS1)).toBe(false);
  expect(texts(root)).toContain('Finish Movie');
});
