<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { goodsApi, type SkuItem, type GoodsMediaItem, type BannedWordItem } from '@/api/goods'
import { farmerApi, type FarmerListItem } from '@/api/farmer'
import { aiApi } from '@/api/ai'
import { BIZ, CATEGORIES, CATEGORIES_BY_NATURE, PERM } from '@/config/constants'
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」，需求2）
import { dedupeRegionText } from '@/utils/region'
import { useUserStore } from '@/store/user'
import {
  checkName,
  findBannedWords,
  parsePriceInput,
  parseStockInput,
} from '@/utils/goodsValidation'
import PanelCard from '@/components/PanelCard.vue'
import ImageUploader from '@/components/ImageUploader.vue'
import GoodsMediaEditor from '@/components/GoodsMediaEditor.vue'
import SkuEditor, { type SkuRow } from '@/components/SkuEditor.vue'
import { runLoad } from '@/utils/pageLoad'

const route = useRoute()
const router = useRouter()
const user = useUserStore()

const goodsId = computed(() => {
  const id = route.params.id
  return id ? Number(id) : 0
})

const loading = ref(false)
const saving = ref(false)
let detailSeq = 0
const farmers = ref<FarmerListItem[]>([])
const bannedWordItems = ref<BannedWordItem[]>([])
const bannedWordsLoaded = ref(false)
const blockWordList = computed(() => bannedWordItems.value.filter((row) => row.level !== 'warn').map((row) => row.word))
const warnWordList = computed(() => bannedWordItems.value.filter((row) => row.level === 'warn').map((row) => row.word))
const formRef = ref<FormInstance>()

const form = reactive({
  id: 0,
  name: '',
  categoryKey: '',
  farmerId: 0,
  farmerName: '',
  priceFen: 0,
  /** 售价输入（元字符串）：不用 el-input-number 自动取整，超过两位小数要显式报错 */
  priceInput: '',
  stock: 0,
  /** 库存输入（整数字符串）：1.5 / -1 必须显式报错，不能静默取整 */
  stockInput: '',
  weightG: 0,
  description: '',
  onBehalfReason: '',
  goodsType: 1,
  licenseType: '',
  licenseUrl: '',
  licenseIssuer: '',
  farmerQualificationId: 0,
  qualificationStatus: '',
  qualificationValidTo: '',
  qualificationNo: '',
  qualificationReusable: false,
  qualificationRequired: false,
  qualificationLoading: false,
  primaryVideoId: 0,
  /** 平台下架原因 / 整改建议：仅用于页面顶部橙条展示（只读回显，不参与提交） */
  offlineReason: '',
  offlineSuggestion: '',
  offlineTime: '',
  /** 统一媒体列表：图片 + 视频按同一顺序进详情页轮播（顺序 = 买家首屏顺序） */
  media: [] as GoodsMediaItem[],
  specs: ['默认'] as string[],
  skus: [] as SkuRow[],
})

/** 商品表单选项（商品性质/资质类型/加工食品开关） */
const goodsTypes = ref<{ key: number; code?: string; name: string }[]>([
  { key: 1, code: 'primary', name: '生鲜 / 初级农产品' },
  { key: 2, code: 'processed_food', name: '加工食品' },
  { key: 3, code: 'craft', name: '工艺品 / 手工作品' },
])
const licenseTypes = ref<{ key: string; name: string }[]>([])
const allowProcessedFood = ref(false)
const categoriesByNature = ref<Record<string, { categoryKey: string; name: string }[]>>(CATEGORIES_BY_NATURE)
const availableCategories = computed(() => {
  const code = goodsTypes.value.find((x) => x.key === form.goodsType)?.code
    ?? (form.goodsType === 2 ? 'processed_food' : form.goodsType === 3 ? 'craft' : 'primary')
  return categoriesByNature.value[code] ?? []
})
const selectedFarmerId = computed(() =>
  form.farmerId || farmers.value.find((row) => row.name === form.farmerName)?.id || 0,
)

/** 商家身份：商家给自己的货改价不算「代改」，也不该被农户归属卡住 */
const isMerchant = computed(() => user.isMerchant)

/** 编辑已归属农户的商品 = 代改：需要独立权限，并强制写原因（仅平台视角） */
const isFarmerGoods = computed(() => !isMerchant.value && form.id > 0 && form.farmerId > 0)
const canOnBehalf = computed(() => user.hasPerm(PERM.GOODS_ONBEHALF))

/** 名称里命中的违禁词：直接展示在输入框下方，提交前就能看见 */
/** 名称命中词：block 红字拦截，warn 橙字提示但允许确认保存 */
const nameBannedHits = computed(() => {
  const hits: Array<{ word: string; level: 'block' | 'warn' }> = []
  findBannedWords(form.name, blockWordList.value, !bannedWordsLoaded.value)
    .forEach((word) => hits.push({ word, level: 'block' }))
  findBannedWords(form.name, warnWordList.value, false)
    .forEach((word) => hits.push({ word, level: 'warn' }))
  return hits
})

