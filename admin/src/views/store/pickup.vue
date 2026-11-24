<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { storeApi, type FarmerStoreItem, type PickupPointItem } from '@/api/store'
import { PERM } from '@/config/constants'
import { isValidBusinessHours, isValidPhone } from '@/utils/validation'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'
import RegionCascader from '@/components/RegionCascader.vue'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const list = ref<PickupPointItem[]>([])
const stores = ref<FarmerStoreItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const pageSize = ref(20)
const visible = ref(false)
const hasSavedPhone = ref(false)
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

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await storeApi.points({ pageNum: pageNum.value, pageSize: pageSize.value })
    list.value = res.list
    total.value = res.total
  } finally {
    loading.value = false
  }
}

async function loadStores(): Promise<void> {
  const res = await storeApi.list({ pageNum: 1, pageSize: 100 })
  stores.value = res.list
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
  if (!form.contactPhone.trim()) delete payload.contactPhone
  await storeApi.savePoint(payload)
  ElMessage.success('履约点已保存')
  visible.value = false
  load()
}

onMounted(async () => {
  await runLoad(() => Promise.all([load(), loadStores()]))
})
</script>

<template>
  <PanelCard title="履约点管理" subtitle="自提点、发货点或两者兼有；农户审核通过不会自动创建线下自提点">
    <template #extra>
      <el-button v-perm="PERM.SHOP_SAVE" type="primary" @click="openCreate">新建履约点</el-button>
    </template>
    <el-table v-loading="loading" :data="list" empty-text="暂无履约点">
      <el-table-column label="履约点" min-width="200">
        <template #default="{ row }">
          <div class="name">{{ row.name }}</div>
          <div class="sub">{{ row.farmerName }}</div>
        </template>
      </el-table-column>
      <el-table-column label="类型" prop="pointTypeText" width="120" />
      <el-table-column label="联系人" prop="contactName" width="120" />
      <el-table-column label="联系电话" prop="phoneMasked" width="140" />
      <el-table-column label="地址" min-width="280" show-overflow-tooltip>
        <template #default="{ row }">{{ row.province }}{{ row.city }}{{ row.district }}{{ row.address }}</template>
      </el-table-column>
      <el-table-column label="营业时间" width="170">
        <template #default="{ row }">
          <span :class="{ 'hours-bad': !isValidBusinessHours(row.businessHours) }">{{ row.businessHours }}</span>
          <el-tag v-if="!isValidBusinessHours(row.businessHours)" type="danger" size="small" style="margin-left: 6px">
            格式有误
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="100">
        <template #default="{ row }">{{ row.status === 'active' ? '启用' : '停用' }}</template>
      </el-table-column>
      <el-table-column label="操作" width="100">
        <template #default="{ row }">
          <el-button v-perm="PERM.SHOP_SAVE" link type="primary" @click="openEdit(row)">编辑</el-button>
        </template>
      </el-table-column>
    </el-table>
    <Pager v-model:page-num="pageNum" :total="total" :page-size="pageSize" unit="个履约点" @update:page-num="load" />
  </PanelCard>

  <el-dialog v-model="visible" :title="form.pickupPointId ? '编辑履约点' : '新建履约点'" width="580px">
    <el-form label-width="100px">
      <el-form-item label="所属店铺" required>
        <el-select v-model="form.storeId" style="width: 100%">
          <el-option v-for="s in stores" :key="s.storeId" :label="s.storeName" :value="s.storeId" />
        </el-select>
      </el-form-item>
      <el-form-item label="名称" required><el-input v-model="form.name" /></el-form-item>
      <el-form-item label="类型">
        <el-radio-group v-model="form.pointType">
          <el-radio value="pickup">自提点</el-radio>
          <el-radio value="ship_from">发货点</el-radio>
          <el-radio value="both">两者兼有</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="联系人"><el-input v-model="form.contactName" /></el-form-item>
      <el-form-item label="联系电话" :required="!hasSavedPhone">
        <el-input
          v-model="form.contactPhone"
          :placeholder="hasSavedPhone ? '留空表示不修改原电话' : '手机号或带区号的座机号'"
        />
      </el-form-item>
      <el-form-item label="省市区" required>
        <RegionCascader
          :province="form.province"
          :city="form.city"
          :district="form.district"
          @update:province="form.province = $event"
          @update:city="form.city = $event"
          @update:district="form.district = $event"
        />
      </el-form-item>
      <el-form-item label="详细地址" required><el-input v-model="form.address" type="textarea" :rows="2" /></el-form-item>
      <el-form-item label="营业时间" required>
        <div class="hours">
          <template v-if="!businessMulti">
            <el-time-picker
              v-model="businessStart"
              format="HH:mm"
              value-format="HH:mm"
              :clearable="false"
              placeholder="开始"
              style="width: 130px"
            />
            <span class="hours-sep">至</span>
            <el-time-picker
              v-model="businessEnd"
              format="HH:mm"
              value-format="HH:mm"
              :clearable="false"
              placeholder="结束"
              style="width: 130px"
            />
          </template>
          <el-input v-else v-model="businessText" class="hours-text" placeholder="如 08:00-12:00,14:00-19:00" />
          <el-button link type="primary" size="small" @click="toggleBusinessMulti">
            {{ businessMulti ? '改为单时段' : '多时段 / 跨午夜？' }}
          </el-button>
        </div>
        <div class="form-tip">
          {{ businessMulti ? '多段用逗号分隔，时间范围 00:00–24:00，如 08:00-12:00,14:00-19:00' : '选择开始/结束时间；支持跨午夜，如 20:00 至 02:00' }}
        </div>
      </el-form-item>
      <el-form-item label="启用状态">
        <el-radio-group v-model="form.status">
          <el-radio value="active">启用</el-radio>
          <el-radio value="suspended">停用</el-radio>
        </el-radio-group>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.name { font-weight: 600; }
.sub { margin-top: 3px; font-size: 12px; color: var(--ink-3); }
.region { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; width: 100%; }
.hours { display: flex; align-items: center; gap: 8px; width: 100%; }
.hours :deep(.el-input) { flex: 0 0 130px; }
.hours :deep(.hours-text) { flex: 1 1 auto; }
.hours-sep { flex: 0 0 auto; font-size: 13px; color: var(--ink-3); }
.hours-bad { color: var(--el-color-danger); }
.form-tip { margin-top: 4px; font-size: 12px; color: var(--ink-3); }
</style>
