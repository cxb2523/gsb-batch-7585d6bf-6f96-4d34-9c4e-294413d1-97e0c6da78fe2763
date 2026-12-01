<script lang="ts">
  import { select } from 'd3-selection';
  import 'd3-transition';
  import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
  import { onMount } from 'svelte';
  import { t } from '#lib/i18n/i18n.svelte.js';
  import { layouts, type Layout, type Style } from '#lib/layout.js';
  import type { Live } from '#lib/live.svelte.js';
  import { distance, middle, type Point } from '#lib/network.js';
  import {
    paintLabels,
    paintNetwork,
    paintTrains,
    type Box,
    type Closures,
    type Focus,
    type Hit,
    type Inset,
    type Label,
    type Palette
  } from './painter.js';
  import { readPalette } from './palette.js';
  import { MapFrame, type Pin } from './frame.js';
  import { toScreen, toWorld } from './view.js';

  export type Tap = { kind: 'train'; key: string } | { kind: 'station'; index: number } | null;

  interface Props {
    live: Live;
    focus: Pick<Focus, 'shown' | 'lines' | 'station' | 'train' | 'alone'>;
    follow: boolean;
    inset: Inset;
    style: Style;
    dark: boolean;
    calm: boolean;
    /** Zoom, from 0 all the way out to 1 all the way in */
    level?: number;
    label: string;
    you: Point | null;
    /** Part of a page that scrolls past it, so a wheel scrolls on and only ctrl or a pinch zooms */
    inPage?: boolean;
    onpick: (tap: Tap) => void;
    onwander: () => void;
  }

  let {
    live,
    focus,
    follow,
    inset,
    style,
    dark,
    calm,
    level = $bindable(0),
    label,
    you,
    inPage = false,
    onpick,
    onwander
  }: Props = $props();

  const [FURTHEST, CLOSEST] = [0.004, 1.6];
  // roughly zones 1 and 2, or just zone 1 on a phone
  const START = (wide: boolean) => [
    { x: wide ? -8_000 : -3_800, y: wide ? -5_500 : -3_000 },
    { x: wide ? 8_000 : 3_800, y: wide ? 5_000 : 2_600 }
  ];

  let wrap: HTMLDivElement;
  let base: HTMLCanvasElement;
  let top: HTMLCanvasElement;
  let behaviour: ZoomBehavior<HTMLCanvasElement, unknown>;
  /** The view, fade and layout both layers share, worked out once a frame */
  const frames = new MapFrame();
  let palette: Palette | null = null;
  /** When the last frame was drawn */
  let painted = 0;
  let stationHits = new Map<number, Hit>();
  let labels: Label[] = [];
  let outgoing: Label[] = [];
  let trainHits = new Map<string, Hit>();

  const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

  const bounds = (points: Point[]) => {
    const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)];
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  };

  const reach = $derived(bounds(layouts[style].at));

  // the middle of the uncovered map can go anywhere over the network, at any zoom
  function constrain(t: ZoomTransform) {
    const { width, height } = frames.view.size;
    const [x, y] = t.invert([(inset.left + width) / 2, (height - inset.bottom) / 2]);
    return t.translate(x - clamp(x, reach.x0, reach.x1), y - clamp(y, reach.y0, reach.y1));
  }

  /** Zooms to fit some real places in the bit of the map the panels aren't covering */
  export function flyTo(places: Point[], maxK = 0.12, instant = false) {
    if (places.length) fit(() => places.map(layouts[style].place), maxK, instant);
  }

  function fit(points: () => Point[], maxK: number, instant = false) {
    if (!frames.view.size.width) return;
    // worked out as it sets off, by when the page has put back a saved map style
    select(top)
      .transition()
      .duration(instant || calm ? 0 : 1100)
      .call(behaviour.transform, () => {
        const { x0, y0, x1, y1 } = bounds(points());
        const { width, height } = frames.view.size;
        const [w, h] = [width - inset.left, height - inset.bottom];
        const k = clamp(
          Math.min((w * 0.8) / (x1 - x0 || 1), (h * 0.8) / (y1 - y0 || 1)),
          0.005,
          maxK
        );
        return zoomIdentity
          .translate(inset.left + w / 2, h / 2)
          .scale(k)
          .translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
      });
  }

  export function zoomBy(factor: number) {
    select(top)
      .transition()
      .duration(calm ? 0 : 300)
      .call(behaviour.scaleBy, factor);
  }

  export function zoomTo(level: number) {
    select(top).call(behaviour.scaleTo, FURTHEST * (CLOSEST / FURTHEST) ** level);
  }

  export function takeFocus() {
    wrap.focus();
  }

  function nearest<K>(hits: Map<K, Hit>, at: Point): K | null {
    let best: K | null = null;
    let bestDistance = Infinity;
    for (const [key, hit] of hits) {
      const d = Math.hypot(hit.x - at.x, hit.y - at.y);
      if (d < hit.radius && d < bestDistance) [best, bestDistance] = [key, d];
    }
    return best;
  }

  const within = (at: Point, { x, y, w, h }: Box) =>
    at.x >= x && at.x <= x + w && at.y >= y && at.y <= y + h;

  // names are painted over the trains, so a click on one goes to its station
  function pickAt(at: Point): Tap {
    const label = labels.find(({ box }) => within(at, box));
    if (label) return { kind: 'station', index: label.station };
    const train = nearest(trainHits, at);
    if (train !== null) return { kind: 'train', key: train };
    const station = nearest(stationHits, at);
    return station !== null ? { kind: 'station', index: station } : null;
  }

  const pointer = ({ clientX, clientY }: MouseEvent | Touch) => {
    const box = top.getBoundingClientRect();
    return { x: clientX - box.left, y: clientY - box.top };
  };

  function onkeydown(event: KeyboardEvent) {
    const pan: Record<string, [number, number]> = {
      ArrowLeft: [120, 0],
      ArrowRight: [-120, 0],
      ArrowUp: [0, 120],
      ArrowDown: [0, -120]
    };
    if (pan[event.key]) {
      const [dx, dy] = pan[event.key];
      const { k } = frames.view.transform;
      select(top).call(behaviour.translateBy, dx / k, dy / k);
    } else if (event.key === '+' || event.key === '=') zoomBy(1.5);
    else if (event.key === '-') zoomBy(1 / 1.5);
    else if (event.key === 'Escape') onpick(null);
    else return;
    event.preventDefault();
  }

  function resize() {
    const ratio = window.devicePixelRatio || 1;
    // the map keeps the same place in its middle as it changes size, as a page's panels move
    const { dx, dy } = frames.view.resize(wrap.clientWidth, wrap.clientHeight);
    if (dx || dy) {
      const { k } = frames.view.transform;
      select(top).call(behaviour.translateBy, dx / k, dy / k);
    }
    // both layers take the same size and pixel ratio, so a world point lands on the same pixel
    const { width, height } = frames.view.size;
    for (const canvas of [base, top]) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      canvas.getContext('2d')!.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
  }

  $effect(() => {
    palette = readPalette(wrap, dark);
    frames.dirty = true;
  });

  const closed: Closures = $derived(
    new Map(live.snapshot?.status.map(({ id, closed }) => [id, new Set(closed)]))
  );

  $effect(() => {
    void closed;
    frames.dirty = true;
  });

  $effect(() => {
    // picking lines fades the rest back rather than cutting; the names going out step aside
    if (frames.fade.retarget(focus.lines, performance.now())) outgoing = labels;
    void [focus.shown, focus.station, focus.train, focus.alone, inset];
    frames.dirty = true;
  });

  // switching maps folds one into the other round the station in the middle, zooming as it
  // goes so the same stations stay in view

  /** How spread out some stations are on a map */
  function spread(layout: Layout, stations: number[]) {
    const points = stations.map((i) => layout.at[i]);
    const centre = middle(points);
    return Math.sqrt(points.reduce((sum, p) => sum + distance(p, centre) ** 2, 0) / points.length);
  }

  /** The station in the middle of the view, and the zoom that keeps what's around it in view */
  function pinFor(from: Layout, to: Layout): Pin {
    const v = frames.view.view();
    const aim = toWorld(v, {
      x: inset.left + (v.width - inset.left) / 2,
      y: (v.height - inset.bottom) / 2
    });
    const station = from.at.reduce(
      (best, p, i) => (distance(p, aim) < distance(from.at[best], aim) ? i : best),
      0
    );
    const inView = from.at.flatMap((p, i) => {
      const { x, y } = toScreen(v, p);
      return x > inset.left && x < v.width && y > 0 && y < v.height - inset.bottom ? [i] : [];
    });
    const k = inView.length > 1 ? (v.k * spread(from, inView)) / spread(to, inView) : v.k;
    return { station, at: toScreen(v, from.at[station]), zoom: [v.k, clamp(k, FURTHEST, CLOSEST)] };
  }

  $effect(() => {
    const to = layouts[style];
    if (to === frames.morph.to) return;
    // nothing's on screen yet, so there's nothing to fold
    if (!painted) {
      frames.morph.jump(to);
      return;
    }
    const now = performance.now();
    const from = frames.morph.layoutAt(now, calm);
    frames.morph.start(to, now, pinFor(from, to), calm);
  });

  onMount(() => {
    const baseCtx = base.getContext('2d')!;
    const topCtx = top.getContext('2d')!;
    behaviour = zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([FURTHEST, CLOSEST])
      .constrain(constrain)
      .tapDistance(30)
      .filter((event) =>
        event.type === 'wheel' ? event.ctrlKey || !inPage : !event.ctrlKey && !event.button
      )
      .on('zoom', (event) => {
        frames.view.setTransform(event.transform);
        level = Math.log(event.transform.k / FURTHEST) / Math.log(CLOSEST / FURTHEST);
        if (event.sourceEvent) onwander();
      });
    // d3 spots double taps as well, which phones don't send on as double clicks
    select(top)
      .call(behaviour)
      .on('dblclick.zoom', (event: MouseEvent | TouchEvent) => {
        const at = 'changedTouches' in event ? event.changedTouches[0] : event;
        const spot = toWorld(frames.view.view(), pointer(at));
        fit(() => [spot], Math.min(CLOSEST, frames.view.transform.k * 2.2));
      });

    const observer = new ResizeObserver(resize);
    observer.observe(wrap);
    resize();
    // moving to a screen with a different pixel density doesn't resize anything
    let density: MediaQueryList;
    const watchDensity = () => {
      density = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      density.addEventListener('change', onDensity, { once: true });
    };
    const onDensity = () => {
      resize();
      watchDensity();
    };
    watchDensity();
    flyTo(START(frames.view.size.width >= 600), 1, true);
    document.fonts?.load('12px "Hammersmith One"').then(() => (frames.dirty = true));

    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      frame = requestAnimationFrame(tick);
      if (!palette) return;
      // far out, trains crawl a pixel a second, so there's no need for 60 frames of it
      const busy = frames.busy(now, calm, focus.train !== null);
      const every = busy ? 0 : 1000 / clamp(frames.view.transform.k * 160, 12, 60);
      if (now - painted < every) return;
      const dt = Math.min(0.25, (now - last) / 1000);
      last = painted = now;
      const layout = frames.morph.layoutAt(now, calm);
      if (frames.morph.pin) {
        const { station, at, zoom } = frames.morph.pin;
        const k = zoom[0] * (zoom[1] / zoom[0]) ** frames.morph.progressAt(now, calm);
        const p = layout.at[station];
        const pinned = zoomIdentity.translate(at.x - p.x * k, at.y - p.y * k).scale(k);
        select(top).call(behaviour.transform, pinned);
        if (layout === frames.morph.to) frames.morph.pin = null;
      }
      live.fleet.step(Date.now(), dt, layout);
      const followed = follow && focus.train ? live.fleet.trains.get(focus.train) : undefined;
      if (followed) {
        const v = frames.view.view();
        const [w, h] = [v.width - inset.left, v.height - inset.bottom];
        const want = { x: inset.left + w / 2, y: h / 2 };
        const here = { x: followed.shown.x * v.k + v.x, y: followed.shown.y * v.k + v.y };
        const k = 1 - Math.exp(-dt / 0.35);
        const [dx, dy] = [(want.x - here.x) * k, (want.y - here.y) * k];
        // the whole network repaints on every nudge, so ignore the sub-pixel ones
        if (Math.hypot(dx, dy) > 0.75) select(top).call(behaviour.translateBy, dx / v.k, dy / v.k);
      }
      // one plan for the frame: the base and the trains draw the same view, fade and layout
      const plan = frames.plan(now, focus, calm);
      if (plan.repaintBase) {
        const network = paintNetwork(
          baseCtx,
          plan.view,
          plan.layout,
          palette,
          plan.lens,
          closed,
          inset
        );
        [stationHits, labels] = [network.hits, network.labels];
        frames.painted();
      }
      trainHits = paintTrains(
        topCtx,
        plan.view,
        plan.layout,
        palette,
        plan.lens,
        live.fleet.trains.values(),
        calm ? 0 : now / 260,
        you
      );
      // names would only smear about while the map moves, so they step out and back
      const named = (1 - 2 * frames.morph.progressAt(now, calm)) ** 2;
      if (plan.lens.fade < 1) paintLabels(topCtx, palette, outgoing, (1 - plan.lens.fade) * named);
      else outgoing = [];
      paintLabels(topCtx, palette, labels, plan.lens.fade * named);
    });

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      density.removeEventListener('change', onDensity);
      select(top).on('.zoom', null);
    };
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="map"
  bind:this={wrap}
  tabindex="0"
  role="region"
  aria-roledescription="map"
  aria-label={label}
  aria-describedby="map-keys"
  {onkeydown}
>
  <p id="map-keys" class="visually-hidden">
    {t.map.keys}
  </p>
  <canvas bind:this={base} aria-hidden="true"></canvas>
  <canvas
    bind:this={top}
    class="live"
    aria-hidden="true"
    onclick={(event) => onpick(pickAt(pointer(event)))}
    onpointermove={(event) => {
      if (event.buttons) return;
      top.style.cursor = pickAt(pointer(event)) ? 'pointer' : '';
    }}
  ></canvas>
</div>

<style>
  .map {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background: var(--paper);
    touch-action: none;

    canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
    }

    .live {
      cursor: grab;

      &:active {
        cursor: grabbing;
      }
    }

    &:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: -3px;
    }
  }
</style>
