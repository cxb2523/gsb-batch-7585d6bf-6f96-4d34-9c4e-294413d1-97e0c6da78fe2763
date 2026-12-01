/* Bookkeeping for one-shot voices.
 *
 * Every event layer in src/audio allocates its own short-lived oscillator or
 * noise burst per shot — an envelope has to be able to overlap the previous
 * one and there is no way around that. They normally live and die on their
 * own: a source is scheduled with start/stop, and `onended` disconnects it.
 *
 * That is fine for a sound that is allowed to finish. It is not fine for a
 * restart. A finish chord is a second and three quarters long, the results
 * card offers R at 1.45 s, and a player who takes it must not hear the
 * previous race's chord under the new race's start lights. The gate that
 * silences the continuous layers does not reach these voices — they are on
 * the event bus precisely so a settle cannot swallow them — so they have to
 * be cancelled explicitly.
 *
 * Cancellation is a fade, not a disconnect. Stopping a source whose gain is
 * still open is a step, and a step on a sustained sine is a click; eight
 * milliseconds of setTargetAtTime into a stop 60 ms later is inaudible and
 * costs nothing. `cancelAndHoldAtTime` is used where it exists so a voice is
 * faded from the value it has actually reached rather than from whatever
 * intrinsic value the AudioParam happens to report while an envelope is in
 * flight.
 */

const FADE = 0.008;       // seconds; short enough to be a cut, long enough not to click
const TAIL = 0.06;        // how long after the fade the sources are stopped

export class OneShots {
  constructor() {
    this.live = new Set();
  }

  /**
   * Register a voice that is now sounding.
   *
   * @param {AudioParam} param the gain parameter carrying the envelope
   * @param {Array<AudioScheduledSourceNode>} sources sources to stop on cancel
   * @param {Function} [disconnect] called after the source has ended
   * @returns {object} the record, to hand back to `done`
   */
  track(param, sources, disconnect) {
    const rec = { param, sources, disconnect };
    this.live.add(rec);
    return rec;
  }

  /** The voice ended on its own. */
  done(rec) {
    this.live.delete(rec);
  }

  /**
   * Fade and stop every voice still sounding at `t`.
   *
   * Safe to call when there is nothing to cancel, and it does not allocate.
   * The records are left in the set; their own `onended` handlers remove them
   * when the shortened stop arrives.
   */
  cancel(t, tau = FADE) {
    for (const rec of this.live) {
      const p = rec.param;
      if (p) {
        if (p.cancelAndHoldAtTime) {
          p.cancelAndHoldAtTime(t);
        } else {
          p.cancelScheduledValues(t);
          p.setValueAtTime(p.value, t);
        }
        p.setTargetAtTime(0, t, tau);
      }
      for (const s of rec.sources) {
        try { s.stop(t + FADE + TAIL); } catch (_) { /* already stopped */ }
      }
    }
  }

  dispose() {
    this.live.clear();
  }
}
