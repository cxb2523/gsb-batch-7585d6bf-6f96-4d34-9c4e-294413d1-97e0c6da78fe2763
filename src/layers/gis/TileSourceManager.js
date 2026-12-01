import { RequestTracker } from './TileRequests.js'

// ─── TileSourceManager ────────────────────────────────────────────────────────
// Shared lifecycle for every async tile cache in this directory (DTM terrain tiles,
// satellite imagery, quantized-mesh terrain, and the generic tile layer). It owns:
//
//   • this.tiles / this.accessOrder — the LRU-ish working set (subclasses define the
//     per-tile record shape and implement _releaseTile to free their GPU resources).
//   • a RequestTracker — every in-flight load gets a ticket; only a live ticket whose
//     tile record is still registered may commit a result (see _canCommit).
//   • destroy() — refuses new loads, obsoletes in-flight ones, calls _onDestroy (if the
//     subclass overrides it — e.g. to empty its live render-item arrays), then frees
//     everything.
//
// A continuation MUST re-check _canCommit *after every await* and before touching regl:
// a tile may have been evicted, reloaded, or the whole layer torn down while it was
// pending, and uploading into a dead regl context leaks or crashes.

export class TileSourceManager {
  constructor({ regl, source, onLoad }) {
    this.regl = regl
    this.source = source
    this.onLoad = onLoad

    this.tiles = new Map()
    this.accessOrder = []
    this._requests = new RequestTracker()
    this._destroyed = false
  }

  get destroyed() { return this._destroyed }

  // Register a placeholder record for an in-flight load and return its ticket.
  // Supersedes any older request for the same key.
  _beginLoad(key) {
    if (this._destroyed) return null
    const ticket = this._requests.issue(key)
    this.tiles.set(key, { status: 'loading', request: ticket })
    this.accessOrder.push(key)
    return ticket
  }

  // True iff the request may still commit: the owner is alive, the ticket was not
  // invalidated (evicted / superseded), and the key's current record is this request's.
  // The last check matters because a recorded tile can be evicted and reloaded after
  // an old request was issued — only the newest request may write that key's record.
  _canCommit(key, ticket) {
    if (this._destroyed || !ticket) return false
    if (!this._requests.isLive(ticket)) return false
    return this.tiles.get(key)?.request === ticket
  }

  _settleRequest(ticket) { if (ticket) this._requests.settle(ticket) }

  // Remove a loading placeholder that will never commit, but only when this ticket is
  // still the record's owner — a newer request for the same key must not be deleted.
  _abandon(key, ticket, error) {
    this._requests.invalidate(key, ticket)
    const rec = this.tiles.get(key)
    if (rec?.request !== ticket) return
    this.tiles.delete(key)
    const i = this.accessOrder.indexOf(key)
    if (i >= 0) this.accessOrder.splice(i, 1)
    if (error) console.warn(`[TerrainTileLayer] ${error.message}`)
  }

  // Replace a tile record (e.g. loading → loaded) and clear accessOrder duplicates.
  _commitTile(key, record) {
    this.tiles.set(key, record)
  }

  // Drop a tile from the cache, obsoleting any in-flight load for it and releasing the
  // GPU resources that record owns. Safe to call for loading placeholders.
  _evictTile(key) {
    this._requests.invalidate(key)
    const tile = this.tiles.get(key)
    if (!tile) return
    this.tiles.delete(key)
    const i = this.accessOrder.indexOf(key)
    if (i >= 0) this.accessOrder.splice(i, 1)
    this._releaseTile(tile)
    this._afterEvict?.()
  }

  // Subclass hook: destroy the GPU objects a tile record owns (textures / buffers).
  _releaseTile(_tile) {}

  // Optional subclass hook, called at the END of destroy() (after records are cleared),
  // e.g. to empty a manager's live render-item arrays. (Not `_onDestroy`: managers that
  // override destroy() — rather than this hook — must not collide with the layer-level
  // teardown function of the same name stored on their gpu-config.)
  _onDestroy() {}

  // Bounded-cache eviction. `preserve(key)` is never evicted; `onlyUnneeded` restricts
  // eviction to keys absent from `neededKeys` (view-specific WMS/COG tiles).
  _trimTo(max, key, { neededKeys = null, onlyUnneeded = false } = {}) {
    for (const k of [...this.accessOrder]) {
      if (this.tiles.size <= max) break
      if (k === key) continue
      if (neededKeys && neededKeys.has(k)) continue
      if (onlyUnneeded && this._neededKeys.has(k)) continue
      if (this.tiles.has(k)) this._evictTile(k)
    }
  }

  // Fire the load callback only while alive — an in-flight continuation that resolves
  // after destroy() must not reschedule a render on a torn-down plot.
  _notifyLoad() {
    if (this._destroyed) return
    this.onLoad?.()
  }

  destroy() {
    if (this._destroyed) return
    this._destroyed = true
    this._requests.invalidateAll()
    for (const tile of this.tiles.values()) this._releaseTile(tile)
    this.tiles.clear()
    this.accessOrder.length = 0
    this._onDestroy?.()
  }
}
