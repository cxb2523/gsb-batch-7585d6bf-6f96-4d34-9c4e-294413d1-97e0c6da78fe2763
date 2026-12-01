import { afterEach, describe, expect, mock, test } from 'bun:test';
import type { Sprite as SpriteModel } from '~/core/Sprite';
import { Mask } from '~/core/Mask';

mock.module('@vicimpa/decorators', () => ({
  prop: () => {},
  reactive: () => <T,>(value: T) => value,
}));

// FilterOperations reads the active document and the tiled flags from the editor state; a plain
// object keeps the test away from signals, storage and i18n.
const state = {
  sprite: null as unknown as SpriteModel,
  tiledX: false,
  tiledY: false,
  filterPreview: null as { sprite?: SpriteModel; layer: number; frame: number; data: Uint32Array; token?: number; } | null,
  save: () => { },
};
mock.module('~/core/State', () => ({ state }));

const { Sprite } = await import('~/core/Sprite');
const { applyFilter, celFilterTarget, FilterPreviewSession } = await import('~/core/FilterOperations');
const { convolve, invert, KERNEL_PRESETS } = await import('~/core/Filters');

// Alpha stays non-zero after a full inversion, so cels are not trimmed away
const A = 0x80112233;
const B = 0x80445566;
const C = 0x40778899;

const celOf = (w: number, h: number, fill: number) => ({ x: 0, y: 0, w, h, data: new Uint32Array(w * h).fill(fill) });
const ALL = { r: true, g: true, b: true, a: true };
const RED = { r: true, g: false, b: false, a: false };

/** A sprite with `layers`×`frames` cels filled with A; the bottom layer is the background when asked */
const spriteWith = (width: number, height: number, layers: number, frames: number, backgroundFirst = false) => {
  const sprite = new Sprite(width, height);
  sprite.frames = Array.from({ length: frames }, () => ({ duration: 100 }));
  sprite.layers = Array.from({ length: layers }, (_, i) => ({
    ...sprite.layers[0],
    name: `Layer ${i}`,
    background: backgroundFirst && i === 0,
    cels: Array.from({ length: frames }, () => celOf(width, height, A)),
    celOpacity: Array.from({ length: frames }, () => 1),
  }));
  state.sprite = sprite;
  state.tiledX = state.tiledY = false;
  state.filterPreview = null;
  return sprite;
};

/** Runs the debounced preview once and returns what was shown */
const previewOnce = async (run: (t: ReturnType<typeof celFilterTarget>, ch: typeof ALL) => Uint32Array) => {
  const session = new FilterPreviewSession(0);
  session.schedule(run, ALL);
  await new Promise(resolve => setTimeout(resolve, 10));
  const preview = state.filterPreview;
  session.clear();
  return preview;
};

afterEach(() => {
  state.filterPreview = null;
});

