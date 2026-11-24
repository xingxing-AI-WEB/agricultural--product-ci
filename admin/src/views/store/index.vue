<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { storeApi, type FarmerStoreItem } from '@/api/store'
import { PERM } from '@/config/constants'
import { isValidPhone } from '@/utils/validation'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const keyword = ref('')
const list = ref<FarmerStoreItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const pageSize = ref(20)
const editVisible = ref(false)
const dispatchConfigured = ref(false)
const form = reactive({
  storeId: 0,
  storeName: '',
  intro: '',
  dispatchContactName: '',
  dispatchPhone: '',
  dispatchRegion: '',
  dispatchAddress: '',
})

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await storeApi.list({ keyword: keyword.value.trim(), pageNum: pageNum.value, pageSize: pageSize.value })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function openEdit(row: FarmerStoreItem): void {
  Object.assign(form, {
    storeId: row.storeId,
    storeName: row.storeName,
    intro: row.intro,
    dispatchContactName: row.dispatchContactName,
    dispatchPhone: '',
    dispatchRegion: row.dispatchRegion,
    dispatchAddress: row.dispatchAddress,
  })
  dispatchConfigured.value = row.dispatchConfigured
  editVisible.value = true
}

async function save(): Promise<void> {
  if (!form.storeName.trim()) {
    ElMessage.warning('店铺名称不能为空')
    return
  }
  if (!form.dispatchContactName.trim() || !form.dispatchRegion.trim() || !form.dispatchAddress.trim()) {
    ElMessage.warning('请完整填写发货联系人、发货地区和发货地址')
    return
  }
  if (form.dispatchAddress.trim().length < 5 || /测试|test/i.test(form.dispatchAddress)) {
    ElMessage.warning('请填写真实的发货详细地址（至少 5 个字，不能是测试串）')
    return
  }
  if (!form.dispatchPhone.trim() && !dispatchConfigured.value) {
    ElMessage.warning('首次配置发货地址时必须填写发货电话')
    return
  }
  if (form.dispatchPhone.trim() && !isValidPhone(form.dispatchPhone)) {
    ElMessage.warning('发货电话格式不正确，请填写手机号或带区号的座机号')
    return
  }
  const payload: Record<string, unknown> = { ...form }
  if (!form.dispatchPhone.trim()) delete payload.dispatchPhone
  await storeApi.save(payload)
  ElMessage.success('店铺已保存')
  editVisible.value = false
  load()
}

onMounted(() => runLoad(load))
</script>

<template>
  <PanelCard title="店铺管理" subtitle="农户认证通过后自动创建专属线上店铺；店铺名称取农户入驻时填写的店铺名称">
    <div class="toolbar">
      <el-input v-model="keyword" clearable placeholder="店铺名 / 农户名" style="width: 220px" @keyup.enter="load" />
      <el-button @click="load">查询</el-button>
    </div>
    <el-table v-loading="loading" :data="list" empty-text="暂无店铺">
      <el-table-column label="店铺" min-width="220">
        <template #default="{ row }">
          <div class="store-name">{{ row.storeName }}</div>
          <!-- 店名现在取入驻填的店铺名称，再复述一次农户名会变成两行一样的字 -->
          <div v-if="row.contactName" class="sub">联系人 {{ row.contactName }}</div>
        </template>
      </el-table-column>
      <el-table-column label="商品" width="150">
        <template #default="{ row }">在售 {{ row.onSaleCount }} / 共 {{ row.goodsCount }}</template>
      </el-table-column>
      <el-table-column label="待发货" prop="pendingShipCount" width="100" />
      <el-table-column label="发货联系人" min-width="150">
        <template #default="{ row }">
          <span v-if="row.dispatchConfigured">{{ row.dispatchContactName }} {{ row.dispatchPhoneMasked }}</span>
          <span v-else class="text-warn">未配置</span>
        </template>
      </el-table-column>
      <el-table-column label="发货地址（包裹寄出地）" min-width="280" show-overflow-tooltip>
        <template #default="{ row }">
          {{ row.dispatchConfigured ? row.dispatchRegion + row.dispatchAddress : '未配置，商家无法打单发货' }}
        </template>
      </el-table-column>
      <el-table-column label="农户联系电话" prop="phoneMasked" width="140" />
      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <el-tag :type="row.status === 'active' ? 'success' : 'info'">
            {{ row.status === 'active' ? '营业中' : '已停用' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="100" fixed="right">
        <template #default="{ row }">
          <el-button v-perm="PERM.SHOP_SAVE" link type="primary" @click="openEdit(row)">编辑</el-button>
        </template>
      </el-table-column>
    </el-table>
    <Pager v-model:page-num="pageNum" :total="total" :page-size="pageSize" unit="家店铺" @update:page-num="load" />
  </PanelCard>

  <el-dialog v-model="editVisible" title="编辑店铺" width="560px">
    <el-form label-width="100px">
      <el-form-item label="店铺名称"><el-input v-model="form.storeName" maxlength="64" /></el-form-item>
      <el-form-item label="店铺简介"><el-input v-model="form.intro" type="textarea" :rows="3" maxlength="500" /></el-form-item>
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="发货地址是商家把包裹寄出的地址，不是买家的收货地址"
        description="请填写真实联系人、电话和上门取件地址，商家发货与物流核验会使用这里的信息。"
        style="margin-bottom: 14px"
      />
      <el-form-item label="发货联系人" required><el-input v-model="form.dispatchContactName" /></el-form-item>
      <el-form-item label="发货电话" :required="!dispatchConfigured">
        <el-input
          v-model="form.dispatchPhone"
          :placeholder="dispatchConfigured ? '留空表示不修改原电话' : '手机号或带区号的座机号'"
        />
      </el-form-item>
      <el-form-item label="所在地区" required><el-input v-model="form.dispatchRegion" placeholder="省 市 区县" /></el-form-item>
      <el-form-item label="详细地址" required><el-input v-model="form.dispatchAddress" type="textarea" :rows="2" placeholder="街道、门牌号、村组" /></el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="editVisible = false">取消</el-button>
      <el-button type="primary" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.toolbar { display: flex; gap: 8px; margin-bottom: 14px; }
.store-name { font-weight: 600; }
.sub { margin-top: 3px; font-size: 12px; color: var(--ink-3); }
.text-warn { color: var(--el-color-danger); font-size: 12px; }
</style>
