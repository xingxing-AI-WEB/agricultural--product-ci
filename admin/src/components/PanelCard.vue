<script setup lang="ts">
defineProps<{
  title?: string
  subtitle?: string
  bodyClass?: string
}>()
</script>

<template>
  <section class="panel">
    <header v-if="title || $slots.extra" class="panel-hd">
      <span class="t">{{ title }}</span>
      <span v-if="subtitle" class="sub">{{ subtitle }}</span>
      <div class="spacer" />
      <slot name="extra" />
    </header>
    <div class="panel-bd" :class="bodyClass">
      <slot />
    </div>
  </section>
</template>

<style scoped lang="scss">
.spacer {
  flex: 1;
}
</style>
