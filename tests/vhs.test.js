// State tests for the VHS filter's tape transport.
//
// The filter's `frame()` is driven here by hand with fake onset signals and a fake
// clock (`seconds` / `dt`); no audio, renderer or canvas is involved. The recorder's
// on-screen OSD module is replaced with a recorder of its `write()` calls, so the
// corner lettering (PLAY / FF / REW and the tape counter) can be asserted exactly and
// checked against the transport state that produced it.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Vector2 } from 'three';
import { screenUV, uniform, vec3 } from 'three/tsl';
import vhs from '../src/looks/filter/vhs.js';

// Append-only log of every OSD line the filter asks for, plus the newest text of each
// `corner:row`. Created through `vi.hoisted` so the mocked module factory can share it.
const recorder = vi.hoisted(() => {
  const writes = [];
  const latest = new Map();
  return {
    writes,
    latest,
    reset() {
      writes.length = 0;
      latest.clear();
    },
    makeOsd() {
      return {
        write(corner, row, text) {
          writes.push({ corner, row, text });
          latest.set(`${corner}:${row}`, text);
        },
        clear() {
          latest.clear();
        },
        update() {},
        at: null, // replaced by the mock factory with TSL nodes safe for build()
        dispose: vi.fn(),
      };
    },
  };
});

vi.mock('../src/looks/lib/filter-osd.js', async () => {
  const { float, vec3: tslVec3 } = await import('three/tsl');
  // `osd.at(point)` is used while building the shader graph; the state tests never
  // render it, so give it constant, black coverage nodes.
  const at = () => ({ r: float(0), g: float(0), b: float(0), a: float(0), rgb: tslVec3(0, 0, 0) });
  return {
    createCorners: () => {
      const osd = recorder.makeOsd();
      osd.at = at;
      return osd;
    },
  };
});

// `0:01:49` -> 109 seconds, so counter readouts can be compared as numbers.
const counterSeconds = (text) => {
  if (typeof text !== 'string') return null;
  const [h, m, s] = text.split(':').map(Number);
  return h * 3600 + m * 60 + s;
};

const PLAY = 'PLAY ▶';
const FF = 'FF ▶▶';
const REW = 'REW ◀◀';

// Mounts one fresh VHS filter with controllable signals and a fake clock. The clock's
// `seconds` only seeds the counter on the first frame (as the real page timestamp does);
// every later value is integrated from `dt`, which the tests choose.
function mountVhs({ startSeconds = 100 } = {}) {
  recorder.reset();
  const signals = { drop: { value: 0 }, beat: { value: 0 } };
  const still = { value: 0 };
  const shared = { signals, still };
  // A minimal but real TSL context: the graph is built exactly as in the app, with the
  // picture input a constant colour instead of a texture.
  const context = {
    colour: { sample: () => ({ rgb: vec3(0.32, 0.4, 0.46) }) },
    uv: screenUV,
    resolution: uniform(new Vector2(1280, 720)),
    pixelRatio: uniform(1),
    time: uniform(0),
  };
  const made = vhs.build(context);
  let clock = startSeconds;

  function frame(dt = 0.1, cue = {}) {
    if (cue.drop) signals.drop.value = 1;
    if (cue.beat) signals.beat.value = 1;
    if (cue.still !== undefined) still.value = cue.still ? 1 : 0;
    made.frame({ seconds: clock, dt, shared });
    clock += dt;
    // The onset detector fires on a high reading followed by a lower one; a one-frame
    // pulse is a controllable fake drop/beat and clearing it arms the next edge.
    if (cue.drop) signals.drop.value = 0;
    if (cue.beat) signals.beat.value = 0;
    return readOsd();
  }

  function readOsd() {
    const counter = recorder.latest.get('tr:0') ?? null;
    return {
      mode: recorder.latest.get('tl:0') ?? null,
      counter,
      seconds: counterSeconds(counter),
      sp: recorder.latest.get('tr:1') ?? null,
    };
  }

  function run(count, dt = 0.1, cue) {
    const snapshots = [];
    for (let i = 0; i < count; i++) {
      snapshots.push(frame(dt, typeof cue === 'function' ? cue(i) : cue));
    }
    return snapshots;
  }

  return { frame, run, readOsd, signals, still, recorder, dispose: made.dispose };
}

