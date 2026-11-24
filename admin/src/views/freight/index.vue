<script setup lang="ts">
/**
 * 运费模板：基础运费 + 满额包邮 + 偏远地区附加费。
 * 店铺在「店铺管理」里选用模板；这里只维护模板本身。
 */
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { freightApi, type FreightDefaults, type FreightTemplate } from '@/api/freight'
import { PERM } from '@/config/constants'
import PanelCard from '@/components/PanelCard.vue'
import { runLoad } from '@/utils/pageLoad'

interface RegionRuleForm {
  id: string
  name: string
  provinces: string
  default: boolean
  disabled: boolean
  firstWeightG: number
  firstFeeYuan: number
  extraWeightUnitG: number
  extraFeeYuan: number
  freeYuan: number
}

const loading = ref(false)
const list = ref<FreightTemplate[]>([])
let defaults: FreightDefaults | null = null

const dialog = reactive({
  visible: false,
  saving: false,
  form: {
    id: 0,
    name: '',
    baseYuan: 0,
    freeYuan: 0,
    minYuan: 0,
    weightBilling: false,
    firstWeightG: 1000,
    extraWeightYuan: 0,
    packagingWeightG: 0,
    freeShipping: false,
    regionRules: [] as RegionRuleForm[],
  },
})

async function load(): Promise<void> {
  loading.value = true
  try {
    const [res, options] = await Promise.all([freightApi.list(), freightApi.options()])
    defaults = options.defaults
    list.value = res.list
  } finally {
    loading.value = false
  }
}

onMounted(() => runLoad(load))

function yuan(fen: number): number {
  return Number((fen / 100).toFixed(2))
}

function defaultRegionRules(source: FreightDefaults): RegionRuleForm[] {
  return source.regionRules.map((r) => ({
    id: r.id,
    name: r.name,
    provinces: (r.provinces || []).join(','),
    default: !!r.default,
    disabled: !!r.disabled,
    firstWeightG: r.firstWeightG,
    firstFeeYuan: yuan(r.firstFeeFen),
    extraWeightUnitG: r.extraWeightUnitG,
    extraFeeYuan: yuan(r.extraFeeFen),
    freeYuan: yuan(r.freeThresholdFen),
  }))
}

function onAdd(): void {
  if (!defaults) {
    ElMessage.warning('运费默认配置尚未加载，请刷新后重试')
    return
  }
  dialog.form = {
    id: 0,
    name: '',
    baseYuan: yuan(defaults.baseFeeFen),
    freeYuan: yuan(defaults.freeThresholdFen),
    minYuan: yuan(defaults.minOrderFen),
    weightBilling: !!defaults.weightBilling,
    firstWeightG: defaults.firstWeightG,
    extraWeightYuan: yuan(defaults.extraWeightFeeFen),
    packagingWeightG: defaults.packagingWeightG,
    freeShipping: !!defaults.freeShipping,
    regionRules: defaultRegionRules(defaults),
  }
  dialog.visible = true
}

function onEdit(row: FreightTemplate): void {
  dialog.form = {
    id: row.id,
    name: row.name,
    baseYuan: yuan(row.baseFeeFen),
    freeYuan: yuan(row.freeThresholdFen),
    minYuan: yuan(row.minOrderFen),
    weightBilling: !!row.weightBilling,
    firstWeightG: row.firstWeightG || 1000,
    extraWeightYuan: yuan(row.extraWeightFeeFen || 0),
    packagingWeightG: row.packagingWeightG || 0,
    freeShipping: !!row.freeShipping,
    regionRules: (row.regionRules || []).map((r) => ({
      id: r.id,
      name: r.name,
      provinces: (r.provinces || []).join(','),
      default: !!r.default,
      disabled: !!r.disabled,
      firstWeightG: r.firstWeightG,
      firstFeeYuan: yuan(r.firstFeeFen),
      extraWeightUnitG: r.extraWeightUnitG,
      extraFeeYuan: yuan(r.extraFeeFen),
      freeYuan: yuan(r.freeThresholdFen),
    })),
  }
  dialog.visible = true
}

