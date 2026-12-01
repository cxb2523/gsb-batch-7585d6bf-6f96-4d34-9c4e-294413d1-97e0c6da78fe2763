// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Arnold Wender / Wender Media
/* ──────────────────────────────────────────────────────────
   Tests for AudioRecorder — pause/resume keeps one take,
   and the asynchronously-ready Strudel node either joins
   while the take is live or is dropped once it ended.
   ────────────────────────────────────────────────────────── */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AudioRecorder } from './recorder'

/* ── Module mocks (hoisted so vi.mock factories can see them) ─────────── */

const mocks = vi.hoisted(() => ({
  getSharedContext: vi.fn(),
  getMasterGain: vi.fn(),
  getStrudelOutputNode: vi.fn(),
}))

vi.mock('./context', () => ({
  getSharedContext: mocks.getSharedContext,
  getMasterGain: mocks.getMasterGain,
}))

vi.mock('./strudel-tap', () => ({
  getStrudelOutputNode: mocks.getStrudelOutputNode,
}))

/* ── MediaRecorder mock with a controllable event surface ─────────────── */

class MockMediaRecorder {
  static instances: MockMediaRecorder[] = []

  state: 'inactive' | 'recording' | 'paused' = 'inactive'
  stream: MediaStream
  options: MediaRecorderOptions | undefined

  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((e: Event) => void) | null = null

  constructor(stream: MediaStream, options?: MediaRecorderOptions) {
    this.stream = stream
    this.options = options
    MockMediaRecorder.instances.push(this)
  }

  start = vi.fn((_timeslice?: number) => {
    this.state = 'recording'
  })

  pause = vi.fn(() => {
    this.state = 'paused'
  })

  resume = vi.fn(() => {
    this.state = 'recording'
  })

  /* Browser behaviour: MediaRecorder.stop() flips state synchronously and
   * delivers `stop` asynchronously. Tests that need that window set
   * autoStop = false and call finishStop() themselves. */
  autoStop = true

  stop = vi.fn(() => {
    this.state = 'inactive'
    if (this.autoStop) this.finishStop()
  })

  finishStop(): void {
    this.onstop?.()
  }

  /* Test helper — deliver one encoded chunk, as the browser would.
   * A paused MediaRecorder emits nothing, so chunks while paused are dropped. */
  emitChunk(bytes: number): void {
    if (this.state !== 'recording') return
    this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) })
  }
}

/* ── Audio-graph mock ─────────────────────────────────────────────────── */

function createAudioGraph() {
  const context = { id: 'shared-context' } as unknown as AudioContext

  const destination = {
    context,
    connect: vi.fn(),
    disconnect: vi.fn(),
  } as unknown as MediaStreamAudioDestinationNode & {
    connect: ReturnType<typeof vi.fn>
    disconnect: ReturnType<typeof vi.fn>
  }

  const masterGain = {
    context,
    connect: vi.fn(),
    disconnect: vi.fn(),
  }

  const ctx = {
    createMediaStreamDestination: vi.fn(() => destination),
    decodeAudioData: vi.fn(),
  }

  mocks.getSharedContext.mockReturnValue(ctx)
  mocks.getMasterGain.mockReturnValue(masterGain)

  return { context, destination, masterGain, ctx }
}

function createStrudelNode(context: AudioContext) {
  return {
    context,
    connect: vi.fn(),
    disconnect: vi.fn(),
  } as unknown as AudioNode & {
    connect: ReturnType<typeof vi.fn>
    disconnect: ReturnType<typeof vi.fn>
  }
}

/** Lets pending promise callbacks run. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  MockMediaRecorder.instances = []
  mocks.getSharedContext.mockReset()
  mocks.getMasterGain.mockReset()
  mocks.getStrudelOutputNode.mockReset()
  mocks.getStrudelOutputNode.mockResolvedValue(null)
  vi.stubGlobal('MediaRecorder', MockMediaRecorder)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/* ── Tests ────────────────────────────────────────────────────────────── */

