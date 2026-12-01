/// <reference types="node" />

import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- keep the test runner dependency free so it runs with plain `tsx`
import { beforeEach, describe, it } from 'node:test'
import { useGameStateStore } from '@/composables/useGameStateStore.js'
import { useGameTimeStore } from '@/composables/useGameTimeStore.js'
import { settleBuildingTick } from '@/game-logic/building-settlement.js'
import { LinearLevelProgression } from '@/game-logic/level-progression/linear-progression.js'
import { ResourceRecord, resourcesPerHour } from '@/game-logic/resources.js'
import { Duration } from '@/utils/duration.js'
import Big from 'big.js'
import { createPinia, setActivePinia } from 'pinia'
import { markRaw } from 'vue'
import type { BuildingAreaId, BuildingInstance, BuildingModel, BuildingType } from '@/game-logic/types.js'

const AREA_ID: BuildingAreaId = 'test-area'

/**
 * A building that produces 1 gold per hour on level 1 and 2 gold per hour on level 2.
 *
 * One game second therefore produces 1/3600 gold on level 1 and 2/3600 gold on level 2.
 */
const GOLD_PER_GAME_SECOND_LEVEL_1 = 1 / 3600
const GOLD_PER_GAME_SECOND_LEVEL_2 = 2 / 3600

const testBuildingType: BuildingType = {
  description: 'Test building',
  id: 'TestBuilding',
  levelProgression: new LinearLevelProgression({
    buildingDuration: {
      additionalPerLevel: Duration.fromHours(new Big('1')),
      initial: Duration.fromHours(new Big('1')),
    },
    costs: {
      additionalPerLevel: new ResourceRecord({ gold: new Big('1') }),
      initial: new ResourceRecord({ gold: new Big('1') }),
    },
    getModel: () => markRaw({}) as BuildingModel,
    income: {
      additionalPerLevel: resourcesPerHour({ gold: new Big('1') }),
      initial: resourcesPerHour({ gold: new Big('1') }),
    },
  }),
  maxInstances: undefined,
  name: 'Test Building',
  previewImgSrc: '',
}

function freshStores() {
  setActivePinia(createPinia())

  const gameState = useGameStateStore()
  const gameTime = useGameTimeStore()

  return { gameState, gameTime }
}

/**
 * Replicates what the behavior components do: register a tick listener that settles the given building. This is the
 * same path the real game takes, so the tests exercise the store and the settlement logic together.
 */
function mountBehavior(gameState: ReturnType<typeof useGameStateStore>, gameTime: ReturnType<typeof useGameTimeStore>, areaId: BuildingAreaId) {
  gameTime.onTick(({ deltaGameSeconds }) => {
    settleBuildingTick({
      areaId,
      claimSettlement: gameTime.claimBuildingSettlement,
      deltaGameSeconds,
      state: gameState,
    })
  })
}

function producingLevel1(): BuildingInstance {
  return {
    internalBuffer: new ResourceRecord(),
    level: 1,
    state: 'producing',
    type: testBuildingType,
  }
}

type ProducingInstance = Readonly<{
  type: BuildingType
  state: 'producing'
  level: number
  internalBuffer: ResourceRecord
}>

function assertProducing(building: BuildingInstance | undefined): ProducingInstance {
  assert.ok(building, 'building should exist')
  assert.equal(building.state, 'producing')
  return building as ProducingInstance
}

function assertClose(actual: number, expected: number, message?: string) {
  assert.ok(Math.abs(actual - expected) < 1e-9, message ?? `expected ${actual} to be close to ${expected}`)
}

