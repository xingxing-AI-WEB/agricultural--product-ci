<script setup lang="ts">
import { computed } from 'vue'

export interface SkuRow {
  skuId?: number
  spec: string
  priceFen: number
  /** 价格输入原文：保留 9.999 这类非法输入，显式报错而不是静默四舍五入 */
  priceInput?: string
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
  rows.value = rows.value.map((r) => field === 'priceFen'
    ? { ...r, priceFen: value, priceInput: (value / 100).toFixed(2) }
    : { ...r, stock: value })
}

function priceYuan(fen: number): number {
  return Number((fen / 100).toFixed(2))
}

/** 价格输入：保留原文并显式校验，不静默四舍五入 */
function setPriceInput(index: number, raw: string | number | undefined): void {
  const text = String(raw == null ? '' : raw).trim()
  const list = [...rows.value]
  const parts = text.split('.')
  const valid = /^\d+(\.\d+)?$/.test(text) && (!parts[1] || parts[1].length <= 2)
  list[index] = {
    ...list[index],
    priceInput: text,
    // 非法值先落 0，保存时由服务端/表单校验统一拦截；行内也会显示错误
    priceFen: valid ? Math.round(Number(text) * 100) : 0,
  }
  rows.value = list
}

function priceError(row: SkuRow): string {
  const text = String(row.priceInput == null ? priceYuan(row.priceFen).toFixed(2) : row.priceInput)
  if (!text) return ''
  if (!/^\d+(\.\d+)?$/.test(text)) return '请输入正确的价格'
  if (text.split('.')[1] && text.split('.')[1].length > 2) return '最多保留两位小数'
  if (Number(text) <= 0) return '价格必须大于 0'
  return ''
}
</script>

<template>
  <div class="sku-editor">
    <el-table :data="rows" class="sku-table" empty-text="还没有规格行，先添加一个规格">
      <el-table-column label="规格名" min-width="180">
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
      <el-table-column label="价格（元）" min-width="180">
        <template #default="{ row, $index }">
          <el-input
            :model-value="row.priceInput == null ? priceYuan(row.priceFen).toFixed(2) : row.priceInput"
            size="small"
            placeholder="0.00"
            @update:model-value="(v: string) => setPriceInput($index, v)"
          />
          <div v-if="priceError(row)" class="price-err">{{ priceError(row) }}</div>
        </template>
      </el-table-column>
      <el-table-column label="库存" min-width="150">
        <template #default="{ row, $index }">
          <el-input-number
            :model-value="row.stock"
            :min="0"
            :precision="0"
            :step="1"
            size="small"
            controls-position="right"
            style="width: 100%"
            @update:model-value="(v: number | undefined) => { const l = [...rows]; l[$index] = { ...l[$index], stock: v ?? 0 }; rows = l }"
          />
        </template>
      </el-table-column>
      <el-table-column label="操作" width="80" align="center">
        <template #default="{ $index }">
          <el-button link type="danger" class="del" @click="removeRow($index)">
            <el-icon><Delete /></el-icon>
          </el-button>
        </template>
      </el-table-column>
    </el-table>

    <div class="bar">
      <el-button size="small" @click="fillBySpec">按规格模板生成</el-button>
      <el-button size="small" @click="addRow">＋ 新增规格行</el-button>
      <span class="spacer" />
      <span class="batch-label">批量填充</span>
      <el-input-number
        :model-value="priceYuan(rows[0]?.priceFen ?? 0)"
        size="small"
        :min="0"
        :precision="2"
        class="batch-input"
        @update:model-value="(v: number | undefined) => batchFill('priceFen', Math.round((v ?? 0) * 100))"
      />
      <span class="batch-unit">元</span>
      <el-input-number
        :model-value="rows[0]?.stock ?? 0"
        size="small"
        :min="0"
        class="batch-input"
        @update:model-value="(v: number | undefined) => batchFill('stock', v ?? 0)"
      />
      <span class="batch-unit">件</span>
    </div>

    <div class="foot-tip">
      列表价取最低价，库存取合计；每个规格可独立定价。
    </div>
  </div>
</template>

<style scoped lang="scss">
.sku-editor {
  width: 100%;
}

.sku-table {
  width: 100%;

  :deep(th.el-table__cell) {
    height: 34px;
    background: var(--bg) !important;
    font-size: 12px;
  }

  :deep(td.el-table__cell) {
    padding: 7px 0;
  }

  :deep(.el-table__inner-wrapper::before) {
    display: none;
  }
}

.price-err {
  margin-top: 2px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--red);
}

.del {
  color: var(--red);
}

.bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}

.bar .spacer {
  flex: 1;
}

.batch-label {
  font-size: 12px;
  color: var(--ink-2);
}

.batch-input {
  width: 120px;
}

.batch-unit {
  font-size: 12px;
  color: var(--ink-2);
}

.foot-tip {
  margin-top: 10px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-3);
}
</style>
