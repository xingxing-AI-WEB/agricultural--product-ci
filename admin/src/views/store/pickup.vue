<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { storeApi, type FarmerStoreItem, type PickupPointItem } from '@/api/store'
import { BIZ, PERM, type Tone } from '@/config/constants'
import { isValidBusinessHours, isValidPhone } from '@/utils/validation'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import RegionCascader from '@/components/RegionCascader.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const list = ref<PickupPointItem[]>([])
const stores = ref<FarmerStoreItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const pageSize = ref(20)
const visible = ref(false)
/** 保存中：防双击重复创建履约点（QA 一般项） */
const saving = ref(false)
const hasSavedPhone = ref(false)
/** 编辑时展示已配置的脱敏号码（设计稿：已配置（138****8001），留空则不修改） */
const savedPhoneMask = ref('')
/* 营业时间：默认用两个时间选择器；历史多时段/脏数据用文本模式兜底 */
const businessStart = ref('08:00')
const businessEnd = ref('19:00')
const businessMulti = ref(false)
const businessText = ref('')
const form = reactive({
  pickupPointId: 0,
  storeId: 0,
  name: '',
  pointType: 'pickup',
  contactName: '',
  contactPhone: '',
  province: '',
  city: '',
  district: '',
  address: '',
  businessHours: '08:00-19:00',
  status: 'active',
})

/** 弹窗标题：编辑时带履约点名（设计稿「编辑履约点 · 景宁山货自提点」） */
const dialogTitle = computed(() => (form.pickupPointId ? `编辑履约点 · ${form.name}` : '新建履约点'))

/** 启用状态 Switch ↔ status 字符串（active / suspended 与服务端枚举一致） */
const statusEnabled = computed({
  get: () => form.status === 'active',
  set: (v: boolean) => {
    form.status = v ? 'active' : 'suspended'
  },
})

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await storeApi.points({ pageNum: pageNum.value, pageSize: pageSize.value })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

async function loadStores(): Promise<void> {
  const res = await storeApi.list({ pageNum: 1, pageSize: BIZ.MAX_PAGE_SIZE })
  stores.value = res.list
}

/** 表格副行：所属农户（有店名时带上，便于区分同名农户的履约点） */
function pointSub(row: PickupPointItem): string {
  const base = `所属农户：${row.farmerName || '—'}`
  const store = stores.value.find((s) => s.storeId === row.storeId)
  return store?.storeName ? `${base}（${store.storeName}）` : base
}

/** 类型徽标：发货点绿色，自提点 / 两者兼有蓝色（对齐设计稿） */
function typeTone(row: PickupPointItem): Tone {
  return row.pointType === 'ship_from' ? 'g' : 'b'
}

/** 地址：省市区 + 详细地址，中间加间隔符（设计稿「贵州省黔东南州雷山县 · 雷公山乡排桑村 12 组」） */
function pointAddress(row: PickupPointItem): string {
  const region = [row.province, row.city, row.district].filter(Boolean).join('')
  return region ? `${region} · ${row.address}` : row.address
}

/** 营业时间 → 选择器/文本两种编辑态；无效旧值放文本模式，避免被悄悄改掉 */
function parseBusinessHours(raw: string): void {
  const text = String(raw || '').trim()
  const parts = text.split(/[,，;；]/).map((x) => x.trim()).filter(Boolean)
  if (!parts.length) {
    businessMulti.value = false
    businessStart.value = '08:00'
    businessEnd.value = '19:00'
    return
  }
  if (parts.length > 1) {
    businessMulti.value = true
    businessText.value = text
    return
  }
  const m = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d|24:00)$/.exec(parts[0])
  if (m && m[1] !== m[2]) {
    businessMulti.value = false
    businessStart.value = m[1]
    businessEnd.value = m[2]
    return
  }
  // 99:00 之类的历史脏数据：保留原文让运营看得见，保存时强制修正
  businessMulti.value = true
  businessText.value = text
}

function businessHoursValue(): string {
  return businessMulti.value ? String(businessText.value || '').trim() : `${businessStart.value}-${businessEnd.value}`
}

function toggleBusinessMulti(): void {
  if (businessMulti.value) {
    // 从多时段回单时段：取第一段
    const first = String(businessText.value || '').split(/[,，;；]/)[0].trim()
    const m = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d|24:00)$/.exec(first)
    businessStart.value = m && m[1] !== m[2] ? m[1] : '08:00'
    businessEnd.value = m && m[1] !== m[2] ? m[2] : '19:00'
    businessMulti.value = false
    return
  }
  businessText.value = `${businessStart.value}-${businessEnd.value}`
  businessMulti.value = true
}

