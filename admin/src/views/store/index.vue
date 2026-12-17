<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { storeApi, type FarmerStoreItem } from '@/api/store'
import { PERM } from '@/config/constants'
import { isValidPhone } from '@/utils/validation'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import RegionCascader from '@/components/RegionCascader.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const keyword = ref('')
const list = ref<FarmerStoreItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const pageSize = ref(20)
const editVisible = ref(false)
/** 保存中：防双击重复提交（QA 一般项） */
const saving = ref(false)
const dispatchConfigured = ref(false)
/** 编辑弹窗抬头（设计稿弹窗态：店铺：X · 归属农户：Y），打开时快照，不随表单输入变动 */
const editHeader = reactive({ storeName: '', farmerName: '', phoneMask: '' })
/** 原始发货地区文本：级联未选全时原样保留，避免「湖南湘西·十八洞村」这类旧格式被静默清掉 */
const regionOriginal = ref('')
/** 发货地区超出「省 市 区县」的第 4 段（村组等），保存时原样带回，不丢数据 */
const regionExtra = ref('')
const region = reactive({ province: '', city: '', district: '' })

const form = reactive({
  storeId: 0,
  storeName: '',
  intro: '',
  dispatchContactName: '',
  dispatchPhone: '',
  dispatchAddress: '',
})

/** 省市区级联 → 服务端 dispatchRegion 文本；级联没选全时保留原文 */
function effectiveRegion(): string {
  const filled = region.province.trim() && region.city.trim() && region.district.trim()
  if (!filled) return regionOriginal.value
  return [region.province.trim(), region.city.trim(), region.district.trim(), ...regionExtra.value.split(/\s+/)]
    .filter(Boolean)
    .join(' ')
}

/** dispatchRegion 兼容「省 市 区县」空格分隔与「省·市·区县」旧格式 */
function parseRegion(raw: string): void {
  const tokens = String(raw || '')
    .split(/[\s·]+/)
    .map((x) => x.trim())
    .filter(Boolean)
  region.province = tokens[0] || ''
  region.city = tokens[1] || ''
  region.district = tokens[2] || ''
  regionExtra.value = tokens.slice(3).join(' ')
}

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

function search(): void {
  pageNum.value = 1
  load()
}

/** 重置：清空搜索条件后回第一页 */
function resetQuery(): void {
  keyword.value = ''
  search()
}

function openEdit(row: FarmerStoreItem): void {
  Object.assign(form, {
    storeId: row.storeId,
    storeName: row.storeName,
    intro: row.intro,
    dispatchContactName: row.dispatchContactName,
    dispatchPhone: '',
    dispatchAddress: row.dispatchAddress,
  })
  regionOriginal.value = row.dispatchRegion
  parseRegion(row.dispatchRegion)
  editHeader.storeName = row.storeName
  editHeader.farmerName = row.farmerName
  editHeader.phoneMask = row.dispatchPhoneMasked
  dispatchConfigured.value = row.dispatchConfigured
  editVisible.value = true
}

