<script setup lang="ts">
/**
 * 曝光位管理（E 批次，2026-10-28）：故事流运营卡。
 *
 * 关键口径：
 * - 故事流每隔 3 张故事卡插一张启用中的卡（sort 小在前），下发即计 viewCount；
 * - linkType: goods 商品详情（linkValue=goodsId）/ form 供货表单 / none 纯展示；
 * - 生效时段 startAt/endAt 毫秒时间戳，0 = 不限；编辑未传字段保留旧值（后端回退）；
 * - 点击转化看 clickCount/viewCount 比值，评估招募卡质量。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { exposureApi, type ExposureItem } from '@/api/content'
import { EXPOSURE_LINK_TYPE, PERM } from '@/config/constants'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'

const loading = ref(false)
const list = ref<ExposureItem[]>([])

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await exposureApi.list()
    list.value = res.list
  } finally {
    loading.value = false
  }
}

onMounted(load)

const totalViews = computed(() => list.value.reduce((s, x) => s + x.viewCount, 0))
const totalClicks = computed(() => list.value.reduce((s, x) => s + x.clickCount, 0))

function ctr(row: ExposureItem): string {
  if (!row.viewCount) return '—'
  return ((row.clickCount / row.viewCount) * 100).toFixed(1) + '%'
}

function linkText(row: ExposureItem): string {
  if (row.linkType === 'none') return '—'
  return `${EXPOSURE_LINK_TYPE[row.linkType] || row.linkType} · ${row.linkValue}`
}

function periodText(row: ExposureItem): string {
  if (!row.startAt && !row.endAt) return '长期'
  const fmt = (ms: number) => (ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '不限')
  return `${fmt(row.startAt)} ~ ${fmt(row.endAt)}`
}

/* ---------------- 新增 / 编辑 ---------------- */

const editDialog = reactive({
  visible: false,
  saving: false,
  form: { id: 0, title: '', image: '', linkType: 'form', linkValue: '', sort: undefined as number | undefined, startAt: '', endAt: '' },
})

function onAdd(): void {
  editDialog.form = { id: 0, title: '', image: '', linkType: 'form', linkValue: '', sort: undefined, startAt: '', endAt: '' }
  editDialog.visible = true
}

function onEdit(row: ExposureItem): void {
  editDialog.form = {
    id: row.id,
    title: row.title,
    image: row.image,
    linkType: row.linkType,
    linkValue: row.linkValue,
    sort: row.sort,
    // P1 修复（2026-11-05）：原 toISOString() 是 UTC，回显比实际早 8 小时，
    // 每编辑保存一次档期整体平移 8 小时。改本地时间格式化（datetime-local 要求本地值）。
    startAt: row.startAt ? toLocalInput(row.startAt) : '',
    endAt: row.endAt ? toLocalInput(row.endAt) : '',
  }
  editDialog.visible = true
}