describe('AudioRecorder pause/resume', () => {
  it('records one continuous take across pause and resume', async () => {
    const { destination, masterGain } = createAudioGraph()
    const recorder = new AudioRecorder()

    recorder.start()
    expect(recorder.isRecording()).toBe(true)
    expect(recorder.getStatus()).toBe('recording')

    const mediaRecorder = MockMediaRecorder.instances[0]
    expect(mediaRecorder.state).toBe('recording')
    expect(masterGain.connect).toHaveBeenCalledWith(destination)

    mediaRecorder.emitChunk(4)
    expect(recorder.isPaused()).toBe(false)

    /* Pause suspends the encoder — it must not stop/restart the take, which
     * would split it into two recordings and leave a silent gap. */
    recorder.pause()
    expect(recorder.isRecording()).toBe(true)
    expect(recorder.isPaused()).toBe(true)
    expect(recorder.getStatus()).toBe('paused')
    expect(mediaRecorder.pause).toHaveBeenCalledTimes(1)
    expect(mediaRecorder.stop).not.toHaveBeenCalled()
    expect(MockMediaRecorder.instances).toHaveLength(1)

    /* Chunks emitted while paused are ignored by our mock, matching the
     * browser: no data is produced, so none can enter the take. */
    mediaRecorder.emitChunk(99)
    expect(mediaRecorder.state).toBe('paused')

    recorder.resume()
    expect(recorder.isRecording()).toBe(true)
    expect(recorder.isPaused()).toBe(false)
    expect(recorder.getStatus()).toBe('recording')
    expect(mediaRecorder.resume).toHaveBeenCalledTimes(1)
    expect(MockMediaRecorder.instances).toHaveLength(1)

    mediaRecorder.emitChunk(6)

    const blob = await recorder.stop()

    /* 4 bytes before the pause + 6 after — one blob holding both segments,
     * with no silent filler from the paused window. */
    expect(blob.size).toBe(10)
    expect(blob.type).toBe('audio/webm')
    expect(recorder.getLastTake()).toBe(blob)
    expect(recorder.getStatus()).toBe('idle')
    expect(recorder.isRecording()).toBe(false)
    expect(destination.disconnect).not.toHaveBeenCalled() /* masterGain edge is on masterGain */
    expect(masterGain.disconnect).toHaveBeenCalledWith(destination)
  })

  it('stop() while paused still returns the complete take', async () => {
    createAudioGraph()
    const recorder = new AudioRecorder()

    recorder.start()
    const mediaRecorder = MockMediaRecorder.instances[0]
    mediaRecorder.emitChunk(8)
    recorder.pause()

    const blob = await recorder.stop()
    expect(blob.size).toBe(8)
    expect(recorder.getLastTake()).toBe(blob)
    expect(recorder.getStatus()).toBe('idle')
  })

  it('rejects invalid state transitions instead of failing silently', async () => {
    createAudioGraph()
    const recorder = new AudioRecorder()

    expect(() => recorder.pause()).toThrow('Not recording')
    expect(() => recorder.resume()).toThrow('Not recording')
    await expect(recorder.stop()).rejects.toThrow('Not recording')

    recorder.start()
    expect(() => recorder.start()).toThrow('Already recording')

    /* resume() while recording is a no-op in the browser; require pause first */
    expect(() => recorder.resume()).toThrow('Not paused')

    recorder.pause()
    expect(() => recorder.pause()).toThrow('Already paused')

    await recorder.stop()
  })

  it('recovers when MediaRecorder.stop() throws synchronously', async () => {
    createAudioGraph()
    const recorder = new AudioRecorder()

    recorder.start()
    const mediaRecorder = MockMediaRecorder.instances[0]
    mediaRecorder.stop.mockImplementationOnce(() => {
      throw new Error('InvalidStateError')
    })

    await expect(recorder.stop()).rejects.toThrow('InvalidStateError')
    /* The failed stop must not leave a dead pendingStop behind. */
    expect(recorder.getStatus()).toBe('idle')
    await expect(recorder.stop()).rejects.toThrow('Not recording')
  })

  it('joins a concurrent stop() instead of rejecting it', async () => {
    createAudioGraph()
    const recorder = new AudioRecorder()

    recorder.start()
    const mediaRecorder = MockMediaRecorder.instances[0]
    mediaRecorder.emitChunk(3)
    mediaRecorder.autoStop = false

    /* While `stop` is pending the recorder is neither recording nor idle. */
    const first = recorder.stop()
    expect(recorder.getStatus()).toBe('stopping')
    expect(recorder.isRecording()).toBe(false)

    /* A user double-click must not produce "Not recording". */
    const second = recorder.stop()
    expect(second).toBe(first)

    mediaRecorder.finishStop()
    const [a, b] = await Promise.all([first, second])
    expect(a.size).toBe(3)
    expect(a).toBe(b)
    expect(recorder.getStatus()).toBe('idle')
  })
})

