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
import { goodsApi } from '@/api/goods'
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
  { key: 'content', name: '内容运营' },
  { key: 'notify', name: '通知与集成' },
]

const form = reactive({
  platformName: '',
  appId: '',
  operatorSubject: '',
  icpNo: '',
  /*
   * 费率 / 税率 / 确认收货 / 售后窗口 / 食品资质这 5 项的真实口径在
   * settlement_configs（结算参数配置，支持三层覆盖），本页只读展示。
   * 仍保留在 form 里是因为要显示当前生效值快照，但不再随本页保存提交。
   */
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
  materialAutoDelete: 0,
  sensitiveMask: 1,
  /* 内容运营 */
  launchSloganTop: '',
  launchHeroTitle: '',
  launchHeroSide: '',
  launchNote1: '',
  launchNote2: '',
  launchNote3: '',
  launchGoText: '',
  launchFootTip: '',
  appSubtitle: '',
  certSlogan: '',
  certHeroSlogan: '',
  certCopyTpl: '',
  stayTipSuffix: '',
  splashCampaignUrl: '',
  splashCampaignEnabled: 0,
  /* 客服与主体公示 */
  servicePhone: '',
  serviceWechat: '',
  serviceQrUrl: '',
})

/** 内容运营字段（保存与脏检查共用一份，避免两处漏字段） */
const CONTENT_FIELDS = [
  'launchSloganTop', 'launchHeroTitle', 'launchHeroSide',
  'launchNote1', 'launchNote2', 'launchNote3',
  'launchGoText', 'launchFootTip', 'appSubtitle',
  'certSlogan', 'certHeroSlogan', 'certCopyTpl', 'stayTipSuffix',
  'splashCampaignUrl', 'splashCampaignEnabled',
  'servicePhone', 'serviceWechat', 'serviceQrUrl',
] as const

const EXPRESS_OPTIONS = ['中通', '圆通', '申通', '韵达', '极兔', '邮政', '顺丰', '京东']
const REMOTE_OPTIONS = ['新疆', '西藏', '青海', '内蒙古', '宁夏', '甘肃', '海南']

/* ---------------- 客服二维码上传 ---------------- */
const qrUploading = ref(false)

/** 上传前拦一道：只收 png/jpg 且 ≤2MB，避免把大图塞进 base64 撑爆请求体 */
function beforeQrUpload(file: File): boolean {
  const okType = ['image/png', 'image/jpeg'].includes(file.type)
  if (!okType) {
    ElMessage.error('只支持 PNG / JPG')
    return false
  }
  if (file.size > 2 * 1024 * 1024) {
    ElMessage.error('图片不能超过 2MB')
    return false
  }
  return true
}

/** 走统一图片上传接口（scene=qr 落独立目录），只把返回的 url 存进表单 */
async function uploadQr(opts: { file: File }): Promise<void> {
  qrUploading.value = true
  try {
    const base64 = await fileToBase64(opts.file)
    const ext = opts.file.type === 'image/png' ? 'png' : 'jpg'
    const res = await goodsApi.uploadImage({ data: base64, ext, scene: 'qr' })
    form.serviceQrUrl = res.url
    ElMessage.success('二维码已上传，记得保存设置')
  } catch {
    ElMessage.error('上传失败')
  } finally {
    qrUploading.value = false
  }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '')
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

