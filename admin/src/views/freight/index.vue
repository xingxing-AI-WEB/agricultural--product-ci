<script setup lang="ts">
/**
 * 运费模板：基础运费 + 满额包邮 + 偏远附加 + 区域规则。
 * 店铺在「店铺管理」里选用模板；这里只维护模板本身。
 * 金额接口单位「分」、界面用元；重量接口单位「克」、界面按设计稿用 kg 展示（保存时换算回克）。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { freightApi, type FreightDefaults, type FreightTemplate } from '@/api/freight'
import { BIZ, PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

interface RegionRuleForm {
  id: string
  name: string
  provinces: string
  default: boolean
  disabled: boolean
  /** 首重（界面 kg，保存时换算回克） */
  firstWeightKg: number
  firstFeeYuan: number
  /** 续重单位（界面 kg，保存时换算回克） */
  extraWeightUnitKg: number
  extraFeeYuan: number
  freeYuan: number
}

const loading = ref(false)
const list = ref<FreightTemplate[]>([])
let defaults: FreightDefaults | null = null

/* 列表分页：接口一次返回全部模板，前端分页（模板是配置表，量级小） */
const pageNum = ref(1)
const pageSize = ref(BIZ.PAGE_SIZE)
const pagedList = computed(() =>
  list.value.slice((pageNum.value - 1) * pageSize.value, pageNum.value * pageSize.value),
)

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
    firstWeightKg: 1,
    extraWeightYuan: 0,
    packagingKg: 0,
    freeShipping: false,
    regionRules: [] as RegionRuleForm[],
  },
})

/** 弹窗标题：编辑时带模板名（设计稿「编辑运费模板 · 山货全域标准模板」） */
const dialogTitle = computed(() =>
  dialog.form.id ? `编辑运费模板 · ${dialog.form.name}` : '新建运费模板',
)

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const [res, options] = await Promise.all([freightApi.list(), freightApi.options()])
    if (!loadGuard.isLatest(my)) return
    defaults = options.defaults
    list.value = res.list
    const maxPage = Math.max(1, Math.ceil(res.list.length / pageSize.value))
    if (pageNum.value > maxPage) pageNum.value = maxPage
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

onMounted(() => runLoad(load))

function yuan(fen: number): number {
  return Number((fen / 100).toFixed(2))
}

/** 克 → 千克（只影响展示与输入，接口仍以克为准） */
function kg(g: number): number {
  return Number((Number(g || 0) / 1000).toFixed(3))
}

/** 千克 → 克（保存时换算回接口单位） */
function gram(v: number): number {
  return Math.round(Number(v || 0) * 1000)
}

/** 偏远地区列：省份 +¥附加费（设计稿「新疆 +¥15 · 西藏 +¥15」，无则「无附加」） */
function remoteText(row: FreightTemplate): string {
  const provinces = row.remoteProvinces || []
  if (!provinces.length) return '无附加'
  return provinces.map((p) => `${p} +¥${row.remoteSurchargeText}`).join(' · ')
}

/** 停用模板整行标灰（设计稿） */
function rowClass({ row }: { row: FreightTemplate }): string {
  return row.enabled ? '' : 'row-off'
}

