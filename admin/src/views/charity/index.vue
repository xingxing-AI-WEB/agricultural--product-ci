<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  charityApi,
  type BannerItem,
  type CharityProjectItem,
  type CharitySummary,
  type ContentItem,
} from '@/api/charity'
import { farmerApi, type FarmerListItem } from '@/api/farmer'
import {
  AUDIT_STATUS,
  BANNER_LINK_TYPES,
  BANNER_POSITIONS,
  CATEGORIES,
  CONTENT_STATUS,
  CONTENT_TYPES,
  PERM,
} from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import ImageUploader from '@/components/ImageUploader.vue'

const user = useUserStore()

const summary = ref<CharitySummary | null>(null)
const project = ref<CharityProjectItem | null>(null)
const projects = ref<CharityProjectItem[]>([])
const banners = ref<BannerItem[]>([])
const contents = ref<ContentItem[]>([])
const farmers = ref<FarmerListItem[]>([])
const loading = ref(false)
const projectVisible = ref(false)
const projectForm = reactive({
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

const bannerVisible = ref(false)
const bannerForm = reactive({
  id: 0,
  title: '',
  image: '',
  position: 'home_main',
  linkType: 'category',
  linkValue: '',
  sort: 1,
  startTime: '',
  endTime: '',
})

const contentVisible = ref(false)
const contentForm = reactive({
  id: 0,
  title: '',
  contentType: '农户故事',
  coverImage: '',
  body: '',
  farmerId: null as number | null,
})

const auditVisible = ref(false)
const auditTarget = ref<ContentItem | null>(null)
const auditForm = reactive<{ result: 1 | 2; reason: string }>({ result: 1, reason: '' })

function positionName(key: string): string {
  return BANNER_POSITIONS.find((p) => p.key === key)?.name ?? key
}

function linkTypeName(key: string): string {
  return BANNER_LINK_TYPES.find((p) => p.key === key)?.name ?? key
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const [s, projectData, projectsData, b, c, f] = await Promise.all([
      charityApi.summary(),
      charityApi.project(),
      charityApi.projects({ pageNum: 1, pageSize: 100 }),
      charityApi.bannerList(),
      charityApi.contentList({ pageNum: 1, pageSize: 50 }),
      farmerApi.list({ certStatus: 1, pageNum: 1, pageSize: 100 }),
    ])
    summary.value = s
    project.value = projectData
    projects.value = projectsData.list
    banners.value = b.list
    contents.value = c.list
    farmers.value = f.list
  } finally {
    loading.value = false
  }
}

function openProject(row?: CharityProjectItem): void {
  const p = row ?? project.value
  projectForm.projectId = p?.projectId ?? 0
  projectForm.title = p?.title ?? ''
  projectForm.subTitle = p?.subTitle ?? ''
  projectForm.cover = p?.cover ?? ''
  projectForm.intro = p?.intro ?? ''
  projectForm.goalYuan = Number(p?.goalFen ?? 0) / 100
  projectForm.outcomesText = (p?.outcomes ?? [])
    .map((x) => `${x.time} | ${x.text} | ${(x.costFen / 100).toFixed(2)}`)
    .join('\n')
  projectForm.updatesText = (p?.updates ?? [])
    .map((x) => `${x.date} | ${x.title} | ${x.text}`)
    .join('\n')
  projectForm.status = p?.status ?? 1
  projectForm.recommended = p?.recommended ?? false
  projectForm.sort = p?.sort ?? 0
  projectForm.startTime = p?.startTime ?? ''
  projectForm.endTime = p?.endTime ?? ''
  projectVisible.value = true
}

function parseProjectLines(kind: 'outcome' | 'update'): any[] {
  const text = kind === 'outcome' ? projectForm.outcomesText : projectForm.updatesText
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const [first = '', second = '', ...rest] = line.split('|').map((x) => x.trim())
      if (kind === 'outcome') {
        return {
          id: index + 1,
          time: first,
          text: second,
          costFen: Math.round(Number(rest.join('|').trim() || 0) * 100),
        }
      }
      return { date: first, title: second, text: rest.join('|').trim() }
    })
}

