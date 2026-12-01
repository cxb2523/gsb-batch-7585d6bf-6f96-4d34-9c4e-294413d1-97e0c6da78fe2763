import { zoomIdentity } from 'd3-zoom';
import { describe, expect, it } from 'vitest';
import { layouts } from '#lib/layout.js';
import type { LineId } from '#lib/lines.js';
import {
  easeInOut,
  easeOut,
  Fade,
  FADE_MS,
  MapFrame,
  Morph,
  MORPH_MS,
  sameLines,
  ViewState
} from '#lib/map/frame.js';
import { toScreen, toWorld } from '#lib/map/view.js';

const focus = (lines: Set<LineId> | null = null) => ({
  shown: new Set<LineId>(),
  lines,
  station: null,
  train: null
});

describe('the view both layers share', () => {
  it("freezes a frame's view against zooms and resizes that land later", () => {
    const view = new ViewState();
    view.resize(800, 600);
    view.setTransform(zoomIdentity.translate(10, 20).scale(2));
    const frame = view.view();
    // a zoom and a resize arrive before the next frame is planned
    view.setTransform(zoomIdentity.translate(-40, 5).scale(0.5));
    view.resize(1000, 700);
    expect(frame).toEqual({ k: 2, x: 10, y: 20, width: 800, height: 600 });
    expect(view.view()).toEqual({ k: 0.5, x: -40, y: 5, width: 1000, height: 700 });
  });

  it('flags the base layer for repainting whenever the view moves', () => {
    const view = new ViewState();
    expect(view.stale).toBe(true);
    view.stale = false;
    view.setTransform(zoomIdentity);
    expect(view.stale).toBe(true);
    view.stale = false;
    view.resize(640, 480);
    expect(view.stale).toBe(true);
  });

  it('keeps the middle of the map where it was over a resize', () => {
    const view = new ViewState();
    view.setTransform(zoomIdentity.translate(30, -10).scale(2));
    // the first size has nothing to keep in place yet
    expect(view.resize(800, 600)).toEqual({ dx: 0, dy: 0 });
    const centre = toWorld(view.view(), { x: 400, y: 300 });
    const shift = view.resize(1000, 620);
    expect(shift).toEqual({ dx: 100, dy: 10 });
    // the map translates by the shift, as the component applies it
    view.setTransform(view.transform.translate(shift.dx / 2, shift.dy / 2));
    const moved = toScreen(view.view(), centre);
    expect(moved.x).toBeCloseTo(500);
    expect(moved.y).toBeCloseTo(310);
  });
});

describe('the fade both layers share', () => {
  it('knows a pick of lines by what is in it', () => {
    expect(sameLines(null, null)).toBe(true);
    expect(sameLines(new Set(['victoria']), new Set(['victoria']))).toBe(true);
    expect(sameLines(new Set(['victoria']), new Set(['victoria', 'central']))).toBe(false);
    expect(sameLines(null, new Set(['victoria']))).toBe(false);
  });

  it('ramps station names and trains on one schedule', () => {
    const fade = new Fade();
    const victoria = new Set<LineId>(['victoria']);
    expect(fade.retarget(victoria, 1000)).toBe(true);
    expect(fade.lensAt(1000)).toEqual({ previous: null, fade: 0 });
    expect(fade.lensAt(1000 + FADE_MS / 2).fade).toBeCloseTo(easeOut(0.5), 6);
    expect(fade.lensAt(1000 + FADE_MS)).toEqual({ previous: null, fade: 1 });
    expect(fade.lensAt(1000 + FADE_MS * 2).fade).toBe(1);
  });

  it('fades from the last pick when retargeted mid-fade', () => {
    const fade = new Fade();
    const victoria = new Set<LineId>(['victoria']);
    const central = new Set<LineId>(['central']);
    fade.retarget(victoria, 1000);
    expect(fade.retarget(central, 1100)).toBe(true);
    expect(fade.lensAt(1100).previous).toBe(victoria);
    expect(fade.lensAt(1100).fade).toBe(0);
  });

  it('does not restart for a new set of the same lines', () => {
    const fade = new Fade();
    fade.retarget(new Set<LineId>(['victoria']), 1000);
    expect(fade.retarget(new Set<LineId>(['victoria']), 1200)).toBe(false);
    expect(fade.lensAt(1200).fade).toBeCloseTo(easeOut(0.5), 6);
  });

  it('settles at once when calm', () => {
    const fade = new Fade();
    fade.retarget(new Set<LineId>(['victoria']), 1000);
    expect(fade.lensAt(1050, true).fade).toBe(1);
  });
});

