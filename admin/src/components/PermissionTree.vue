<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import type { ElTree } from 'element-plus'
import type { PermNode } from '@/config/constants'

interface TreeNode {
  id: string
  label: string
  code?: string
  children?: TreeNode[]
}

const props = defineProps<{
  modelValue: string[]
  data: PermNode[]
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>()

const treeRef = ref<InstanceType<typeof ElTree>>()

function toTree(nodes: PermNode[], prefix: string): TreeNode[] {
  return nodes.map((n, i) => {
    const id = `${prefix}/${i}/${n.label}`
    return {
      id: n.code ?? `#${id}`,
      label: n.label,
      code: n.code,
      children: n.children?.length ? toTree(n.children, id) : undefined,
    }
  })
}

const treeData = ref<TreeNode[]>(toTree(props.data, 'root'))

function emitChecked(): void {
  const keys = (treeRef.value?.getCheckedKeys() ?? []) as string[]
  emit('update:modelValue', keys.filter((k) => !k.startsWith('#')))
}

/** 打开弹窗时按已有权限回显（setCheckedKeys 为程序化调用，不会触发 check 事件造成回环） */
function applyChecked(keys: string[]): void {
  treeRef.value?.setCheckedKeys(keys ?? [], false)
}

watch(
  () => props.modelValue,
  (val) => applyChecked(val),
)

onMounted(() => {
  nextTick(() => applyChecked(props.modelValue))
})
</script>

<template>
  <el-tree
    ref="treeRef"
    :data="treeData"
    show-checkbox
    default-expand-all
    node-key="id"
    :props="{ label: 'label', children: 'children' }"
    class="perm-tree"
    @check="emitChecked"
  />
</template>

<style scoped lang="scss">
.perm-tree {
  --el-tree-node-hover-bg-color: #f4f8f5;
  max-height: 420px;
  overflow: auto;
}
</style>
