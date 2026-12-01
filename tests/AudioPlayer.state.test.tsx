import React from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import "@testing-library/jest-dom";
import { AudioPlayer } from "../src/components/AudioPlayer";

/**
 * A fake HTMLAudioElement that records listener registration and lets tests
 * drive media events synchronously.
 */
class MockAudio {
  static instances: MockAudio[] = [];

  src = "";
  currentTime = 0;
  duration = NaN;
  loop = false;
  volume = 1;
  muted = false;
  autoplay = false;
  crossOrigin: string | null = null;
  preload = "";
  playbackRate = 1;
  onabort = null;
  oncanplay = null;
  oncanplaythrough = null;
  ondurationchange = null;
  onemptied = null;
  onended = null;
  onerror = null;
  onloadeddata = null;
  onloadedmetadata = null;
  onloadstart = null;
  onpause = null;
  onplay = null;
  onplaying = null;
  onprogress = null;
  onratechange = null;
  onseeked = null;
  onseeking = null;
  onstalled = null;
  onsuspend = null;
  ontimeupdate = null;
  onvolumechange = null;
  onwaiting = null;

  play = vi.fn((): Promise<void> => Promise.resolve());
  pause = vi.fn((): void => undefined);

  private listeners = new Map<string, Set<(event: Event) => void>>();

  constructor() {
    MockAudio.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    const event = { type } as Event;
    this.listeners.get(type)?.forEach((listener) => listener(event));
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class MockAudioContext {
  static instances: MockAudioContext[] = [];

  decodeAudioData = vi.fn(
    async (
      buffer: ArrayBuffer & { __duration?: number }
    ): Promise<{ duration: number }> => ({
      duration: buffer.__duration ?? NaN,
    })
  );
  close = vi.fn(async (): Promise<void> => undefined);

  constructor() {
    MockAudioContext.instances.push(this);
  }
}

type FakeBlob = {
  __src: string;
  __duration?: number;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

let rafCallbacks: Map<number, FrameRequestCallback>;
let rafId: number;
let requestAnimationFrameMock: ReturnType<typeof vi.fn>;
let cancelAnimationFrameMock: ReturnType<typeof vi.fn>;
let pendingFetches: Map<
  string,
  Array<{
    resolve: (value: unknown) => void;
    reject: (reason?: unknown) => void;
  }>
>;
let autoResolveFetches: boolean;
let createObjectURLMock: ReturnType<typeof vi.fn>;
let revokeObjectURLMock: ReturnType<typeof vi.fn>;
const originalUrlDescriptors: Record<string, PropertyDescriptor | undefined> =
  {};

const SOURCE_DURATIONS: Record<string, number> = {
  "https://example.com/a.mp3": 30,
  "https://example.com/b.mp3": 45,
  "https://example.com/c.mp3": 60,
};

function makeResponse(src: string): {
  blob: () => Promise<FakeBlob>;
} {
  return {
    blob: async (): Promise<FakeBlob> => {
      const duration = SOURCE_DURATIONS[src];
      return {
        __src: src,
        __duration: duration,
        arrayBuffer: async () =>
          ({ __duration: duration } as unknown as ArrayBuffer),
      };
    },
  };
}

function runNextFrame(): void {
  const entries = Array.from(rafCallbacks.entries());
  for (const [id, callback] of entries) {
    rafCallbacks.delete(id);
    callback(0);
  }
}

function flushPromises(): Promise<void> {
  return act(async () => {
    for (let i = 0; i < 12; i++) {
      await Promise.resolve();
    }
  });
}

async function renderPlayer(src: string, props: Record<string, unknown> = {}) {
  const utils = render(
    <AudioPlayer src={src} width={350} visualise={false} {...props} />
  );
  return utils;
}

beforeEach(() => {
  MockAudio.instances = [];
  MockAudioContext.instances = [];
  pendingFetches = new Map();
  autoResolveFetches = true;
  rafCallbacks = new Map();
  rafId = 0;

  vi.stubGlobal("Audio", MockAudio as unknown as typeof Audio);
  vi.stubGlobal(
    "AudioContext",
    MockAudioContext as unknown as typeof AudioContext
  );

  requestAnimationFrameMock = vi.fn(
    (callback: FrameRequestCallback): number => {
      const id = ++rafId;
      rafCallbacks.set(id, callback);
      return id;
    }
  );
  cancelAnimationFrameMock = vi.fn((id: number): void => {
    rafCallbacks.delete(id);
  });
  vi.stubGlobal(
    "requestAnimationFrame",
    requestAnimationFrameMock as unknown as typeof requestAnimationFrame
  );
  vi.stubGlobal(
    "cancelAnimationFrame",
    cancelAnimationFrameMock as unknown as typeof cancelAnimationFrame
  );

  let objectUrlCounter = 0;
  createObjectURLMock = vi.fn(
    (object: Blob | MediaSource): string =>
      `blob:object-${
        (object as unknown as FakeBlob).__src
      }-${++objectUrlCounter}`
  );
  revokeObjectURLMock = vi.fn((): void => undefined);
  originalUrlDescriptors.createObjectURL = Object.getOwnPropertyDescriptor(
    URL,
    "createObjectURL"
  );
  originalUrlDescriptors.revokeObjectURL = Object.getOwnPropertyDescriptor(
    URL,
    "revokeObjectURL"
  );
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createObjectURLMock,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeObjectURLMock,
  });

  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL | Request): Promise<unknown> => {
      const src = String(input);
      if (autoResolveFetches) {
        return Promise.resolve(makeResponse(src));
      }
      return new Promise((resolve, reject) => {
        const list = pendingFetches.get(src) ?? [];
        list.push({ resolve, reject });
        pendingFetches.set(src, list);
      });
    })
  );

  // The component creates its element through the stubbed global constructor.
  MockAudio.instances = [];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const name of ["createObjectURL", "revokeObjectURL"] as const) {
    const descriptor = originalUrlDescriptors[name];
    if (descriptor) {
      Object.defineProperty(URL, name, descriptor);
    } else {
      delete (URL as unknown as Record<string, unknown>)[name];
    }
  }
});

