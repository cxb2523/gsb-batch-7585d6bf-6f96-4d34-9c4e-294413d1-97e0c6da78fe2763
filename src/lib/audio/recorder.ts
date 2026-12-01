/* SPDX-License-Identifier: MIT
   Copyright (c) 2026 Arnold Wender / Wender Media
   ──────────────────────────────────────────────────────────
   AudioRecorder — captures master gain output via MediaRecorder
   and exports as WebM (opus) for download.
   Uses MediaStreamAudioDestinationNode to tap the signal chain.

   One take survives pause/resume: MediaRecorder.pause() stops the
   encoder instead of leaving it running, so pausing does not splice
   silence into the take and resuming appends to the same blob.
   ────────────────────────────────────────────────────────── */

import { getSharedContext, getMasterGain } from './context'
import { getStrudelOutputNode } from './strudel-tap'

/** What the recorder is doing right now. `stopping` is the short window
 *  between stop() and MediaRecorder's final `stop` event. */
export type RecorderStatus = 'idle' | 'recording' | 'paused' | 'stopping'

/** Records audio from the master gain node and exports as WebM download. */
export class AudioRecorder {
  private mediaRecorder: MediaRecorder | null = null
  private chunks: Blob[] = []
  private stream: MediaStream | null = null
  private destination: MediaStreamAudioDestinationNode | null = null

  /** Node tapped in addition to masterGain, kept so stop() can disconnect it. */
  private strudelTap: AudioNode | null = null

  /** The most recent finished take, kept so Export Audio has something to write. */
  private lastTake: Blob | null = null

  /**
   * Monotonic take id. Incremented by both start() and stop(), so an async
   * getStrudelOutputNode() that resolves after the take ended can tell that it
   * is late and must NOT wire itself into a released destination.
   */
  private session = 0

  /** In-flight stop(), so a second stop() joins it instead of throwing. */
  private pendingStop: Promise<Blob> | null = null

  /**
   * Start recording — taps master gain into a MediaStreamDestination.
   *
   * Strudel is tapped SEPARATELY and deliberately. superdough terminates at
   * `audioContext.destination`, not at masterGain, so a recording that only
   * tapped the master bus captured silence for the default engine — which is
   * every session in the library. adoptSharedContextForStrudel() puts both on
   * the same context, which is what makes a single MediaStreamDestination able
   * to receive both.
   *
   * Starting while a take is already in progress is a programming error, not a
   * cue to silently replace the take.
   */
  start(): void {
    if (this.pendingStop) {
      throw new Error('Recording is stopping')
    }
    if (this.mediaRecorder) {
      throw new Error('Already recording')
    }

    const ctx = getSharedContext()
    const destination = ctx.createMediaStreamDestination()
    this.destination = destination
    this.strudelTap = null
    getMasterGain().connect(destination)

    const session = ++this.session

    /* Fire-and-forget: superdough's controller only exists once a note has
     * played. If it is not up yet the recording still captures Tone.js and
     * WebAudio; if it comes up during the take, it joins from that point.
     * attachStrudelNode() rejects late resolutions from an ended take, so this
     * promise can never touch a destination that stop() already released. */
    void getStrudelOutputNode()
      .then((node) => this.attachStrudelNode(session, node))
      .catch(() => {
        /* Strudel unavailable — masterGain capture is still valid. */
      })

    this.stream = destination.stream

    this.chunks = []
    this.mediaRecorder = new MediaRecorder(this.stream, {
      mimeType: 'audio/webm;codecs=opus',
    })

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.chunks.push(e.data)
    }

