<script setup lang="ts">
/**
 * 运费模板：基础运费 + 满额包邮 + 偏远地区附加费。
 * 门店在「门店管理」里选用模板；这里只维护模板本身。
 */
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { freightApi, type FreightDefaults, type FreightTemplate } from '@/api/freight'
import { PERM } from '@/config/constants'
import PanelCard from '@/components/PanelCard.vue'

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
    surchargeYuan: 0,
    weightBilling: false,
    firstWeightG: 1000,
    extraWeightYuan: 0,
    provinces: '',
    packagingWeightG: 0,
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

onMounted(load)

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
    surchargeYuan: yuan(defaults.remoteSurchargeFen),
    weightBilling: !!defaults.weightBilling,
    firstWeightG: defaults.firstWeightG,
    extraWeightYuan: yuan(defaults.extraWeightFeeFen),
    provinces: defaults.remoteProvinces.join(','),
    packagingWeightG: defaults.packagingWeightG,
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
    surchargeYuan: yuan(row.remoteSurchargeFen),
    weightBilling: !!row.weightBilling,
    firstWeightG: row.firstWeightG || 1000,
    extraWeightYuan: yuan(row.extraWeightFeeFen || 0),
    provinces: row.remoteProvinces.join(','),
    packagingWeightG: row.packagingWeightG || 0,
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
  dialog.saving = true
  try {
    await freightApi.save({
      ...(f.id ? { id: f.id } : {}),
      name: f.name.trim(),
      baseFeeFen: Math.round(f.baseYuan * 100),
      freeThresholdFen: Math.round(f.freeYuan * 100),
      minOrderFen: Math.round(f.minYuan * 100),
      remoteSurchargeFen: Math.round(f.surchargeYuan * 100),
      remoteProvinces: f.provinces,
      packagingWeightG: f.packagingWeightG,
      weightBilling: f.weightBilling,
      firstWeightG: f.firstWeightG,
      extraWeightFeeFen: Math.round(f.extraWeightYuan * 100),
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
  dialog.form.regionRules.forEach((r, i) => { r.default = i === index })
}

/** 启停防连点：请求进行中禁用对应行按钮 */
const togglingId = ref(0)

async function onToggle(row: FreightTemplate): Promise<void> {
  const verb = row.enabled ? '停用' : '启用'
  try {
    await ElMessageBox.confirm(
      `确认${verb}模板「${row.name}」？${
        row.enabled
          ? '停用后选用该模板的门店将回退到门店自己的运费配置，影响下单运费计算。'
          : '启用后门店可重新选用该模板。'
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
    <PanelCard title="运费模板" subtitle="基础运费 + 满额包邮 + 偏远附加；门店可选用不同模板">
      <template #extra>
        <el-button v-perm="PERM.SHOP_SAVE" type="primary" @click="onAdd">新建模板</el-button>
      </template>

      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="模板在门店编辑页选用；未选模板的门店回退到门店自己的运费字段。"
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

    <el-dialog v-model="dialog.visible" :title="dialog.form.id ? '编辑运费模板' : '新建运费模板'" width="520px">
      <el-form label-width="110px">
        <el-form-item label="模板名称" required>
          <el-input v-model="dialog.form.name" maxlength="40" placeholder="如：标准快递（满 49 包邮）" />
        </el-form-item>
        <el-form-item label="基础运费">
          <el-input-number v-model="dialog.form.baseYuan" :min="0" :precision="2" />
          <span class="unit">元 / 单</span>
        </el-form-item>
        <el-form-item label="包邮门槛">
          <el-input-number v-model="dialog.form.freeYuan" :min="0" :precision="2" />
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
          </div>
        </el-form-item>
        <el-form-item label="偏远省份">
          <el-input v-model="dialog.form.provinces" placeholder="逗号分隔，如：新疆,西藏" />
        </el-form-item>
        <el-form-item label="偏远附加费">
          <el-input-number v-model="dialog.form.surchargeYuan" :min="0" :precision="2" />
          <span class="unit">元（偏远不参与包邮）</span>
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
.region-editor { width: 100%; }
</style>
