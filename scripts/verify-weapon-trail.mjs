/**
 * Local verification for the weapon-trail three-state control and adjustable
 * segment count. Runs against the real `three` BufferGeometry and the same
 * Group.localToWorld transform the React page uses.
 *
 * Run:  node scripts/verify-weapon-trail.mjs
 * (Node 24 strips the TypeScript controller directly; Bun works too.)
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Group, Vector3 } from 'three'
import {
  TRAIL_FADE_DURATION,
  TRAIL_MAX_SEGMENTS,
  TRAIL_MIN_SEGMENTS,
  TrailRibbon,
  createTrailGeometry,
  normalizeSegmentCount,
} from '../lib/trail-ribbon.ts'

const POINT_COUNT = 2
const TIP_INDEX = 1 // trailPoints[1] = (0, 1.5, 0), the stick tip
const DT = 1 / 60

const approx = (actual, expected, epsilon = 1e-6) => {
  assert.ok(Math.abs(actual - expected) <= epsilon, `expected ${actual} ≈ ${expected} (±${epsilon})`)
}

/** Mirror of the Stick animation + Trail world-transform path in the page. */
const createStick = () => {
  const group = new Group()
  const localPoints = [new Vector3(0, 0, 0), new Vector3(0, 1.5, 0)]
  const temps = localPoints.map(() => new Vector3())
  return {
    group,
    sample(elapsed) {
      group.rotation.y = Math.sin(elapsed * 2) * 3
      group.rotation.z = Math.cos(elapsed * 2) * 1.5
      return localPoints.map((point, i) => {
        temps[i].copy(point)
        group.localToWorld(temps[i])
        return temps[i].clone()
      })
    },
  }
}

const runFrames = (ribbon, stick, frames, options = {}) => {
  const { mode = 'follow', dt = DT, elapsedStart = 0 } = options
  let elapsed = elapsedStart
  for (let i = 0; i < frames; i++) {
    elapsed += dt
    const world = stick.sample(elapsed)
    ribbon.step(world, dt, mode)
  }
  return elapsed
}

const tipVertexIndex = (row, pointCount = POINT_COUNT) => row * pointCount + TIP_INDEX

/** Spy on BufferGeometry.dispose for a specific instance; returns a call counter. */
const spyDispose = geometry => {
  let calls = 0
  const original = geometry.dispose.bind(geometry)
  geometry.dispose = () => {
    calls += 1
    original()
  }
  return () => calls
}

const assertGeometrySizing = (geometry, segmentCount, pointCount = POINT_COUNT) => {
  assert.equal(geometry.attributes.position.count, segmentCount * pointCount)
  assert.equal(geometry.attributes.uv.count, segmentCount * pointCount)
  assert.equal(geometry.index.count, (segmentCount - 1) * (pointCount - 1) * 6)
  assert.equal(geometry.attributes.position.array.length, segmentCount * pointCount * 3)
  assert.equal(geometry.attributes.uv.array.length, segmentCount * pointCount * 2)
  const indexArray = geometry.index.array
  for (let i = 0; i < indexArray.length; i++) {
    assert.ok(
      indexArray[i] < segmentCount * pointCount,
      `index ${indexArray[i]} out of range for ${segmentCount * pointCount} vertices`,
    )
  }
}

test('createTrailGeometry sizes buffers exactly for every allowed segment count', () => {
  for (let segments = TRAIL_MIN_SEGMENTS; segments <= TRAIL_MAX_SEGMENTS; segments++) {
    const geometry = createTrailGeometry(segments, POINT_COUNT)
    assertGeometrySizing(geometry, segments)
    geometry.dispose()
  }
  // Generic point counts too.
  for (const pointCount of [1, 3, 5]) {
    const geometry = createTrailGeometry(20, pointCount)
    assertGeometrySizing(geometry, 20, pointCount)
    geometry.dispose()
  }
  assert.equal(normalizeSegmentCount(0), TRAIL_MIN_SEGMENTS)
  assert.equal(normalizeSegmentCount(100), TRAIL_MAX_SEGMENTS)
  assert.equal(normalizeSegmentCount(23.4), 23)
  assert.equal(normalizeSegmentCount(23.6), 24)
})

