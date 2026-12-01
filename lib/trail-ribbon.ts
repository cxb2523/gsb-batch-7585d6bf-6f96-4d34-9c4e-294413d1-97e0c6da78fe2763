import { BufferAttribute, BufferGeometry, Vector3 } from 'three'

/**
 * Framework-agnostic weapon trail ribbon.
 *
 * The ribbon is made of `segmentCount` historical snapshots (rows) and
 * `pointCount` points per snapshot (the weapon's base and tip, for example).
 * Vertex row `r` is always ordered from oldest (`r = 0`) to newest
 * (`r = segmentCount - 1`), which matches the UV `v` coordinate and the
 * `/trail-gradient.png` alpha map orientation.
 *
 * The ring buffer stores samples at `history[ringHead]`; after writing a
 * sample the head advances, and geometry row `r` reads
 * `history[(ringHead + r) % segmentCount]`.
 */

export type TrailMode = 'follow' | 'pause' | 'closed'

export const TRAIL_MIN_SEGMENTS = 8
export const TRAIL_MAX_SEGMENTS = 40
export const TRAIL_DEFAULT_SEGMENTS = 20
export const TRAIL_FADE_DURATION = 0.3
export const TRAIL_FADE_IN_DURATION = 0.3

export const normalizeSegmentCount = (value: number): number => {
  if (!Number.isFinite(value)) return TRAIL_DEFAULT_SEGMENTS
  return Math.min(TRAIL_MAX_SEGMENTS, Math.max(TRAIL_MIN_SEGMENTS, Math.round(value)))
}

/**
 * Create a fresh ribbon geometry for the given segment/point counts.
 * Every buffer is allocated at its exact final size, so a rebuilt geometry
 * can never contain vertices or indices left over from a previous length.
 */
export const createTrailGeometry = (segmentCount: number, pointCount: number): BufferGeometry => {
  const geometry = new BufferGeometry()
  const vertexCount = segmentCount * pointCount

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertexCount * 3), 3))

  const uvs = new Float32Array(vertexCount * 2)
  for (let segment = 0; segment < segmentCount; segment++) {
    for (let point = 0; point < pointCount; point++) {
      const uvIndex = (segment * pointCount + point) * 2
      // u: 0 at the first trail point (weapon base), 1 at the last (tip).
      uvs[uvIndex] = pointCount > 1 ? point / (pointCount - 1) : 0
      // v: 0 at the oldest row (transparent end of the gradient),
      //    1 at the newest row (opaque head).
      uvs[uvIndex + 1] = segment / segmentCount
    }
  }
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2))

  const indices: number[] = []
  for (let segment = 0; segment < segmentCount - 1; segment++) {
    for (let point = 0; point < pointCount - 1; point++) {
      const topLeft = segment * pointCount + point
      const topRight = topLeft + 1
      const bottomLeft = (segment + 1) * pointCount + point
      const bottomRight = bottomLeft + 1
      indices.push(topLeft, bottomLeft, topRight, topRight, bottomLeft, bottomRight)
    }
  }
  geometry.setIndex(indices)

  return geometry
}

export interface TrailRibbonSnapshot {
  mode: TrailMode
  segmentCount: number
  pointCount: number
  vertexCount: number
  indexCount: number
  opacity: number
  visible: boolean
  ringHead: number
  disposedGeometryCount: number
  pendingSeed: boolean
}

export class TrailRibbon {
  readonly pointCount: number
  segmentCount: number
  geometry: BufferGeometry
  history: Vector3[][]
  /** Next ring slot to overwrite (also the oldest displayed row's slot). */
  ringHead = 0
  opacity = 1
  visible = true
  /** Number of previous geometries that were disposed by rebuilds. */
  disposedGeometryCount = 0

  private pendingSeed = true
  private hasSampled = false

  constructor(pointCount: number, segmentCount: number = TRAIL_DEFAULT_SEGMENTS) {
    this.pointCount = Math.max(1, Math.floor(pointCount))
    this.segmentCount = normalizeSegmentCount(segmentCount)
    this.geometry = createTrailGeometry(this.segmentCount, this.pointCount)
    this.history = this.allocateHistory(this.segmentCount)
  }

  private allocateHistory(count: number): Vector3[][] {
    return Array.from({ length: count }, () => Array.from({ length: this.pointCount }, () => new Vector3()))
  }

  /** Fill every ring slot with the current sample so a fresh start grows from the weapon, never from the origin. */
  private seedWith(worldPoints: Vector3[]): void {
    for (const slot of this.history) {
      for (let point = 0; point < this.pointCount; point++) {
        slot[point].copy(worldPoints[point])
      }
    }
    this.ringHead = 0
  }

