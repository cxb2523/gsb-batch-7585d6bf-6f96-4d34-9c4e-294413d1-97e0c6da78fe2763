/**
 * @fileoverview Regression tests for the unified channel teardown / resource release
 * pipeline.
 *
 * Covers the cleanup chain shared by natural end, stopCurrentAudioInChannel,
 * stopAllAudioInChannel and destroyChannel:
 *  - progress tracking, registered event listeners and Web Audio nodes of EVERY queued
 *    element are released (not only the current item)
 *  - ducking / fade transition state is reset to the unducked baseline
 *  - destroyChannel followed by queueAudio on the same slot yields a clean new channel
 *  - concurrent stopAllAudio / destroyAllChannels never throws and never recreates
 *    destroyed channels
 */

import {
  destroyAllChannels,
  destroyChannel,
  queueAudio,
  stopAllAudio,
  stopAllAudioInChannel,
  stopCurrentAudioInChannel
} from '../src/core';
import {
  audioChannels,
  getQueueSnapshot,
  onAudioComplete,
  onAudioProgress,
  onQueueChange
} from '../src/info';
import { setVolumeDucking, clearVolumeDucking, setGlobalVolume } from '../src/volume';
import { toMockAudioElement } from './setup';
import type { ExtendedAudioQueueChannel } from '../src/types';

beforeEach(async () => {
  jest.clearAllMocks();
  audioChannels.length = 0;
  clearVolumeDucking();
  await setGlobalVolume(1.0);
});

/** Builds a fake Web Audio node set and attaches it to the channel for each element. */
const attachFakeWebAudioNodes = (channelNumber: number): { disconnect: jest.Mock }[] => {
  const channel = audioChannels[channelNumber];
  channel.webAudioNodes = new Map();
  const nodeSets: { disconnect: jest.Mock }[] = [];
  channel.queue.forEach((audio) => {
    const disconnect = jest.fn();
    const nodes = {
      gainNode: { disconnect } as unknown as GainNode,
      sourceNode: { disconnect } as unknown as MediaElementAudioSourceNode
    };
    channel.webAudioNodes!.set(audio, nodes);
    nodeSets.push({ disconnect });
  });
  return nodeSets;
};

/** Registers a per-channel progress callback so tracking listeners get installed. */
const registerProgressCallback = (channelNumber: number): jest.Mock => {
  const callback = jest.fn();
  onAudioProgress(channelNumber, callback);
  return callback;
};