/** 毫秒 → datetime-local 本地时间字符串（YYYY-MM-DDTHH:mm） */
function toLocalInput(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

async function onSave(): Promise<void> {
  const f = editDialog.form
  // P0 修复（2026-11-05）：原三处校验只 warning 没 return，空表单照样提交。
  // 改为收集全部问题一次提示（用户不用逐条试错）。
  const problems: string[] = []
  if (!f.title.trim()) problems.push('标题')
  if (!f.image.trim()) problems.push('卡图地址')
  if (f.linkType === 'goods' && !Number(f.linkValue)) problems.push('商品 ID')
  if (f.startAt && f.endAt && new Date(f.startAt).getTime() > new Date(f.endAt).getTime()) {
    problems.push('生效开始时间不能晚于结束时间')
  }
  if (problems.length) {
    ElMessage.warning('请检查：' + problems.join('、'))
    return
  }
  editDialog.saving = true
  try {
    const toMs = (v: string) => (v ? new Date(v).getTime() : 0)
    await exposureApi.save({
      ...(f.id ? { id: f.id } : {}),
      title: f.title.trim(),
      image: f.image.trim(),
      linkType: f.linkType,
      ...(f.linkType === 'none' ? {} : { linkValue: f.linkValue.trim() }),
      ...(f.sort !== undefined ? { sort: f.sort } : {}),
      ...(f.startAt ? { startAt: toMs(f.startAt) } : {}),
      ...(f.endAt ? { endAt: toMs(f.endAt) } : {}),
    })
    ElMessage.success(f.id ? '已保存' : '已新增')
    editDialog.visible = false
    await load()
  } finally {
    editDialog.saving = false
  }
}

/** 启停防重复：同一张卡请求进行中禁点 */
const togglingId = ref<number | null>(null)

async function onToggle(row: ExposureItem): Promise<void> {
  if (togglingId.value !== null) return
  togglingId.value = row.id
  try {
    await exposureApi.toggle(row.id)
    ElMessage.success(row.enabled ? '已停用' : '已启用')
    await load()
  } finally {
    togglingId.value = null
  }
}

async function onRemove(row: ExposureItem): Promise<void> {
  try {
    await ElMessageBox.confirm(`删除「${row.title}」？删除后故事流不再展示该卡。`, '删除确认', {
      confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning',
    })
  } catch {
    return
  }
  await exposureApi.remove(row.id)
  ElMessage.success('已删除')
  await load()
}
</script>

<template>
  <div class="page">
    <PanelCard title="曝光位管理">
      <template #extra>
        <span class="stat text-dim">
          曝光 {{ totalViews }} · 点击 {{ totalClicks }}
        </span>
        <el-button v-perm="PERM.CONTENT_EXPOSURE_EDIT" type="primary" size="small" @click="onAdd">新增曝光位</el-button>
      </template>

      <el-alert
        type="info" :closable="false" show-icon class="tip"
        title="曝光卡按顺序穿插在小程序故事流里（每 3 张故事卡插 1 张），下发即计一次曝光。招募卡建议跳「供货表单」，与线索池组成入驻漏斗。"
      />

      <el-table v-loading="loading" :data="list" class="table">
        <el-table-column label="卡图" width="100">
          <template #default="{ row }">
            <el-image :src="row.image" fit="cover" class="thumb" :preview-src-list="[row.image]" preview-teleported />
          </template>
        </el-table-column>
        <el-table-column label="标题" min-width="180" prop="title" />
        <el-table-column label="跳转" min-width="150">
          <template #default="{ row }">{{ linkText(row) }}</template>
        </el-table-column>
        <el-table-column label="顺序" width="70" prop="sort" />
        <el-table-column label="生效时段" min-width="200">
          <template #default="{ row }">{{ periodText(row) }}</template>
        </el-table-column>
        <el-table-column label="曝光 / 点击 / 转化" min-width="150">
          <template #default="{ row }">
            {{ row.viewCount }} / {{ row.clickCount }} / <span class="strong">{{ ctr(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <StatusBadge :tone="row.enabled ? 'g' : 'n'" :text="row.enabled ? '启用中' : '已停用'" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="170" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.CONTENT_EXPOSURE_EDIT" link type="primary" @click="onEdit(row)">编辑</el-button>
            <el-button v-perm="PERM.CONTENT_EXPOSURE_EDIT" link :type="row.enabled ? 'warning' : 'success'" :loading="togglingId === row.id" @click="onToggle(row)">
              {{ row.enabled ? '停用' : '启用' }}
            </el-button>
            <el-button v-perm="PERM.CONTENT_EXPOSURE_EDIT" link type="danger" @click="onRemove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <el-dialog v-model="editDialog.visible" :title="editDialog.form.id ? '编辑曝光位' : '新增曝光位'" width="520px">
      <el-form label-width="90px">
        <el-form-item label="标题" required>
          <el-input v-model="editDialog.form.title" maxlength="32" show-word-limit placeholder="如：您也想把山货卖出去吗？" />
        </el-form-item>
        <el-form-item label="卡图" required>
          <el-input v-model="editDialog.form.image" placeholder="/assets/uploads/xxx.jpg（建议 750×420 竖排适配故事流）" />
        </el-form-item>
        <el-form-item label="跳转类型">
          <el-radio-group v-model="editDialog.form.linkType">
            <el-radio-button value="form">供货表单</el-radio-button>
            <el-radio-button value="goods">商品详情</el-radio-button>
            <el-radio-button value="none">纯展示</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="editDialog.form.linkType === 'goods'" label="商品 ID" required>
          <el-input v-model="editDialog.form.linkValue" placeholder="如：3" />
        </el-form-item>
        <el-form-item label="展示顺序">
          <el-input-number v-model="editDialog.form.sort" :min="0" placeholder="小在前" />
          <span class="text-dim tip-inline">留空则排到最后</span>
        </el-form-item>
        <el-form-item label="生效时段">
          <el-date-picker v-model="editDialog.form.startAt" type="datetime" placeholder="开始（不限则留空）" />
          <span class="text-dim tip-inline">至</span>
          <el-date-picker v-model="editDialog.form.endAt" type="datetime" placeholder="结束（不限则留空）" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="editDialog.saving" @click="onSave">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.tip { margin-bottom: 12px; }
.stat { margin-right: 12px; }
.thumb { width: 72px; height: 40px; border-radius: 6px; display: block; }
.tip-inline { margin: 0 8px; font-size: 12px; }
.strong { font-weight: 600; }
</style>
