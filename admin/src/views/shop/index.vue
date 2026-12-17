<script setup lang="ts">
/**
 * v0.4 D7 · 店铺管理（商家管理）
 *
 * 与后端 server/src/routes/admin/shop.js 一一对应：
 *   - 列表（status / shopType / city / keyword / noCoord 筛选）
 *   - 详情抽屉（含商品 / 近期订单）
 *   - 新建 / 编辑（含费率合计校验）
 *   - 入驻审核（通过 / 驳回，驳回必填原因）
 *   - 启停店铺（1 营业 ↔ 3 停业）
 *   - 批量刷新坐标缺失店铺的 geo_hash
 *
 * 业务规则：
 *   - 平台费率 ≤ 10%（1000bp），超限由服务端 42301 拦截
 *     推广员科目按结算配置从供应商分账里出，不计入平台费率
 *   - 待审核 / 已驳回 店铺不能直接启停，必须先走 audit 流程
 *   - 坐标缺失（lng=0 或 lat=0）的店铺不参与 LBS 排序
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { shopApi, type ShopListItem, type ShopDetail, type ShopSavePayload, type ShopLicenseState, type ShopListSummary } from '@/api/shop'
import { freightApi, type FreightTemplate } from '@/api/freight'
import { farmerApi } from '@/api/farmer'
import {
  BIZ,
  PERM,
  SHOP_STATUS,
  SHOP_TYPE_OPTIONS,
} from '@/config/constants'
import { fen2yuan, yuan2fen } from '@/utils/money'
import { formatDateTime } from '@/utils/date'
import { isValidBusinessHours, isValidPhone } from '@/utils/validation'
import { errBrief } from '@/utils/safe'
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
import { dedupeRegionText } from '@/utils/region'
import type { MerchantAccountView } from '@/api/types'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import MerchantAccountNotice from '@/components/MerchantAccountNotice.vue'
import RegionCascader from '@/components/RegionCascader.vue'
import ImageUploader from '@/components/ImageUploader.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

/* ---------------- 列表 ---------------- */
const loading = ref(false)
const list = ref<ShopListItem[]>([])
const summary = ref<ShopListSummary | null>(null)
const pageNum = ref(1)
const total = ref(0)

/**
 * 证照待办数 = 未登记/待补齐 + 已过期 + 待核验 + 已驳回。
 * 「已核验」之外都算待办 —— 过期不换证，监管抽查时就是问题店，
 * 不能因为「当年登记过」就从待办里消失。
 *
 * 已驳回也计进来：口径必须和 `licenseState=gap`（state !== 'verified'）对得上，
 * 否则点了卡片看到的条数比卡片上的数字多，运营会以为筛选错了。
 */
const licenseGapCount = computed(() => {
  const l = summary.value?.license
  if (!l) return 0
  return l.missing + l.expired + l.pending + l.rejected
})

/** 已驳回数：这批店在等商家改，运营不需要动作，但要盯住别一直挂着 */
const licenseRejectedCount = computed(() => summary.value?.license?.rejected ?? 0)

/** 其中「商家自助提交、还没核验」的店数（含首交和被驳回后重提） */
const licenseMerchantSubmittedCount = computed(
  () => summary.value?.license?.merchantSubmitted ?? 0,
)

/**
 * 证照 30 天内到期数。
 *
 * 这一项和「待核验」分开算，因为动作不同：待核验是「材料还没核对」，
 * 临期是「已经核对过，但 30 天后会失效」—— 前者补材料，后者催商家换证。
 * 混成一个数，运营就会把换证的事一直往后拖，直到过期那天变成「已过期」。
 */
const licenseExpiringCount = computed(() => summary.value?.license?.expiring ?? 0)

const statusFilter = ref('all')
const typeFilter = ref('all')
const noCoordOnly = ref(false)
/**
 * 证照筛选：'' 全部 / 'gap' 未核验（未登记+待补齐+已过期+待核验）/ 其余按状态精确匹配。
 * 与「坐标缺失」一样，这两个都是运营的待办队列，不是浏览维度。
 */
const licenseFilter = ref('')
const cityInput = ref('')
const keywordInput = ref('')

const statusTabs = [
  { key: 'all', name: '全部' },
  { key: '0', name: '待审核' },
  { key: '1', name: '营业中' },
  { key: '2', name: '已驳回' },
  { key: '3', name: '已停业' },
]

const typeTabs = [
  { key: 'all', name: '全部类型' },
  ...SHOP_TYPE_OPTIONS.map((t) => ({ key: t.key, name: t.name })),
]