async function onSave(): Promise<void> {
  const f = dialog.form
  if (!f.name.trim()) {
    ElMessage.warning('请填写模板名称')
    return
  }
  // 区域规则先自检：错误指到具体那一行，别让运营对着「必须且只能有一个默认组」猜
  const defaultRows = f.regionRules.filter((r) => r.default)
  if (defaultRows.length !== 1) {
    ElMessage.warning(defaultRows.length ? '只能有一个默认区域' : '请保留一个默认区域（用于未单独配置的省份）')
    return
  }
  const seen = new Set<string>()
  for (const r of f.regionRules) {
    if (r.default) continue
    const provinces = r.provinces.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean)
    if (!provinces.length) {
      ElMessage.warning(`区域「${r.name || '未命名'}」不是默认组，请填写省份`)
      return
    }
    for (const p of provinces) {
      if (seen.has(p)) {
        ElMessage.warning(`省份「${p}」不能出现在多个区域`)
        return
      }
      seen.add(p)
    }
  }

  /*
   * 偏远地区以区域规则为唯一事实源：区域表里「偏远地区」这一行改了什么，
   * 列表展示的偏远省份/附加费就跟什么，不再出现「改了旧字段但运费不变」。
   */
  const remoteRule = f.regionRules.find((r) => !r.default && (r.id === 'remote' || r.name.indexOf('偏远') > -1))
  const remoteProvinces = remoteRule ? remoteRule.provinces : ''
  const remoteSurchargeFen = remoteRule
    ? Math.max(0, Math.round((Number(remoteRule.firstFeeYuan || 0) - Number(f.baseYuan || 0)) * 100))
    : 0
  dialog.saving = true
  try {
    await freightApi.save({
      ...(f.id ? { id: f.id } : {}),
      name: f.name.trim(),
      baseFeeFen: Math.round(f.baseYuan * 100),
      freeThresholdFen: Math.round(f.freeYuan * 100),
      minOrderFen: Math.round(f.minYuan * 100),
      remoteSurchargeFen,
      remoteProvinces,
      packagingWeightG: f.packagingWeightG,
      weightBilling: f.weightBilling,
      firstWeightG: f.firstWeightG,
      extraWeightFeeFen: Math.round(f.extraWeightYuan * 100),
      freeShipping: f.freeShipping,
      regionRules: f.regionRules.map((r) => ({
        id: r.id,
        name: r.name.trim(),
        provinces: r.default ? [] : r.provinces.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean),
        default: r.default,
        disabled: r.disabled,
        firstWeightG: r.firstWeightG,
        firstFeeFen: Math.round(Number(r.firstFeeYuan || 0) * 100),
        extraWeightUnitG: r.extraWeightUnitG,
        extraFeeFen: Math.round(Number(r.extraFeeYuan || 0) * 100),
        freeThresholdFen: Math.round(Number(r.freeYuan || 0) * 100),
      })),
    })
    ElMessage.success('已保存')
    dialog.visible = false
    load()
  } catch (e) {
    // 业务错误由 request 层提示
  } finally {
    dialog.saving = false
  }
}

function addRegionRule(): void {
  dialog.form.regionRules.push({
    id: 'R' + Date.now(),
    name: '新区域',
    provinces: '',
    default: false,
    disabled: false,
    firstWeightG: 1000,
    firstFeeYuan: dialog.form.baseYuan,
    extraWeightUnitG: 1000,
    extraFeeYuan: dialog.form.extraWeightYuan,
    freeYuan: 0,
  })
}

function removeRegionRule(index: number): void {
  if (dialog.form.regionRules[index]?.default) return
  dialog.form.regionRules.splice(index, 1)
}

function setDefaultRule(index: number): void {
  const target = dialog.form.regionRules[index]
  if (!target || target.default) return
  const prevIndex = dialog.form.regionRules.findIndex((r) => r.default)
  const moved = target.provinces
  dialog.form.regionRules.forEach((r, i) => { r.default = i === index })
  /*
   * 默认组不能有省份；原默认组被换成具名区域后必须覆盖一块省份。
   * 把新默认组原来的省份让渡给原默认组，避免切换后立刻出现一行「未填省份」的无效配置。
   */
  target.provinces = ''
  if (prevIndex >= 0 && prevIndex !== index) {
    dialog.form.regionRules[prevIndex].provinces = moved
  }
  if (!moved.trim() && prevIndex >= 0) {
    ElMessage.info('已切换默认区域；原默认区域需要补充省份后才能保存')
  }
}