describe('AudioRecorder Strudel tap arrival', () => {
  it('connects a node that becomes ready during the take', async () => {
    const { destination, context } = createAudioGraph()
    let resolveNode!: (node: AudioNode | null) => void
    mocks.getStrudelOutputNode.mockReturnValue(
      new Promise<AudioNode | null>((resolve) => {
        resolveNode = resolve
      }),
    )

    const recorder = new AudioRecorder()
    recorder.start()
    expect(recorder.getStatus()).toBe('recording')

    const mediaRecorder = MockMediaRecorder.instances[0]
    mediaRecorder.emitChunk(2)

    const node = createStrudelNode(context)
    resolveNode(node)
    await flush()

    expect(node.connect).toHaveBeenCalledWith(destination)

    mediaRecorder.emitChunk(3)
    const blob = await recorder.stop()

    expect(blob.size).toBe(5)
    /* The late tap is torn down with the take — one edge only. */
    expect(node.disconnect).toHaveBeenCalledWith(destination)
  })

  it('connects a node that arrives while the take is paused', async () => {
    const { destination, context } = createAudioGraph()
    let resolveNode!: (node: AudioNode | null) => void
    mocks.getStrudelOutputNode.mockReturnValue(
      new Promise<AudioNode | null>((resolve) => {
        resolveNode = resolve
      }),
    )

    const recorder = new AudioRecorder()
    recorder.start()
    recorder.pause()

    const node = createStrudelNode(context)
    resolveNode(node)
    await flush()

    expect(node.connect).toHaveBeenCalledWith(destination)
    expect(recorder.getStatus()).toBe('paused')

    await recorder.stop()
  })

  it('drops a node that only becomes ready after stop()', async () => {
    const { context } = createAudioGraph()
    let resolveNode!: (node: AudioNode | null) => void
    mocks.getStrudelOutputNode.mockReturnValue(
      new Promise<AudioNode | null>((resolve) => {
        resolveNode = resolve
      }),
    )

    const recorder = new AudioRecorder()
    recorder.start()
    const mediaRecorder = MockMediaRecorder.instances[0]
    mediaRecorder.emitChunk(7)

    const blob = await recorder.stop()
    expect(blob.size).toBe(7)
    expect(recorder.getStatus()).toBe('idle')

    /* Now the Strudel controller finally initialises. The take is over and
     * the destination was released — connecting now would leak a live edge
     * into a dead take. */
    const node = createStrudelNode(context)
    resolveNode(node)
    await flush()

    expect(node.connect).not.toHaveBeenCalled()
    expect(node.disconnect).not.toHaveBeenCalled()
  })

  it('drops a node that arrives between stop() and the final stop event', async () => {
    const { context } = createAudioGraph()
    let resolveNode!: (node: AudioNode | null) => void
    mocks.getStrudelOutputNode.mockReturnValue(
      new Promise<AudioNode | null>((resolve) => {
        resolveNode = resolve
      }),
    )

    const recorder = new AudioRecorder()
    recorder.start()
    const mediaRecorder = MockMediaRecorder.instances[0]
    mediaRecorder.emitChunk(3)
    mediaRecorder.autoStop = false

    /* stop() has been requested but MediaRecorder has not flushed yet. The
     * destination is still alive, so an "is destination non-null?" check
     * alone would happily connect — this must not. */
    const pending = recorder.stop()
    expect(recorder.getStatus()).toBe('stopping')

    const node = createStrudelNode(context)
    resolveNode(node)
    await flush()

    expect(node.connect).not.toHaveBeenCalled()

    mediaRecorder.finishStop()
    await pending
    expect(node.connect).not.toHaveBeenCalled()
    expect(node.disconnect).not.toHaveBeenCalled()
  })

  it('does not leak a previous take\'s late node into a new take', async () => {
    const { context } = createAudioGraph()

    /* Take 1's lookup stays pending until after take 2 has started. */
    let resolveFirst!: (node: AudioNode | null) => void
    mocks.getStrudelOutputNode.mockReturnValueOnce(
      new Promise<AudioNode | null>((resolve) => {
        resolveFirst = resolve
      }),
    )

    const recorder = new AudioRecorder()
    recorder.start()
    await recorder.stop()

    mocks.getStrudelOutputNode.mockResolvedValue(null)
    recorder.start()
    const secondDestination =
      mocks.getSharedContext.mock.results.at(-1)?.value.createMediaStreamDestination.mock
        .results.at(-1)?.value

    /* Take 1's node finally appears while take 2 is live. The session id it
     * captured is stale, so it must not be wired into take 2's destination. */
    const staleNode = createStrudelNode(context)
    resolveFirst(staleNode)
    await flush()

    expect(staleNode.connect).not.toHaveBeenCalledWith(secondDestination)

    await recorder.stop()
  })

  it('does not connect a node on a different AudioContext', async () => {
    createAudioGraph()
    const foreignNode = createStrudelNode({
      id: 'other-context',
    } as unknown as AudioContext)
    mocks.getStrudelOutputNode.mockResolvedValue(foreignNode)

    const recorder = new AudioRecorder()
    recorder.start()
    await flush()

    /* A cross-context connect throws in the browser; refuse it up front. */
    expect(foreignNode.connect).not.toHaveBeenCalled()
    expect(recorder.getStatus()).toBe('recording')

    await recorder.stop()
  })
})