  /**
   * Rebuild the BufferGeometry and the ring-buffer history for a new segment
   * count. The currently displayed rows are uniformly resampled into the new
   * length, so changing the count keeps the ribbon shape (only its tessellation
   * changes). The previous geometry is disposed. Returns false when the count
   * is unchanged.
   */
  setSegmentCount(nextCount: number): boolean {
    const count = normalizeSegmentCount(nextCount)
    if (count === this.segmentCount) return false

    const oldGeometry = this.geometry
    const oldCount = this.segmentCount
    const oldPosition = oldGeometry.attributes.position as BufferAttribute | undefined
    const oldArray = oldPosition?.array as Float32Array | undefined

    // Snapshot the currently displayed rows in age order (row 0 = oldest).
    const sourceRows: Vector3[][] = []
    const hasDisplayedRows =
      oldArray !== undefined && oldPosition !== undefined && oldPosition.count === oldCount * this.pointCount
    if (hasDisplayedRows && oldArray) {
      for (let row = 0; row < oldCount; row++) {
        const sourceRow: Vector3[] = []
        for (let point = 0; point < this.pointCount; point++) {
          const vertex = row * this.pointCount + point
          sourceRow.push(new Vector3(oldArray[vertex * 3], oldArray[vertex * 3 + 1], oldArray[vertex * 3 + 2]))
        }
        sourceRows.push(sourceRow)
      }
    }

    const newHistory = this.allocateHistory(count)
    for (let row = 0; row < count; row++) {
      if (sourceRows.length === oldCount && oldCount > 0) {
        const t = count <= 1 ? 0 : (row * (oldCount - 1)) / (count - 1)
        const row0 = Math.min(oldCount - 1, Math.floor(t))
        const row1 = Math.min(oldCount - 1, row0 + 1)
        const fraction = t - row0
        for (let point = 0; point < this.pointCount; point++) {
          newHistory[row][point].lerpVectors(sourceRows[row0][point], sourceRows[row1][point], fraction)
        }
      }
    }

    const newGeometry = createTrailGeometry(count, this.pointCount)
    this.history = newHistory
    this.segmentCount = count
    this.ringHead = 0
    this.geometry = newGeometry

    // Upload the migrated shape immediately: a paused rebuild must render the
    // new geometry on its very first frame instead of an all-zero buffer.
    this.writePositions()

    oldGeometry.dispose()
    this.disposedGeometryCount += 1

    // If no real sample was ever written (rebuild before the first frame),
    // seed from the next live sample rather than showing zero rows.
    if (!this.hasSampled) this.pendingSeed = true

    return true
  }

  /**
   * Transition closed -> follow: discard the old history, start a new ring
   * seeded from the current pose, and fade the ribbon in.
   */
  beginFreshFollow(): void {
    this.pendingSeed = true
    this.opacity = 0
    this.visible = true
  }

  /** Transition closed -> pause: bring back the last frozen frame at full opacity. */
  showFrozen(): void {
    this.opacity = 1
    this.visible = true
  }

  /**
   * Advance the ribbon one frame.
   * @param worldPoints current world-space trail points (already transformed)
   * @param deltaSeconds frame delta in seconds
   * @param mode current UI mode
   * @returns whether the ribbon mesh should be visible
   */
  step(worldPoints: Vector3[], deltaSeconds: number, mode: TrailMode): boolean {
    if (mode === 'pause') return this.visible
    if (mode === 'closed') return this.updateClosed(worldPoints, deltaSeconds)
    return this.updateFollow(worldPoints, deltaSeconds)
  }

  private updateFollow(worldPoints: Vector3[], deltaSeconds: number): boolean {
    if (this.pendingSeed) {
      this.seedWith(worldPoints)
      this.pendingSeed = false
    }

    this.opacity = Math.min(1, this.opacity + Math.max(0, deltaSeconds) / TRAIL_FADE_IN_DURATION)
    this.sample(worldPoints)
    this.writePositions()
    this.hasSampled = true
    this.visible = true
    return true
  }

  private updateClosed(worldPoints: Vector3[], deltaSeconds: number): boolean {
    // Keep the original fade-out timing/behavior: while fading, the ribbon
    // keeps sampling so it tracks the weapon until it is fully gone.
    this.opacity = Math.max(0, this.opacity - Math.max(0, deltaSeconds) / TRAIL_FADE_DURATION)
    if (this.opacity <= 0) {
      this.opacity = 0
      this.visible = false
      return false
    }

    this.sample(worldPoints)
    this.writePositions()
    this.hasSampled = true
    return true
  }

  private sample(worldPoints: Vector3[]): void {
    const slot = this.history[this.ringHead]
    for (let point = 0; point < this.pointCount; point++) {
      slot[point].copy(worldPoints[point])
    }
    this.ringHead = (this.ringHead + 1) % this.segmentCount
  }

  /** Copy the ring history into the position attribute in age order. */
  writePositions(): void {
    const position = this.geometry.attributes.position as BufferAttribute
    const count = this.segmentCount
    const pointCount = this.pointCount

    for (let row = 0; row < count; row++) {
      const historyIndex = (this.ringHead + row) % count
      const historyRow = this.history[historyIndex]
      for (let point = 0; point < pointCount; point++) {
        const vector = historyRow[point]
        position.setXYZ(row * pointCount + point, vector.x, vector.y, vector.z)
      }
    }
    position.needsUpdate = true
  }

  debugSnapshot(mode?: TrailMode): TrailRibbonSnapshot {
    return {
      mode: mode ?? 'follow',
      segmentCount: this.segmentCount,
      pointCount: this.pointCount,
      vertexCount: this.geometry.attributes.position.count,
      indexCount: this.geometry.index?.count ?? 0,
      opacity: this.opacity,
      visible: this.visible,
      ringHead: this.ringHead,
      disposedGeometryCount: this.disposedGeometryCount,
      pendingSeed: this.pendingSeed,
    }
  }

  dispose(): void {
    this.geometry.dispose()
  }
}