function defaultRegionRules(source: FreightDefaults): RegionRuleForm[] {
  return source.regionRules.map((r) => ({
    id: r.id,
    name: r.name,
    provinces: (r.provinces || []).join(','),
    default: !!r.default,
    disabled: !!r.disabled,
    firstWeightKg: kg(r.firstWeightG),
    firstFeeYuan: yuan(r.firstFeeFen),
    extraWeightUnitKg: kg(r.extraWeightUnitG),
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
    firstWeightKg: kg(defaults.firstWeightG),
    extraWeightYuan: yuan(defaults.extraWeightFeeFen),
    packagingKg: kg(defaults.packagingWeightG),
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
    firstWeightKg: kg(row.firstWeightG || 1000),
    extraWeightYuan: yuan(row.extraWeightFeeFen || 0),
    packagingKg: kg(row.packagingWeightG || 0),
    freeShipping: !!row.freeShipping,
    regionRules: (row.regionRules || []).map((r) => ({
      id: r.id,
      name: r.name,
      provinces: (r.provinces || []).join(','),
      default: !!r.default,
      disabled: !!r.disabled,
      firstWeightKg: kg(r.firstWeightG),
      firstFeeYuan: yuan(r.firstFeeFen),
      extraWeightUnitKg: kg(r.extraWeightUnitG),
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
      packagingWeightG: gram(f.packagingKg),
      weightBilling: f.weightBilling,
      firstWeightG: gram(f.firstWeightKg),
      extraWeightFeeFen: Math.round(f.extraWeightYuan * 100),
      freeShipping: f.freeShipping,
      regionRules: f.regionRules.map((r) => ({
        id: r.id,
        name: r.name.trim(),
        provinces: r.default ? [] : r.provinces.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean),
        default: r.default,
        disabled: r.disabled,
        firstWeightG: gram(r.firstWeightKg),
        firstFeeFen: Math.round(Number(r.firstFeeYuan || 0) * 100),
        extraWeightUnitG: gram(r.extraWeightUnitKg),
        extraFeeFen: Math.round(Number(r.extraFeeYuan || 0) * 100),
        freeThresholdFen: Math.round(Number(r.freeYuan || 0) * 100),
      })),
    })
    ElMessage.success('已保存')
    dialog.visible = false
    load()
  } catch {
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
    firstWeightKg: 1,
    firstFeeYuan: dialog.form.baseYuan,
    extraWeightUnitKg: 1,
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
  dialog.form.regionRules.forEach((r, i) => {
    r.default = i === index
  })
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
    <!-- 页面标题独立成行（设计稿 A08：20px 标题 + 副标 + 新建主按钮） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">运费模板</div>
        <div class="ph-sub">模板在店铺编辑页选用</div>
      </div>
      <div class="ph-actions">
        <el-button v-perm="PERM.SHOP_SAVE" type="primary" @click="onAdd">
          <el-icon class="btn-ic"><Plus /></el-icon>新建模板
        </el-button>
      </div>
    </div>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="模板在店铺编辑页选用；未选用模板的店铺，按店铺自己填写的运费规则计算。"
    />

    <!-- 运费模板列表 -->
    <PanelCard body-class="no-pad">
      <el-table
        v-loading="loading"
        class="freight-table"
        :data="pagedList"
        :row-class-name="rowClass"
        empty-text="暂无运费模板"
        style="width: 100%"
      >
        <el-table-column label="模板名" min-width="220">
          <template #default="{ row }">
            <div class="cell-strong">{{ row.name }}</div>
            <div class="cell-weak">区域 {{ (row.regionRules || []).length }} 条</div>
          </template>
        </el-table-column>
        <el-table-column label="基础运费" width="120">
          <template #default="{ row }">
            <span class="price"><i class="cny">¥</i>{{ row.baseFeeText }}</span>
          </template>
        </el-table-column>
        <el-table-column label="包邮门槛" width="120">
          <template #default="{ row }">
            {{ row.freeThresholdFen ? '满 ¥' + row.freeThresholdText : '不包邮' }}
          </template>
        </el-table-column>
        <el-table-column label="运费" width="110">
          <template #default="{ row }">
            <StatusBadge :tone="row.freeShipping ? 'n' : 'g'" :text="row.freeShipping ? '全场免' : '正常'" />
          </template>
        </el-table-column>
        <el-table-column label="起送价" width="120">
          <template #default="{ row }">
            <span v-if="row.minOrderFen" class="price"><i class="cny">¥</i>{{ fen2yuan(row.minOrderFen) }}</span>
            <span v-else class="cell-weak">不限</span>
          </template>
        </el-table-column>
        <el-table-column label="偏远地区" min-width="220">
          <template #default="{ row }">{{ remoteText(row) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="140" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.SHOP_SAVE" link type="primary" @click="onEdit(row)">编辑</el-button>
            <el-button
              v-perm="PERM.SHOP_SAVE"
              link
              :type="row.enabled ? 'primary' : undefined"
              :loading="togglingId === row.id"
              @click="onToggle(row)"
            >
              {{ row.enabled ? '停用' : '启用' }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager v-model:page-num="pageNum" :total="list.length" :page-size="pageSize" />
    </PanelCard>

    <!-- 新建 / 编辑弹窗（设计稿 A08-DLG：860px 宽表） -->
    <el-dialog
      v-model="dialog.visible"
      :title="dialogTitle"
      width="860px"
      top="5vh"
      :style="{ maxWidth: '96vw' }"
    >
      <el-form label-width="130px">
        <el-form-item label="模板名称" required>
          <el-input v-model="dialog.form.name" maxlength="40" placeholder="如：标准快递（满 49 包邮）" />
        </el-form-item>
        <el-form-item label="全场免运费">
          <div class="free-row">
            <el-switch
              v-model="dialog.form.freeShipping"
              active-text="开启（全场不收运费）"
              inactive-text="关闭（按区域规则计费）"
            />
            <div class="form-tip">
              打开后所有订单不收运费（含偏远附加），<b>起送价仍然生效</b>；适用于活动期包邮等场景
            </div>
          </div>
        </el-form-item>
        <el-form-item label="基础运费 / 包邮门槛" required>
          <el-input-number
            v-model="dialog.form.baseYuan"
            :min="0"
            :precision="2"
            :disabled="dialog.form.freeShipping"
            style="width: 140px"
          />
          <span class="unit">元，满</span>
          <el-input-number
            v-model="dialog.form.freeYuan"
            :min="0"
            :precision="2"
            :disabled="dialog.form.freeShipping"
            style="width: 120px"
          />
          <span class="unit">元包邮</span>
          <div class="form-tip">
            {{ dialog.form.freeShipping ? '已全场免运费，这两项不生效' : '包邮门槛 0 = 不包邮；门槛应不低于基础运费' }}
          </div>
        </el-form-item>
        <el-form-item label="起送价 / 包装重量" required>
          <el-input-number v-model="dialog.form.minYuan" :min="0" :precision="2" style="width: 140px" />
          <span class="unit">元，单件包装</span>
          <el-input-number v-model="dialog.form.packagingKg" :min="0" :step="0.1" style="width: 100px" />
          <span class="unit">kg</span>
          <div class="form-tip">起送价 0 = 不限；包装重量计入计费重量</div>
        </el-form-item>
        <el-form-item label="重量计费">
          <div class="free-row">
            <el-switch v-model="dialog.form.weightBilling" active-text="按首重 / 续重加收（区域规则中生效）" />
            <div class="form-tip">开启后超出首重按续重加收</div>
          </div>
        </el-form-item>
        <template v-if="dialog.form.weightBilling">
          <el-form-item label="首重">
            <el-input-number v-model="dialog.form.firstWeightKg" :min="0.1" :step="0.5" style="width: 120px" />
            <span class="unit">kg（含在基础运费内）</span>
          </el-form-item>
          <el-form-item label="续重加收">
            <el-input-number v-model="dialog.form.extraWeightYuan" :min="0" :precision="2" style="width: 120px" />
            <span class="unit">元 / 每续重 1kg</span>
          </el-form-item>
        </template>
      </el-form>

      <!-- 区域规则（设计稿：整宽可编辑表 + 新增区域） -->
      <div class="region-block">
        <div class="rb-head">
          <div class="rb-title">区域规则</div>
          <span class="rb-note">必须且只能一个默认区域 · 省份不可重复</span>
          <span class="spacer" />
          <el-button size="small" @click="addRegionRule">+ 新增区域</el-button>
        </div>
        <el-table :data="dialog.form.regionRules" size="small" class="rule-table">
          <el-table-column label="区域名" min-width="90">
            <template #default="{ row }"><el-input v-model="row.name" /></template>
          </el-table-column>
          <el-table-column label="省份" min-width="150">
            <template #default="{ row }">
              <el-input
                v-model="row.provinces"
                :disabled="row.default"
                :placeholder="row.default ? '全国' : '如 新疆,西藏'"
              />
            </template>
          </el-table-column>
          <el-table-column label="默认" width="52">
            <template #default="{ row, $index }">
              <el-radio :model-value="row.default" :value="true" @change="setDefaultRule($index)"><span /></el-radio>
            </template>
          </el-table-column>
          <el-table-column label="首重首费" min-width="150">
            <template #default="{ row }">
              <div class="pair">
                <el-input-number
                  v-model="row.firstWeightKg"
                  :min="0.1"
                  :step="0.5"
                  :controls="false"
                  class="w-kg"
                />
                <span class="pair-sep">kg · ¥</span>
                <el-input-number v-model="row.firstFeeYuan" :min="0" :precision="2" :controls="false" class="w-fee" />
              </div>
            </template>
          </el-table-column>
          <el-table-column label="续重续费" min-width="150">
            <template #default="{ row }">
              <div class="pair">
                <span class="pair-sep">+</span>
                <el-input-number
                  v-model="row.extraWeightUnitKg"
                  :min="0.1"
                  :step="0.5"
                  :controls="false"
                  class="w-kg"
                />
                <span class="pair-sep">kg · ¥</span>
                <el-input-number v-model="row.extraFeeYuan" :min="0" :precision="2" :controls="false" class="w-fee" />
              </div>
            </template>
          </el-table-column>
          <el-table-column label="包邮门槛" min-width="110">
            <template #default="{ row }">
              <div class="pair">
                <span class="pair-sep">满 ¥</span>
                <el-input-number v-model="row.freeYuan" :min="0" :precision="2" :controls="false" class="w-fee" />
              </div>
            </template>
          </el-table-column>
          <el-table-column label="停发" width="60">
            <template #default="{ row }"><el-switch v-model="row.disabled" /></template>
          </el-table-column>
          <el-table-column label="操作" width="60">
            <template #default="{ row, $index }">
              <el-button
                link
                type="danger"
                :disabled="row.default"
                :title="row.default ? '默认区域不能删除（必须且只能一个默认区域）' : ''"
                @click="removeRegionRule($index)"
              >
                删除
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <p class="form-tip">
          偏远地区直接在这里维护：新增一行、填省份（如 新疆,西藏）、把首费设成该区域的运费即可，
          该区域的包邮门槛设 0 就表示不包邮。列表页的「偏远地区 / 附加费」由这一行自动汇总。
        </p>
      </div>

      <template #footer>
        <el-button @click="dialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="dialog.saving" @click="onSave">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
/* ---------------- 页头 ---------------- */
.btn-ic {
  margin-right: 4px;
}

/* ---------------- 表格 ---------------- */
.freight-table {
  :deep(th.el-table__cell) {
    background: var(--bg) !important;
  }

  /* 停用模板整行标灰（设计稿），徽标保留自身配色 */
  :deep(tr.row-off td .cell) {
    color: var(--ink-3);
  }

  :deep(tr.row-off td .cell .price) {
    color: var(--ink-3);
  }
}

.cell-strong {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cell-weak {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--ink-3);
}

/* ---------------- 弹窗 ---------------- */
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
  width: 100%;
}

.form-tip {
  flex-basis: 100%;
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-3);
}

/* ---------------- 区域规则表（弹窗内整宽） ---------------- */
.region-block {
  margin-top: 14px;
}

.rb-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.rb-title {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--ink);
}

.rb-note {
  font-size: 12px;
  color: var(--ink-3);
}

.rb-head .spacer {
  flex: 1;
}

.rule-table {
  width: 100%;
}

.pair {
  display: flex;
  align-items: center;
  gap: 4px;

  .pair-sep {
    flex: none;
    font-size: 12px;
    color: var(--ink-3);
  }

  :deep(.w-kg) {
    width: 56px;
  }

  :deep(.w-fee) {
    width: 62px;
  }
}
</style>
