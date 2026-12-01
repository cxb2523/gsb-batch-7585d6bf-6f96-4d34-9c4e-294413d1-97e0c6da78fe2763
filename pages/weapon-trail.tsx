import { OrbitControls } from '@react-three/drei/core'
import { Canvas, useFrame, useLoader } from '@react-three/fiber/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { BufferGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, TextureLoader, Vector3 } from 'three'
import {
  TRAIL_DEFAULT_SEGMENTS,
  TRAIL_MAX_SEGMENTS,
  TRAIL_MIN_SEGMENTS,
  TrailRibbon,
  normalizeSegmentCount,
  type TrailMode,
} from '@/lib/trail-ribbon'

// ⚠️ Vibe coded, then made three-state and rebuildable.

/** Two trail points: the stick pivot (group origin) and the top of the stick. */
const trailPoints = [new Vector3(0, 0, 0), new Vector3(0, 1.5, 0)]

export interface WeaponTrailDebugHandle {
  getMode: () => TrailMode
  getSegmentCount: () => number
  getVertexCount: () => number
  getMeshVertexCount: () => number
  getIndexCount: () => number
  getMeshPresent: () => boolean
  getMeshVisible: () => boolean
  getOpacity: () => number
  getRingHead: () => number
  getDisposedGeometryCount: () => number
  getPositions: () => number[]
  getStickRotation: () => { x: number; y: number; z: number } | null
}

declare global {
  interface Window {
    weaponTrailDebug?: WeaponTrailDebugHandle
  }
}

const Trail = ({
  target,
  points,
  mode,
  segmentCount,
}: {
  target: React.RefObject<Group | null>
  points: Vector3[]
  mode: TrailMode
  segmentCount: number
}) => {
  const meshRef = useRef<Mesh<BufferGeometry, MeshBasicMaterial>>(null)
  const ribbonRef = useRef<TrailRibbon | null>(null)
  if (ribbonRef.current === null) {
    ribbonRef.current = new TrailRibbon(points.length, segmentCount)
  }
  const ribbon = ribbonRef.current

  const [geometry, setGeometry] = useState<BufferGeometry>(ribbon.geometry)
  const [visible, setVisible] = useState(true)

  // Reusable world-space samples for the per-frame transform.
  const tempWorld = useMemo(() => points.map(() => new Vector3()), [points])

  const alphaMap = useLoader(TextureLoader, '/trail-gradient.png')
  alphaMap.flipY = false

  // Rebuild BufferGeometry + ring history whenever the segment count changes.
  // The controller disposes the previous geometry and migrates the current shape.
  useEffect(() => {
    if (ribbon.segmentCount !== segmentCount) {
      ribbon.setSegmentCount(segmentCount)
      setGeometry(ribbon.geometry)
    }
  }, [ribbon, segmentCount])

  // Transition side effects that must run even while the mesh is unmounted
  // (after the close fade completed, `useFrame` has no mesh ref to drive).
  const prevModeRef = useRef<TrailMode>('follow')
  useEffect(() => {
    const previousMode = prevModeRef.current
    prevModeRef.current = mode

    if (mode === 'follow' && previousMode === 'closed') {
      // Re-open: clear history, seed from the current pose and fade in.
      ribbon.beginFreshFollow()
      setVisible(true)
    } else if (mode === 'pause' && previousMode === 'closed') {
      // Direct closed -> pause: restore the last frozen frame.
      ribbon.showFrozen()
      setVisible(true)
    }
  }, [mode, ribbon])

  // Debug/verification handle (used by the local browser verification script).
  const uiStateRef = useRef({ mode, segmentCount })
  uiStateRef.current.mode = mode
  uiStateRef.current.segmentCount = segmentCount
  useEffect(() => {
    const handle: WeaponTrailDebugHandle = {
      getMode: () => uiStateRef.current.mode,
      getSegmentCount: () => uiStateRef.current.segmentCount,
      getVertexCount: () => ribbon.geometry.attributes.position.count,
      getMeshVertexCount: () => meshRef.current?.geometry.attributes.position.count ?? -1,
      getIndexCount: () => ribbon.geometry.index?.count ?? 0,
      getMeshPresent: () => meshRef.current !== null,
      getMeshVisible: () => meshRef.current?.visible ?? false,
      getOpacity: () => ribbon.opacity,
      getRingHead: () => ribbon.ringHead,
      getDisposedGeometryCount: () => ribbon.disposedGeometryCount,
      getPositions: () => Array.from(ribbon.geometry.attributes.position.array as Float32Array),
      getStickRotation: () =>
        target.current
          ? { x: target.current.rotation.x, y: target.current.rotation.y, z: target.current.rotation.z }
          : null,
    }
    window.weaponTrailDebug = handle
    return () => {
      if (window.weaponTrailDebug === handle) delete window.weaponTrailDebug
    }
  }, [ribbon])

  useFrame((_, delta) => {
    const mesh = meshRef.current
    const targetGroup = target.current
    if (!mesh || !targetGroup) return

    if (mode === 'pause') {
      // Paused: stop sampling and leave every vertex exactly as-is.
      mesh.material.opacity = ribbon.opacity
      return
    }

    // Calculate current world positions using pre-allocated vectors.
    for (let i = 0; i < points.length; i++) {
      tempWorld[i].copy(points[i])
      targetGroup.localToWorld(tempWorld[i])
    }

    const wasVisible = ribbon.visible
    ribbon.step(tempWorld, Math.min(delta, 0.1), mode)
    mesh.material.opacity = ribbon.opacity

    if (ribbon.visible !== wasVisible) {
      setVisible(ribbon.visible)
    }
  }, -1) // Run before render

  if (!visible) return null

  return (
    <mesh ref={meshRef} geometry={geometry}>
      <meshBasicMaterial color="cyan" transparent side={DoubleSide} depthWrite={false} alphaMap={alphaMap} />
    </mesh>
  )
}

