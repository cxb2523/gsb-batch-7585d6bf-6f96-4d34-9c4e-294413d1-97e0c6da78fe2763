import { encodeMp4 } from './encode/encode';
import { loadFonts } from './fonts';
import type { Lang } from './i18n';
import { generateTimeline, type Mode, type PresetId } from './timeline';

/**
 * Everything heavy for the video (timeline, renderer, Mediabunny) lives in this module.
 * main.ts imports it dynamically, keeping the initial page load light.
 */
const VIDEO = { width: 720, height: 720, fps: 30 } as const;
const WATERMARK = 'pleasejusttext.me';

export async function makeVideo(
  text: string,
  lang: Lang,
  mode: Mode,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
  preset?: PresetId,
): Promise<{ blob: Blob; duration: number }> {
  // Bail before any encoder is created if the run was canceled while fonts/module were loading.
  if (signal?.aborted) throw new DOMException('Render cancelled', 'AbortError');
  const timeline = generateTimeline({ text, lang, mode, preset, seed: (Math.random() * 2 ** 32) >>> 0 });
  await loadFonts();
  if (signal?.aborted) throw new DOMException('Render cancelled', 'AbortError');
  const blob = await encodeMp4(timeline, { ...VIDEO, watermark: WATERMARK, onProgress, signal });
  return { blob, duration: timeline.duration };
}
