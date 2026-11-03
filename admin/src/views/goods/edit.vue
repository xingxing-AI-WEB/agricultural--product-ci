<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { goodsApi, type SkuItem } from '@/api/goods'
import { farmerApi, type FarmerListItem } from '@/api/farmer'
import { CATEGORIES, PERM } from '@/config/constants'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import ImageUploader from '@/components/ImageUploader.vue'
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
  categoryKey: 'veg',
  farmerId: 0,
  farmerName: '',
  priceFen: 0,
  stock: 0,
  weightG: 0,
  isHandmade: false,
  description: '',
  image: '',
  specs: ['默认'] as string[],
  skus: [] as SkuRow[],
})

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
    form.isHandmade = d.isHandmade
    form.description = d.description
    form.image = d.image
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

async function save(): Promise<void> {
  if (!form.name.trim()) {
    ElMessage.warning('请填写商品名称')
    return
  }
  // 商家商品归属由服务端按账号写入，不需要也不允许自己选农户
  if (!isMerchant.value && !form.farmerName) {
    ElMessage.warning('请选择关联的助残农户（仅可选择已认证农户）')
    return
  }
  if (form.priceFen <= 0) {
    ElMessage.warning('请填写商品价格')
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
  saving.value = true
  try {
    await goodsApi.save({
      id: form.id,
      name: form.name,
      categoryKey: form.categoryKey,
      farmerName: isMerchant.value ? '' : form.farmerName,
      priceFen: form.priceFen,
      stock: form.stock,
      weightG: form.weightG,
      isHandmade: form.isHandmade,
      image: form.image,
      specs: form.specs,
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
  await Promise.all([loadFarmers(), loadDetail()])
})
</script>

<template>
  <div v-loading="loading" class="page">
    <PanelCard
      :title="form.id ? '编辑商品' : '新增商品'"
      :subtitle="isMerchant ? '填好价格和库存后记得在商品列表里上架，下架状态买家看不到' : '含规格模板、SKU 批量维护与图片上传'"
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

        <el-form-item label="商品分类" required>
          <el-select v-model="form.categoryKey" style="width: 220px">
            <el-option v-for="c in CATEGORIES" :key="c.categoryKey" :label="c.name" :value="c.categoryKey" />
          </el-select>
          <span class="tip">仅一级分类（7 类），不做二级下钻</span>
        </el-form-item>

        <el-form-item v-if="!isMerchant" label="关联农户" required>
          <el-select v-model="form.farmerName" filterable placeholder="仅可选已认证农户" style="width: 280px">
            <el-option v-for="f in farmers" :key="f.id" :label="`${f.name}（${f.region}）`" :value="f.name" />
          </el-select>
          <span class="tip">农户须先认证通过</span>
        </el-form-item>

        <el-form-item v-if="!isMerchant" label="助残角标">
          <el-radio-group v-model="form.isHandmade">
            <el-radio :value="false">助残直供（绿）</el-radio>
            <el-radio :value="true">助残手作（橙）</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-else label="公益标识">
          <span class="tip">门店自营商品不展示助残角标（助残标识只授予已认证的助残农户，避免虚假公益宣传）</span>
        </el-form-item>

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

        <el-form-item label="商品主图">
          <ImageUploader v-model="form.image" :width="160" :height="120" hint="建议 1:1，≤ 500KB" />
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

        <el-form-item label="SKU 批量维护">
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
