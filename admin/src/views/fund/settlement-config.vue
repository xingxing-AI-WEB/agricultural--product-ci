<script setup lang="ts">
/**
 * O-06 分账参数配置（改动文档 3.5，布局按「分账配置页原型」双栏）
 *
 * 布局 = 原型：顶部警示条 + 左列表单卡（生效范围 / 三方分成 / 佣金池 / 内部分配 /
 * 技术服务费与税金 / 结算与爱心值 / 无推荐人归属）+ 右栏试算面板（改前→改后）；
 * 底部追加文档要求的「变更记录 + 回滚」区。
 *
 * 铁律：
 * - 空 ≠ 0：留空 = 未设置继承上层，保存时空值不提交（compact），noReferrerOwner='' 例外；
 * - 比例界面按 % 展示，提交转万分比（pct2bp）；
 * - selfShare / referrer 输入联动补 100%，保存前先拦 40068；
 * - 佣金池 ≤ 40% 且 ≤ 爱心推广员科目（40069 前端先拦）；
 * - 保存 = 新版本，只增不删；回滚 = 把旧版本写成新版本。
 * - 金额一律服务端算：试算走 POST trial，前端不做本地金额换算。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { settlementConfigApi, type SettleConfigRecord, type TrialSide } from '@/api/settlementConfig'
import { CATEGORIES, NO_REFERRER_OWNER_LEGACY, NO_REFERRER_OWNERS, PERM, TECH_FEE_MODES } from '@/config/constants'
import { bp2pct, compact, pct2bp } from '@/utils/rate'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const saving = ref(false)

/* ---------------- 层级选择（内嵌第一张卡，不做层级手选器） ---------------- */

type Scope = { level: 1 | 2 | 3; scopeId: string; label: string }

const listData = ref<{
  global: SettleConfigRecord | null
  category: SettleConfigRecord[]
  sku: SettleConfigRecord[]
} | null>(null)

const scopeLevel = ref<'global' | 'category' | 'item'>('global')
const scopeCategoryKey = ref('')
const scopeSkuId = ref<number | ''>('')
const skuKeyword = ref('')
const skuOptions = ref<{ id: number; name: string }[]>([])

const currentScope = computed<Scope>(() => {
  if (scopeLevel.value === 'category' && scopeCategoryKey.value) {
    const c = CATEGORIES.find((x) => x.categoryKey === scopeCategoryKey.value)
    return { level: 2, scopeId: scopeCategoryKey.value, label: `品类 · ${c?.name ?? scopeCategoryKey.value}` }
  }
  if (scopeLevel.value === 'item' && scopeSkuId.value) {
    const g = skuOptions.value.find((x) => x.id === scopeSkuId.value)
    return { level: 3, scopeId: String(scopeSkuId.value), label: `单品 · ${g?.name ?? scopeSkuId.value}` }
  }
  return { level: 1, scopeId: '0', label: '全局默认' }
})

const currentRecord = computed<SettleConfigRecord | null>(() => {
  const d = listData.value
  if (!d) return null
  if (currentScope.value.level === 1) return d.global
  if (currentScope.value.level === 2) return d.category.find((c) => c.scopeId === currentScope.value.scopeId) ?? null
  return d.sku.find((c) => c.scopeId === currentScope.value.scopeId) ?? null
})

/* ---------------- 表单（未设置的显示空，不显示上层的值） ---------------- */

const form = reactive({
  supplierPct: null as number | null,
  platformPct: null as number | null,
  promoterPct: null as number | null,
  poolPct: null as number | null,
  selfSharePct: null as number | null,
  referrerPct: null as number | null,
  techFeeMode: '',
  taxPct: null as number | null,
  settleDays: null as number | null,
  loveRate: null as number | null,
  exchangeEnabled: 1,
  exchangeMinFen: null as number | null,
  exchangeMaxFen: null as number | null,
  noReferrerOwner: '',
  // 1105 会议：签到 / 捐赠 / 售后时效（仅 L1 可编辑）
  dailyStayLove: null as number | null,
  stayStreak7Love: null as number | null,
  donateEnabled: 1,
  donateMinLove: null as number | null,
  donatePlatformBp: null as number | null,
  autoConfirmDays: null as number | null,
  afterSaleDays: null as number | null,
  loveDeductMaxBp: null as number | null,
  allowProcessedFood: 0,
  boostDayYuan: null as number | null,
  boostWeekYuan: null as number | null,
  boostMonthYuan: null as number | null,
  // L8 爱心值有效期（天，0=永久有效）与到期前提醒窗口（天）
  loveExpireDays: null as number | null,
  loveExpireRemindDays: null as number | null,
})

function fillForm(rec: SettleConfigRecord | null): void {
  const c = rec?.config
  form.supplierPct = bp2pct(c?.supplierRateBp)
  form.platformPct = bp2pct(c?.platformRateBp)
  form.promoterPct = bp2pct(c?.promoterRateBp)
  form.poolPct = bp2pct(c?.commissionPoolRateBp)
  form.selfSharePct = bp2pct(c?.selfShareRateBp)
  form.referrerPct = bp2pct(c?.referrerRateBp)
  form.techFeeMode = c?.techFeeMode ?? ''
  form.taxPct = bp2pct(c?.taxRateBp)
  form.settleDays = c?.settleDays ?? null
  form.loveRate = c?.loveRate ?? null
  form.exchangeEnabled = c?.exchangeEnabled ?? 1
  form.exchangeMinFen = c?.exchangeMinFen ?? null
  form.exchangeMaxFen = c?.exchangeMaxFen ?? null
  form.noReferrerOwner = c?.noReferrerOwner ?? ''
  form.dailyStayLove = c?.dailyStayLove ?? null
  form.stayStreak7Love = c?.stayStreak7Love ?? null
  form.donateEnabled = c?.donateEnabled ?? 1
  form.donateMinLove = c?.donateMinLove ?? null
  form.donatePlatformBp = bp2pct(c?.donatePlatformBp)
  form.autoConfirmDays = c?.autoConfirmDays ?? null
  form.afterSaleDays = c?.afterSaleDays ?? null
  form.loveDeductMaxBp = bp2pct(c?.loveDeductMaxBp)
  form.allowProcessedFood = c?.allowProcessedFood ?? 0
  form.boostDayYuan = c?.boostDayFen == null ? null : Number(c.boostDayFen) / 100
  form.boostWeekYuan = c?.boostWeekFen == null ? null : Number(c.boostWeekFen) / 100
  form.boostMonthYuan = c?.boostMonthFen == null ? null : Number(c.boostMonthFen) / 100
  form.loveExpireDays = c?.loveExpireDays ?? null
  form.loveExpireRemindDays = c?.loveExpireRemindDays ?? null
}