/** 名称命中里是否有拦截级词：决定提示语用红还是橙 */
const nameHasBlockHit = computed(() => nameBannedHits.value.some((hit) => hit.level === 'block'))

/** 当前商品性质的展示名（用于「加工食品资质」卡片的说明文案） */
const currentNatureName = computed(() =>
  goodsTypes.value.find((t) => t.key === form.goodsType)?.name ?? '—',
)

/** 加工食品资质当前态文案：非加工食品无需资质；加工食品走三态（查询中 / 已复用 / 需上传） */
const qualificationText = computed(() => {
  if (form.goodsType !== 2) return `该商品性质为${currentNatureName.value}，无需上传资质`
  if (form.qualificationLoading) return '正在查询农户资质…'
  if (form.qualificationReusable) {
    const status = form.qualificationStatus === 'approved' ? '审核通过' : (form.qualificationStatus || '已提交')
    return `已复用农户资质（${status}${form.qualificationValidTo ? '，有效期至 ' + form.qualificationValidTo : ''}）`
  }
  if (!selectedFarmerId.value) return '先选择关联农户，系统会自动匹配可复用资质'
  return '该农户没有可复用资质，需在本页上传资质图片与有效期'
})

/**
 * 发布检查清单：纯前端体检，只做提示不阻断保存。
 * 状态：ok（绿勾）/ warn（橙叹号），与设计稿 A01 右栏一致。
 */
const publishChecks = computed<Array<{ state: 'ok' | 'warn'; text: string }>>(() => {
  const items: Array<{ state: 'ok' | 'warn'; text: string }> = []
  const nameOk = !!form.name.trim() && !nameHasBlockHit.value
  items.push({ state: nameOk ? 'ok' : 'warn', text: nameOk ? '商品名称符合规范' : '商品名称未填写或含违规词' })
  items.push({ state: form.categoryKey ? 'ok' : 'warn', text: form.categoryKey ? '商品分类已选择' : '商品分类未选择' })
  const farmerOk = isMerchant.value || !!form.farmerId
  items.push({ state: farmerOk ? 'ok' : 'warn', text: farmerOk ? '已关联农户' : '未关联农户' })
  const descOk = form.description.trim().length >= 20
  items.push({ state: descOk ? 'ok' : 'warn', text: descOk ? '商品简介已填写卖点' : '商品简介未填写卖点' })
  const mediaOk = form.media.some((m) => m.type === 'image' && !!m.url)
  items.push({ state: mediaOk ? 'ok' : 'warn', text: mediaOk ? '已上传商品图片' : '未上传商品图片' })
  return items
})
const publishWarnCount = computed(() => publishChecks.value.filter((item) => item.state === 'warn').length)

/**
 * 字段级校验：
 * 必填项一次性标红，不再「补一个再弹下一个」；价格/库存用字符串输入，
 * 9.999 / 1.5 / -1 都会在字段下方给出明确原因，而不是被静默改值。
 */
const rules = computed<FormRules>(() => ({
  name: [{
    validator: (_rule: unknown, value: unknown, callback: (error?: string | Error) => void) => {
      const message = checkName(String(value || ''), blockWordList.value, !bannedWordsLoaded.value)
      message ? callback(new Error(message)) : callback()
    },
    trigger: 'blur',
  }],
  goodsType: [{ required: true, message: '请选择商品性质', trigger: 'change' }],
  categoryKey: [{
    validator: (_rule: unknown, value: unknown, callback: (error?: string | Error) => void) => {
      const key = String(value || '')
      if (!key) return callback(new Error('请选择与商品性质匹配的商品分类'))
      if (!availableCategories.value.some((c) => c.categoryKey === key)) {
        return callback(new Error('当前商品性质下没有这个分类，请重新选择'))
      }
      callback()
    },
    trigger: 'change',
  }],
  farmerId: [{
    validator: (_rule: unknown, _value: unknown, callback: (error?: string | Error) => void) => {
      if (isMerchant.value) return callback()
      if (!form.farmerId) return callback(new Error('请选择关联的助残农户（仅可选择已认证农户）'))
      callback()
    },
    trigger: 'change',
  }],
  priceInput: [{
    validator: (_rule: unknown, value: unknown, callback: (error?: string | Error) => void) => {
      const parsed = parsePriceInput(String(value == null ? '' : value))
      parsed.ok ? callback() : callback(new Error(parsed.message))
    },
    trigger: 'blur',
  }],
  stockInput: [{
    validator: (_rule: unknown, value: unknown, callback: (error?: string | Error) => void) => {
      const parsed = parseStockInput(String(value == null ? '' : value))
      parsed.ok ? callback() : callback(new Error(parsed.message))
    },
    trigger: 'blur',
  }],
  media: [{
    validator: (_rule: unknown, _value: unknown, callback: (error?: string | Error) => void) => {
      const hasImage = form.media.some((m) => m.type === 'image' && !!m.url)
      hasImage ? callback() : callback(new Error('请至少上传一张商品图片'))
    },
    trigger: 'change',
  }],
  onBehalfReason: [{
    validator: (_rule: unknown, _value: unknown, callback: (error?: string | Error) => void) => {
      if (isFarmerGoods.value && form.onBehalfReason.trim().length < 4) {
        return callback(new Error('请填写代改原因（至少 4 个字）'))
      }
      callback()
    },
    trigger: 'blur',
  }],
}))

