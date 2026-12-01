/**
 * Ownership token for one render attempt.
 *
 * A single sheet can host several renders over its lifetime (the user cancels and starts
 * again, or a second run supersedes a still-running one). Every asynchronous callback —
 * progress, result, failure, cleanup — must check `isCurrent()` before touching UI state,
 * so a late callback of an older run can never overwrite the run the user is watching.
 */
export interface RenderRun {
  /** Monotonically increasing id; the latest started run always has the highest id. */
  readonly id: number;
  /** Aborts exactly this run's encode pipeline. */
  readonly signal: AbortSignal;
  /** True while no newer run has started and this run hasn't ended. */
  isCurrent(): boolean;
}

/**
 * Tracks render attempts and makes their ownership explicit.
 *
 * Starting a new run aborts the previous one (its `Output` and VideoEncoder are released by
 * the encode layer) and silently takes over the shared UI. Ending a run only releases the
 * slot if it is still the latest one, so a stale run's cleanup can never touch the new run's
 * button states.
 */
export class RenderRunManager {
  private seq = 0;
  private active: { id: number; controller: AbortController } | null = null;

  /** Whether a render is in flight (used to disable the trigger buttons). */
  get running(): boolean {
    return this.active !== null;
  }

  /** Starts a new run, aborting and superseding any run still in flight. */
  start(): RenderRun {
    this.abort();
    const id = ++this.seq;
    const controller = new AbortController();
    this.active = { id, controller };
    return {
      id,
      signal: controller.signal,
      isCurrent: () => this.active?.id === id,
    };
  }

  /** Aborts the run currently in flight, if any. Used by sheet close and page unload. */
  abort(): void {
    const prev = this.active;
    if (prev) {
      this.active = null;
      prev.controller.abort();
    }
  }

  /**
   * Releases the slot when `run` is the latest run. A stale run ending here leaves the newer
   * run (and its button state) untouched.
   */
  end(run: RenderRun): void {
    if (this.active?.id === run.id) this.active = null;
  }
}
