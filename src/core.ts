/**
 * @fileoverview Core queue management functions for the audioq package
 */

import { ExtendedAudioQueueChannel, AudioQueueOptions, MAX_CHANNELS, QueueConfig } from './types';
import { audioChannels } from './info';
import { extractFileName, validateAudioUrl } from './utils';
import {
  emitQueueChange,
  emitAudioStart,
  emitAudioComplete,
  setupProgressTracking
} from './events';
import {
  applyVolumeDucking,
  getGlobalVolume,
  initializeWebAudioForAudio,
  restoreVolumeLevels
} from './volume';
import { setupAudioErrorHandling, handleAudioError } from './errors';
import {
  createChannel,
  ensureChannel,
  registerAudioListener,
  releaseAllChannelAudio,
  releaseAudioElement,
  resetChannelPlaybackState
} from './cleanup';

/**
 * Global queue configuration
 */
let globalQueueConfig: QueueConfig = {
  defaultMaxQueueSize: undefined, // unlimited by default
  dropOldestWhenFull: false,
  showQueueWarnings: true
};

/**
 * Operation lock timeout in milliseconds
 */
const OPERATION_LOCK_TIMEOUT: number = 100;

/**
 * Acquires an operation lock for a channel to prevent race conditions
 * @param channelNumber - The channel number to lock
 * @param operationName - Name of the operation for debugging
 * @returns Promise that resolves when lock is acquired
 * @internal
 */
