<script setup lang="ts">
/**
 * 爱心值规则（设计稿 A44）
 *
 * 与「分账参数配置」的区别：
 *  - 分账页面向分账比例、技术服务费、结算周期；
 *  - 本页专门讲清「爱心值怎么来、怎么用」，面向运营与产品对齐口径。
 *
 * 数据复用 settle-config 的 L1（全平台）记录：爱心值字段都挂在 global 层，
 * 不另建表、不另造接口 —— 同一份配置两处入口，避免出现「两个地方改不同值」。
 */
import { onMounted, reactive, ref, computed } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { settlementConfigApi, type SettleConfigRecord } from '@/api/settlementConfig'
import { useUserStore } from '@/store/user'
import { PERM } from '@/config/constants'
import { bp2pct, pct2bp } from '@/utils/rate'
import PanelCard from '@/components/PanelCard.vue'
import { runLoad } from '@/utils/pageLoad'

const user = useUserStore()
/** 爱心值规则改动影响资金口径，仅持「修改配置」权限者可保存 */
const canSave = computed(() => user.hasPerm(PERM.FUND_SETTLEMENT_EDIT))

/** 当前生效的 L1 配置记录（仅用于判断是否有历史配置，不直接渲染） */
const loading = ref(false)
const saving = ref(false)

/** 表单：爱心值口径全在 L1 */
const form = reactive({
  loveRate: null as number | null,          // 1 元 = N 个爱心值
  exchangeEnabled: 1,                        // 换零钱开关
  exchangeMinFen: null as number | null,     // 起兑额（元）
  exchangeMaxFen: null as number | null,     // 单笔上限（元，0=不限）
  dailyStayLove: null as number | null,      // 每日暖心
  stayStreak7Love: null as number | null,    // 连签 7 天奖励
  donateEnabled: 1,                          // 捐赠开关
  donateMinLove: null as number | null,      // 捐赠下限（个）
  donatePlatformBp: null as number | null,   // 捐赠平台占比（%）
  loveDeductMaxBp: null as number | null,    // 抵扣上限（订单实付 %）
  /** L8 爱心值有效期（天，0=永久有效）与到期前提醒窗口（天） */
  loveExpireDays: null as number | null,
  loveExpireRemindDays: null as number | null,
})

/**
 * L1 现有的「无推荐人归属」：本页不编辑它，但保存时必须原样回填，
 * 否则服务端 validate() 会把缺省当「显式挂起」写回，覆盖 L1 原有归属（QA 阻塞级）。
 * null = 尚无 L1 配置记录，保存时跳过该字段。
 */
const l1NoReferrerOwner = ref<string | null>(null)

async function load(): Promise<void> {
  loading.value = true
  try {
    await runLoad(async () => {
      const res = await settlementConfigApi.list()
      // L1 全平台记录
      const l1 = (res.global as SettleConfigRecord) ?? null
      const c = l1?.config
      form.loveRate = c?.loveRate ?? null
      form.exchangeEnabled = c?.exchangeEnabled ?? 1
      form.exchangeMinFen = c?.exchangeMinFen == null ? null : Number(c.exchangeMinFen) / 100
      form.exchangeMaxFen = c?.exchangeMaxFen == null ? null : Number(c.exchangeMaxFen) / 100
      form.dailyStayLove = c?.dailyStayLove ?? null
      form.stayStreak7Love = c?.stayStreak7Love ?? null
      form.donateEnabled = c?.donateEnabled ?? 1
      form.donateMinLove = c?.donateMinLove ?? null
      form.donatePlatformBp = bp2pct(c?.donatePlatformBp)
      form.loveDeductMaxBp = bp2pct(c?.loveDeductMaxBp)
      form.loveExpireDays = c?.loveExpireDays ?? null
      form.loveExpireRemindDays = c?.loveExpireRemindDays ?? null
      /*
       * QA 阻塞级修复：本页此前不提交 noReferrerOwner，服务端 validate() 会把缺省
       * 当成「显式挂起（''）」写回 —— 在本页改一次汇率，L1 原有的归属
       * （platform/supplier）就被静默覆盖成挂起。必须在保存时原样回填。
       */
      l1NoReferrerOwner.value = c?.noReferrerOwner ?? null
    })
  } finally {
    loading.value = false
  }
}

