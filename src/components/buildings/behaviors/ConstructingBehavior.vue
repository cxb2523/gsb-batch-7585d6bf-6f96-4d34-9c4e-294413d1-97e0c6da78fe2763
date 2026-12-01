<script setup lang="ts">
import { useGameStateStore } from '@/composables/useGameStateStore.js'
import { useGameTimeStore } from '@/composables/useGameTimeStore.js'
import { settleBuildingTick } from '@/game-logic/building-settlement.js'
import type { BuildingAreaId, BuildingStateInConstruction, BuildingType } from '@/game-logic/types.js'

const props = defineProps<{
  areaId: BuildingAreaId
  buildingType: BuildingType
  state: BuildingStateInConstruction
}>()

const { claimBuildingSettlement, onTick } = useGameTimeStore()
const gameState = useGameStateStore()

onTick(({ deltaGameSeconds }) => {
  settleBuildingTick({
    areaId: props.areaId,
    claimSettlement: claimBuildingSettlement,
    deltaGameSeconds,
    state: gameState,
  })
})
</script>

<!-- eslint-disable-next-line vue/valid-template-root -->
<template>
</template>

<style scoped>
</style>
