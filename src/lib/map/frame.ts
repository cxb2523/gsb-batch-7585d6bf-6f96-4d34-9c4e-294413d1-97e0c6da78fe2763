import { zoomIdentity, type ZoomTransform } from 'd3-zoom';
import { between, layouts, type Layout } from '#lib/layout.js';
import type { Point } from '#lib/network.js';
import type { Focus } from './painter.js';
import type { View } from './view.js';

/** How long a line pick takes to fade, and one map to fold into the other, in milliseconds */
export const FADE_MS = 400;
export const MORPH_MS = 900;

export const easeOut = (t: number) => 1 - (1 - t) ** 3;
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

type Picked = Focus['lines'];

/** The same pick of lines, by what's in it, as the page makes a new set whenever it looks again */
export const sameLines = (a: Picked, b: Picked) =>
  a === b || (a?.size === b?.size && [...(a ?? [])].every((line) => b?.has(line)));

/** The station a map fold turns round, where it stays on screen, and the zooms it turns between */
export interface Pin {
  station: number;
  at: Point;
  zoom: [number, number];
}

/** The zoom and size both layers draw with, changed only between frames */
export class ViewState {
  #transform: ZoomTransform = zoomIdentity;
  #size = { width: 0, height: 0 };
  /** The view moved since the base layer last painted it */
  stale = true;

  get transform() {
    return this.#transform;
  }

  get size() {
    return this.#size;
  }

  setTransform(transform: ZoomTransform) {
    this.#transform = transform;
    this.stale = true;
  }

  /** The view for one frame, frozen so a later zoom can't move what a layer was given */
  view(): View {
    const { k, x, y } = this.#transform;
    return { k, x, y, ...this.#size };
  }

  /** A new size, and the shift that keeps the middle of the map where it was, in CSS pixels */
  resize(width: number, height: number): { dx: number; dy: number } {
    const was = this.#size;
    this.#size = { width, height };
    this.stale = true;
    if (!was.width) return { dx: 0, dy: 0 };
    return { dx: (width - was.width) / 2, dy: (height - was.height) / 2 };
  }
}

/** Picking lines fades the rest of the map back rather than cutting it */
export class Fade {
  #from: Picked = null;
  #to: Picked = null;
  #since = 0;

  get target() {
    return this.#to;
  }

  /** Aim at a new pick of lines; whether that started a new fade */
  retarget(to: Picked, now: number): boolean {
    if (sameLines(to, this.#to)) return false;
    this.#from = this.#to;
    this.#to = to;
    this.#since = now;
    return true;
  }

  /** How far the fade's got, from 0 to 1, in one go when calm */
  progressAt(now: number, calm = false) {
    return calm ? 1 : Math.min(1, (now - this.#since) / FADE_MS);
  }

  /** The fade station names and trains both thin out by this frame */
  lensAt(now: number, calm = false): Pick<Focus, 'previous' | 'fade'> {
    return { previous: this.#from, fade: easeOut(this.progressAt(now, calm)) };
  }
}

/** One map folding into another round the station in the middle */
export class Morph {
  #from: Layout = layouts.geographic;
  #to: Layout = layouts.geographic;
  #since = -Infinity;
  #version = 0;
  #frame: { now: number; calm: boolean; version: number; layout: Layout } | null = null;
  pin: Pin | null = null;

  get to() {
    return this.#to;
  }

  /** Switch maps with no fold, before anything's on screen */
  jump(to: Layout) {
    this.#from = to;
    this.#to = to;
    this.#since = -Infinity;
    this.pin = null;
    this.#version++;
  }

  /** Fold the map as it is now into `to`, pinned to the station in the middle */
  start(to: Layout, now: number, pin: Pin | null, calm = false) {
    this.#from = this.layoutAt(now, calm);
    this.#to = to;
    this.#since = now;
    this.pin = pin;
    this.#version++;
  }

  /** How far the fold's got, from 0 to 1, in one go when calm */
  progressAt(now: number, calm = false) {
    return easeInOut(calm ? 1 : Math.min(1, (now - this.#since) / MORPH_MS));
  }

  /** The one layout tracks and trains both come from this frame */
  layoutAt(now: number, calm = false): Layout {
    const frame = this.#frame;
    if (frame && frame.now === now && frame.calm === calm && frame.version === this.#version)
      return frame.layout;
    const t = this.progressAt(now, calm);
    const layout = t === 1 ? this.#to : between(this.#from, this.#to, t);
    this.#frame = { now, calm, version: this.#version, layout };
    return layout;
  }
}

/** What a frame draws with, decided once so the two layers can't drift apart */
export interface FramePlan {
  view: View;
  lens: Focus;
  layout: Layout;
  morphing: boolean;
  /** The base layer repaints before the trains draw with this plan */
  repaintBase: boolean;
}

type FocusPick = Pick<Focus, 'shown' | 'lines' | 'station' | 'train' | 'alone'>;

/** The per-frame state the base and train layers share */
export class MapFrame {
  readonly view = new ViewState();
  readonly fade = new Fade();
  readonly morph = new Morph();
  /** Something off the view — palette, focus, closures — changed since the base last painted */
  dirty = true;

  /** Whether the frame loop runs at full pelt or can idle between trains */
  busy(now: number, calm: boolean, trainSelected: boolean) {
    return (
      this.dirty ||
      this.view.stale ||
      this.morph.pin !== null ||
      this.fade.progressAt(now, calm) < 1 ||
      trainSelected
    );
  }

  /** The one view, fade and layout both layers draw this frame */
  plan(now: number, focus: FocusPick, calm: boolean): FramePlan {
    const lens: Focus = { ...focus, ...this.fade.lensAt(now, calm) };
    const morphing = this.morph.pin !== null;
    return {
      view: this.view.view(),
      lens,
      layout: this.morph.layoutAt(now, calm),
      morphing,
      repaintBase: this.dirty || this.view.stale || morphing || lens.fade < 1
    };
  }

  /** The base layer's painted the planned frame */
  painted() {
    this.dirty = false;
    this.view.stale = false;
  }
}