function openCreate(): void {
  hasSavedPhone.value = false
  savedPhoneMask.value = ''
  businessMulti.value = false
  businessStart.value = '08:00'
  businessEnd.value = '19:00'
  businessText.value = ''
  Object.assign(form, {
    pickupPointId: 0,
    storeId: stores.value[0]?.storeId ?? 0,
    name: '',
    pointType: 'pickup',
    contactName: '',
    contactPhone: '',
    province: '',
    city: '',
    district: '',
    address: '',
    businessHours: '08:00-19:00',
    status: 'active',
  })
  visible.value = true
}

function openEdit(row: PickupPointItem): void {
  Object.assign(form, row, { contactPhone: '' })
  hasSavedPhone.value = !!row.phoneMasked && row.phoneMasked !== '-'
  savedPhoneMask.value = row.phoneMasked
  parseBusinessHours(row.businessHours)
  visible.value = true
}

async function save(): Promise<void> {
  if (!form.storeId || !form.name.trim() || !form.address.trim()) {
    ElMessage.warning('所属店铺、名称和详细地址必填')
    return
  }
  if (!form.contactName.trim()) {
    ElMessage.warning('请填写履约点联系人')
    return
  }
  if (form.address.trim().length < 5 || /测试|test/i.test(form.address)) {
    ElMessage.warning('请填写真实的详细地址（至少 5 个字，不能是测试串）')
    return
  }
  if (!form.province.trim() || !form.city.trim() || !form.district.trim()) {
    ElMessage.warning('请完整填写省、市、区县（只填详细地址无法定位配送范围）')
    return
  }
  if (!form.contactPhone.trim() && !hasSavedPhone.value) {
    ElMessage.warning('请填写履约点联系电话')
    return
  }
  if (form.contactPhone.trim() && !isValidPhone(form.contactPhone)) {
    ElMessage.warning('联系电话格式不正确，请填写手机号或带区号的座机号')
    return
  }
  const businessHours = businessHoursValue()
  if (!isValidBusinessHours(businessHours)) {
    ElMessage.warning(
      businessMulti.value
        ? '多时段格式如 08:00-12:00,14:00-19:00，时间必须在 00:00–24:00 之间且开始不等于结束'
        : '开始和结束时间不能相同',
    )
    return
  }
  const payload: Record<string, unknown> = { ...form, businessHours }
  // 电话留空 = 不修改原号码（服务端对 undefined 不落库）
  if (!form.contactPhone.trim()) delete payload.contactPhone
  // QA 一般项：保存按钮此前无 loading —— 双击会重复创建履约点
  if (saving.value) return
  saving.value = true
  try {
    await storeApi.savePoint(payload)
    ElMessage.success('履约点已保存')
    visible.value = false
    load()
  } finally {
    saving.value = false
  }
}

onMounted(async () => {
  await runLoad(() => Promise.all([load(), loadStores()]))
})
</script>