/** 单件重量以克存储，表单按设计稿用 kg 展示/输入（0.5 kg ↔ 500 g），仅影响展示层 */
const weightKg = computed(() => {
  const g = Number(form.weightG || 0)
  return g ? String(Number((g / 1000).toFixed(3))) : ''
})

/**
 * QA 严重项：多规格商品的真实库存 = 各 SKU 库存之和（服务端 goodsSku.js:86 就这么覆盖的）。
 * 表单顶部的「库存」框对这类商品是无效输入，这里显式展示汇总值。
 */
const skuStockTotal = computed(() =>
  form.skus.reduce((sum, s) => sum + (Number(s.stock) || 0), 0),
)

function onWeightInput(raw: string | number): void {
  const text = String(raw == null ? '' : raw).trim()
  if (!text) {
    form.weightG = 0
    return
  }
  const num = Number(text)
  if (!Number.isFinite(num) || num < 0) return
  form.weightG = Math.round(num * 1000)
}

const newSpec = ref('')

function addSpec(): void {
  const v = newSpec.value.trim()
  if (!v) return
  if (form.specs.includes(v)) {
    ElMessage.warning('该规格已存在')
    return
  }
  if (form.specs.length === 1 && form.specs[0] === '默认') form.specs = []
  form.specs.push(v)
  newSpec.value = ''
}

function removeSpec(v: string): void {
  form.specs = form.specs.filter((s) => s !== v)
  form.skus = form.skus.filter((s) => s.spec !== v)
  if (!form.specs.length) form.specs = ['默认']
}

/** 「切换为加工食品 / 切换为工艺品」：只改性质，分类清空由下方 watch 统一处理 */
function switchNature(target: number): void {
  form.goodsType = target
}

async function loadOptions(): Promise<void> {
  try {
    const o = await goodsApi.options()
    if (o.goodsTypes?.length) goodsTypes.value = o.goodsTypes
    licenseTypes.value = o.licenseTypes || []
    categoriesByNature.value = o.categoriesByNature || categoriesByNature.value
    allowProcessedFood.value = !!o.allowProcessedFood
  } catch {
    // 选项拉不到时保留本地兜底，不阻断编辑
  }
}

async function loadDetail(): Promise<void> {
  const id = goodsId.value
  if (!id) return
  const seq = ++detailSeq
  loading.value = true
  try {
    const d = await goodsApi.detail(id)
    // 路由切换后旧请求可能晚到：只允许当前路由的最新请求写表单
    if (seq !== detailSeq || id !== goodsId.value) return
    form.id = d.id
    form.name = d.name
    form.categoryKey = d.categoryKey
    form.farmerId = d.farmerId || 0
    form.farmerName = d.farmerName
    form.priceFen = d.priceFen
    form.priceInput = (Number(d.priceFen || 0) / 100).toFixed(2)
    form.stock = d.stock
    form.stockInput = String(Number(d.stock || 0))
    form.weightG = (d as { weightG?: number }).weightG || 0
    form.description = d.description
    form.goodsType = Number(d.goodsType || 1)
    form.licenseType = d.licenseType || ''
    form.licenseUrl = d.licenseUrl || ''
    form.licenseIssuer = d.licenseIssuer || ''
    form.primaryVideoId = d.primaryVideoId || 0
    // 下架信息只做顶部警示条回显（原因 + 整改建议），不参与保存
    form.offlineReason = d.offlineReason || ''
    form.offlineSuggestion = d.offlineSuggestion || ''
    form.offlineTime = d.offlineTime || ''
    // 统一媒体：服务端已按旧字段推导（老商品）或返回 goods_media 行（新商品）
    form.media = (d.media || []).map((m) => ({ ...m }))
    form.specs = d.specs?.length ? [...d.specs] : ['默认']
    form.skus = (d.skus ?? []).map((s: SkuItem) => ({
      skuId: s.skuId,
      spec: s.spec,
      priceFen: s.priceFen,
      stock: s.stock,
    }))
  } catch (e) {
    const err = e as { code?: number; status?: number; response?: { status?: number } }
    if (seq === detailSeq && (err.code === 40302 || err.status === 403 || err.response?.status === 403)) {
      ElMessage.error('无权查看该商品')
      router.replace('/403')
      return
    }
    throw e
  } finally {
    if (seq === detailSeq) loading.value = false
  }
}

async function loadBannedWords(): Promise<void> {
  try {
    const all: BannedWordItem[] = []
    let pageNum = 1
    while (pageNum <= 50) {
      const res = await goodsApi.bannedWords({ enabled: 1, pageNum, pageSize: BIZ.MAX_PAGE_SIZE })
      const rows = res.list || []
      all.push(...rows)
      if (!rows.length || all.length >= Number(res.total || 0)) break
      pageNum += 1
    }
    bannedWordItems.value = all
    bannedWordsLoaded.value = true
  } catch {
    // 词库拉不到时仍用内置起步词库做预检，服务端仍是最终防线
    bannedWordItems.value = []
  }
}