describe('Unified teardown resource release', () => {
  describe('stopCurrentAudioInChannel', () => {
    it('releases tracking, listeners and Web Audio nodes of the removed element', async () => {
      await queueAudio('current.mp3', 10);
      await queueAudio('next.mp3', 10);
      const removed = toMockAudioElement(audioChannels[10].queue[0]);
      const nodeSets = attachFakeWebAudioNodes(10);
      registerProgressCallback(10);

      await stopCurrentAudioInChannel(10);

      // Progress tracking listeners (timeupdate and friends) are removed
      const removedEventTypes = removed.removeEventListener.mock.calls.map((call) => call[0]);
      expect(removedEventTypes).toContain('timeupdate');
      expect(removedEventTypes).toContain('ended');

      // The playAudioQueue lifecycle listeners (loadedmetadata/play/ended) are removed
      expect(removedEventTypes).toContain('loadedmetadata');
      expect(removedEventTypes).toContain('play');

      // Pause was invoked and the Web Audio node entry was deleted and disconnected
      expect(removed.pause).toHaveBeenCalled();
      expect(audioChannels[10].webAudioNodes!.has(removed as unknown as HTMLAudioElement)).toBe(
        false
      );
      expect(nodeSets[0].disconnect).toHaveBeenCalled();

      // The progress callback map no longer references the removed element
      expect(audioChannels[10].progressCallbacks.has(removed as unknown as HTMLAudioElement)).toBe(
        false
      );
    });

    it('does not re-fire completion on a stale ended event', async () => {
      await queueAudio('first.mp3', 10);
      await queueAudio('second.mp3', 10);
      const removed = toMockAudioElement(audioChannels[10].queue[0]);
      let completes = 0;
      onAudioComplete(10, () => {
        completes += 1;
      });

      await stopCurrentAudioInChannel(10);
      expect(completes).toBe(1);

      // The element has been removed from the queue; its old ended listener must be gone
      removed.triggerEvent('ended');
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(completes).toBe(1);
      expect(audioChannels[10].queue).toHaveLength(1);
    });

    it('advances to the next queued item', async () => {
      await queueAudio('first.mp3', 10);
      await queueAudio('second.mp3', 10);
      const next = toMockAudioElement(audioChannels[10].queue[1]);

      await stopCurrentAudioInChannel(10);

      expect(audioChannels[10].queue).toHaveLength(1);
      expect(audioChannels[10].queue[0].src).toBe('second.mp3');
      expect(next.play).toHaveBeenCalled();
    });
  });

  describe('stopAllAudioInChannel', () => {
    it('releases resources for every element in the queue, not only the current one', async () => {
      await queueAudio('a.mp3', 11);
      await queueAudio('b.mp3', 11);
      await queueAudio('c.mp3', 11);
      const elements = audioChannels[11].queue.map((audio) => toMockAudioElement(audio));
      const nodeSets = attachFakeWebAudioNodes(11);

      await stopAllAudioInChannel(11);

      elements.forEach((element) => {
        expect(element.pause).toHaveBeenCalled();
      });

      // Every Web Audio node set (current plus both waiting items) was disconnected
      nodeSets.forEach((nodeSet) => {
        expect(nodeSet.disconnect).toHaveBeenCalled();
      });

      // Every Web Audio node set was detached and removed from the channel map
      expect(audioChannels[11].webAudioNodes!.size).toBe(0);
      expect(audioChannels[11].queue).toHaveLength(0);
    });

    it('removes progress tracking from the current element and clears the channel', async () => {
      registerProgressCallback(12);
      await queueAudio('only.mp3', 12);
      const element = toMockAudioElement(audioChannels[12].queue[0]);

      await stopAllAudioInChannel(12);

      const removedEventTypes = element.removeEventListener.mock.calls.map((call) => call[0]);
      expect(removedEventTypes).toContain('timeupdate');
      expect(audioChannels[12].queue).toHaveLength(0);
      expect(audioChannels[12].isPaused).toBe(false);
    });

    it('is a no-op without throwing on a missing channel', async () => {
      await expect(stopAllAudioInChannel(40)).resolves.not.toThrow();
    });
  });

  describe('natural end of the current element', () => {
    it('releases the ended element through the same pipeline', async () => {
      await queueAudio('first.mp3', 13);
      await queueAudio('second.mp3', 13);
      const first = toMockAudioElement(audioChannels[13].queue[0]);
      const nodeSets = attachFakeWebAudioNodes(13);

      first.simulateEnded();
      await new Promise((resolve) => setTimeout(resolve, 20));

      const removedEventTypes = first.removeEventListener.mock.calls.map((call) => call[0]);
      expect(removedEventTypes).toContain('ended');
      expect(removedEventTypes).toContain('timeupdate');
      expect(first.pause).toHaveBeenCalled();
      expect(nodeSets[0].disconnect).toHaveBeenCalled();
      expect(audioChannels[13].webAudioNodes!.has(first as unknown as HTMLAudioElement)).toBe(
        false
      );
      expect(audioChannels[13].queue[0].src).toBe('second.mp3');
    });
  });
});

