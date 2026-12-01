import type { CmsState, LayoutPositionsPatch, LayoutSnapshot } from './types';

/** Save indicator states shared by the viewer HUD. */
export type LayoutSaveStatus = 'saving' | 'saved' | 'error';

export type LayoutSaveSender = (patch: LayoutPositionsPatch) => Promise<CmsState>;

export interface LayoutSaveQueueOptions {
  /** Reads the current local CMS state. */
  readState: () => CmsState;
  /** Replaces the local CMS state (e.g. the Vue ref). */
  writeState: (state: CmsState) => void;
  /** Pure reducer that applies a layout patch to a state copy. */
  applyPatch: (state: CmsState, patch: LayoutPositionsPatch) => CmsState;
  /** Performs the PATCH request and resolves with the full server state. */
  send: LayoutSaveSender;
  /** Save indicator updates. */
  onStatus?: (status: LayoutSaveStatus) => void;
  /** Invoked when a failed save rolls the local state back. */
  onRollback?: (state: CmsState) => void;
}

/**
 * Merges two layout patches. The newer patch wins for entries that touch the
 * same node or group, and untouched entries from both patches are preserved.
 */
export function mergeLayoutPatches(
  current: LayoutPositionsPatch | null,
  incoming: LayoutPositionsPatch,
): LayoutPositionsPatch {
  const nodes = new Map<string, { id: string; position: [number, number] }>();
  const groups = new Map<string, { id: string; bounds: [number, number, number, number] }>();

  for (const entry of current?.nodes ?? []) nodes.set(entry.id, entry);
  for (const entry of incoming.nodes ?? []) nodes.set(entry.id, entry);
  for (const entry of current?.groups ?? []) groups.set(entry.id, entry);
  for (const entry of incoming.groups ?? []) groups.set(entry.id, entry);

  const merged: LayoutPositionsPatch = {};
  if (nodes.size > 0) merged.nodes = Array.from(nodes.values());
  if (groups.size > 0) merged.groups = Array.from(groups.values());
  return merged;
}

export function isEmptyLayoutPatch(patch: LayoutPositionsPatch | null): boolean {
  if (patch === null) return true;
  return (patch.nodes?.length ?? 0) === 0 && (patch.groups?.length ?? 0) === 0;
}

/**
 * Captures node positions and group bounds as fresh, immutable tuples. The
 * engine mutates the live topology objects while dragging, so the rollback
 * baseline must not hold references into them.
 */
export function snapshotLayout(state: CmsState): LayoutSnapshot {
  return {
    nodes: state.topology.nodes.map((node) => ({ id: node.id, position: [...node.position] })),
    groups: state.topology.groups.map((group) => ({
      id: group.id,
      bounds: [...group.bounds],
    })),
  };
}

/**
 * Serializes drag-layout saves:
 *
 * - at most one PATCH is in flight at a time;
 * - patches produced while a save is running are merged into a single pending
 *   buffer that is sent only after the previous save succeeds;
 * - the full CMS payload returned by the server is adopted only when no newer
 *   patch is waiting, otherwise the newer local geometry wins;
 * - a failed save rolls the local state back to the last confirmed save;
 * - `invalidate()` makes responses from the current epoch stale, without
 *   touching state or the save indicator (used for mode switches/unmount).
 */
export class LayoutSaveQueue {
  private readonly options: LayoutSaveQueueOptions;
  /**
   * Layout-only baseline of the last server-confirmed geometry. Kept as fresh
   * tuples because the live topology objects are mutated in place while
   * dragging; a rollback must not inherit those mutated values.
   */
  private confirmedLayout: LayoutSnapshot;
  private pending: LayoutPositionsPatch | null = null;
  private inFlight = false;
  private epoch = 0;
  private disposed = false;

  constructor(options: LayoutSaveQueueOptions, initialState?: CmsState) {
    this.options = options;
    this.confirmedLayout = snapshotLayout(initialState ?? options.readState());
  }

  /** Applies a drag patch locally and schedules it for persistence. */
  enqueue(patch: LayoutPositionsPatch): void {
    if (this.disposed || isEmptyLayoutPatch(patch)) return;

    this.options.writeState(this.options.applyPatch(this.options.readState(), patch));
    this.pending = mergeLayoutPatches(this.pending, patch);
    this.options.onStatus?.('saving');
    this.drain();
  }

  /**
   * Marks every in-flight response as stale (component teardown or telemetry
   * mode switch). The request keeps its slot until it settles so that at most
   * one save is ever in flight, but its result is ignored.
   */
  invalidate(): void {
    this.epoch += 1;
  }

  /** Permanently stops the queue; no further state or status writes occur. */
  dispose(): void {
    this.disposed = true;
    this.pending = null;
  }

  private isStale(epoch: number): boolean {
    return this.disposed || epoch !== this.epoch;
  }

  private drain(): void {
    if (this.disposed || this.inFlight || this.pending === null) return;

    const patch = this.pending;
    this.pending = null;
    this.inFlight = true;
    void this.flush(patch, this.epoch);
  }

  private async flush(patch: LayoutPositionsPatch, epoch: number): Promise<void> {
    try {
      const saved = await this.options.send(patch);

      // Even a stale response still confirmed this patch server-side: track it
      // (via a synthetic state built from the immutable baseline) so a later
      // failure rolls back to the right geometry. No state or indicator writes
      // happen for a pre-invalidation request.
      const baselineState = this.stateFromLayout(this.confirmedLayout);
      this.confirmedLayout = snapshotLayout(this.options.applyPatch(baselineState, patch));

      if (this.isStale(epoch)) return;

      if (this.pending === null) {
        // Nothing newer was dragged while saving, so the server payload is
        // authoritative and can safely replace the local state. The engine is
        // already at these coordinates, so no repaint is needed here.
        this.confirmedLayout = snapshotLayout(saved);
        this.options.writeState(saved);
        this.options.onStatus?.('saved');
      }
      // Else: newer geometry arrived during the request. Keep the local state
      // (which already includes it) instead of letting the stale server
      // snapshot win. The next save starts after this one settles.
    } catch {
      // A failure before it could be confirmed rolls back, but a failure from
      // an invalidated request must not touch state or the indicator.
      if (this.isStale(epoch)) return;

      // Roll everything that was not confirmed by the server back to the last
      // successfully persisted layout, including the pending buffer.
      this.pending = null;
      const rollback = this.stateFromLayout(this.confirmedLayout);
      this.options.writeState(rollback);
      this.options.onRollback?.(rollback);
      this.options.onStatus?.('error');
    } finally {
      // Always release the single-flight slot, even for stale responses, so
      // work enqueued after invalidate() can still be sent. On failure the
      // pending buffer is already cleared, making the drain a no-op.
      this.inFlight = false;
      if (!this.disposed) this.drain();
    }
  }

  /**
   * Builds a state from the current local state with the immutable baseline
   * layout applied, so runtime-only fields (telemetry, docs) are preserved.
   */
  private stateFromLayout(layout: LayoutSnapshot): CmsState {
    return this.options.applyPatch(this.options.readState(), {
      nodes: layout.nodes,
      groups: layout.groups,
    });
  }
}