async function loadFarmers(): Promise<void> {
  if (isMerchant.value) return
  const all: FarmerListItem[] = []
  let pageNum = 1
  while (pageNum <= 50) {
    const res = await farmerApi.list({ certStatus: 1, pageNum, pageSize: BIZ.MAX_PAGE_SIZE })
    const rows = res.list || []
    all.push(...rows)
    if (!rows.length || all.length >= Number(res.total || 0)) break
    pageNum += 1
  }
  farmers.value = all
}

async function loadQualificationContext(): Promise<void> {
  if (form.goodsType !== 2 || !selectedFarmerId.value || !form.categoryKey) {
    form.qualificationRequired = false
    form.qualificationReusable = false
    form.farmerQualificationId = 0
    return
  }
  form.qualificationLoading = true
  try {
    const ctx = await goodsApi.qualificationContext({
      farmerId: selectedFarmerId.value,
      goodsType: form.goodsType,
      categoryKey: form.categoryKey,
    })
    form.qualificationRequired = ctx.required
    form.qualificationReusable = ctx.reusable
    form.farmerQualificationId = ctx.farmerQualificationId || ctx.qualifications?.[0]?.qualificationId || 0
    form.qualificationStatus = ctx.status || ctx.qualifications?.[0]?.status || ''
    form.qualificationValidTo = ctx.validTo || ctx.qualifications?.[0]?.validTo || ''
    form.qualificationNo = ctx.certificateNo || ''
  } catch {
    form.qualificationRequired = true
    form.qualificationReusable = false
    form.farmerQualificationId = 0
  } finally {
    form.qualificationLoading = false
  }
}

watch(
  () => [selectedFarmerId.value, form.goodsType, form.categoryKey],
  () => {
    if (!availableCategories.value.some((x) => x.categoryKey === form.categoryKey)) {
      form.categoryKey = ''
    }
    loadQualificationContext()
  },
)

// 同一路由组件承载 /goods/edit/:id 的新增/编辑两种数据，切换 id 时必须重新装载并作废旧请求
watch(goodsId, async (id) => {
  detailSeq += 1
  formRef.value?.resetFields?.()
  form.id = 0
  loading.value = false
  if (id) await runLoad(() => loadDetail())
})

async function save(): Promise<void> {
  if (saving.value) return
  saving.value = true
  try {
    await saveInternal()
  } finally {
    saving.value = false
  }
}