/** 试算：按当前参数演示一笔订单产生多少爱心值 */
const demoAmount = ref(116)
const preview = computed(() => {
  const rate = Number(form.loveRate ?? 0)
  const base = Math.floor(demoAmount.value * rate)
  const daily = Number(form.dailyStayLove ?? 0)
  const streak = Number(form.stayStreak7Love ?? 0)
  const minLove = Number(form.donateMinLove ?? 0)
  const deductCap = Number(form.loveDeductMaxBp ?? 0) / 100
  return {
    base,
    daily,
    streak,
    // 公益时长按「每 10 元折 1 小时」的既有口径反推，仅作展示
    durationHours: Math.floor(demoAmount.value / 10),
    deductMax: Math.round(demoAmount.value * deductCap),
    canDonate: form.donateEnabled === 1 && base >= minLove,
  }
})

const paramsValid = computed(() => {
  const rate = Number(form.loveRate ?? 0)
  if (rate <= 0) return false
  const min = Number(form.exchangeMinFen ?? 0)
  const max = Number(form.exchangeMaxFen ?? 0)
  if (max > 0 && max < min) return false
  const expireDays = Number(form.loveExpireDays ?? 0)
  const remindDays = Number(form.loveExpireRemindDays ?? 0)
  if (expireDays < 0 || expireDays > 3650) return false
  if (expireDays > 0 && remindDays > expireDays) return false
  return true
})