/* ---------------- 实时校验提示 ---------------- */

const threeSum = computed(() => {
  const vals = [form.supplierPct, form.platformPct, form.promoterPct]
  if (vals.some((v) => v === null || v === undefined || v === ('' as unknown as number))) return null
  return vals.reduce((s: number, v) => s + Number(v), 0)
})
const threeState = computed(() => {
  const filled = [form.supplierPct, form.platformPct, form.promoterPct].filter(
    (v) => v !== null && v !== undefined && v !== ('' as unknown as number),
  ).length
  if (filled === 0) return 'empty'
  if (filled < 3) return 'partial'
  return Math.abs((threeSum.value ?? 0) - 100) < 0.005 ? 'ok' : 'bad'
})
const shareSum = computed(() => {
  if (form.selfSharePct === null || form.referrerPct === null) return null
  return Number(form.selfSharePct) + Number(form.referrerPct)
})
const shareState = computed(() => {
  if (form.selfSharePct === null && form.referrerPct === null) return 'empty'
  if (shareSum.value === null) return 'partial'
  return Math.abs(shareSum.value - 100) < 0.005 ? 'ok' : 'bad'
})
/** 推荐人比例为 0：直接推广员拿全部，邀请人没有收益，给运营一个业务警告 */
const referrerZero = computed(() => form.referrerPct !== null && Number(form.referrerPct) === 0)

/** 40069：佣金池是爱心推广员科目的子集，不能大于该科目 */
const poolOverPromoter = computed(
  () => form.poolPct !== null && form.promoterPct !== null && Number(form.poolPct) > Number(form.promoterPct),
)
const poolState = computed(() => {
  if (form.poolPct === null) return 'empty'
  if (Number(form.poolPct) > 40) return 'bad'
  return poolOverPromoter.value ? 'bad' : 'ok'
})

/**
 * selfShare / referrer 联动：改任意一个，另一个自动补成 100 − 值。
 *
 * 必须在 change（输入完成/失焦）时联动，不能在 input 每敲一个字符就联动：
 * 输入「80」时第一下是「8」，另一个会被补成 92；第二下 0 到达时模型还没更新，
 * 最终就看到 80 / 92 —— 2026-11-16 反馈的正是这个现象。
 */
function pctValue(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return Math.round(Math.min(100, Math.max(0, n)) * 100) / 100
}

function onSelfShareChange(value: number | null | undefined): void {
  const n = pctValue(value)
  if (n === null) return
  form.referrerPct = Math.round((100 - n) * 100) / 100
  scheduleTrial()
}

function onReferrerChange(value: number | null | undefined): void {
  const n = pctValue(value)
  if (n === null) return
  form.selfSharePct = Math.round((100 - n) * 100) / 100
  scheduleTrial()
}

/* ---------------- 保存 ---------------- */

function validateBeforeSave(): string | null {
  if (threeState.value === 'partial') return '三科目比例必须整层填写：要么全空，要么全填'
  if (threeState.value === 'bad') return `三科目合计必须为 100%，当前 ${(threeSum.value ?? 0).toFixed(2)}%`
  if (threeState.value === 'ok' && !form.techFeeMode) return '请选择技术服务费口径'
  if (form.poolPct !== null && Number(form.poolPct) > 40) return '佣金池比例不得超过 40%'
  if (poolOverPromoter.value) return '佣金池比例不得超过爱心推广员科目比例'
  if (shareState.value === 'bad') return '本人份额 + 推荐奖励比必须合计 100%'
  return null
}

