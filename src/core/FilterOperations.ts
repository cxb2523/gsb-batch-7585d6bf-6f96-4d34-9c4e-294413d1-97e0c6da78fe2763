import { Color } from "./Color";
import { ALL_CHANNELS, type FilterTarget, type Channels } from "./Filters";
import { packRgba } from "./Image";
import { state } from "./State";
import type { Sprite } from "./Sprite";

export type Scope = 'cel' | 'layer' | 'frame' | 'all' | 'range';

export const SCOPES: [Scope, string][] = [
  ['cel', 'Current cel'],
  ['layer', 'All frames of this layer'],
  ['frame', 'All layers of this frame'],
  ['all', 'Everything'],
  ['range', 'Timeline selection'],
];

/** The cels a scope covers; a scope that resolves to nothing falls back to the current cel */
function scopeCels(scope: Scope): [number, number][] {
  const { sprite } = state;
  const layers = sprite.layers.map((_, i) => i), frames = sprite.frames.map((_, i) => i);
  let cels: [number, number][];
  switch (scope) {
    case 'layer': cels = frames.map(f => [sprite.layer, f]); break;
    case 'frame': cels = layers.map(l => [l, sprite.frame]); break;
    case 'all': cels = layers.flatMap(l => frames.map(f => [l, f] as [number, number])); break;
    case 'range': cels = sprite.range ? sprite.selectedCels : []; break;
    default: cels = [[sprite.layer, sprite.frame]];
  }
  // A missing timeline range, or one pointing past removed frames, selects nothing:
  // filters then change just the cel on screen instead of throwing or silently doing nothing
  const live = cels.filter(([l, f]) => !!sprite.layers[l]?.cels[f]);
  return live.length ? live : [[sprite.layer, sprite.frame]];
}

export const toColor = (c: Color) => {
  const [r, g, b, a] = c.rgba;
  return packRgba(r, g, b, Math.round(a * 255));
};

/**
 * The one FilterTarget construction shared by the preview and the apply path.
 * `data` is the cel's pixel source; the selection mask and tiled sampling come from the current
 * sprite state, and alpha locking comes from the layer the cel belongs to (not the active one).
 */
export function filterTargetFor(sprite: Sprite, layer: number, data: Uint32Array): FilterTarget {
  const mask = sprite.mask;
  return {
    w: sprite.width, h: sprite.height, data,
    // An empty selection is no selection: the filter then works on the whole cel
    mask: mask && !mask.empty ? mask : null,
    tiledX: state.tiledX, tiledY: state.tiledY,
    lockAlpha: !!sprite.layers[layer]?.background,
  };
}

/** FilterTarget for a specific cel, reading its pixels from the sprite */
export function celFilterTarget(sprite: Sprite, layer: number, frame: number): FilterTarget {
  return filterTargetFor(sprite, layer, sprite.canvasPixels(layer, frame));
}

/** What a filter works on: one cel's pixels, limited to the selection (layer defaults to the active one) */
export function filterTarget(data: Uint32Array, layer = state.sprite.layer): FilterTarget {
  return filterTargetFor(state.sprite, layer, data);
}

/** Whether a filter would actually write this cel (the same guards Sprite.applyFilter uses) */
export function filterableCel(sprite: Sprite, layer: number, frame: number): boolean {
  const l = sprite.layers[layer];
  return !!l && !sprite.lockedDeep(layer) && !l.reference && !!l.cels[frame];
}

/** Applies a filter to the cels of `scope` as one undo step; used by the dialogs and by commands run with arguments */
export function applyFilter(title: string, run: (t: FilterTarget, ch: Channels) => Uint32Array, scope: Scope = 'cel', ch: Channels = ALL_CHANNELS) {
  const { sprite } = state;
  // The written pixels take over from any live preview: nothing transient may outlive the apply
  state.filterPreview = null;
  sprite.applyFilter(title, (data, _mask, layer) => run(filterTargetFor(sprite, layer, data), ch), scopeCels(scope));
  state.save();
}

let nextPreviewToken = 0;

export type FilterPreview = { sprite?: Sprite; layer: number; frame: number; data: Uint32Array; token?: number; };

/**
 * Debounced live preview of the current cel. Every schedule starts a new token, drops pending
 * work and the previous preview at once, and snapshots the cel it previews while computing; results
 * arriving after a newer schedule are discarded so they cannot leak to another cel or other parameters.
 */
export class FilterPreviewSession {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private token = nextPreviewToken++;
  private shown = 0;

  constructor(private readonly delay = 60) { }

  /** Abandons pending work and removes only this session's preview */
  clear() {
    this.token++;
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    if (this.shown && state.filterPreview?.token === this.shown) state.filterPreview = null;
    this.shown = 0;
  }

  /** Recomputes the preview after a short pause; a newer call replaces an older one outright */
  schedule(run: (t: FilterTarget, ch: Channels) => Uint32Array, ch: Channels, facts?: () => boolean) {
    this.clear();
    const token = this.token;
    this.timer = setTimeout(() => {
      this.timer = null;
      // A newer schedule (or a close) makes this result obsolete before it is even computed
      if (token !== this.token) return;
      const sprite = state.sprite;
      const layer = sprite.layer, frame = sprite.frame;
      // A floating selection would be merged into the cel by the apply; its pixels are not in the cel
      // yet, so showing a preview from the cel alone would not match what applying produces
      if (!filterableCel(sprite, layer, frame) || sprite.floating) return;
      // Callers can veto (e.g. a preview toggle turned off after the last render)
      if (facts && !facts()) return;
      // `celFilterTarget` must be built here from this cel's pixels; a preview may never reuse another cel's buffer
      const target = celFilterTarget(sprite, layer, frame);
      const data = run(target, ch);
      if (token !== this.token) return;
      state.filterPreview = { sprite, layer, frame, data, token };
      this.shown = token;
    }, this.delay);
  }
}