async function save(): Promise<void> {
  const regionText = effectiveRegion()
  if (!form.storeName.trim()) {
    ElMessage.warning('店铺名称不能为空')
    return
  }
  if (!form.dispatchContactName.trim() || !regionText.trim() || !form.dispatchAddress.trim()) {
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
  const payload: Record<string, unknown> = { ...form, dispatchRegion: regionText }
  // 电话留空 = 不修改原号码（服务端对 undefined 不落库）
  if (!form.dispatchPhone.trim()) delete payload.dispatchPhone
  // QA 一般项：保存按钮此前无 loading —— 双击会重复提交同一份店铺配置
  if (saving.value) return
  saving.value = true
  try {
    await storeApi.save(payload)
    ElMessage.success('店铺已保存')
    editVisible.value = false
    load()
  } finally {
    saving.value = false
  }
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 页面标题独立成行（设计稿 A06：20px 标题 + 副标） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">店铺管理</div>
        <div class="ph-sub">认证通过自动建店，店名取入驻名称</div>
      </div>
    </div>

    <!-- 工具栏：店铺名 / 农户名搜索 + 查询 + 重置 -->
    <PanelCard class="filter-panel">
      <div class="toolbar">
        <el-input
          v-model="keyword"
          clearable
          placeholder="搜索店铺名 / 农户名"
          class="w-search"
          @keyup.enter="search"
          @clear="search"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" @click="search">查询</el-button>
        <el-button @click="resetQuery">重置</el-button>
        <span class="spacer" />
        <span class="toolbar-note">认证通过的农户将自动建店，无需手动新建</span>
      </div>
    </PanelCard>

    <!-- 店铺台账 -->
    <PanelCard body-class="no-pad">
      <el-table v-loading="loading" class="store-table" :data="list" empty-text="暂无店铺" style="width: 100%">
        <el-table-column label="店铺（店铺名 / 联系人）" min-width="220">
          <template #default="{ row }">
            <div class="cell-strong">{{ row.storeName }}</div>
            <!-- 店名现在取入驻填的店铺名称，再复述一次农户名会变成两行一样的字 -->
            <div v-if="row.contactName" class="cell-sub">联系人：{{ row.contactName }}</div>
          </template>
        </el-table-column>
        <el-table-column label="在售 / 共" width="110">
          <template #default="{ row }">
            <b>{{ row.onSaleCount }}</b><span class="cell-weak"> / 共 {{ row.goodsCount }}</span>
          </template>
        </el-table-column>
        <el-table-column label="待发货" width="90" prop="pendingShipCount" />
        <el-table-column label="发货联系人" min-width="170">
          <template #default="{ row }">
            <template v-if="row.dispatchConfigured">
              <div class="cell-strong">{{ row.dispatchContactName }}</div>
              <div class="cell-sub">{{ row.dispatchPhoneMasked }}</div>
            </template>
            <template v-else>
              <div class="unset">未配置</div>
              <div class="row-alert">首次配置必须填写发货联系人</div>
            </template>
          </template>
        </el-table-column>
        <el-table-column label="发货地址" min-width="280" show-overflow-tooltip>
          <template #default="{ row }">
            <template v-if="row.dispatchConfigured">{{ row.dispatchRegion }}{{ row.dispatchAddress }}</template>
            <template v-else>
              <div class="unset">未配置</div>
              <div class="row-alert">未配置发货地址，无法打单</div>
            </template>
          </template>
        </el-table-column>
        <el-table-column label="农户电话" width="130" prop="phoneMasked" />
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <StatusBadge
              :tone="row.status === 'active' ? 'g' : 'n'"
              :text="row.status === 'active' ? '营业中' : '已停业'"
            />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="96" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.SHOP_SAVE" link type="primary" @click="openEdit(row)">编辑</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager v-model:page-num="pageNum" :total="total" :page-size="pageSize" @update:page-num="load" />
    </PanelCard>

    <!-- 编辑弹窗 -->
    <el-dialog v-model="editVisible" title="编辑店铺" width="520px">
      <el-form label-width="130px">
        <div class="dialog-intro">
          店铺：<b>{{ editHeader.storeName }}</b>
          <template v-if="editHeader.farmerName"> · 归属农户：{{ editHeader.farmerName }}</template>
        </div>
        <el-form-item label="店铺名称" required>
          <el-input v-model="form.storeName" maxlength="64" placeholder="请输入店铺名称" />
        </el-form-item>
        <el-form-item label="店铺简介">
          <el-input v-model="form.intro" type="textarea" :rows="3" maxlength="500" placeholder="一句话介绍店铺（选填）" />
        </el-form-item>
        <el-alert
          type="info"
          :closable="false"
          show-icon
          title="发货地址是包裹寄出地"
          description="用于生成打单面单与运费计算，请与实际发货地保持一致。"
          style="margin-bottom: 14px"
        />
        <el-form-item label="发货联系人" required>
          <el-input v-model="form.dispatchContactName" placeholder="请输入发货联系人" />
        </el-form-item>
        <el-form-item label="联系电话" :required="!dispatchConfigured">
          <el-input
            v-model="form.dispatchPhone"
            :placeholder="dispatchConfigured ? `已配置（${editHeader.phoneMask}），留空则不修改` : '手机号或带区号的座机号'"
          />
          <div class="form-tip">首次配置必须填写联系电话；已配置的留空即保持原号码不变。</div>
        </el-form-item>
        <el-form-item label="所在地区" required>
          <RegionCascader
            :province="region.province"
            :city="region.city"
            :district="region.district"
            @update:province="region.province = $event"
            @update:city="region.city = $event"
            @update:district="region.district = $event"
          />
        </el-form-item>
        <el-form-item label="详细地址" required>
          <el-input
            v-model="form.dispatchAddress"
            type="textarea"
            :rows="2"
            placeholder="请输入详细地址（不少于 5 个字）"
          />
          <div class="form-tip">详细地址不少于 5 个字，且不能包含测试字样。</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
/* ---------------- 工具栏 ---------------- */
.filter-panel {
  :deep(.panel-bd) {
    padding: 12px 16px;
  }
}

.w-search {
  width: 240px;
}

.toolbar-note {
  font-size: 12px;
  color: var(--ink-3);
}

/* ---------------- 表格 ---------------- */
.store-table {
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

.cell-sub {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--ink-3);
}

.cell-weak {
  font-size: 12px;
  color: var(--ink-3);
}

/* 未配置标红（发货联系人 / 发货地址） */
.unset {
  font-size: 13px;
  color: var(--red);
}

.row-alert {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--red);
}

/* ---------------- 弹窗 ---------------- */
.dialog-intro {
  margin-bottom: 14px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--ink-2);

  b {
    font-weight: 600;
    color: var(--ink);
  }
}

.form-tip {
  flex-basis: 100%;
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-3);
}
</style>