test('segment rebuild creates fresh buffers, disposes the old geometry and migrates the shape', () => {
  const stick = createStick()
  const ribbon = new TrailRibbon(POINT_COUNT, 20)
  runFrames(ribbon, stick, 90) // fill the 20-slot ring with real motion

  const oldGeometry = ribbon.geometry
  const oldPositions = oldGeometry.attributes.position.array
  // Spy on dispose per geometry instance (the controller disposes the geometry
  // it is replacing; later rebuilds replace different instances).
  const oldDisposeCalls = spyDispose(oldGeometry)

  const oldNewestTip = new Vector3().fromArray(oldPositions, tipVertexIndex(19) * 3)
  const oldOldestTip = new Vector3().fromArray(oldPositions, tipVertexIndex(0) * 3)

  assert.equal(ribbon.setSegmentCount(32), true)
  assert.equal(ribbon.segmentCount, 32)
  assert.notEqual(ribbon.geometry, oldGeometry)
  assert.equal(oldDisposeCalls(), 1, 'previous geometry must be disposed exactly once')
  assert.equal(ribbon.disposedGeometryCount, 1)
  assertGeometrySizing(ribbon.geometry, 32)

  const newPositions = ribbon.geometry.attributes.position.array
  // Endpoints are preserved by the uniform resampling (row 31 maps to old row 19).
  const newNewestTip = new Vector3().fromArray(newPositions, tipVertexIndex(31) * 3)
  const newOldestTip = new Vector3().fromArray(newPositions, tipVertexIndex(0) * 3)
  approx(newNewestTip.distanceTo(oldNewestTip), 0, 1e-6)
  approx(newOldestTip.distanceTo(oldOldestTip), 0, 1e-6)
  // No stale/NaN data anywhere in the new buffers.
  for (const value of newPositions) assert.ok(Number.isFinite(value))

  // Shrink back down: exact smaller buffers and disposal of the 32-segment geo.
  const geometry32DisposeCalls = spyDispose(ribbon.geometry)
  assert.equal(ribbon.setSegmentCount(8), true)
  assert.equal(geometry32DisposeCalls(), 1)
  assert.equal(ribbon.disposedGeometryCount, 2)
  assertGeometrySizing(ribbon.geometry, 8)
  assert.equal(ribbon.geometry.attributes.position.array.length, 8 * POINT_COUNT * 3)

  // Same count is a no-op.
  assert.equal(ribbon.setSegmentCount(8), false)
  assert.equal(ribbon.disposedGeometryCount, 2)

  // Out-of-range values are clamped to [8, 40].
  ribbon.setSegmentCount(999)
  assert.equal(ribbon.segmentCount, TRAIL_MAX_SEGMENTS)
  assertGeometrySizing(ribbon.geometry, TRAIL_MAX_SEGMENTS)
  ribbon.setSegmentCount(1)
  assert.equal(ribbon.segmentCount, TRAIL_MIN_SEGMENTS)
  assertGeometrySizing(ribbon.geometry, TRAIL_MIN_SEGMENTS)

  ribbon.dispose()
})

test('pause freezes the trail and resume continues from the frozen edge without origin strips', () => {
  const stick = createStick()
  const ribbon = new TrailRibbon(POINT_COUNT, 12)
  const elapsedAfterFollow = runFrames(ribbon, stick, 60)

  const frozenPositions = Float32Array.from(ribbon.geometry.attributes.position.array)
  const frozenHistory = ribbon.history.map(row => row.map(v => [v.x, v.y, v.z]))

  // The last sample written before pausing is the newest displayed row (row N-1).
  const newestSlot = (ribbon.ringHead - 1 + ribbon.segmentCount) % ribbon.segmentCount
  const frozenNewestTip = ribbon.history[newestSlot][TIP_INDEX].clone()

  // Pause for ~2 seconds while the stick keeps animating.
  runFrames(ribbon, stick, 120, { mode: 'pause', elapsedStart: elapsedAfterFollow })

  assert.deepEqual(
    Array.from(ribbon.geometry.attributes.position.array),
    Array.from(frozenPositions),
    'geometry vertices must not change while paused',
  )
  ribbon.history.forEach((row, slot) => {
    row.forEach((vector, point) => {
      assert.deepEqual([vector.x, vector.y, vector.z], frozenHistory[slot][point], 'ring history frozen')
    })
  })
  assert.equal(ribbon.opacity, 1)
  assert.equal(ribbon.visible, true)

  // Resume: one follow frame with the stick at its current pose.
  const resumedElapsed = elapsedAfterFollow + 120 * DT + DT
  const resumedWorld = stick.sample(resumedElapsed)
  ribbon.step(resumedWorld, DT, 'follow')

  const positions = ribbon.geometry.attributes.position.array
  const segments = ribbon.segmentCount

  // Every tip row stays at the fixed 1.5-unit weapon-tip radius: no zeroed
  // origin rows (the bug that produced the long strip from the origin).
  for (let row = 0; row < segments; row++) {
    const tip = new Vector3().fromArray(positions, tipVertexIndex(row) * 3)
    approx(tip.length(), 1.5, 1e-5)
  }

  // The frozen newest sample now sits at row N-2 and connects to the new sample.
  const preservedEdge = new Vector3().fromArray(positions, tipVertexIndex(segments - 2) * 3)
  approx(preservedEdge.distanceTo(frozenNewestTip), 0, 1e-6)
  const freshEdge = new Vector3().fromArray(positions, tipVertexIndex(segments - 1) * 3)
  approx(freshEdge.distanceTo(resumedWorld[TIP_INDEX]), 0, 1e-6)

  // Sampling resumes: subsequent frames move the vertices again.
  const afterResume = Float32Array.from(positions)
  runFrames(ribbon, stick, 20, { mode: 'follow', elapsedStart: resumedElapsed })
  assert.notDeepEqual(
    Array.from(ribbon.geometry.attributes.position.array),
    Array.from(afterResume),
    'trail must grow/move again after resuming',
  )

  ribbon.dispose()
})

