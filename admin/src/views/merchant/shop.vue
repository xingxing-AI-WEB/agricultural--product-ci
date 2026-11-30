<script setup lang="ts">
/**
 * 店铺设置（商家自助）
 *
 * 只开放「经营参数」：营业时间、备货时长、配送费、起送价、公告。
 * 店名 / 地址 / 平台费率不在这里 —— 它们是平台审核过的信息，
 * 商家自己改会让 C 端 LBS 排序和结算口径同时失真。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { merchantApi, type MerchantShop } from '@/api/merchant'
import { fen2yuan, yuan2fen } from '@/utils/money'
import { dedupeRegionText } from '@/utils/region'
import PanelCard from '@/components/PanelCard.vue'

const loading = ref(false)
const saving = ref(false)
const info = ref<MerchantShop | null>(null)
const loadError = ref('')

const form = reactive({
  businessHours: '',
  avgPrepareMin: 20,
  deliveryEnabled: true,
  deliveryFee: 0,
  freeDelivery: 0,
  minOrder: 0,
  notice: '',
})

const isFarmer = computed(() => info.value?.kind === 'farmer')

/**
 * 配送参数是否被平台运费模板接管。
 * 接管时三个输入框要隐藏（改了不生效，后端也会拒），只展示生效值。
 */
const fromTemplate = computed(() => !!info.value?.deliveryFromTemplate)
const fromTemplateFee = computed(() => Number(info.value?.effectiveDeliveryFeeFen ?? 0))
const fromTemplateMin = computed(() => Number(info.value?.effectiveMinOrderFen ?? 0))
const fromTemplateFree = computed(() => Number(info.value?.effectiveFreeDeliveryFen ?? 0))
const yuan = (fen: number): string => `¥${fen2yuan(fen)}`

function fill(d: MerchantShop): void {
  info.value = d
  form.businessHours = d.businessHours || ''
  form.avgPrepareMin = Number(d.avgPrepareMin || 20)
  form.deliveryEnabled = Number(d.deliveryEnabled ?? 1) === 1
  form.deliveryFee = Number(fen2yuan(d.deliveryFeeFen ?? 0))
  form.freeDelivery = Number(fen2yuan(d.freeDeliveryFen ?? 0))
  form.minOrder = Number(fen2yuan(d.minOrderFen ?? 0))
  form.notice = d.notice || ''
}

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    fill(await merchantApi.shop(true))
  } catch (e) {
    // 平台账号误入 / 店铺未绑定或被停用时，接口会抛 40305。
    // 这里必须兜住：否则异常会冒到 mounted 变成「未捕获异常」，页面只剩半截表单。
    loadError.value = (e as Error)?.message || '店铺信息加载失败'
  } finally {
    loading.value = false
  }
}

/** 营业时间用两个时间选择器拼，比让商家手打 "07:00-22:00" 靠谱得多 */
const openAt = computed({
  get: () => form.businessHours.split('-')[0] || '',
  set: (v: string) => {
    const close = form.businessHours.split('-')[1] || '22:00'
    form.businessHours = `${v}-${close}`
  },
})
const closeAt = computed({
  get: () => form.businessHours.split('-')[1] || '',
  set: (v: string) => {
    const open = form.businessHours.split('-')[0] || '07:00'
    form.businessHours = `${open}-${v}`
  },
})

