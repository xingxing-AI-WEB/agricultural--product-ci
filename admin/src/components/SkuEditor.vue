<script setup lang="ts">
import { computed } from 'vue'

export interface SkuRow {
  skuId?: number
  spec: string
  priceFen: number
  stock: number
  image?: string
}

const props = defineProps<{
  modelValue: SkuRow[]
  specOptions?: string[]
}>()

const emit = defineEmits<{ 'update:modelValue': [value: SkuRow[]] }>()

const rows = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
})

const options = computed(() => props.specOptions?.length ? props.specOptions : ['默认'])

function addRow(): void {
  const used = new Set(rows.value.map((r) => r.spec))
  const next = options.value.find((o) => !used.has(o)) ?? options.value[0]
  rows.value = [...rows.value, { spec: next, priceFen: 0, stock: 0 }]
}

function removeRow(index: number): void {
  const list = [...rows.value]
  list.splice(index, 1)
  rows.value = list
}

function fillBySpec(): void {
  const list = options.value.map((spec) => {
    const exist = rows.value.find((r) => r.spec === spec)
    return exist ?? { spec, priceFen: rows.value[0]?.priceFen ?? 0, stock: 0 }
  })
  rows.value = list
}

function batchFill(field: 'priceFen' | 'stock', value: number): void {
  rows.value = rows.value.map((r) => ({ ...r, [field]: value }))
}

function priceYuan(fen: number): number {
  return Number((fen / 100).toFixed(2))
}

function setPrice(index: number, yuan: number): void {
  const list = [...rows.value]
  list[index] = { ...list[index], priceFen: Math.round(Number(yuan || 0) * 100) }
  rows.value = list
}
</script>

<template>
  <div class="sku-editor">
    <div class="bar">
      <el-button size="small" @click="fillBySpec">按规格模板生成</el-button>
      <el-button size="small" @click="addRow">新增 SKU</el-button>
      <span class="text-dim tip">多规格请逐行填写价格 / 库存，可用下方「批量填充」快速赋值</span>
      <span class="text-dim tip">同规格同价（Q3）；如需不同价请拆成两个独立商品</span>
    </div>

    <el-table :data="rows" size="small" border>
      <el-table-column label="规格" min-width="160">
        <template #default="{ row, $index }">
          <el-select
            :model-value="row.spec"
            size="small"
            style="width: 100%"
            @update:model-value="(v: string) => { const l = [...rows]; l[$index] = { ...l[$index], spec: v }; rows = l }"
          >
            <el-option v-for="opt in options" :key="opt" :label="opt" :value="opt" />
          </el-select>
        </template>
      </el-table-column>
      <el-table-column label="价格（元）" min-width="130">
        <template #default="{ row, $index }">
          <el-input-number
            :model-value="priceYuan(row.priceFen)"
            :min="0"
            :precision="2"
            :step="1"
            size="small"
            controls-position="right"
            style="width: 100%"
            @update:model-value="(v: number | undefined) => setPrice($index, v ?? 0)"
          />
        </template>
      </el-table-column>
      <el-table-column label="库存" min-width="120">
        <template #default="{ row, $index }">
          <el-input-number
            :model-value="row.stock"
            :min="0"
            size="small"
            controls-position="right"
            style="width: 100%"
            @update:model-value="(v: number | undefined) => { const l = [...rows]; l[$index] = { ...l[$index], stock: v ?? 0 }; rows = l }"
          />
        </template>
      </el-table-column>
      <el-table-column label="操作" width="90" align="center">
        <template #default="{ $index }">
          <el-button link type="danger" size="small" @click="removeRow($index)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div class="batch">
      <span class="text-muted">批量填充：</span>
      <el-input-number
        :model-value="priceYuan(rows[0]?.priceFen ?? 0)"
        size="small"
        :min="0"
        :precision="2"
        style="width: 130px"
        @update:model-value="(v: number | undefined) => batchFill('priceFen', Math.round((v ?? 0) * 100))"
      />
      <span class="text-muted">元</span>
      <el-input-number
        :model-value="rows[0]?.stock ?? 0"
        size="small"
        :min="0"
        style="width: 120px"
        @update:model-value="(v: number | undefined) => batchFill('stock', v ?? 0)"
      />
      <span class="text-muted">件</span>
    </div>
  </div>
</template>

<style scoped lang="scss">
.sku-editor {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 10px;
  background: #fdfcf8;
}

.bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}

.tip {
  font-size: 11px;
}

.batch {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  flex-wrap: wrap;
  font-size: 12px;
}
</style>