test('closed fades out and hides; re-open starts a fresh seeded history with fade-in', () => {
  const stick = createStick()
  const ribbon = new TrailRibbon(POINT_COUNT, 10)
  let elapsed = runFrames(ribbon, stick, 40)

  // Close: fade over TRAIL_FADE_DURATION; use larger steps to reach zero quickly.
  const closedDt = 0.05
  let closedFrames = 0
  let sawFade = false
  while (ribbon.visible && closedFrames < 30) {
    elapsed += closedDt
    const world = stick.sample(elapsed)
    const before = ribbon.opacity
    ribbon.step(world, closedDt, 'closed')
    if (ribbon.opacity < before) sawFade = true
    closedFrames += 1
  }
  assert.ok(sawFade, 'opacity must decrease during close')
  assert.equal(ribbon.visible, false, 'mesh state must become hidden after fade')
  approx(ribbon.opacity, 0, 1e-9)
  assert.ok(closedFrames * closedDt >= TRAIL_FADE_DURATION - 1e-6, 'fade respects its duration')

  // Re-open (the React mode effect calls beginFreshFollow on closed -> follow).
  ribbon.beginFreshFollow()
  assert.equal(ribbon.opacity, 0)
  assert.equal(ribbon.visible, true)

  elapsed += DT
  const freshWorld = stick.sample(elapsed)
  ribbon.step(freshWorld, DT, 'follow')

  // One frame after restart the whole ring is the new current sample: old
  // history is gone and the ribbon starts degenerate at the weapon.
  ribbon.history.forEach(slot => {
    slot.forEach((vector, point) => approx(vector.distanceTo(freshWorld[point]), 0, 1e-6))
  })
  const reopenedPositions = ribbon.geometry.attributes.position.array
  for (let row = 0; row < ribbon.segmentCount; row++) {
    const tip = new Vector3().fromArray(reopenedPositions, tipVertexIndex(row) * 3)
    approx(tip.distanceTo(freshWorld[TIP_INDEX]), 0, 1e-6)
  }
  assert.ok(ribbon.opacity > 0 && ribbon.opacity < 1, 'fade-in starts from zero')

  // Let it grow with real motion: no origin strips, counts unchanged.
  const grownElapsed = runFrames(ribbon, stick, 60, { mode: 'follow', elapsedStart: elapsed })
  assertGeometrySizing(ribbon.geometry, 10)
  const grownPositions = ribbon.geometry.attributes.position.array
  for (let row = 0; row < 10; row++) {
    const tip = new Vector3().fromArray(grownPositions, tipVertexIndex(row) * 3)
    approx(tip.length(), 1.5, 1e-5)
  }
  const oldestTip = new Vector3().fromArray(grownPositions, tipVertexIndex(0) * 3)
  const newestTip = new Vector3().fromArray(grownPositions, tipVertexIndex(9) * 3)
  assert.ok(oldestTip.distanceTo(newestTip) > 0.05, 'after growing, history rows must contain distinct motion samples')
  assert.ok(grownElapsed > elapsed)

  ribbon.dispose()
})