describe('the layout both layers share', () => {
  it('starts and stays on the geographic map', () => {
    const morph = new Morph();
    expect(morph.layoutAt(0)).toBe(layouts.geographic);
    expect(morph.layoutAt(99999)).toBe(layouts.geographic);
  });

  it('jumps straight to a style before anything is painted', () => {
    const morph = new Morph();
    morph.jump(layouts.schematic);
    expect(morph.layoutAt(0)).toBe(layouts.schematic);
    expect(morph.pin).toBeNull();
  });

  it('folds tracks and trains through one layout per frame', () => {
    const morph = new Morph();
    morph.start(layouts.schematic, 1000, null);
    const halfway = 1000 + MORPH_MS / 2;
    const mid = morph.layoutAt(halfway);
    // the same instance within a frame, so the layers cannot be given different maps
    expect(morph.layoutAt(halfway)).toBe(mid);
    expect(mid).not.toBe(layouts.geographic);
    expect(mid).not.toBe(layouts.schematic);
    // halfway through the fold, a station sits halfway between the two maps
    expect(mid.at[0].x).toBeCloseTo(
      (layouts.geographic.at[0].x + layouts.schematic.at[0].x) / 2,
      6
    );
    expect(mid.at[0].y).toBeCloseTo(
      (layouts.geographic.at[0].y + layouts.schematic.at[0].y) / 2,
      6
    );
  });

  it('lands exactly on the target map when the fold ends', () => {
    const morph = new Morph();
    morph.start(layouts.schematic, 1000, null);
    expect(morph.layoutAt(1000 + MORPH_MS)).toBe(layouts.schematic);
    expect(morph.layoutAt(100000)).toBe(layouts.schematic);
  });

  it('turns round from wherever the last fold had got to', () => {
    const morph = new Morph();
    morph.start(layouts.schematic, 1000, null);
    const reached = morph.layoutAt(1600);
    morph.start(layouts.geographic, 1600, null);
    const back = morph.layoutAt(1600);
    expect(back.at[0].x).toBeCloseTo(reached.at[0].x, 6);
    expect(back.at[0].y).toBeCloseTo(reached.at[0].y, 6);
    expect(morph.layoutAt(1600 + MORPH_MS)).toBe(layouts.geographic);
  });

  it('eases in and out, passing the middle halfway through', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(0.5)).toBe(0.5);
    expect(easeInOut(1)).toBe(1);
    expect(easeOut(0)).toBe(0);
    expect(easeOut(1)).toBe(1);
    expect(easeOut(0.5)).toBeCloseTo(0.875, 6);
  });
});

describe('the frame plan both layers draw from', () => {
  it('hands one view, fade and layout to the base and the trains', () => {
    const frames = new MapFrame();
    frames.view.resize(800, 600);
    frames.view.setTransform(zoomIdentity.translate(1, 2).scale(0.5));
    frames.fade.retarget(new Set<LineId>(['victoria']), 100);
    frames.morph.start(layouts.schematic, 100, null);
    const plan = frames.plan(200, focus(), false);
    expect(plan.view).toEqual(frames.view.view());
    expect(plan.layout).toBe(frames.morph.layoutAt(200));
    expect(plan.lens).toMatchObject({ lines: null, station: null, train: null });
    expect(plan.lens.fade).toBeGreaterThan(0);
    expect(plan.lens.fade).toBeLessThan(1);
    expect(plan.repaintBase).toBe(true);
  });

  it('never lets the trains draw a view the base has not painted', () => {
    const frames = new MapFrame();
    frames.view.resize(800, 600);
    expect(frames.plan(1000, focus(), false).repaintBase).toBe(true);
    frames.painted();
    expect(frames.plan(1016, focus(), false).repaintBase).toBe(false);
    // a zoom lands between frames: the base repaints before trains use the new view
    frames.view.setTransform(zoomIdentity.translate(12, -4).scale(1.5));
    expect(frames.plan(1033, focus(), false).repaintBase).toBe(true);
    frames.painted();
    // a resize does the same
    frames.view.resize(1000, 600);
    expect(frames.plan(1050, focus(), false).repaintBase).toBe(true);
  });

  it('repaints the base through a fade, then settles with nothing left over', () => {
    const frames = new MapFrame();
    frames.view.resize(800, 600);
    frames.painted();
    frames.fade.retarget(new Set<LineId>(['central']), 2000);
    const fading = frames.plan(2100, focus(new Set(['central'])), false);
    expect(fading.lens.fade).toBeLessThan(1);
    expect(fading.repaintBase).toBe(true);
    frames.painted();
    const done = frames.plan(2000 + FADE_MS + 1, focus(new Set(['central'])), false);
    expect(done.lens.fade).toBe(1);
    expect(done.repaintBase).toBe(false);
  });

  it('repaints the base while a fold is on, however the fade is doing', () => {
    const frames = new MapFrame();
    frames.view.resize(800, 600);
    frames.painted();
    frames.morph.start(layouts.schematic, 5000, {
      station: 0,
      at: { x: 400, y: 300 },
      zoom: [0.05, 0.08]
    });
    const plan = frames.plan(5100, focus(), false);
    expect(plan.morphing).toBe(true);
    expect(plan.repaintBase).toBe(true);
    expect(plan.layout).not.toBe(layouts.geographic);
  });

  it('idles once settled, unless a train is selected', () => {
    const frames = new MapFrame();
    expect(frames.busy(1000, false, false)).toBe(true);
    frames.painted();
    expect(frames.busy(1000, false, false)).toBe(false);
    expect(frames.busy(1000, false, true)).toBe(true);
    frames.fade.retarget(new Set<LineId>(['victoria']), 1000);
    expect(frames.busy(1100, false, false)).toBe(true);
    expect(frames.busy(1100, true, false)).toBe(false);
    expect(frames.busy(1000 + FADE_MS + 1, false, false)).toBe(false);
  });
});
