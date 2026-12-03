<script setup lang="ts">
/**
 * 平台设置（设计稿 A45）
 *
 * 五组配置：基础信息 / 交易与费率 / 履约与时效 / 合规与公示 / 通知与集成。
 * 单行表读取即用，保存后写操作日志（before/after 可追溯到人和时间）。
 */
import { onMounted, reactive, ref, computed } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { platformConfigApi, type PlatformConfig } from '@/api/platformConfig'
import { useUserStore } from '@/store/user'
import { PERM } from '@/config/constants'
import { bp2pct, pct2bp } from '@/utils/rate'
import PanelCard from '@/components/PanelCard.vue'
import { runLoad } from '@/utils/pageLoad'

const user = useUserStore()
/** 超管或持「账号管理-保存」权限者可改平台设置 */
const canSave = computed(() => user.isSuperAdmin || user.hasPerm(PERM.ADMIN_SAVE))

const loading = ref(false)
const saving = ref(false)
const savedSnapshot = ref('')

/** 当前激活的分组（左侧子导航） */
const activeGroup = ref('basic')
const GROUPS = [
  { key: 'basic', name: '基础信息' },
  { key: 'trade', name: '交易与费率' },
  { key: 'fulfill', name: '履约与时效' },
  { key: 'compliance', name: '合规与公示' },
  { key: 'notify', name: '通知与集成' },
]

const form = reactive({
  platformName: '',
  appId: '',
  operatorSubject: '',
  icpNo: '',
  serviceFeePct: 5 as number | null,
  techFeeMode: 'order' as 'order' | 'paid',
  taxRatePct: 1.5 as number | null,
  damageWindowDays: 7 as number | null,
  autoConfirmDays: 7 as number | null,
  afterSaleDays: 15 as number | null,
  deliverHours: 48 as number | null,
  overtimeRemindHours: 24 as number | null,
  expressWhitelist: [] as string[],
  remoteProvinces: [] as string[],
  licensePublic: 1,
  foodQualRequired: 1,
  materialAutoDelete: 0,
  sensitiveMask: 1,
})

const EXPRESS_OPTIONS = ['中通', '圆通', '申通', '韵达', '极兔', '邮政', '顺丰', '京东']
const REMOTE_OPTIONS = ['新疆', '西藏', '青海', '内蒙古', '宁夏', '甘肃', '海南']

function fill(c: PlatformConfig): void {
  form.platformName = c.platformName
  form.appId = c.appId
  form.operatorSubject = c.operatorSubject
  form.icpNo = c.icpNo
  form.serviceFeePct = bp2pct(c.serviceFeeBp)
  form.techFeeMode = (c.techFeeMode === 'paid' ? 'paid' : 'order')
  form.taxRatePct = bp2pct(c.taxRateBp)
  form.damageWindowDays = c.damageWindowDays
  form.autoConfirmDays = c.autoConfirmDays
  form.afterSaleDays = c.afterSaleDays
  form.deliverHours = c.deliverHours
  form.overtimeRemindHours = c.overtimeRemindHours
  form.expressWhitelist = c.expressWhitelist ? c.expressWhitelist.split(',').filter(Boolean) : []
  form.remoteProvinces = c.remoteProvinces ? c.remoteProvinces.split(',').filter(Boolean) : []
  form.licensePublic = c.licensePublic
  form.foodQualRequired = c.foodQualRequired
  form.materialAutoDelete = c.materialAutoDelete
  form.sensitiveMask = c.sensitiveMask
  savedSnapshot.value = JSON.stringify(c)
}

async function load(): Promise<void> {
  loading.value = true
  try {
    await runLoad(async () => {
      const c = await platformConfigApi.get()
      fill(c)
    })
  } finally {
    loading.value = false
  }
}

