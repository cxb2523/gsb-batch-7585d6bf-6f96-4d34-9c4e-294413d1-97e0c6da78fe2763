import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  View, StyleSheet, TouchableOpacity, Text,
  ActivityIndicator, StatusBar, Animated, Image,
  I18nManager, Modal, GestureResponderEvent,
  useWindowDimensions, ScrollView, Platform, NativeModules,
} from 'react-native';
import Video, { VideoRef, OnProgressData, OnBufferData } from 'react-native-video';
import { useRoute, useNavigation, useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets, SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { getSettings, saveSettings } from '../storage';
import { storage } from '../storage/Storage';
import { useTheme } from '../hooks/useTheme';
import {AKWAM_BASE_URL, AKWAM_REFERER} from '../constants/endpoints';
import {
  AUTO_QUALITY_OPTION,
  RESUME_THRESHOLD,
  buildResumeKey,
  decideResume,
  parseM3u8Qualities,
  QualityResolutionController,
  SeekRestoreController,
} from '../player';
import type { QualityLevel, QualityOption } from '../player';

// ─── Orientation (no external library needed) ─────────────────────────────────
// We use react-native's built-in Dimensions + a JS-side rotation flag.
// The actual Android lock is done via NativeModules.ActivityManager which
// every RN app already has through the MainActivity.


/**
 * Lock screen orientation.
 * Android: uses NativeModules.UIManager / react-native-orientation-locker bridge.
 * iOS:     uses react-native-orientation-locker (NativeModules.Orientation) when
 *          installed. If not installed, falls back to a no-op — add
 *          react-native-orientation-locker to unlock full iOS support.
 */
const Orientation = {
  lockToLandscape: () => {
    if (Platform.OS === 'android') {
      try {
        NativeModules.UIManager?.setOrientation?.(1);
        NativeModules.Orientation?.lockToLandscape?.();
      } catch (_) {}
    } else {
      // iOS: react-native-orientation-locker exposes the same bridge name
      try { NativeModules.Orientation?.lockToLandscape?.(); } catch (_) {}
    }
  },
  lockToPortrait: () => {
    if (Platform.OS === 'android') {
      try {
        NativeModules.UIManager?.setOrientation?.(0);
        NativeModules.Orientation?.lockToPortrait?.();
      } catch (_) {}
    } else {
      try { NativeModules.Orientation?.lockToPortrait?.(); } catch (_) {}
    }
  },
  unlockAllOrientations: () => {
    if (Platform.OS === 'android') {
      try {
        NativeModules.UIManager?.setOrientation?.(-1);
        NativeModules.Orientation?.unlockAllOrientations?.();
      } catch (_) {}
    } else {
      try { NativeModules.Orientation?.unlockAllOrientations?.(); } catch (_) {}
    }
  },
};

// QualityLevel / QualityOption and parseM3u8Qualities now live in
// ../player (source-scoped, race-safe, unit-testable). They are imported
// above and re-exported here for any consumer that imported them from this
// screen.
export type { QualityLevel, QualityOption };
export { parseM3u8Qualities } from '../player';

const VOLUME_OPTIONS = [
  { label: '🔇  Mute',  value: 0   },
  { label: '🔉  25%',   value: 25  },
  { label: '🔉  50%',   value: 50  },
  { label: '🔊  75%',   value: 75  },
  { label: '🔊  100%',  value: 100 },
];

const SPEED_OPTIONS = [
  { label: '0.25×', value: 0.25 },
  { label: '0.5×',  value: 0.5  },
  { label: '0.75×', value: 0.75 },
  { label: '1×',    value: 1.0  },
  { label: '1.25×', value: 1.25 },
  { label: '1.5×',  value: 1.5  },
  { label: '1.75×', value: 1.75 },
  { label: '2×',    value: 2.0  },
];

// ─────────────────────────────────────────────────────────────────────────────
export const PlayerScreen: React.FC = () => {
  const { colors }   = useTheme();
  const route        = useRoute<any>();
  const navigation   = useNavigation<any>();
  const { url, title, servers: serversParam, contentId, initialServerIdx, serverIndex } = route.params || {};
  const servers: string[] = serversParam?.length > 0 ? serversParam : (url ? [url] : []);
  // Optional deep-link into a specific server (e.g. verification harnesses or
  // a future "play on server 2" entry). Clamped to the available list.
  const initialServerIndex = (() => {
    const wanted = Number(initialServerIdx ?? serverIndex ?? 0);
    return Number.isInteger(wanted) && wanted >= 0 && wanted < servers.length ? wanted : 0;
  })();
  const [activeServerIdx, setActiveServerIdx] = useState(initialServerIndex);
  const [showServerPicker, setShowServerPicker] = useState(false);
  const { t, i18n }  = useTranslation();
  const insets       = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const isRTL        = I18nManager.isRTL;
  const videoRef     = useRef<VideoRef>(null);

  // ── Orientation ───────────────────────────────────────────────────────────
  // isLandscape is driven by actual window dimensions, not a flag we set.
  // This way it responds to both the button AND physical rotation.
  const isLandscape = windowWidth > windowHeight;
  const [orientationLocked, setOrientationLocked] = useState<'portrait' | 'landscape' | 'auto'>('auto');

  const handleRotateToggle = useCallback(() => {
    if (isLandscape) {
      // Currently landscape → go portrait
      setOrientationLocked('portrait');
      Orientation.lockToPortrait();
    } else {
      // Currently portrait → go landscape
      setOrientationLocked('landscape');
      Orientation.lockToLandscape();
    }
  }, [isLandscape]);

  // Lock back to portrait when leaving the player. The app is portrait-locked
  // everywhere else (see AndroidManifest's screenOrientation="portrait") —
  // this screen is the only place that intentionally overrides that at
  // runtime to allow landscape playback. Calling unlockAllOrientations()
  // here (as this used to do) left the *entire app* free-rotating after
  // leaving the player, since nothing else ever re-locks it back to portrait.
  useEffect(() => {
    return () => {
      Orientation.lockToPortrait();
    };
  }, []);

  // ── Immersive mode (hide nav buttons / status bar) ───────────────────────
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS === 'android') {
        // setTranslucent lets the app draw UNDER the status bar — without it,
        // OEM ROMs (ColorOS, MIUI, OneUI) reserve the status bar space and
        // the video doesn't fill the full screen.
        StatusBar.setTranslucent(true);
        StatusBar.setHidden(true);
        try {
          const IM = require('react-native-immersive-mode').default;
          IM.fullLayout(true);
          IM.setBarMode('FullSticky');
        } catch (_) {}
      } else {
        StatusBar.setHidden(true, 'fade');
      }
      return () => {
        if (Platform.OS === 'android') {
          try {
            const IM = require('react-native-immersive-mode').default;
            IM.fullLayout(false);
            IM.setBarMode('Normal');
          } catch (_) {}
          StatusBar.setHidden(false);
        } else {
          StatusBar.setHidden(false, 'fade');
        }
      };
    }, []),
  );

  // ── Re-hide status bar on orientation change (LANDSCAPE FIX) ─────────────
  // The useFocusEffect above hides the status bar when entering the player.
  // But Android RE-SHOWS it when you rotate to landscape. Without this
  // effect, nothing re-hides it after rotation — the user sees the phone's
  // status bar (clock, battery, signal) at the top of the landscape view.
  // This fires every time isLandscape changes (rotate button OR physical
  // rotation) and re-applies the immersive settings.
  useEffect(() => {
    if (Platform.OS === 'android') {
      StatusBar.setTranslucent(true);
      StatusBar.setHidden(true);
      try {
        const IM = require('react-native-immersive-mode').default;
        IM.fullLayout(true);
        IM.setBarMode('FullSticky');
      } catch (_) {}
    }
  }, [isLandscape]);

  // ── Playback state ────────────────────────────────────────────────────────
  const [playing, setPlaying]           = useState(true);
  const [currentTime, setCurrentTime]   = useState(0);
  const [duration, setDuration]         = useState(0);
  const [buffering, setBuffering]       = useState(true);
  const [showControls, setShowControls] = useState(true);
  const [error, setError]               = useState<string | null>(null);

  // ── Canonical playback position (updated by every progress event) ────────
  // Kept in a ref so async callbacks (quality parse resolution, timers,
  // unmount flush) always read the freshest time without re-subscribing.
  const latestPositionRef = useRef({ currentTime: 0, duration: 0 });

  // ── Cross-reload seek restoration ────────────────────────────────────────
  // The controller stays armed across the whole master→child reload cascade
  // (quality pick + parse-driven saved-preference apply + server switch all
  // can each trigger a reload). It disarms only once progress reaches target.
  const seekRestoreRef = useRef<SeekRestoreController | null>(null);
  if (seekRestoreRef.current === null) seekRestoreRef.current = new SeekRestoreController();
  const restoreSeekTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const restoreSafetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastReassertAtRef = useRef(0);

  const clearRestoreSeekTimers = useCallback(() => {
    restoreSeekTimersRef.current.forEach((id) => clearTimeout(id));
    restoreSeekTimersRef.current = [];
  }, []);

  const clearRestoreSafetyTimer = useCallback(() => {
    if (restoreSafetyTimerRef.current) {
      clearTimeout(restoreSafetyTimerRef.current);
      restoreSafetyTimerRef.current = null;
    }
  }, []);

  /**
   * Re-assert the pending seek on a freshly loaded source. Called from
   * `onLoad` for every reload in a switch cascade. Optimistically pins the
   * visible time to the switch point so the progress bar never flashes 0.
   * Several staggered seeks cover HLS sources whose seekable window /
   * decoder isn't ready on the first tick.
   */
  const scheduleRestoreSeek = useCallback((target: number) => {
    setCurrentTime(target);
    latestPositionRef.current.currentTime = target;
    clearRestoreSeekTimers();
    for (const delay of [0, 150, 450]) {
      const id = setTimeout(() => {
        try { videoRef.current?.seek(target); } catch (_) {}
      }, delay);
      restoreSeekTimersRef.current.push(id);
    }
  }, [clearRestoreSeekTimers]);

  /**
   * Arm a position restore.
   * @param time      position to return to after the reload(s)
   * @param immediate true when the video is already loaded and no new
   *                  `onLoad` is coming (resume-prompt confirm / same-URI tap)
   */
  const beginSeekRestore = useCallback((time: number, immediate: boolean) => {
    const t = Number.isFinite(time) ? Math.max(0, time as number) : 0;
    const controller = seekRestoreRef.current!;
    controller.arm(t);
    if (immediate) controller.markReady();
    clearRestoreSafetyTimer();
    // Safety release: if the seek never confirms (e.g. a non-seekable live
    // stream), stop holding the UI after 15s and let normal progress resume.
    restoreSafetyTimerRef.current = setTimeout(() => {
      controller.cancel();
      clearRestoreSeekTimers();
      restoreSafetyTimerRef.current = null;
    }, 15000);
    if (immediate) scheduleRestoreSeek(t);
  }, [clearRestoreSafetyTimer, clearRestoreSeekTimers, scheduleRestoreSeek]);

  /** User took manual control / playback ended — drop any pending restore. */
  const disarmSeekRestore = useCallback(() => {
    seekRestoreRef.current?.cancel();
    clearRestoreSeekTimers();
    clearRestoreSafetyTimer();
  }, [clearRestoreSeekTimers, clearRestoreSafetyTimer]);

  useEffect(() => () => {
    clearRestoreSeekTimers();
    clearRestoreSafetyTimer();
  }, [clearRestoreSeekTimers, clearRestoreSafetyTimer]);

  // ── Quality ───────────────────────────────────────────────────────────────
  const [qualityOptions, setQualityOptions] = useState<QualityOption[]>([
    AUTO_QUALITY_OPTION,
  ]);

  // qualityLevel = what the USER has chosen (or 'auto')
  // activeUri    = the actual URL fed to <Video>
  // These two are always updated together in applyQuality().
  const [qualityLevel, setQualityLevel] = useState<QualityLevel>('auto');
  const activeServerUrl = servers[activeServerIdx] ?? url;
  const [activeUri, setActiveUri]       = useState<string>(activeServerUrl);
  // Mirror of activeUri readable inside async resolution callbacks.
  const activeUriRef = useRef(activeUri);
  activeUriRef.current = activeUri;

  // Resume identity for the CURRENT server/source. Keyed by the server/master
  // URL — NOT activeUri (which swaps to a variant child on quality change) —
  // so quality switches share one record while different servers / episodes /
  // sources get isolated records.
  const resumeKey = useMemo(
    () => buildResumeKey({ title, sourceUrl: activeServerUrl, contentId }),
    [title, activeServerUrl, contentId],
  );
  // Mirror the derived identity into refs during render so every async save
  // (interval / unmount flush / switch flush) always writes the ACTIVE
  // source's key, even in the gap before effects run.
  const resumeKeyRef = useRef(resumeKey);
  const sourceUrlRef = useRef(activeServerUrl);
  resumeKeyRef.current = resumeKey;
  sourceUrlRef.current = activeServerUrl;

  // Stale-request-safe quality resolution (one controller per screen).
  const qualityControllerRef = useRef<QualityResolutionController | null>(null);
  if (qualityControllerRef.current === null) {
    qualityControllerRef.current = new QualityResolutionController();
  }
  useEffect(() => () => qualityControllerRef.current?.dispose(), []);

  /**
   * Central function that BOTH sets the displayed badge AND actually applies
   * the quality by swapping the source URI (or falling back to selectedVideoTrack).
   * Called on:
   *   1. After parseM3u8Qualities resolves → auto-apply saved preference
   *   2. User picks from the quality modal
   */
  const applyQuality = useCallback((quality: QualityLevel, opts: QualityOption[], masterUrl: string) => {
    setQualityLevel(quality);
    if (quality === 'auto') {
      setActiveUri(masterUrl);
      return;
    }
    const opt = opts.find(o => o.value === quality);
    if (opt?.uri) {
      // Swap to the child playlist — this is what actually changes the quality
      setActiveUri(opt.uri);
    }
    // If no child URI, selectedVideoTrack (derived below) handles it
  }, []);

  /** The URI applying `quality` would feed to <Video> (used to detect reloads). */
  const resolveQualityUri = useCallback(
    (quality: QualityLevel, opts: QualityOption[], masterUrl: string): string => {
      if (quality === 'auto') return masterUrl;
      const opt = opts.find(o => o.value === quality);
      return opt?.uri ?? activeUri;
    },
    [activeUri],
  );

  // Parse qualities on mount / server change, then auto-apply saved preference.
  // The synchronous reset at the top ensures a freshly selected server never
  // inherits the previous server's options/URI; the controller discards late
  // results from superseded requests (fast server switching).
  useEffect(() => {
    const serverUrl = activeServerUrl;
    if (!serverUrl) return;

    setQualityLevel('auto');
    setQualityOptions([AUTO_QUALITY_OPTION]);
    setActiveUri(serverUrl);

    if (!serverUrl.includes('.m3u8')) {
      // Direct mp4 / local file — no master playlist to parse.
      return;
    }

    const cancelResolution = qualityControllerRef.current!.resolve(serverUrl, {
      parse: (u, signal) => parseM3u8Qualities(u, { signal }),
      getSavedQuality: () => {
        const s = getSettings();
        return (s.playerQuality || s.qualityPreference || 'auto') as QualityLevel;
      },
      onOutcome: ({ options, quality, masterUrl }) => {
        // The parse-driven apply can itself swap master→child (a second
        // reload in the switch cascade). Detect whether it will change the
        // fed URI and anchor the restore to the freshest position so the
        // swap never resets the clock — even if an earlier restore on the
        // master already confirmed.
        const nextUri = quality === 'auto'
          ? masterUrl
          : (options.find((o) => o.value === quality)?.uri ?? activeUriRef.current);
        if (nextUri !== activeUriRef.current) {
          if (!seekRestoreRef.current!.isArmed) {
            const t = latestPositionRef.current.currentTime || 0;
            if (t > 0) beginSeekRestore(t, false);
          }
        }
        setQualityOptions(options);
        applyQuality(quality, options, masterUrl);
      },
    });
    return cancelResolution;
  }, [activeServerUrl, applyQuality, beginSeekRestore]);

  // selectedVideoTrack — only used when a child URI is NOT available
  const selectedVideoTrack = (() => {
    if (qualityLevel === 'auto') return { type: 'auto' as const };
    const opt = qualityOptions.find(o => o.value === qualityLevel);
    if (opt?.uri) return { type: 'auto' as const }; // uri swap handles it
    const res = opt?.resolution ?? parseInt(qualityLevel, 10);
    return { type: 'resolution' as const, value: res };
  })();

  // ── Volume & Speed ────────────────────────────────────────────────────────
  const [volumePct, setVolumePct]           = useState(100);
  const [playbackRate, setPlaybackRate]     = useState(1.0);
  const [showQualityPicker, setShowQualityPicker] = useState(false);
  const [showVolumePicker, setShowVolumePicker]   = useState(false);
  const [showSpeedPicker, setShowSpeedPicker]     = useState(false);
  const videoPropVolume = volumePct / 100;

  // ── Resume playback (records are scoped to title + source server) ────────
  const hasResumedRef = useRef(false);
  const [showResumePrompt, setShowResumePrompt] = useState(false);
  const [resumePosition, setResumePosition] = useState(0);
  const [showResumeToast, setShowResumeToast] = useState(false);
  const resumeToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Delete the resume record belonging to the currently active source. */
  const clearResumeRecord = useCallback(() => {
    storage.delete(resumeKeyRef.current);
  }, []);

  /**
   * Persist the current position under the ACTIVE source's key.
   * Near/at-end positions clear the record instead of writing one — this is
   * the "finished / 95%+ → no resume next time" behaviour, now enforced at
   * save time as well as on the next load's threshold check.
   */
  const saveResumePosition = useCallback(() => {
    const { currentTime: ct, duration: dur } = latestPositionRef.current;
    const key = resumeKeyRef.current;
    if (!(dur > 0) || !(ct > 5)) return;
    if (ct / dur >= RESUME_THRESHOLD) {
      storage.delete(key);
      return;
    }
    storage.set(key, JSON.stringify({
      position: ct,
      duration: dur,
      savedAt: Date.now(),
      sourceUrl: sourceUrlRef.current,
      title: typeof title === 'string' ? title : undefined,
    }));
  }, [title]);

  // Periodic save every 15s + final save on unmount. `saveResumePosition`
  // reads key/position from refs, so the interval is created once and always
  // writes to whichever source is currently active.
  useEffect(() => {
    const interval = setInterval(saveResumePosition, 15000);
    return () => {
      clearInterval(interval);
      saveResumePosition();
      if (resumeToastTimer.current) clearTimeout(resumeToastTimer.current);
    };
  }, [saveResumePosition]);

  /** User chose "Start over" (prompt) or tapped the resume toast to restart. */
  const restartFromBeginning = useCallback(() => {
    setShowResumePrompt(false);
    setShowResumeToast(false);
    if (resumeToastTimer.current) clearTimeout(resumeToastTimer.current);
    clearResumeRecord();
    disarmSeekRestore();
    latestPositionRef.current.currentTime = 0;
    setCurrentTime(0);
    try { videoRef.current?.seek(0); } catch (_) {}
    setPlaying(true);
  }, [clearResumeRecord, disarmSeekRestore]);

  // ── Seek bar ──────────────────────────────────────────────────────────────
  const [seekBarWidth, setSeekBarWidth] = useState(0);
  const [seekBarX, setSeekBarX]         = useState(0);
  const seekBarRef = useRef<View>(null);

  // ── Seek feedback ─────────────────────────────────────────────────────────
  const [seekingBackward, setSeekingBackward] = useState(false);
  const [seekingForward, setSeekingForward]   = useState(false);

  // ── Controls visibility ───────────────────────────────────────────────────
  const hideTimer       = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controlsOpacity = useRef(new Animated.Value(1)).current;

  useEffect(() => () => { if (hideTimer.current) clearTimeout(hideTimer.current); }, []);

  const showControlsTemporarily = useCallback(() => {
    setShowControls(true);
    controlsOpacity.setValue(1);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      Animated.timing(controlsOpacity, { toValue: 0, duration: 300, useNativeDriver: true })
        .start(() => setShowControls(false));
    }, 5000);
  }, [controlsOpacity]);

  // ── Video callbacks ───────────────────────────────────────────────────────
  const handleVideoTap = () => {
    if (showControls) {
      setShowControls(false);
      if (hideTimer.current) clearTimeout(hideTimer.current);
    } else {
      showControlsTemporarily();
    }
  };

  const handleProgress = (data: OnProgressData) => {
    const ct = data.currentTime;
    const restore = seekRestoreRef.current!;

    if (restore.isArmed) {
      const target = restore.targetTime ?? ct;
      if (restore.handleProgress(ct)) {
        // Restore landed within tolerance — release the hold and track normally.
        clearRestoreSafetyTimer();
        clearRestoreSeekTimers();
        setCurrentTime(ct);
        latestPositionRef.current.currentTime = ct;
        return;
      }
      // Right after a reload the fresh source often reports currentTime ~ 0
      // before the restore seek takes effect. Pin the bar at the switch point
      // and re-assert the seek (throttled) instead of letting it jump to 0.
      setCurrentTime(target);
      latestPositionRef.current.currentTime = target;
      const now = Date.now();
      if (now - lastReassertAtRef.current > 500) {
        lastReassertAtRef.current = now;
        try { videoRef.current?.seek(target); } catch (_) {}
      }
      return;
    }

    setCurrentTime(ct);
    latestPositionRef.current.currentTime = ct;
  };

  const handleLoad = (meta: any) => {
    setDuration(meta.duration);
    setBuffering(false);
    showControlsTemporarily();
    latestPositionRef.current.duration = meta.duration;

    // ── Resume position check (first load of this screen only) ─────────────
    // Reads the record scoped to the CURRENT title + server/source, so a
    // position saved under another server or another episode never leaks in.
    if (!hasResumedRef.current) {
      hasResumedRef.current = true;
      const key = resumeKeyRef.current;
      const decision = decideResume(storage.getString(key));
      if (decision.kind === 'discard') {
        // At/ past 95% of the saved duration — clear and start from beginning.
        storage.delete(key);
      } else if (decision.kind === 'resume') {
        const position = decision.position;
        const settings = getSettings();
        if (settings.askBeforeResume) {
          // Prompt — stay paused until the user decides; no seek yet.
          setResumePosition(position);
          setShowResumePrompt(true);
          setPlaying(false);
        } else {
          // Auto-resume + toast; arm the restore so this first load AND any
          // parse-driven quality cascade land on the saved position.
          setResumePosition(position);
          setShowResumeToast(true);
          if (resumeToastTimer.current) clearTimeout(resumeToastTimer.current);
          resumeToastTimer.current = setTimeout(() => setShowResumeToast(false), 4000);
          beginSeekRestore(position, false);
        }
      }
    }

    // Re-apply the pending restore on EVERY load in the switch cascade
    // (quality change / server switch / auto-resume). The controller keeps
    // the target armed until progress confirms the arrival.
    const restoreTarget = seekRestoreRef.current!.handleLoad();
    if (restoreTarget !== null) {
      scheduleRestoreSeek(restoreTarget);
    }
  };
  const handleBuffer  = (data: OnBufferData) => setBuffering(data.isBuffering);
  const handleEnd     = () => {
    setPlaying(false);
    setShowControls(true);
    // Playback finished: release any restore and clear THIS source's resume
    // record so the next entry starts from the top (end/near-end clearing
    // behaviour is preserved).
    disarmSeekRestore();
    clearResumeRecord();
    latestPositionRef.current.currentTime =
      latestPositionRef.current.duration || latestPositionRef.current.currentTime;
  };
  const handleError   = (err: any) => {
    console.error('[Player] Video error:', err?.error?.errorString || err?.error || err);
    setError(t('video_unavailable'));
    setBuffering(false);
  };

  // ── Seek helpers ──────────────────────────────────────────────────────────
  const formatTime = (seconds: number) => {
    const hrs  = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const progress = duration > 0 ? currentTime / duration : 0;

  const handleSeekBarPress = (e: GestureResponderEvent) => {
    const { pageX } = e.nativeEvent;
    if (seekBarWidth === 0) return;
    const relativeX = Math.max(0, Math.min(pageX - seekBarX, seekBarWidth));
    const seekTime  = (relativeX / seekBarWidth) * duration;
    // User took manual control — stop any cross-reload restore from fighting it.
    disarmSeekRestore();
    videoRef.current?.seek(Math.min(Math.max(seekTime, 0), duration));
    setCurrentTime(seekTime);
    latestPositionRef.current.currentTime = seekTime;
  };

  const handleSeekBarLayout = () => {
    seekBarRef.current?.measure((x, y, w, h, pageX) => {
      setSeekBarWidth(w);
      setSeekBarX(pageX);
    });
  };

  const seekBy = (seconds: number) => {
    const newTime = Math.max(0, Math.min(currentTime + seconds, duration));
    disarmSeekRestore();
    videoRef.current?.seek(newTime);
    setCurrentTime(newTime);
    latestPositionRef.current.currentTime = newTime;
    if (seconds < 0) {
      setSeekingBackward(true);
      setTimeout(() => setSeekingBackward(false), 400);
    } else {
      setSeekingForward(true);
      setTimeout(() => setSeekingForward(false), 400);
    }
  };

  // ── Quality picker handler ─────────────────────────────────────────────────
  const handleQualityChange = (quality: QualityLevel) => {
    // Anchor to the freshest known playback time (the progress ref, not the
    // rendered state which can lag a tick).
    const t = latestPositionRef.current.currentTime || currentTime || 0;
    const nextUri = resolveQualityUri(quality, qualityOptions, activeServerUrl);
    if (nextUri === activeUri) {
      // No source swap (same URI or track-only selection): seek immediately.
      beginSeekRestore(t, true);
    } else {
      // Master→child (or child→another child) swap: arm before the reload so
      // every subsequent onLoad in the cascade re-asserts the same moment.
      beginSeekRestore(t, false);
    }
    applyQuality(quality, qualityOptions, activeServerUrl);
    setShowQualityPicker(false);
    showControlsTemporarily();
    // Persist choice
    const s = getSettings();
    saveSettings({ ...s, playerQuality: quality });
  };

  const getCurrentQualityLabel = () =>
    qualityOptions.find(q => q.value === qualityLevel)?.label ?? 'Auto';

  // ── Error screen ──────────────────────────────────────────────────────────
  if (error) {
    return (
      <View style={[styles.errorContainer, { backgroundColor: colors.background }]}>
        <StatusBar barStyle="light-content" backgroundColor={colors.background} />
        <Image source={require('../../assets/icons/alert.png')} style={{ width: 48, height: 48, tintColor: colors.error }} />
        <Text style={[styles.errorText, { color: colors.text }]}>{error}</Text>
        <TouchableOpacity style={[styles.errorButton, { backgroundColor: colors.primary }]} onPress={() => navigation.goBack()}>
          <Text style={styles.errorButtonText}>{t('retry')}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <SafeAreaView edges={[]} style={styles.container}>
      <StatusBar hidden />

      {/* ── Video ── */}
      <View style={styles.videoContainer}>
        <Video
          ref={videoRef}
          source={{
            uri: activeUri,
            type: activeUri?.includes('.m3u8') ? 'm3u8' : undefined,
            headers: {
              'Referer': AKWAM_REFERER,
              'Origin': AKWAM_BASE_URL,
              'User-Agent': Platform.OS === 'ios'
                ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
                : 'Mozilla/5.0 (Linux; Android 12; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
            },
          }}
          resizeMode="contain"
          style={styles.video}
          paused={!playing}
          volume={videoPropVolume}
          rate={playbackRate}
          selectedVideoTrack={selectedVideoTrack}
          onProgress={handleProgress}
          onLoad={handleLoad}
          onBuffer={handleBuffer}
          onEnd={handleEnd}
          onError={handleError}
          playInBackground={false}
          playWhenInactive={false}
          ignoreSilentSwitch="ignore"
          preventsDisplaySleepDuringVideoPlayback
          minLoadRetryCount={3}
        />

        {/* Buffering */}
        {buffering && (
          <View style={styles.bufferingOverlay} pointerEvents="none">
            <View style={[styles.bufferingBox, { backgroundColor: 'rgba(0,0,0,0.7)' }]}>
              <ActivityIndicator size="large" color={colors.primary} />
            </View>
          </View>
        )}

        {/* Tap overlay */}
        <TouchableOpacity style={StyleSheet.absoluteFillObject} activeOpacity={1} onPress={handleVideoTap} />

        {/* Center play button */}
        {!playing && !buffering && (
          <TouchableOpacity
            style={styles.centerPlay}
            onPress={e => { e.stopPropagation(); setPlaying(true); showControlsTemporarily(); }}
          >
            <Image source={require('../../assets/icons/play.png')} style={{ width: 48, height: 48, tintColor: '#fff' }} />
          </TouchableOpacity>
        )}

        {/* Seek feedback */}
        {(seekingBackward || seekingForward) && (
          <View style={styles.seekFeedback} pointerEvents="none">
            <View style={[styles.seekFeedbackBox, { backgroundColor: 'rgba(0,0,0,0.75)' }]}>
              <Image
                source={seekingBackward ? require('../../assets/icons/skip-back.png') : require('../../assets/icons/skip-forward.png')}
                style={{ width: 28, height: 28, tintColor: '#fff' }}
              />
              <Text style={styles.seekFeedbackText}>{seekingBackward ? '-10s' : '+10s'}</Text>
            </View>
          </View>
        )}
      </View>

      {/* ── Controls overlay ── */}
      {showControls && (
        <Animated.View style={[styles.controlsOverlay, { opacity: controlsOpacity }]} pointerEvents="box-none">

          {/* Top bar */}
          <View style={[styles.topControls, { paddingTop: insets.top + 8 }]}>
            <TouchableOpacity style={styles.topButton} onPress={() => navigation.goBack()}>
              <Image source={require('../../assets/icons/arrow.png')} style={{ width: 26, height: 26, tintColor: '#fff' }} />
            </TouchableOpacity>
            <Text style={styles.titleText} numberOfLines={1}>{title}</Text>

            {/* Volume */}
            <TouchableOpacity
              style={styles.topBadgeBtn}
              onPress={() => { setShowVolumePicker(true); showControlsTemporarily(); }}
            >
              <Image source={require('../../assets/icons/medium-volume.png')} style={{ width: 18, height: 18, tintColor: '#fff' }} />
              <Text style={styles.topBadgeTxt}>{volumePct}%</Text>
            </TouchableOpacity>

            {/* Speed */}
            <TouchableOpacity
              style={styles.topBadgeBtn}
              onPress={() => { setShowSpeedPicker(true); showControlsTemporarily(); }}
            >
              <Image source={require('../../assets/icons/run.png')} style={{ width: 15, height: 15, tintColor: '#fff' }} />
              <Text style={styles.topBadgeTxt}>
                {playbackRate === 1.0 ? '1×' : `${playbackRate}×`}
              </Text>
            </TouchableOpacity>

            {/* Server switcher */}
            {servers.length > 1 && (
              <TouchableOpacity
                style={styles.topBadgeBtn}
                onPress={() => { setShowServerPicker(true); showControlsTemporarily(); }}
              >
                <Image source={require('../../assets/icons/planet-earth.png')} style={{ width: 15, height: 15, tintColor: '#fff' }} />
                <Text style={styles.topBadgeTxt}>S{activeServerIdx + 1}</Text>
              </TouchableOpacity>
            )}

            {/* Quality */}
            {qualityOptions.length > 1 && (
              <TouchableOpacity
                style={styles.topBadgeBtn}
                onPress={() => { setShowQualityPicker(true); showControlsTemporarily(); }}
              >
                <Text style={styles.topBadgeTxt}>{getCurrentQualityLabel()}</Text>
              </TouchableOpacity>
            )}

            {/* ── Rotate button ── */}
            <TouchableOpacity
              style={styles.topButton}
              onPress={() => { handleRotateToggle(); showControlsTemporarily(); }}
            >
              <Image
                source={require('../../assets/icons/screen-rotate.png')}
                style={{
                  width: 24,
                  height: 24,
                  tintColor: '#fff',
                  // Visually indicate current orientation
                  transform: [{ rotate: isLandscape ? '90deg' : '0deg' }],
                }}
              />
            </TouchableOpacity>
          </View>

          <View style={{ flex: 1 }} />

          {/* Bottom controls */}
          <View style={[styles.bottomControls, { paddingBottom: insets.bottom + 12 }]}>
            {/* Seek bar */}
            <View
              ref={seekBarRef}
              style={[styles.seekBarContainer, { direction: 'ltr' }]}
              onLayout={handleSeekBarLayout}
            >
              <TouchableOpacity style={styles.seekBarTouchable} onPress={handleSeekBarPress} activeOpacity={0.8}>
                <View style={[styles.seekBarTrack, { backgroundColor: 'rgba(255,255,255,0.2)', transform: isRTL ? [{scaleX: -1}] : [] }]}>
                  <View style={[styles.seekBarBuffered, { left: 0, width: '30%' }]} />
                  <View style={[styles.seekBarProgress, { width: `${progress * 100}%`, backgroundColor: colors.primary }]}>
                    <View style={[styles.seekBarThumb, { backgroundColor: colors.primary }]} />
                  </View>
                </View>
              </TouchableOpacity>
            </View>

            {/* Time row */}
            <View style={[styles.timeRow, { direction: 'ltr' }]}>
              <Text style={styles.timeText}>{formatTime(currentTime)}</Text>
              <Text style={styles.timeText}>{formatTime(duration)}</Text>
            </View>

            {/* Playback row */}
            <View style={styles.playbackRow}>
              <TouchableOpacity style={styles.seekButton} onPress={() => seekBy(-10)}>
                <Image
                  source={isRTL ? require('../../assets/icons/skip-forward.png') : require('../../assets/icons/skip-back.png')}
                  style={{ width: 30, height: 30, tintColor: '#fff' }}
                />
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.playPauseButton, { backgroundColor: `${colors.primary}CC` }]}
                onPress={() => { setPlaying(!playing); showControlsTemporarily(); }}
              >
                <Image
                  source={playing ? require('../../assets/icons/pause.png') : require('../../assets/icons/play.png')}
                  style={{ width: 36, height: 36, tintColor: '#fff' }}
                />
              </TouchableOpacity>
              <TouchableOpacity style={styles.seekButton} onPress={() => seekBy(10)}>
                <Image
                  source={isRTL ? require('../../assets/icons/skip-back.png') : require('../../assets/icons/skip-forward.png')}
                  style={{ width: 30, height: 30, tintColor: '#fff' }}
                />
              </TouchableOpacity>
            </View>
          </View>
        </Animated.View>
      )}

      {/* ── Quality picker modal ── */}
      <Modal transparent visible={showQualityPicker} animationType="fade" onRequestClose={() => setShowQualityPicker(false)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setShowQualityPicker(false)}>
          <View style={[styles.modalContent, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>{t('select_quality')}</Text>
            {qualityOptions.map(option => (
              <TouchableOpacity
                key={option.value}
                style={[styles.modalOption, { borderBottomColor: colors.border }]}
                onPress={() => handleQualityChange(option.value)}
              >
                <Text style={[styles.modalOptionText, { color: colors.text }]}>{option.label}</Text>
                {qualityLevel === option.value && (
                  <Image source={require('../../assets/icons/checkmark.png')} style={{ width: 18, height: 18, tintColor: colors.primary }} />
                )}
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* ── Volume picker modal ── */}
      <Modal transparent visible={showVolumePicker} animationType="fade" onRequestClose={() => setShowVolumePicker(false)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setShowVolumePicker(false)}>
          <View style={[styles.modalContent, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>{t('volume')}</Text>
            {VOLUME_OPTIONS.map(opt => (
              <TouchableOpacity
                key={opt.value}
                style={[styles.modalOption, { borderBottomColor: colors.border }]}
                onPress={() => { setVolumePct(opt.value); setShowVolumePicker(false); showControlsTemporarily(); }}
              >
                <Text style={[styles.modalOptionText, { color: colors.text }]}>{opt.label}</Text>
                {volumePct === opt.value && (
                  <Image source={require('../../assets/icons/checkmark.png')} style={{ width: 18, height: 18, tintColor: colors.primary }} />
                )}
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* ── Speed picker modal ── */}
      <Modal transparent visible={showSpeedPicker} animationType="fade" onRequestClose={() => setShowSpeedPicker(false)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setShowSpeedPicker(false)}>
          <View style={[styles.modalContent, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>{'Playback Speed'}</Text>
            <ScrollView bounces={false} showsVerticalScrollIndicator={false}>
              {SPEED_OPTIONS.map(opt => (
                <TouchableOpacity
                  key={opt.value}
                  style={[styles.modalOption, { borderBottomColor: colors.border }]}
                  onPress={() => {
                    setPlaybackRate(opt.value);
                    setShowSpeedPicker(false);
                    showControlsTemporarily();
                  }}
                >
                  <Text style={[styles.modalOptionText, { color: colors.text, fontWeight: playbackRate === opt.value ? '700' : '400' }]}>{opt.label}</Text>
                  {playbackRate === opt.value && (
                    <Image source={require('../../assets/icons/checkmark.png')} style={{ width: 18, height: 18, tintColor: colors.primary }} />
                  )}
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* ── Server picker modal ── */}
      <Modal transparent visible={showServerPicker} animationType="fade" onRequestClose={() => setShowServerPicker(false)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setShowServerPicker(false)}>
          <View style={[styles.modalContent, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>{t('select_server') || 'Select Server'}</Text>
            {servers.map((serverUrl, idx) => (
              <TouchableOpacity
                key={idx}
                style={[styles.modalOption, { borderBottomColor: colors.border }]}
                onPress={() => {
                  if (idx === activeServerIdx) {
                    setShowServerPicker(false);
                    return;
                  }
                  // Flush the OUTGOING source's position into its own
                  // source-scoped key while resumeKeyRef still points at it.
                  saveResumePosition();
                  // Carry the current playback moment across the server reload
                  // (and the parse-driven quality cascade that follows).
                  const t = latestPositionRef.current.currentTime || currentTime || 0;
                  if (serverUrl === activeServerUrl) {
                    beginSeekRestore(t, true);
                  } else {
                    beginSeekRestore(t, false);
                  }
                  setActiveServerIdx(idx);
                  setShowServerPicker(false);
                  showControlsTemporarily();
                }}
              >
                <Text style={[styles.modalOptionText, { color: colors.text }]}>
                  {t('server') || 'Server'} {idx + 1}
                </Text>
                {activeServerIdx === idx && (
                  <Image source={require('../../assets/icons/checkmark.png')} style={{ width: 18, height: 18, tintColor: colors.primary }} />
                )}
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* ── Resume prompt modal (askBeforeResume = ON) ── */}
      <Modal visible={showResumePrompt} transparent animationType="fade">
        <View style={styles.resumeOverlay}>
          <View style={styles.resumeCard}>
            <Text style={styles.resumeTitle}>{t('continue_watching')}</Text>
            <Text style={styles.resumeTime}>{t('resume_from', { time: formatTime(resumePosition) })}</Text>
            <View style={styles.resumeActions}>
              <TouchableOpacity
                style={styles.resumeBtnSecondary}
                onPress={restartFromBeginning}
              >
                <Text style={styles.resumeBtnTextSecondary}>{t('start_over')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.resumeBtnPrimary}
                onPress={() => {
                  setShowResumePrompt(false);
                  // The video is already loaded and paused; seek immediately
                  // with retry/hold protection, then start playback.
                  beginSeekRestore(resumePosition, true);
                  setPlaying(true);
                }}
              >
                <Text style={styles.resumeBtnTextPrimary}>{t('resume')} ▶</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ── Resume toast (askBeforeResume = OFF — auto-resume) ── */}
      {showResumeToast && (
        <TouchableOpacity
          style={styles.resumeToast}
          activeOpacity={0.8}
          onPress={restartFromBeginning}
        >
          <Text style={styles.resumeToastText}>
            {t('resume_toast', { time: formatTime(resumePosition) })}
          </Text>
          <Text style={styles.resumeToastSub}>{t('resume_toast_restart')}</Text>
        </TouchableOpacity>
      )}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container:        { flex: 1, backgroundColor: '#000' },
  videoContainer:   { flex: 1, justifyContent: 'center', alignItems: 'center' },
  video:            { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  controlsOverlay:  { ...StyleSheet.absoluteFillObject, justifyContent: 'space-between' },
  bufferingOverlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center' },
  bufferingBox:     { width: 70, height: 70, borderRadius: 35, justifyContent: 'center', alignItems: 'center' },
  centerPlay:       { position: 'absolute', top: '50%', left: '50%', marginLeft: -40, marginTop: -40, width: 80, height: 80, borderRadius: 40, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center' },
  seekFeedback:     { position: 'absolute', top: '50%', left: '50%', marginLeft: -60, marginTop: -30, width: 120, alignItems: 'center' },
  seekFeedbackBox:  { borderRadius: 24, paddingVertical: 8, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 6 },
  seekFeedbackText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  topControls:      { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingBottom: 8, backgroundColor: 'rgba(0,0,0,0.5)', gap: 8 },
  topBadgeBtn:      { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: 'rgba(255,255,255,0.15)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  topBadgeTxt:      { color: '#fff', fontSize: 12, fontWeight: '700' },
  topButton:        { width: 40, height: 40, justifyContent: 'center', alignItems: 'center' },
  titleText:        { flex: 1, color: '#fff', fontSize: 18, fontWeight: '500', marginHorizontal: 8, textAlign: 'center' },
  bottomControls:   { paddingHorizontal: 16, paddingTop: 12, backgroundColor: 'rgba(0,0,0,0.5)' },
  seekBarContainer: { width: '100%', marginBottom: 2 },
  seekBarTouchable: { height: 28, justifyContent: 'center' },
  seekBarTrack:     { height: 4, borderRadius: 2, overflow: 'hidden' },
  seekBarBuffered:  { position: 'absolute', top: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.15)' },
  seekBarProgress:  { height: '100%', borderRadius: 2, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center' },
  seekBarThumb:     { width: 14, height: 14, borderRadius: 7, marginLeft: -7 },
  timeRow:          { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  timeText:         { color: 'rgba(255,255,255,0.7)', fontSize: 12 },
  playbackRow:      { flexDirection: 'row', justifyContent: 'center', alignItems: 'center' },
  seekButton:       { width: 50, height: 50, justifyContent: 'center', alignItems: 'center' },
  playPauseButton:  { width: 60, height: 60, borderRadius: 30, justifyContent: 'center', alignItems: 'center', marginHorizontal: 12 },
  modalOverlay:     { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' },
  modalContent:     { borderRadius: 16, padding: 20, width: '80%', maxWidth: 300, maxHeight: '80%', borderWidth: 1 },
  modalTitle:       { fontSize: 18, fontWeight: '700', marginBottom: 16, fontFamily: 'Rubik' },
  modalOption:      { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  modalOptionText:  { fontSize: 16 },
  errorContainer:   { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32 },
  errorText:        { fontSize: 16, textAlign: 'center', marginTop: 16 },
  errorButton:      { marginTop: 20, paddingHorizontal: 24, paddingVertical: 10, borderRadius: 8 },
  errorButtonText:  { color: '#fff', fontSize: 16, fontWeight: '600' },

  // ── Resume playback ──
  resumeOverlay:      { flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'center', alignItems: 'center' },
  resumeCard:         { backgroundColor: '#1a1a2e', borderRadius: 16, padding: 24, width: '85%', maxWidth: 360, alignItems: 'center' },
  resumeTitle:        { color: '#fff', fontSize: 18, fontWeight: '700', fontFamily: 'Rubik-Bold', marginBottom: 8 },
  resumeTime:         { color: 'rgba(255,255,255,0.6)', fontSize: 14, fontFamily: 'Rubik', marginBottom: 20 },
  resumeActions:      { flexDirection: 'row', gap: 12, width: '100%' },
  resumeBtnSecondary: { flex: 1, paddingVertical: 12, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.08)', alignItems: 'center' },
  resumeBtnPrimary:   { flex: 1, paddingVertical: 12, borderRadius: 10, backgroundColor: '#E53935', alignItems: 'center' },
  resumeBtnTextSecondary: { color: 'rgba(255,255,255,0.7)', fontSize: 14, fontWeight: '600', fontFamily: 'Rubik' },
  resumeBtnTextPrimary:   { color: '#fff', fontSize: 14, fontWeight: '700', fontFamily: 'Rubik-Bold' },
  resumeToast:        { position: 'absolute', bottom: 80, left: 20, right: 20, backgroundColor: 'rgba(26,26,46,0.95)', borderRadius: 10, padding: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', zIndex: 10 },
  resumeToastText:    { color: '#fff', fontSize: 13, fontWeight: '600', fontFamily: 'Rubik' },
  resumeToastSub:     { color: 'rgba(255,255,255,0.4)', fontSize: 11, fontFamily: 'Rubik' },
});
