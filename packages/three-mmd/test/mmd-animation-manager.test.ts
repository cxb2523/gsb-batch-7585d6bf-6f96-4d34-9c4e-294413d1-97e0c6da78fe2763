import { PmxObject } from 'babylon-mmd/esm/Loader/Parser/pmxObject'
import {
  AnimationClip,
  Bone,
  BufferGeometry,
  MeshBasicMaterial,
  NumberKeyframeTrack,
  PerspectiveCamera,
  Skeleton,
  SkinnedMesh,
  Vector3,
  VectorKeyframeTrack,
} from 'three'
import { describe, expect, it, vi } from 'vitest'

import { MMD, MMDAnimationManager } from '../src'

const createMmd = (name: string) => {
  const bone = new Bone()
  bone.name = name

  const mesh = new SkinnedMesh(new BufferGeometry(), new MeshBasicMaterial())
  mesh.add(bone)
  mesh.bind(new Skeleton([bone]))

  const pmx: PmxObject = {
    bones: [{
      appendTransform: undefined,
      axisLimit: undefined,
      englishName: name,
      externalParentTransform: undefined,
      flag: 0,
      ik: undefined,
      localVector: undefined,
      name,
      parentBoneIndex: -1,
      position: [0, 0, 0],
      tailPosition: [0, 0, 0],
      transformOrder: 0,
    }],
    displayFrames: [],
    header: {
      additionalVec4Count: 0,
      boneIndexSize: 4,
      comment: '',
      encoding: PmxObject.Header.Encoding.Utf8,
      englishComment: '',
      englishModelName: '',
      materialIndexSize: 4,
      modelName: name,
      morphIndexSize: 4,
      rigidBodyIndexSize: 4,
      signature: 'PMX',
      textureIndexSize: 4,
      version: 2,
      vertexIndexSize: 4,
    },
    indices: new Uint8Array(),
    joints: [],
    materials: [],
    morphs: [],
    rigidBodies: [],
    softBodies: [],
    textures: [],
    vertices: [],
  }

  return new MMD(pmx, mesh)
}

const createClip = (name: string) =>
  new AnimationClip(name, 1, [new VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 1, 0, 0])])

const createCameraClip = () =>
  new AnimationClip('camera animation', 1, [
    new VectorKeyframeTrack('target.position', [0, 1], [0, 0, -1, 1, 2, -3]),
    new NumberKeyframeTrack('.fov', [0, 1], [30, 60]),
  ])