/** 是否有未保存改动 */
const dirty = computed(() => {
  const current = JSON.stringify({
    platformName: form.platformName,
    appId: form.appId,
    operatorSubject: form.operatorSubject,
    icpNo: form.icpNo,
    serviceFeePct: form.serviceFeePct,
    techFeeMode: form.techFeeMode,
    taxRatePct: form.taxRatePct,
    damageWindowDays: form.damageWindowDays,
    autoConfirmDays: form.autoConfirmDays,
    afterSaleDays: form.afterSaleDays,
    deliverHours: form.deliverHours,
    overtimeRemindHours: form.overtimeRemindHours,
    expressWhitelist: form.expressWhitelist,
    remoteProvinces: form.remoteProvinces,
    licensePublic: form.licensePublic,
    foodQualRequired: form.foodQualRequired,
    materialAutoDelete: form.materialAutoDelete,
    sensitiveMask: form.sensitiveMask,
  })
  if (!savedSnapshot.value) return false
  const saved = JSON.parse(savedSnapshot.value) as PlatformConfig
  return current !== JSON.stringify({
    platformName: saved.platformName,
    appId: saved.appId,
    operatorSubject: saved.operatorSubject,
    icpNo: saved.icpNo,
    serviceFeePct: bp2pct(saved.serviceFeeBp),
    techFeeMode: saved.techFeeMode === 'paid' ? 'paid' : 'order',
    taxRatePct: bp2pct(saved.taxRateBp),
    damageWindowDays: saved.damageWindowDays,
    autoConfirmDays: saved.autoConfirmDays,
    afterSaleDays: saved.afterSaleDays,
    deliverHours: saved.deliverHours,
    overtimeRemindHours: saved.overtimeRemindHours,
    expressWhitelist: saved.expressWhitelist ? saved.expressWhitelist.split(',').filter(Boolean) : [],
    remoteProvinces: saved.remoteProvinces ? saved.remoteProvinces.split(',').filter(Boolean) : [],
    licensePublic: saved.licensePublic,
    foodQualRequired: saved.foodQualRequired,
    materialAutoDelete: saved.materialAutoDelete,
    sensitiveMask: saved.sensitiveMask,
  })
})

