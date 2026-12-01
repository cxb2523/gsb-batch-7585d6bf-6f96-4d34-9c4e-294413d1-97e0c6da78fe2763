export type MainLoopState = {
  time: number
  delta: number
  timeRunning: number
  callbackCount: number
}

export type MainLoopEffectCallback = (callback: MainLoopState) => void

export type MainLoopEffectOptions = {
  throttle?: number
  stage?: number
}

type StageNumber = number

type RegisteredCallback = {
  callback: MainLoopEffectCallback
  throttle: number
  // Time of the last actual execution, shared by the main loop, pause/resume and throttling
  lastExecution: number
}

const callbacks = new Map<StageNumber, Set<RegisteredCallback>>()
const state: MainLoopState = {
  time: 0,
  delta: 0,
  timeRunning: 0,
  callbackCount: 0,
}
let running = false
let previousTime = 0
let animationFrameId: number | null = null

const invokeCallback = (registered: RegisteredCallback) => {
  try {
    registered.callback(state)
  } catch (error) {
    console.error('Error in animation frame callback:', error)
  }
}

const mainLoop = (time: number) => {
  if (!running) return

  // This frame's animation frame id has been consumed
  animationFrameId = null

  const frameDelta = time - previousTime
  previousTime = time
  state.time = time
  state.delta = frameDelta / 1000
  state.timeRunning += frameDelta

  let callbackCount = 0
  for (const stageCallbacks of callbacks.values()) {
    callbackCount += stageCallbacks.size
  }
  state.callbackCount = callbackCount

  // TODO: Use for loops instead, sort in addMainLoopEffect instead
  const sortedStages = Array.from(callbacks.keys()).sort((a, b) => a - b)
  sortedStages.forEach(stage => {
    const stageCallbacks = callbacks.get(stage)
    if (!stageCallbacks) return

    // Snapshot the set so callbacks can subscribe or unsubscribe while the loop is running
    Array.from(stageCallbacks).forEach(registered => {
      if (!stageCallbacks.has(registered)) return

      if (registered.throttle === 0) {
        registered.lastExecution = time
        state.delta = frameDelta / 1000
        invokeCallback(registered)
      } else if (time - registered.lastExecution >= registered.throttle) {
        // Reflect the real time elapsed since the last actual execution instead of the nominal
        // throttle interval, and do not replay intervals missed while paused.
        state.delta = (time - registered.lastExecution) / 1000
        registered.lastExecution = time
        invokeCallback(registered)
      }
    })
  })

  if (!running || callbacks.size === 0) {
    stopMainLoop()
    return
  }

  animationFrameId = requestAnimationFrame(mainLoop)
}

const syncLastExecutions = (time: number) => {
  callbacks.forEach(stageCallbacks => {
    stageCallbacks.forEach(registered => {
      registered.lastExecution = time
    })
  })
}

const stopMainLoop = () => {
  running = false
  if (animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId)
    animationFrameId = null
  }
}

const startMainLoop = () => {
  if (running) return

  running = true
  // The first animation frame after starting becomes the new time base: `previousTime` and every
  // callback's last execution are reset to it, so time spent paused never leaks into a delta.
  animationFrameId = requestAnimationFrame(time => {
    animationFrameId = null
    if (!running) return

    previousTime = time
    syncLastExecutions(time)
    mainLoop(time)
  })
}

export const addMainLoopEffect = (
  callback: MainLoopEffectCallback,
  options?: MainLoopEffectOptions,
) => {
  const stage = options?.stage || 0
  const registered: RegisteredCallback = {
    callback,
    throttle: options?.throttle || 0,
    lastExecution: running ? state.time : 0,
  }

  if (!callbacks.has(stage)) {
    callbacks.set(stage, new Set())
  }
  callbacks.get(stage)?.add(registered)

  startMainLoop()

  let unsubscribed = false
  return () => {
    if (unsubscribed) return
    unsubscribed = true

    const stageCallbacks = callbacks.get(stage)
    stageCallbacks?.delete(registered)
    if (stageCallbacks && stageCallbacks.size === 0) {
      callbacks.delete(stage)
    }

    // Deleting the subscription also deletes its throttle record, so registering the same
    // function again starts from a fresh last execution time.
    if (callbacks.size === 0) {
      stopMainLoop()
    }
  }
}

export const pauseMainLoop = () => {
  stopMainLoop()
}

export const resumeMainLoop = () => {
  if (callbacks.size > 0) {
    startMainLoop()
  }
}