// Fixed wall clock so the camcorder clock/date lines cannot make an unchanged transport
// look like a new OSD write mid-test.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 0, 1, 12, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('vhs tape transport', () => {
  test('the corner readout starts in PLAY with the counter seeded from the clock', () => {
    const h = mountVhs();
    const first = h.frame(0.1);
    expect(first.mode).toBe(PLAY);
    expect(first.sp).toBe('SP');
    expect(first.seconds).toBe(100);
    // Normal play advances the counter at 1x: ten 0.1 s frames add one second.
    h.run(9, 0.1);
    expect(h.readOsd().mode).toBe(PLAY);
    expect(h.readOsd().seconds).toBe(100);
    h.frame(0.1);
    expect(h.readOsd().seconds).toBe(101);
  });

  test('a drop starts a full 1.15 s fast-forward with FF lettering and a 30x counter', () => {
    const h = mountVhs();
    h.frame(0.1); // warm-up frame: counter settles at 100

    const drop = h.frame(0.1, { drop: true });
    // The first drop toggles the stored direction from its initial "back" to forward.
    expect(drop.mode).toBe(FF);
    expect(drop.seconds).toBe(103); // one 0.1 s frame at 30x = 3 s of tape

    // Eleven more frames carry the wind through its full trip; the label stays FF and
    // the counter climbs 3 s per frame. The twelfth seek frame crosses 1.15 s and the
    // filter returns to PLAY on that same frame.
    const rest = h.run(11, 0.1);
    const ffFrames = [drop, ...rest].filter((o) => o.mode === FF);
    expect(ffFrames).toHaveLength(11);
    expect(ffFrames.map((o) => o.seconds)).toEqual([103, 106, 109, 112, 115, 118, 121, 124, 127, 130, 133]);
    expect(rest.at(-1).mode).toBe(PLAY);
    expect(h.readOsd().mode).toBe(PLAY);

    // After the trip the counter is back to normal 1x walking.
    h.frame(0.1);
    expect(h.readOsd().mode).toBe(PLAY);
    expect(h.readOsd().seconds).toBe(136);
  });

  test('the next drop winds back for a complete rewind with REW lettering', () => {
    const h = mountVhs();
    h.frame(0.1);
    h.frame(0.1, { drop: true }); // first drop: FF
    h.run(11, 0.1); // let that full FF trip finish
    expect(h.readOsd().mode).toBe(PLAY);
    const before = h.readOsd().seconds;
    expect(before).toBe(136);

    const rewind = h.frame(0.1, { drop: true }); // second drop toggles to REW
    expect(rewind.mode).toBe(REW);
    expect(rewind.seconds).toBe(before - 3);

    const rest = h.run(11, 0.1);
    const rewFrames = [rewind, ...rest].filter((o) => o.mode === REW);
    expect(rewFrames).toHaveLength(11);
    expect(rewFrames.map((o) => o.seconds)).toEqual([133, 130, 127, 124, 121, 118, 115, 112, 109, 106, 103]);
    // The rewind also runs its full 1.15 s and ends back in PLAY.
    expect(rest.at(-1).mode).toBe(PLAY);
    expect(h.readOsd().mode).toBe(PLAY);
    expect(h.readOsd().seconds).toBe(100);
  });

  test('pause (still) aborts a running seek immediately, shows PLAY and freezes the counter', () => {
    const h = mountVhs();
    h.frame(0.1);
    h.frame(0.1, { drop: true }); // FF starts, counter 103
    h.run(2, 0.1); // two more FF frames -> counter 109, seek ~0.3 s in
    expect(h.readOsd().mode).toBe(FF);
    const frozen = h.readOsd().seconds;
    expect(frozen).toBe(109);
    const frozenText = h.readOsd().counter;

    // The first held frame cuts the seek: the lettering flips to PLAY on this frame
    // and the counter is stopped at the value it had reached.
    const abort = h.frame(0.1, { still: true });
    expect(abort.mode).toBe(PLAY);
    expect(abort.seconds).toBe(frozen);
    expect(abort.counter).toBe(frozenText);

    // While still is true every later frame keeps PLAY and the identical counter.
    const held = h.run(5, 0.1, { still: true });
    expect(held.every((o) => o.mode === PLAY)).toBe(true);
    expect(held.every((o) => o.seconds === frozen)).toBe(true);

    // With the wall clock fixed, an unchanged readout means no OSD repaint at all:
    // after the abort batch the recorder must not log another corner write.
    const writesAfterAbort = h.recorder.writes.length;
    h.run(4, 0.1, { still: true });
    expect(h.recorder.writes.length).toBe(writesAfterAbort);
    expect(h.recorder.writes.filter((w) => w.corner === 'tl' && w.row === 0).at(-1).text).toBe(PLAY);
  });

  test('resuming after a hold continues the counter from the stopped value without a jump', () => {
    const h = mountVhs();
    h.frame(0.1);
    h.frame(0.1, { drop: true }); // FF
    h.run(2, 0.1); // counter reaches 109 while the seek runs
    const frozen = h.readOsd().seconds;
    expect(frozen).toBe(109);

    h.frame(0.1, { still: true }); // abort on pause
    h.run(3, 0.1, { still: true }); // held for a while (the fake clock keeps advancing)
    expect(h.readOsd().seconds).toBe(frozen);

    // Resume: the first frames at normal play rate still read the stopped second, and
    // the readout then walks on from there rather than snapping to the clock.
    const resumedFirst = h.frame(0.1, { still: false });
    expect(resumedFirst.mode).toBe(PLAY);
    expect(resumedFirst.seconds).toBe(frozen);

    const walking = h.run(19, 0.1);
    const seconds = walking.map((o) => o.seconds);
    expect(seconds[0]).toBe(frozen);
    expect(seconds.every((value, i) => i === 0 || value >= seconds[i - 1])).toBe(true);
    // Twenty 0.1 s frames of play add about one to two displayed seconds.
    expect(seconds.at(-1)).toBeGreaterThanOrEqual(frozen + 1);
    expect(seconds.at(-1)).toBeLessThanOrEqual(frozen + 3);
  });

  test('a new drop during a seek restarts the full trip in the new direction and switches the label at once', () => {
    const h = mountVhs();
    h.frame(0.1);
    h.frame(0.1, { drop: true }); // FF trip under way
    h.run(3, 0.1); // four FF frames total: counter 112, seek ~0.4 s into its 1.15 s
    expect(h.readOsd().mode).toBe(FF);
    const mid = h.readOsd().seconds;
    expect(mid).toBe(112);

    // The re-drop is accepted instead of ignored: direction toggles and the label
    // changes on the very frame the drop arrives.
    const restart = h.frame(0.1, { drop: true });
    expect(restart.mode).toBe(REW);
    expect(restart.seconds).toBe(mid - 3);

    const tail = h.run(11, 0.1);
    const rewSnapshots = [restart, ...tail].filter((o) => o.mode === REW);
    // A complete fresh 1.15 s run: eleven REW-labeled frames (the twelfth crosses the
    // end and returns to PLAY), with the counter walking the whole way at 30x.
    expect(rewSnapshots).toHaveLength(11);
    expect(rewSnapshots.map((o) => o.seconds)).toEqual([109, 106, 103, 100, 97, 94, 91, 88, 85, 82, 79]);
    expect(tail.at(-1).mode).toBe(PLAY);
    expect(h.readOsd().mode).toBe(PLAY);
  });

  test('a drop that arrives while held does not start a seek and the counter stays stopped', () => {
    const h = mountVhs();
    h.frame(0.1); // normal play: counter 100
    h.frame(0.1, { still: true }); // pause with nothing running
    const frozen = h.readOsd().seconds;
    expect(frozen).toBe(100);

    const droppedWhileHeld = h.frame(0.1, { drop: true, still: true });
    expect(droppedWhileHeld.mode).toBe(PLAY);
    expect(droppedWhileHeld.seconds).toBe(frozen);

    h.run(4, 0.1, { still: true });
    expect(h.readOsd().mode).toBe(PLAY);
    expect(h.readOsd().seconds).toBe(frozen);
  });

  test('a beat leaves the transport and its lettering in PLAY', () => {
    const h = mountVhs();
    const beat = h.frame(0.1, { beat: true });
    expect(beat.mode).toBe(PLAY);
    expect(beat.seconds).toBe(100);
    h.run(3, 0.1);
    expect(h.readOsd().mode).toBe(PLAY);
  });
});