const acquireChannelLock = async (channelNumber: number, operationName: string): Promise<void> => {
  const channel: ExtendedAudioQueueChannel = audioChannels[channelNumber];
  if (!channel) return;

  const startTime: number = Date.now();

  // Wait for any existing lock to be released
  while (channel.isLocked) {
    // Prevent infinite waiting with timeout
    if (Date.now() - startTime > OPERATION_LOCK_TIMEOUT) {
      // eslint-disable-next-line no-console
      console.warn(
        `Operation lock timeout for channel ${channelNumber} during ${operationName}. ` +
          `Forcibly acquiring lock.`
      );
      break;
    }

    // Small delay to prevent tight polling
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  channel.isLocked = true;
};

/**
 * Releases an operation lock for a channel
 * @param channelNumber - The channel number to unlock
 * @internal
 */
const releaseChannelLock = (channelNumber: number): void => {
  const channel: ExtendedAudioQueueChannel = audioChannels[channelNumber];
  if (channel) {
    channel.isLocked = false;
  }
};

/**
 * Executes an operation with channel lock protection
 * @param channelNumber - The channel number to operate on
 * @param operationName - Name of the operation for debugging
 * @param operation - The operation to execute
 * @returns Promise that resolves with the operation result
 * @internal
 */
const withChannelLock = async <T>(
  channelNumber: number,
  operationName: string,
  operation: () => Promise<T>
): Promise<T> => {
  try {
    await acquireChannelLock(channelNumber, operationName);
    return await operation();
  } finally {
    releaseChannelLock(channelNumber);
  }
};

/**
 * Sets the global queue configuration
 * @param config - Queue configuration options
 * @example
 * ```typescript
 * setQueueConfig({
 *   defaultMaxQueueSize: 50,
 *   dropOldestWhenFull: true,
 *   showQueueWarnings: true
 * });
 * ```
 */
export const setQueueConfig = (config: Partial<QueueConfig>): void => {
  globalQueueConfig = { ...globalQueueConfig, ...config };
};

/**
 * Gets the current global queue configuration
 * @returns Current queue configuration
 * @example
 * ```typescript
 * const config = getQueueConfig();
 * console.log(`Default max queue size: ${config.defaultMaxQueueSize}`);
 * ```
 */
export const getQueueConfig = (): QueueConfig => {
  return { ...globalQueueConfig };
};

/**
 * Sets the maximum queue size for a specific channel
 * @param channelNumber - The channel number to configure
 * @param maxSize - Maximum queue size (undefined for unlimited)
 * @throws Error if the channel number exceeds the maximum allowed channels
 * @example
 * ```typescript
 * setChannelQueueLimit(0, 25); // Limit channel 0 to 25 items
 * setChannelQueueLimit(1, undefined); // Remove limit for channel 1
 * ```
 */
export const setChannelQueueLimit = (channelNumber: number, maxSize?: number): void => {
  // Validate channel number limits BEFORE creating any channels
  if (channelNumber < 0) {
    throw new Error('Channel number must be non-negative');
  }
  if (channelNumber >= MAX_CHANNELS) {
    throw new Error(
      `Channel number ${channelNumber} exceeds maximum allowed channels (${MAX_CHANNELS})`
    );
  }

  // Ensure channel exists (now safe because we validated the limit above)
  while (audioChannels.length <= channelNumber) {
    audioChannels.push(createChannel());
  }

  const channel: ExtendedAudioQueueChannel = ensureChannel(channelNumber);
  channel.maxQueueSize = maxSize;
};

/**
 * Checks if adding an item to the queue would exceed limits and handles the situation
 * @param channel - The channel to check
 * @param channelNumber - The channel number for logging
 * @param maxQueueSize - Override max queue size from options
 * @returns true if the item can be added, false otherwise
 * @internal
 */
const checkQueueLimit = (
  channel: ExtendedAudioQueueChannel,
  channelNumber: number,
  maxQueueSize?: number
): boolean => {
  // Determine the effective queue limit
  const effectiveLimit =
    maxQueueSize ?? channel.maxQueueSize ?? globalQueueConfig.defaultMaxQueueSize;

  if (effectiveLimit === undefined) {
    return true; // No limit set
  }

  if (channel.queue.length < effectiveLimit) {
    return true; // Within limits
  }

  // Queue is at or over the limit
  if (globalQueueConfig.showQueueWarnings) {
    // eslint-disable-next-line no-console
    console.warn(
      `Queue limit reached for channel ${channelNumber}. ` +
        `Current size: ${channel.queue.length}, Limit: ${effectiveLimit}`
    );
  }

  if (globalQueueConfig.dropOldestWhenFull) {
    // Remove oldest item (but not currently playing)
    if (channel.queue.length > 1) {
      const removedAudio = channel.queue.splice(1, 1)[0];
      releaseAudioElement(removedAudio, channelNumber);

      if (globalQueueConfig.showQueueWarnings) {
        // eslint-disable-next-line no-console
        console.warn(`Dropped oldest queued item to make room for new audio`);
      }
      return true;
    }
  }

  // Cannot add - queue is full and not dropping oldest
  return false;
};

/**
 * Queues an audio file to a specific channel and starts playing if it's the first in queue
 * @param audioUrl - The URL of the audio file to queue
 * @param channelNumber - The channel number to queue the audio to (defaults to 0)
 * @param options - Optional configuration for the audio file
 * @returns Promise that resolves when the audio is queued and starts playing (if first in queue)
 * @throws Error if the audio URL is invalid or potentially malicious
 * @throws Error if the channel number exceeds the maximum allowed channels
 * @throws Error if the queue size limit would be exceeded
 * @example
 * ```typescript
 * await queueAudio('https://example.com/song.mp3', 0);
 * await queueAudio('./sounds/notification.wav'); // Uses default channel 0
 * await queueAudio('./music/loop.mp3', 1, { loop: true }); // Loop the audio
 * await queueAudio('./urgent.wav', 0, { addToFront: true }); // Add to front of queue
 * await queueAudio('./limited.mp3', 0, { maxQueueSize: 10 }); // Limit this queue to 10 items
 * ```
 */
export const queueAudio = async (
  audioUrl: string,
  channelNumber: number = 0,
  options?: AudioQueueOptions
): Promise<void> => {
  // Validate the URL for security
  const validatedUrl: string = validateAudioUrl(audioUrl);

  // Check channel number limits
  if (channelNumber < 0) {
    throw new Error('Channel number must be non-negative');
  }
  if (channelNumber >= MAX_CHANNELS) {
    throw new Error(
      `Channel number ${channelNumber} exceeds maximum allowed channels (${MAX_CHANNELS})`
    );
  }

  // Ensure the channel exists. ensureChannel also recreates a clean channel when the
  // slot holds a sparse-array hole left by a previous destroyChannel() call.
  const channel: ExtendedAudioQueueChannel = ensureChannel(channelNumber);

  // Check queue size limits before creating audio element
  if (!checkQueueLimit(channel, channelNumber, options?.maxQueueSize)) {
    throw new Error(`Queue size limit exceeded for channel ${channelNumber}`);
  }

  const audio: HTMLAudioElement = new Audio(validatedUrl);

  // Set up comprehensive error handling
  setupAudioErrorHandling(audio, channelNumber, validatedUrl, async (error: Error) => {
    await handleAudioError(audio, channelNumber, validatedUrl, error);
  });

  // Initialize Web Audio API support if needed
  await initializeWebAudioForAudio(audio, channelNumber);

  // Apply options if provided
  if (options) {
    if (typeof options.loop === 'boolean') {
      audio.loop = options.loop;
    }
    if (typeof options.volume === 'number' && !isNaN(options.volume)) {
      const clampedVolume = Math.max(0, Math.min(1, options.volume));
      audio.volume = clampedVolume;
      // Set channel volume to match the audio volume
      channel.volume = clampedVolume;
    }
    // Set channel-specific queue limit if provided
    if (typeof options.maxQueueSize === 'number') {
      channel.maxQueueSize = options.maxQueueSize;
    }
  }

  // Handle addToFront option
  const shouldAddToFront = options?.addToFront;

  // Add to queue based on addToFront option
  if (shouldAddToFront && channel.queue.length > 0) {
    // Insert after currently playing track (at index 1)
    channel.queue.splice(1, 0, audio);
  } else if (shouldAddToFront) {
    // If queue is empty, add to front
    channel.queue.unshift(audio);
  } else {
    // Add to back of queue
    channel.queue.push(audio);
  }

  // Emit queue change event
  emitQueueChange(channelNumber, audioChannels);

  // Start playing if this is the first item and channel isn't paused
  if (channel.queue.length === 1 && !channel.isPaused) {
    // Await the audio setup to complete before resolving queueAudio
    await playAudioQueue(channelNumber);
  }
};

/**
 * Adds an audio file to the front of the queue in a specific channel
 * This is a convenience function that places the audio right after the currently playing track
 * @param audioUrl - The URL of the audio file to queue
 * @param channelNumber - The channel number to queue the audio to (defaults to 0)
 * @param options - Optional configuration for the audio file
 * @returns Promise that resolves when the audio is queued
 * @example
 * ```typescript
 * await queueAudioPriority('./urgent-announcement.wav', 0);
 * await queueAudioPriority('./priority-sound.mp3', 1, { loop: true });
 * ```
 */
export const queueAudioPriority = async (
  audioUrl: string,
  channelNumber: number = 0,
  options?: AudioQueueOptions
): Promise<void> => {
  const priorityOptions: AudioQueueOptions = { ...options, addToFront: true };
  return queueAudio(audioUrl, channelNumber, priorityOptions);
};

/**
 * Plays the audio queue for a specific channel
 * @param channelNumber - The channel number to play
 * @returns Promise that resolves when the audio starts playing (setup complete)
 * @example
 * ```typescript
 * await playAudioQueue(0); // Start playing queue for channel 0
 * ```
 */
export const playAudioQueue = async (channelNumber: number): Promise<void> => {
  const channel: ExtendedAudioQueueChannel = audioChannels[channelNumber];

  if (!channel || channel.queue.length === 0) return;

  const currentAudio: HTMLAudioElement = channel.queue[0];

  // Apply channel volume with global volume multiplier if not already set
  if (currentAudio.volume === 1.0 && channel.volume !== undefined) {
    const globalVolume: number = getGlobalVolume();
    currentAudio.volume = channel.volume * globalVolume;
  }

  setupProgressTracking(currentAudio, channelNumber, audioChannels);

  // Apply volume ducking when audio starts
  await applyVolumeDucking(channelNumber);

  return new Promise<void>((resolve) => {
    let hasStarted: boolean = false;
    let metadataLoaded: boolean = false;
    let playStarted: boolean = false;
    let setupComplete: boolean = false;

    // Check if we should fire onAudioStart (both conditions met)
    const tryFireAudioStart = (): void => {
      if (!hasStarted && metadataLoaded && playStarted) {
        hasStarted = true;
        emitAudioStart(
          channelNumber,
          {
            channelNumber,
            duration: currentAudio.duration * 1000,
            fileName: extractFileName(currentAudio.src),
            src: currentAudio.src
          },
          audioChannels
        );

        // Resolve setup promise when audio start event is fired
        if (!setupComplete) {
          setupComplete = true;
          resolve();
        }
      }
    };

    // Event handler for when metadata loads (duration becomes available)
    const handleLoadedMetadata = (): void => {
      metadataLoaded = true;
      tryFireAudioStart();
    };

    // Event handler for when audio actually starts playing
    const handlePlay = (): void => {
      playStarted = true;
      tryFireAudioStart();
    };

    // Event handler for when audio ends
    const handleEnded = async (): Promise<void> => {
      emitAudioComplete(
        channelNumber,
        {
          channelNumber,
          fileName: extractFileName(currentAudio.src),
          remainingInQueue: channel.queue.length - 1,
          src: currentAudio.src
        },
        audioChannels
      );

      // Handle looping vs non-looping audio
      if (currentAudio.loop) {
        // For looping audio, keep in queue and try to restart playback
        currentAudio.currentTime = 0;
        try {
          await currentAudio.play();
        } catch (error) {
          await handleAudioError(currentAudio, channelNumber, currentAudio.src, error as Error);
        }
      } else {
        // For non-looping audio, remove from queue and play next.
        // Run the same full resource release flow as every other element-removal path.
        releaseAudioElement(currentAudio, channelNumber);
        channel.queue.shift();

        // Reset ducking/fade transition state and restore the unducked baseline
        resetChannelPlaybackState(channelNumber);

        // Restore volume levels AFTER removing audio from queue
        await restoreVolumeLevels(channelNumber);

        emitQueueChange(channelNumber, audioChannels);

        // Play next audio immediately if there's more in queue
        await playAudioQueue(channelNumber);
      }
    };

    // Add event listeners through the registry so they are removed together with the
    // element's other resources when it leaves the queue (prevents stale re-fires).
    registerAudioListener(currentAudio, 'loadedmetadata', handleLoadedMetadata);
    registerAudioListener(currentAudio, 'play', handlePlay);
    registerAudioListener(currentAudio, 'ended', handleEnded);

    // Check if metadata is already loaded (in case it loads before we add the listener)
    if (currentAudio.readyState >= 1) {
      metadataLoaded = true;
    }

    // Enhanced play with error handling
    currentAudio.play().catch(async (error: Error) => {
      await handleAudioError(currentAudio, channelNumber, currentAudio.src, error);
      if (!setupComplete) {
        setupComplete = true;
        resolve(); // Resolve gracefully instead of rejecting
      }
    });
  });
};

/**
 * Stops the currently playing audio in a specific channel and plays the next audio in queue
 * @param channelNumber - The channel number (defaults to 0)
 * @example
 * ```typescript
 * await stopCurrentAudioInChannel(); // Stop current audio in default channel (0)
 * await stopCurrentAudioInChannel(1); // Stop current audio in channel 1
 * ```
 */
export const stopCurrentAudioInChannel = async (channelNumber: number = 0): Promise<void> => {
  const channel: ExtendedAudioQueueChannel = audioChannels[channelNumber];
  if (channel && channel.queue.length > 0) {
    const currentAudio: HTMLAudioElement = channel.queue[0];

    emitAudioComplete(
      channelNumber,
      {
        channelNumber,
        fileName: extractFileName(currentAudio.src),
        remainingInQueue: channel.queue.length - 1,
        src: currentAudio.src
      },
      audioChannels
    );

    // Full resource release for the removed element (pause, progress tracking,
    // registered listeners and Web Audio nodes) before it leaves the queue
    releaseAudioElement(currentAudio, channelNumber);
    channel.queue.shift();

    // Reset ducking/fade transition state back to the unducked baseline
    resetChannelPlaybackState(channelNumber);

    // Restore volume levels AFTER removing from queue (so queue.length check works correctly)
    await restoreVolumeLevels(channelNumber);

    emitQueueChange(channelNumber, audioChannels);

    // The channel may have been destroyed while the volume restore was awaiting
    if (!audioChannels[channelNumber]) {
      return;
    }

    // Start next audio immediately if there's more in queue
    if (channel.queue.length > 0) {
      // eslint-disable-next-line no-console
      playAudioQueue(channelNumber).catch(console.error);
    }
  }
};

/**
 * Stops all audio in a specific channel and clears the entire queue.
 *
 * The internal implementation runs without taking the channel lock so that
 * destroyChannel() can invoke it while already holding the lock; the public function
 * wraps it in lock protection for external callers.
 * @param channelNumber - The channel number to clear
 * @internal
 */
const stopAllAudioInChannelInternal = async (channelNumber: number): Promise<void> => {
  const channel: ExtendedAudioQueueChannel | undefined = audioChannels[channelNumber];
  if (!channel) {
    return;
  }

  if (channel.queue.length > 0) {
    const currentAudio: HTMLAudioElement = channel.queue[0];

    emitAudioComplete(
      channelNumber,
      {
        channelNumber,
        fileName: extractFileName(currentAudio.src),
        remainingInQueue: 0, // Will be 0 since we're clearing the queue
        src: currentAudio.src
      },
      audioChannels
    );
  }

  // Release EVERY element in the queue (current plus waiting items) through the same
  // resource pipeline: pause, progress tracking, registered listeners and Web Audio.
  releaseAllChannelAudio(channel, channelNumber);
  channel.queue = [];

  // Cancel transitions and restore the channel to its unducked baseline volume
  resetChannelPlaybackState(channelNumber);

  // Restore volume levels now that the queue is empty (restores ducked background
  // channels when this was the priority channel)
  await restoreVolumeLevels(channelNumber);

  // A concurrent destroyChannel() may have removed the channel while restore awaited
  if (!audioChannels[channelNumber]) {
    return;
  }

  emitQueueChange(channelNumber, audioChannels);
};

/**
 * Stops all audio in a specific channel and clears the entire queue
 * @param channelNumber - The channel number (defaults to 0)
 * @example
 * ```typescript
 * await stopAllAudioInChannel(); // Clear all audio in default channel (0)
 * await stopAllAudioInChannel(1); // Clear all audio in channel 1
 * ```
 */
export const stopAllAudioInChannel = async (channelNumber: number = 0): Promise<void> => {
  return withChannelLock(channelNumber, 'stopAllAudioInChannel', async () => {
    await stopAllAudioInChannelInternal(channelNumber);
  });
};

/**
 * Stops all audio across all channels and clears all queues
 * @example
 * ```typescript
 * await stopAllAudio(); // Emergency stop - clears everything
 * ```
 */
export const stopAllAudio = async (): Promise<void> => {
  const stopPromises: Promise<void>[] = [];
  audioChannels.forEach((_channel: ExtendedAudioQueueChannel, index: number) => {
    stopPromises.push(stopAllAudioInChannel(index));
  });
  await Promise.all(stopPromises);
};

/**
 * Completely destroys a channel and cleans up all associated resources
 * This stops all audio, cancels transitions, clears callbacks, and removes the channel
 * @param channelNumber - The channel number to destroy (defaults to 0)
 * @example
 * ```typescript
 * await destroyChannel(1); // Completely removes channel 1 and cleans up resources
 * ```
 */
export const destroyChannel = async (channelNumber: number = 0): Promise<void> => {
  const channel: ExtendedAudioQueueChannel | undefined = audioChannels[channelNumber];
  if (!channel) return;

  // Serialize against concurrent stop/destroy operations on the same channel
  return withChannelLock(channelNumber, 'destroyChannel', async () => {
    // Re-check inside the lock: a concurrent destroy may already have removed it
    const lockedChannel: ExtendedAudioQueueChannel | undefined = audioChannels[channelNumber];
    if (!lockedChannel) return;

    // Stop and clear the queue via the SAME resource release pipeline used by the
    // stop APIs (per-element pause, progress tracking, listeners and Web Audio nodes,
    // plus ducking/fade state reset and volume restoration)
    await stopAllAudioInChannelInternal(channelNumber);

    // The internal stop never recreates a channel, but guard against concurrent work
    if (!audioChannels[channelNumber]) {
      return;
    }

    // Defensive release of any element still referenced and hardening of the elements
    // themselves so a stray reference can never emit or load again
    lockedChannel.queue.forEach((audio: HTMLAudioElement) => {
      releaseAudioElement(audio, channelNumber);
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore read-only media state in some environments
      }

      if (audio.parentNode) {
        audio.parentNode.removeChild(audio);
      }

      audio.removeAttribute('src');
      if (audio.src) {
        audio.src = '';
        try {
          audio.load();
        } catch {
          // Ignore load errors in tests (jsdom limitation)
        }
      }
    });
    lockedChannel.queue = [];

    // Clear all callback sets completely
    const callbackProperties = [
      'audioCompleteCallbacks',
      'audioErrorCallbacks',
      'audioPauseCallbacks',
      'audioResumeCallbacks',
      'audioStartCallbacks',
      'queueChangeCallbacks',
      'progressCallbacks'
    ] as const;

    callbackProperties.forEach((prop) => {
      if (lockedChannel[prop]) {
        lockedChannel[prop].clear();
      }
    });

    // Remove optional channel configuration so no stale state survives
    delete lockedChannel.fadeState;
    delete lockedChannel.retryConfig;
    delete lockedChannel.maxQueueSize;
    delete lockedChannel.webAudioContext;
    delete lockedChannel.webAudioNodes;

    // Reset required properties to a clean, unducked baseline
    lockedChannel.isPaused = false;
    lockedChannel.isLocked = false;
    lockedChannel.volume = 1.0;
    lockedChannel.queue = [];

    // Remove the channel completely. The slot becomes a sparse-array hole; a later
    // queueAudio() to the same number recreates a clean channel via ensureChannel().
    delete audioChannels[channelNumber];
  });
};

/**
 * Destroys all channels and cleans up all resources
 * This is useful for complete cleanup when the audio system is no longer needed
 * @example
 * ```typescript
 * await destroyAllChannels(); // Complete cleanup - removes all channels
 * ```
 */
export const destroyAllChannels = async (): Promise<void> => {
  const destroyPromises: Promise<void>[] = [];

  // Snapshot the indices of channels that currently exist. destroyChannel() is
  // idempotent and safe under concurrency, so channels removed mid-flight are skipped
  // and no destroyed channel is ever recreated by the destruction process.
  const channelIndices: number[] = [];
  audioChannels.forEach((channel: ExtendedAudioQueueChannel | undefined, index: number) => {
    if (channel) {
      channelIndices.push(index);
    }
  });

  // Destroy all channels in parallel
  channelIndices.forEach((index: number) => {
    destroyPromises.push(destroyChannel(index));
  });

  await Promise.all(destroyPromises);

  // Clear the entire array, including any sparse holes left behind
  audioChannels.length = 0;
};
