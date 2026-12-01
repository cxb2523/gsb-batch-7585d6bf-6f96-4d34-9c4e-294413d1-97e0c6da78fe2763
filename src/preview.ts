import { loadFonts } from './fonts';
import type { Lang } from './i18n';
import { renderFrame } from './render/renderFrame';
import { END_CARD, generateTimeline, type Mode, type PresetId, type Timeline } from './timeline';

/**
 * Live “GIF” previews: the real renderer plays a timeline sped up in a small canvas. Used for the
 * ready-made reply cards and for the chosen typing style next to the form. No assets to ship, always in
 * the page language, and exactly what the video shows. Loaded lazily.
 *
 * Kept cheap for old phones: a GIF-like frame rate, only canvases on screen are drawn,
 * and if frames turn out slow the rate drops further.
 */
const LOOP_SECONDS = 7;
/** Frame rates to step down through when drawing is slow. */
const FPS_STEPS = [12, 8, 5];
/** Average draw time of one preview frame, ms, above which we step down. */
const SLOW_MS = 8;
const SEED = 7;

export type PreviewSpec = { preset: PresetId } | { mode: Mode; text: string };

export interface Previews {
  /** Swap what a canvas plays (e.g. the user changed the style or the text). Restarts its loop. */
  update(canvas: HTMLCanvasElement, spec: PreviewSpec): void;
  stop(): void;
}

interface Item {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  size: number;
  visible: boolean;
  tl: Timeline;
  /** Looped part, s (without the end card). */
  span: number;
  speed: number;
  /** Wall time the loop started at, ms. */
  t0: number;
}

function timelineFor(spec: PreviewSpec, lang: Lang): Timeline {
  return 'preset' in spec
    ? generateTimeline({ text: '', lang, mode: 'drafts', seed: SEED, preset: spec.preset })
    : generateTimeline({ text: spec.text, lang, mode: spec.mode, seed: SEED });
}

export function startPreviews(items: { canvas: HTMLCanvasElement; spec: PreviewSpec }[], lang: Lang): Previews {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let fontsReady = false;

  const setTimeline = (p: Item, spec: PreviewSpec) => {
    p.tl = timelineFor(spec, lang);
    p.span = p.tl.duration - END_CARD;
    p.speed = Math.max(1.5, p.span / LOOP_SECONDS);
    p.t0 = performance.now();
  };
  const previews: Item[] = items.map(({ canvas, spec }) => {
    const size = Math.round(canvas.clientWidth * Math.min(devicePixelRatio || 1, 2)) || 240;
    canvas.width = canvas.height = size;
    const p = { canvas, ctx: canvas.getContext('2d')!, size, visible: false, span: 1, speed: 1, t0: 0 } as Item;
    setTimeline(p, spec);
    return p;
  });
  const drawOne = (p: Item, wall: number) => {
    const t = reduced ? p.span * 0.4 : (((wall - p.t0) / 1000) * p.speed) % p.span;
    renderFrame(p.ctx, p.tl, t, { width: p.size, height: p.size, watermark: '' });
  };

  let raf = 0;
  let stopped = false;
  let last = -Infinity;
  let fpsStep = 0;
  /** Smoothed draw time per preview, ms. */
  let avgMs = 0;
  let samples = 0;

  // Only canvases on screen are animated (on a small phone the lower cards are often below the fold).
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const p = previews.find((x) => x.canvas === e.target);
      if (!p) continue;
      p.visible = e.isIntersecting;
      if (p.visible && !stopped && fontsReady) drawOne(p, performance.now()); // no blank card while waiting for a tick
    }
  });

  void loadFonts().finally(() => {
    if (stopped) return;
    fontsReady = true;
    if (reduced) {
      for (const p of previews) drawOne(p, 0);
      return;
    }
    for (const p of previews) io.observe(p.canvas);
    const tick = (now: number) => {
      if (stopped) return;
      // Paused under the result sheet: the encoder needs the CPU more.
      const busy = document.documentElement.classList.contains('modal-open');
      if (!busy && now - last >= 1000 / FPS_STEPS[fpsStep]!) {
        last = now;
        const shown = previews.filter((p) => p.visible);
        if (shown.length) {
          const t0 = performance.now();
          for (const p of shown) drawOne(p, now);
          const per = (performance.now() - t0) / shown.length;
          avgMs = samples++ ? avgMs * 0.8 + per * 0.2 : per;
          if (samples >= 10 && avgMs > SLOW_MS && fpsStep < FPS_STEPS.length - 1) {
            fpsStep++;
            samples = 0; // judge the new rate afresh
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  });

  return {
    update(canvas, spec) {
      const p = previews.find((x) => x.canvas === canvas);
      if (!p || stopped) return;
      setTimeline(p, spec);
      if (fontsReady) drawOne(p, performance.now());
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      io.disconnect();
    },
  };
}