async function save(): Promise<void> {
  if (!paramsValid.value) {
    ElMessage.warning('请检查参数：汇率需大于 0，单笔上限不能小于起兑额')
    return
  }
  /*
   * QA 严重项：改爱心值汇率是直接影响入账口径的写操作，此前点「保存」直接生效，
   * 没有二次确认（同类资金页的打款/发放都有确认，这里漏了）。
   */
  try {
    await ElMessageBox.confirm(
      '将写入新的全平台爱心值规则版本，仅对之后的订单生效（历史流水按当时汇率锁定）。',
      '保存爱心值规则',
      { confirmButtonText: '保存', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return // 用户取消
  }
  saving.value = true
  try {
    /*
     * 接口契约：字段平铺在 payload 上（不是嵌在 config 里），
     * 且空值会被后端忽略 —— 所以这里只提交有值的字段。
     * level=1 / scopeId='0' 表示全平台配置。
     */
    const payload: Record<string, unknown> = {
      level: 1,
      scopeId: '0',
    }
    const put = (k: string, v: unknown) => {
      if (v !== null && v !== undefined) payload[k] = v
    }
    put('loveRate', form.loveRate)
    put('exchangeEnabled', form.exchangeEnabled)
    put('exchangeMinFen', form.exchangeMinFen == null ? null : Math.round(Number(form.exchangeMinFen) * 100))
    put('exchangeMaxFen', form.exchangeMaxFen == null ? null : Math.round(Number(form.exchangeMaxFen) * 100))
    put('dailyStayLove', form.dailyStayLove)
    put('stayStreak7Love', form.stayStreak7Love)
    put('donateEnabled', form.donateEnabled)
    put('donateMinLove', form.donateMinLove)
    put('donatePlatformBp', pct2bp(form.donatePlatformBp))
    put('loveDeductMaxBp', pct2bp(form.loveDeductMaxBp))
    put('loveExpireDays', form.loveExpireDays)
    put('loveExpireRemindDays', form.loveExpireRemindDays)
    // QA 阻塞级修复：归属字段原样回填，避免被服务端当「挂起」覆盖
    if (l1NoReferrerOwner.value !== null) payload.noReferrerOwner = l1NoReferrerOwner.value

    await settlementConfigApi.save(payload)
    ElMessage.success('已保存为新版本，仅对之后的订单生效')
    await load()
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <!-- 标题行 -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">爱心值规则</div>
        <div class="ph-sub">规则改动只影响新产生的流水，历史流水按当时汇率锁定</div>
      </div>
      <div class="ph-actions">
        <el-button :disabled="!canSave" :loading="saving" type="primary" @click="save">
          保存为新版本
        </el-button>
        <el-button @click="load">还原</el-button>
      </div>
    </div>

    <el-alert type="info" :closable="false" show-icon>
      三桶账户口径：公益余额（可换零钱 / 可抵扣 / 可捐赠）· 公益积分（只用于公益捐赠）· 暖心值（只支持沁仪农户捐赠）
    </el-alert>

    <div class="two-col wide-left">
      <div>
        <!-- 三桶账户口径 -->
        <PanelCard title="三桶账户口径" subtitle="爱心值分三类，来源与用途各不相同">
          <el-table :data="[
            { name: '公益余额', source: '卖货回馈、推荐奖励、首单奖励', scope: '可换零钱、可抵扣、可捐赠' },
            { name: '公益积分', source: '公益服务兑换、平台发放', scope: '只用于公益捐赠' },
            { name: '暖心值', source: '每日签到、连签奖励', scope: '只支持沁仪农户捐赠' }
          ]" border size="small">
            <el-table-column prop="name" label="账户" width="120" />
            <el-table-column prop="source" label="可获得途径" min-width="200" />
            <el-table-column prop="scope" label="可用范围" min-width="200" />
          </el-table>
        </PanelCard>

        <!-- 获得规则 -->
        <PanelCard title="获得规则" subtitle="汇率与奖励系数">
          <div class="form-grid">
            <div class="form-row">
              <div class="fr-label">汇率</div>
              <div class="fr-control">
                <el-input-number v-model="form.loveRate" :min="0" :precision="0" :controls="false" />
                <span class="unit-hint">个 / ¥1</span>
              </div>
            </div>
            <div class="form-row">
              <div class="fr-label">每日暖心</div>
              <div class="fr-control">
                <el-input-number v-model="form.dailyStayLove" :min="0" :precision="0" :controls="false" />
                <span class="unit-hint">个</span>
              </div>
            </div>
            <div class="form-row">
              <div class="fr-label">连签 7 天奖励</div>
              <div class="fr-control">
                <el-input-number v-model="form.stayStreak7Love" :min="0" :precision="0" :controls="false" />
                <span class="unit-hint">个</span>
              </div>
            </div>
            <div class="form-row">
              <div class="fr-label">抵扣上限</div>
              <div class="fr-control">
                <!-- QA 严重项：比例字段此前 precision=0，12.5% 会被截成 13%；服务端 bp 精度是 0.01% -->
                <el-input-number v-model="form.loveDeductMaxBp" :min="0" :max="100" :precision="2" :controls="false" />
                <span class="unit-hint">% 订单实付</span>
              </div>
            </div>
          </div>
        </PanelCard>

        <!-- L8：爱心值有效期 -->
        <PanelCard title="爱心值有效期" subtitle="0 = 永久有效；只对之后新入账的可兑爱心值生效">
          <div class="form-grid">
            <div class="form-row">
              <div class="fr-label">有效期</div>
              <div class="fr-control">
                <el-input-number v-model="form.loveExpireDays" :min="0" :max="3650" :precision="0" :controls="false" />
                <span class="unit-hint">天（0 = 永久有效）</span>
              </div>
            </div>
            <div class="form-row">
              <div class="fr-label">到期前提醒</div>
              <div class="fr-control">
                <el-input-number v-model="form.loveExpireRemindDays" :min="0" :max="365" :precision="0" :controls="false" />
                <span class="unit-hint">天（0 = 不提醒）</span>
              </div>
            </div>
          </div>
          <el-alert type="warning" :closable="false" show-icon style="margin-top: 12px">
            到期按「先进先出」扣减剩余的可兑爱心值。改小或关闭有效期只影响之后新入账的流水；
            已入账的按入账当时的有效期到期。
          </el-alert>
        </PanelCard>

        <!-- 兑换与捐赠 -->
        <PanelCard title="兑换与捐赠" subtitle="关闭后 C 端入口显示「即将开放」">
          <div class="form-grid">
            <div class="form-row">
              <div class="fr-label">换零钱</div>
              <div class="fr-control">
                <el-switch v-model="form.exchangeEnabled" :active-value="1" :inactive-value="0" />
              </div>
            </div>
            <div class="form-row">
              <div class="fr-label">起兑额</div>
              <div class="fr-control">
                <el-input-number v-model="form.exchangeMinFen" :min="0" :precision="0" :controls="false" />
                <span class="unit-hint">元</span>
              </div>
            </div>
            <div class="form-row">
              <div class="fr-label">单笔上限</div>
              <div class="fr-control">
                <el-input-number v-model="form.exchangeMaxFen" :min="0" :precision="0" :controls="false" />
                <span class="unit-hint">元（0 = 不限）</span>
              </div>
            </div>
            <div class="form-row">
              <div class="fr-label">公益捐赠</div>
              <div class="fr-control">
                <el-switch v-model="form.donateEnabled" :active-value="1" :inactive-value="0" />
              </div>
            </div>
            <div class="form-row">
              <div class="fr-label">捐赠下限</div>
              <div class="fr-control">
                <el-input-number v-model="form.donateMinLove" :min="0" :precision="0" :controls="false" />
                <span class="unit-hint">个</span>
              </div>
            </div>
            <div class="form-row">
              <div class="fr-label">平台/商家分成</div>
              <div class="fr-control">
                <!-- QA 严重项：同上，比例精度改为 0.01% -->
                <el-input-number v-model="form.donatePlatformBp" :min="0" :max="100" :precision="2" :controls="false" />
                <span class="unit-hint">% / 商家占其余</span>
              </div>
            </div>
          </div>
        </PanelCard>
      </div>

      <!-- 右栏 -->
      <div>
        <PanelCard title="生效预览" :subtitle="`按当前参数演示一笔 ¥${demoAmount} 订单`">
          <div class="preview-list">
            <div class="pv-row">
              <span class="pv-label">实付</span>
              <span class="pv-value price"><i class="cny">¥</i>{{ demoAmount.toFixed(2) }}</span>
            </div>
            <div class="pv-row">
              <span class="pv-label">公益余额</span>
              <span class="pv-value pv-love">+{{ preview.base }} 个</span>
            </div>
            <div class="pv-row">
              <span class="pv-label">每日暖心</span>
              <span class="pv-value pv-love">+{{ preview.daily }} 个</span>
            </div>
            <div class="pv-row">
              <span class="pv-label">连签 7 天</span>
              <span class="pv-value pv-love">+{{ preview.streak }} 个</span>
            </div>
            <div class="pv-row">
              <span class="pv-label">公益时长</span>
              <span class="pv-value">{{ preview.durationHours }} 小时</span>
            </div>
            <div class="pv-row">
              <span class="pv-label">单笔最多抵扣</span>
              <span class="pv-value price"><i class="cny">¥</i>{{ preview.deductMax }}</span>
            </div>
          </div>
          <div class="pv-foot">
            解冻时机：确认收货后 T+3；退款整单收回
          </div>
        </PanelCard>

        <PanelCard>
          <el-alert
            :type="paramsValid ? 'success' : 'error'"
            :closable="false"
            show-icon
            :title="paramsValid ? '参数合计校验 ✓ 可保存' : '参数有误：汇率需 > 0，单笔上限不能小于起兑额'"
          />
        </PanelCard>

        <PanelCard>
          <el-alert type="warning" :closable="false" show-icon>
            关闭开关后，用户端对应入口显示「即将开放」
          </el-alert>
        </PanelCard>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 24px;
}

.form-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px dashed hsl(var(--border));
  min-width: 0;

  &:last-child { border-bottom: none; }
}

.fr-label {
  width: 92px;
  flex: none;
  font-size: var(--fs-sm);
  color: hsl(var(--muted-foreground));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fr-control {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.unit-hint {
  font-size: var(--fs-xs);
  color: var(--ink-3);
  white-space: nowrap;
}

.preview-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pv-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 8px;
  border-bottom: 1px dashed hsl(var(--border));

  &:last-child { border-bottom: none; }
}

.pv-label {
  font-size: var(--fs-sm);
  color: hsl(var(--muted-foreground));
}

.pv-value {
  font-size: var(--fs-md);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.pv-love {
  color: var(--amber-600);
  font-family: var(--font-serif);
}

.pv-foot {
  margin-top: 14px;
  font-size: var(--fs-xs);
  color: var(--ink-3);
}
</style>