function currentAudio(): MockAudio {
  const instance = MockAudio.instances[0];
  if (!instance) throw new Error("Audio element was not created");
  return instance;
}

describe("AudioPlayer source lifecycle", () => {
  test("changing src stops the old source and resets progress", async () => {
    const { rerender } = await renderPlayer("https://example.com/a.mp3");

    await waitFor(() => {
      expect(currentAudio().src).toMatch(
        /^blob:object-https:\/\/example.com\/a.mp3/
      );
    });
    const audioElement = currentAudio();

    // Start playback and move the playhead forward through one animation frame.
    fireEvent.click(
      document.querySelector('[data-testid="play-pause"]') as Element
    );
    await flushPromises();
    expect(audioElement.play).toHaveBeenCalledTimes(1);

    audioElement.currentTime = 5;
    act(() => {
      runNextFrame();
    });
    expect(
      document.querySelectorAll('[data-testid="timer"]')[0]
    ).toHaveTextContent("00:05");

    // Switch source: playback must stop and the clock must reset right away.
    rerender(
      <AudioPlayer
        src="https://example.com/b.mp3"
        width={350}
        visualise={false}
      />
    );
    await flushPromises();

    expect(audioElement.pause).toHaveBeenCalled();
    expect(
      document.querySelector('[data-testid="play-pause"]')
    ).toHaveAttribute("title", "Play");
    expect(
      document.querySelectorAll('[data-testid="timer"]')[0]
    ).toHaveTextContent("00:00");

    await waitFor(() => {
      expect(audioElement.src).toMatch(
        /^blob:object-https:\/\/example.com\/b.mp3/
      );
    });

    // The superseded source must not restart playback by itself.
    expect(audioElement.play).toHaveBeenCalledTimes(1);
    expect(
      document.querySelectorAll('[data-testid="timer"]')[0]
    ).toHaveTextContent("00:00");
  });

  test("rapid consecutive src changes keep only the last source", async () => {
    autoResolveFetches = false;

    const { rerender } = await renderPlayer("https://example.com/a.mp3");
    rerender(
      <AudioPlayer
        src="https://example.com/b.mp3"
        width={350}
        visualise={false}
      />
    );
    rerender(
      <AudioPlayer
        src="https://example.com/c.mp3"
        width={350}
        visualise={false}
      />
    );

    expect(fetch).toHaveBeenCalledTimes(3);
    expect(pendingFetches.get("https://example.com/a.mp3")).toHaveLength(1);
    expect(pendingFetches.get("https://example.com/b.mp3")).toHaveLength(1);
    expect(pendingFetches.get("https://example.com/c.mp3")).toHaveLength(1);

    // Resolve out of order: the newest source lands first, then the stale ones.
    act(() => {
      pendingFetches
        .get("https://example.com/c.mp3")![0]
        .resolve(makeResponse("https://example.com/c.mp3"));
      pendingFetches
        .get("https://example.com/b.mp3")![0]
        .resolve(makeResponse("https://example.com/b.mp3"));
      pendingFetches
        .get("https://example.com/a.mp3")![0]
        .resolve(makeResponse("https://example.com/a.mp3"));
    });
    await flushPromises();
    await flushPromises();

    expect(currentAudio().src).toMatch(
      /^blob:object-https:\/\/example.com\/c.mp3/
    );
    // The two late responses must not have created object URLs.
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  test("when loop is off, playback ends at the end and can be played again", async () => {
    await renderPlayer("https://example.com/a.mp3", { loop: false });

    await waitFor(() => {
      expect(currentAudio().src).toMatch(/a\.mp3/);
    });
    const audioElement = currentAudio();

    // Duration comes from decoding the fetched blob.
    await waitFor(() => {
      expect(
        document.querySelectorAll('[data-testid="timer"]')[1]
      ).toHaveTextContent("00:30");
    });

    fireEvent.click(
      document.querySelector('[data-testid="play-pause"]') as Element
    );
    await flushPromises();

    audioElement.currentTime = 30;
    act(() => {
      audioElement.dispatch("ended");
    });

    expect(
      document.querySelector('[data-testid="play-pause"]')
    ).toHaveAttribute("title", "Play");
    expect(audioElement.loop).toBe(false);
    expect(
      document.querySelectorAll('[data-testid="timer"]')[0]
    ).toHaveTextContent("00:30");

    // It is still usable: pressing play restarts from the beginning.
    fireEvent.click(
      document.querySelector('[data-testid="play-pause"]') as Element
    );
    await flushPromises();
    expect(audioElement.play).toHaveBeenCalledTimes(2);
    expect(audioElement.currentTime).toBe(0);
    expect(
      document.querySelector('[data-testid="play-pause"]')
    ).toHaveAttribute("title", "Pause");
  });

  test("when loop is on, playback restarts from the beginning after ending", async () => {
    await renderPlayer("https://example.com/a.mp3", { loop: true });

    await waitFor(() => {
      expect(currentAudio().src).toMatch(/a\.mp3/);
    });
    const audioElement = currentAudio();

    fireEvent.click(
      document.querySelector('[data-testid="play-pause"]') as Element
    );
    await flushPromises();
    expect(audioElement.play).toHaveBeenCalledTimes(1);

    audioElement.currentTime = 30;
    act(() => {
      audioElement.dispatch("ended");
    });
    await flushPromises();

    expect(audioElement.loop).toBe(true);
    expect(audioElement.currentTime).toBe(0);
    expect(audioElement.play).toHaveBeenCalledTimes(2);
    expect(
      document.querySelector('[data-testid="play-pause"]')
    ).toHaveAttribute("title", "Pause");
  });

  test("decoded duration wins over audio.duration", async () => {
    await renderPlayer("https://example.com/a.mp3");

    await waitFor(() => {
      expect(currentAudio().src).toMatch(/a\.mp3/);
    });
    const audioElement = currentAudio();

    // A conflicting native duration dispatched after decoding must be ignored.
    audioElement.duration = 99;
    act(() => {
      audioElement.dispatch("durationchange");
    });

    expect(
      document.querySelectorAll('[data-testid="timer"]')[1]
    ).toHaveTextContent("00:30");
  });

  test("falls back to audio.duration when decoding yields no usable duration", async () => {
    // `d.mp3` has no known decoded duration, so decodeAudioData resolves NaN.
    await renderPlayer("https://example.com/d.mp3");

    await waitFor(() => {
      expect(currentAudio().src).toMatch(/d\.mp3/);
    });
    const audioElement = currentAudio();

    // No __duration means decodeAudioData resolves duration NaN.
    audioElement.duration = 12;
    act(() => {
      audioElement.dispatch("loadedmetadata");
    });

    await waitFor(() => {
      expect(
        document.querySelectorAll('[data-testid="timer"]')[1]
      ).toHaveTextContent("00:12");
    });
  });

  test("unmount stops the sole animation loop and releases resources", async () => {
    const { unmount } = await renderPlayer("https://example.com/a.mp3");

    await waitFor(() => {
      expect(currentAudio().src).toMatch(/a\.mp3/);
    });
    const audioElement = currentAudio();

    fireEvent.click(
      document.querySelector('[data-testid="play-pause"]') as Element
    );
    await flushPromises();
    expect(rafCallbacks.size).toBe(1);

    const scheduledBeforeUnmount = requestAnimationFrameMock.mock.calls.length;
    unmount();

    expect(audioElement.pause).toHaveBeenCalled();
    expect(cancelAnimationFrameMock).toHaveBeenCalled();
    expect(rafCallbacks.size).toBe(0);
    expect(URL.revokeObjectURL).toHaveBeenCalled();
    expect(MockAudioContext.instances[0].close).toHaveBeenCalled();

    // Running any leftover frames must not schedule further work.
    act(() => {
      runNextFrame();
    });
    expect(requestAnimationFrameMock.mock.calls.length).toBe(
      scheduledBeforeUnmount
    );
    expect(audioElement.listenerCount("ended")).toBe(0);
    expect(audioElement.listenerCount("loadedmetadata")).toBe(0);
  });

  test("pausing stops the animation loop so no further ticks are scheduled", async () => {
    await renderPlayer("https://example.com/a.mp3");

    await waitFor(() => {
      expect(currentAudio().src).toMatch(/a\.mp3/);
    });
    const audioElement = currentAudio();

    fireEvent.click(
      document.querySelector('[data-testid="play-pause"]') as Element
    );
    await flushPromises();
    expect(rafCallbacks.size).toBe(1);

    fireEvent.click(
      document.querySelector('[data-testid="play-pause"]') as Element
    );
    await flushPromises();

    expect(audioElement.pause).toHaveBeenCalled();
    expect(rafCallbacks.size).toBe(0);
  });
});
