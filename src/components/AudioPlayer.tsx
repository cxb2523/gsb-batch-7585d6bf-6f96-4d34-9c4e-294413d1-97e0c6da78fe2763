import React, { useCallback, useEffect, useRef, useState } from "react";
import { AudioVisualizer } from "react-audio-visualize";

import AudioControls from "./AudioControls";
import TrackBar from "./TrackBar";

import volumeSVG from "../icons/volume.svg";
import muteSVG from "../icons/mute.svg";
import repeatSVG from "../icons/repeat.svg";
import repeatOneSVG from "../icons/repeat-one.svg";
import Timer from "./Timer";

interface AudioElementNativeProps {
  /**
   * The address or URL of the a audio resource that is to be considered.
   */
  src: string;
  /**
   * Sets a flag to specify whether playback should restart after it completes. Defaults to `false`
   */
  loop?: boolean;
  /**
   * Initial volume level for the audio, minimum being `0`, maximum being `1`. Defaults to `0.75`
   */
  volume?: number;
  /**
   * Sets a flag that indicates whether the audio is muted. Defaults to `false`
   */
  muted?: boolean;
  /**
   * Sets a value that indicates whether to start playing the media automatically. Defaults to `false`
   */
  autoplay?: boolean;
  /**
   * The CORS setting for this media element. {@link https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/crossOrigin MDN Reference}. Defaults to `null`
   */
  crossOrigin?: string;
  /**
   * Sets a value indicating what data should be preloaded, if any. Defaults to empty string
   */
  preload?: "" | "none" | "metadata" | "auto";
  /**
   * Sets the rate at which media is being played back. Defaults to `1.0`
   */
  playbackRate?: number;
}

interface AudioElementEventProps {
  onabort?: ((this: GlobalEventHandlers, ev: UIEvent) => any) | null;
  oncanplay?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  oncanplaythrough?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  ondurationchange?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onemptied?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onended?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onerror?: OnErrorEventHandler | null;
  onloadeddata?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onloadedmetadata?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onloadstart?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onpause?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onplay?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onplaying?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onprogress?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onratechange?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onseeked?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onseeking?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onstalled?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onsuspend?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  ontimeupdate?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onvolumechange?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onwaiting?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
}

interface AudioPlayerProps {
  /**
   * Displays a minimal version of the audio player, with only the play/pause button, track bar and timestamp. Defaults to `false`
   */
  minimal?: boolean;
  /**
   * Width of the audio player
   */
  width: number;
  /**
   * Width of each individual bar in the visualization. Defaults to `2`
   */
  barWidth?: number;
  /**
   * Gap between each individual bar in the visualization. Defaults to `1`
   */
  gap?: number;
  /**
   * Represents whether the audio visualization (waveform) should be displayed. Defaults to `true`
   */
  visualise?: boolean;
  /**
   * Height of the visualization / trackbar area. Defaults to `75`
   */
  trackHeight?: number;
  /**
   * Background color for the audio player. Defaults to `#EFEFEF`
   */
  backgroundColor?: string;
  /**
   * Bar color for the bars in the visualization. This only applies to bars that have not currently been played
   */
  barColor?: string;
  /**
   * Bar color for the bars that have been played
   */
  barPlayedColor?: string;
  /**
   * Represents whether the skip forward/backward options should be displayed. Defaults to `true`. Not applicable when `minimal` is set to `true`
   */
  allowSkip?: boolean;
  /**
   * The number of seconds to skip forward/backward. Defaults to `5`
   */
  skipDuration?: number;
  /**
   * Represents whether to show the loop options. Defaults to `true`
   */
  showLoopOption?: boolean;
  /**
   * Represents whether the volume control should be shown. Defaults to `true`
   */
  showVolumeControl?: boolean;
  /**
   * Color for the audio seek bar
   */
  seekBarColor?: string;
  /**
   * Color for the volumn control
   */
  volumeControlColor?: string;
  /**
   * Hides the seek bar if set to `true`, the audio will still be seekable. Defaults to `false`
   */
  hideSeekBar?: boolean;
  /**
   * Hides the seek knob when audio is playing if set to `true`. Defaults to `false`
   */
  hideSeekKnobWhenPlaying?: boolean;
}

const AudioPlayer: React.FC<
  AudioElementNativeProps & AudioElementEventProps & AudioPlayerProps
