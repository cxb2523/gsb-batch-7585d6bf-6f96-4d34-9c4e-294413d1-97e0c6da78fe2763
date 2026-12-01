/**
 * Shared player domain types.
 *
 * Extracted from PlayerScreen so the pure playback logic (m3u8 parsing,
 * resume keys, seek-restore coordination) can be unit-tested without
 * rendering React Native.
 */

/** What the USER has chosen: 'auto' (master playlist) or a resolution value. */
export type QualityLevel = 'auto' | string;

export interface QualityOption {
  label: string;
  value: QualityLevel;
  /** Snapped tier height, e.g. 720. */
  resolution?: number;
  /** Absolute URI of the child (variant) playlist, when available. */
  uri?: string;
}

export const AUTO_QUALITY_OPTION: QualityOption = { label: 'Auto', value: 'auto' };
