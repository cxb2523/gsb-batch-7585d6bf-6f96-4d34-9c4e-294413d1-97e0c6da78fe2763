import { beforeEach, describe, expect, it, vi } from 'vitest';
import offscreenSource from '../public/offscreen.js?raw';

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const deferred = <T,>() => {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const mediaStream = () => {
  const track = { stop: vi.fn(), onended: null };
  return { getTracks: () => [track], getAudioTracks: () => [track], track };
};

let receive: (message: any, sender: any, response: Function) => void;
let getUserMedia: ReturnType<typeof vi.fn>, messages: any[];
// Every node the engine builds, in creation order, so tests can inspect one tab's chain:
// biquads are created 11-per-capture; the worklet is the shared output limiter.
let biquads: any[], worklets: any[];

beforeEach(async () => {
  messages = [];
  biquads = [];
  worklets = [];
  getUserMedia = vi.fn();
  const parameter = () => ({ value: 0, cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn() });
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: parameter(), frequency: parameter(), Q: parameter() });
  class Context {
    sampleRate = 48000;
    currentTime = 0;
    state = 'suspended';
    destination = node();
    audioWorklet = { addModule: vi.fn(async () => {}) };
    suspend = vi.fn(async () => {});
    resume = vi.fn(async () => {});
    createGain = node;
    createBiquadFilter = () => { const n = node(); biquads.push(n); return n; };
    createAnalyser = node;
    createChannelSplitter = node;
    createMediaStreamSource = node;
  }
  class Worklet {
    constructor() { worklets.push(this); }
    connect = vi.fn();
    port = { postMessage: vi.fn() };
  }
  // Run the shipped classic script, not a copy of its capture implementation. Only browser APIs
  // are replaced: these tests exercise message routing, pending promises, status and track cleanup.
  new Function('window', 'AudioWorkletNode', 'chrome', 'navigator', 'self', 'setInterval', 'setTimeout', 'console', offscreenSource)(
    { AudioContext: Context }, Worklet,
    { runtime: {
      getURL: (path: string) => path,
      onMessage: { addListener: (handler: typeof receive) => { receive = handler; } },
      sendMessage: async (message: any) => { messages.push(structuredClone(message)); }
    } },
    { mediaDevices: { getUserMedia } }, { addEventListener: vi.fn() }, vi.fn(), vi.fn(), { error: vi.fn(), log: vi.fn() }
  );
  await flush();
  messages = [];
});

const send = async (type: string, fields: Record<string, unknown> = {}) => {
  receive({ target: 'offscreen', type, ...fields }, {}, vi.fn());
  await flush();
};
const start = () => send('startCapture', { streamId: 'stream-1', tab: { id: 1, url: 'https://example.com/' } });

describe('offscreen pending capture lifecycle', () => {
  it('does not broadcast an acquisition error after that capture has been stopped', async () => {
    const request = deferred<ReturnType<typeof mediaStream>>();
    getUserMedia.mockReturnValueOnce(request.promise);
    await start();
    await send('stopCapture', { tabId: 1 });
    request.reject(new Error('Capture revoked')); await flush();
    expect(messages.some(m => m.type === 'engineError')).toBe(false);
  });

  it('does not let an older failed request mark a replacement capture as broken', async () => {
    const old = deferred<ReturnType<typeof mediaStream>>();
    const replacement = mediaStream();
    getUserMedia.mockReturnValueOnce(old.promise).mockResolvedValueOnce(replacement);
    await start();
    await start();
    old.reject(new Error('Old stream id expired')); await flush();
    expect(messages.some(m => m.type === 'engineError')).toBe(false);
    const response = vi.fn();
    receive({ target: 'offscreen', type: 'getStatus' }, {}, response); await flush();
    expect(response.mock.calls[0][0].tabs.map((tab: any) => tab.id)).toEqual([1]);
    expect(replacement.track.stop).not.toHaveBeenCalled();
  });

  it('still reports a failure for the current capture attempt', async () => {
    getUserMedia.mockRejectedValueOnce(new Error('Permission denied'));
    await start();
    expect(messages).toContainEqual({ type: 'engineError', where: 'getUserMedia for tab capture failed', error: 'Permission denied' });
  });

  it('stops a canceled stream that finishes acquiring after Stop', async () => {
    const request = deferred<ReturnType<typeof mediaStream>>();
    getUserMedia.mockReturnValueOnce(request.promise);
    await start();
    await send('stopCapture', { tabId: 1 });
    const stream = mediaStream();
    request.resolve(stream); await flush();
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(messages.filter(m => m.type === 'workspaceStatus').every(m => m.tabs.length === 0)).toBe(true);
  });
});