<template>
  <div class="page">
    <!-- 页面标题独立成行（设计稿 A07：20px 标题 + 副标 + 新建主按钮） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">履约点管理</div>
        <div class="ph-sub">自提点 / 发货点 / 两者兼有履约点台账 · 农户审核通过不会自动建立线下自提点</div>
      </div>
      <div class="ph-actions">
        <el-button v-perm="PERM.SHOP_SAVE" type="primary" @click="openCreate">
          <el-icon class="btn-ic"><Plus /></el-icon>新建履约点
        </el-button>
      </div>
    </div>

    <!-- 履约点台账 -->
    <PanelCard body-class="no-pad">
      <el-table v-loading="loading" class="point-table" :data="list" empty-text="暂无履约点" style="width: 100%">
        <el-table-column label="履约点 / 农户" min-width="220">
          <template #default="{ row }">
            <div class="cell-strong">{{ row.name }}</div>
            <div class="cell-weak ellipsis">{{ pointSub(row) }}</div>
          </template>
        </el-table-column>
        <el-table-column label="类型" width="120">
          <template #default="{ row }">
            <StatusBadge :tone="typeTone(row)" :text="row.pointTypeText" />
          </template>
        </el-table-column>
        <el-table-column label="联系人" width="120" prop="contactName" />
        <el-table-column label="电话" width="140" prop="phoneMasked" />
        <el-table-column label="地址" min-width="280" show-overflow-tooltip>
          <template #default="{ row }">{{ pointAddress(row) }}</template>
        </el-table-column>
        <el-table-column label="营业时间" width="190">
          <template #default="{ row }">
            <template v-if="isValidBusinessHours(row.businessHours)">{{ row.businessHours }}</template>
            <template v-else>
              <div class="hours-bad">{{ row.businessHours }}</div>
              <div class="row-alert">格式非法，请修改为 HH:MM</div>
            </template>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <StatusBadge :tone="row.status === 'active' ? 'g' : 'n'" :text="row.status === 'active' ? '启用' : '停用'" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="120">
          <template #default="{ row }">
            <el-button v-perm="PERM.SHOP_SAVE" link type="primary" @click="openEdit(row)">编辑</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager v-model:page-num="pageNum" :total="total" :page-size="pageSize" @update:page-num="load" />
    </PanelCard>

    <!-- 新建 / 编辑弹窗 -->
    <el-dialog v-model="visible" :title="dialogTitle" width="520px">
      <el-form label-width="130px">
        <el-form-item label="所属店铺" required>
          <el-select v-model="form.storeId" placeholder="请选择店铺" style="width: 100%">
            <el-option v-for="s in stores" :key="s.storeId" :label="s.storeName" :value="s.storeId" />
          </el-select>
        </el-form-item>
        <el-form-item label="履约点名称" required>
          <el-input v-model="form.name" placeholder="请输入履约点名称" />
        </el-form-item>
        <el-form-item label="类型" required>
          <el-radio-group v-model="form.pointType">
            <el-radio value="pickup">自提点</el-radio>
            <el-radio value="ship_from">发货点</el-radio>
            <el-radio value="both">两者兼有</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="联系人" required>
          <el-input v-model="form.contactName" placeholder="请输入联系人" />
        </el-form-item>
        <el-form-item label="联系电话" :required="!hasSavedPhone">
          <el-input
            v-model="form.contactPhone"
            :placeholder="hasSavedPhone ? `已配置（${savedPhoneMask}），留空则不修改` : '手机号或带区号的座机号'"
          />
          <div class="form-tip">首次配置必须填写联系电话；已配置的留空即保持原号码不变。</div>
        </el-form-item>
        <el-form-item label="所在地区" required>
          <RegionCascader
            :province="form.province"
            :city="form.city"
            :district="form.district"
            @update:province="form.province = $event"
            @update:city="form.city = $event"
            @update:district="form.district = $event"
          />
        </el-form-item>
        <el-form-item label="详细地址" required>
          <el-input v-model="form.address" type="textarea" :rows="2" placeholder="请输入详细地址（不少于 5 个字）" />
          <div class="form-tip">详细地址不少于 5 个字，且不能包含测试字样。</div>
        </el-form-item>
        <el-form-item label="营业时间" required>
          <div class="hours">
            <template v-if="!businessMulti">
              <el-time-picker
                v-model="businessStart"
                format="HH:mm"
                value-format="HH:mm"
                :clearable="false"
                placeholder="开始 08:00"
                style="width: 130px"
              />
              <span class="hours-sep">至</span>
              <el-time-picker
                v-model="businessEnd"
                format="HH:mm"
                value-format="HH:mm"
                :clearable="false"
                placeholder="结束 19:00"
                style="width: 130px"
              />
            </template>
            <el-input v-else v-model="businessText" class="hours-text" placeholder="如 08:00-12:00,14:00-19:00" />
            <el-button link type="primary" size="small" @click="toggleBusinessMulti">
              {{ businessMulti ? '改为单时段' : '多时段 / 跨午夜？' }}
            </el-button>
          </div>
          <div class="form-tip">
            {{
              businessMulti
                ? '多段用逗号分隔，时间范围 00:00–24:00，如 08:00-12:00,14:00-19:00'
                : '选择开始/结束时间；支持跨午夜，如 20:00 至 02:00'
            }}
          </div>
        </el-form-item>
        <el-form-item label="启用状态">
          <el-switch v-model="statusEnabled" active-text="启用（对买家可见）" inactive-text="停用" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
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
.point-table {
  :deep(th.el-table__cell) {
    background: var(--bg) !important;
  }
}

.cell-strong {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ink);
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

/* 营业时间格式非法标红（设计稿：格式非法，请修改为 HH:MM） */
.hours-bad {
  font-size: 13px;
  font-weight: 500;
  color: var(--red);
}

.row-alert {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--red);
}

/* ---------------- 弹窗 ---------------- */
.hours {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.hours :deep(.el-input) {
  flex: 0 0 130px;
}

.hours :deep(.hours-text) {
  flex: 1 1 auto;
}

.hours-sep {
  flex: 0 0 auto;
  font-size: 13px;
  color: var(--ink-3);
}

.form-tip {
  flex-basis: 100%;
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-3);
}
</style>
