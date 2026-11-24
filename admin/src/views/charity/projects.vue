<script setup lang="ts">
/** 助残项目运营管理：只保留公益项目，不再承载 Banner 与专区内容后台。 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { charityApi, type CharityProjectItem, type CharityProjectSummary } from '@/api/charity'
import { PERM } from '@/config/constants'
import { formatAmountCompact } from '@/utils/money'
import { createLoadGuard } from '@/utils/seq'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import ImageUploader from '@/components/ImageUploader.vue'
import Pager from '@/components/Pager.vue'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const projects = ref<CharityProjectItem[]>([])
const visible = ref(false)
const saving = ref(false)

const form = reactive({
  projectId: 0,
  title: '',
  subTitle: '',
  cover: '',
  intro: '',
  goalYuan: 0,
  outcomesText: '',
  updatesText: '',
  status: 1,
  recommended: false,
  sort: 0,
  startTime: '',
  endTime: '',
})

/**
 * 头部 KPI 走后端全量汇总（`/admin/charity/projects/summary`），与分页无关。
 *
 * 列表本身是服务端分页：早期版本固定请求 `pageSize: 200` 想「一次取完」，
 * 但后端 `rules.paginate` 有 `MAX_PAGE_SIZE = 50` 的硬上限，实际只回 50 条。
 * 于是项目超过 50 个时既有项目看不到，提示文案还写着「前 200 个」—— 两个数字都是错的。
 */
const PAGE_SIZE = 20
const pageNum = ref(1)
const total = ref(0)
const summary = ref<CharityProjectSummary>({ total: 0, activeCount: 0, raisedFen: 0, supporters: 0 })
const activeCount = computed(() => summary.value.activeCount)
const raisedFen = computed(() => summary.value.raisedFen)
const supporterCount = computed(() => summary.value.supporters)

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const [res, sum] = await Promise.all([
      charityApi.projects({ pageNum: pageNum.value, pageSize: PAGE_SIZE }),
      charityApi.projectSummary(),
    ])
    if (!loadGuard.isLatest(my)) return
    projects.value = res.list
    total.value = res.total
    summary.value = sum
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function openProject(row?: CharityProjectItem): void {
  form.projectId = row?.projectId ?? 0
  form.title = row?.title ?? ''
  form.subTitle = row?.subTitle ?? ''
  form.cover = row?.cover ?? ''
  form.intro = row?.intro ?? ''
  form.goalYuan = Number(row?.goalFen ?? 0) / 100
  form.outcomesText = (row?.outcomes ?? [])
    .map((item) => `${item.time} | ${item.text} | ${(item.costFen / 100).toFixed(2)}`)
    .join('\n')
  form.updatesText = (row?.updates ?? [])
    .map((item) => `${item.date} | ${item.title} | ${item.text}`)
    .join('\n')
  form.status = row?.status ?? 1
  form.recommended = row?.recommended ?? false
  form.sort = row?.sort ?? 0
  form.startTime = row?.startTime ?? ''
  form.endTime = row?.endTime ?? ''
  visible.value = true
}

function parseLines(kind: 'outcome' | 'update'): Array<Record<string, unknown>> {
  const text = kind === 'outcome' ? form.outcomesText : form.updatesText
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const [first = '', second = '', ...rest] = line.split('|').map((part) => part.trim())
      if (kind === 'outcome') {
        return {
          id: index + 1,
          time: first,
          text: second,
          costFen: Math.round(Number(rest.join('|') || 0) * 100),
        }
      }
      return { date: first, title: second, text: rest.join('|').trim() }
    })
}

async function saveProject(): Promise<void> {
  if (!form.title.trim()) {
    ElMessage.warning('请填写项目标题')
    return
  }
  if (form.startTime && form.endTime && form.startTime > form.endTime) {
    ElMessage.warning('项目结束时间必须晚于开始时间')
    return
  }
  const isCreate = !form.projectId
  saving.value = true
  try {
    await charityApi.projectCreateSave({
      ...(form.projectId ? { projectId: form.projectId } : {}),
      title: form.title.trim(),
      subTitle: form.subTitle.trim(),
      cover: form.cover,
      intro: form.intro.trim(),
      goalFen: Math.round(Number(form.goalYuan || 0) * 100),
      outcomes: parseLines('outcome'),
      updates: parseLines('update'),
      status: form.status,
      recommended: form.recommended,
      sort: form.sort,
      startTime: form.startTime,
      endTime: form.endTime,
    })
    ElMessage.success('项目已保存，小程序助残专区即时生效')
    visible.value = false
    // 新建项目的落位由 sort/projectId 决定，可能不在当前页；回到第一页才是「看得见」的确认
    if (isCreate) pageNum.value = 1
    await load()
  } finally {
    saving.value = false
  }
}

async function recommendProject(row: CharityProjectItem): Promise<void> {
  await charityApi.projectRecommend(row.projectId)
  ElMessage.success('已设为推荐项目')
  // 推荐项目固定排到第一位，跳到第一页才能看到结果
  pageNum.value = 1
  await load()
}