/** 启停防连点：请求进行中禁用对应行按钮 */
const togglingId = ref(0)

async function onToggle(row: FreightTemplate): Promise<void> {
  const verb = row.enabled ? '停用' : '启用'
  try {
    await ElMessageBox.confirm(
      `确认${verb}模板「${row.name}」？${
        row.enabled
          ? '停用后选用该模板的店铺将回退到店铺自己的运费配置，影响下单运费计算。'
          : '启用后店铺可重新选用该模板。'
      }`,
      `${verb}运费模板`,
      { type: 'warning', confirmButtonText: `确认${verb}` },
    )
  } catch {
    return
  }
  togglingId.value = row.id
  try {
    await freightApi.toggle(row.id)
    ElMessage.success(row.enabled ? '已停用' : '已启用')
    load()
  } finally {
    togglingId.value = 0
  }
}
</script>

<template>
  <div class="page">
    <PanelCard title="运费模板" subtitle="基础运费 + 满额包邮 + 偏远附加；店铺可选用不同模板">
      <template #extra>
        <el-button v-perm="PERM.SHOP_SAVE" type="primary" @click="onAdd">新建模板</el-button>
      </template>

      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="模板在店铺编辑页选用；未选模板的店铺回退到店铺自己的运费字段。"
        style="margin-bottom: 12px"
      />

      <el-table v-loading="loading" :data="list" class="table">
        <el-table-column label="模板" min-width="180">
          <template #default="{ row }">
            <b>{{ row.name }}</b>
            <el-tag v-if="!row.enabled" size="small" type="info" style="margin-left: 6px">已停用</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="基础运费" width="110">
          <template #default="{ row }">¥{{ row.baseFeeText }}</template>
        </el-table-column>
        <el-table-column label="包邮门槛" width="120">
          <template #default="{ row }">{{ row.freeThresholdFen ? '满 ¥' + row.freeThresholdText : '不包邮' }}</template>
        </el-table-column>
        <el-table-column label="运费" width="96">
          <template #default="{ row }">
            <el-tag v-if="row.freeShipping" size="small" type="success">全场免</el-tag>
            <span v-else class="sub">正常计费</span>
          </template>
        </el-table-column>
        <el-table-column label="起送价" width="100">
          <template #default="{ row }">{{ row.minOrderFen ? '¥' + (row.minOrderFen / 100).toFixed(2) : '不限' }}</template>
        </el-table-column>
        <el-table-column label="偏远地区" min-width="220">
          <template #default="{ row }">
            <span>{{ row.remoteProvinces.join('、') || '无' }}</span>
            <span class="sub">（+¥{{ row.remoteSurchargeText }}，不包邮）</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="140" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.SHOP_SAVE" link type="primary" @click="onEdit(row)">编辑</el-button>
            <el-button v-perm="PERM.SHOP_SAVE" link :type="row.enabled ? 'warning' : 'success'" :loading="togglingId === row.id" @click="onToggle(row)">
              {{ row.enabled ? '停用' : '启用' }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <el-dialog
      v-model="dialog.visible"
      :title="dialog.form.id ? '编辑运费模板' : '新建运费模板'"
      width="1180px"
      top="5vh"
      :style="{ maxWidth: '96vw' }"
    >
      <el-form label-width="110px">
        <el-form-item label="模板名称" required>
          <el-input v-model="dialog.form.name" maxlength="40" placeholder="如：标准快递（满 49 包邮）" />
        </el-form-item>
        <el-form-item label="全场免运费">
          <div class="free-row">
            <el-switch v-model="dialog.form.freeShipping" active-text="免运费" inactive-text="正常计费" />
            <span class="unit">
              打开后所有订单不收运费（含偏远附加），<b>起送价仍然生效</b>；
              用于 0.01 元真实支付联调或活动期包邮
            </span>
          </div>
        </el-form-item>
        <el-form-item label="基础运费">
          <el-input-number v-model="dialog.form.baseYuan" :min="0" :precision="2" :disabled="dialog.form.freeShipping" />
          <span class="unit">元 / 单{{ dialog.form.freeShipping ? '（已免运费，此值不生效）' : '' }}</span>
        </el-form-item>
        <el-form-item label="包邮门槛">
          <el-input-number v-model="dialog.form.freeYuan" :min="0" :precision="2" :disabled="dialog.form.freeShipping" />
          <span class="unit">元（0 = 不包邮）</span>
        </el-form-item>
        <el-form-item label="起送价">
          <el-input-number v-model="dialog.form.minYuan" :min="0" :precision="2" />
          <span class="unit">元（0 = 不限）</span>
        </el-form-item>
        <el-form-item label="包装重量">
          <el-input-number v-model="dialog.form.packagingWeightG" :min="0" :step="100" />
          <span class="unit">克（计入计费重量）</span>
        </el-form-item>
        <el-form-item label="区域规则">
          <div class="region-editor">
            <el-table :data="dialog.form.regionRules" size="small">
              <el-table-column label="区域" min-width="100">
                <template #default="{ row }"><el-input v-model="row.name" /></template>
              </el-table-column>
              <el-table-column label="省份（逗号分隔）" min-width="180">
                <template #default="{ row }">
                  <el-input v-model="row.provinces" :disabled="row.default" placeholder="默认组留空" />
                </template>
              </el-table-column>
              <el-table-column label="默认" width="64">
                <template #default="{ row, $index }">
                  <el-radio :model-value="row.default" :value="true" @change="setDefaultRule($index)"><span /></el-radio>
                </template>
              </el-table-column>
              <el-table-column label="首重g" width="92">
                <template #default="{ row }"><el-input-number v-model="row.firstWeightG" :min="100" :step="500" controls-position="right" /></template>
              </el-table-column>
              <el-table-column label="首费" width="90">
                <template #default="{ row }"><el-input-number v-model="row.firstFeeYuan" :min="0" :precision="2" controls-position="right" /></template>
              </el-table-column>
              <el-table-column label="续重g" width="92">
                <template #default="{ row }"><el-input-number v-model="row.extraWeightUnitG" :min="100" :step="500" controls-position="right" /></template>
              </el-table-column>
              <el-table-column label="续费" width="90">
                <template #default="{ row }"><el-input-number v-model="row.extraFeeYuan" :min="0" :precision="2" controls-position="right" /></template>
              </el-table-column>
              <el-table-column label="包邮" width="90">
                <template #default="{ row }"><el-input-number v-model="row.freeYuan" :min="0" :precision="2" controls-position="right" /></template>
              </el-table-column>
              <el-table-column label="停发" width="60">
                <template #default="{ row }"><el-switch v-model="row.disabled" /></template>
              </el-table-column>
              <el-table-column width="60">
                <template #default="{ $index }">
                  <el-button link type="danger" @click="removeRegionRule($index)">删</el-button>
                </template>
              </el-table-column>
            </el-table>
            <el-button size="small" style="margin-top: 8px" @click="addRegionRule">新增区域</el-button>
            <p class="form-tip">
              偏远地区直接在这里维护：新增一行、填省份（如 新疆,西藏）、把首费设成该区域的运费即可，
              该区域的包邮门槛设 0 就表示不包邮。列表页的「偏远地区 / 附加费」由这一行自动汇总。
            </p>
          </div>
        </el-form-item>
        <el-form-item label="重量计费">
          <el-switch v-model="dialog.form.weightBilling" />
          <span class="unit">开启后超出首重按续重加收</span>
        </el-form-item>
        <template v-if="dialog.form.weightBilling">
          <el-form-item label="首重">
            <el-input-number v-model="dialog.form.firstWeightG" :min="100" :step="500" />
            <span class="unit">克（含在基础运费内）</span>
          </el-form-item>
          <el-form-item label="续重加收">
            <el-input-number v-model="dialog.form.extraWeightYuan" :min="0" :precision="2" />
            <span class="unit">元 / 每续重 1kg</span>
          </el-form-item>
        </template>
      </el-form>
      <template #footer>
        <el-button @click="dialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="dialog.saving" @click="onSave">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.sub {
  margin-left: 6px;
  font-size: 12px;
  color: var(--ink-3);
}
.unit {
  margin-left: 8px;
  font-size: 12px;
  color: var(--ink-3);
}
.free-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 0;

  .unit {
    flex-basis: 100%;
    margin-left: 0;
    line-height: 1.6;
  }
}
.region-editor { width: 100%; }
.form-tip {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-3);
}
</style>