describe('Ducking and transition state restoration', () => {
  it('resets fade state and keeps the baseline volume on stopAllAudioInChannel', async () => {
    await queueAudio('song.mp3', 20, { volume: 0.8 });
    const channel = audioChannels[20];
    channel.fadeState = {
      fadeType: 0 as never,
      isPaused: true,
      isTransitioning: true,
      originalVolume: 0.8
    };

    await stopAllAudioInChannel(20);

    expect(channel.fadeState).toBeUndefined();
    expect(channel.isPaused).toBe(false);
    // Baseline desired volume must survive for the next playback
    expect(channel.volume).toBe(0.8);
  });

  it('restores ducked background channels when the priority channel is fully stopped', async () => {
    setVolumeDucking({
      duckTransitionDuration: 0,
      duckingVolume: 0.2,
      priorityChannel: 21,
      priorityVolume: 1.0,
      restoreTransitionDuration: 0
    });

    await queueAudio('background.mp3', 22, { volume: 0.9 });
    const background = audioChannels[22].queue[0];
    expect(background.volume).toBe(0.9);

    await queueAudio('announcement.mp3', 21);
    // Priority playback ducks the background element while preserving its desired volume
    expect(background.volume).toBeCloseTo(0.2, 5);
    expect(audioChannels[22].volume).toBe(0.9);

    await stopAllAudioInChannel(21);

    // Ducking is undone: the background element returns to its baseline desired volume
    expect(background.volume).toBeCloseTo(0.9, 5);
    expect(audioChannels[22].volume).toBe(0.9);
    expect(audioChannels[21].queue).toHaveLength(0);
  });

  it('does not carry a suppressed volume into a fresh playback after stop', async () => {
    setVolumeDucking({
      duckTransitionDuration: 0,
      duckingVolume: 0.1,
      priorityChannel: 23,
      priorityVolume: 1.0,
      restoreTransitionDuration: 0
    });

    await queueAudio('first.mp3', 23, { volume: 0.7 });
    const channel = audioChannels[23];
    // Simulate an interrupted fade leaving a suppressed intermediate volume behind
    channel.volume = 0.1;
    channel.fadeState = {
      fadeType: 0 as never,
      isPaused: true,
      isTransitioning: true,
      originalVolume: 0.7
    };

    await stopAllAudioInChannel(23);

    // The suppressed volume and fade state must be gone; baseline is restored
    expect(channel.volume).toBe(0.7);
    expect(channel.fadeState).toBeUndefined();

    await queueAudio('second.mp3', 23);
    const recreated = audioChannels[23];

    // Fresh playback inherits the restored baseline, never a ducked/intermediate level
    expect(recreated.volume).toBe(0.7);
    expect(recreated.fadeState).toBeUndefined();
    expect(recreated.queue).toHaveLength(1);
  });
});

