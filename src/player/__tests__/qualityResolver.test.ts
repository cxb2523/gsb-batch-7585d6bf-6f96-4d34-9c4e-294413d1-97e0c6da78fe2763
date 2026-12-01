import {
  parseM3u8Qualities,
  QualityResolutionController,
  resolveUrl,
} from '../qualityResolver';
import type { QualityOption } from '../types';

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080
1080/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720
720/index.m3u8
`;

const MEDIA = `#EXTM3U
#EXTINF:10,
seg0.ts
#EXT-X-ENDLIST
`;

function mockFetchOnce(body: string, url?: string) {
  return jest.fn(async (input: any) => {
    const requestedUrl = typeof input === 'string' ? input : input?.url;
    return {
      ok: true,
      status: 200,
      text: async () => (url && requestedUrl !== url ? '' : body),
    };
  }) as any;
}

describe('parseM3u8Qualities', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('parses variants, snaps tiers, sorts desc and resolves child URIs (A6)', async () => {
    const fetchImpl = mockFetchOnce(MASTER);
    const opts = await parseM3u8Qualities('https://cdn.example/master.m3u8', { fetchImpl });
    expect(opts.map((o) => o.value)).toEqual(['auto', '1080', '720']);
    expect(opts[1]).toMatchObject({ label: '1080p', resolution: 1080, uri: 'https://cdn.example/1080/index.m3u8' });
    expect(opts[2].uri).toBe('https://cdn.example/720/index.m3u8');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('media playlist without STREAM-INF yields Auto only', async () => {
    const opts = await parseM3u8Qualities('https://cdn.example/720/index.m3u8', {
      fetchImpl: mockFetchOnce(MEDIA),
    });
    expect(opts).toEqual([{ label: 'Auto', value: 'auto' }]);
  });

  test('falls back to Auto when fetch fails', async () => {
    const fetchImpl = jest.fn(async () => {
      throw new Error('network down');
    }) as any;
    const opts = await parseM3u8Qualities('https://cdn.example/master.m3u8', { fetchImpl });
    expect(opts).toEqual([{ label: 'Auto', value: 'auto' }]);
  });

  test('resolveUrl handles relative, root-absolute and absolute refs', () => {
    expect(resolveUrl('https://h/a/m.m3u8', '720/i.m3u8')).toBe('https://h/a/720/i.m3u8');
    expect(resolveUrl('https://h/a/m.m3u8', '/s2/i.m3u8')).toBe('https://h/s2/i.m3u8');
    expect(resolveUrl('https://h/a/m.m3u8', 'https://cdn/x.m3u8')).toBe('https://cdn/x.m3u8');
  });
});

describe('QualityResolutionController', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  test('delivers only the latest request outcome (A2 race)', async () => {
    let deliverSlow: ((o: QualityOption[]) => void) | null = null;
    const slowParse = jest.fn(
      (url: string) =>
        new Promise<QualityOption[]>((resolve) => {
          if (url.includes('server1')) deliverSlow = resolve;
          else resolve([{ label: 'Auto', value: 'auto' }, { label: '720p', value: '720' }]);
        }),
    );

    const controller = new QualityResolutionController();
    const outcomes: Array<{ masterUrl: string; quality: string }> = [];
    const deps = () => ({
      parse: slowParse,
      getSavedQuality: () => 'auto',
      onOutcome: (o: any) => outcomes.push({ masterUrl: o.masterUrl, quality: o.quality }),
    });

    const cancel1 = controller.resolve('s1', deps());
    const cancel2 = controller.resolve('s2', deps());
    await flush();

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].masterUrl).toBe('s2');

    // Late success from the superseded server1 must be dropped.
    deliverSlow?.([{ label: 'S1', value: '1080' }]);
    await flush();
    expect(outcomes).toHaveLength(1);

    cancel1();
    cancel2();
    controller.dispose();
  });

  test('cleanup cancellation prevents the outcome from firing', async () => {
    const controller = new QualityResolutionController();
    const outcomes: any[] = [];
    const cancel = controller.resolve('s1', {
      parse: () => new Promise((resolve) => setTimeout(() => resolve([{ label: 'Auto', value: 'auto' }]), 20)),
      getSavedQuality: () => 'auto',
      onOutcome: (o) => outcomes.push(o),
    });
    cancel(); // React effect cleanup on server switch/unmount
    await new Promise((r) => setTimeout(r, 40));
    expect(outcomes).toHaveLength(0);
    controller.dispose();
  });

  test('maps saved preference to the matching option or Auto', async () => {
    const controller = new QualityResolutionController();
    const outcomes: any[] = [];
    controller.resolve('s1', {
      parse: async () => [{ label: 'Auto', value: 'auto' }, { label: '720p', value: '720' }],
      getSavedQuality: () => '720',
      onOutcome: (o) => outcomes.push(o),
    });
    await flush();
    expect(outcomes[0].quality).toBe('720');
    expect(outcomes[0].options).toHaveLength(2);
    controller.dispose();
  });
});