async function save(): Promise<void> {
  if (!openAt.value || !closeAt.value) {
    ElMessage.warning('请选择营业开始与结束时间')
    return
  }
  if (openAt.value >= closeAt.value) {
    ElMessage.warning('打烊时间要晚于开门时间')
    return
  }
  if (!fromTemplate.value && Number(form.freeDelivery) > 0 && Number(form.freeDelivery) < Number(form.minOrder)) {
    ElMessage.warning('包邮门槛不应低于起送价，否则等于没有门槛')
    return
  }
  saving.value = true
  try {
    // 模板接管时三个配送参数根本不提交：既避免误改，也避免触发后端的「模板控制」拦截
    const payload: Record<string, unknown> = {
      businessHours: form.businessHours,
      avgPrepareMin: form.avgPrepareMin,
      deliveryEnabled: form.deliveryEnabled ? 1 : 0,
      notice: form.notice,
    }
    if (!fromTemplate.value) {
      payload.deliveryFeeFen = yuan2fen(form.deliveryFee)
      payload.freeDeliveryFen = yuan2fen(form.freeDelivery)
      payload.minOrderFen = yuan2fen(form.minOrder)
    }
    await merchantApi.saveShop(payload)
    ElMessage.success('已保存，C 端店铺信息会同步更新')
    await load()
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <div v-loading="loading" class="page">
    <el-alert
      v-if="loadError"
      type="warning"
      :closable="false"
      show-icon
      title="店铺信息暂时取不到"
      :description="loadError"
      style="margin-bottom: 16px"
    />
    <PanelCard v-if="!loadError" title="店铺资料" subtitle="以下信息由平台审核维护，如需变更请联系运营">
      <el-descriptions v-if="info" :column="2" border>
        <el-descriptions-item label="店铺名称">{{ info.name }}</el-descriptions-item>
        <el-descriptions-item :label="isFarmer ? '经营身份' : '店铺类型'">
          {{ isFarmer ? '助残农户' : info.shopTypeText || '—' }}
        </el-descriptions-item>
        <el-descriptions-item v-if="!isFarmer" label="发货地址" :span="2">
          {{ info.address || '—' }}
        </el-descriptions-item>
        <el-descriptions-item v-if="isFarmer" label="所在地区" :span="2">
          {{ dedupeRegionText(info.regionText) || '—' }}
        </el-descriptions-item>
        <el-descriptions-item v-if="isFarmer" label="联系人">
          {{ info.contactName || '—' }}　{{ info.phone || '' }}
        </el-descriptions-item>
        <el-descriptions-item v-if="!isFarmer" label="平台服务费">
          {{ ((info.platformRate ?? 0) * 100).toFixed(1) }}%
        </el-descriptions-item>
        <el-descriptions-item label="经营状态">
          {{ info.statusText || (isFarmer ? (info.certStatus === 1 ? '认证通过' : '认证审核中') : '—') }}
        </el-descriptions-item>
      </el-descriptions>
    </PanelCard>

    <PanelCard v-if="!loadError" title="经营设置" class="mt">
      <el-form label-width="110px" label-position="right" class="setting-form">
        <!-- 营业时间在 save() 里做了必填校验，这里必须有 required 标识，否则商家只能靠点保存试错 -->
        <el-form-item label="营业时间" required>
          <el-time-select v-model="openAt" start="05:00" step="00:30" end="23:30" placeholder="开门" style="width: 130px" />
          <span class="sep">至</span>
          <el-time-select v-model="closeAt" start="05:00" step="00:30" end="23:59" placeholder="打烊" style="width: 130px" />
          <span class="tip">买家看到的下单时段</span>
        </el-form-item>

        <el-form-item label="备货时长">
          <el-input-number v-model="form.avgPrepareMin" :min="1" :max="180" :step="5" controls-position="right" />
          <span class="tip">分钟，从接单到交快递的平均时间</span>
        </el-form-item>

        <template v-if="!isFarmer">
          <el-form-item label="快递发货">
            <el-switch v-model="form.deliveryEnabled" active-text="开启" inactive-text="关闭" inline-prompt />
            <span class="tip">关闭后买家暂时无法下单快递配送</span>
          </el-form-item>

          <!-- 平台运费模板接管时，下面三项填了也不生效，直接置灰并说明生效值 -->
          <el-form-item v-if="fromTemplate" label="配送计费">
            <el-alert type="info" :closable="false" class="tp-alert">
              本店配送费由平台运费模板统一控制：运费 <b>{{ yuan(fromTemplateFee) }}</b>、起送
              <b>{{ yuan(fromTemplateMin) }}</b>、{{
                fromTemplateFree > 0 ? `满 ${yuan(fromTemplateFree)} 包邮` : '不设包邮'
              }}。如需调整请联系运营。
            </el-alert>
          </el-form-item>

          <el-form-item v-if="!fromTemplate" label="配送费">
            <el-input-number v-model="form.deliveryFee" :min="0" :max="500" :precision="2" :step="1" controls-position="right" />
            <span class="tip unit">元</span>
          </el-form-item>

          <el-form-item v-if="!fromTemplate" label="包邮门槛">
            <el-input-number v-model="form.freeDelivery" :min="0" :max="1000" :precision="2" :step="5" controls-position="right" />
            <span class="tip unit">元（0 = 不设包邮）</span>
          </el-form-item>

          <el-form-item v-if="!fromTemplate" label="起送价">
            <el-input-number v-model="form.minOrder" :min="0" :max="1000" :precision="2" :step="5" controls-position="right" />
            <span class="tip unit">元（0 = 无门槛）</span>
          </el-form-item>
        </template>

        <el-form-item label="店铺公告">
          <el-input
            v-model="form.notice"
            type="textarea"
            :rows="2"
            maxlength="60"
            show-word-limit
            placeholder="如：今日脐橙新到，欢迎到店挑选"
          />
        </el-form-item>

        <el-form-item>
          <el-button type="primary" :loading="saving" @click="save">保存设置</el-button>
          <el-button @click="load">还原</el-button>
        </el-form-item>
      </el-form>

      <el-alert
        v-if="isFarmer"
        type="info"
        :closable="false"
        show-icon
        title="个体农户默认使用快递发货"
        description="专属店铺不要求线下店铺，因此这里不提供同城配送参数；如需新增自提点，请联系平台运营在履约点管理中配置。"
        class="mt-sm"
      />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.mt {
  margin-top: 16px;
}

.mt-sm {
  margin-top: 8px;
}

.setting-form {
  max-width: 720px;
}

.sep {
  margin: 0 8px;
  color: var(--ink-3);
  font-size: 12px;
}

.tip {
  margin-left: 10px;
  font-size: 11px;
  color: var(--ink-3);
}

/* 运费模板说明：占满表单右侧，不要被挤成一条窄条 */
.tp-alert {
  width: 100%;
  line-height: 1.7;
}

.unit {
  margin-left: 6px;
}
</style>
