/**
 * Cross-reload seek restoration.
 *
 * Why a controller instead of the old one-shot `seekAfterLoadRef`:
 *
 * A single user action can trigger MORE than one `<Video>` reload:
 *   1. User picks a quality → `activeUri` swaps master → child (reload #1).
 *   2. The quality-parse effect resolves the saved preference and applies it
 *      again → possibly another master→child swap (reload #2).
 *   3. Switching server resets to the new master, then the parsed saved
 *      quality swaps to that server's child (two more reloads).
 *
 * The old ref was consumed by the FIRST `onLoad`, so the second reload came
 * up at 0 — the progress bar jumped back and the resume position was lost.
 *
 * This controller keeps the target armed across every reload in a switch
 * cascade and only disarms once playback progress actually reaches the
 * target (within a tolerance). It also distinguishes a genuine arrival from
 * the fresh source's initial `currentTime === 0` progress events: a
 * confirmation only counts after at least one `onLoad`/`markReady` for the
 * current arm generation.
 */

export const SEEK_TOLERANCE_SECONDS = 2;

export class SeekRestoreController {
  private target: number | null = null;
  private generation = 0;
  /** Whether a load event (or immediate-apply) has been seen for this arm. */
  private ready = false;

  /**
   * Arm a restore target. Replaces any previous target and starts a new
   * generation. `time` is clamped to >= 0.
   */
  arm(time: number): number {
    const t = Number.isFinite(time) ? Math.max(0, time as number) : 0;
    this.target = t;
    this.generation += 1;
    this.ready = false;
    return this.generation;
  }

  /** Cancel any pending restore (user manually seeked / restarted / ended). */
  cancel(): void {
    this.target = null;
    this.ready = false;
  }

  /**
   * Mark the current generation as ready without a Video `onLoad`
   * (used when the source did not change and the video is already loaded).
   */
  markReady(): void {
    if (this.target !== null) this.ready = true;
  }

  get isArmed(): boolean {
    return this.target !== null;
  }

  get targetTime(): number | null {
    return this.target;
  }

  get generationId(): number {
    return this.generation;
  }

  get isReady(): boolean {
    return this.ready;
  }

  /**
   * Called from the Video's `onLoad`. Every reload of an armed cascade gets
   * the same target so the seek is re-asserted on each fresh source.
   * Returns the target to seek to, or null when nothing is pending.
   */
  handleLoad(): number | null {
    if (this.target === null) return null;
    this.ready = true;
    return this.target;
  }

  /**
   * Feed an `onProgress` time. Returns true when the restore has landed and
   * the controller has disarmed itself.
   *
   * Progress before the first load-ready signal is ignored for confirmation
   * (it is typically the new source reporting 0).
   */
  handleProgress(currentTime: number, tolerance: number = SEEK_TOLERANCE_SECONDS): boolean {
    if (this.target === null || !this.ready) return false;
    if (Number.isFinite(currentTime) && Math.abs(currentTime - this.target) <= tolerance) {
      this.target = null;
      this.ready = false;
      return true;
    }
    return false;
  }
}
