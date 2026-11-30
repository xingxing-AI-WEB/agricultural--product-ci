<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { goodsApi, type SkuItem } from '@/api/goods'
import { farmerApi, type FarmerListItem } from '@/api/farmer'
import { aiApi } from '@/api/ai'
import { CATEGORIES, PERM } from '@/config/constants'
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」，需求2）
import { dedupeRegionText } from '@/utils/region'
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
const formRef = ref<FormInstance>()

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

/**
 * 多规格判定（需求3）：规格模板里有 2 个以上真实规格，或 SKU 表里有 2 行以上。
 * 多规格时价格 / 库存只能在规格表里逐行填，底部统一填写入口要禁用，
 * 否则两处都写会互相覆盖、数据冗余。
 */
const isMultiSpec = computed(
  () => form.specs.filter((s) => s && s !== '默认').length > 1 || form.skus.length > 1,
)

/**
 * 表单校验规则（需求1）：统一中文提示，商品分类缺失时必须是「请选择商品分类」。
 * 用 computed 是因为「关联农户」「代改原因」只在特定视角下才必填 ——
 * 商家给自己的货上架不该被农户归属卡住。
 */
const rules = computed<FormRules>(() => {
  const r: FormRules = {
    name: [{ required: true, message: '请填写商品名称', trigger: 'blur' }],
    categoryKey: [{ required: true, message: '请选择商品分类', trigger: 'change' }],
  }
  // 多规格时价格 / 库存改到规格表里填（需求3），底部不再校验必填。
  // min:1 兜底 async-validator 的 required 不拦 0（0 会被当成「填了」放过）。
  if (!isMultiSpec.value) {
    r.priceFen = [
      { required: true, message: '请填写商品售价', trigger: 'blur' },
      { type: 'number', min: 1, message: '商品售价必须大于 0', trigger: 'blur' },
    ]
  }
  if (!isMerchant.value) {
    r.farmerName = [{ required: true, message: '请选择关联农户', trigger: 'change' }]
  }
  return r
})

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
  // 表单校验（需求1）：中文提示统一走 el-form rules，商品分类缺失 →「请选择商品分类」
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  // 多规格（需求3）：价格 / 库存以规格表为准，不再提交底部统一值
  if (isMultiSpec.value) {
    const badRow = form.skus.find((s) => !(s.priceFen > 0))
    if (badRow) {
      ElMessage.warning('请填写每个规格的价格（须大于 0）')
      return
    }
    if (form.skus.some((s) => s.stock < 0)) {
      ElMessage.warning('规格库存不能为负数')
      return
    }
  }
  if (isFarmerGoods.value && !canOnBehalf.value) {
    ElMessage.warning('编辑农户商品需要「代改」权限，请联系管理员授权')
    return
  }
  // 代改原因不在 el-form 的 model 里，单独校验
  if (isFarmerGoods.value && onBehalfReason.value.trim().length < 4) {
    ElMessage.warning('请填写代改原因（至少 4 个字）')
    return
  }

  // 多规格时以规格表为准：售价取最低档、库存求和，保证列表页看到的「售价/库存」与规格表一致。
  // 空数组要兜底：Math.min(...[]) === Infinity，会把售价存成天文数字
  const skuRows = form.skus.filter((s) => Number(s.priceFen) > 0)
  const priceFen = isMultiSpec.value
    ? (skuRows.length ? Math.min(...skuRows.map((s) => s.priceFen)) : 0)
    : form.priceFen
  const stock = isMultiSpec.value ? form.skus.reduce((sum, s) => sum + (s.stock || 0), 0) : form.stock

  saving.value = true
  try {
    await goodsApi.save({
      id: form.id,
      name: form.name,
      categoryKey: form.categoryKey,
      farmerName: isMerchant.value ? '' : form.farmerName,
      priceFen,
      stock,
      weightG: form.weightG,
      isHandmade: form.isHandmade,
      image: form.image,
      specs: form.specs,
      // 多规格逐行落库（服务端 rebuildSkus 不再均摊）；单规格不传，走兼容分支
      skus: isMultiSpec.value
        ? form.skus.map((s) => ({ spec: s.spec, priceFen: s.priceFen, stock: s.stock }))
        : undefined,
      onBehalfReason: isFarmerGoods.value ? onBehalfReason.value.trim() : '',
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

      <el-form ref="formRef" :model="form" :rules="rules" label-width="110px" label-position="right">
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
        <el-form-item label="商品名称" prop="name" required>
          <el-input v-model="form.name" placeholder="如：高山有机番茄 3斤装" maxlength="60" show-word-limit />
        </el-form-item>

        <el-form-item label="商品分类" prop="categoryKey" required>
          <el-select v-model="form.categoryKey" style="width: 220px">
            <el-option v-for="c in CATEGORIES" :key="c.categoryKey" :label="c.name" :value="c.categoryKey" />
          </el-select>
          <span class="tip">仅一级分类（7 类），不做二级下钻</span>
        </el-form-item>

        <el-form-item v-if="!isMerchant" label="关联农户" prop="farmerName" required>
          <el-select v-model="form.farmerName" filterable placeholder="仅可选已认证农户" style="width: 280px">
            <!-- 需求2：直辖市省名市名同名会拼成「天津市 天津市 武清区」，展示前统一去重；
                 下拉框「名称（地区）」的全角括号与内部间距保持不变 -->
            <el-option v-for="f in farmers" :key="f.id" :label="`${f.name}（${dedupeRegionText(f.region)}）`" :value="f.name" />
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

        <!-- 需求3：多规格时价格/库存只能在规格表里逐行填，这里禁用，避免两处都写互相覆盖 -->
        <el-form-item :label="isMultiSpec ? '售价 / 库存（见规格表）' : '售价 / 库存'" :prop="isMultiSpec ? undefined : 'priceFen'" :required="!isMultiSpec">
          <el-input-number
            v-model="priceYuan"
            :min="0"
            :precision="2"
            :step="1"
            :disabled="isMultiSpec"
            controls-position="right"
          />
          <span class="tip unit">元</span>
          <el-input-number
            v-model="form.stock"
            :min="0"
            :disabled="isMultiSpec"
            style="margin-left: 16px"
            controls-position="right"
          />
          <span class="tip unit">件</span>
          <span v-if="isMultiSpec" class="tip multi-hint">
            多规格商品请在下方规格表中分别填写每个规格的价格与库存
          </span>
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
          <div class="desc-box">
            <el-input
              v-model="form.description"
              type="textarea"
              :rows="3"
              maxlength="300"
              show-word-limit
              placeholder="产地、工艺、助残故事说明等"
            />
            <!-- 需求4：农户填不动宣传语，点一下拿初稿再自己改 -->
            <div class="desc-actions">
              <el-button
                size="small"
                type="primary"
                plain
                :loading="aiGenerating"
                @click="onAiStory"
              >
                ✨ AI智能生成 / 润色
              </el-button>
              <span class="tip">基于农户地区、残疾类型与经营品类生成初稿，可继续修改</span>
            </div>
          </div>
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

/* 商品简介 + AI 生成按钮 */
.desc-box {
  width: 100%;
}

.desc-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}

.multi-hint {
  margin-left: 12px;
  color: var(--amber, #c96a20);
}
</style>