> = ({
  // native props
  src,
  loop = false,
  volume = 0.75,
  muted = false,
  autoplay = false,
  crossOrigin = null,
  preload = "",
  playbackRate = 1.0,
  // audio element events
  onabort = null,
  oncanplay = null,
  oncanplaythrough = null,
  ondurationchange = null,
  onemptied = null,
  onended = null,
  onerror = null,
  onloadeddata = null,
  onloadedmetadata = null,
  onloadstart = null,
  onpause = null,
  onplay = null,
  onplaying = null,
  onprogress = null,
  onratechange = null,
  onseeked = null,
  onseeking = null,
  onstalled = null,
  onsuspend = null,
  ontimeupdate = null,
  onvolumechange = null,
  onwaiting = null,
  // Audio player props
  minimal = false,
  width,
  trackHeight = 75,
  barWidth = 2,
  gap = 1,
  visualise = true,
  backgroundColor = "#EFEFEF",
  barColor,
  barPlayedColor,
  allowSkip = true,
  skipDuration = 5,
  showLoopOption = true,
  showVolumeControl = true,
  seekBarColor,
  volumeControlColor,
  hideSeekBar = false,
  hideSeekKnobWhenPlaying = false,
}) => {
  const [blob, setBlob] = useState<Blob>();
  const [audio] = useState<HTMLAudioElement>(() => new Audio());
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [internalVolume, setVolume] = useState<number>(volume);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isLoop, setIsLoop] = useState<boolean>(loop);

  // A single source of truth for values that async callbacks and animation
  // frames need to read without capturing stale render values.
  const currentTimeRef = useRef<number>(0);
  const durationRef = useRef<number>(0);
  const isPlayingRef = useRef<boolean>(false);
  const isLoopRef = useRef<boolean>(loop);
  // Token used to invalidate responses / decodes from a previous `src`.
  const sourceTokenRef = useRef<number>(0);
  // Only the most recently created object URL should ever be revoked.
  const objectUrlRef = useRef<string | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  // Only one animation frame may be scheduled at any moment.
  const animationFrameRef = useRef<number | null>(null);
  // Whether a decoded duration (more precise than audio.duration) was found.
  const hasDecodedDurationRef = useRef<boolean>(false);

  const stopTimeUpdates = useCallback((): void => {
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
  }, []);

  const getPlayableDuration = useCallback((): number => {
    if (Number.isFinite(durationRef.current) && durationRef.current > 0) {
      return durationRef.current;
    }
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      return audio.duration;
    }
    return 0;
  }, [audio]);

  const startTimeUpdates = useCallback((): void => {
    // Never allow two loops to run concurrently.
    stopTimeUpdates();

    const tick = (): void => {
      animationFrameRef.current = null;
      if (!isPlayingRef.current) return;

      const time = audio.currentTime;

      // Guard against a missing `ended` event (and against the decoded
      // duration being slightly shorter than the element's own duration).
      if (!isLoopRef.current) {
        const end = getPlayableDuration();
        if (end > 0 && time >= end) {
          stopTimeUpdates();
          isPlayingRef.current = false;
          setIsPlaying(false);
          audio.pause();
          currentTimeRef.current = end;
          setCurrentTime(end);
          return;
        }
      }

      currentTimeRef.current = time;
      setCurrentTime(time);

      animationFrameRef.current = requestAnimationFrame(tick);
    };

    animationFrameRef.current = requestAnimationFrame(tick);
  }, [audio, getPlayableDuration, stopTimeUpdates]);

  const applyDuration = useCallback((value: number): void => {
    if (!Number.isFinite(value) || value <= 0) return;
    durationRef.current = value;
    setDuration(value);
  }, []);

  const onAudioEnded = useCallback((): void => {
    if (isLoopRef.current) {
      // Restart from the beginning and keep playing.
      audio.currentTime = 0;
      currentTimeRef.current = 0;
      setCurrentTime(0);
      isPlayingRef.current = true;
      setIsPlaying(true);

      const playResult = audio.play() as Promise<void> | undefined;
      if (playResult && typeof playResult.catch === "function") {
        playResult.catch(() => undefined);
      }
      startTimeUpdates();
      return;
    }

    // Stop at the end, but leave the player in a state where play works again.
    stopTimeUpdates();
    isPlayingRef.current = false;
    setIsPlaying(false);

    const end = getPlayableDuration();
    if (end > 0) {
      currentTimeRef.current = end;
      setCurrentTime(end);
    }
  }, [audio, getPlayableDuration, startTimeUpdates, stopTimeUpdates]);

  const onDurationAvailable = useCallback((): void => {
    // audio.duration is only a fallback; a decoded duration is more accurate.
    if (hasDecodedDurationRef.current) return;
    const nativeDuration = audio.duration;
    if (Number.isFinite(nativeDuration) && nativeDuration > 0) {
      applyDuration(nativeDuration);
    }
  }, [audio, applyDuration]);

  useEffect(() => {
    audio.addEventListener("ended", onAudioEnded);
    audio.addEventListener("loadedmetadata", onDurationAvailable);
    audio.addEventListener("durationchange", onDurationAvailable);

    return () => {
      audio.removeEventListener("ended", onAudioEnded);
      audio.removeEventListener("loadedmetadata", onDurationAvailable);
      audio.removeEventListener("durationchange", onDurationAvailable);
    };
  }, [audio, onAudioEnded, onDurationAvailable]);

  useEffect(() => {
    // Any response that started for a previous source must be ignored.
    const token = ++sourceTokenRef.current;
    const isStale = (): boolean => token !== sourceTokenRef.current;

    stopTimeUpdates();
    audio.pause();
    isPlayingRef.current = false;
    setIsPlaying(false);
    currentTimeRef.current = 0;
    durationRef.current = 0;
    hasDecodedDurationRef.current = false;
    setCurrentTime(0);
    setDuration(0);
    setBlob(undefined);

    fetch(src)
      .then(async (response): Promise<Blob> => {
        const fetchedBlob = await response.blob();
        if (isStale()) return fetchedBlob;

        // Release the previous object URL before replacing it.
        if (objectUrlRef.current) {
          URL.revokeObjectURL(objectUrlRef.current);
          objectUrlRef.current = null;
        }

        const objectUrl = URL.createObjectURL(fetchedBlob);
        objectUrlRef.current = objectUrl;

        audio.src = objectUrl;
        audio.volume = volume;
        audio.loop = isLoopRef.current;
        audio.muted = muted;
        audio.autoplay = autoplay;
        audio.crossOrigin = crossOrigin;
        audio.preload = preload;
        audio.playbackRate = playbackRate;
        audio.onabort = onabort;
        audio.oncanplay = oncanplay;
        audio.oncanplaythrough = oncanplaythrough;
        audio.ondurationchange = ondurationchange;
        audio.onemptied = onemptied;
        audio.onended = onended;
        audio.onerror = onerror;
        audio.onloadeddata = onloadeddata;
        audio.onloadedmetadata = onloadedmetadata;
        audio.onloadstart = onloadstart;
        audio.onpause = onpause;
        audio.onplay = onplay;
        audio.onplaying = onplaying;
        audio.onprogress = onprogress;
        audio.onratechange = onratechange;
        audio.onseeked = onseeked;
        audio.onseeking = onseeking;
        audio.onstalled = onstalled;
        audio.onsuspend = onsuspend;
        audio.ontimeupdate = ontimeupdate;
        audio.onvolumechange = onvolumechange;
        audio.onwaiting = onwaiting;

        setBlob(fetchedBlob);
        return fetchedBlob;
      })
      .then(async (fetchedBlob): Promise<void> => {
        if (isStale()) return;

        const audioBuffer = await fetchedBlob.arrayBuffer();
        if (isStale()) return;

        try {
          const audioContext = new AudioContext();
          audioContextRef.current = audioContext;

          const decodedBuffer = await audioContext.decodeAudioData(audioBuffer);
          if (isStale()) return;
          if (
            Number.isFinite(decodedBuffer.duration) &&
            decodedBuffer.duration > 0
          ) {
            hasDecodedDurationRef.current = true;
            applyDuration(decodedBuffer.duration);
          } else {
            // Decode produced nothing usable; prefer the element's duration.
            onDurationAvailable();
          }
        } catch {
          // Decoding (or creating the audio context) failed; fall back to the
          // duration reported by the audio element (handled by the
          // loadedmetadata / durationchange listener as well).
          if (!isStale()) onDurationAvailable();
        }
      })
      .catch(() => {
        // A failed fetch must not throw out of the effect.
      });

    return () => {
      // Invalidate any in-flight fetch / decode for this source.
      sourceTokenRef.current += 1;
      stopTimeUpdates();
      audio.pause();
      isPlayingRef.current = false;

      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }

      const audioContext = audioContextRef.current;
      audioContextRef.current = null;
      if (audioContext) {
        const closeResult = audioContext.close() as Promise<void> | undefined;
        if (closeResult && typeof closeResult.catch === "function") {
          closeResult.catch(() => undefined);
        }
      }
    };
  }, [src]);

  useEffect(() => {
    isLoopRef.current = loop;
    setIsLoop(loop);
    audio.loop = loop;
  }, [audio, loop]);

  const playAudio = (): void => {
    if (!audio.src) return;

    const playableDuration = getPlayableDuration();
    if (playableDuration > 0) {
      if (Number.isFinite(audio.duration) && !hasDecodedDurationRef.current) {
        applyDuration(audio.duration);
      }
      // Played to the end previously: rewind so it can play again.
      if (audio.currentTime >= playableDuration) {
        audio.currentTime = 0;
        currentTimeRef.current = 0;
        setCurrentTime(0);
      }
    }

    isPlayingRef.current = true;
    setIsPlaying(true);

    const playResult = audio.play() as Promise<void> | undefined;
    if (playResult && typeof playResult.catch === "function") {
      playResult.catch(() => {
        // Playback was blocked (e.g. autoplay policy); reflect the real state.
        stopTimeUpdates();
        isPlayingRef.current = false;
        setIsPlaying(false);
      });
    }

    startTimeUpdates();
  };

  const pauseAudio = (): void => {
    audio.pause();
    stopTimeUpdates();
    isPlayingRef.current = false;
    setIsPlaying(false);
    currentTimeRef.current = audio.currentTime;
    setCurrentTime(audio.currentTime);
  };

  const muteAudio = (): void => {
    audio.volume = 0;
    setIsMuted(true);
  };

  const unMuteAudio = (): void => {
    audio.volume = volume;
    setIsMuted(false);
  };

  const setAudioVolume = (vol: number): void => {
    setIsMuted(false);
    setVolume(vol);
    audio.volume = vol;
  };

  const setAudioTime = (time: number): void => {
    const playableDuration = getPlayableDuration();
    const clamped =
      playableDuration > 0
        ? Math.min(Math.max(0, time), playableDuration)
        : Math.max(0, time);

    audio.currentTime = clamped;
    currentTimeRef.current = clamped;
    setCurrentTime(clamped);
  };

  const toggleAudioLoop = (): void => {
    const next = !isLoopRef.current;
    isLoopRef.current = next;
    audio.loop = next;
    setIsLoop(next);
  };

  const skipForwards = (): void => {
    const playableDuration = getPlayableDuration();
    if (playableDuration <= 0) return;
    setAudioTime(
      Math.min(playableDuration, currentTimeRef.current + skipDuration)
    );
  };
  const skipBackwards = (): void => {
    setAudioTime(Math.max(0, currentTimeRef.current - skipDuration));
  };

  const seekTo = (time: number): void => {
    setAudioTime(time);
  };

  return (
    <div
      style={{
        backgroundColor,
        borderRadius: "5px",
        width,
        height: "max-content",
        display: "flex",
        gap: 10,
        flexDirection: "column",
        alignItems: "center",
        padding: minimal ? "7px 10px" : "10px 20px 15px",
        position: "relative",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-evenly",
          gap: minimal ? 10 : 15,
          width,
        }}
      >
        {minimal ? (
          <AudioControls
            isPlaying={isPlaying}
            allowSkip={false}
            onPauseClick={pauseAudio}
            onPlayClick={playAudio}
            onSkipBackwardClick={skipBackwards}
            onSkipForwardClick={skipForwards}
          />
        ) : (
          <Timer seconds={currentTime} />
        )}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr",
            gridTemplateRows: "1fr",
            width: width * 0.7,
            height: trackHeight,
          }}
        >
          {visualise && blob && (
            <AudioVisualizer
              width={width * 0.7}
              height={trackHeight}
              barWidth={barWidth}
              gap={gap}
              blob={blob}
              currentTime={currentTime}
              backgroundColor={backgroundColor}
              barColor={barColor}
              barPlayedColor={barPlayedColor}
              style={{
                gridColumn: 1 / 1,
                gridRow: 1 / 1,
                placeSelf: "center",
              }}
            />
          )}
          <TrackBar
            total={duration}
            current={currentTime}
            setCurrent={seekTo}
            color={seekBarColor}
            showTrack={!hideSeekBar}
            showKnob={!(hideSeekKnobWhenPlaying && isPlaying)}
            data-testid="seek-trackbar"
          />
        </div>
        <Timer
          seconds={minimal && isPlaying ? currentTime : Math.round(duration)}
        />
      </div>
      {/* Controls */}

      {!minimal && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            placeItems: "center",

            width: "98%",
          }}
        >
          {showLoopOption && (
            <img
              src={isLoop ? repeatSVG : repeatOneSVG}
              onClick={toggleAudioLoop}
              title={"Loop"}
              style={{
                cursor: "pointer",
                justifySelf: "flex-start",
                height: 16,
                width: 16,
              }}
            />
          )}
          <AudioControls
            isPlaying={isPlaying}
            allowSkip={allowSkip}
            onPauseClick={pauseAudio}
            onPlayClick={playAudio}
            onSkipBackwardClick={skipBackwards}
            onSkipForwardClick={skipForwards}
          />
          {showVolumeControl && (
            <div
              style={{
                display: "flex",
                gap: 8,
                justifySelf: "flex-end",
                width: 80,
              }}
            >
              <img
                src={!isMuted && volume > 0 ? volumeSVG : muteSVG}
                onClick={isMuted ? unMuteAudio : muteAudio}
                title={isMuted ? "Un-mute" : "Mute"}
                style={{
                  cursor: "pointer",
                  height: 16,
                  width: 16,
                }}
              />
              <TrackBar
                current={internalVolume}
                total={1}
                setCurrent={setAudioVolume}
                color={volumeControlColor}
                data-testid="volume"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export { AudioPlayer };
