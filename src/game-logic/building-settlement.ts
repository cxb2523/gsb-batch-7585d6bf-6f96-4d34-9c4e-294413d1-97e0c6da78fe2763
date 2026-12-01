import { ResourceRecord } from '@/game-logic/resources.js'
import { Duration } from '@/utils/duration.js'
import Big from 'big.js'
import type {
  BuildingAreaId,
  BuildingInstance,
  BuildingStateInConstruction,
  BuildingStateProducing,
  BuildingStateUpgrading,
  BuildingType,
} from '@/game-logic/types.js'

// TODO: Put this into the game state.
// TODO: Make this individual per building type.
export const incomeModifier = new ResourceRecord({ gold: new Big('1') })

/**
 * The resources that are transferred into the warehouse. The settlement owns these values, so they are exposed in the
 * same shape as {@link ResourceRecord} without depending on its internal helpers.
 */
export interface SettledResources {
  readonly gold: Big
  plus: ResourceRecord['plus']
}

/**
 * The part of the game state that is needed to settle buildings.
 */
export interface BuildingSettlementState {
  buildings: Record<BuildingAreaId, BuildingInstance | undefined>
  resources: SettledResources
}

export type SettleBuildingTickOptions = Readonly<{
  areaId: BuildingAreaId
  deltaGameSeconds: number
  state: BuildingSettlementState
  /**
   * Claims the settlement of the given building for the current tick. Returns `false` when another listener already
   * settled this building during the same tick.
   */
  claimSettlement: (areaId: BuildingAreaId) => boolean
}>

type ProductionSettlement = Readonly<{
  /**
   * The integer part of the produced resources that is transferred into the warehouse.
   */
  produced: ResourceRecord

  /**
   * The remaining fractional part of the produced resources.
   */
  internalBuffer: ResourceRecord
}>

type ProducingInstance = BuildingStateProducing & Readonly<{ type: BuildingType }>

/**
 * Advances a single building by the given amount of game time and writes the outcome back into the game state.
 *
 * The current state is always read from the store instead of from component props. Otherwise a switch between states
 * (for example when an upgrade starts) would be settled with stale data and could overwrite the newer state.
 */
export function settleBuildingTick({
  areaId,
  claimSettlement,
  deltaGameSeconds,
  state,
}: SettleBuildingTickOptions): void {
  const building = state.buildings[areaId]

  if (!building) {
    return
  }

  // A building is only ever settled once per tick, no matter how many listeners are (still) mounted for it.
  if (!claimSettlement(areaId)) {
    return
  }

  switch (building.state) {
    case 'in-construction':
      settleConstruction({ areaId, building, deltaGameSeconds, state })
      return
    case 'upgrading':
      settleUpgrade({ areaId, building, deltaGameSeconds, state })
      return
    case 'producing':
      settleProductionState({ areaId, building, deltaGameSeconds, state })
  }
}

function settleConstruction({ areaId, building, deltaGameSeconds, state }: {
  areaId: BuildingAreaId
  building: BuildingInstance & BuildingStateInConstruction
  deltaGameSeconds: number
  state: BuildingSettlementState
}) {
  const durationRemaining = building.durationRemaining.minus(Duration.fromSeconds(deltaGameSeconds))

  if (durationRemaining.milliseconds.gt(0)) {
    state.buildings[areaId] = {
      ...building,
      durationRemaining,
    }
    return
  }

  // The building was finished during this tick. The part of the tick that exceeds the remaining duration is already
  // produced on the new level, so it must not be dropped.
  const overflowMilliseconds = Duration.fromSeconds(deltaGameSeconds)
    .minus(building.durationRemaining)
    .milliseconds
    .toNumber()

  const settlement = calculateProduction({
    buildingType: building.type,
    elapsedMilliseconds: overflowMilliseconds,
    internalBuffer: new ResourceRecord(),
    level: 1,
  })

  state.resources = state.resources.plus(settlement.produced)
  state.buildings[areaId] = toProducingState(building.type, 1, settlement.internalBuffer)
}

function settleUpgrade({ areaId, building, deltaGameSeconds, state }: {
  areaId: BuildingAreaId
  building: BuildingInstance & BuildingStateUpgrading
  deltaGameSeconds: number
  state: BuildingSettlementState
}) {
  const durationRemaining = building.durationRemaining.minus(Duration.fromSeconds(deltaGameSeconds))

  if (durationRemaining.milliseconds.gt(0)) {
    state.buildings[areaId] = {
      ...building,
      durationRemaining,
    }
    return
  }

  const newLevel = building.level + 1

  // The upgrade finished during this tick. Produce the exceeding time with the new level instead of the old one.
  const overflowMilliseconds = Duration.fromSeconds(deltaGameSeconds)
    .minus(building.durationRemaining)
    .milliseconds
    .toNumber()

  const settlement = calculateProduction({
    buildingType: building.type,
    elapsedMilliseconds: overflowMilliseconds,
    internalBuffer: building.internalBuffer ?? new ResourceRecord(),
    level: newLevel,
  })

  state.resources = state.resources.plus(settlement.produced)
  state.buildings[areaId] = toProducingState(building.type, newLevel, settlement.internalBuffer)
}

function settleProductionState({ areaId, building, deltaGameSeconds, state }: {
  areaId: BuildingAreaId
  building: ProducingInstance
  deltaGameSeconds: number
  state: BuildingSettlementState
}) {
  const settlement = calculateProduction({
    buildingType: building.type,
    elapsedMilliseconds: deltaGameSeconds * 1000,
    internalBuffer: building.internalBuffer,
    level: building.level,
  })

  state.resources = state.resources.plus(settlement.produced)
  state.buildings[areaId] = toProducingState(building.type, building.level, settlement.internalBuffer)
}

function calculateProduction({ buildingType, elapsedMilliseconds, internalBuffer, level }: {
  buildingType: BuildingType
  elapsedMilliseconds: number
  internalBuffer: ResourceRecord
  level: number
}): ProductionSettlement {
  if (elapsedMilliseconds <= 0) {
    return {
      internalBuffer,
      produced: new ResourceRecord(),
    }
  }

  const incomePerMillisecond = buildingType.levelProgression.getBaseIncomeForLevel(level).times(incomeModifier)

  // The internal buffer is this full now.
  const buffer = internalBuffer.plus(incomePerMillisecond.times(elapsedMilliseconds))

  // Pass resources to the "warehouse" if there is more than 1 available. Instead of comparing each individual resource
  // round them down and pass the result to the warehouse. The rounded resources might be all zeroes but this is not a
  // problem.
  const produced = buffer.roundDown()

  return {
    internalBuffer: buffer.minus(produced),
    produced,
  }
}

function toProducingState(buildingType: BuildingType, level: number, internalBuffer: ResourceRecord): ProducingInstance {
  return {
    internalBuffer,
    level,
    state: 'producing',
    type: buildingType,
  }
}