async function saveProject(): Promise<void> {
  if (!projectForm.title.trim()) {
    ElMessage.warning('请填写项目标题')
    return
  }
  await charityApi.projectCreateSave({
    ...(projectForm.projectId ? { projectId: projectForm.projectId } : {}),
    title: projectForm.title.trim(),
    subTitle: projectForm.subTitle.trim(),
    cover: projectForm.cover,
    intro: projectForm.intro.trim(),
    goalFen: Math.round(Number(projectForm.goalYuan || 0) * 100),
    outcomes: parseProjectLines('outcome'),
    updates: parseProjectLines('update'),
    status: projectForm.status,
    recommended: projectForm.recommended,
    sort: projectForm.sort,
    startTime: projectForm.startTime,
    endTime: projectForm.endTime,
  })
  ElMessage.success('公益项目已更新，小程序捐赠页即时生效')
  projectVisible.value = false
  load()
}

async function toggleProjectStatus(row: CharityProjectItem): Promise<void> {
  const status = Number(row.status) === 1 ? 0 : 1
  await charityApi.projectStatus(row.projectId, status)
  ElMessage.success(status === 1 ? '项目已启用' : '项目已停用')
  load()
}

async function recommendProject(row: CharityProjectItem): Promise<void> {
  await charityApi.projectRecommend(row.projectId)
  ElMessage.success('已设为推荐项目')
  load()
}

function openBanner(row?: BannerItem): void {
  bannerForm.id = row?.id ?? 0
  bannerForm.title = row?.title ?? ''
  bannerForm.image = row?.image ?? ''
  bannerForm.position = row?.position ?? 'home_main'
  bannerForm.linkType = row?.linkType ?? 'category'
  bannerForm.linkValue = row?.linkValue ?? ''
  bannerForm.sort = row?.sort ?? 1
  bannerForm.startTime = row?.startTime ? row.startTime.slice(0, 19) : ''
  bannerForm.endTime = row?.endTime ? row.endTime.slice(0, 19) : ''
  bannerVisible.value = true
}

async function saveBanner(): Promise<void> {
  if (!bannerForm.title.trim()) {
    ElMessage.warning('请填写 Banner 名称')
    return
  }
  if (!bannerForm.image) {
    ElMessage.warning('请上传 Banner 图片')
    return
  }
  await charityApi.bannerSave({ ...bannerForm })
  ElMessage.success('已保存')
  bannerVisible.value = false
  load()
}

async function toggleBanner(row: BannerItem): Promise<void> {
  if (row.status === 1) {
    try {
      await ElMessageBox.confirm(`确认下架「${row.title}」？下架后小程序端不再展示。`, '下架 Banner', {
        type: 'warning',
      })
    } catch {
      return
    }
  }
  await charityApi.bannerStatus(row.id, row.status === 1 ? 0 : 1)
  ElMessage.success(row.status === 1 ? '已下架' : '已启用')
  load()
}

function openContent(row?: ContentItem): void {
  contentForm.id = row?.id ?? 0
  contentForm.title = row?.title ?? ''
  contentForm.contentType = row?.contentType ?? '农户故事'
  contentForm.coverImage = row?.coverImage ?? ''
  contentForm.body = row?.body ?? ''
  contentForm.farmerId = row?.farmerId ?? null
  contentVisible.value = true
}

async function saveContent(): Promise<void> {
  if (!contentForm.title.trim()) {
    ElMessage.warning('请填写内容标题')
    return
  }
  await charityApi.contentSave({ ...contentForm })
  ElMessage.success('已保存，需通过一级审核后方可发布')
  contentVisible.value = false
  load()
}

function openAudit(row: ContentItem): void {
  auditTarget.value = row
  auditForm.result = 1
  auditForm.reason = ''
  auditVisible.value = true
}

async function submitAudit(): Promise<void> {
  if (!auditTarget.value) return
  if (auditForm.result === 2 && !auditForm.reason.trim()) {
    ElMessage.warning('驳回原因必填')
    return
  }
  try {
    await charityApi.contentAudit({
      contentId: auditTarget.value.id,
      result: auditForm.result,
      reason: auditForm.reason.trim(),
    })
    ElMessage.success(auditForm.result === 1 ? '审核通过' : '已驳回')
    auditVisible.value = false
    load()
  } catch {
    /* 提交人自审等错误由 request 层提示 */
  }
}