async function saveInternal(): Promise<void> {
  if (Number(form.id || 0) !== Number(goodsId.value || 0)) {
    ElMessage.warning('页面已切换商品，请确认当前内容后再保存')
    return
  }
  // 字段级校验：一次把所有必填/格式错误标在字段下方（不再逐项弹 toast）
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) {
    const firstError = document.querySelector('.el-form-item.is-error')
    if (firstError && firstError.scrollIntoView) {
      firstError.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
    return
  }
  const priceParsed = parsePriceInput(form.priceInput)
  const stockParsed = parseStockInput(form.stockInput)
  /*
   * QA 严重项：多规格商品的库存以 SKU 汇总为准（服务端 goodsSku.js:86 会覆盖 goods.stock），
   * 顶部「库存」框此时已禁用，不该因为它是空/旧值就拦住保存。
   */
  const hasSkus = form.skus.length > 0
  if (!priceParsed.ok || (!hasSkus && !stockParsed.ok)) return
  form.priceFen = priceParsed.fen
  if (!hasSkus) form.stock = stockParsed.value
  // 逐 SKU 独立定价：行内价格非法（0/三位小数）时先拦在前端
  const badSku = form.skus.find((s) => !(Number(s.priceFen) > 0))
  if (badSku) {
    ElMessage.warning(`「${badSku.spec}」的价格不合法，请检查规格价格`)
    return
  }
  const badStockSku = form.skus.find((s) => !Number.isInteger(Number(s.stock)) || Number(s.stock) < 0)
  if (badStockSku) {
    ElMessage.warning(`「${badStockSku.spec}」的库存必须是非负整数`)
    return
  }

  if (form.goodsType === 2 && !allowProcessedFood.value) {
    ElMessage.warning('加工食品暂未开放，当前只支持生鲜/初级农产品与工艺品')
    return
  }
  if (
    form.goodsType === 2 &&
    !form.qualificationReusable &&
    (!form.licenseUrl || !form.licenseType || !form.qualificationValidTo)
  ) {
    ElMessage.warning('该农户没有可复用资质，请上传资质类型、图片和有效期')
    return
  }
  if (isFarmerGoods.value && !canOnBehalf.value) {
    ElMessage.warning('编辑农户商品需要「代改」权限，请联系管理员授权')
    return
  }
  const mediaImages = form.media.filter((m) => m.type === 'image')
  // 只有转码完成的视频才能保存为已发布媒体（方案 §五）
  const pendingVideo = form.media.find((m) => m.type === 'video' && (m.status !== 'ready' || !m.url))
  if (pendingVideo) {
    ElMessage.warning(`商品视频还在转码中（${pendingVideo.statusText || pendingVideo.status}），完成后才能保存`)
    return
  }
  const cover = mediaImages.find((m) => m.role === 'cover') || mediaImages[0]
  const video = form.media.find((m) => m.type === 'video' && m.status === 'ready' && m.url)

  /*
   * warn 级别违禁词：只提示，不阻断。把名称/简介/规格名一起过一遍，
   * 确认后继续保存；取消则留在表单里修改。
   */
  const warnText = [form.name, form.description, ...form.specs, ...form.skus.map((s) => s.spec)]
    .join('\n').toLowerCase()
  const warnHits = warnWordList.value.filter((word) => warnText.includes(String(word).toLowerCase()))
  if (warnHits.length) {
    try {
      await ElMessageBox.confirm(
        `商品文案包含提示词：${warnHits.join('、')}。平台仅作提醒，确认仍要保存吗？`,
        '违禁词提示',
        { type: 'warning', confirmButtonText: '确认保存', cancelButtonText: '返回修改' },
      )
    } catch {
      return
    }
  }

  saving.value = true
  try {
    const selectedFarmer = farmers.value.find((f) => f.id === selectedFarmerId.value)
    await goodsApi.save({
      id: form.id,
      name: form.name.trim(),
      categoryKey: form.categoryKey,
      farmerName: isMerchant.value ? '' : (selectedFarmer?.name || form.farmerName),
      farmerId: isMerchant.value ? undefined : selectedFarmerId.value,
      priceFen: form.priceFen,
      stock: form.stock,
      weightG: form.weightG,
      // 旧字段继续下发：服务端保持它们与 media 同步，列表/分享/旧客户端不受影响
      image: cover.url,
      images: mediaImages.map((m) => m.url),
      videoUrl: video ? video.url : '',
      videoPoster: video ? video.posterUrl : '',
      // 统一媒体列表：顺序即买家详情页轮播顺序
      media: form.media.map((m, i) => ({
        id: m.id || undefined,
        type: m.type,
        role: m.type === 'video' ? 'product_video' : m.role || 'gallery',
        url: m.url,
        posterUrl: m.posterUrl,
        sort: i * 10,
      })),
      goodsType: form.goodsType,
      licenseType: form.goodsType === 2 ? form.licenseType : '',
      licenseUrl: form.goodsType === 2 ? form.licenseUrl : '',
      licenseIssuer: form.goodsType === 2 ? form.licenseIssuer : '',
      farmerQualificationId: form.qualificationReusable ? form.farmerQualificationId : undefined,
      qualificationNo: form.goodsType === 2 ? form.qualificationNo : '',
      qualificationValidTo: form.goodsType === 2 ? form.qualificationValidTo : '',
      primaryVideoId: form.primaryVideoId,
      specs: form.specs,
      // 逐 SKU 价格/库存：不传的话后端会按统一价格重建，运营改完等于没改
      skus: form.skus.map((s) => ({
        skuId: s.skuId,
        spec: s.spec,
        priceFen: s.priceFen,
        stock: s.stock,
      })),
      onBehalfReason: isFarmerGoods.value ? form.onBehalfReason.trim() : '',
    })
    ElMessage.success(form.id ? '已保存' : '已新增（默认下架，需显式上架）')
    router.push('/goods')
  } finally {
    saving.value = false
  }
}

/**
 * AI 生成 / 润色商品助残故事（需求4）
 *
 * 农户填不动「产地、工艺、助残故事说明」这类宣传语，点一下就能拿到一段初稿，
 * 再自己改两句就成。回填前必须二次确认 —— 用户已经写好的内容不能被悄悄覆盖。
 */
const aiGenerating = ref(false)

