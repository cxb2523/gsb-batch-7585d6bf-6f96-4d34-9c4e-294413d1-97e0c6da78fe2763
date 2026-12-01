/**
 * @fileoverview Stress test for concurrent stop/destroy teardown paths
 */

import {
  destroyChannel,
  destroyAllChannels,
  queueAudio,
  stopAllAudio,
  stopAllAudioInChannel
} from '../src/core';
import { audioChannels } from '../src/info';
import { clearVolumeDucking } from '../src/volume';

beforeEach(() => {
  jest.clearAllMocks();
  audioChannels.length = 0;
  clearVolumeDucking();
});

describe('teardown concurrency stress', () => {
  it('survives 20 rounds of interleaved stop/destroy across many channels', async () => {
    for (let round = 0; round < 20; round++) {
      // Reset and populate
      audioChannels.length = 0;
      for (let ch = 0; ch < 6; ch++) {
        for (let item = 0; item < 3; item++) {
          await queueAudio(`r${round}-c${ch}-${item}.mp3`, ch);
        }
      }

      const ops: Promise<void>[] = [];
      for (let ch = 0; ch < 6; ch++) {
        ops.push(stopAllAudioInChannel(ch));
        ops.push(destroyChannel(ch));
        ops.push(stopAllAudio());
        ops.push(destroyAllChannels());
        ops.push(stopAllAudioInChannel(ch));
      }

      await expect(Promise.all(ops)).resolves.toBeDefined();
      expect(audioChannels.length).toBe(0);
    }
  });

  it('never recreates a destroyed channel during concurrent stop attempts', async () => {
    for (let round = 0; round < 10; round++) {
      audioChannels.length = 0;
      await queueAudio('a.mp3', 7);
      await queueAudio('b.mp3', 8);

      const stopAttempts: Promise<void>[] = [];
      for (let i = 0; i < 8; i++) {
        stopAttempts.push(stopAllAudioInChannel(7));
        stopAttempts.push(destroyChannel(7));
      }
      await Promise.all(stopAttempts);

      expect(audioChannels[7]).toBeUndefined();

      // And re-queue still works cleanly every time
      await queueAudio('fresh.mp3', 7);
      expect(audioChannels[7].queue).toHaveLength(1);
      expect(audioChannels[7].isLocked).toBeFalsy();
      await destroyChannel(7);
    }
  });
});