async function onSave(): Promise<void> {
  const err = validateBeforeSave()
  if (err) {
    ElMessage.error(err)
    return
  }
  if (scopeLevel.value === 'category' && !scopeCategoryKey.value) {
    ElMessage.warning('请先选择要配置的品类')
    return
  }
  if (scopeLevel.value === 'item' && !scopeSkuId.value) {
    ElMessage.warning('请先选择要配置的单品规格')
    return
  }
  /*
   * QA 严重项：改分账比例是直接影响真金白银的写操作，此前点保存直接生效无确认
   *（同页的回滚反而有确认）。先确认再提交。
   */
  try {
    await ElMessageBox.confirm(
      `将写入新的${currentScope.value.level === 1 ? '全平台' : '当前层'}分账配置版本，对之后结算的订单生效；已成交订单按成交时点口径执行。`,
      '保存分账配置',
      { confirmButtonText: '保存', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return // 用户取消
  }
  saving.value = true
  try {
    const isGlobal = currentScope.value.level === 1;
    const payload: Record<string, unknown> = {
      level: currentScope.value.level,
      scopeId: currentScope.value.scopeId,
      ...compact({
        supplierRateBp: pct2bp(form.supplierPct),
        platformRateBp: pct2bp(form.platformPct),
        promoterRateBp: pct2bp(form.promoterPct),
        commissionPoolRateBp: pct2bp(form.poolPct),
        selfShareRateBp: pct2bp(form.selfSharePct),
        referrerRateBp: pct2bp(form.referrerPct),
        taxRateBp: pct2bp(form.taxPct),
        settleDays: form.settleDays,
        techFeeMode: form.techFeeMode, // '' 会被 compact 丢掉
        /*
         * 以下字段只对全局层生效。之前 L2/L3 也提交，且 fillForm 用 ??1/??0 填默认值，
         * 保存任意品类/单品都会把 L1 的开关覆盖掉；非 L1 一律不提交。
         */
        ...(isGlobal ? compact({
          loveRate: form.loveRate,
          exchangeEnabled: form.exchangeEnabled,
          exchangeMinFen: form.exchangeMinFen,
          exchangeMaxFen: form.exchangeMaxFen,
          dailyStayLove: form.dailyStayLove,
          stayStreak7Love: form.stayStreak7Love,
          donateEnabled: form.donateEnabled,
          donateMinLove: form.donateMinLove,
          donatePlatformBp: pct2bp(form.donatePlatformBp),
          autoConfirmDays: form.autoConfirmDays,
          afterSaleDays: form.afterSaleDays,
          loveDeductMaxBp: pct2bp(form.loveDeductMaxBp),
          allowProcessedFood: form.allowProcessedFood,
          boostDayFen: form.boostDayYuan === null ? null : Math.round(Number(form.boostDayYuan) * 100),
          boostWeekFen: form.boostWeekYuan === null ? null : Math.round(Number(form.boostWeekYuan) * 100),
          boostMonthFen: form.boostMonthYuan === null ? null : Math.round(Number(form.boostMonthYuan) * 100),
          loveExpireDays: form.loveExpireDays,
          loveExpireRemindDays: form.loveExpireRemindDays,
        }) : {}),
      }),
    }
    // noReferrerOwner 例外：'' 有意义（挂起），单独补回；同样只对全局层提交
    // 问题7：`charity`（归公益池）口径已下线，不允许再写入，避免产生脏数据
    if (form.noReferrerOwner === 'charity') {
      ElMessage.warning('「归公益池」口径已停用，请重新选择归属（归平台 / 归供货方 / 暂不决定）')
      return
    }
    if (isGlobal) payload.noReferrerOwner = form.noReferrerOwner
    await settlementConfigApi.save(payload)
    ElMessage.success('保存成功，新配置对之后的订单生效；已成交订单按成交时点口径执行，不受影响')
    await load()
  } finally {
    saving.value = false
  }
}

/* ---------------- 变更记录 / 回滚 ---------------- */

const history = ref<(SettleConfigRecord & { beforeConfig: Record<string, unknown> })[]>([])
const historyLoading = ref(false)

const CONFIG_FIELD_LABEL: Record<string, string> = {
  supplierRateBp: '供货方',
  platformRateBp: '平台',
  promoterRateBp: '爱心推广员科目',
  commissionPoolRateBp: '佣金池',
  selfShareRateBp: '本人份额',
  referrerRateBp: '推荐奖励',
  techFeeMode: '技术服务费',
  taxRateBp: '税金',
  settleDays: '结算周期',
  loveRate: '爱心值汇率',
  exchangeEnabled: '兑换开关',
  exchangeMinFen: '提现门槛',
  exchangeMaxFen: '单笔兑换上限',
  dailyStayLove: '每日暖心',
  stayStreak7Love: '连签奖励',
  donateEnabled: '捐赠开关',
  donateMinLove: '最小捐赠',
  donatePlatformBp: '捐赠平台分成',
  autoConfirmDays: '自动确认天数',
  afterSaleDays: '售后窗口',
  loveDeductMaxBp: '爱心值抵扣上限',
  allowProcessedFood: '加工食品开关',
  boostDayFen: '视频加热 1 天价',
  boostWeekFen: '视频加热 7 天价',
  boostMonthFen: '视频加热 30 天价',
  loveExpireDays: '爱心值有效期',
  loveExpireRemindDays: '到期前提醒',
  buyLoveRateBp: '买货赠送（已停发）',
  noReferrerOwner: '无推荐人归属',
}

/** 版本差异：只列有变化的字段（改前 → 改后） */
function diffOf(rec: SettleConfigRecord & { beforeConfig: Record<string, unknown> }): string[] {
  const out: string[] = []
  for (const [k, label] of Object.entries(CONFIG_FIELD_LABEL)) {
    const before = rec.beforeConfig?.[k]
    const after = (rec.config as unknown as Record<string, unknown>)[k]
    if (String(before ?? '') === String(after ?? '')) continue
    out.push(`${label} ${fmtVal(k, before)} → ${fmtVal(k, after)}`)
  }
  return out
}

function fmtVal(k: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '未设置'
  if (k.endsWith('Bp') && k !== 'techFeeMode') return `${bp2pct(Number(v))}%`
  if (k === 'techFeeMode') return v === 'inside' ? '含在平台内' : '单独收取'
  if (k === 'noReferrerOwner') {
    // 问题7：历史 `charity`（归公益池）口径已下线，回显时映射成人话，不能掉到 String(v) 显示 "charity"
    const key = String(v ?? '')
    if (NO_REFERRER_OWNER_LEGACY[key]) return NO_REFERRER_OWNER_LEGACY[key]
    return NO_REFERRER_OWNERS.find((o) => o.key === key)?.name ?? key
  }
  if (k === 'exchangeEnabled') return Number(v) === 1 ? '开' : '关'
  return String(v)
}

async function loadHistory(): Promise<void> {
  historyLoading.value = true
  try {
    const res = await settlementConfigApi.history(
      currentScope.value.level,
      currentScope.value.level === 1 ? undefined : currentScope.value.scopeId,
    )
    history.value = res.items
  } finally {
    historyLoading.value = false
  }
}

async function onRollback(rec: SettleConfigRecord): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `将版本 v${rec.version} 的配置写为一条新版本（历史记录保留不动），确定回滚？`,
      '回滚确认',
      { confirmButtonText: '回滚', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }
  await settlementConfigApi.rollback(rec.id)
  ElMessage.success('已按所选版本生成新配置，对之后的订单生效')
  await load()
}

/* ---------------- 试算面板（改前 → 改后，服务端计算） ---------------- */

const trialAmountYuan = ref<number | string>(100)
const trialing = ref(false)
const trialError = ref('')
const trial = ref<{ before: TrialSide; after: TrialSide } | null>(null)
const trialConfigured = computed(() => !!(
  trial.value &&
  trial.value.after.supplierFen !== null &&
  trial.value.after.platformFen !== null &&
  trial.value.after.promoterFen !== null
))

function money(fen: number | null): string {
  return fen === null ? '—' : '¥' + fen2yuan(fen)
}

/** 佣金池内部：本人份额 / 推荐奖励。池为 0 或比例缺失时给出可读占位。 */
function poolSplit(side: TrialSide): string {
  if (side.poolFen === null || side.poolFen === undefined) return '—'
  const selfBp = Number(side.selfShareRateBp)
  const refBp = Number(side.referrerRateBp)
  if (!Number.isFinite(selfBp) && !Number.isFinite(refBp)) return '—'
  const selfFen = Number.isFinite(selfBp) ? Math.round(side.poolFen * selfBp / 10000) : 0
  const refFen = Math.max(0, side.poolFen - selfFen)
  return `${money(selfFen)} / ${money(refFen)}`
}

let trialTimer: ReturnType<typeof setTimeout> | null = null
function scheduleTrial(): void {
  if (trialTimer) clearTimeout(trialTimer)
  trialTimer = setTimeout(runTrial, 400)
}
// 卸载时清理：避免组件销毁后定时器仍触发一次 runTrial 请求
onBeforeUnmount(() => {
  if (trialTimer) { clearTimeout(trialTimer); trialTimer = null }
})

async function runTrial(): Promise<void> {
  // ref 在 <script setup> 的普通 JS 中不会自动解包；取对象会导致 Number() = NaN。
  const yuan = Number(trialAmountYuan.value)
  trialError.value = ''
  if (!Number.isFinite(yuan) || yuan <= 0) {
    trial.value = null
    trialError.value = '请输入大于 0 的订单金额'
    return
  }
  trialing.value = true
  try {
    // 表单草稿直接当 draft 传（空值不传），改前/改后由服务端合并重算
    const draft = compact({
      supplierRateBp: pct2bp(form.supplierPct),
      platformRateBp: pct2bp(form.platformPct),
      promoterRateBp: pct2bp(form.promoterPct),
      commissionPoolRateBp: pct2bp(form.poolPct),
      selfShareRateBp: pct2bp(form.selfSharePct),
      referrerRateBp: pct2bp(form.referrerPct),
      techFeeMode: form.techFeeMode,
      taxRateBp: pct2bp(form.taxPct),
    }) as Record<string, unknown>
    const res = await settlementConfigApi.trial({
      amountFen: Math.round(yuan * 100),
      skuId: scopeLevel.value === 'item' && scopeSkuId.value ? Number(scopeSkuId.value) : undefined,
      categoryKey: scopeLevel.value === 'category' ? scopeCategoryKey.value : undefined,
      draft,
    })
    trial.value = { before: res.before, after: res.after }
  } catch (e) {
    trial.value = null
    trialError.value = (e as { message?: string })?.message || '试算失败，请检查配置或权限'
  } finally {
    trialing.value = false
  }
}

/* ---------------- 数据加载 ---------------- */

async function load(): Promise<void> {
  loading.value = true
  try {
    listData.value = await settlementConfigApi.list()
    fillForm(currentRecord.value)
    await loadHistory()
  } finally {
    loading.value = false
    // 列表失败也要让试算面板可用；面板会明确显示错误，不静默空白
    scheduleTrial()
  }
}

async function searchSku(): Promise<void> {
  /*
   * L3 的 scopeId 必须是 skuId，不是 goodsId。
   * 先按商品名搜商品，再逐商品取 SKU；最多取前 10 个商品，避免远程搜索一次打 20 个详情请求。
   */
  const { get } = await import('@/utils/request')
  const res = await get<{ list: { id: number; name: string }[] }>('/admin/goods/list', {
    name: skuKeyword.value,
    pageNum: 1,
    pageSize: 10,
  })
  const details = await Promise.all(
    (res.list || []).map((g) => settlementConfigApi.goods(g.id).catch(() => null)),
  )
  skuOptions.value = details.flatMap((d) =>
    d
      ? (d.skus || []).map((s) => ({ id: s.skuId, name: `${d.name} · ${s.spec}` }))
      : [],
  )
}

watch([scopeLevel, scopeCategoryKey, scopeSkuId], () => {
  fillForm(currentRecord.value)
  loadHistory()
  scheduleTrial()
})

onMounted(() => {
  runLoad(load)
  // 不等配置列表加载完：默认金额 100 元先把试算面板拉起来，列表失败也能看到错误/空值原因
  scheduleTrial()
  runLoad(searchSku)
})
</script>

<template>
  <div class="page" v-loading="loading">
    <!-- 页面标题独立成行（设计稿 A33，与 goods/index.vue 同一形态） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">分账参数配置</div>
        <div class="ph-sub">生效范围 L1 全局 / L2 品类 / L3 单品，就近生效；保存即生成新版本，历史只增不删，回滚 = 写新版本</div>
      </div>
    </div>

    <!-- 顶部警示条：比例未配置订单挂起 / 三项留空=继承上层 / 合计 100% 才能保存 -->
    <el-alert
      type="warning"
      :closable="false"
      show-icon
      title="比例未配置前，配置范围的所有订单将挂起（不计佣，爱心值抵扣上限也未生效）"
      description="三项留空即代表「未设置，继承上层」，填完且合计为 100% 才能保存生效。填错比不填更危险。"
    />

    <div class="main-grid">
      <!-- 左列：表单卡流 -->
      <div class="col-form">
        <!-- ① 生效范围 -->
        <PanelCard title="① 生效范围">
          <p class="hint">先选这版比例作用在哪个层级，再填下面的数字。层级由这里的选择决定，不做手选。</p>
          <div class="row">
            <div class="lbl">配置层级</div>
            <el-radio-group v-model="scopeLevel">
              <el-radio-button value="global">全局默认</el-radio-button>
              <el-radio-button value="category">按品类</el-radio-button>
              <el-radio-button value="item">按单品</el-radio-button>
            </el-radio-group>
            <el-tag size="small" effect="plain">{{ currentScope.label }}</el-tag>
          </div>
          <div v-if="scopeLevel === 'category'" class="row">
            <div class="lbl">选择品类</div>
            <el-select v-model="scopeCategoryKey" placeholder="— 请选择 —" style="width: 220px">
              <el-option v-for="c in CATEGORIES" :key="c.categoryKey" :label="c.name" :value="c.categoryKey" />
            </el-select>
          </div>
          <div v-if="scopeLevel === 'item'" class="row">
            <div class="lbl">选择单品</div>
            <el-select
              v-model="scopeSkuId"
              filterable
              remote
              clearable
              placeholder="输入商品名搜索"
              :remote-method="(q: string) => { skuKeyword = q; searchSku() }"
              style="width: 260px"
            >
              <el-option v-for="g in skuOptions" :key="g.id" :label="g.name" :value="g.id" />
            </el-select>
          </div>
          <div class="row">
            <div class="lbl">当前版本</div>
            <span v-if="currentRecord">
              v{{ currentRecord.version }} · {{ currentRecord.operatorName }} · {{ currentRecord.createTime }}
            </span>
            <span v-else class="text-dim">尚未配置（继承上层 / 默认值）</span>
          </div>
        </PanelCard>

        <!-- ② 三方分成 -->
        <PanelCard title="② 三方分成">
          <p class="hint">供货方 + 平台 + 爱心推广员科目，三者之和必须等于 100%。整层填写：要么全空（继承上层），要么全填。</p>
          <div class="row">
            <div class="lbl">供货方分成<small>残疾人 / 农户实际所得</small></div>
            <el-input-number v-model="form.supplierPct" :min="0" :max="100" :precision="2" :controls="false" placeholder="?" style="width: 120px" @input="scheduleTrial" />
            <span class="unit">%</span>
          </div>
          <div class="row">
            <div class="lbl">平台服务费<small>平台收益</small></div>
            <el-input-number v-model="form.platformPct" :min="0" :max="100" :precision="2" :controls="false" placeholder="?" style="width: 120px" @input="scheduleTrial" />
            <span class="unit">%</span>
          </div>
          <div class="row">
            <div class="lbl">爱心推广员科目<small>佣金池从这里切出</small></div>
            <el-input-number v-model="form.promoterPct" :min="0" :max="100" :precision="2" :controls="false" placeholder="?" style="width: 120px" @input="scheduleTrial" />
            <span class="unit">%</span>
            <span class="sum" :class="threeState">
              {{ threeState === 'empty' ? '合计 ?（未填 = 继承上层）' : threeState === 'partial' ? '只填了一部分' : `合计 ${threeSum?.toFixed(2)}%` }}
            </span>
          </div>
        </PanelCard>

        <!-- ③ 佣金池 -->
        <PanelCard title="③ 佣金池占比">
          <p class="hint">佣金池从「爱心推广员科目」里切出，不是另外加钱。<b>必须 ≤ 爱心推广员科目比例</b>（佣金池是推广员科目的一部分，超了会被拦截）。</p>
          <div class="row">
            <div class="lbl">佣金池占比<small>上限 40%</small></div>
            <el-input-number v-model="form.poolPct" :min="0" :max="40" :precision="2" :controls="false" placeholder="?" style="width: 120px" @input="scheduleTrial" />
            <span class="unit">%</span>
            <span class="sum" :class="poolState">
              {{ poolState === 'empty' ? '未设置' : poolOverPromoter ? `超过爱心推广员科目 ${form.promoterPct}%` : `占爱心推广员科目 ${form.promoterPct !== null && form.poolPct !== null && Number(form.promoterPct) > 0 ? ((Number(form.poolPct) / Number(form.promoterPct)) * 100).toFixed(1) : '—'}%` }}
            </span>
          </div>
        </PanelCard>

        <!-- ④ 佣金池内部分配 -->
        <PanelCard title="④ 佣金池内部分配">
          <p class="hint">仅决定佣金池在两个人之间怎么拆。输入完成后另一个自动补齐，合计必须 100%。只做一层：直接邀请人拿推荐奖励，剩下归出单人（直接推广员）。</p>
          <div class="row">
            <div class="lbl">出单人（直接推广员 / 分享人）</div>
            <el-input-number v-model="form.selfSharePct" :min="0" :max="100" :precision="2" :controls="false" placeholder="?" style="width: 120px" @change="onSelfShareChange" @input="scheduleTrial()" />
            <span class="unit">%</span>
          </div>
          <div class="row">
            <div class="lbl">推荐人（直接邀请人）</div>
            <el-input-number v-model="form.referrerPct" :min="0" :max="100" :precision="2" :controls="false" placeholder="?" style="width: 120px" @change="onReferrerChange" @input="scheduleTrial()" />
            <span class="unit">%</span>
            <span class="sum" :class="shareState">
              {{ shareState === 'empty' ? '未设置（默认 80 / 20）' : shareState === 'partial' ? '填一个会自动补齐另一个' : `合计 ${shareSum?.toFixed(2)}%` }}
            </span>
          </div>
          <el-alert
            v-if="referrerZero"
            type="warning"
            :closable="false"
            show-icon
            class="referrer-zero"
            title="当前推荐人为 0%，A 分享给 B，B 购买后 A 无收益"
            description="如果业务需要「分享赚奖励」，请把推荐人比例调到大于 0；只有直接邀请人参与分配，再往上的人不参与。"
          />
          <div class="locked"><span class="dot" />佣金层级已锁定为 <b>最多 1 层</b>：推荐人之上再无人参与分配，界面不提供二级及以上选项。</div>
        </PanelCard>

        <!-- ⑤ 技术服务费与税金 -->
        <PanelCard title="⑤ 技术服务费与税金">
          <p class="hint">两项不参与 100% 的比例切分。技术服务费只需选一种收取方式（三科目填满时必选）；税金留空 = 继承上层，填 0 = 本层不收税。</p>
          <div class="row">
            <div class="lbl">技术服务费口径</div>
            <el-radio-group v-model="form.techFeeMode">
              <el-radio v-for="m in TECH_FEE_MODES" :key="m.key" :value="m.key">{{ m.name }}</el-radio>
            </el-radio-group>
          </div>
          <div class="row">
            <div class="lbl">税金税率<small>空 = 继承上层；0 = 本层不收税</small></div>
            <el-input-number v-model="form.taxPct" :min="0" :max="100" :precision="2" :controls="false" placeholder="?" style="width: 120px" />
            <span class="unit">%</span>
          </div>
        </PanelCard>

        <!-- ⑥ 结算与爱心值 -->
        <PanelCard title="⑥ 结算与爱心值">
          <div class="row">
            <div class="lbl">结算周期 T + N<small>确认收货后 N 天</small></div>
            <el-input-number v-model="form.settleDays" :min="0" :max="365" :controls="false" placeholder="?" style="width: 120px" />
            <span class="unit">天</span>
          </div>
          <div v-if="currentScope.level === 1" class="row">
            <div class="lbl">爱心值汇率<small>1 元 = N 爱心值</small></div>
            <el-input-number v-model="form.loveRate" :min="0" :max="1000" :precision="0" :controls="false" placeholder="?" style="width: 120px" />
            <span class="unit">个</span>
          </div>
          <div v-if="currentScope.level === 1" class="row">
            <div class="lbl">爱心值兑换开关</div>
            <el-switch v-model="form.exchangeEnabled" :active-value="1" :inactive-value="0" />
            <span class="unit">{{ form.exchangeEnabled === 1 ? 'C 端可兑换零钱' : 'C 端显示「即将开放」' }}</span>
          </div>
          <div v-if="currentScope.level === 1" class="row">
            <div class="lbl">提现门槛<small>换零钱最低金额；后台可改</small></div>
            <el-input-number v-model="form.exchangeMinFen" :min="0" :max="20000000" :precision="0" :controls="false" placeholder="?" style="width: 120px" />
            <span class="unit">分</span>
          </div>
          <template v-if="currentScope.level === 1">
            <div class="row">
              <div class="lbl">单笔兑换上限<small>0 = 不限</small></div>
              <el-input-number v-model="form.exchangeMaxFen" :min="0" :max="20000000" :precision="0" :controls="false" placeholder="?" style="width: 120px" />
              <span class="unit">分</span>
            </div>
            <div class="row">
              <div class="lbl">每日暖心<small>每天首次打开故事流</small></div>
              <el-input-number v-model="form.dailyStayLove" :min="0" :max="1000" :precision="0" :controls="false" placeholder="?" style="width: 120px" />
              <span class="unit">爱心值</span>
            </div>
            <div class="row">
              <div class="lbl">连签 7 天奖励<small>每 7 天最多一次</small></div>
              <el-input-number v-model="form.stayStreak7Love" :min="0" :max="10000" :precision="0" :controls="false" placeholder="?" style="width: 120px" />
              <span class="unit">爱心值</span>
            </div>
            <div class="row">
              <div class="lbl">爱心捐赠开关</div>
              <el-switch v-model="form.donateEnabled" :active-value="1" :inactive-value="0" />
              <span class="unit">{{ form.donateEnabled === 1 ? 'C 端可捐赠' : 'C 端显示「即将开放」' }}</span>
            </div>
            <div class="row">
              <div class="lbl">最小捐赠个数</div>
              <el-input-number v-model="form.donateMinLove" :min="0" :max="100000" :precision="0" :controls="false" placeholder="?" style="width: 120px" />
              <span class="unit">爱心值</span>
            </div>
            <div class="row">
              <div class="lbl">捐赠平台分成</div>
              <el-input-number v-model="form.donatePlatformBp" :min="0" :max="100" :precision="2" :controls="false" placeholder="?" style="width: 120px" />
              <span class="unit">%</span>
            </div>
            <div class="row">
              <div class="lbl">自动确认收货<small>发货后 N 天未确认</small></div>
              <el-input-number v-model="form.autoConfirmDays" :min="0" :max="365" :precision="0" :controls="false" placeholder="?" style="width: 120px" />
              <span class="unit">天</span>
            </div>
            <div class="row">
              <div class="lbl">售后窗口<small>确认收货后 N 天</small></div>
              <el-input-number v-model="form.afterSaleDays" :min="0" :max="365" :precision="0" :controls="false" placeholder="?" style="width: 120px" />
              <span class="unit">天</span>
            </div>
            <div class="row">
              <div class="lbl">爱心值抵扣上限<small>单笔货款百分比；仅推广员/商家购买他人商品可用</small></div>
              <el-input-number v-model="form.loveDeductMaxBp" :min="0" :max="100" :precision="2" :controls="false" placeholder="?" style="width: 120px" />
              <span class="unit">%</span>
            </div>
            <div class="row">
              <div class="lbl">加工食品开关<small>前期先做工艺品/生鲜</small></div>
              <el-switch v-model="form.allowProcessedFood" :active-value="1" :inactive-value="0" />
              <span class="unit">{{ form.allowProcessedFood === 1 ? '允许上架加工食品（需资质）' : '隐藏加工食品选项' }}</span>
            </div>
            <div class="row">
              <div class="lbl">视频加热 1 天价<small>爱心值按当前汇率折算</small></div>
              <el-input-number v-model="form.boostDayYuan" :min="0" :precision="2" :controls="false" placeholder="19.90" style="width: 120px" />
              <span class="unit">元</span>
            </div>
            <div class="row">
              <div class="lbl">视频加热 7 天价<small>生效期内全部视频权重 ×3</small></div>
              <el-input-number v-model="form.boostWeekYuan" :min="0" :precision="2" :controls="false" placeholder="99.00" style="width: 120px" />
              <span class="unit">元</span>
            </div>
            <div class="row">
              <div class="lbl">视频加热 30 天价<small>同一商家订单不可重叠</small></div>
              <el-input-number v-model="form.boostMonthYuan" :min="0" :precision="2" :controls="false" placeholder="299.00" style="width: 120px" />
              <span class="unit">元</span>
            </div>
            <div class="row">
              <div class="lbl">爱心值有效期<small>0 = 永久有效；只对之后新入账的可兑爱心值生效</small></div>
              <el-input-number v-model="form.loveExpireDays" :min="0" :max="3650" :precision="0" :controls="false" placeholder="0" style="width: 120px" />
              <span class="unit">天</span>
            </div>
            <div class="row">
              <div class="lbl">到期前提醒<small>0 = 不提醒；不能超过有效期</small></div>
              <el-input-number v-model="form.loveExpireRemindDays" :min="0" :max="365" :precision="0" :controls="false" placeholder="7" style="width: 120px" />
              <span class="unit">天</span>
            </div>
          </template>
        </PanelCard>

        <!-- ⑦ 无推荐人归属 -->
        <PanelCard v-if="currentScope.level === 1" title="⑦ 无推荐人归属">
          <div class="row">
            <div class="lbl">无推荐人时佣金归属</div>
            <el-select v-model="form.noReferrerOwner" style="width: 220px">
              <el-option v-for="o in NO_REFERRER_OWNERS" :key="o.key" :label="o.name" :value="o.key" />
              <!--
                问题7：历史配置存过 `charity`（归公益池，口径已停用）。
                不给它一个禁用选项的话，el-select 会显示空白值，用户一保存就被静默改成别的归属。
                这里把它显示成禁用项 + 说明，让用户知道要主动改成归平台/归供货方。
              -->
              <el-option
                v-if="form.noReferrerOwner === 'charity'"
                label="归平台（公益池已停用，请重新选择）"
                value="charity"
                disabled
              />
            </el-select>
          </div>
          <el-alert
            type="info" :closable="false" show-icon style="margin-top: 12px"
            title="买货赠送已于 2026-11-02 停发：不再按实付货款返爱心值，避免「买→返→换零钱」套利。"
          />
        </PanelCard>

        <div class="foot">
          <el-button v-perm="PERM.FUND_SETTLEMENT_EDIT" type="primary" :loading="saving" @click="onSave">保存为新版本</el-button>
          <span class="tag">三项比例未填齐或合计不为 100% 时不可保存；已成交订单不受影响</span>
        </div>

        <!-- 变更记录 -->
        <PanelCard title="变更记录（只增不删，回滚 = 写新版本）" class="mt">
          <el-table v-loading="historyLoading" :data="history" size="small" empty-text="当前层级暂无历史版本" style="width: 100%">
            <el-table-column label="版本" width="70">
              <template #default="{ row }"><b>v{{ row.version }}</b></template>
            </el-table-column>
            <el-table-column label="操作人" min-width="110" prop="operatorName" />
            <el-table-column label="时间" min-width="150" prop="createTime" />
            <el-table-column label="变更内容" min-width="320">
              <template #default="{ row }">
                <template v-if="diffOf(row).length">
                  <div v-for="(d, i) in diffOf(row)" :key="i" class="diff-line">{{ d }}</div>
                </template>
                <span v-else class="text-dim">首次配置</span>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="90" fixed="right">
              <template #default="{ row }">
                <el-button v-perm="PERM.FUND_SETTLEMENT_EDIT" link type="primary" @click="onRollback(row)">回滚到此版</el-button>
              </template>
            </el-table-column>
          </el-table>
        </PanelCard>
      </div>

      <!-- 右栏：试算面板（sticky） -->
      <div class="col-calc">
        <PanelCard title="试算面板" :body-class="'trial-body'">
          <div class="amt">
            <span class="lbl-inline">订单金额</span>
            <el-input-number v-model="trialAmountYuan" :min="0.01" :precision="2" :controls="false" style="width: 110px" @change="scheduleTrial" @input="scheduleTrial" @keyup.enter="runTrial" />
            <span class="unit">元</span>
            <el-button size="small" :loading="trialing" @click="runTrial">试算</el-button>
            <i v-if="trialing" class="trial-loading">计算中…</i>
          </div>

          <el-alert v-if="trialError" :title="trialError" type="error" :closable="false" show-icon class="trial-error" />
          <el-alert
            v-if="trial && !trialConfigured"
            title="当前层级三科目未配置，试算无法拆分到账金额；请先在左侧填写并保存供货方 / 平台 / 推广员比例"
            type="warning"
            :closable="false"
            show-icon
            class="trial-error"
          />
          <template v-if="trial && trialConfigured">
            <div class="trial-head">
              <span />
              <span>改前</span><span>改后</span>
            </div>
            <div class="line">
              <span class="name">供货方所得</span>
              <span class="val price" :class="{ none: trial.before.supplierFen === null }">{{ money(trial.before.supplierFen) }}</span>
              <span class="val after price" :class="{ changed: trial.after.supplierFen !== trial.before.supplierFen, none: trial.after.supplierFen === null }">{{ money(trial.after.supplierFen) }}</span>
            </div>
            <div class="line">
              <span class="name">平台服务费</span>
              <span class="val price" :class="{ none: trial.before.platformFen === null }">{{ money(trial.before.platformFen) }}</span>
              <span class="val after price" :class="{ changed: trial.after.platformFen !== trial.before.platformFen, none: trial.after.platformFen === null }">{{ money(trial.after.platformFen) }}</span>
            </div>
            <div class="line">
              <span class="name">爱心推广员科目<small class="sub">（佣金池来源）</small></span>
              <span class="val price" :class="{ none: trial.before.promoterFen === null }">{{ money(trial.before.promoterFen) }}</span>
              <span class="val after price" :class="{ changed: trial.after.promoterFen !== trial.before.promoterFen, none: trial.after.promoterFen === null }">{{ money(trial.after.promoterFen) }}</span>
            </div>
            <div class="line">
              <span class="name">佣金池<small class="sub">（本人 / 推荐人）</small></span>
              <span class="val price" :class="{ none: trial.before.poolFen === null }">{{ money(trial.before.poolFen) }}</span>
              <span class="val after price" :class="{ changed: trial.after.poolFen !== trial.before.poolFen, none: trial.after.poolFen === null }">{{ money(trial.after.poolFen) }}</span>
            </div>
            <div class="line line-sub">
              <span class="name">其中：本人 / 推荐人</span>
              <span class="val price" :class="{ none: poolSplit(trial.before) === '—' }">{{ poolSplit(trial.before) }}</span>
              <span class="val after price" :class="{ none: poolSplit(trial.after) === '—' }">{{ poolSplit(trial.after) }}</span>
            </div>
            <div class="check" :class="threeState === 'bad' || shareState === 'bad' || poolState === 'bad' ? 'bad' : 'ok'">
              {{ threeState === 'bad' ? `✗ 三科目合计 ${threeSum?.toFixed(2)}% ≠ 100%` :
                 shareState === 'bad' ? '✗ 佣金池内部两项合计需等于 100%' :
                 poolState === 'bad' ? (Number(form.poolPct) > 40 ? '✗ 佣金池不得超过 40%' : '✗ 佣金池超过爱心推广员科目') :
                 '✓ 校验通过，可保存（金额由平台按生效规则计算）' }}
            </div>
            <p class="note">试算仅用于确认影响面；实际记账以订单成交当时生效的规则为准，后续改配置不影响已成交订单。</p>
          </template>
          <el-empty
            v-else
            :description="trial ? '当前层级三科目未配置，补齐比例后即可试算到账' : '输入金额后显示试算'"
            :image-size="60"
          />
        </PanelCard>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.main-grid {
  display: flex;
  gap: 16px;
  align-items: flex-start;
  flex-wrap: wrap;
}

.col-form {
  flex: 1 1 560px;
  min-width: 340px;
}

.col-calc {
  flex: 1 1 320px;
  min-width: 300px;
  position: sticky;
  top: 16px;
}

.hint {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--ink-3);
}

