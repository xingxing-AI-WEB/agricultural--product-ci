<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { settlementApi, type SettlementItem } from '@/api/settlement'
import { fen2yuan } from '@/utils/money'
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
  /*
   * 确认应付是资金动作的起点：必须先让运营核对「付给谁、多少钱」。
   * 店铺名和金额都取当前行，不要从表单里再取一次，避免弹窗打开后列表刷新导致对不上。
   */
  if (form.status === 1) {
    const shopName = props.row?.shopName || '该店铺'
    const amount = fen2yuan(props.row?.actualFen ?? 0)
    try {
      await ElMessageBox.confirm(
        `即将向【${shopName}】打款 ¥${amount}，请核对无误`,
        '确认应付',
        { confirmButtonText: '确认应付', cancelButtonText: '再核对一下', type: 'warning' },
      )
    } catch {
      return
    }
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
      <el-form-item label="店铺">{{ row?.shopName || '—' }}</el-form-item>
      <el-form-item label="应付/回冲">
        <span class="price" :class="{ neg: Number(row?.actualFen || 0) < 0 }">
          <i class="cny">{{ Number(row?.actualFen || 0) < 0 ? '-¥' : '¥' }}</i>{{ fen2yuan(Math.abs(Number(row?.actualFen || 0))) }}
        </span>
      </el-form-item>
      <el-form-item v-if="form.status === 2" label="打款凭证">
        <ImageUploader
          v-model="form.voucherUrl"
          :width="180"
          :height="110"
          :max-kb="2000"
          scene="voucher"
          hint="上传银行回单或微信支付分账凭证（单张 ≤2MB，支持手机原图自动压缩）"
        />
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

<style scoped>
/* 负向金额（回冲）：serif 保留，仅文字转红 */
.price.neg { color: var(--red); }
</style>
