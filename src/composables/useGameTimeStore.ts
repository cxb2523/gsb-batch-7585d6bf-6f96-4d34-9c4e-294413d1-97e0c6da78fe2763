import { defineStore } from 'pinia'
import { mapLinear } from 'three/src/math/MathUtils.js'
import { computed, getCurrentInstance, onUnmounted, readonly, ref } from 'vue'
import type { BuildingAreaId } from '@/game-logic/types.js'

// One second in real time are 15 minutes in game time.
export const GAME_TIME_FACTOR_REGULAR = 60 * 15

// One second in real time is one hour in game time.
export const GAME_TIME_FACTOR_FAST = 60 * 60

// One second in real time are three hours in game time.
export const GAME_TIME_FACTOR_FASTER = 60 * 60 * 3

export const useGameTimeStore = defineStore('game-time', () => {
  const startTime = new Date(0)
  // TODO: Find hour that starts the day.
  startTime.setHours(8)

  const currentMilliseconds = ref(startTime.getTime())
  const currentTime = computed(() => new Date(currentMilliseconds.value))

  const currentFactor = ref(GAME_TIME_FACTOR_REGULAR)

  const listeners = new Set<OnTickFn>()

  /**
   * Buildings that already consumed their settlement for the current tick.
   *
   * A building can be driven by more than one tick listener (for example while a state transition has not been
   * reflected in the component tree yet). This set guarantees that each building is settled at most once per tick.
   */
  const settledBuildings = new Set<BuildingAreaId>()

  function tick(deltaSeconds: number) {
    if (currentFactor.value > 0) { // no updates when paused
      settledBuildings.clear()

      const gameTimeSecondsPassed = deltaSeconds * currentFactor.value

      currentMilliseconds.value += gameTimeSecondsPassed * 1000

      const divisor = mapLinear(gameTimeSecondsPassed, 0, 100, 1000, 4000)
      const ambientAnimationDelta = gameTimeSecondsPassed / divisor

      const args: OnTickFnArgs = {
        ambientAnimationDelta,
        deltaGameSeconds: gameTimeSecondsPassed,
        gameTime: currentTime.value,
      }

      listeners.forEach(cb => cb(args))
    }
  }

  function onTick(callback: OnTickFn) {
    listeners.add(callback)

    if (getCurrentInstance()) {
      onUnmounted(() => {
        listeners.delete(callback)
      })
    }
  }

  /**
   * Claims the settlement of a building for the current tick.
   *
   * @returns `true` if the caller is allowed to settle the building, `false` if it was already settled this tick.
   */
  function claimBuildingSettlement(areaId: BuildingAreaId): boolean {
    if (settledBuildings.has(areaId)) {
      return false
    }

    settledBuildings.add(areaId)
    return true
  }

  return {
    claimBuildingSettlement,
    currentFactor,
    currentTime: readonly(currentTime),
    onTick,
    tick,
  }
})

interface OnTickFnArgs {
  deltaGameSeconds: number
  gameTime: Date
  ambientAnimationDelta: number
}

type OnTickFn = (args: OnTickFnArgs) => void