async function onAiStory(): Promise<void> {
  if (aiGenerating.value) return
  const farmer = farmers.value.find((f) => f.name === form.farmerName)
  const category = CATEGORIES.find((c) => c.categoryKey === form.categoryKey)

  if (form.description.trim()) {
    try {
      await ElMessageBox.confirm(
        '文本框里已有内容，生成后会覆盖它。确定要用 AI 重新生成吗？',
        'AI 生成商品故事',
        { type: 'warning', confirmButtonText: '覆盖生成', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }

  aiGenerating.value = true
  try {
    const res = await aiApi.goodsStory({
      goodsName: form.name.trim(),
      categoryKey: form.categoryKey,
      categoryName: category?.name,
      farmerName: form.farmerName || farmer?.name,
      farmerRegion: dedupeRegionText(farmer?.region),
      disabilityType: (farmer as { disabilityType?: string } | undefined)?.disabilityType,
      businessType: (farmer as { businessType?: string } | undefined)?.businessType,
      highlights: form.description.trim(),
    })
    if (!res?.text) {
      ElMessage.error('AI 未能生成内容，请稍后重试')
      return
    }
    // 回填到文本域，保留二次编辑（不做只读、不自动提交）
    form.description = res.text
    if (res.degraded) {
      ElMessage.info(res.reason || 'AI 未配置，已使用模板文案')
    } else {
      ElMessage.success('已生成，可继续修改')
    }
  } catch {
    ElMessage.error('AI 生成失败，请稍后重试')
  } finally {
    aiGenerating.value = false
  }
}

/** 删除：误建 / 过期下架的商品，商家能自己清掉，不用找运营 */
async function removeGoods(): Promise<void> {
  if (!form.id) return
  try {
    await ElMessageBox.confirm(
      `确认删除「${form.name}」？卖出过的商品不能删除，只能保持下架。`,
      '删除商品',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  await goodsApi.remove(form.id)
  ElMessage.success('已删除')
  router.push('/goods')
}

onMounted(async () => {
  await runLoad(() => Promise.all([loadOptions(), loadFarmers(), loadDetail(), loadBannedWords()]))
})
</script>

<template>
  <div v-loading="loading" class="page">
    <!-- 页头：标题独立成行，右侧「返回 / 删除 / 保存」 -->
    <div class="page-hd">
      <h1 class="page-title">{{ form.id ? '编辑商品' : '新增商品' }}</h1>
      <div class="spacer" />
      <el-button @click="router.back()">返回</el-button>
      <el-button v-if="form.id" v-perm="PERM.GOODS_SAVE" class="btn-del" @click="removeGoods">删除</el-button>
      <el-button type="primary" v-perm="PERM.GOODS_SAVE" :loading="saving" :disabled="isFarmerGoods && !canOnBehalf" @click="save">保存</el-button>
    </div>

    <!-- 平台下架警示条（原因 + 整改建议，只读回显） -->
    <div v-if="form.offlineReason" class="warn-bar">
      <el-icon class="wb-ic"><WarningFilled /></el-icon>
      <div class="wb-text">
        <b>平台已下架该商品</b>，原因：{{ form.offlineReason }}。整改建议：
        {{ form.offlineSuggestion || '—' }}。
      </div>
    </div>

    <!-- 代改提示 / 无权代改 -->
    <el-alert
      v-if="isFarmerGoods"
      :type="canOnBehalf ? 'info' : 'error'"
      :closable="false"
      show-icon
      :title="canOnBehalf ? '你正在代农户修改商品' : '没有代改权限，无法保存'"
      :description="canOnBehalf
        ? '改动会连同代改原因、操作人一起写入操作日志，农户侧可追溯。'
        : '编辑已归属农户的商品需要 goods:goods:onbehalf，请联系管理员在角色权限里授权。'"
    />

    <el-form ref="formRef" :model="form" :rules="rules" label-position="top" class="edit-form">
      <div class="edit-grid">
        <!-- ===================== 左栏 ===================== -->
        <div class="col-main">
          <!-- 基本信息 -->
          <PanelCard title="基本信息">
            <el-form-item v-if="isFarmerGoods" label="代改原因" prop="onBehalfReason" required>
              <el-input
                v-model="form.onBehalfReason"
                type="textarea"
                :rows="2"
                maxlength="100"
                show-word-limit
                placeholder="如：农户电话要求改价 / 运营核对规格后修正"
              />
            </el-form-item>

            <el-form-item label="商品名称" prop="name" required>
              <el-input v-model="form.name" placeholder="如：高山有机番茄 3斤装" maxlength="30" />
              <div class="field-foot">
                <div v-if="nameBannedHits.length" class="field-note" :class="nameHasBlockHit ? 'note-red' : 'note-amber'">
                  检测到{{ nameHasBlockHit ? '拦截词' : '提示词' }}：
                  <b v-for="w in nameBannedHits" :key="w.word">{{ w.word }}</b>
                </div>
                <span class="counter">{{ form.name.length }}/30</span>
              </div>
            </el-form-item>

            <div class="grid-3">
              <el-form-item label="商品性质" prop="goodsType" required>
                <el-select v-model="form.goodsType" class="w-full">
                  <el-option
                    v-for="t in goodsTypes"
                    :key="t.key"
                    :label="t.name + (t.key === 2 && !allowProcessedFood ? '（暂未开放）' : '')"
                    :value="t.key"
                    :disabled="t.key === 2 && !allowProcessedFood"
                  />
                </el-select>
              </el-form-item>

              <el-form-item label="商品分类" prop="categoryKey" required>
                <el-select v-model="form.categoryKey" placeholder="请选择匹配分类" class="w-full">
                  <el-option v-for="c in availableCategories" :key="c.categoryKey" :label="c.name" :value="c.categoryKey" />
                </el-select>
              </el-form-item>

              <el-form-item v-if="!isMerchant" label="关联农户" prop="farmerId" required>
                <el-select v-model="form.farmerId" filterable placeholder="仅可选已认证农户" class="w-full">
                  <el-option v-for="f in farmers" :key="f.id" :label="`${f.name}（${dedupeRegionText(f.region)}） #${f.id}`" :value="f.id" />
                </el-select>
              </el-form-item>
            </div>

            <div class="grid-3">
              <el-form-item label="售价（元）" prop="priceInput" required>
                <el-input v-model="form.priceInput" placeholder="0.00" />
              </el-form-item>

              <!--
                QA 严重项：服务端 goodsSku.rebuild 在有 SKU 时用「SKU 库存之和」覆盖 goods.stock
                （goodsSku.js:86），所以这里填的库存对多规格商品是无效输入 ——
                运营改完以为改了总库存，实际被 SKU 汇总盖掉。
                多规格时禁用并显示 SKU 汇总，把口径指到下面的规格表。
              -->
              <el-form-item label="库存" prop="stockInput" :required="!form.skus.length">
                <el-input
                  v-model="form.stockInput"
                  :disabled="form.skus.length > 0"
                  :placeholder="form.skus.length ? '由规格库存自动汇总' : '0'"
                />
                <div v-if="form.skus.length" class="text-dim sku-stock-hint">
                  共 {{ skuStockTotal }} 件（等于下方各规格库存之和，改这里不生效）
                </div>
              </el-form-item>

              <el-form-item label="单件重量（kg）">
                <el-input
                  :model-value="weightKg"
                  placeholder="0.5"
                  @update:model-value="onWeightInput"
                />
              </el-form-item>
            </div>

            <el-form-item label="商品简介" class="desc-item">
              <div class="desc-box">
                <div class="desc-bar">
                  <el-button size="small" :loading="aiGenerating" @click="onAiStory">
                    ✨ AI 智能生成
                  </el-button>
                </div>
                <el-input
                  v-model="form.description"
                  type="textarea"
                  :rows="4"
                  maxlength="300"
                  placeholder="产地、工艺、助残故事说明等"
                />
                <div class="field-foot">
                  <span class="text-dim desc-hint">AI 会基于农户地区、残疾类型与经营品类生成初稿，可继续修改</span>
                  <span class="counter">{{ form.description.length }}/300</span>
                </div>
              </div>
            </el-form-item>
          </PanelCard>

          <!-- 图片与视频 -->
          <PanelCard title="图片与视频">
            <el-form-item prop="media" class="media-item">
              <GoodsMediaEditor v-model="form.media" :goods-id="form.id" :max-images="6" />
            </el-form-item>
          </PanelCard>

          <!-- 规格与价格库存 -->
          <PanelCard title="规格与价格库存">
            <div class="spec-row">
              <span class="spec-label">规格模板：</span>
              <el-tag
                v-for="s in form.specs"
                :key="s"
                closable
                :disable-transitions="true"
                @close="removeSpec(s)"
              >
                {{ s }}
              </el-tag>
              <span v-if="!form.specs.length" class="text-dim">暂无规格</span>
              <el-input
                v-model="newSpec"
                size="small"
                class="spec-input"
                placeholder="新增规格，如 5斤装"
                @keyup.enter="addSpec"
              />
              <el-button size="small" @click="addSpec">＋ 添加规格</el-button>
            </div>
            <SkuEditor v-model="form.skus" :spec-options="form.specs" />
          </PanelCard>
        </div>

        <!-- ===================== 右栏 ===================== -->
        <div class="col-side">
          <!-- 加工食品资质 -->
          <PanelCard title="加工食品资质">
            <div class="qual-state">
              <el-icon class="qual-ic"><Document /></el-icon>
              <div class="qual-text">{{ qualificationText }}</div>
            </div>

            <template v-if="form.goodsType === 2">
              <el-alert
                v-if="form.qualificationLoading"
                type="info"
                title="正在查询农户资质…"
                :closable="false"
                show-icon
              />
              <el-alert
                v-else-if="form.qualificationReusable"
                type="success"
                title="已复用农户资质，无需重复上传"
                :description="`${form.qualificationStatus === 'approved' ? '审核通过' : form.qualificationStatus}${form.qualificationValidTo ? '，有效期至 ' + form.qualificationValidTo : ''}`"
                :closable="false"
                show-icon
              />
              <template v-else>
                <el-form-item label="资质类型" required>
                  <el-select v-model="form.licenseType" class="w-full">
                    <el-option v-for="t in licenseTypes" :key="t.key" :label="t.name" :value="t.key" />
                  </el-select>
                </el-form-item>
                <el-form-item label="资质图片" required>
                  <ImageUploader v-model="form.licenseUrl" :width="160" :height="120" scene="license" hint="食品生产、小作坊或食品经营资质，单张 ≤2MB" />
                </el-form-item>
                <el-form-item label="资质有效期" required>
                  <el-input v-model="form.qualificationValidTo" placeholder="YYYY-MM-DD" />
                </el-form-item>
                <el-form-item label="证书编号">
                  <el-input v-model="form.qualificationNo" maxlength="64" />
                </el-form-item>
                <el-form-item label="出具主体">
                  <el-input v-model="form.licenseIssuer" maxlength="60" placeholder="如：XX 市场监督管理局" />
                </el-form-item>
              </template>
            </template>

            <div class="qual-actions">
              <el-button
                v-if="form.goodsType !== 2"
                :disabled="!allowProcessedFood"
                @click="switchNature(2)"
              >
                切换为加工食品
              </el-button>
              <el-button v-else @click="switchNature(3)">切换为工艺品手作</el-button>
            </div>
          </PanelCard>

          <!-- 发布检查 -->
          <PanelCard title="发布检查">
            <ul class="checks">
              <li v-for="c in publishChecks" :key="c.text" class="check" :class="c.state">
                <el-icon class="ck-ic">
                  <CircleCheckFilled v-if="c.state === 'ok'" />
                  <WarningFilled v-else />
                </el-icon>
                <span>{{ c.text }}</span>
              </li>
            </ul>
            <div class="check-tip">
              <el-icon class="tip-ic"><InfoFilled /></el-icon>
              <span>
                请完善上述问题后再发布，可提升商品曝光与转化<span v-if="publishWarnCount">（还有 {{ publishWarnCount }} 项待完善）</span>。
              </span>
            </div>
          </PanelCard>
        </div>
      </div>
    </el-form>
  </div>
</template>

<style scoped lang="scss">
/* ---------------- 页头 ---------------- */
.page-hd {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
}

.page-title {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: var(--fw-bold);
  line-height: 1.2;
  color: var(--ink);
  letter-spacing: 0.01em;
}

.page-hd .spacer {
  flex: 1;
}

/* 删除：红描边次按钮（不是实心危险按钮） */
.btn-del {
  color: var(--red);
  border-color: hsl(0 72% 51% / 0.45);

  &:hover {
    color: var(--red);
    background: var(--red-100);
    border-color: hsl(0 72% 51% / 0.6);
  }
}

/* ---------------- 下架警示条（橙色） ---------------- */
.warn-bar {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 14px;
  border: 1px solid hsl(38 92% 84%);
  border-radius: var(--radius-md);
  background: var(--amber-100);
  color: var(--amber-700);
  font-size: 13px;
  line-height: 1.6;
}

.wb-ic {
  flex: none;
  margin-top: 2px;
  font-size: 15px;
  color: var(--amber-500);
}

.wb-text b {
  font-weight: 600;
}

/* ---------------- 两栏网格（左 1fr / 右 320px） ---------------- */
.edit-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 16px;
  align-items: start;
}

.col-main,
.col-side {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

@media (max-width: 1180px) {
  .edit-grid {
    grid-template-columns: 1fr;
  }
}

/* ---------------- 表单排版（标签在字段上方） ---------------- */
.edit-form {
  :deep(.el-form-item) {
    margin-bottom: 14px;
  }

  :deep(.el-form-item__label) {
    padding-bottom: 4px;
    font-size: 13px;
    font-weight: 500;
    line-height: 1.4;
    color: var(--ink-2);
  }

  :deep(.el-form-item.is-error .el-form-item__label) {
    color: var(--red);
  }
}

.grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 900px) {
  .grid-3 {
    grid-template-columns: 1fr;
  }
}

.w-full {
  width: 100%;
}

/* 字段下方的命中/校验提示 + 字数 */
.field-foot {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  margin-top: 4px;
}

.field-note {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;

  b {
    margin-right: 4px;
    font-weight: 600;
  }

  &.note-red {
    color: var(--red);
  }

  &.note-amber {
    color: var(--amber-500);
  }
}

.counter {
  flex: none;
  margin-left: auto;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

.desc-hint {
  font-size: 12px;
  line-height: 1.5;
}

/* ---------------- 商品简介 ---------------- */
.desc-box {
  width: 100%;
}

.desc-bar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 6px;
}

.desc-item {
  margin-bottom: 0;
}

/* ---------------- 图片与视频 ---------------- */
.media-item {
  margin-bottom: 0;

  :deep(.el-form-item__content) {
    display: block;
  }
}

.foot-tip {
  width: 100%;
  margin-top: 10px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-3);
}

/* ---------------- 规格模板 ---------------- */
.spec-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.spec-label {
  font-size: 13px;
  color: var(--ink-2);
}

.spec-input {
  width: 160px;
}

/* ---------------- 右栏：资质 ---------------- */
.qual-state {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--bg);
}

.qual-ic {
  flex: none;
  margin-top: 2px;
  font-size: 16px;
  color: var(--ink-3);
}

.qual-text {
  font-size: 13px;
  line-height: 1.6;
  color: var(--ink-2);
}

.qual-actions {
  display: flex;
  justify-content: center;
  margin-top: 4px;
}

/* ---------------- 右栏：发布检查 ---------------- */
.checks {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 13px;
  line-height: 1.5;

  &.ok {
    color: var(--ink);

    .ck-ic {
      color: var(--green-500);
    }
  }

  &.warn {
    color: var(--ink-2);

    .ck-ic {
      color: var(--amber-500);
    }
  }
}

.ck-ic {
  flex: none;
  margin-top: 2px;
  font-size: 15px;
}

.check-tip {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 14px;
  padding: 10px 12px;
  border: 1px solid hsl(213 94% 90%);
  border-radius: var(--radius-md);
  background: var(--blue-100);
  color: var(--blue);
  font-size: 12px;
  line-height: 1.6;
}

.tip-ic {
  flex: none;
  margin-top: 2px;
  font-size: 14px;
}
</style>
