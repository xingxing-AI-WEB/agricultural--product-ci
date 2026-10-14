<script setup lang="ts">
import { computed } from 'vue'
import { maskByType } from '@/utils/mask'

const props = defineProps<{
  value: string | null | undefined
  type: 'name' | 'phone' | 'idcard' | 'address'
}>()

const masked = computed(() => maskByType(props.value, props.type))
</script>

<template>
  <span>{{ masked }}</span>
</template>