    /* Collect data every 100ms for near-real-time chunk availability */
    this.mediaRecorder.start(100)
  }

  /**
   * Wire a newly available Strudel output node into `session`'s destination.
   *
   * `session` is captured when start() runs. If stop() (or a new start()) has
   * happened in the meantime, the ids differ and the node is dropped rather
   * than connected to a destination that no longer belongs to a take.
   */
  private attachStrudelNode(session: number, node: AudioNode | null): void {
    if (!node) return
    if (session !== this.session) return

    const destination = this.destination
    if (!destination) return
    if (node.context !== destination.context) return
    if (this.strudelTap === node) return

    try {
      node.connect(destination)
    } catch {
      /* Node was torn down between lookup and connect — nothing to capture. */
      return
    }
    this.strudelTap = node
  }

  /**
   * Pause the take without ending it.
   *
   * MediaRecorder.pause() stops emitting encoded chunks and the encoder is
   * restarted on resume(), so the pause leaves no silent gap in the take and
   * every chunk still belongs to the same recording.
   */
  pause(): void {
    if (!this.mediaRecorder) {
      throw new Error('Not recording')
    }
    if (this.mediaRecorder.state === 'paused') {
      throw new Error('Already paused')
    }
    if (this.mediaRecorder.state !== 'recording') {
      throw new Error('Not recording')
    }
    this.mediaRecorder.pause()
  }

  /** Resume a paused take — chunks continue in the same blob. */
  resume(): void {
    if (!this.mediaRecorder) {
      throw new Error('Not recording')
    }
    if (this.mediaRecorder.state !== 'paused') {
      throw new Error('Not paused')
    }
    this.mediaRecorder.resume()
  }

  /** Stop recording and return the audio blob */
  stop(): Promise<Blob> {
    /* A second stop() while the first is still finalising joins it rather
     * than rejecting: the take is the same take. */
    if (this.pendingStop) return this.pendingStop

    if (!this.mediaRecorder) {
      return Promise.reject(new Error('Not recording'))
    }

    /* Close the take immediately, before MediaRecorder's async stop event.
     * Any getStrudelOutputNode() still in flight is now late by definition
     * and must not connect to the destination cleanup() is about to drop. */
    this.session++

    const recorder = this.mediaRecorder

    let rejectFinished!: (reason: unknown) => void
    const finished = new Promise<Blob>((resolve, reject) => {
      rejectFinished = reject

      recorder.onstop = () => {
        const blob = new Blob(this.chunks, { type: 'audio/webm' })
        this.lastTake = blob
        this.cleanup()
        resolve(blob)
      }

      recorder.onerror = (event) => {
        this.cleanup()
        reject(
          new Error(
            `MediaRecorder error: ${event instanceof ErrorEvent ? event.message : 'unknown'}`,
          ),
        )
      }
    })

    /* Clear the join handle once settled, whichever way it goes. */
    this.pendingStop = finished.finally(() => {
      this.pendingStop = null
    })

    try {
      recorder.stop()
    } catch (err) {
      /* stop() throws synchronously on an already-inactive recorder. Release
       * the graph and reject, so pendingStop cannot become a dead promise. */
      this.cleanup()
      rejectFinished(err)
    }

    return this.pendingStop
  }

  /** Stop recording and trigger a browser download */
  async stopAndDownload(filename = 'recording'): Promise<void> {
    const blob = await this.stop()
    const url = URL.createObjectURL(blob)

    /* Programmatic anchor click to trigger download dialog */
    const a = document.createElement('a')
    a.href = url
    a.download = `${filename}.webm`
    a.click()
    URL.revokeObjectURL(url)
  }

  /**
   * Whether a take is currently in progress.
   *
   * True while paused as well: pause suspends capture, it does not finish the
   * take. Use getStatus()/isPaused() when the caller has to tell the two apart.
   */
  isRecording(): boolean {
    const state = this.mediaRecorder?.state
    return state === 'recording' || state === 'paused'
  }

  /** Whether the active take is suspended (paused). */
  isPaused(): boolean {
    return this.mediaRecorder?.state === 'paused'
  }

  /** Distinguishes recording from paused; `idle` when no take exists. */
  getStatus(): RecorderStatus {
    const state = this.mediaRecorder?.state
    if (state === 'recording') return 'recording'
    if (state === 'paused') return 'paused'
    if (state === 'inactive') return 'stopping'
    return 'idle'
  }

  /** Disconnect destination and release all references */
  private cleanup(): void {
    if (this.destination) {
      try {
        getMasterGain().disconnect(this.destination)
      } catch {
        /* Already disconnected — safe to ignore */
      }
      if (this.strudelTap) {
        try {
          /* Disconnect only this edge, not every consumer of superdough's
             output — the visualizer analyser hangs off the same node. */
          this.strudelTap.disconnect(this.destination)
        } catch {
          /* Already disconnected — safe to ignore */
        }
      }
    }
    this.strudelTap = null
    this.mediaRecorder = null
    this.destination = null
    this.stream = null
    this.chunks = []
  }

  /** The last finished take, or null if nothing has been recorded this session. */
  getLastTake(): Blob | null {
    return this.lastTake
  }
}

/* Singleton recorder instance — one recorder per app */
let recorderInstance: AudioRecorder | null = null

export function getRecorder(): AudioRecorder {
  if (!recorderInstance) recorderInstance = new AudioRecorder()
  return recorderInstance
}

/**
 * Export the last finished take as a WAV through the Electron main process.
 *
 * The Export Audio menu item and toolbar button previously only explained
 * themselves, because until recording actually captured Strudel there was
 * nothing to export but silence.
 *
 * Decoding happens HERE, not in main: the IPC handler takes raw float32 PCM, and
 * shipping a WebM container across the bridge would put a demuxer in the
 * privileged process.
 *
 * Returns null when there is no take or when not running under Electron. A take
 * that exists but cannot be decoded returns `{ error }`, so an unreadable take
 * is reported instead of silently producing an empty WAV. The take is whatever
 * the recorder finished — paused or not, it is the same complete blob that
 * getLastTake() reports.
 */
export async function exportLastTakeAsWav(): Promise<
  { path: string } | { error: string } | null
> {
  const take = getRecorder().getLastTake()
  if (!take) return null

  const api = (window as unknown as {
    electronAPI?: {
      exportWav?: (
        buffer: ArrayBuffer,
        sampleRate: number,
        channels: number,
      ) => Promise<{ path: string } | { error: string } | null>
    }
  }).electronAPI
  if (!api?.exportWav) return null

  /* An empty take is not exportable. Returning null here would read as
     "nothing recorded", which hides a recording failure. */
  if (take.size === 0) return { error: 'The last take is empty.' }

  const ctx = getSharedContext()
  let decoded: AudioBuffer
  try {
    decoded = await ctx.decodeAudioData(await take.arrayBuffer())
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { error: `Could not decode the last recording: ${message}` }
  }

  /* Interleave into the shape encodeWav expects, capped at stereo — the IPC
     handler rejects anything wider. */
  const channels = Math.min(2, decoded.numberOfChannels)
  const frames = decoded.length
  const interleaved = new Float32Array(frames * channels)
  for (let c = 0; c < channels; c++) {
    const data = decoded.getChannelData(c)
    for (let i = 0; i < frames; i++) interleaved[i * channels + c] = data[i]
  }

  return (await api.exportWav(interleaved.buffer, decoded.sampleRate, channels)) ?? null
}