async function toggleProjectStatus(row: CharityProjectItem): Promise<void> {
  const status = Number(row.status) === 1 ? 0 : 1
  await charityApi.projectStatus(row.projectId, status)
  ElMessage.success(status === 1 ? '项目已启用' : '项目已停用')
  await load()
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-v">{{ activeCount }}</div>
        <div class="kpi-k">进行中的项目</div>
      </div>
      <div class="kpi">
        <div class="kpi-v">{{ formatAmountCompact(raisedFen) }}</div>
        <div class="kpi-k">累计筹款</div>
      </div>
      <div class="kpi">
        <div class="kpi-v">{{ supporterCount }}</div>
        <div class="kpi-k">累计支持人次</div>
      </div>
    </div>

    <PanelCard
      title="助残项目"
      subtitle="管理小程序助残专区中的项目、目标、推荐位、成果和动态"
    >
      <template #extra>
        <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" type="primary" @click="openProject()">
          新建项目
        </el-button>
      </template>

      <el-table v-loading="loading" :data="projects" empty-text="暂无助残项目">
        <el-table-column label="项目" min-width="260">
          <template #default="{ row }">
            <div class="project-title">
              <span>{{ row.title }}</span>
              <el-tag v-if="row.recommended" size="small" type="success">推荐</el-tag>
            </div>
            <div class="project-sub">{{ row.subTitle || row.intro || '暂无项目说明' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="筹款进度" min-width="220">
          <template #default="{ row }">
            <div class="progress-line">
              {{ formatAmountCompact(row.raisedFen) }} / {{ formatAmountCompact(row.goalFen) }}
            </div>
            <el-progress
              :percentage="Math.min(100, Number(row.progress || 0))"
              :stroke-width="7"
              :show-text="false"
            />
          </template>
        </el-table-column>
        <el-table-column label="支持人数" width="100" prop="supporters" />
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <StatusBadge
              :tone="row.status === 1 ? 'g' : 'n'"
              :text="row.status === 1 ? '启用' : row.status === 2 ? '已完成' : '停用'"
            />
          </template>
        </el-table-column>
        <el-table-column label="排序" width="80" prop="sort" />
        <el-table-column label="项目周期" min-width="180">
          <template #default="{ row }">
            <span v-if="row.startTime || row.endTime">
              {{ row.startTime || '未设置' }} 至 {{ row.endTime || '长期' }}
            </span>
            <span v-else class="text-dim">长期有效</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="240" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" link type="primary" @click="openProject(row)">
              编辑
            </el-button>
            <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" link @click="recommendProject(row)">
              设推荐
            </el-button>
            <el-button
              v-perm="PERM.CHARITY_CONTENT_SAVE"
              link
              :type="row.status === 1 ? 'warning' : 'success'"
              @click="toggleProjectStatus(row)"
            >
              {{ row.status === 1 ? '停用' : '启用' }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>
      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="PAGE_SIZE"
        unit="个项目"
        @update:page-num="load"
      />
    </PanelCard>

    <el-dialog
      v-model="visible"
      :title="form.projectId ? '编辑助残项目' : '新建助残项目'"
      width="760px"
      :close-on-click-modal="false"
    >
      <el-form label-width="110px">
        <el-form-item label="项目标题" required>
          <el-input v-model="form.title" maxlength="128" />
        </el-form-item>
        <el-form-item label="项目副标题">
          <el-input v-model="form.subTitle" maxlength="255" />
        </el-form-item>
        <el-form-item label="项目封面">
          <ImageUploader v-model="form.cover" :width="180" :height="110" hint="建议横图，显示在小程序项目详情页" />
        </el-form-item>
        <el-form-item label="项目说明">
          <el-input v-model="form.intro" type="textarea" :rows="4" maxlength="1000" show-word-limit />
        </el-form-item>
        <el-form-item label="目标金额">
          <el-input-number v-model="form.goalYuan" :min="0" :precision="2" :step="100" />
          <span class="unit">元</span>
        </el-form-item>
        <el-form-item label="帮扶成果">
          <el-input
            v-model="form.outcomesText"
            type="textarea"
            :rows="5"
            placeholder="每行一条：日期 | 帮扶内容 | 金额元&#10;2026-11-01 | 为农户更换滴灌软管 | 90"
          />
          <div class="form-tip">格式：日期 | 内容 | 金额（元）</div>
        </el-form-item>
        <el-form-item label="项目动态">
          <el-input
            v-model="form.updatesText"
            type="textarea"
            :rows="5"
            placeholder="每行一条：日期 | 标题 | 说明&#10;2026-11-01 | 滴灌改造完成 | 已安装并投入使用"
          />
          <div class="form-tip">格式：日期 | 标题 | 说明</div>
        </el-form-item>
        <el-form-item label="项目状态">
          <el-select v-model="form.status" style="width: 180px">
            <el-option :value="1" label="启用" />
            <el-option :value="0" label="停用" />
            <el-option :value="2" label="已完成" />
          </el-select>
        </el-form-item>
        <el-form-item label="推荐项目">
          <el-switch v-model="form.recommended" />
          <span class="form-tip inline">用户点“捐项目”时优先进入推荐项目</span>
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sort" :min="0" />
        </el-form-item>
        <el-form-item label="开始时间">
          <el-date-picker v-model="form.startTime" type="datetime" value-format="YYYY-MM-DD HH:mm:ss" />
        </el-form-item>
        <el-form-item label="结束时间">
          <el-date-picker v-model="form.endTime" type="datetime" value-format="YYYY-MM-DD HH:mm:ss" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveProject">保存并发布</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin-bottom: 14px;
}

.kpi {
  padding: 16px 18px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--paper);
}

.kpi-v {
  color: var(--green-800);
  font-size: 24px;
  font-weight: 700;
}

.kpi-k,
.project-sub,
.text-dim,
.form-tip {
  color: var(--ink-3);
  font-size: 12px;
}

.kpi-k {
  margin-top: 4px;
}

.project-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
}

.project-sub {
  margin-top: 4px;
  max-width: 520px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.progress-line {
  margin-bottom: 5px;
  font-size: 12px;
}

.unit,
.form-tip.inline {
  margin-left: 8px;
}

.form-tip {
  margin-top: 4px;
}

@media (max-width: 900px) {
  .kpi-grid {
    grid-template-columns: 1fr;
  }
}
</style>