const Stick = ({ mode, segmentCount }: { mode: TrailMode; segmentCount: number }) => {
  const ref = useRef<Group>(null)

  useFrame(({ elapsed }) => {
    if (!ref.current) return
    ref.current.rotation.y = Math.sin(elapsed * 2) * 3
    ref.current.rotation.z = Math.cos(elapsed * 2) * 1.5
  })

  return (
    <>
      <group ref={ref}>
        <mesh>
          <cylinderGeometry args={[0.05, 0.05, 3, 8]} />
          <meshBasicMaterial color="white" />
        </mesh>
      </group>
      <Trail target={ref} points={trailPoints} mode={mode} segmentCount={segmentCount} />
    </>
  )
}

const MODE_OPTIONS: { value: TrailMode; label: string; testId: string; title: string }[] = [
  { value: 'follow', label: '跟随', testId: 'trail-mode-follow', title: '跟随：默认状态，持续采样武器位置' },
  { value: 'pause', label: '暂停', testId: 'trail-mode-pause', title: '暂停：停止采样，保留当前拖尾' },
  { value: 'closed', label: '关闭', testId: 'trail-mode-closed', title: '关闭：淡出后卸载拖尾' },
]

const WeaponTrailPage = () => {
  const [mode, setMode] = useState<TrailMode>('follow')
  const [segmentCount, setSegmentCount] = useState(TRAIL_DEFAULT_SEGMENTS)

  return (
    <>
      <div
        data-testid="trail-controls"
        className="absolute top-4 right-4 z-20 w-72 rounded-2xl border border-white/10 bg-black/70 p-4 text-white shadow-2xl backdrop-blur-sm select-none"
      >
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-bold tracking-wide">武器拖尾控制</h2>
          <span className="text-[11px] font-medium text-white/45">Weapon Trail</span>
        </div>

        <div role="group" aria-label="拖尾状态" className="grid grid-cols-3 gap-1 rounded-xl bg-white/5 p-1">
          {MODE_OPTIONS.map(option => {
            const active = mode === option.value
            return (
              <button
                key={option.value}
                type="button"
                data-testid={option.testId}
                aria-pressed={active}
                title={option.title}
                onClick={() => setMode(option.value)}
                className={
                  active
                    ? 'cursor-pointer rounded-lg bg-cyan-400 px-2 py-1.5 text-sm font-bold text-black transition-colors'
                    : 'cursor-pointer rounded-lg px-2 py-1.5 text-sm font-medium text-white/75 transition-colors hover:bg-white/10 hover:text-white'
                }
              >
                {option.label}
              </button>
            )
          })}
        </div>

        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between">
            <label htmlFor="trail-segment-range" className="text-xs font-semibold text-white/85">
              拖尾段数{' '}
              <span className="font-normal text-white/40">
                （{TRAIL_MIN_SEGMENTS}–{TRAIL_MAX_SEGMENTS}）
              </span>
            </label>
            <span
              data-testid="trail-segment-value"
              aria-live="polite"
              className="min-w-9 rounded-md bg-cyan-400/15 px-1.5 py-0.5 text-center font-mono text-xs font-bold text-cyan-300"
            >
              {segmentCount}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="trail-segment-decrease"
              aria-label="减少拖尾段数"
              title="减少段数"
              disabled={segmentCount <= TRAIL_MIN_SEGMENTS}
              onClick={() => setSegmentCount(count => normalizeSegmentCount(count - 1))}
              className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-white/10 text-lg leading-none font-bold text-white transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-35"
            >
              −
            </button>
            <input
              id="trail-segment-range"
              data-testid="trail-segment-range"
              type="range"
              min={TRAIL_MIN_SEGMENTS}
              max={TRAIL_MAX_SEGMENTS}
              step={1}
              value={segmentCount}
              aria-valuetext={`${segmentCount} 段`}
              onChange={event => setSegmentCount(normalizeSegmentCount(Number(event.target.value)))}
              className="h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-white/20 accent-cyan-400"
            />
            <button
              type="button"
              data-testid="trail-segment-increase"
              aria-label="增加拖尾段数"
              title="增加段数"
              disabled={segmentCount >= TRAIL_MAX_SEGMENTS}
              onClick={() => setSegmentCount(count => normalizeSegmentCount(count + 1))}
              className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-white/10 text-lg leading-none font-bold text-white transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-35"
            >
              +
            </button>
          </div>
          <p className="mt-2.5 text-[11px] leading-relaxed text-white/45">
            跟随持续采样；暂停冻结当前拖尾，恢复后从原处继续；关闭淡出卸载，再次跟随清空历史并淡入。
          </p>
        </div>
      </div>

      <Canvas camera={{ position: [0, 0, 7] }}>
        <Stick mode={mode} segmentCount={segmentCount} />
        <OrbitControls />
      </Canvas>
    </>
  )
}

WeaponTrailPage.title = 'Weapon Trail'
WeaponTrailPage.description =
  'A ribbon trail using BufferGeometry that follows movement, with follow / pause / close states and adjustable segment count.'

export default WeaponTrailPage
