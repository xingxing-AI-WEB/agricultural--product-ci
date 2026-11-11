<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { settlementApi, type SettlementItem } from '@/api/settlement'
import ImageUploader from '@/components/ImageUploader.vue'

const props = defineProps<{
  modelValue: boolean
  row: SettlementItem | null
}>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  success: []
}>()

const saving = ref(false)
const form = reactive({ settlementNo: '', status: 0, voucherUrl: '', remark: '' })
const title = computed(() => props.row?.nextActionText || '处理结算单')
const needsVoucher = computed(() => form.status === 2 && Number(props.row?.actualFen || 0) > 0)

watch(
  () => [props.modelValue, props.row] as const,
  ([visible, row]) => {
    if (!visible || !row) return
    form.settlementNo = row.settlementNo
    form.status = Number(row.nextStatus || 0)
    form.voucherUrl = row.voucherUrl || ''
    form.remark = ''
  },
  { immediate: true },
)

async function submit(): Promise<void> {
  if (needsVoucher.value && !form.voucherUrl) {
    ElMessage.warning('登记打款时必须上传打款凭证')
    return
  }
  saving.value = true
  try {
    await settlementApi.confirm({ ...form })
    ElMessage.success(`已${title.value}`)
    emit('update:modelValue', false)
    emit('success')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="500px"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-form label-width="100px">
      <el-form-item label="结算单号">{{ form.settlementNo }}</el-form-item>
      <el-form-item v-if="form.status === 2" label="打款凭证">
        <ImageUploader v-model="form.voucherUrl" :width="180" :height="110" hint="上传银行回单或微信支付分账凭证" />
      </el-form-item>
      <el-form-item label="备注">
        <el-input v-model="form.remark" type="textarea" :rows="3" placeholder="记录确认依据、打款流水号或结清说明" />
      </el-form-item>
    </el-form>
    <el-alert
      v-if="form.status === 2"
      type="warning"
      :closable="false"
      show-icon
      title="打款凭证是资金闭环证据"
      description="未上传凭证不能登记打款；已登记状态不可回退，异常请走冲正而不改历史行。"
    />
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submit">{{ title }}</el-button>
    </template>
  </el-dialog>
</template>