test('cross-operation sequence (pause -> resize -> close -> reopen -> resize) stays consistent', () => {
  const stick = createStick()
  const ribbon = new TrailRibbon(POINT_COUNT, 20)

  // Minimal mirror of the page's mode-transition effect.
  let mode = 'follow'
  let previousMode = 'follow'
  const setMode = next => {
    previousMode = mode
    mode = next
    if (mode === 'follow' && previousMode === 'closed') ribbon.beginFreshFollow()
    if (mode === 'pause' && previousMode === 'closed') ribbon.showFrozen()
  }

  let elapsed = runFrames(ribbon, stick, 60)

  setMode('pause')
  elapsed = runFrames(ribbon, stick, 30, { mode: 'pause', elapsedStart: elapsed })
  const pausedPositions = Float32Array.from(ribbon.geometry.attributes.position.array)

  // Resize while paused: rebuild + migrate immediately, counts match new length.
  assert.equal(ribbon.setSegmentCount(24), true)
  assertGeometrySizing(ribbon.geometry, 24)
  assert.equal(ribbon.disposedGeometryCount, 1)
  for (const value of ribbon.geometry.attributes.position.array) assert.ok(Number.isFinite(value))

  // Pause frames must not touch the rebuilt geometry.
  runFrames(ribbon, stick, 10, { mode: 'pause', elapsedStart: elapsed })
  // (migration changed the buffer, so compare against the post-rebuild snapshot)
  const postRebuild = Float32Array.from(ribbon.geometry.attributes.position.array)
  runFrames(ribbon, stick, 10, { mode: 'pause', elapsedStart: elapsed + 10 * DT })
  assert.deepEqual(Array.from(ribbon.geometry.attributes.position.array), Array.from(postRebuild))
  assert.notDeepEqual(Array.from(pausedPositions), Array.from(postRebuild)) // rebuild actually replaced data

  setMode('closed')
  let guard = 0
  while (ribbon.visible && guard < 30) {
    elapsed += 0.05
    ribbon.step(stick.sample(elapsed), 0.05, 'closed')
    guard++
  }
  assert.equal(ribbon.visible, false)

  // Resize while closed/hidden: still rebuilds cleanly.
  assert.equal(ribbon.setSegmentCount(16), true)
  assertGeometrySizing(ribbon.geometry, 16)
  assert.equal(ribbon.disposedGeometryCount, 2)

  // Re-open via the UI's follow action.
  setMode('follow')
  assert.equal(mode, 'follow')
  assert.equal(ribbon.visible, true)
  elapsed = runFrames(ribbon, stick, 45, { mode: 'follow', elapsedStart: elapsed })
  assertGeometrySizing(ribbon.geometry, 16)
  assert.equal(ribbon.opacity, 1)
  for (let row = 0; row < 16; row++) {
    const tip = new Vector3().fromArray(ribbon.geometry.attributes.position.array, tipVertexIndex(row) * 3)
    approx(tip.length(), 1.5, 1e-5)
  }

  // Resize during follow, then hammer mode/segment toggles.
  ribbon.setSegmentCount(40)
  assertGeometrySizing(ribbon.geometry, 40)
  assert.equal(ribbon.disposedGeometryCount, 3)
  runFrames(ribbon, stick, 5, { mode: 'follow', elapsedStart: elapsed })
  assertGeometrySizing(ribbon.geometry, 40)

  const sequence = [
    ['pause', 8],
    ['follow', 12],
    ['pause', 40],
    ['follow', 8],
    ['closed', 8],
    ['follow', 20],
    ['pause', 33],
    ['follow', 33],
    ['closed', 33],
    ['follow', 40],
  ]

  for (const [nextMode, segments] of sequence) {
    if (ribbon.segmentCount !== segments) ribbon.setSegmentCount(segments)
    setMode(nextMode)
    if (nextMode === 'closed') {
      let frames = 0
      while (ribbon.visible && frames < 30) {
        elapsed += 0.05
        ribbon.step(stick.sample(elapsed), 0.05, 'closed')
        frames++
      }
    } else {
      elapsed = runFrames(ribbon, stick, 12, { mode: nextMode, elapsedStart: elapsed })
    }
    assertGeometrySizing(ribbon.geometry, ribbon.segmentCount)
    for (const value of ribbon.geometry.attributes.position.array) assert.ok(Number.isFinite(value))
  }

  // The last loop step was a closed -> follow restart whose 12 frames only
  // covered part of the 0.3s fade-in; let it finish before the final check.
  elapsed = runFrames(ribbon, stick, 30, { mode: 'follow', elapsedStart: elapsed })

  // Final state: reopened follow at 40 segments, fully opaque and alive.
  assert.equal(mode, 'follow')
  assert.equal(ribbon.segmentCount, 40)
  assert.equal(ribbon.visible, true)
  assert.equal(ribbon.opacity, 1)
  assertGeometrySizing(ribbon.geometry, 40)
  ribbon.dispose()
})
