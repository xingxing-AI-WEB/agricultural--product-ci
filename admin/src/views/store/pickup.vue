<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { storeApi, type FarmerStoreItem, type PickupPointItem } from '@/api/store'
import { PERM } from '@/config/constants'
import { isValidBusinessHours, isValidPhone } from '@/utils/validation'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'

const loading = ref(false)
const list = ref<PickupPointItem[]>([])
const stores = ref<FarmerStoreItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const pageSize = ref(20)
const visible = ref(false)
const hasSavedPhone = ref(false)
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

function openCreate(): void {
  hasSavedPhone.value = false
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
  visible.value = true
}

async function save(): Promise<void> {
  if (!form.storeId || !form.name.trim() || !form.address.trim()) {
    ElMessage.warning('所属店铺、名称和详细地址必填')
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
  if (!isValidBusinessHours(form.businessHours)) {
    ElMessage.warning('营业时间格式应为 08:00-19:00，可填写多段，如 08:00-12:00,14:00-19:00')
    return
  }
  const payload: Record<string, unknown> = { ...form }
  if (!form.contactPhone.trim()) delete payload.contactPhone
  await storeApi.savePoint(payload)
  ElMessage.success('履约点已保存')
  visible.value = false
  load()
}

onMounted(async () => {
  await Promise.all([load(), loadStores()])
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
      <el-table-column label="营业时间" prop="businessHours" width="140" />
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
        <div class="region">
          <el-input v-model="form.province" placeholder="省" />
          <el-input v-model="form.city" placeholder="市" />
          <el-input v-model="form.district" placeholder="区县" />
        </div>
      </el-form-item>
      <el-form-item label="详细地址" required><el-input v-model="form.address" type="textarea" :rows="2" /></el-form-item>
      <el-form-item label="营业时间" required>
        <el-input v-model="form.businessHours" placeholder="08:00-19:00" />
        <div class="form-tip">24 小时制；多段用逗号分隔；支持跨午夜，如 20:00-02:00</div>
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
.form-tip { margin-top: 4px; font-size: 12px; color: var(--ink-3); }
</style>
