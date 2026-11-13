<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { goodsApi, type SkuItem, type GoodsMediaItem } from '@/api/goods'
import { farmerApi, type FarmerListItem } from '@/api/farmer'
import { CATEGORIES_BY_NATURE, PERM } from '@/config/constants'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import ImageUploader from '@/components/ImageUploader.vue'
import GoodsMediaEditor from '@/components/GoodsMediaEditor.vue'
import SkuEditor, { type SkuRow } from '@/components/SkuEditor.vue'

const route = useRoute()
const router = useRouter()
const user = useUserStore()

const goodsId = computed(() => {
  const id = route.params.id
  return id ? Number(id) : 0
})

const loading = ref(false)
const saving = ref(false)
const farmers = ref<FarmerListItem[]>([])

const form = reactive({
  id: 0,
  name: '',
  categoryKey: '',
  farmerId: 0,
  farmerName: '',
  priceFen: 0,
  stock: 0,
  weightG: 0,
  description: '',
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
const onBehalfReason = ref('')

const priceYuan = computed({
  get: () => Number((form.priceFen / 100).toFixed(2)),
  set: (v: number) => {
    form.priceFen = Math.round((v || 0) * 100)
  },
})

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
  if (!goodsId.value) return
  loading.value = true
  try {
    const d = await goodsApi.detail(goodsId.value)
    form.id = d.id
    form.name = d.name
    form.categoryKey = d.categoryKey
    form.farmerId = d.farmerId || 0
    form.farmerName = d.farmerName
    form.priceFen = d.priceFen
    form.stock = d.stock
    form.weightG = (d as { weightG?: number }).weightG || 0
    form.description = d.description
    form.goodsType = Number(d.goodsType || 1)
    form.licenseType = d.licenseType || ''
    form.licenseUrl = d.licenseUrl || ''
    form.licenseIssuer = d.licenseIssuer || ''
    form.primaryVideoId = d.primaryVideoId || 0
    // 统一媒体：服务端已按旧字段推导（老商品）或返回 goods_media 行（新商品）
    form.media = (d.media || []).map((m) => ({ ...m }))
    form.specs = d.specs?.length ? [...d.specs] : ['默认']
    form.skus = (d.skus ?? []).map((s: SkuItem) => ({
      skuId: s.skuId,
      spec: s.spec,
      priceFen: s.priceFen,
      stock: s.stock,
    }))
  } finally {
    loading.value = false
  }
}

async function loadFarmers(): Promise<void> {
  if (isMerchant.value) return
  const res = await farmerApi.list({ certStatus: 1, pageNum: 1, pageSize: 100 })
  farmers.value = res.list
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

async function save(): Promise<void> {
  if (!form.name.trim()) {
    ElMessage.warning('请填写商品名称')
    return
  }
  if (!form.categoryKey) {
    ElMessage.warning('请选择与商品性质匹配的商品分类')
    return
  }
  // 商家商品归属由服务端按账号写入，不需要也不允许自己选农户
  if (!isMerchant.value && !selectedFarmerId.value) {
    ElMessage.warning('请选择关联的助残农户（仅可选择已认证农户）')
    return
  }
  if (form.priceFen <= 0) {
    ElMessage.warning('请填写商品价格')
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
  if (isFarmerGoods.value && onBehalfReason.value.trim().length < 4) {
    ElMessage.warning('请填写代改原因（至少 4 个字）')
    return
  }
  const mediaImages = form.media.filter((m) => m.type === 'image')
  if (!mediaImages.length) {
    ElMessage.warning('请至少上传一张商品封面图（买家在商品列表里靠它认货）')
    return
  }
  // 只有转码完成的视频才能保存为已发布媒体（方案 §五）
  const pendingVideo = form.media.find((m) => m.type === 'video' && (m.status !== 'ready' || !m.url))
  if (pendingVideo) {
    ElMessage.warning(`商品视频还在转码中（${pendingVideo.statusText || pendingVideo.status}），完成后才能保存`)
    return
  }
  const cover = mediaImages.find((m) => m.role === 'cover') || mediaImages[0]
  const video = form.media.find((m) => m.type === 'video' && m.status === 'ready' && m.url)
  saving.value = true
  try {
    const selectedFarmer = farmers.value.find((f) => f.id === selectedFarmerId.value)
    await goodsApi.save({
      id: form.id,
      name: form.name,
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
      onBehalfReason: isFarmerGoods.value ? onBehalfReason.value.trim() : '',
    })
    ElMessage.success(form.id ? '已保存' : '已新增（默认下架，需显式上架）')
    router.push('/goods')
  } finally {
    saving.value = false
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
  await Promise.all([loadOptions(), loadFarmers(), loadDetail()])
})
</script>

<template>
  <div v-loading="loading" class="page">
    <PanelCard
      :title="form.id ? '编辑商品' : '新增商品'"
      :subtitle="isMerchant ? '填好价格和库存后记得在商品列表里上架，下架状态买家看不到' : '含规格模板、逐规格价格库存与图片上传'"
    >
      <template #extra>
        <el-button @click="router.back()">返回</el-button>
        <el-button v-if="isMerchant && form.id" type="danger" plain @click="removeGoods">删除</el-button>
        <el-button type="primary" :loading="saving" :disabled="isFarmerGoods && !canOnBehalf" @click="save">保存</el-button>
      </template>

      <el-alert
        v-if="isFarmerGoods"
        :type="canOnBehalf ? 'warning' : 'error'"
        :closable="false"
        show-icon
        :title="canOnBehalf ? '你正在代农户修改商品' : '没有代改权限，无法保存'"
        :description="canOnBehalf
          ? '改动会连同代改原因、操作人一起写入操作日志，农户侧可追溯。'
          : '编辑已归属农户的商品需要 goods:goods:onbehalf，请联系管理员在角色权限里授权。'"
        style="margin-bottom: 16px"
      />

      <el-form label-width="110px" label-position="right">
        <el-form-item v-if="isFarmerGoods" label="代改原因" required>
          <el-input
            v-model="onBehalfReason"
            type="textarea"
            :rows="2"
            maxlength="100"
            show-word-limit
            placeholder="如：农户电话要求改价 / 运营核对规格后修正"
          />
        </el-form-item>
        <el-form-item label="商品名称" required>
          <el-input v-model="form.name" placeholder="如：高山有机番茄 3斤装" maxlength="60" show-word-limit />
        </el-form-item>

        <el-form-item label="商品性质" required>
          <el-select v-model="form.goodsType" style="width: 240px">
            <el-option
              v-for="t in goodsTypes"
              :key="t.key"
              :label="t.name + (t.key === 2 && !allowProcessedFood ? '（暂未开放）' : '')"
              :value="t.key"
              :disabled="t.key === 2 && !allowProcessedFood"
            />
          </el-select>
          <span class="tip">商品性质决定可选分类和资质规则</span>
        </el-form-item>

        <el-form-item label="商品分类" required>
          <el-select v-model="form.categoryKey" placeholder="请选择匹配分类" style="width: 240px">
            <el-option v-for="c in availableCategories" :key="c.categoryKey" :label="c.name" :value="c.categoryKey" />
          </el-select>
          <span class="tip">切换商品性质后会自动清空不匹配的分类</span>
        </el-form-item>

        <el-form-item v-if="!isMerchant" label="关联农户" required>
          <el-select v-model="form.farmerId" filterable placeholder="仅可选已认证农户" style="width: 280px">
            <el-option v-for="f in farmers" :key="f.id" :label="`${f.name}（${f.region}） #${f.id}`" :value="f.id" />
          </el-select>
          <span class="tip">农户须先认证通过</span>
        </el-form-item>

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
          <el-form-item v-if="!form.qualificationReusable" label="资质类型" required>
            <el-select v-model="form.licenseType" style="width: 220px">
              <el-option v-for="t in licenseTypes" :key="t.key" :label="t.name" :value="t.key" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="!form.qualificationReusable" label="资质图片" required>
            <ImageUploader v-model="form.licenseUrl" :width="160" :height="120" scene="license" hint="食品生产、小作坊或食品经营资质，单张 ≤2MB" />
          </el-form-item>
          <el-form-item v-if="!form.qualificationReusable" label="资质有效期" required>
            <el-input v-model="form.qualificationValidTo" placeholder="YYYY-MM-DD" style="width: 180px" />
          </el-form-item>
          <el-form-item v-if="!form.qualificationReusable" label="证书编号">
            <el-input v-model="form.qualificationNo" maxlength="64" style="width: 240px" />
          </el-form-item>
          <el-form-item v-if="!form.qualificationReusable" label="出具主体">
            <el-input v-model="form.licenseIssuer" maxlength="60" placeholder="如：XX 市场监督管理局" style="width: 320px" />
          </el-form-item>
        </template>

        <el-form-item label="售价 / 库存" required>
          <el-input-number v-model="priceYuan" :min="0" :precision="2" :step="1" controls-position="right" />
          <span class="tip unit">元</span>
          <el-input-number v-model="form.stock" :min="0" style="margin-left: 16px" controls-position="right" />
          <span class="tip unit">件</span>
        </el-form-item>

        <el-form-item label="单件重量">
          <el-input-number v-model="form.weightG" :min="0" :step="100" controls-position="right" />
          <span class="tip unit">克（0 = 不计重，运费按模板首重收）</span>
        </el-form-item>

        <el-form-item label="商品多媒体" required>
          <GoodsMediaEditor v-model="form.media" :goods-id="form.id" :max-images="6" />
        </el-form-item>

        <el-form-item label="规格模板">
          <div class="spec-box">
            <div class="spec-tags">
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
            </div>
            <div class="spec-add">
              <el-input
                v-model="newSpec"
                size="small"
                placeholder="新增规格，如 5斤装 / 礼盒装"
                style="width: 200px"
                @keyup.enter="addSpec"
              />
              <el-button size="small" @click="addSpec">添加</el-button>
            </div>
          </div>
        </el-form-item>

        <el-form-item label="规格价格与库存">
          <SkuEditor v-model="form.skus" :spec-options="form.specs" />
        </el-form-item>

        <el-form-item label="商品简介">
          <el-input
            v-model="form.description"
            type="textarea"
            :rows="3"
            maxlength="300"
            show-word-limit
            placeholder="产地、工艺、助残故事说明等"
          />
        </el-form-item>
      </el-form>
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.tip {
  margin-left: 10px;
  font-size: 11px;
  color: var(--ink-3);
}

.unit {
  margin-left: 6px;
}

.spec-box {
  width: 100%;
}

.spec-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

.spec-add {
  display: flex;
  gap: 8px;
  align-items: center;
}

</style>