function clearQr(): void {
  form.serviceQrUrl = ''
}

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
  form.materialAutoDelete = c.materialAutoDelete
  form.sensitiveMask = c.sensitiveMask
  CONTENT_FIELDS.forEach((k) => {
    ;(form as Record<string, unknown>)[k] = c[k] ?? (k === 'splashCampaignEnabled' ? 0 : '')
  })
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
  // 只比较本页真正可保存的字段。
  // 费率/税率/确认收货/售后窗口只读展示（真实口径在结算参数配置），
  // 若把它们算进脏检查，会出现「什么都没改但保存按钮常亮」。
  const current = JSON.stringify({
    platformName: form.platformName,
    appId: form.appId,
    operatorSubject: form.operatorSubject,
    icpNo: form.icpNo,
    damageWindowDays: form.damageWindowDays,
    deliverHours: form.deliverHours,
    overtimeRemindHours: form.overtimeRemindHours,
    expressWhitelist: form.expressWhitelist,
    remoteProvinces: form.remoteProvinces,
    licensePublic: form.licensePublic,
    materialAutoDelete: form.materialAutoDelete,
    sensitiveMask: form.sensitiveMask,
    ...CONTENT_FIELDS.reduce((acc, k) => {
      ;(acc as Record<string, unknown>)[k] = (form as Record<string, unknown>)[k]
      return acc
    }, {} as Record<string, unknown>),
  })
  if (!savedSnapshot.value) return false
  const saved = JSON.parse(savedSnapshot.value) as PlatformConfig
  return current !== JSON.stringify({
    platformName: saved.platformName,
    appId: saved.appId,
    operatorSubject: saved.operatorSubject,
    icpNo: saved.icpNo,
    damageWindowDays: saved.damageWindowDays,
    deliverHours: saved.deliverHours,
    overtimeRemindHours: saved.overtimeRemindHours,
    expressWhitelist: saved.expressWhitelist ? saved.expressWhitelist.split(',').filter(Boolean) : [],
    remoteProvinces: saved.remoteProvinces ? saved.remoteProvinces.split(',').filter(Boolean) : [],
    licensePublic: saved.licensePublic,
    materialAutoDelete: saved.materialAutoDelete,
    sensitiveMask: saved.sensitiveMask,
    ...CONTENT_FIELDS.reduce((acc, k) => {
      ;(acc as Record<string, unknown>)[k] = saved[k] ?? (k === 'splashCampaignEnabled' ? 0 : '')
      return acc
    }, {} as Record<string, unknown>),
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
      // 费率 / 税率 / 确认收货 / 售后窗口不从这里提交：
      // 真实口径在结算参数配置，这里提交也落不到判定点，只会造成假象。
      damageWindowDays: form.damageWindowDays ?? 0,
      deliverHours: form.deliverHours ?? 0,
      overtimeRemindHours: form.overtimeRemindHours ?? 0,
      expressWhitelist: form.expressWhitelist.join(','),
      remoteProvinces: form.remoteProvinces.join(','),
      licensePublic: form.licensePublic,
      materialAutoDelete: form.materialAutoDelete,
      sensitiveMask: form.sensitiveMask,
      ...CONTENT_FIELDS.reduce((acc, k) => {
        ;(acc as Record<string, unknown>)[k] = (form as Record<string, unknown>)[k]
        return acc
      }, {} as Record<string, unknown>),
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
                <el-form-item label="客服电话">
                  <el-input v-model="form.servicePhone" maxlength="24" placeholder="400-000-0000" />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="客服微信号">
                  <el-input v-model="form.serviceWechat" maxlength="64" placeholder="xiangshanji-service" />
                </el-form-item>
              </el-col>
              <el-col :span="24">
                <el-form-item label="客服二维码">
                  <div class="qr-box">
                    <div v-if="form.serviceQrUrl" class="qr-preview">
                      <img :src="form.serviceQrUrl" alt="客服二维码" />
                      <button class="qr-del" type="button" @click="clearQr">移除</button>
                    </div>
                    <el-upload
                      v-else
                      class="qr-upload"
                      :show-file-list="false"
                      accept="image/png,image/jpeg"
                      :before-upload="beforeQrUpload"
                      :http-request="uploadQr"
                    >
                      <div class="qr-placeholder">
                        <span v-if="qrUploading">上传中…</span>
                        <span v-else>点击上传二维码</span>
                      </div>
                    </el-upload>
                    <div class="qr-hint">
                      PNG/JPG，≤2MB。上传后用户端「关于我们 → 联系平台」可直接长按识别。
                    </div>
                  </div>
                </el-form-item>
              </el-col>
            </el-row>
          </el-form>
          <div class="form-note">
            运营主体与备案号会下发到小程序「关于我们」页脚；客服信息未填时该行不展示，不会出现「待配置后补充」这类占位文案。
          </div>
        </PanelCard>

        <!-- 交易与费率 -->
        <PanelCard v-show="activeGroup === 'trade'" title="交易与费率">
          <!--
            费率、税率、确认收货 / 售后窗口这些字段的权威来源是「结算参数配置」
            （settlement_configs 表，支持 L1 全局 / L2 商品 / L3 商家三层覆盖）。
            本页原先也放了同名输入框，但保存后没有任何代码消费它们 ——
            运营改了「落不到真实判定点」，比没有入口更坏。
            这里改为只读展示 + 跳转，保留可观测性但不产生假入口。
          -->
          <el-alert type="info" :closable="false" show-icon>
            费率、税率与订单时效由「结算参数配置」统一维护（支持全局 / 商品 / 商家三层覆盖），
            <router-link class="alert-link" to="/fund/settlement-config">前往结算参数配置 →</router-link>
          </el-alert>

          <el-descriptions class="readonly-view" :column="2" border size="small">
            <el-descriptions-item label="平台服务费">
              {{ form.serviceFeePct ?? '—' }}%
            </el-descriptions-item>
            <el-descriptions-item label="税率">
              {{ form.taxRatePct ?? '—' }}%
            </el-descriptions-item>
            <el-descriptions-item label="自动确认收货">
              {{ form.autoConfirmDays ?? '—' }} 天
            </el-descriptions-item>
            <el-descriptions-item label="售后申请窗口">
              {{ form.afterSaleDays ?? '—' }} 天
            </el-descriptions-item>
            <el-descriptions-item label="技术服务费口径" :span="2">
              {{ form.techFeeMode === 'paid' ? '实付金额' : '订单金额' }}
            </el-descriptions-item>
          </el-descriptions>
          <div class="form-note">
            以上为当前生效值快照，只读。修改请到「结算参数配置」，否则改动不会落到真实判定点。
          </div>
        </PanelCard>

        <!-- 履约与时效 -->
        <PanelCard v-show="activeGroup === 'fulfill'" title="履约与时效">
          <el-form label-width="130px" label-position="left">
            <el-form-item label="快递公司白名单">
              <el-checkbox-group v-model="form.expressWhitelist">
                <el-checkbox v-for="e in EXPRESS_OPTIONS" :key="e" :value="e">{{ e }}</el-checkbox>
              </el-checkbox-group>
              <div class="fld-tip">商家发货时只能选择这里勾选的快递公司；留空表示不限</div>
            </el-form-item>
            <el-form-item label="偏远地区">
              <el-checkbox-group v-model="form.remoteProvinces">
                <el-checkbox v-for="p in REMOTE_OPTIONS" :key="p" :value="p">{{ p }}</el-checkbox>
              </el-checkbox-group>
              <div class="fld-tip">这些省份不参与满额包邮，另加偏远附加费（在运费模板里按店配置金额）</div>
            </el-form-item>
          </el-form>

          <div class="content-sub">时效参数（已接入业务判定）</div>
          <el-alert type="info" :closable="false" show-icon style="margin-bottom: 12px">
            以下三项已接入真实判定：<strong>发货时效</strong>决定订单多久算超时、<strong>超时提醒</strong>
            决定提前几小时在工作台预警（超时/临近超时以本页为准，不再是写死的 24 小时）；
            <strong>坏果包赔窗口</strong>为售后申请的有效期口径。发货时效填 0 表示不设时限。
          </el-alert>
          <el-form label-width="130px" label-position="left">
            <el-row :gutter="24">
              <el-col :span="12">
                <el-form-item label="坏果包赔窗口">
                  <el-input-number v-model="form.damageWindowDays" :min="0" :max="365" :controls="false" />
                  <span class="unit">天</span>
                </el-form-item>
              </el-col>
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
          <div class="form-note">农户身份默认快递发货，不提供同城配送参数。</div>
        </PanelCard>

        <!-- 合规与公示 -->
        <PanelCard v-show="activeGroup === 'compliance'" title="合规与公示">
          <div class="switch-list">
            <div class="switch-row">
              <div class="sw-label">
                <div class="sw-title">经营主体证照公示</div>
                <div class="sw-desc">
                  《电子商务法》第十五条：应持续公示营业执照信息。
                  关闭后用户端与商家端不再展示证照内容；证照数据本身保留，随时可重新开启。
                </div>
              </div>
              <el-switch v-model="form.licensePublic" :active-value="1" :inactive-value="0" />
            </div>
            <div class="switch-row">
              <div class="sw-label">
                <div class="sw-title">加工食品上架开关</div>
                <div class="sw-desc">
                  关闭后禁止新建与上架加工食品类商品。真实口径在「结算参数配置」的 allowProcessedFood。
                </div>
              </div>
              <router-link class="switch-link" to="/fund/settlement-config">去配置 →</router-link>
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
                <div class="sw-desc">
                  开启后，运营端与本页各处的手机号、姓名、证照号一律脱敏。
                  关闭则全部显示明文，仅建议在内部排查时临时关闭。
                </div>
              </div>
              <el-switch v-model="form.sensitiveMask" :active-value="1" :inactive-value="0" />
            </div>
          </div>
          <el-alert type="info" :closable="false" show-icon>
            《电子商务法》第十五条：电子商务经营者应当在其首页显著位置持续公示营业执照信息。
          </el-alert>
        </PanelCard>

        <!-- 内容运营（设计稿 M29 启动页 / M47 证书 / M52 开屏活动位） -->
        <PanelCard v-show="activeGroup === 'content'" title="内容运营">
          <el-alert type="info" :closable="false" show-icon style="margin-bottom: 16px">
            这里的文案直接下发到小程序。保存后用户下次冷启动即生效，无需发版。
            改完请在小程序「启动页 / 捐赠证书」核对一次实际效果。
          </el-alert>

          <div class="content-sub">启动页（M29）</div>
          <el-form label-width="130px" label-position="left">
            <el-form-item label="左上纸胶带标语">
              <el-input
                v-model="form.launchSloganTop"
                type="textarea"
                :rows="2"
                maxlength="60"
                show-word-limit
                placeholder="两行文字，用换行分隔"
              />
              <div class="fld-tip">支持换行，两行最多 60 字</div>
            </el-form-item>
            <el-form-item label="竖排主张">
              <el-input v-model="form.launchHeroTitle" maxlength="20" show-word-limit placeholder="一起做公益" />
              <div class="fld-tip">竖排逐字展示，建议 4–6 字，最多 20 字</div>
            </el-form-item>
            <el-form-item label="右侧副句">
              <el-input v-model="form.launchHeroSide" maxlength="60" show-word-limit />
              <div class="fld-tip">竖排小字，建议 15–25 字</div>
            </el-form-item>
            <el-form-item label="三张便签">
              <div class="note-row">
                <el-input v-model="form.launchNote1" maxlength="20" placeholder="看|一个真实故事" />
                <el-input v-model="form.launchNote2" maxlength="20" placeholder="买|一份农户好物" />
                <el-input v-model="form.launchNote3" maxlength="20" placeholder="享|一次顺手转发" />
              </div>
              <div class="fld-tip">格式为「字|说明」，竖线前是一个大字，竖线后是小字说明</div>
            </el-form-item>
            <el-form-item label="入口按钮文案">
              <el-input v-model="form.launchGoText" maxlength="16" show-word-limit placeholder="推开集市门" />
            </el-form-item>
            <el-form-item label="底部提示">
              <el-input v-model="form.launchFootTip" maxlength="40" show-word-limit />
            </el-form-item>
          </el-form>

          <div class="content-sub">品牌与证书（M47）</div>
          <el-form label-width="130px" label-position="left">
            <el-form-item label="平台副标">
              <el-input v-model="form.appSubtitle" maxlength="40" show-word-limit placeholder="助残增收 · 产地直供 · 乡村振兴" />
              <div class="fld-tip">启动页品牌落款下方、关于我们页共用</div>
            </el-form-item>
            <el-form-item label="证书落款标语">
              <el-input v-model="form.certSlogan" maxlength="40" show-word-limit placeholder="助残公益 · 乡村振兴" />
              <div class="fld-tip">印在朱红圆章里的小字落款，已发出的证书也会随之更新</div>
            </el-form-item>
            <el-form-item label="证书封面大字">
              <el-input v-model="form.certHeroSlogan" maxlength="24" show-word-limit placeholder="善意让生活更有力" />
              <div class="fld-tip">压在证书封面照片上的手写风格大字，建议 6–10 字，最多 24 字</div>
            </el-form-item>
            <el-form-item label="证书寄语模板">
              <el-input
                v-model="form.certCopyTpl"
                type="textarea"
                :rows="3"
                maxlength="120"
                show-word-limit
              />
              <div class="fld-tip">
                占位符：<code>{name}</code> 受助对象 / <code>{action}</code> 捐赠动作 / <code>{seq}</code> 爱心伙伴序号。
                留 <code>{seq}</code> 时序号按模板位置插入，否则自动加在句首。
              </div>
            </el-form-item>
            <el-form-item label="每日暖心提示后缀">
              <el-input v-model="form.stayTipSuffix" maxlength="40" show-word-limit />
              <div class="fld-tip">首页「每日暖心 +N」横幅后面固定跟的说明，如「（仅可捐赠，不可换零钱）」</div>
            </el-form-item>
          </el-form>

          <div class="content-sub">开屏活动位（M52）</div>
          <el-form label-width="130px" label-position="left">
            <el-form-item label="启用活动位">
              <el-switch v-model="form.splashCampaignEnabled" :active-value="1" :inactive-value="0" />
              <div class="fld-tip">开启后启动页会展示活动海报层；关闭则直接进首页</div>
            </el-form-item>
            <el-form-item label="活动页路径">
              <el-input v-model="form.splashCampaignUrl" maxlength="512" placeholder="/pages/love-project-detail/index?projectId=1" />
              <div class="fld-tip">
                小程序内页面路径（可带参数），点击海报跳转。留空则活动位只展示不跳转。
              </div>
            </el-form-item>
          </el-form>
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

.qr-preview {
  position: relative;
  width: 72px;
  height: 72px;
  border-radius: var(--radius-md);
  overflow: hidden;
  border: 1px solid hsl(var(--border));
}

.qr-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.qr-del {
  position: absolute;
  inset: auto 0 0 0;
  height: 20px;
  border: 0;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 11px;
  cursor: pointer;
  line-height: 20px;
}

.qr-del:hover { background: rgba(0, 0, 0, 0.72); }

.qr-upload :deep(.el-upload) {
  display: block;
}

.qr-upload .qr-placeholder {
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
}

.qr-upload .qr-placeholder:hover {
  border-color: var(--green-700, #2f5c46);
  color: var(--green-700, #2f5c46);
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

/* 内容运营分组 */
.content-sub {
  font-size: var(--fs-sm);
  font-weight: 600;
  color: var(--ink-2);
  margin: 8px 0 12px;
  padding-left: 10px;
  border-left: 3px solid var(--green-700, #2f5c46);
  line-height: 1.2;
}

.fld-tip {
  font-size: var(--fs-xs);
  color: var(--ink-3);
  line-height: 1.6;
  margin-top: 4px;
}

.fld-tip code {
  background: rgba(47, 92, 70, 0.08);
  color: var(--green-700, #2f5c46);
  padding: 1px 4px;
  border-radius: 3px;
  font-size: 11px;
}

.note-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
  width: 100%;
}

/* 只读展示区：费率/时效等由结算参数配置维护的字段 */
.readonly-view {
  margin-top: 16px;
}

.alert-link {
  color: var(--green-700, #2f5c46);
  font-weight: 600;
  text-decoration: underline;
  margin-left: 4px;
}

.switch-link {
  color: var(--green-700, #2f5c46);
  font-size: var(--fs-sm);
  font-weight: 600;
  text-decoration: underline;
  white-space: nowrap;
}
</style>
