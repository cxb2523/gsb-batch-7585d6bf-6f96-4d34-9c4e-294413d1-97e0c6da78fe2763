// ─── Tile request lifecycle ───────────────────────────────────────────────────
// Fast pan/zoom and layer teardown both leave tile loads in flight. Without a
// ticket, a fetch/image that resolves after the tile was evicted (or after the
// layer was destroyed) would re-register the tile in the cache and — worse — upload
// a new GPU texture/buffer on a regl context that may already be gone.
//
// Every async tile load is issued a ticket. The continuation asks isLive(ticket)
// after each await; only a ticket that is still the current request for its key,
// and whose owning layer has not been torn down, may commit the result.
//
// A ticket looks like `{ key, obsolete }` and is deliberately a plain object so
// tests can inspect the exact instance the manager issued.

export class RequestTracker {
  constructor() {
    this._byKey = new Map()   // key → the current (newest) ticket for that key
    this._live = new Set()    // every issued ticket that has not been settled/dropped
    this._destroyed = false
  }

  get destroyed() { return this._destroyed }

  // Issue (and make current) a ticket for `key`. A previous request for the same key
  // is superseded — its continuation must not commit.
  issue(key) {
    this.invalidate(key)
    const ticket = { key, obsolete: false }
    this._byKey.set(key, ticket)
    this._live.add(ticket)
    return ticket
  }

  // True while the owner is alive and the ticket has not been invalidated. Used by
  // TileSourceManager._canCommit, which additionally checks that the ticket still owns
  // its key's cache record (a re-used key can be evicted then reloaded).
  isLive(ticket) {
    return !this._destroyed && !ticket.obsolete && this._byKey.get(ticket.key) === ticket
  }

  // Call once the async continuation is done (success or failure) to release the
  // ticket bookkeeping. Must be called in a finally block.
  settle(ticket) {
    this._live.delete(ticket)
    if (this._byKey.get(ticket.key) === ticket) this._byKey.delete(ticket.key)
  }

  // Drop the in-flight request for `key` (tile evicted). The continuation will see
  // isLive() === false and discard its result. When `onlyTicket` is supplied, only
  // that exact ticket is invalidated — a newer request for the same key survives.
  invalidate(key, onlyTicket = null) {
    const ticket = this._byKey.get(key)
    if (!ticket) return
    if (onlyTicket && ticket !== onlyTicket) return
    ticket.obsolete = true
    this._byKey.delete(key)
    this._live.delete(ticket)
  }

  current(key) { return this._byKey.get(key) }

  // Drop every in-flight request and permanently refuse new ones (layer destroyed).
  invalidateAll() {
    this._destroyed = true
    for (const ticket of this._live) ticket.obsolete = true
    this._live.clear()
    this._byKey.clear()
  }
}