.row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 10px 0;

  .lbl {
    width: 180px;
    flex: none;
    font-size: 13px;

    small {
      display: block;
      color: var(--ink-3);
      font-size: 11px;
    }
  }
}

.unit {
  color: var(--ink-3);
  font-size: 13px;
}

.sum {
  margin-left: auto;
  padding: 4px 10px;
  border-radius: 8px;
  font-size: 12px;
  background: var(--green-100);
  color: var(--green-700);

  &.ok {
    background: var(--green-100);
    color: var(--green-700);
  }

  &.bad,
  &.partial {
    background: var(--red-100);
    color: var(--red);
  }
}

.referrer-zero {
  margin-top: 10px;
}

.locked {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
  padding: 10px 12px;
  background: var(--green-100);
  border: 1px dashed var(--green-300);
  border-radius: 8px;
  color: var(--green-700);
  font-size: 12px;

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--green-700);
    flex: none;
  }
}

.foot {
  display: flex;
  gap: 12px;
  align-items: center;
  margin: 16px 0;

  .tag {
    font-size: 12px;
    color: var(--ink-3);
  }
}

.mt {
  margin-top: 4px;
}

.diff-line {
  font-size: 12px;
  line-height: 1.8;
  font-variant-numeric: tabular-nums;
}

.amt {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;

  .lbl-inline {
    font-size: 13px;
  }
}

