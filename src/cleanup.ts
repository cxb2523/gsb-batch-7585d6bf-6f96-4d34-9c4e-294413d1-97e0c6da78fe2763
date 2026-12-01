/**
 * @fileoverview Unified resource release pipeline for audio elements and channels.
 *
 * Every path that removes an audio element (natural end, stopCurrentAudioInChannel,
 * stopAllAudioInChannel, destroyChannel, error skip and manual queue removal) must go
 * through {@link releaseAudioElement} so that playback, progress tracking, event
 * listeners registered via {@link registerAudioListener} and Web Audio associations are
 * always torn down together - never leaving residual listeners or node leaks behind.
 */

import { ExtendedAudioQueueChannel, ChannelFadeState } from './types';
import { audioChannels } from './info';
import { cleanupProgressTracking } from './events';
import { cancelVolumeTransition, cleanupWebAudioForAudio } from './volume';

/**
 * Event listeners registered against an audio element through
 * {@link registerAudioListener}, grouped by event type so they can be deterministically
 * removed when the element is released. A WeakMap keeps the registry tied to the
 * element's lifetime and does not prevent garbage collection.
 */
const registeredListeners: WeakMap<
  HTMLAudioElement,
  Map<string, Set<EventListenerOrEventListenerObject>>
> = new WeakMap();

/**
 * Registers an event listener on an audio element and remembers it so that
 * {@link releaseAudioElement} can remove it later. Use this for every listener whose
 * lifetime is bound to the element's membership in a channel queue.
 * @param audio - The audio element to listen on
 * @param type - The event type (e.g. 'ended', 'play', 'loadedmetadata')
 * @param listener - The listener callback
 * @internal
 */
export const registerAudioListener = (
  audio: HTMLAudioElement,
  type: string,
  listener: EventListenerOrEventListenerObject
): void => {
  let listenersByType = registeredListeners.get(audio);
  if (!listenersByType) {
    listenersByType = new Map();
    registeredListeners.set(audio, listenersByType);
  }

  let listeners = listenersByType.get(type);
  if (!listeners) {
    listeners = new Set();
    listenersByType.set(type, listeners);
  }

  // Avoid registering the same listener twice for the same event
  if (listeners.has(listener)) return;
  listeners.add(listener);
  audio.addEventListener(type, listener);
};

/**
 * Creates a fresh, empty channel with all required collections initialized.
 * Centralizes the channel shape so that every creation path (queue, callbacks,
 * destruction/recreation) produces the same clean state.
 * @param volume - Initial channel volume (defaults to 1.0)
 * @returns A brand new channel object
 * @internal
 */
export const createChannel = (volume: number = 1.0): ExtendedAudioQueueChannel => ({
  audioCompleteCallbacks: new Set(),
  audioErrorCallbacks: new Set(),
  audioPauseCallbacks: new Set(),
  audioResumeCallbacks: new Set(),
  audioStartCallbacks: new Set(),
  isPaused: false,
  progressCallbacks: new Map(),
  queue: [],
  queueChangeCallbacks: new Set(),
  volume
});

/**
 * Ensures channels exist for every slot from 0 up to the requested one, treating
 * sparse-array holes left by destroyChannel as missing channels. Intermediate slots are
 * filled with clean objects (matching the historical contiguous-array behavior) rather
 * than leaving holes, and the target slot is returned.
 * @param channelNumber - The channel slot that must exist
 * @returns The channel occupying the target slot
 * @internal
 */
export const ensureChannel = (channelNumber: number): ExtendedAudioQueueChannel => {
  // Fill every missing/hole slot up to and including the requested channel
  for (let slot = 0; slot <= channelNumber; slot++) {
    if (!audioChannels[slot]) {
      audioChannels[slot] = createChannel();
    }
  }
  return audioChannels[channelNumber];
};

/**
 * Runs the full resource release flow for a single audio element:
 * stops playback, removes progress tracking, removes every listener registered via
 * {@link registerAudioListener} (plus the progress listeners), and detaches the
 * element's Web Audio nodes. Safe to call more than once.
 * @param audio - The audio element being removed from a channel
 * @param channelNumber - The channel the element belonged to
 * @internal
 */
export const releaseAudioElement = (audio: HTMLAudioElement, channelNumber: number): void => {
  if (!audio) return;

  // Stop any ongoing playback first so no further events are delivered
  try {
    audio.pause();
  } catch {
    // Some test doubles/environments may reject pause() - teardown must continue
  }

  // Remove progress tracking (timeupdate/loadedmetadata/play/pause/ended listeners)
  cleanupProgressTracking(audio, channelNumber, audioChannels);

  // Remove every listener whose lifetime was bound to this queue membership
  const listenersByType = registeredListeners.get(audio);
  if (listenersByType) {
    listenersByType.forEach((listeners, type) => {
      listeners.forEach((listener) => {
        audio.removeEventListener(type, listener);
      });
    });
    listenersByType.clear();
    registeredListeners.delete(audio);
  }

  // Detach and disconnect the Web Audio nodes created for this element
  cleanupWebAudioForAudio(audio, channelNumber);
};

/**
 * Releases every audio element currently held by a channel, including items waiting in
 * the queue that never became the current item.
 * @param channel - The channel whose elements should be released
 * @param channelNumber - The channel number
 * @internal
 */
export const releaseAllChannelAudio = (
  channel: ExtendedAudioQueueChannel,
  channelNumber: number
): void => {
  if (!channel?.queue) return;

  // Snapshot the queue because release must not depend on the array being mutated
  // concurrently by another stop/destroy operation.
  const queuedAudio: HTMLAudioElement[] = [...channel.queue];
  queuedAudio.forEach((audio) => releaseAudioElement(audio, channelNumber));
};

/**
 * Resets a channel's volume ducking / fade transition state back to the unducked
 * baseline after playback is stopped or the channel is destroyed. Any in-flight volume
 * transition is cancelled, the fade state (which may capture a ducked/intermediate
 * volume) is discarded, and the channel's desired baseline volume is restored so the
 * next playback never inherits a suppressed volume.
 * @param channelNumber - The channel whose transition state should be reset
 * @internal
 */
export const resetChannelPlaybackState = (channelNumber: number): void => {
  const channel: ExtendedAudioQueueChannel | undefined = audioChannels[channelNumber];
  if (!channel) return;

  // Cancel any transition still driving this channel's volume
  cancelVolumeTransition(channelNumber);

  // Discard pause/resume fade state and recover the captured baseline if one exists
  const fadeState: ChannelFadeState | undefined = channel.fadeState;
  if (fadeState) {
    if (typeof fadeState.originalVolume === 'number' && !isNaN(fadeState.originalVolume)) {
      channel.volume = Math.max(0, Math.min(1, fadeState.originalVolume));
    }
    delete channel.fadeState;
  }

  // A stopped channel is never left in the paused state
  channel.isPaused = false;
};