async function publish(row: ContentItem, status: number): Promise<void> {
  if (status === 0) {
    try {
      await ElMessageBox.confirm(`确认下线「${row.title}」？`, '下线内容', { type: 'warning' })
    } catch {
      return
    }
  }
  try {
    await charityApi.contentPublish(row.id, status)
    ElMessage.success(status === 1 ? '已发布' : '已下线')
    load()
  } catch {
    /* ignore */
  }
}

onMounted(load)
</script>

<template>
  <div v-loading="loading" class="page">
    <div class="kpi-grid three">
      <div class="stat">
        <div class="lb">专区累计访问</div>
        <div class="num num-font">{{ ((summary?.visitTotal ?? 0) / 10000).toFixed(1) }}<small> 万</small></div>
        <div class="ds">本月 <span class="up">↑ {{ summary?.visitDelta ?? 0 }}%</span></div>
      </div>
      <div class="stat">
        <div class="lb">专区转化订单</div>
        <div class="num num-font">{{ summary?.orderCount ?? 0 }}<small> 笔</small></div>
        <div class="ds">客单价 ¥{{ fen2yuan(summary?.avgAmountFen ?? 0) }}</div>
      </div>
      <div class="stat">
        <div class="lb">专区商品数</div>
        <div class="num num-font">{{ summary?.goodsCount ?? 0 }}<small> 款</small></div>
        <div class="ds">助残手作 <span class="up">{{ summary?.handmadeCount ?? 0 }} 款</span></div>
      </div>
    </div>

    <PanelCard title="公益项目公示" subtitle="小程序捐赠页的项目说明、目标、已落实成果和项目动态">
      <template #extra>
        <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" type="primary" size="small" @click="openProject()">
          新建公益项目
        </el-button>
      </template>
      <div v-if="project" class="project-summary">
        <div class="project-title">{{ project.title }}</div>
        <div class="project-sub">{{ project.subTitle }}</div>
        <div class="project-meta">
          目标 ¥{{ fen2yuan(project.goalFen) }} · 成果 {{ project.outcomes.length }} 项 · 动态
          {{ project.updates.length }} 条
        </div>
        <div class="project-intro">{{ project.intro }}</div>
      </div>
      <el-table :data="projects" size="small" style="margin-top: 14px">
        <el-table-column label="项目" min-width="220">
          <template #default="{ row }">
            <b>{{ row.title }}</b>
            <el-tag v-if="row.recommended" size="small" type="success" style="margin-left: 6px">推荐</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="进度" width="180">
          <template #default="{ row }">
            {{ fen2yuan(row.raisedFen) }} / {{ fen2yuan(row.goalFen) }} 元 · {{ row.supporters }} 人
          </template>
        </el-table-column>
        <el-table-column label="排序" width="70" prop="sort" />
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <StatusBadge :tone="row.status === 1 ? 'g' : 'n'" :text="row.status === 1 ? '启用' : row.status === 2 ? '已完成' : '停用'" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="230" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" link type="primary" @click="openProject(row)">编辑</el-button>
            <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" link @click="recommendProject(row)">设推荐</el-button>
            <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" link :type="row.status === 1 ? 'warning' : 'success'" @click="toggleProjectStatus(row)">
              {{ row.status === 1 ? '停用' : '启用' }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <PanelCard title="Banner 管理" subtitle="首页主 Banner / 专区 Banner">
      <template #extra>
        <el-button v-perm="PERM.CHARITY_BANNER_SAVE" type="primary" size="small" @click="openBanner()">
          <el-icon style="margin-right: 4px"><Plus /></el-icon>新增 Banner
        </el-button>
      </template>
      <div class="banner-grid">
        <div v-for="b in banners" :key="b.id" class="banner-card">
          <div class="ph">
            <img :src="b.image" :alt="b.title" />
            <span class="st" :class="{ off: b.status === 0 }">
              {{ b.status === 1 ? '启用中' : '已下架' }} · {{ positionName(b.position) }}
            </span>
          </div>
          <div class="bd">
            <div>
              <div class="nm">{{ b.title }}</div>
              <div class="ds">
                曝光 {{ (b.impressions / 10000).toFixed(1) }} 万 · 点击率 {{ b.ctr }}%
                <span class="text-dim">· 跳转：{{ linkTypeName(b.linkType) }}{{ b.linkValue ? `（${b.linkValue}）` : '' }}</span>
              </div>
            </div>
            <div class="ops">
              <el-button v-perm="PERM.CHARITY_BANNER_SAVE" link type="primary" @click="openBanner(b)">编辑</el-button>
              <el-button
                v-perm="PERM.CHARITY_BANNER_STATUS"
                link
                :type="b.status === 1 ? 'warning' : 'success'"
                @click="toggleBanner(b)"
              >
                {{ b.status === 1 ? '下架' : '启用' }}
              </el-button>
            </div>
          </div>
        </div>
        <el-empty v-if="!banners.length" description="暂无 Banner" />
      </div>
    </PanelCard>

    <PanelCard title="专区内容条目" subtitle="农户故事 / 手作展示 · 先审后发">
      <template #extra>
        <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" size="small" @click="openContent()">
          <el-icon style="margin-right: 4px"><Plus /></el-icon>新增内容
        </el-button>
      </template>

      <el-table :data="contents" empty-text="暂无内容" style="width: 100%">
        <el-table-column label="内容标题" min-width="220" prop="title" show-overflow-tooltip />
        <el-table-column label="类型" min-width="130" prop="contentType" />
        <el-table-column label="阅读量" min-width="110">
          <template #default="{ row }">{{ (row.readCount / 10000).toFixed(1) }}万</template>
        </el-table-column>
        <el-table-column label="审核" min-width="110">
          <template #default="{ row }">
            <StatusBadge
              :tone="AUDIT_STATUS[row.auditStatus]?.tone ?? 'n'"
              :text="AUDIT_STATUS[row.auditStatus]?.text ?? '-'"
            />
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="100">
          <template #default="{ row }">
            <StatusBadge
              :tone="CONTENT_STATUS[row.status]?.tone ?? 'n'"
              :text="CONTENT_STATUS[row.status]?.text ?? '-'"
            />
          </template>
        </el-table-column>
        <el-table-column label="提交人" min-width="110" prop="submitBy" />
        <el-table-column label="操作" min-width="220" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" link type="primary" @click="openContent(row)">编辑</el-button>
            <el-button
              v-if="row.auditStatus === 0"
              v-perm="PERM.CHARITY_CONTENT_PUBLISH"
              link
              type="warning"
              @click="openAudit(row)"
            >
              审核
            </el-button>
            <el-button
              v-if="row.status !== 1"
              v-perm="PERM.CHARITY_CONTENT_PUBLISH"
              link
              type="success"
              @click="publish(row, 1)"
            >
              发布
            </el-button>
            <el-button
              v-if="row.status === 1"
              v-perm="PERM.CHARITY_CONTENT_PUBLISH"
              link
              type="danger"
              @click="publish(row, 0)"
            >
              下线
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <el-dialog v-model="projectVisible" :title="projectForm.projectId ? '编辑公益项目' : '新建公益项目'" width="760px">
      <el-form label-width="110px">
        <el-form-item label="项目标题" required>
          <el-input v-model="projectForm.title" maxlength="128" />
        </el-form-item>
        <el-form-item label="项目副标题">
          <el-input v-model="projectForm.subTitle" maxlength="255" />
        </el-form-item>
        <el-form-item label="项目封面">
          <ImageUploader v-model="projectForm.cover" :width="180" :height="110" hint="建议横图，上传后会出现在小程序捐赠页" />
        </el-form-item>
        <el-form-item label="项目说明">
          <el-input v-model="projectForm.intro" type="textarea" :rows="4" maxlength="1000" show-word-limit />
        </el-form-item>
        <el-form-item label="目标金额">
          <el-input-number v-model="projectForm.goalYuan" :min="0" :precision="2" :step="100" />
          <span class="form-unit">元</span>
        </el-form-item>
        <el-form-item label="帮扶成果">
          <el-input
            v-model="projectForm.outcomesText"
            type="textarea"
            :rows="5"
            placeholder="每行一条：日期 | 帮扶内容 | 金额元&#10;2026-11-01 | 为某农户更换滴灌软管 | 90"
          />
          <div class="form-tip">每行一条，格式：日期 | 内容 | 金额（元）</div>
        </el-form-item>
        <el-form-item label="项目动态">
          <el-input
            v-model="projectForm.updatesText"
            type="textarea"
            :rows="5"
            placeholder="每行一条：日期 | 标题 | 说明&#10;2026-11-01 | 滴灌改造完成 | 已安装并投入使用"
          />
          <div class="form-tip">每行一条，格式：日期 | 标题 | 说明</div>
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="projectForm.status" style="width: 180px">
            <el-option :value="1" label="启用" />
            <el-option :value="0" label="停用" />
            <el-option :value="2" label="已完成" />
          </el-select>
        </el-form-item>
        <el-form-item label="推荐项目">
          <el-switch v-model="projectForm.recommended" />
          <span class="form-tip" style="margin-left: 8px">用户点“捐项目”时优先进入</span>
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="projectForm.sort" :min="0" />
        </el-form-item>
        <el-form-item label="开始时间">
          <el-date-picker v-model="projectForm.startTime" type="datetime" value-format="YYYY-MM-DD HH:mm:ss" />
        </el-form-item>
        <el-form-item label="结束时间">
          <el-date-picker v-model="projectForm.endTime" type="datetime" value-format="YYYY-MM-DD HH:mm:ss" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="projectVisible = false">取消</el-button>
        <el-button type="primary" @click="saveProject">保存并发布</el-button>
      </template>
    </el-dialog>

    <!-- Banner 编辑 -->
    <el-dialog v-model="bannerVisible" :title="bannerForm.id ? '编辑 Banner' : '新增 Banner'" width="560px">
      <el-form label-width="100px">
        <el-form-item label="名称" required>
          <el-input v-model="bannerForm.title" maxlength="60" placeholder="如：助残增收 · 农货直供" />
        </el-form-item>
        <el-form-item label="图片" required>
          <ImageUploader v-model="bannerForm.image" :width="260" :height="104" hint="建议 750×300、≤ 500KB" />
        </el-form-item>
        <el-form-item label="位置">
          <el-select v-model="bannerForm.position" style="width: 220px">
            <el-option v-for="p in BANNER_POSITIONS" :key="p.key" :label="p.name" :value="p.key" />
          </el-select>
        </el-form-item>
        <el-form-item label="跳转类型">
          <el-select v-model="bannerForm.linkType" style="width: 180px">
            <el-option v-for="t in BANNER_LINK_TYPES" :key="t.key" :label="t.name" :value="t.key" />
          </el-select>
        </el-form-item>
        <el-form-item label="跳转目标">
          <el-select v-if="bannerForm.linkType === 'category'" v-model="bannerForm.linkValue" style="width: 220px" placeholder="选择分类">
            <el-option v-for="c in CATEGORIES" :key="c.categoryKey" :label="c.name" :value="c.categoryKey" />
          </el-select>
          <el-input v-else v-model="bannerForm.linkValue" :placeholder="bannerForm.linkType === 'url' ? 'https://' : '目标 ID'" />
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="bannerForm.sort" :min="1" controls-position="right" />
        </el-form-item>
        <el-form-item label="投放时间窗">
          <el-date-picker
            v-model="bannerForm.startTime"
            type="datetime"
            placeholder="开始（可空）"
            value-format="YYYY-MM-DDTHH:mm:ss"
            style="width: 200px"
          />
          <span class="dash">—</span>
          <el-date-picker
            v-model="bannerForm.endTime"
            type="datetime"
            placeholder="结束（可空）"
            value-format="YYYY-MM-DDTHH:mm:ss"
            style="width: 200px"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="bannerVisible = false">取消</el-button>
        <el-button type="primary" @click="saveBanner">保存</el-button>
      </template>
    </el-dialog>

    <!-- 内容编辑 -->
    <el-dialog v-model="contentVisible" :title="contentForm.id ? '编辑内容' : '新增内容'" width="620px">
      <el-form label-width="100px">
        <el-form-item label="标题" required>
          <el-input v-model="contentForm.title" maxlength="120" placeholder="如：张大姐的竹编人生" />
        </el-form-item>
        <el-form-item label="类型">
          <el-select v-model="contentForm.contentType" style="width: 200px">
            <el-option v-for="t in CONTENT_TYPES" :key="t" :label="t" :value="t" />
          </el-select>
        </el-form-item>
        <el-form-item label="关联农户">
          <el-select v-model="contentForm.farmerId" clearable filterable placeholder="可选" style="width: 260px">
            <el-option v-for="f in farmers" :key="f.id" :label="f.name" :value="f.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="封面">
          <ImageUploader v-model="contentForm.coverImage" :width="200" :height="120" hint="建议 5:3" />
        </el-form-item>
        <el-form-item label="正文">
          <el-input v-model="contentForm.body" type="textarea" :rows="6" maxlength="2000" show-word-limit />
        </el-form-item>
      </el-form>
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="农户故事严禁农户自行上传，须由运营后台录入并通过一级审核后发布（Q11 / Q9）。"
      />
      <template #footer>
        <el-button @click="contentVisible = false">取消</el-button>
        <el-button type="primary" @click="saveContent">保存</el-button>
      </template>
    </el-dialog>

    <!-- 内容审核 -->
    <el-dialog v-model="auditVisible" title="内容一级审核" width="460px">
      <div class="audit-tip">
        当前账号：{{ user.displayName }}。提交人不得自审，请切换其他审核人处理。
      </div>
      <el-form label-width="80px">
        <el-form-item label="审核结果">
          <el-radio-group v-model="auditForm.result">
            <el-radio :value="1">通过</el-radio>
            <el-radio :value="2">驳回</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="auditForm.result === 2" label="驳回原因">
          <el-input v-model="auditForm.reason" type="textarea" :rows="3" placeholder="必填" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="auditVisible = false">取消</el-button>
        <el-button type="primary" @click="submitAudit">提交</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.kpi-grid.three {
  grid-template-columns: repeat(3, 1fr);
}

.stat {
  background: var(--paper);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 14px 16px;
}

.stat .lb {
  font-size: 12px;
  color: var(--ink-2);
}

.stat .num {
  margin-top: 8px;
  font-size: 26px;
  font-weight: 700;

  small {
    font-size: 12px;
    font-weight: 400;
    color: var(--ink-3);
  }
}

.stat .ds {
  margin-top: 6px;
  font-size: 12px;
  color: var(--ink-3);
}

.banner-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 14px;
}