describe('offscreen per-tab bypass', () => {
  // One shaped band (index 0, +9 dB) is enough to watch; the other ten stay flat.
  const SHAPED = { eqFilters: [{ frequency: 100, gain: 9, q: 1 }], gain: 1 };
  const capture = async (id: number, settings: any = SHAPED) => {
    getUserMedia.mockResolvedValueOnce(mediaStream());
    await send('startCapture', { streamId: 'stream-' + id, tab: { id, url: `https://t${id}.example/` }, settings });
  };
  const filtersOf = (captureIndex: number) => biquads.slice(captureIndex * 11, captureIndex * 11 + 11);
  const lastStatus = () => messages.filter(m => m.type === 'workspaceStatus').pop();
  const pollStatus = async () => {
    const response = vi.fn();
    receive({ target: 'offscreen', type: 'getStatus' }, {}, response); await flush();
    return response.mock.calls[0][0];
  };

  it('glides the filters to flat on bypass and back to the stored curve on release', async () => {
    await capture(1);
    const filters = filtersOf(0);
    expect(filters[0].gain.value).toBe(9); // built from the saved curve

    await send('setBypass', { tabId: 1, on: true });
    // Every transition is a smoothed parameter glide, never a hard set or a rewire.
    for (const f of filters) expect(f.gain.setTargetAtTime).toHaveBeenCalledWith(0, 0, expect.any(Number));
    for (const f of filters) expect(f.disconnect).not.toHaveBeenCalled();
    // The status report carries the flag AND the untouched stored curve.
    expect(lastStatus().tabs[0].bypassed).toBe(true);
    expect(lastStatus().tabs[0].eqFilters[0].gain).toBe(9);

    await send('setBypass', { tabId: 1, on: false });
    expect(filters[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(9, 0, expect.any(Number));
    expect(lastStatus().tabs[0].bypassed).toBe(false);
  });

  it('stays smooth and consistent across repeated toggles, and never resets the shared limiter', async () => {
    await capture(1);
    const filters = filtersOf(0);
    const limiter = worklets[0];
    for (const on of [true, false, true, false, true, false]) await send('setBypass', { tabId: 1, on });
    // Six effective toggles, one smoothed re-target per filter each — and the limiter was
    // left alone throughout: its envelope must follow the glide, not snap to a reset.
    expect(filters[0].gain.setTargetAtTime.mock.calls).toHaveLength(6);
    expect(limiter.port.postMessage).not.toHaveBeenCalled();
    expect(messages.some(m => m.type === 'engineError')).toBe(false);
    expect(lastStatus().tabs[0].bypassed).toBe(false);
    // A duplicate message for the state the tab is already in is a no-op, not another glide.
    await send('setBypass', { tabId: 1, on: false });
    expect(filters[0].gain.setTargetAtTime.mock.calls).toHaveLength(6);
  });

  it('lets a resolved curve land while bypassed, but keeps it inaudible until release', async () => {
    await capture(1);
    await send('setBypass', { tabId: 1, on: true });
    const filters = filtersOf(0);
    await send('applySettings', { tabId: 1, eqFilters: [{ frequency: 100, gain: -6, q: 1 }], gain: 1 });
    // The stored curve tracks the edit; the audible gain holds at 0 dB.
    expect(filters[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, expect.any(Number));
    expect((await pollStatus()).tabs[0].eqFilters[0].gain).toBe(-6);
    // Lifting the bypass ramps to the curve that arrived DURING the bypass, not the old one.
    await send('setBypass', { tabId: 1, on: false });
    expect(filters[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(-6, 0, expect.any(Number));
  });

  it('does not survive the capture: a re-captured tab plays its saved curve un-bypassed', async () => {
    await capture(1);
    await send('setBypass', { tabId: 1, on: true });
    await send('stopCapture', { tabId: 1 });
    // Stopping the last capture clears the limiter's delay line and gain-reduction envelope,
    // so the next capture cannot inherit either.
    expect(worklets[0].port.postMessage).toHaveBeenCalledWith({ type: 'reset' });

    await capture(1); // same tab, fresh capture
    expect(lastStatus().tabs[0].bypassed).toBe(false);
    const fresh = filtersOf(1);
    expect(fresh[0].gain.value).toBe(9); // built from the saved curve, not held flat
    expect(fresh[0].gain.setTargetAtTime).not.toHaveBeenCalled(); // no leftover glide to unwind
  });

  it('isolates the mix: bypassing one tab leaves the other tab and the limiter untouched', async () => {
    await capture(1);
    await capture(2, { eqFilters: [{ frequency: 200, gain: -4, q: 1 }], gain: 1 });
    const other = filtersOf(1);
    await send('setBypass', { tabId: 1, on: true });
    // The other tab's chain is not re-targeted, and the shared limiter is not reset out
    // from under a tab that is still playing through it.
    for (const f of other) expect(f.gain.setTargetAtTime).not.toHaveBeenCalled();
    for (const f of other) expect(f.disconnect).not.toHaveBeenCalled();
    expect(worklets[0].port.postMessage).not.toHaveBeenCalled();
    const status = lastStatus();
    expect(status.tabs.find((t: any) => t.id === 1).bypassed).toBe(true);
    expect(status.tabs.find((t: any) => t.id === 2).bypassed).toBe(false);
    expect(status.tabs.find((t: any) => t.id === 2).eqFilters[0].gain).toBe(-4);
  });

  it('ignores a bypass message for a tab that is not captured', async () => {
    await capture(1);
    await send('setBypass', { tabId: 99, on: true });
    expect(messages.some(m => m.type === 'engineError')).toBe(false);
    expect(lastStatus().tabs[0].bypassed).toBe(false);
  });
});