.trial-loading {
  font-size: 12px;
  color: var(--ink-3);
  font-style: normal;
}

.trial-error {
  margin-bottom: 12px;
}

.trial-head {
  display: grid;
  grid-template-columns: 1fr 84px 84px;
  font-size: 11px;
  color: var(--ink-3);
  padding-bottom: 4px;

  span:not(:first-child) {
    text-align: right;
  }
}

.line {
  display: flex;
  align-items: center;
  padding: 8px 0;
  border-bottom: 1px dashed var(--line);
  font-size: 12px;

  .name {
    flex: 1;

    .sub {
      display: block;
      color: var(--ink-3);
      font-size: 10px;
    }
  }

  .val {
    width: 84px;
    text-align: right;
    font-variant-numeric: tabular-nums;
    font-weight: 600;

    /* 金额：serif + amber（.price）；未配置时灰字占位 */
    &.none {
      color: var(--ink-3);
      font-family: var(--font-sans);
    }

    &.after.changed {
      color: var(--amber-700);
    }
  }
}

.line.line-sub {
  font-size: 11px;
  color: var(--ink-3);

  .val {
    width: 100px;
    font-weight: 500;
    white-space: nowrap;
  }
}

.check {
  margin-top: 12px;
  padding: 10px;
  border-radius: 8px;
  font-size: 12px;
  text-align: center;

  &.ok {
    background: var(--green-100);
    color: var(--green-700);
  }

  &.bad {
    background: var(--red-100);
    color: var(--red);
  }
}

.note {
  margin: 10px 0 0;
  font-size: 11px;
  color: var(--ink-3);
}

.text-dim {
  color: var(--ink-3);
}
</style>