.banner-card {
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
}

.banner-card .ph {
  position: relative;
  height: 130px;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .st {
    position: absolute;
    left: 10px;
    top: 10px;
    padding: 3px 8px;
    border-radius: 6px;
    background: rgba(20, 58, 40, 0.72);
    color: #fff;
    font-size: 11px;

    &.off {
      background: rgba(168, 162, 148, 0.85);
    }
  }
}

.banner-card .bd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;

  .nm {
    font-weight: 500;
  }

  .ds {
    margin-top: 3px;
    font-size: 11px;
    color: var(--ink-3);
  }
}

.dash {
  margin: 0 6px;
  color: var(--ink-3);
}

.audit-tip {
  margin-bottom: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--amber-100);
  color: var(--amber-700);
  font-size: 12px;
}

.project-summary {
  display: grid;
  gap: 8px;
}

.project-title {
  font-size: 18px;
  font-weight: 700;
  color: var(--green-800);
}

.project-sub,
.project-meta,
.project-intro,
.form-tip {
  color: var(--ink-3);
  font-size: 12px;
  line-height: 1.7;
}

.project-intro {
  max-width: 880px;
  color: var(--ink-2);
  font-size: 13px;
}

.form-unit {
  margin-left: 8px;
  color: var(--ink-3);
}

.form-tip {
  margin-top: 5px;
}

@media (max-width: 1180px) {
  .kpi-grid.three,
  .banner-grid {
    grid-template-columns: 1fr;
  }
}
</style>