async function save(): Promise<void> {
  if (!dirty.value) {
    ElMessage.info('没有改动')
    return
  }
  try {
    await ElMessageBox.confirm(
      '保存后立即对全站生效，并写入操作日志。确认保存？',
      '保存平台设置',
      { confirmButtonText: '确认保存', cancelButtonText: '再看看', type: 'warning' },
    )
  } catch {
    return
  }
  saving.value = true
  try {
    const c = await platformConfigApi.save({
      platformName: form.platformName,
      appId: form.appId,
      operatorSubject: form.operatorSubject,
      icpNo: form.icpNo,
      serviceFeeBp: pct2bp(form.serviceFeePct) ?? 0,
      techFeeMode: form.techFeeMode,
      taxRateBp: pct2bp(form.taxRatePct) ?? 0,
      damageWindowDays: form.damageWindowDays ?? 0,
      autoConfirmDays: form.autoConfirmDays ?? 0,
      afterSaleDays: form.afterSaleDays ?? 0,
      deliverHours: form.deliverHours ?? 0,
      overtimeRemindHours: form.overtimeRemindHours ?? 0,
      expressWhitelist: form.expressWhitelist.join(','),
      remoteProvinces: form.remoteProvinces.join(','),
      licensePublic: form.licensePublic,
      foodQualRequired: form.foodQualRequired,
      materialAutoDelete: form.materialAutoDelete,
      sensitiveMask: form.sensitiveMask,
    })
    fill(c)
    ElMessage.success('已保存')
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">平台设置</div>
        <div class="ph-sub">全站级配置，保存后立即生效并写入操作日志</div>
      </div>
      <div class="ph-actions">
        <el-button v-if="canSave" type="primary" :loading="saving" :disabled="!dirty" @click="save">
          保存设置
        </el-button>
        <el-button :disabled="!dirty" @click="load">还原</el-button>
      </div>
    </div>

    <div class="settings-layout">
      <!-- 左侧分组导航 -->
      <aside class="group-nav">
        <button
          v-for="g in GROUPS"
          :key="g.key"
          class="group-item"
          :class="{ on: activeGroup === g.key }"
          @click="activeGroup = g.key"
        >
          {{ g.name }}
        </button>
      </aside>

      <div class="settings-body" v-loading="loading">
        <!-- 基础信息 -->
        <PanelCard v-show="activeGroup === 'basic'" title="基础信息">
          <el-form label-width="130px" label-position="left">
            <el-row :gutter="24">
              <el-col :span="12">
                <el-form-item label="平台名称">
                  <el-input v-model="form.platformName" placeholder="乡善集" />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="小程序 AppID">
                  <el-input v-model="form.appId" placeholder="wx..." />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="运营主体">
                  <el-input v-model="form.operatorSubject" placeholder="会泽县瓦窑农产品有限公司" />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="ICP 备案号">
                  <el-input v-model="form.icpNo" placeholder="滇 ICP 备 xxxxxxxx 号" />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="客服微信">
                  <div class="qr-box">
                    <div class="qr-placeholder">二维码</div>
                    <div class="qr-hint">小程序码图形，非实物照片</div>
                  </div>
                </el-form-item>
              </el-col>
            </el-row>
          </el-form>
          <div class="form-note">客服微信未配置时，用户端「关于我们」显示「待配置后补充」。</div>
        </PanelCard>

        <!-- 交易与费率 -->
        <PanelCard v-show="activeGroup === 'trade'" title="交易与费率">
          <el-form label-width="130px" label-position="left">
            <el-row :gutter="24">
              <el-col :span="12">
                <el-form-item label="平台服务费">
                  <el-input-number v-model="form.serviceFeePct" :min="0" :max="100" :precision="1" :controls="false" />
                  <span class="unit">%</span>
                  <span class="unit-note">全平台统一，商家不可改</span>
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="坏果包赔窗口">
                  <el-input-number v-model="form.damageWindowDays" :min="0" :max="365" :controls="false" />
                  <span class="unit">天</span>
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="技术服务费口径">
                  <el-radio-group v-model="form.techFeeMode">
                    <el-radio value="order">订单金额</el-radio>
                    <el-radio value="paid">实付金额</el-radio>
                  </el-radio-group>
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="自动确认收货">
                  <el-input-number v-model="form.autoConfirmDays" :min="0" :max="365" :controls="false" />
                  <span class="unit">天</span>
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="税率">
                  <el-input-number v-model="form.taxRatePct" :min="0" :max="100" :precision="2" :controls="false" />
                  <span class="unit">%</span>
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="售后申请窗口">
                  <el-input-number v-model="form.afterSaleDays" :min="0" :max="365" :controls="false" />
                  <span class="unit">天</span>
                </el-form-item>
              </el-col>
            </el-row>
          </el-form>
          <el-alert type="warning" :closable="false" show-icon>
            费率改动需先在各层级分账参数中生效，此处仅展示口径。
          </el-alert>
        </PanelCard>

        <!-- 履约与时效 -->
        <PanelCard v-show="activeGroup === 'fulfill'" title="履约与时效">
          <el-form label-width="130px" label-position="left">
            <el-row :gutter="24">
              <el-col :span="12">
                <el-form-item label="发货时效">
                  <el-input-number v-model="form.deliverHours" :min="1" :max="720" :controls="false" />
                  <span class="unit">小时</span>
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="超时提醒">
                  <el-input-number v-model="form.overtimeRemindHours" :min="1" :max="720" :controls="false" />
                  <span class="unit">小时</span>
                </el-form-item>
              </el-col>
            </el-row>
          </el-form>

          <el-form label-width="130px" label-position="left">
            <el-form-item label="快递公司白名单">
              <el-checkbox-group v-model="form.expressWhitelist">
                <el-checkbox v-for="e in EXPRESS_OPTIONS" :key="e" :value="e">{{ e }}</el-checkbox>
              </el-checkbox-group>
            </el-form-item>
            <el-form-item label="偏远地区">
              <el-checkbox-group v-model="form.remoteProvinces">
                <el-checkbox v-for="p in REMOTE_OPTIONS" :key="p" :value="p">{{ p }}</el-checkbox>
              </el-checkbox-group>
            </el-form-item>
          </el-form>
          <div class="form-note">农户身份默认快递发货，不提供同城配送参数。</div>
        </PanelCard>

        <!-- 合规与公示 -->
        <PanelCard v-show="activeGroup === 'compliance'" title="合规与公示">
          <div class="switch-list">
            <div class="switch-row">
              <div class="sw-label">
                <div class="sw-title">经营主体证照公示</div>
                <div class="sw-desc">《电子商务法》第十五条：应持续公示营业执照信息</div>
              </div>
              <el-switch v-model="form.licensePublic" :active-value="1" :inactive-value="0" />
            </div>
            <div class="switch-row">
              <div class="sw-label">
                <div class="sw-title">食品经营资质必传</div>
                <div class="sw-desc">加工食品类商品上架前须上传食品经营许可证或小作坊登记证</div>
              </div>
              <el-switch v-model="form.foodQualRequired" :active-value="1" :inactive-value="0" />
            </div>
            <div class="switch-row">
              <div class="sw-label">
                <div class="sw-title">认证材料 24 小时自动删除</div>
                <div class="sw-desc">不可关闭，法规要求：审核通过后 24 小时内删除或匿名化原始材料</div>
              </div>
              <!-- 法定要求，强制开启且不可关闭 -->
              <el-switch :model-value="1" disabled />
            </div>
            <div class="switch-row">
              <div class="sw-label">
                <div class="sw-title">敏感信息脱敏展示</div>
                <div class="sw-desc">手机号、身份证、信用代码等在列表与导出中脱敏</div>
              </div>
              <el-switch v-model="form.sensitiveMask" :active-value="1" :inactive-value="0" />
            </div>
          </div>
          <el-alert type="info" :closable="false" show-icon>
            《电子商务法》第十五条：电子商务经营者应当在其首页显著位置持续公示营业执照信息。
          </el-alert>
        </PanelCard>

        <!-- 通知与集成 -->
        <PanelCard v-show="activeGroup === 'notify'" title="通知与集成">
          <div class="empty-state">
            <div class="es-title">暂无可用集成项</div>
            <div class="es-desc">
              微信支付、物流查询、短信通知等集成的密钥与回调地址通过服务端环境变量配置，
              不在后台页面暴露，避免凭据落到浏览器。
            </div>
          </div>
        </PanelCard>

        <div class="settings-foot">
          所有设置变更写入操作日志，可追溯到操作人与时间。
          <span v-if="form.platformName" class="foot-update">最近更新：{{ savedSnapshot ? JSON.parse(savedSnapshot).updateTime || '—' : '—' }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.settings-layout {
  display: grid;
  grid-template-columns: 168px 1fr;
  gap: 16px;
  align-items: start;
}

.group-nav {
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius-lg);
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  position: sticky;
  top: 76px;
}

.group-item {
  text-align: left;
  padding: 9px 12px;
  border: none;
  background: transparent;
  border-radius: var(--radius-sm);
  font-size: var(--fs-sm);
  color: hsl(var(--muted-foreground));
  cursor: pointer;
  font-family: inherit;
  border-left: 2px solid transparent;

  &:hover { background: hsl(var(--muted) / 0.6); color: hsl(var(--foreground)); }

  &.on {
    background: var(--green-100);
    border-left-color: var(--green-700);
    color: var(--green-700);
    font-weight: 500;
  }
}

.settings-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.unit {
  margin-left: 8px;
  font-size: var(--fs-sm);
  color: hsl(var(--muted-foreground));
}

.unit-note {
  margin-left: 10px;
  font-size: var(--fs-xs);
  color: var(--ink-3);
}

.qr-box {
  display: flex;
  align-items: center;
  gap: 12px;
}

.qr-placeholder {
  width: 72px;
  height: 72px;
  border: 1px dashed hsl(var(--border));
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-xs);
  color: var(--ink-3);
}

.qr-hint {
  font-size: var(--fs-xs);
  color: var(--ink-3);
}

.form-note {
  margin-top: 12px;
  font-size: var(--fs-xs);
  color: var(--ink-3);
}

.switch-list {
  display: flex;
  flex-direction: column;
}

.switch-row {
  display: flex;
  align-items: center;
  gap: 24px;
  padding: 14px 0;
  border-bottom: 1px dashed hsl(var(--border));

  &:last-child { border-bottom: none; }
}

.sw-label { flex: 1; min-width: 0; }

.sw-title {
  font-size: var(--fs-sm);
  color: hsl(var(--foreground));
  font-weight: 500;
}

.sw-desc {
  margin-top: 3px;
  font-size: var(--fs-xs);
  color: var(--ink-3);
  line-height: 1.6;
}

.empty-state {
  padding: 28px 0;
  text-align: center;
}

.es-title {
  font-size: var(--fs-md);
  color: hsl(var(--foreground));
  margin-bottom: 8px;
}

.es-desc {
  font-size: var(--fs-sm);
  color: var(--ink-3);
  line-height: 1.7;
  max-width: 560px;
  margin: 0 auto;
}

.settings-foot {
  font-size: var(--fs-xs);
  color: var(--ink-3);
  padding: 4px 2px 12px;
}

.foot-update { margin-left: 12px; }
</style>