describe('mMDAnimationManager', () => {
  it('advances every registered MMD through its mixer and MMD update', () => {
    const first = createMmd('first')
    const second = createMmd('second')
    const firstPhysicsUpdate = vi.fn()
    const secondPhysicsUpdate = vi.fn()
    const firstPhysics = {
      createHelper: <T>() => undefined as T,
      update: firstPhysicsUpdate,
    }
    const secondPhysics = {
      createHelper: <T>() => undefined as T,
      update: secondPhysicsUpdate,
    }
    first.setPhysics(() => firstPhysics)
    second.setPhysics(() => secondPhysics)
    const manager = new MMDAnimationManager()

    manager.add(first, { animation: createClip('first animation') })
    manager.add(second, { animation: createClip('second animation') })
    manager.update(0.25)

    expect(first.mesh.position.x).toBeCloseTo(0.25)
    expect(second.mesh.position.x).toBeCloseTo(0.25)
    expect(firstPhysicsUpdate).toHaveBeenCalledOnce()
    expect(firstPhysicsUpdate).toHaveBeenCalledWith(0.25)
    expect(secondPhysicsUpdate).toHaveBeenCalledOnce()
    expect(secondPhysicsUpdate).toHaveBeenCalledWith(0.25)
  })

  it('resets physics when a skeletal animation loops', () => {
    const mmd = createMmd('physics-loop')
    const events: string[] = []
    const resetPositions: number[] = []
    const physics = {
      createHelper: <T>() => undefined as T,
      reset: () => {
        resetPositions.push(mmd.mesh.skeleton.bones[0].position.x)
        events.push('reset')
      },
      update: () => events.push('update'),
    }
    mmd.setPhysics(() => physics)
    const manager = new MMDAnimationManager({ duration: 2 })

    manager.add(mmd, {
      animation: new AnimationClip('skeletal animation', 1, [
        new VectorKeyframeTrack('.bones[0].position', [0, 1], [0, 0, 0, 1, 0, 0]),
      ]),
    })
    manager.update(2.1)

    expect(events).toEqual(['reset', 'update'])
    expect(resetPositions[0]).toBeCloseTo(0.1)

    manager.update(2.1, { physics: false })
    expect(events).toEqual(['reset', 'update', 'reset'])
  })

  it('passes MMD update options to every registered model', () => {
    const mmd = createMmd('options')
    const physicsUpdate = vi.fn()
    const physics = {
      createHelper: <T>() => undefined as T,
      update: physicsUpdate,
    }
    mmd.setPhysics(() => physics)
    const manager = new MMDAnimationManager()

    manager.add(mmd)
    manager.update(0.25, { physics: false })
    expect(physicsUpdate).not.toHaveBeenCalled()

    manager.update(0.25)
    expect(physicsUpdate).toHaveBeenCalledOnce()
    expect(physicsUpdate).toHaveBeenCalledWith(0.25)
  })

  it('syncs registered animation clips to the configured duration without changing the source clip', () => {
    const mmd = createMmd('duration')
    const animation = createClip('duration animation')
    const manager = new MMDAnimationManager({ duration: 2 })

    manager.add(mmd, { animation })
    manager.update(1.5)
    expect(mmd.mesh.position.x).toBeCloseTo(1)
    expect(animation.duration).toBe(1)

    manager.update(0.5)
    expect(mmd.mesh.position.x).toBeCloseTo(0)
  })

  it('updates the registered MMD camera and its target after animation', () => {
    const camera = new PerspectiveCamera(30, 1, 0.1, 100)
    const manager = new MMDAnimationManager()

    manager.add(camera, { animation: createCameraClip() })
    manager.update(0.5)

    expect(camera.fov).toBe(45)
    expect(camera.children).toHaveLength(1)
    expect(camera.children[0]).toMatchObject({ name: 'target' })
    expect(camera.children[0].position.toArray()).toEqual([0.5, 1, -2])
    const direction = camera.getWorldDirection(new Vector3())
    expect(direction.x).toBeCloseTo(0.21821789, 6)
    expect(direction.y).toBeCloseTo(0.43643578, 6)
    expect(direction.z).toBeCloseTo(-0.87287156, 6)
  })

  it('does not update or attach a target to a camera without animation', () => {
    const camera = new PerspectiveCamera()
    camera.position.set(1, 2, 3)
    camera.rotation.set(0.1, 0.2, 0.3)
    const position = camera.position.clone()
    const quaternion = camera.quaternion.clone()
    const manager = new MMDAnimationManager()

    manager.add(camera)
    manager.update(1)

    expect(camera.position.equals(position)).toBe(true)
    expect(camera.quaternion.equals(quaternion)).toBe(true)
    expect(camera.children).toHaveLength(0)

    manager.remove(camera)
    expect(() => manager.add(new PerspectiveCamera())).not.toThrow()
  })

  it('starts delayed audio once and stops audio it started when removed', () => {
    let playing = false
    const play = vi.fn(() => {
      playing = true
    })
    const stop = vi.fn(() => {
      playing = false
    })
    const audio = {
      get isPlaying() {
        return playing
      },
      play,
      stop,
      type: 'Audio',
    } as unknown as import('three').Audio
    const manager = new MMDAnimationManager()

    manager.add(audio, { delayTime: 1 })
    manager.update(0.5)
    expect(play).not.toHaveBeenCalled()

    manager.update(0.5)
    manager.update(1)
    expect(play).toHaveBeenCalledOnce()

    manager.remove(audio)
    expect(stop).toHaveBeenCalledOnce()
  })

  it('restarts audio after each configured duration and delay', () => {
    let playing = false
    const play = vi.fn(() => {
      playing = true
    })
    const stop = vi.fn(() => {
      playing = false
    })
    const audio = {
      get isPlaying() {
        return playing
      },
      play,
      stop,
      type: 'Audio',
    } as unknown as import('three').Audio
    const manager = new MMDAnimationManager({ duration: 2 })

    manager.add(audio, { delayTime: 0.5 })
    manager.update(0.5)
    expect(play).toHaveBeenCalledOnce()

    manager.update(1.5)
    expect(stop).toHaveBeenCalledOnce()
    expect(play).toHaveBeenCalledOnce()

    manager.update(0.5)
    expect(play).toHaveBeenCalledTimes(2)
  })

  it('does not start audio in the trailing silence of a global loop', () => {
    let playing = false
    const play = vi.fn(() => {
      playing = true
    })
    const stop = vi.fn(() => {
      playing = false
    })
    const audio = {
      buffer: { duration: 3 },
      get isPlaying() {
        return playing
      },
      play,
      stop,
      type: 'Audio',
    } as unknown as import('three').Audio
    const manager = new MMDAnimationManager({ duration: 10 })

    manager.add(audio, { delayTime: 2 })
    manager.update(6)
    expect(play).not.toHaveBeenCalled()

    manager.update(10)
    expect(play).not.toHaveBeenCalled()

    manager.update(6)
    expect(play).toHaveBeenCalledOnce()
  })

  it('realigns audio to the loop phase when one update spans multiple cycles', () => {
    let playing = false
    const play = vi.fn(() => {
      playing = true
    })
    const stop = vi.fn(() => {
      playing = false
    })
    const audio = {
      buffer: { duration: 1 },
      get isPlaying() {
        return playing
      },
      play,
      stop,
      type: 'Audio',
    } as unknown as import('three').Audio
    const manager = new MMDAnimationManager({ duration: 2 })

    manager.add(audio, { delayTime: 0.5 })

    // A 7s delta crosses the 2s boundary three times and lands at phase 1s,
    // inside the audio window [0.5, 1.5). The manager reconciles to that phase
    // instead of carrying over the previous cycle's playback state.
    manager.update(7)
    expect(play).toHaveBeenCalledOnce()
    expect(stop).not.toHaveBeenCalled()
    expect(audio.isPlaying).toBe(true)

    // The next step crosses a boundary: the previous cycle's audio is stopped.
    manager.update(1)
    expect(stop).toHaveBeenCalledOnce()
    expect(play).toHaveBeenCalledOnce()

    // Reaching the delay phase of the fresh cycle starts the audio again.
    manager.update(0.5)
    expect(play).toHaveBeenCalledTimes(2)

    // Phase 1.5s is the end of the short buffer window; playback is released
    // and the rest of the loop's tail stays silent.
    manager.update(1)
    expect(stop).toHaveBeenCalledTimes(2)
    expect(play).toHaveBeenCalledTimes(2)

    // Crossing the boundary from the silent tail resets the cycle without
    // re-pulling the audio.
    manager.update(0.5)
    expect(stop).toHaveBeenCalledTimes(2)
    expect(play).toHaveBeenCalledTimes(2)

    // The following delay phase restarts the audio for the new cycle.
    manager.update(0.5)
    expect(play).toHaveBeenCalledTimes(3)

    // remove() stops the playback the manager started for the current cycle.
    manager.remove(audio)
    expect(stop).toHaveBeenCalledTimes(3)
    expect(audio.isPlaying).toBe(false)
  })

  it('keeps a short audio silent in the trailing silence across later loops', () => {
    let playing = false
    const play = vi.fn(() => {
      playing = true
    })
    const stop = vi.fn(() => {
      playing = false
    })
    const audio = {
      buffer: { duration: 2 },
      get isPlaying() {
        return playing
      },
      play,
      stop,
      type: 'Audio',
    } as unknown as import('three').Audio
    const manager = new MMDAnimationManager({ duration: 10 })

    manager.add(audio, { delayTime: 1 })

    // The per-cycle window is [delayTime, delayTime + buffer.duration) = [1, 3).
    manager.update(1)
    expect(play).toHaveBeenCalledOnce()

    // At phase 3 the buffer window ends; the manager stops the audio it started.
    manager.update(2)
    expect(stop).toHaveBeenCalledOnce()

    // Phases 3 -> 9 are the trailing silence: play must not be invoked again.
    manager.update(6)
    expect(play).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()

    // Crossing the loop boundary lands at the pre-delay phase of the new cycle.
    manager.update(1)
    expect(play).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()

    // Only the next delay phase starts the audio again.
    manager.update(1)
    expect(play).toHaveBeenCalledTimes(2)
    expect(stop).toHaveBeenCalledOnce()
  })

  it('leaves audio that was already playing externally untouched after remove and dispose', () => {
    let playing = true
    const play = vi.fn(() => {
      playing = true
    })
    const stop = vi.fn(() => {
      playing = false
    })
    const audio = {
      buffer: { duration: 4 },
      get isPlaying() {
        return playing
      },
      play,
      stop,
      type: 'Audio',
    } as unknown as import('three').Audio
    const manager = new MMDAnimationManager({ duration: 2 })

    // Playback started by the caller before the audio was registered.
    manager.add(audio, { delayTime: 0.5 })

    // Large deltas cross several loop boundaries; the manager must not issue
    // transport control for audio it never started.
    manager.update(7)
    manager.update(1)
    manager.remove(audio)

    expect(play).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
    expect(audio.isPlaying).toBe(true)

    // dispose() applies the same ownership rule to an externally playing audio.
    let externalPlaying = true
    const externalPlay = vi.fn()
    const externalStop = vi.fn(() => {
      externalPlaying = false
    })
    const externalAudio = {
      get isPlaying() {
        return externalPlaying
      },
      play: externalPlay,
      stop: externalStop,
      type: 'Audio',
    } as unknown as import('three').Audio
    const externalManager = new MMDAnimationManager()

    externalManager.add(externalAudio, { delayTime: 1 })
    externalManager.update(2)
    externalManager.dispose()

    expect(externalPlay).not.toHaveBeenCalled()
    expect(externalStop).not.toHaveBeenCalled()
    expect(externalAudio.isPlaying).toBe(true)
  })

  it('stops audio started by the manager when disposed', () => {
    let playing = false
    const play = vi.fn(() => {
      playing = true
    })
    const stop = vi.fn(() => {
      playing = false
    })
    const audio = {
      get isPlaying() {
        return playing
      },
      play,
      stop,
      type: 'Audio',
    } as unknown as import('three').Audio
    const manager = new MMDAnimationManager()

    manager.add(audio, { delayTime: 0 })
    manager.update(0.5)
    expect(play).toHaveBeenCalledOnce()

    manager.dispose()
    expect(stop).toHaveBeenCalledOnce()
    expect(audio.isPlaying).toBe(false)
  })

  it('throws when the same audio is added twice', () => {
    const audio = {
      isPlaying: false,
      play: vi.fn(),
      stop: vi.fn(),
      type: 'Audio',
    } as unknown as import('three').Audio
    const manager = new MMDAnimationManager()

    manager.add(audio)
    expect(() => manager.add(audio)).toThrow(/Audio has already been added/)
  })

  it('removes one model without affecting other registered objects', () => {
    const first = createMmd('first')
    const second = createMmd('second')
    const camera = new PerspectiveCamera()
    const manager = new MMDAnimationManager()

    manager.add(first)
    manager.add(second, { animation: createClip('second animation') })
    manager.add(camera)
    manager.remove(first)
    second.mesh.position.x = 0
    manager.update(0.25)

    expect(first.mesh.position.x).toBe(0)
    expect(second.mesh.position.x).toBeCloseTo(0.25)

    manager.dispose()
    expect(camera.children).toHaveLength(0)
  })
})