describe('destroyChannel and clean recreation', () => {
  it('releases every queued element and removes the channel', async () => {
    registerProgressCallback(30);
    await queueAudio('a.mp3', 30);
    await queueAudio('b.mp3', 30);
    const elements = audioChannels[30].queue.map((audio) => toMockAudioElement(audio));
    const current = elements[0];
    const nodeSets = attachFakeWebAudioNodes(30);

    await destroyChannel(30);

    // Every element is paused and detached from the DOM-level lifecycle
    elements.forEach((element) => {
      expect(element.pause).toHaveBeenCalled();
    });

    // The current element had progress tracking + lifecycle listeners - all removed
    const currentRemoved = current.removeEventListener.mock.calls.map((call) => call[0]);
    expect(currentRemoved).toContain('timeupdate');
    expect(currentRemoved).toContain('ended');
    expect(currentRemoved).toContain('loadedmetadata');

    // Every Web Audio node set (current AND waiting item) was disconnected
    nodeSets.forEach((nodeSet) => {
      expect(nodeSet.disconnect).toHaveBeenCalled();
    });

    expect(audioChannels[30]).toBeUndefined();
    expect(getQueueSnapshot(30)).toBeNull();
  });

  it('allows queueAudio on the same channel number to produce a clean new channel', async () => {
    const staleQueueCallback = jest.fn();
    const staleCompleteCallback = jest.fn();
    const staleProgressCallback = jest.fn();
    onQueueChange(31, staleQueueCallback);
    onAudioComplete(31, staleCompleteCallback);

    await queueAudio('old.mp3', 31);
    // Bind progress tracking while the element is playing
    onAudioProgress(31, staleProgressCallback);
    await queueAudio('old2.mp3', 31);
    const oldChannel: ExtendedAudioQueueChannel = audioChannels[31];
    const oldElements = audioChannels[31].queue.map((audio) => toMockAudioElement(audio));
    const oldCurrent = oldElements[0];

    await destroyChannel(31);
    expect(audioChannels[31]).toBeUndefined();

    // Re-create on the same slot
    await queueAudio('new.mp3', 31);
    const newChannel = audioChannels[31];

    expect(newChannel).not.toBe(oldChannel);
    expect(newChannel.queue).toHaveLength(1);
    expect(newChannel.queue[0].src).toBe('new.mp3');
    expect(newChannel.isPaused).toBe(false);
    expect(newChannel.isLocked).toBeFalsy();
    expect(newChannel.volume).toBe(1.0);
    expect(newChannel.progressCallbacks.size).toBe(0);
    expect(newChannel.queueChangeCallbacks.size).toBe(0);
    expect(newChannel.audioCompleteCallbacks.size).toBe(0);
    expect(newChannel.webAudioNodes).toBeUndefined();
    expect(newChannel.fadeState).toBeUndefined();

    // Old element listeners were detached and old callbacks never fire again
    const removedEventTypes = oldCurrent.removeEventListener.mock.calls.map((call) => call[0]);
    expect(removedEventTypes).toContain('ended');
    expect(removedEventTypes).toContain('timeupdate');
    const callsAfterDestroy = staleCompleteCallback.mock.calls.length;
    oldElements.forEach((element) => element.triggerEvent('ended'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(staleCompleteCallback.mock.calls.length).toBe(callsAfterDestroy);
  });

  it('is idempotent and never throws when called twice', async () => {
    await queueAudio('a.mp3', 32);
    await expect(destroyChannel(32)).resolves.not.toThrow();
    await expect(destroyChannel(32)).resolves.not.toThrow();
    expect(audioChannels[32]).toBeUndefined();
  });

  it('resets ducking/fade state and leaves no locked flag behind', async () => {
    setVolumeDucking({
      duckingVolume: 0.2,
      priorityChannel: 33,
      priorityVolume: 1.0
    });
    await queueAudio('a.mp3', 33);
    audioChannels[33].isLocked = true;
    audioChannels[33].fadeState = {
      fadeType: 0 as never,
      isPaused: true,
      originalVolume: 1
    };

    await destroyChannel(33);

    expect(audioChannels[33]).toBeUndefined();

    // Recreation gives an unlocked, unducked channel
    await queueAudio('b.mp3', 33);
    expect(audioChannels[33].isLocked).toBeFalsy();
    expect(audioChannels[33].fadeState).toBeUndefined();
    expect(audioChannels[33].volume).toBe(1.0);
  });
});

describe('Concurrent stop and destroy operations', () => {
  it('runs stopAllAudio and destroyAllChannels concurrently without errors', async () => {
    await queueAudio('a.mp3', 0);
    await queueAudio('b.mp3', 1);
    await queueAudio('c.mp3', 2);
    await queueAudio('d.mp3', 0);

    await expect(
      Promise.all([stopAllAudio(), destroyAllChannels(), stopAllAudio(), destroyAllChannels()])
    ).resolves.toBeDefined();

    expect(audioChannels.length).toBe(0);
  });

  it('handles interleaved per-channel stop and destroy calls without throwing', async () => {
    await queueAudio('a.mp3', 40);
    await queueAudio('b.mp3', 41);
    await queueAudio('c.mp3', 42);

    const operations: Promise<void>[] = [];
    for (let i = 0; i < 5; i++) {
      operations.push(stopAllAudioInChannel(40));
      operations.push(destroyChannel(41));
      operations.push(stopAllAudioInChannel(42));
      operations.push(destroyChannel(40));
      operations.push(stopAllAudio());
    }

    await expect(Promise.all(operations)).resolves.toBeDefined();

    // Destroyed slots must not have been recreated by the stop operations
    expect(audioChannels[40]).toBeUndefined();
    expect(audioChannels[41]).toBeUndefined();
  });

  it('destroyAllChannels leaves all channels gone even when stopAllAudio runs first', async () => {
    await queueAudio('a.mp3', 0);
    await queueAudio('b.mp3', 1);

    await stopAllAudio();
    await destroyAllChannels();

    expect(audioChannels.length).toBe(0);

    // A subsequent destroy is a safe no-op
    await expect(destroyAllChannels()).resolves.not.toThrow();
  });

  it('queueing after a concurrent destroy/stop cycle still creates a clean channel', async () => {
    await queueAudio('a.mp3', 43);
    await queueAudio('b.mp3', 43);

    await Promise.all([stopAllAudioInChannel(43), destroyChannel(43)]);

    expect(audioChannels[43]).toBeUndefined();

    await queueAudio('fresh.mp3', 43);
    expect(audioChannels[43].queue).toHaveLength(1);
    expect(audioChannels[43].queue[0].src).toBe('fresh.mp3');
    expect(audioChannels[43].isLocked).toBeFalsy();
  });
});