/* ── Export path ──────────────────────────────────────────────────────── */

describe('exportLastTakeAsWav', () => {
  /* The recorder is a module singleton; reset the module to get a clean one
   * (and a null lastTake) per test. The fresh module re-imports ./context, so
   * the hoisted mock factory runs again and resets the graph mocks — tests
   * below re-apply their graph after loading the fresh module. */
  async function freshRecorder() {
    vi.resetModules()
    return await import('./recorder')
  }

  it('returns null when nothing has been recorded', async () => {
    const { exportLastTakeAsWav } = await freshRecorder()
    await expect(exportLastTakeAsWav()).resolves.toBeNull()
  })

  it('returns null outside Electron even when a take exists', async () => {
    const { getRecorder, exportLastTakeAsWav } = await freshRecorder()
    createAudioGraph()

    const recorder = getRecorder()
    recorder.start()
    MockMediaRecorder.instances[0].emitChunk(5)
    await recorder.stop()

    delete (window as unknown as { electronAPI?: unknown }).electronAPI
    await expect(exportLastTakeAsWav()).resolves.toBeNull()
  })

  it('reports a decode failure as an error', async () => {
    const { getRecorder, exportLastTakeAsWav } = await freshRecorder()
    const { ctx } = createAudioGraph()

    const recorder = getRecorder()
    recorder.start()
    MockMediaRecorder.instances[0].emitChunk(5)
    await recorder.stop()

    ctx.decodeAudioData.mockRejectedValue(new Error('bad container'))
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = {
      exportWav: vi.fn(),
    }

    const result = await exportLastTakeAsWav()
    expect(result).toEqual({ error: 'Could not decode the last recording: bad container' })
  })

  it('exports the complete paused-then-resumed take', async () => {
    const { getRecorder, exportLastTakeAsWav } = await freshRecorder()

    /* The module was re-imported above, so give it the fresh graph mock. */
    const { ctx } = createAudioGraph()

    const recorder = getRecorder()
    recorder.start()
    const mediaRecorder = MockMediaRecorder.instances[0]

    mediaRecorder.emitChunk(4)
    recorder.pause()
    recorder.resume()
    mediaRecorder.emitChunk(6)
    await recorder.stop()

    const frames = 3
    const left = new Float32Array([0.1, 0.2, 0.3])
    const right = new Float32Array([-0.1, -0.2, -0.3])
    ctx.decodeAudioData.mockResolvedValue({
      numberOfChannels: 2,
      length: frames,
      sampleRate: 48000,
      getChannelData: (c: number) => (c === 0 ? left : right),
    })

    const exportWav = vi.fn().mockResolvedValue({ path: '/tmp/take.wav' })
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = { exportWav }

    const result = await exportLastTakeAsWav()
    expect(result).toEqual({ path: '/tmp/take.wav' })

    /* Export reads the same complete take getLastTake() reports — the paused
     * stretch did not fork the take or empty it. */
    expect(recorder.getLastTake()?.size).toBe(10)
    expect(ctx.decodeAudioData).toHaveBeenCalledWith(expect.any(ArrayBuffer))

    const [buffer, sampleRate, channels] = exportWav.mock.calls[0]
    expect(sampleRate).toBe(48000)
    expect(channels).toBe(2)
    const interleaved = Array.from(new Float32Array(buffer as ArrayBuffer))
    const expected = [0.1, -0.1, 0.2, -0.2, 0.3, -0.3]
    interleaved.forEach((value, i) => expect(value).toBeCloseTo(expected[i], 6))
  })
})
