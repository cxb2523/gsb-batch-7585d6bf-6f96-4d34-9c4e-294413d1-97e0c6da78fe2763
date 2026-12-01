/**
 * Light up-front check (no Mediabunny) so a browser without WebCodecs H.264 — e.g. Firefox on Android —
 * gets told right away instead of after tapping “Make the video”.
 * Returns false only when we’re sure; any doubt counts as supported (the encoder still checks properly).
 */
const AVC = ['avc1.42001f', 'avc1.4d001f', 'avc1.64001f', 'avc1.640028'];

export async function canMakeVideo(width: number, height: number): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false;
  try {
    for (const codec of AVC) {
      const { supported } = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate: 2_000_000, framerate: 30 });
      if (supported) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export type Platform = 'android' | 'ios' | 'desktop';

export function platformOf(ua: string, maxTouchPoints = 0): Platform {
  if (/Android/i.test(ua)) return 'android';
  // iPadOS reports itself as a Mac, but has touch.
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1)) return 'ios';
  return 'desktop';
}