function statusMeta(status: number) {
  return SHOP_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

const loadGuard = createLoadGuard()

async function loadList(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await shopApi.list({
      status: statusFilter.value === 'all' ? '' : statusFilter.value,
      shopType: typeFilter.value === 'all' ? '' : typeFilter.value,
      noCoord: noCoordOnly.value ? 1 : '',
      licenseState: licenseFilter.value,
      city: cityInput.value.trim(),
      keyword: keywordInput.value.trim(),
      pageNum: pageNum.value,
      pageSize: 50,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
    summary.value = res.summary
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function resetFilters(): void {
  statusFilter.value = 'all'
  typeFilter.value = 'all'
  noCoordOnly.value = false
  licenseFilter.value = ''
  cityInput.value = ''
  keywordInput.value = ''
  pageNum.value = 1
  loadList()
}

/** 顶部 KPI 点击：切到对应筛选 */
function quickFilter(status: string): void {
  statusFilter.value = status
  noCoordOnly.value = false
  licenseFilter.value = ''
  pageNum.value = 1
  loadList()
}

function quickFilterNoCoord(): void {
  noCoordOnly.value = true
  licenseFilter.value = ''
  statusFilter.value = 'all'
  pageNum.value = 1
  loadList()
}

/** 顶部「证照待核验」KPI 点击：把未核验的店排成待办队列 */
function quickFilterLicense(): void {
  licenseFilter.value = 'gap'
  noCoordOnly.value = false
  statusFilter.value = 'all'
  pageNum.value = 1
  loadList()
}

/** 顶部「证照临期」KPI 点击：30 天内到期的店排成换证队列 */
function quickFilterLicenseExpiring(): void {
  licenseFilter.value = 'expiring'
  noCoordOnly.value = false
  statusFilter.value = 'all'
  pageNum.value = 1
  loadList()
}

/**
 * 顶部「证照被驳回」KPI 点击：看哪些店还在等商家整改。
 * 这个队列运营不能主动推进（要商家改），但挂太久就得打电话催。
 */
function quickFilterLicenseRejected(): void {
  licenseFilter.value = 'rejected'
  noCoordOnly.value = false
  statusFilter.value = 'all'
  pageNum.value = 1
  loadList()
}

const freightTemplates = ref<FreightTemplate[]>([])

async function loadFreightTemplates(): Promise<void> {
  try {
    const res = await freightApi.list()
    freightTemplates.value = res.list.filter((t) => t.enabled)
  } catch {
    freightTemplates.value = []
  }
}

onMounted(() => {
  runLoad(loadList)
  runLoad(loadFreightTemplates)
  // 关联农户下拉只在编辑抽屉里用，但提前拉好，打开抽屉不再等一次请求
  runLoad(loadFarmerOptions)
})

/* ---------------- 详情抽屉 ---------------- */
const detailVisible = ref(false)
const detailLoading = ref(false)
const detail = ref<ShopDetail | null>(null)

async function openDetail(row: ShopListItem): Promise<void> {
  detailVisible.value = true
  detailLoading.value = true
  try {
    detail.value = await shopApi.detail(row.shopId)
  } finally {
    detailLoading.value = false
  }
}

/** ShopDetail 就是 ShopListItem 的超集，抽屉里的行操作直接复用详情对象 */
const detailRow = computed<ShopListItem | null>(() => detail.value)

/** 费率合计（bp）：详情已由后端 detail.totalRateBp 返回，列表处不展示 */

/* ---------------- 编辑 / 新建弹窗 ---------------- */
const editorVisible = ref(false)
/** 详情没拉到就打开表单 = 一保存就用空值覆盖原字段，必须在弹窗里明示 */
const editorLoadFailed = ref(false)
const editorSaving = ref(false)
const editorMode = ref<'create' | 'edit'>('create')

/**
 * 关联助残农户下拉。
 * 平台口径是「店铺 = 助残农户的社区直供点」，但新店往往先开业后补农户，
 * 所以这里允许留空（= 未关联），商家端爱心页会给出「请联系平台关联」的空态。
 */
const farmerOptions = ref<{ id: number; name: string; region: string }[]>([])
async function loadFarmerOptions(): Promise<void> {
  try {
    const res = await farmerApi.list({ pageSize: BIZ.MAX_PAGE_SIZE })
    farmerOptions.value = res.list.map((f) => ({ id: f.id, name: f.name, region: f.region || '' }))
  } catch {
    farmerOptions.value = []
  }
}

/**
 * 主体类型下拉：与 server/src/shopLicense.js 的 ENTITY_TYPES 同源。
 * 前端硬编码一份是因为「新建店铺」时还没有 detail 可拿（后端在 detail 里下发 options）。
 * 漂移防护：server/tools/smoke_shop_license.js 会断言本文件的 key 与后端枚举一致，
 * 改了后端忘了改前端会直接挂门禁，不会等到运营点开表单才发现。
 */
const LICENSE_ENTITY_OPTIONS = [
  { key: 'enterprise', name: '企业', needLicense: true, desc: '有限公司等企业法人，需营业执照' },
  { key: 'individual_business', name: '个体工商户', needLicense: true, desc: '个体工商户营业执照' },
  { key: 'cooperative', name: '农民专业合作社', needLicense: true, desc: '农民专业合作社法人营业执照' },
  {
    key: 'individual',
    name: '个人（自产农产品 / 手作品直销）',
    needLicense: false,
    desc: '依《电子商务法》第十条免于市场主体登记，但必须关联已认证农户',
  },
]

const editor = reactive<ShopSavePayload>({
  shopId: 0,
  name: '',
  shopType: 1,
  ownerUserId: 0,
  wechatSubMchid: '',
  logo: '',
  intro: '',
  phone: '',
  province: '湖南',
  city: '长沙',
  district: '',
  address: '',
  lng: 0,
  lat: 0,
  deliveryEnabled: 1,
  deliveryFeeFen: 300,
  freeDeliveryFen: 4900,
  minOrderFen: 0,
  freightTemplateId: 1,
  businessHours: '08:00-22:00',
  avgPrepareMin: 20,
  farmerId: 0,
  platformRate: 0.06,
  settleCycle: 'T+1',
  // 主体证照（《电商法》第二十七条核验登记）；空 = 未登记
  entityType: '',
  licenseNo: '',
  licenseName: '',
  licenseImg: '',
  licenseExpire: '',
})

/** 配送配置三项以「元」输入（存储/提交仍是「分」）：回显分→元，保存元→分（yuan2fen 取整） */const deliveryFeeYuan = computed({
  get: () => editor.deliveryFeeFen / 100,
  set: (v) => { editor.deliveryFeeFen = v == null ? 0 : yuan2fen(v) },
})
const freeDeliveryYuan = computed({
  get: () => editor.freeDeliveryFen / 100,
  set: (v) => { editor.freeDeliveryFen = v == null ? 0 : yuan2fen(v) },
})
const minOrderYuan = computed({
  get: () => editor.minOrderFen / 100,
  set: (v) => { editor.minOrderFen = v == null ? 0 : yuan2fen(v) },
})

/** ImageUploader 要求非空字符串，而 payload 里的证照字段是可选（undefined = 本次不改） */
const licenseImgModel = computed({
  get: () => editor.licenseImg || '',
  set: (v: string) => { editor.licenseImg = v },
})

/** 当前主体类型是否要营业执照（个人自产自销依法免登记） */
const entityNeedsLicense = computed(() => {
  const t = LICENSE_ENTITY_OPTIONS.find((x) => x.key === editor.entityType)
  return !!t?.needLicense
})

const entityHint = computed(() => {
  const t = LICENSE_ENTITY_OPTIONS.find((x) => x.key === editor.entityType)
  if (!t) return '未登记主体类型时不能通过审核 —— 《电子商务法》第二十七条要求平台核验登记经营者身份与行政许可'
  return t.desc
})

function openCreateEditor(): void {
  editorMode.value = 'create'
  editorLoadFailed.value = false
  Object.assign(editor, {
    shopId: 0,
    name: '',
    shopType: 1,
    ownerUserId: 0,
    wechatSubMchid: '',
    logo: '',
    intro: '',
    phone: '',
    province: '湖南',
    city: '长沙',
    district: '',
    address: '',
    lng: 0,
    lat: 0,
    deliveryEnabled: 1,
    deliveryFeeFen: 300,
    freeDeliveryFen: 4900,
    minOrderFen: 0,
    freightTemplateId: 1,
    businessHours: '08:00-22:00',
    avgPrepareMin: 20,
    farmerId: 0,
    platformRate: 0.06,
    settleCycle: 'T+1',
    entityType: '',
    licenseNo: '',
    licenseName: '',
    licenseImg: '',
    licenseExpire: '',
  })
  editorVisible.value = true
}

/** P0 修复（2026-11-05）：编辑回显改拉 detail —— 原来硬编码 phone:''/intro:''/
 * province:'湖南'，保存是全量提交，一次「编辑→保存」就把店铺电话、简介清空、
 * 省份改成湖南，并把运费模板清成 0。列表行没有这些字段，必须用 detail 回填。 */
async function openEditEditor(row: ShopListItem): Promise<void> {
  editorMode.value = 'edit'
  editorLoadFailed.value = false
  editorVisible.value = true
  try {
    const d = await shopApi.detail(row.shopId)
    Object.assign(editor, {
      shopId: d.shopId,
      name: d.name,
      shopType: d.shopType,
      ownerUserId: d.ownerUserId || 0,
      wechatSubMchid: d.wechatSubMchid || '',
      logo: d.logo || '',
      intro: d.intro || '',
      phone: d.phone || '',
      province: d.province || '',
      city: d.city,
      district: d.district,
      address: d.address,
      lng: d.lng,
      lat: d.lat,
      deliveryEnabled: d.deliveryEnabled ? 1 : 0,
      deliveryFeeFen: d.deliveryFeeFen,
      freeDeliveryFen: d.freeDeliveryFen,
      minOrderFen: d.minOrderFen,
      freightTemplateId: Number(d.freightTemplateId || 0),
      businessHours: d.businessHours,
      avgPrepareMin: d.avgPrepareMin,
      farmerId: d.farmerId,
      platformRate: d.platformRate,
      settleCycle: d.settleCycle || 'T+1',
      entityType: d.license?.entityType || '',
      licenseNo: d.license?.licenseNo || '',
      licenseName: d.license?.licenseName || '',
      licenseImg: d.license?.licenseImg || '',
      licenseExpire: d.license?.licenseExpire || '',
    })
  } catch {
    // 失败原因（如「店铺不存在」「无权限」）已由 request 层弹出原文，
    // 这里只把「别直接保存」这条后果留在弹窗里，不再弹第二条 toast 盖掉原文
    editorLoadFailed.value = true
  }
}

async function onEditorSave(): Promise<void> {
  /*
   * 详情没加载成功时禁止保存。
   * 这是全量提交接口，表单里此时是空值/默认值，一保存就会把电话、简介、
   * 运费模板、以及刚录入的主体证照全部覆盖掉。原来只在弹窗里挂一条 alert，
   * 提示完人还是会顺手点保存 —— 直接拦住才是对的。
   */
  if (editorMode.value === 'edit' && editorLoadFailed.value) {
    ElMessage.warning('店铺详情没加载成功，请关闭弹窗重试后再保存')
    return
  }
  if (!editor.name.trim()) {
    ElMessage.warning('店铺名称必填')
    return
  }
  if (editor.platformRate < 0 || editor.platformRate > 0.5) {
    ElMessage.warning('平台费率范围 0 ~ 50%')
    return
  }
  if (String(editor.phone || '').trim() && !isValidPhone(String(editor.phone || '').trim())) {
    ElMessage.warning('店铺联系电话格式不正确，请填写手机号或带区号的座机号')
    return
  }
  if (!isValidBusinessHours(editor.businessHours)) {
    ElMessage.warning('营业时间格式应为 08:00-22:00，可填写多段营业时间')
    return
  }
  editorSaving.value = true
  try {
    await shopApi.save({ ...editor })
    ElMessage.success(editorMode.value === 'create' ? '已创建，待审核后开业' : '已保存')
    editorVisible.value = false
    loadList()
  } catch (e: unknown) {
    // request 拦截器已统一弹错，这里兜底日志
    console.warn('shop save failed:', errBrief(e))
  } finally {
    editorSaving.value = false
  }
}

/* ---------------- 入驻审核 ---------------- */

/** 审核通过后服务端自动开通的商家工号（激活码只显示这一次） */
const openedVisible = ref(false)
const openedAccount = ref<MerchantAccountView | null>(null)
const openedSubject = ref('')

async function onResubmit(row: ShopListItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `将「${row.name}」重新提交审核？店铺会回到「待审核」，不会直接恢复营业。`,
      '重新提交审核',
      { type: 'warning', confirmButtonText: '重新提交', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    await shopApi.resubmit(row.shopId)
    ElMessage.success('已重新提交审核')
    loadList()
    if (detail.value?.shopId === row.shopId) openDetail(row)
  } catch {
    /* request 层已提示 */
  }
}

/** 证照状态配色：已核验绿、待核验黄、已驳回/过期红、未登记灰 */
function licenseTone(state?: ShopLicenseState): 'success' | 'warning' | 'danger' | 'info' {
  if (state === 'verified') return 'success'
  if (state === 'pending') return 'warning'
  if (state === 'expired' || state === 'rejected') return 'danger'
  return 'info'
}

async function onAudit(row: ShopListItem, result: 1 | 2): Promise<void> {
  if (result === 1) {
    /*
     * 证照预检：服务端审核接口本来就会拦（40030），但那时人已经点了两次确认，
     * 弹出来的却是一句错误提示，体验上像「系统坏了」。
     * 列表行里已经带了 eligible/reason，直接在前端把话说清楚，
     * 并且给出可执行的下一步（去编辑店铺补录），而不是干瘪的报错。
     */
    if (!row.license?.eligible) {
      ElMessageBox.alert(
        `${row.license?.reason || '该店还没有登记主体证照'}。\n请先点「编辑店铺」补录并核对证照原件，再回来通过审核。`,
        '证照未就绪，不能通过审核',
        { type: 'warning', confirmButtonText: '知道了' },
      ).catch(() => {})
      return
    }
    try {
      await ElMessageBox.confirm(
        `确认通过店铺「${row.name}」的入驻审核？通过后即可在 C 端展示与下单，并自动开通该店的商家后台工号。`,
        '审核通过',
        { confirmButtonText: '通过', cancelButtonText: '取消', type: 'success' },
      )
      const res = await shopApi.audit({ shopId: row.shopId, result: 1 })
      ElMessage.success('已通过审核')
      // 工号与激活码只在这次响应里拿到，当场弹窗让运营转交商家
      openedAccount.value = res.merchantAccount || null
      openedSubject.value = row.name
      openedVisible.value = !!res.merchantAccount
      loadList()
      if (detail.value?.shopId === row.shopId) openDetail(row)
    } catch (e) {
      // 用户取消或请求失败
      if (e !== 'cancel' && e !== 'close') console.warn('audit pass failed:', errBrief(e))
    }
    return
  }
  // 驳回：必填原因
  try {
    const { value } = await ElMessageBox.prompt('请填写驳回原因（必填，将通知店铺）', '驳回店铺', {
      confirmButtonText: '驳回',
      cancelButtonText: '取消',
      inputType: 'textarea',
      inputPlaceholder: '示例：营业执照照片不清晰，请重新上传',
      inputValidator: (v: string) => (v && v.trim().length >= 4) || '驳回原因至少 4 个字',
    })
    await shopApi.audit({ shopId: row.shopId, result: 2, reason: value.trim() })
    ElMessage.success('已驳回并通知店铺')
    loadList()
    if (detail.value?.shopId === row.shopId) openDetail(row)
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') console.warn('audit reject failed:', errBrief(e))
  }
}

/* ---------------- 核验证照 ---------------- */
/**
 * 营业中的店铺换执照后，编辑保存会把核验时间清零（服务端纪律），
 * 状态停在「待核验」。运营核对原件后在这里补一次确认动作。
 */
async function onVerifyLicense(row: ShopListItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确认已核对「${row.name}」的营业执照原件并完成核验登记？\n核验时间与主体类型会写入操作日志，供监管追溯。`,
      '核验证照',
      { confirmButtonText: '已核对，确认核验', cancelButtonText: '取消', type: 'success' },
    )
    await shopApi.verifyLicense(row.shopId)
    ElMessage.success('已记录核验')
    loadList()
    if (detail.value?.shopId === row.shopId) openDetail(row)
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') console.warn('verify license failed:', errBrief(e))
  }
}

/**
 * 驳见证照
 *
 * 为什么必须有这个动作：商家现在是自助上传，交上来的材料经常不合格
 * （照片反光、主体名与执照不一致、传成食品经营许可证）。没有驳回通道时，
 * 运营只能线下打电话说，而商家端会一直停在「待核验」——
 * 他不知道自己该改什么，也不知道平台已经看过了。
 *
 * 驳回要求写原因；原因会随站内信推给商家，并显示在商家店铺设置页顶部。
 */
async function onRejectLicense(row: ShopListItem): Promise<void> {
  try {
    const { value } = await ElMessageBox.prompt(
      `驳回后商家会收到站内信，需要按原因修改后重新提交。\n请写清「哪里不对、该怎么改」，例如：执照照片反光、主体名称与执照不一致。`,
      `驳见证照 · ${row.name}`,
      {
        confirmButtonText: '确认驳回',
        cancelButtonText: '取消',
        inputPlaceholder: '驳回原因（必填，200 字以内）',
        inputType: 'textarea',
        inputValidator: (v: string) => {
          const text = String(v || '').trim()
          if (!text) return '请填写驳回原因'
          if (text.length > 200) return '驳回原因不超过 200 字'
          return true
        },
      },
    )
    await shopApi.rejectLicense(row.shopId, String(value || '').trim())
    ElMessage.success('已驳回，并已通知商家')
    loadList()
    if (detail.value?.shopId === row.shopId) openDetail(row)
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') console.warn('reject license failed:', errBrief(e))
  }
}

/* ---------------- 启停店铺 ---------------- */
async function onToggleStatus(row: ShopListItem): Promise<void> {
  const target: 1 | 3 = row.status === 1 ? 3 : 1
  const verb = target === 3 ? '停业' : '复业'
  try {
    await ElMessageBox.confirm(
      `确认将店铺「${row.name}」切换为「${verb}」？${
        target === 3 ? '停业后 C 端不再展示，已成立订单按原发货流程完成。' : '复业后即可正常发货。'
      }`,
      `店铺${verb}`,
      { confirmButtonText: verb, cancelButtonText: '取消', type: target === 3 ? 'warning' : 'success' },
    )
    await shopApi.status({ shopId: row.shopId, status: target })
    ElMessage.success(`已${verb}`)
    loadList()
    if (detail.value?.shopId === row.shopId) openDetail(row)
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') console.warn('status toggle failed:', errBrief(e))
  }
}

/* ---------------- 批量刷新坐标 ---------------- */
const refreshing = ref(false)
async function onRefreshGeo(): Promise<void> {
  refreshing.value = true
  try {
    const res = await shopApi.refreshGeo()
    if (res.refreshed > 0) {
      ElMessage.success(`已刷新 ${res.refreshed} 家店铺的坐标 Hash`)
    } else {
      ElMessage.info('没有需要刷新的坐标')
    }
    loadList()
  } finally {
    refreshing.value = false
  }
}
</script>

<template>
  <div class="page">
    <!-- KPI -->
    <div class="kpi-row">
      <div class="kpi kpi-total" @click="quickFilter('all')">
        <div class="kpi-v">{{ summary?.total ?? 0 }}</div>
        <div class="kpi-k">店铺总数</div>
      </div>
      <div class="kpi kpi-green" @click="quickFilter('1')">
        <div class="kpi-v">{{ summary?.open ?? 0 }}</div>
        <div class="kpi-k">营业中</div>
      </div>
      <div class="kpi kpi-warn" @click="quickFilter('0')">
        <div class="kpi-v">{{ summary?.pending ?? 0 }}</div>
        <div class="kpi-k">待审核</div>
      </div>
      <div class="kpi kpi-gray" @click="quickFilter('3')">
        <div class="kpi-v">{{ summary?.suspended ?? 0 }}</div>
        <div class="kpi-k">已停业</div>
      </div>
      <div class="kpi kpi-red" @click="quickFilterNoCoord">
        <div class="kpi-v">{{ summary?.noCoord ?? 0 }}</div>
        <div class="kpi-k">坐标缺失（点击筛选）</div>
      </div>
      <div class="kpi kpi-warn" @click="quickFilterLicense">
        <div class="kpi-v">{{ licenseGapCount }}</div>
        <div class="kpi-k">证照待核验（点击筛选）</div>
        <div v-if="licenseMerchantSubmittedCount" class="kpi-sub">
          其中商家提交 {{ licenseMerchantSubmittedCount }}
        </div>
      </div>
      <div class="kpi kpi-red" @click="quickFilterLicenseRejected">
        <div class="kpi-v">{{ licenseRejectedCount }}</div>
        <div class="kpi-k">证照被驳回</div>
      </div>
      <div class="kpi kpi-gold" @click="quickFilterLicenseExpiring">
        <div class="kpi-v">{{ licenseExpiringCount }}</div>
        <div class="kpi-k">证照 30 天内到期</div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="loadList" />
        <FilterTabs v-model="typeFilter" :options="typeTabs" @update:model-value="loadList" />
        <div class="spacer" />
        <el-input
          v-model="cityInput"
          placeholder="城市 / 区"
          clearable
          style="width: 140px"
          @keyup.enter="loadList"
          @clear="loadList"
        />
        <el-input
          v-model="keywordInput"
          placeholder="店铺名 / 地址"
          clearable
          style="width: 200px"
          @keyup.enter="loadList"
          @clear="loadList"
        />
        <el-button type="primary" @click="loadList">查询</el-button>
        <el-button @click="resetFilters">重置</el-button>
      </div>

      <div class="action-bar">
        <el-button v-perm="PERM.SHOP_SAVE" type="primary" @click="openCreateEditor">新建店铺</el-button>
        <el-button v-perm="PERM.SHOP_SAVE" :loading="refreshing" @click="onRefreshGeo">
          批量刷新坐标
        </el-button>
        <span class="tip">
          待审核店铺需通过审核才能营业；停业店铺 C 端不再展示，保留历史订单与佣金快照
        </span>
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无店铺" style="width: 100%">
        <el-table-column label="ID" width="70" prop="shopId" />
        <el-table-column label="店铺名称" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <el-button link type="primary" @click="openDetail(row)">{{ row.name }}</el-button>
            <span v-if="!row.hasGeo" class="tag-no-geo">坐标缺失</span>
          </template>
        </el-table-column>
        <el-table-column label="类型" min-width="120">
          <template #default="{ row }">{{ row.shopTypeLabel }}</template>
        </el-table-column>
        <el-table-column label="地区" min-width="140">
          <template #default="{ row }">{{ row.city }} · {{ row.district }}</template>
        </el-table-column>
        <el-table-column label="发货能力" min-width="170">
          <template #default="{ row }">
            <el-tag :type="row.deliveryEnabled ? 'warning' : 'info'" size="small" effect="light">
              {{ row.deliveryEnabled ? '快递配送' : '已关闭' }}
            </el-tag>
            <span v-if="row.freeDeliveryFen > 0" class="form-tip" style="margin-left: 4px">满{{ fen2yuan(row.freeDeliveryFen) }}包邮</span>
          </template>
        </el-table-column>
        <el-table-column label="平台费率" min-width="100">
          <template #default="{ row }">{{ (row.platformRate * 100).toFixed(1) }}%</template>
        </el-table-column>
        <el-table-column label="商品 / 订单" min-width="120">
          <template #default="{ row }">
            <span>{{ row.goodsCount }} / {{ row.orderCount }}</span>
            <span v-if="row.pendingOrders > 0" class="warn-text"> 待 {{ row.pendingOrders }}</span>
          </template>
        </el-table-column>
        <el-table-column label="商家工号" min-width="150">
          <template #default="{ row }">
            <template v-if="row.merchantAccount">
              {{ row.merchantAccount.account }}
              <el-tag v-if="row.merchantAccount.unactivated" type="warning" size="small" effect="light">待激活</el-tag>
            </template>
            <span v-else class="form-tip">未开通</span>
          </template>
        </el-table-column>
        <el-table-column label="主体证照" min-width="170">
          <template #default="{ row }">
            <el-tooltip :disabled="!row.license?.reason" :content="row.license?.reason || ''" placement="top">
              <span>
                <el-tag :type="licenseTone(row.license?.state)" size="small" effect="light">
                  {{ row.license?.stateText || '未登记' }}
                </el-tag>
                <span v-if="row.license?.exempt" class="form-tip" style="margin-left: 4px">免登记</span>
                <!-- 临期单独标出来：state 还是「已核验」，但再不换证就变「已过期」 -->
                <span v-if="row.license?.expiring" class="expiring-note">{{ row.license?.licenseExpire }} 到期</span>
              </span>
            </el-tooltip>
            <!--
              商家提交：挂着「待核验」的店里，有一部分是商家刚传上来在等结果。
              运营看到这个标记就知道「该我先动」，而不是等平台录入。
            -->
            <div v-if="row.license?.submitAt" class="license-submit-note">
              商家已提交
            </div>
            <!-- 驳回原因直接铺在行里：运营不用点进详情才知道自己上次为什么退回 -->
            <div v-if="row.license?.rejected && row.license?.rejectReason" class="license-reject-note">
              {{ row.license.rejectReason }}
            </div>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="100">
          <template #default="{ row }">
            <StatusBadge :tone="statusMeta(row.status).tone" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="300" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openDetail(row)">详情</el-button>
            <!-- 营业中店铺换证后核验时间被清零，只能在这里复验（audit 只收待审核店铺） -->
            <el-button
              v-if="row.license?.state === 'pending'"
              v-perm="PERM.SHOP_AUDIT"
              link
              type="warning"
              @click="onVerifyLicense(row)"
            >
              核验证照
            </el-button>
            <el-button v-if="row.status === 0" v-perm="PERM.SHOP_AUDIT" link type="success" @click="onAudit(row, 1)">
              通过
            </el-button>
            <el-button v-if="row.status === 0" v-perm="PERM.SHOP_AUDIT" link type="danger" @click="onAudit(row, 2)">
              驳回
            </el-button>
            <el-button v-if="row.status === 2" v-perm="PERM.SHOP_AUDIT" link type="primary" @click="onResubmit(row)">
              重新提交
            </el-button>
            <el-button
              v-if="row.status === 1 || row.status === 3"
              v-perm="PERM.SHOP_STATUS"
              link
              :type="row.status === 1 ? 'warning' : 'success'"
              @click="onToggleStatus(row)"
            >
              {{ row.status === 1 ? '停业' : '复业' }}
            </el-button>
            <el-button v-perm="PERM.SHOP_SAVE" link @click="openEditEditor(row)">编辑</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="50"
        unit="家店铺"
        @update:page-num="loadList"
      />

      <div class="table-foot">
        <span>共 {{ total }} 条</span>
        <span class="text-dim">费率合计 = 平台费（推广员科目走结算配置，从供应商分账出）</span>
      </div>
    </PanelCard>

    <!-- 详情抽屉 -->
    <el-drawer v-model="detailVisible" title="店铺详情" size="55%" direction="rtl">
      <div v-loading="detailLoading" class="detail">
        <template v-if="detail">
          <!-- 基本信息 -->
          <div class="detail-hd">
            <div class="detail-title">
              <span class="name">{{ detail.name }}</span>
              <StatusBadge :tone="statusMeta(detail.status).tone" :text="detail.statusText" />
            </div>
            <div class="detail-sub">
              <span>{{ detail.shopTypeLabel }}</span>
              <span class="dot">·</span>
              <span>{{ detail.city }} · {{ detail.district }}</span>
              <span class="dot">·</span>
              <span>{{ detail.address }}</span>
            </div>
            <div class="detail-sub">
              <span>营业时间：{{ detail.businessHours }}</span>
              <span class="dot">·</span>
              <span>平均备货：{{ detail.avgPrepareMin }} 分钟</span>
              <span class="dot">·</span>
              <span>评分：{{ detail.score.toFixed(2) }}</span>
              <span class="dot">·</span>
              <span>已售：{{ detail.soldCount }}</span>
            </div>
            <div v-if="detail.intro" class="detail-intro">{{ detail.intro }}</div>
            <div v-if="detail.status === 2 && detail.auditReason" class="detail-sub">
              <span class="text-danger">驳回原因：{{ detail.auditReason }}</span>
            </div>
          </div>

          <!-- 配置网格 -->
          <div class="grid">
            <div class="cell"><div class="k">快递配送</div><div class="v">{{ detail.deliveryEnabled ? '开启' : '关闭' }}</div></div>
            <div class="cell"><div class="k">快递费</div><div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.deliveryFeeFen) }}</span></div></div>
            <div class="cell"><div class="k">满额包邮门槛</div><div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.freeDeliveryFen) }}</span></div></div>
            <div class="cell"><div class="k">起送金额</div><div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.minOrderFen) }}</span></div></div>
            <div class="cell"><div class="k">平台费率</div><div class="v">{{ (detail.platformRate * 100).toFixed(1) }}%</div></div>
            <div class="cell"><div class="k">费率合计</div><div class="v">{{ (detail.totalRateBp / 100).toFixed(2) }}% / {{ detail.maxTotalRateBp / 100 }}%</div></div>
            <div class="cell"><div class="k">结算周期</div><div class="v">{{ detail.settleCycle }}</div></div>
            <div class="cell"><div class="k">微信二级商户号</div><div class="v code">{{ detail.wechatSubMchid || '未接入' }}</div></div>
            <div class="cell"><div class="k">联系电话</div><div class="v">{{ detail.phone || '—' }}</div></div>
            <div class="cell"><div class="k">坐标</div><div class="v">{{ detail.hasGeo ? `${detail.lng}, ${detail.lat}` : '缺失（不参与 LBS 排序）' }}</div></div>
            <div class="cell"><div class="k">GeoHash</div><div class="v code">{{ detail.geoHash || '—' }}</div></div>
            <div class="cell"><div class="k">创建时间</div><div class="v">{{ detail.createTime }}</div></div>
          </div>

          <!-- 主体证照（《电商法》第二十七条核验登记） -->
          <div class="sect">
            <div class="sect-hd">
              主体证照
              <el-tag
                :type="licenseTone(detail.license.state)"
                size="small"
                effect="light"
                style="margin-left: 8px"
              >
                {{ detail.license.stateText }}
              </el-tag>
              <el-button
                v-if="detail.license.state === 'pending' || (detail.license.state === 'rejected' && detail.license.eligible)"
                v-perm="PERM.SHOP_AUDIT"
                link
                type="warning"
                @click="onVerifyLicense(detailRow!)"
              >
                确认已核验
              </el-button>
              <el-button
                v-if="detail.license.state !== 'verified' && detail.license.state !== 'missing'"
                v-perm="PERM.SHOP_AUDIT"
                link
                type="danger"
                @click="onRejectLicense(detailRow!)"
              >
                驳见证照
              </el-button>
            </div>
            <div class="grid">
              <div class="cell">
                <div class="k">主体类型</div>
                <div class="v">
                  {{ detail.license.entityTypeLabel || '未登记' }}
                  <span v-if="detail.license.exempt" class="form-tip">（免登记）</span>
                </div>
              </div>
              <div class="cell"><div class="k">证照主体名称</div><div class="v">{{ detail.license.licenseName || '—' }}</div></div>
              <div class="cell"><div class="k">统一社会信用代码</div><div class="v code">{{ detail.license.licenseNo || '—' }}</div></div>
              <div class="cell"><div class="k">有效期至</div><div class="v">{{ detail.license.licenseExpire || '—' }}<span v-if="detail.license.expiring" class="expiring-note">30 天内到期，请提醒商家换证</span></div></div>
              <div class="cell">
                <div class="k">核验时间</div>
                <div class="v">{{ detail.license.verifiedAt ? formatDateTime(detail.license.verifiedAt) : '未核验' }}</div>
              </div>
              <div class="cell">
                <!-- 商家自助上传是 2026-11-23 才上线的，此前都是运营代录，所以这里可能一直是「—」 -->
                <div class="k">商家提交时间</div>
                <div class="v">{{ detail.license.submitAt ? formatDateTime(detail.license.submitAt) : '运营代录' }}</div>
              </div>
            </div>
            <div v-if="detail.license.rejected && detail.license.rejectReason" class="license-reject-box">
              <strong>已驳回：</strong>{{ detail.license.rejectReason }}
              <div class="license-reject-tip">商家已收到站内信，按此修改后可在小程序「店铺设置 → 经营主体证照」自助重提。</div>
            </div>
            <div v-if="detail.license.reason" class="license-reason">{{ detail.license.reason }}</div>
            <div v-if="detail.license.licenseImg" class="license-img">
              <el-image
                :src="detail.license.licenseImg"
                :preview-src-list="[detail.license.licenseImg]"
                :preview-teleported="true"
                fit="contain"
              >
                <template #error>
                  <div class="license-img-error">证照图加载失败<br />请确认文件仍在上传目录</div>
                </template>
              </el-image>
            </div>
          </div>

          <!-- 在售商品 -->
          <div class="sect">
            <div class="sect-hd">在售商品（{{ detail.goods.length }}）</div>
            <el-table :data="detail.goods" size="small" empty-text="暂无商品" style="width: 100%">
              <el-table-column label="ID" width="70" prop="goodsId" />
              <el-table-column label="名称" min-width="200" prop="name" show-overflow-tooltip />
              <el-table-column label="价格" min-width="100">
                <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.price) }}</span></template>
              </el-table-column>
              <el-table-column label="库存" min-width="80" prop="stock" />
              <el-table-column label="销量" min-width="80" prop="soldCount" />
              <el-table-column label="状态" min-width="80">
                <template #default="{ row }">
                  <el-tag :type="row.status === 1 ? 'success' : 'info'" size="small" effect="light">
                    {{ row.status === 1 ? '在售' : '下架' }}
                  </el-tag>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <!-- 近期订单 -->
          <div class="sect">
            <div class="sect-hd">近期订单（{{ detail.orders.length }}）</div>
            <el-table :data="detail.orders" size="small" empty-text="暂无订单" style="width: 100%">
              <el-table-column label="订单号" min-width="170" prop="orderNo" />
              <el-table-column label="买家" min-width="100" prop="buyerName" />
              <el-table-column label="商品" min-width="200" prop="goodsText" show-overflow-tooltip />
              <el-table-column label="实付" min-width="100">
                <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.payAmountFen) }}</span></template>
              </el-table-column>
              <el-table-column label="发货" min-width="100">
                <template #default="{ row }">
                  <el-tag :type="row.fulfillType === 2 ? 'warning' : 'info'" size="small" effect="light">
                    {{ row.fulfillType === 2 ? '快递配送' : row.fulfillType === 1 ? '到店自提（历史订单）' : '—' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="状态" min-width="100">
                <template #default="{ row }"><StatusBadge :tone="row.status === 3 ? 'g' : 'b'" :text="row.statusText" /></template>
              </el-table-column>
              <el-table-column label="下单时间" min-width="160" prop="createTime" />
            </el-table>
          </div>

          <!-- 操作区 -->
          <div class="detail-actions">
            <el-button v-if="detail.status === 0" v-perm="PERM.SHOP_AUDIT" type="success" @click="onAudit(detailRow!, 1)">
              通过审核
            </el-button>
            <el-button v-if="detail.status === 0" v-perm="PERM.SHOP_AUDIT" type="danger" @click="onAudit(detailRow!, 2)">
              驳回审核
            </el-button>
            <el-button v-if="detail.status === 2" v-perm="PERM.SHOP_AUDIT" type="primary" @click="onResubmit(detailRow!)">
              重新提交审核
            </el-button>
            <el-button
              v-if="detail.status === 1 || detail.status === 3"
              v-perm="PERM.SHOP_STATUS"
              :type="detail.status === 1 ? 'warning' : 'success'"
              @click="onToggleStatus(detailRow!)"
            >
              {{ detail.status === 1 ? '停业' : '复业' }}
            </el-button>
            <el-button v-perm="PERM.SHOP_SAVE" @click="openEditEditor(detailRow!)">编辑</el-button>
          </div>
        </template>
      </div>
    </el-drawer>

    <!-- 新建 / 编辑 -->
    <el-dialog
      v-model="editorVisible"
      :title="editorMode === 'create' ? '新建店铺' : '编辑店铺'"
      width="640px"
      :close-on-click-modal="false"
    >
      <el-alert
        v-if="editorLoadFailed"
        class="editor-alert"
        type="error"
        :closable="false"
        show-icon
        title="店铺详情没加载成功，表单里是空值/默认值。此时保存会用这些值覆盖原来的电话、简介、运费模板，请先关闭重试。"
      />

      <el-form :model="editor" label-width="100px" label-position="right">
        <el-form-item label="店铺名称" required>
          <el-input v-model="editor.name" placeholder="示例：鲜果园·麓山店" maxlength="64" show-word-limit />
        </el-form-item>
        <el-form-item label="店铺类型" required>
          <el-select v-model="editor.shopType" style="width: 100%">
            <el-option v-for="t in SHOP_TYPE_OPTIONS" :key="t.key" :label="t.name" :value="Number(t.key)" />
          </el-select>
        </el-form-item>
        <el-form-item label="联系电话">
          <el-input v-model="editor.phone" placeholder="店铺联系电话" maxlength="20" />
        </el-form-item>
        <el-form-item label="所在地区">
          <RegionCascader
            :province="editor.province"
            :city="editor.city"
            :district="editor.district"
            @update:province="editor.province = $event"
            @update:city="editor.city = $event"
            @update:district="editor.district = $event"
          />
        </el-form-item>
        <el-form-item label="详细地址" required>
          <el-input v-model="editor.address" placeholder="街道门牌号" maxlength="255" />
        </el-form-item>
        <el-form-item label="经纬度">
          <div class="region-row">
            <el-input-number v-model="editor.lng" :precision="6" :step="0.001" :min="0" :max="180" placeholder="经度" style="flex: 1" />
            <el-input-number v-model="editor.lat" :precision="6" :step="0.001" :min="0" :max="90" placeholder="纬度" style="flex: 1; margin-left: 8px" />
          </div>
          <div class="form-tip">坐标系 GCJ-02；填 0 表示坐标缺失（不参与 LBS 排序）</div>
        </el-form-item>
        <el-form-item label="营业时间">
          <el-input v-model="editor.businessHours" placeholder="08:00-22:00" maxlength="64" />
        </el-form-item>
        <el-form-item label="平均备货">
          <el-input-number v-model="editor.avgPrepareMin" :min="0" :max="180" :step="5" /> 分钟
        </el-form-item>
        <el-form-item label="发货能力">
          <el-checkbox v-model="editor.deliveryEnabled" :true-value="1" :false-value="0">开启快递配送</el-checkbox>
        </el-form-item>
        <el-form-item label="运费模板">
          <el-select v-model="editor.freightTemplateId" placeholder="不使用模板（按下方店铺运费规则）" clearable style="width: 320px">
            <el-option :value="0" label="不使用模板（按店铺运费规则）" />
            <el-option v-for="t in freightTemplates" :key="t.id" :value="t.id" :label="t.name" />
          </el-select>
          <div class="form-tip">选择模板后，下方「配送配置」的运费/包邮门槛不再生效</div>
        </el-form-item>
        <el-form-item v-if="editor.deliveryEnabled === 1" label="配送配置">
          <div class="region-row">
            <el-input-number v-model="deliveryFeeYuan" :min="0" :step="1" :precision="2" placeholder="快递费" style="flex: 1" />
            <span class="unit">元</span>
          </div>
          <div class="region-row" style="margin-top: 8px">
            <el-input-number v-model="freeDeliveryYuan" :min="0" :step="1" :precision="2" placeholder="免配送费门槛" style="flex: 1" />
            <span class="unit">元</span>
            <el-input-number v-model="minOrderYuan" :min="0" :step="1" :precision="2" placeholder="起送金额" style="flex: 1; margin-left: 8px" />
            <span class="unit">元</span>
          </div>
        </el-form-item>
        <el-form-item label="平台费率" required>
          <el-input-number v-model="editor.platformRate" :precision="4" :step="0.005" :min="0" :max="0.5" />
          <span class="unit">{{ (editor.platformRate * 100).toFixed(2) }}%</span>
          <span class="form-tip">平台费封顶 10%（推广员科目走结算配置，从供应商分账出，不占这个额度）</span>
        </el-form-item>
        <el-form-item label="助残农户">
          <el-select
            v-model="editor.farmerId"
            filterable
            clearable
            placeholder="未关联（商家端爱心页显示空态）"
            style="width: 320px"
          >
            <el-option :value="0" label="未关联" />
            <el-option
              v-for="f in farmerOptions"
              :key="f.id"
              :value="f.id"
              :label="`${f.name}${f.region ? '（' + dedupeRegionText(f.region) + '）' : ''} #${f.id}`"
            />
          </el-select>
          <div class="form-tip">
            店铺 = 助残农户的社区直供点：关联后商家端「爱心与荣誉」可看本店农户收到的爱心与勋章
          </div>
        </el-form-item>
        <el-form-item label="结算周期">
          <el-input v-model="editor.settleCycle" placeholder="T+1" maxlength="16" />
        </el-form-item>
        <el-form-item label="微信二级商户号">
          <el-input v-model="editor.wechatSubMchid" maxlength="32" placeholder="平台收付通进件成功后填写，空 = 尚未接入" style="width: 320px" />
          <div class="form-tip">按店铺使用该二级商户号；未填写时暂不能收取真实款项（仅演示环境可下单）。</div>
        </el-form-item>
        <el-form-item label="店铺简介">
          <el-input v-model="editor.intro" type="textarea" :rows="2" maxlength="512" show-word-limit placeholder="用于 C 端店铺详情页" />
        </el-form-item>

        <el-divider content-position="left">主体证照</el-divider>
        <el-form-item label="主体类型">
          <el-select v-model="editor.entityType" clearable placeholder="请选择主体类型" style="width: 320px">
            <el-option v-for="t in LICENSE_ENTITY_OPTIONS" :key="t.key" :value="t.key" :label="t.name" />
          </el-select>
          <div class="form-tip">{{ entityHint }}</div>
        </el-form-item>

        <template v-if="entityNeedsLicense">
          <el-form-item label="证照主体名称">
            <el-input v-model="editor.licenseName" maxlength="128" placeholder="营业执照上的名称（通常与店名不同）" />
          </el-form-item>
          <el-form-item label="信用代码">
            <el-input v-model="editor.licenseNo" maxlength="32" placeholder="统一社会信用代码 / 注册号" style="width: 320px" />
            <div class="form-tip">18 位统一社会信用代码；老版营业执照可填 15 位注册号</div>
          </el-form-item>
          <el-form-item label="有效期至">
            <el-input v-model="editor.licenseExpire" maxlength="16" placeholder="长期 或 2030-12-31" style="width: 200px" />
            <el-button link type="primary" style="margin-left: 8px" @click="editor.licenseExpire = '长期'">长期</el-button>
            <div v-if="editor.licenseExpire && editor.licenseExpire !== '长期'" class="form-tip">
              填写营业执照上的营业期限截止日
            </div>
          </el-form-item>
          <el-form-item label="执照照片">
            <ImageUploader
              v-model="licenseImgModel"
              :width="220"
              :height="140"
              hint="原件照片，需看清信用代码与公章"
            />
          </el-form-item>
        </template>
        <el-alert
          v-else-if="editor.entityType === 'individual'"
          type="info"
          :closable="false"
          show-icon
          title="个人销售自产的农产品、手作品，依《电子商务法》第十条免于市场主体登记。此时必须在上方关联已认证农户，否则不能通过审核。"
        />
        <el-alert
          v-else
          type="warning"
          :closable="false"
          show-icon
          title="未登记主体类型时不能通过审核 —— 《电子商务法》第二十七条要求平台核验登记经营者的身份与行政许可。"
        />
      </el-form>
      <template #footer>
        <el-button @click="editorVisible = false">取消</el-button>
        <el-button type="primary" :loading="editorSaving" @click="onEditorSave">
          {{ editorMode === 'create' ? '提交（进入待审核）' : '保存' }}
        </el-button>
      </template>
    </el-dialog>

    <MerchantAccountNotice
      v-model="openedVisible"
      :account="openedAccount"
      :subject-name="openedSubject"
    />
  </div>
</template>

<style scoped lang="scss">
.editor-alert {
  margin-bottom: 12px;
}

.kpi-row {
  display: grid;
  /* 8 张卡：总数 / 营业 / 待审 / 停业 / 缺坐标 / 证照待核验 / 证照被驳回 / 证照临期。
     运营端主用 1440+，每列 150px 左右刚够放两行标签 */
  grid-template-columns: repeat(8, 1fr);
  gap: 12px;
  margin-bottom: 12px;
}

.kpi {
  padding: 16px 18px;
  background: var(--surface, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius, 10px);
  cursor: pointer;
  transition: box-shadow 0.15s ease;

  &:hover {
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.06);
  }

  .kpi-v {
    font-size: 24px;
    font-weight: 600;
    line-height: 1.2;
  }

  .kpi-k {
    margin-top: 4px;
    font-size: 12px;
    color: var(--ink-3);
  }

  /* 副标题：只给「证照待核验」用 —— 总量里有多少是商家自己在等结果 */
  .kpi-sub {
    margin-top: 2px;
    font-size: 11px;
    color: var(--ink-4, #9a9a9a);
  }
}

.kpi-total .kpi-v { color: var(--green-800, #17452e); }
.kpi-green .kpi-v { color: var(--green-600, #3d8f5f); }
.kpi-warn .kpi-v { color: var(--amber, #c96a20); }
.kpi-gold .kpi-v { color: var(--gold-700, #a8842f); }

/* 证照临期标注：跟 state 标签并列，提醒「再过几天就失效了」 */
.expiring-note {
  margin-left: 6px;
  font-size: 12px;
  color: var(--amber, #c96a20);
  white-space: nowrap;
}
/* 列表里的「商家已提交」标记：灰字，不与状态标签抢注意力 */
.license-submit-note {
  margin-top: 4px;
  font-size: 11px;
  color: var(--ink-4, #9a9a9a);
}
/* 驳回原因铺在行里：超长截断，完整内容在详情与 tooltip 里 */
.license-reject-note {
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--red, #c0392b);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.kpi-gray .kpi-v { color: var(--ink-3); }
.kpi-red .kpi-v { color: var(--red, #d64541); }

.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);

  .spacer {
    flex: 1;
  }
}

.action-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--line);

  .tip {
    font-size: 12px;
    color: var(--ink-3);
    margin-left: auto;
  }
}

.tag-no-geo {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 6px;
  font-size: 11px;
  color: var(--red, #d64541);
  background: rgba(214, 69, 65, 0.1);
  border-radius: 4px;
}

.table-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  font-size: 12px;
  color: var(--ink-2);
  border-top: 1px solid var(--line);
}

.text-dim {
  color: var(--ink-3);
}

.warn-text {
  color: var(--amber, #c96a20);
  font-size: 12px;
  margin-left: 4px;
}

.price {
  color: var(--green-700, #2e6b4a);

  i {
    font-size: 12px;
    font-style: normal;
    margin-right: 1px;
  }
}

.code {
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  font-weight: 600;
  letter-spacing: 0.5px;
}

.ml {
  margin-left: 6px;
}

/* 详情抽屉 */
.detail {
  padding: 0 20px 20px;
}

.detail-hd {
  padding: 16px 0 12px;
  border-bottom: 1px solid var(--line);
}

.detail-title {
  display: flex;
  align-items: center;
  gap: 10px;

  .name {
    font-size: 18px;
    font-weight: 600;
    color: var(--ink-1, #1f2a24);
  }
}

.detail-sub {
  margin-top: 6px;
  font-size: 13px;
  color: var(--ink-2);

  .dot {
    margin: 0 6px;
    color: var(--ink-3);
  }
}

.detail-intro {
  margin-top: 8px;
  font-size: 13px;
  color: var(--ink-2);
  line-height: 1.6;
}

/* 证照未就绪的原因：给运营看的「下一步该做什么」，不是装饰 */
.license-reason {
  margin-top: 8px;
  padding: 8px 12px;
  background: var(--warn-bg, #fff8eb);
  border-left: 3px solid var(--warning, #e6a23c);
  border-radius: 4px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--ink-2);
}

/* 驳回原因：红底，和「未就绪」的黄底区分开 —— 一个是待补，一个是已判定不合格 */
.license-reject-box {
  margin-top: 8px;
  padding: 8px 12px;
  background: var(--red-bg, #fdf0ee);
  border-left: 3px solid var(--red, #c0392b);
  border-radius: 4px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--ink-2);
}

.license-reject-tip {
  margin-top: 4px;
  font-size: 12px;
  color: var(--ink-3);
}

.license-img {
  margin-top: 10px;

  :deep(.el-image) {
    width: 220px;
    height: 140px;
    border: 1px solid var(--line);
    border-radius: 6px;
  }
}

.license-img-error {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  background: var(--bg-2, #f7f8fa);
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-3, #909399);
  text-align: center;
}

.grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 1px;
  margin: 12px 0;
  background: var(--line);
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
}

.cell {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 14px;
  background: var(--surface, #fff);

  .k {
    font-size: 12px;
    color: var(--ink-3);
  }

  .v {
    font-size: 13px;
    color: var(--ink-1, #1f2a24);
    font-weight: 500;
    text-align: right;
  }
}

.sect {
  margin-top: 16px;
}

.sect-hd {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink-1, #1f2a24);
  margin-bottom: 8px;
  padding-left: 8px;
  border-left: 3px solid var(--green-600, #3d8f5f);
}

.detail-actions {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
  display: flex;
  gap: 10px;
}

/* 编辑表单 */
.region-row {
  display: flex;
  align-items: center;
  width: 100%;
}

.unit {
  margin-left: 6px;
  font-size: 12px;
  color: var(--ink-3);
}

.form-tip {
  margin-top: 4px;
  font-size: 12px;
  color: var(--ink-3);
}
</style>