describe('building settlement', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('credits the overflow of the finishing tick at the new level', () => {
    const { gameState, gameTime } = freshStores()

    gameState.buildings[AREA_ID] = {
      durationRemaining: Duration.fromSeconds(1),
      initialDuration: Duration.fromSeconds(10),
      level: 0,
      state: 'in-construction',
      type: testBuildingType,
    }

    mountBehavior(gameState, gameTime, AREA_ID)

    // The building is finished after one more game second, so one second of the two second tick overflows.
    gameTime.currentFactor = 1
    gameTime.tick(2)

    const building = assertProducing(gameState.buildings[AREA_ID])
    assert.equal(building.level, 1)

    // Finished states carry no progress information, so the sidebar cannot show a progress bar anymore.
    assert.equal('durationRemaining' in building, false)

    // The overflowing second is credited on level 1. It is below 1 gold, so it stays in the internal buffer.
    assert.equal(gameState.resources.gold.toNumber(), 100)
    assertClose(building.internalBuffer.gold.toNumber(), GOLD_PER_GAME_SECOND_LEVEL_1)
  })

  it('produces at the new level after an upgrade finishes', () => {
    const { gameState } = freshStores()

    // The upgrade from level 1 to level 2 finishes after one more game second.
    gameState.buildings[AREA_ID] = {
      durationRemaining: Duration.fromSeconds(1),
      initialDuration: Duration.fromSeconds(10),
      internalBuffer: new ResourceRecord({ gold: new Big('0.25') }),
      level: 1,
      state: 'upgrading',
      type: testBuildingType,
    }

    settleBuildingTick({
      areaId: AREA_ID,
      claimSettlement: () => true,
      deltaGameSeconds: 3,
      state: gameState,
    })

    const building = assertProducing(gameState.buildings[AREA_ID])
    assert.equal(building.level, 2)

    // Two seconds overflow and must be produced with the new level 2 income, preserving the old buffer.
    const expectedBuffer = 0.25 + 2 * GOLD_PER_GAME_SECOND_LEVEL_2
    assert.equal(gameState.resources.gold.toNumber(), 100)
    assertClose(building.internalBuffer.gold.toNumber(), expectedBuffer)
  })

  it('does not use the stale level that was captured while upgrading', () => {
    const { gameState } = freshStores()

    // The building is upgraded to level 2 in the store while an old behavior instance still holds level 1 props.
    gameState.buildings[AREA_ID] = {
      internalBuffer: new ResourceRecord(),
      level: 2,
      state: 'producing',
      type: testBuildingType,
    }

    settleBuildingTick({
      areaId: AREA_ID,
      claimSettlement: () => true,
      deltaGameSeconds: 1,
      state: gameState,
    })

    const building = assertProducing(gameState.buildings[AREA_ID])
    // The settlement reads the level from the store (2) and not from the stale props (1).
    assert.equal(building.level, 2)
    assertClose(building.internalBuffer.gold.toNumber(), GOLD_PER_GAME_SECOND_LEVEL_2)
  })

  it('does not produce or progress while paused', () => {
    const { gameState, gameTime } = freshStores()

    gameState.buildings[AREA_ID] = {
      durationRemaining: Duration.fromSeconds(5),
      initialDuration: Duration.fromSeconds(10),
      level: 0,
      state: 'in-construction',
      type: testBuildingType,
    }
    gameState.buildings['producing-area'] = producingLevel1()

    mountBehavior(gameState, gameTime, AREA_ID)
    mountBehavior(gameState, gameTime, 'producing-area')

    const resourcesBefore = gameState.resources.gold.toString()

    gameTime.currentFactor = 0
    gameTime.tick(1000)

    const construction = gameState.buildings[AREA_ID]
    assert.ok(construction)
    assert.equal(construction.state, 'in-construction')
    assert.equal(construction.state === 'in-construction' ? construction.durationRemaining.milliseconds.toNumber() : -1, 5000)
    assert.equal(gameState.resources.gold.toString(), resourcesBefore)

    // The producing building did not accumulate anything during the pause either.
    const producingWhilePaused = assertProducing(gameState.buildings['producing-area'])
    assertClose(producingWhilePaused.internalBuffer.gold.toNumber(), 0)

    // After resuming, only the newly passed time is credited. The paused span is not caught up.
    gameTime.currentFactor = 1
    gameTime.tick(0.004)

    const resumed = gameState.buildings[AREA_ID]
    assert.ok(resumed)
    assert.equal(resumed.state === 'in-construction' ? resumed.durationRemaining.milliseconds.toNumber() : -1, 4996)
    assert.equal(gameState.resources.gold.toString(), resourcesBefore)

    // The producing building only earned the 4 ms of the resumed tick.
    const producedAfterResume = assertProducing(gameState.buildings['producing-area'])
    assertClose(producedAfterResume.internalBuffer.gold.toNumber(), 0.004 * GOLD_PER_GAME_SECOND_LEVEL_1)
  })

  it('settles a building at most once per tick even with multiple listeners', () => {
    const { gameState, gameTime } = freshStores()

    gameState.buildings[AREA_ID] = producingLevel1()

    // Simulate two listeners mounted for the same building (e.g. while a state transition is not yet reflected).
    mountBehavior(gameState, gameTime, AREA_ID)
    mountBehavior(gameState, gameTime, AREA_ID)

    gameTime.currentFactor = 1
    gameTime.tick(1)

    // One game second must only be credited once.
    assert.equal(gameState.resources.gold.toNumber(), 100)
    const building = assertProducing(gameState.buildings[AREA_ID])
    assertClose(building.internalBuffer.gold.toNumber(), GOLD_PER_GAME_SECOND_LEVEL_1)
  })

  it('settles the finishing frame at most once even when several listeners handle it', () => {
    const { gameState, gameTime } = freshStores()

    gameState.buildings[AREA_ID] = {
      durationRemaining: Duration.fromSeconds(1),
      initialDuration: Duration.fromSeconds(10),
      level: 0,
      state: 'in-construction',
      type: testBuildingType,
    }

    // The constructing component and the (already mounted) producing component both settle the same building.
    mountBehavior(gameState, gameTime, AREA_ID)
    mountBehavior(gameState, gameTime, AREA_ID)

    gameTime.currentFactor = 1
    gameTime.tick(2)

    // Only the first listener may settle the building. The overflow of exactly one second is credited once.
    assert.equal(gameState.resources.gold.toNumber(), 100)
    const building = assertProducing(gameState.buildings[AREA_ID])
    assert.equal(building.level, 1)
    assertClose(building.internalBuffer.gold.toNumber(), GOLD_PER_GAME_SECOND_LEVEL_1)
  })

  it('switches the sidebar state from in-construction to producing when construction finishes', () => {
    const { gameState, gameTime } = freshStores()

    gameState.buildings[AREA_ID] = {
      durationRemaining: Duration.fromSeconds(1),
      initialDuration: Duration.fromSeconds(10),
      level: 0,
      state: 'in-construction',
      type: testBuildingType,
    }

    mountBehavior(gameState, gameTime, AREA_ID)

    gameTime.currentFactor = 1
    gameTime.tick(1)

    // The sidebar renders its details view for `producing` and has no progress bar in that branch.
    assertProducing(gameState.buildings[AREA_ID])
  })

  it('switches the sidebar state from upgrading to producing when the upgrade finishes', () => {
    const { gameState, gameTime } = freshStores()

    gameState.buildings[AREA_ID] = {
      durationRemaining: Duration.fromSeconds(1),
      initialDuration: Duration.fromSeconds(10),
      level: 1,
      state: 'upgrading',
      type: testBuildingType,
    }

    mountBehavior(gameState, gameTime, AREA_ID)

    gameTime.currentFactor = 1
    gameTime.tick(1)

    const building = assertProducing(gameState.buildings[AREA_ID])
    assert.equal(building.level, 2)
  })
})