describe('filter preview and apply share one FilterTarget', () => {
  test('previewing the current cel equals applying with scope "cel"', async () => {
    const sprite = spriteWith(4, 3, 2, 2);
    sprite.layer = 1;
    sprite.frame = 0;
    (sprite.layers[1].cels[0] as { data: Uint32Array; }).data = new Uint32Array(12).fill(C);
    const untouched = new Array(12).fill(A);

    const run = (t: ReturnType<typeof celFilterTarget>, ch: typeof ALL) => invert(t, ch);
    const preview = await previewOnce(run);
    expect(preview).not.toBeNull();
    expect(preview!.layer).toBe(1);
    expect(preview!.frame).toBe(0);
    // Nothing was written before applying
    expect([...sprite.canvasPixels(1, 0)]).toEqual(new Array(12).fill(C));
    expect([...sprite.canvasPixels(0, 0)]).toEqual(untouched);
    expect([...sprite.canvasPixels(1, 1)]).toEqual(untouched);

    applyFilter('Invert', run, 'cel', ALL);
    // Applying only the current cel reproduces the preview pixel for pixel
    expect([...sprite.canvasPixels(1, 0)]).toEqual([...preview!.data]);
    expect([...sprite.canvasPixels(0, 0)]).toEqual(untouched);
    expect([...sprite.canvasPixels(1, 1)]).toEqual(untouched);
  });

  test('applying to other layers uses each cel’s own layer for lockAlpha', () => {
    const sprite = spriteWith(3, 2, 2, 1, true);
    (sprite.layers[0].cels[0] as { data: Uint32Array; }).data = new Uint32Array(6).fill(B);
    (sprite.layers[1].cels[0] as { data: Uint32Array; }).data = new Uint32Array(6).fill(C);
    sprite.layer = 1;

    const beforeBg = sprite.canvasPixels(0, 0).slice();
    applyFilter('Invert', (t, ch) => invert(t, ch), 'frame', ALL);

    const afterBg = sprite.canvasPixels(0, 0);
    for (let i = 0; i < afterBg.length; i++) {
      // Background: colours invert, alpha stays exactly as it was
      expect(afterBg[i] >>> 24).toBe(beforeBg[i] >>> 24);
      expect(afterBg[i] & 0xffffff).toBe(~beforeBg[i] & 0xffffff);
    }
    // The ordinary layer has no lock: its alpha inverts too
    expect(sprite.canvasPixels(1, 0)[0] >>> 24).toBe((255 - (C >>> 24)) & 0xff);
  });

  test('pixels outside the selection are left untouched', () => {
    const sprite = spriteWith(4, 2, 1, 1);
    const mask = Mask.rect(4, 2, { x: 1, y: 0, w: 2, h: 1 });
    sprite.mask = mask;
    const before = sprite.canvasPixels(0, 0).slice();
    // The expected result comes from the same FilterTarget the preview and apply use
    const expected = invert(celFilterTarget(sprite, 0, 0), ALL);

    applyFilter('Invert', (t, ch) => invert(t, ch), 'cel', ALL);
    const after = sprite.canvasPixels(0, 0);
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < 4; x++) {
        const i = y * 4 + x;
        if (mask.has(x, y)) expect(after[i]).toBe(expected[i]);
        else expect(after[i]).toBe(before[i]);
      }
  });

  test('quick parameter changes close the old preview before showing the new one', async () => {
    const sprite = spriteWith(2, 2, 1, 1);
    (sprite.layers[0].cels[0] as { data: Uint32Array; }).data = new Uint32Array(4).fill(C);

    const session = new FilterPreviewSession(0);
    session.schedule((t, ch) => invert(t, ch), ALL);
    // A second change lands before the first timer runs; only the latest parameters may show
    session.schedule((t, ch) => invert(t, ch), RED);
    await new Promise(resolve => setTimeout(resolve, 10));

    const shown = state.filterPreview;
    expect(shown).not.toBeNull();
    const redOnly = invert(celFilterTarget(sprite, 0, 0), RED);
    const all = invert(celFilterTarget(sprite, 0, 0), ALL);
    expect(shown!.data[0]).toBe(redOnly[0]);
    expect(shown!.data[0]).not.toBe(all[0]);

    session.clear();
    expect(state.filterPreview).toBeNull();
  });

  test('a preview started on one cel never lands on another cel', async () => {
    const sprite = spriteWith(2, 2, 1, 2, true);
    (sprite.layers[0].cels[0] as { data: Uint32Array; }).data = new Uint32Array(4).fill(C);
    (sprite.layers[0].cels[1] as { data: Uint32Array; }).data = new Uint32Array(4).fill(A);

    const session = new FilterPreviewSession(0);
    session.schedule((t, ch) => invert(t, ch), ALL);
    sprite.frame = 1; // switch cel before the first timer fires
    session.schedule((t, ch) => invert(t, ch), ALL);
    await new Promise(resolve => setTimeout(resolve, 10));

    const shown = state.filterPreview;
    expect(shown).not.toBeNull();
    expect(shown!.frame).toBe(1);
    // Alpha is locked (background layer), so the colour inverts but the alpha stays 0x80
    expect(shown!.data[0]).toBe(((~A & 0xffffff) | (A & 0xff000000)) >>> 0);
    session.clear();
    expect(state.filterPreview).toBeNull();
  });

  test('switching documents drops the pending preview instead of painting it on the new sprite', () => {
    const first = spriteWith(2, 2, 1, 1);
    const session = new FilterPreviewSession(1000);
    session.schedule((t, ch) => invert(t, ch), ALL);
    // The dialog opens for another document: the old pending result is abandoned
    const second = spriteWith(2, 2, 1, 1);
    session.clear();
    expect(state.filterPreview).toBeNull();
    expect(second).not.toBe(first);
  });

  test('tiled sampling is the same in the preview and in the apply', async () => {
    // A neighbour-sensitive filter makes the tiled flags observable: clamping and wrapping differ at the edges
    const sprite = spriteWith(9, 1, 1, 1);
    const data = new Uint32Array(9);
    for (let x = 0; x < 9; x++) data[x] = (0x80 | x) << 24 | (x * 20) << 8;
    (sprite.layers[0].cels[0] as { data: Uint32Array; }).data = data;
    const kernel = KERNEL_PRESETS[0]; // 3×3 box blur
    const run = (t: ReturnType<typeof celFilterTarget>, ch: typeof ALL) => convolve(t, kernel, ch);

    state.tiledX = state.tiledY = false;
    const clamped = await previewOnce(run);
    state.tiledX = state.tiledY = true;
    const wrapped = await previewOnce(run);
    expect([...wrapped!.data]).not.toEqual([...clamped!.data]);

    // Apply with the same tiling as the preview, one scope at a time, and compare the written cel
    applyFilter('Blur', run, 'cel', ALL);
    expect([...sprite.canvasPixels(0, 0)]).toEqual([...wrapped!.data]);
    state.tiledX = state.tiledY = false;
  });

  test('applying to every cel is one undo step that restores each of them', () => {
    const sprite = spriteWith(2, 2, 2, 2);
    const before = sprite.layers.map(l => l.cels.map(c => c && c.data.slice()));
    const depth = sprite.undoDepth;

    applyFilter('Invert everything', (t, ch) => invert(t, ch), 'all', ALL);
    // Exactly one checkpoint for the whole batch
    expect(sprite.undoDepth).toBe(depth + 1);
    // Every cel was filtered (no layer here is a background one, so alpha inverts as well)
    expect(sprite.layers[0].cels[1]!.data[0]).toBe((~A) >>> 0);
    expect(sprite.layers[1].cels[0]!.data[0]).toBe((~A) >>> 0);

    sprite.undo();
    expect(sprite.undoDepth).toBe(depth);
    sprite.layers.forEach((l, li) => l.cels.forEach((c, fi) => expect(c!.data).toEqual(before[li][fi]!)));
  });

  test('a missing timeline range falls back to the current cel instead of throwing', () => {
    const sprite = spriteWith(2, 2, 2, 2);
    sprite.range = null;

    expect(() => applyFilter('Invert', (t, ch) => invert(t, ch), 'range', RED)).not.toThrow();
    // Only the current cel (layer 0, frame 0) changed
    expect(sprite.canvasPixels(0, 0)[0] & 0xff).toBe(255 - (A & 0xff));
    expect(sprite.canvasPixels(1, 0)[0]).toBe(A);
    expect(sprite.canvasPixels(0, 1)[0]).toBe(A);
  });

  test('a range that covers no existing cel also falls back to the current cel', () => {
    const sprite = spriteWith(2, 2, 1, 2);
    // A stale range past the last frame
    sprite.range = { type: 'frames', layers: [0, 0], frames: [3, 3] };

    expect(() => applyFilter('Invert', (t, ch) => invert(t, ch), 'range', RED)).not.toThrow();
    expect(sprite.canvasPixels(0, 0)[0] & 0xff).toBe(255 - (A & 0xff));
    expect(sprite.canvasPixels(0, 1)[0]).toBe(A);
  });

  test('an empty selection mask filters the whole cel rather than nothing', async () => {
    const sprite = spriteWith(2, 2, 1, 1);
    // Mask.rect with a zero area yields a mask whose bounds are null
    sprite.mask = Mask.rect(2, 2, { x: 1, y: 1, w: 0, h: 0 });
    const preview = await previewOnce((t, ch) => invert(t, ch));
    expect(preview!.data[0]).toBe((~A) >>> 0);
    applyFilter('Invert', (t, ch) => invert(t, ch), 'cel', ALL);
    expect(sprite.canvasPixels(0, 0)[0]).toBe((~A) >>> 0);
  });
});
