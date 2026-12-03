<script setup lang="ts">
/**
 * 商家 · 爱心与荣誉（A28）
 *
 * 平台口径是「商家 = 助残农户」，所以这一页对所有商家开放，不按店铺/农户区分。
 * 农户档案由服务端解析：农户账号直接取，店铺商家按「本店供货农户」推断。
 * 推断不到时返回 linked=false，这里给明确的空态，而不是让页面报错或显示一堆 0。
 *
 * 设计上刻意不放「爱心值可提现」这类暗示：爱心值是 C 端用户侧的资产，
 * 商家这里看到的是「有多少人愿意定向支持我」——这是荣誉，不是余额。
 *
 * 视觉对齐：关联成功 alert + 农户抬头面板 + 4 KPI + 勋章网格 +
 * 两栏（支持过我的人 / 支持时段分布柱图）+ 定向捐赠明细表。
 */
import { computed, onMounted, ref } from 'vue'
import type { EChartsOption } from 'echarts'
import { CHART_INK, CHART_PALETTE } from '@/utils/chartTheme'
import { merchantApi, type MerchantCare } from '@/api/merchant'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
import { dedupeRegionText } from '@/utils/region'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'
import KpiCard from '@/components/KpiCard.vue'
import PanelCard from '@/components/PanelCard.vue'
import ChartBox from '@/components/ChartBox.vue'
import StatusBadge from '@/components/StatusBadge.vue'

const loading = ref(false)
const loadError = ref('')
const data = ref<MerchantCare | null>(null)

const farmer = computed(() => data.value?.farmer)
const kpi = computed(() => data.value?.kpi)

/** 认证状态 → 徽标色（与农户认证页同一套语义） */
const certTone = computed<'g' | 'o' | 'r' | 'n'>(() => {
  const st = farmer.value?.certStatus
  if (st === 1) return 'g'
  if (st === 0) return 'o'
  if (st === 2) return 'r'
  return 'n'
})

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  loadError.value = ''
  try {
    const res = await merchantApi.care()
    if (!loadGuard.isLatest(my)) return
    data.value = res
  } catch (e) {
    if (loadGuard.isLatest(my)) loadError.value = (e as Error)?.message || '爱心数据加载失败'
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

onMounted(() => runLoad(load, 'load'))

/** 勋章图标是语义名（leaf / award / trending-up），后台直接取名字首字做徽记 */
function badgeChar(name: string): string {
  return (name || '荣').slice(0, 1)
}

/**
 * 支持时段分布：优先用后端 hourDist；后端未下发时，用捐赠记录 createTime 里的小时兜底。
 * 当前后端只返回 YYYY-MM-DD（无小时），所以会显示空图并给出「暂无时段数据」提示，
 * 不伪造柱高。缺接口见交付报告。
 */
const hourDist = computed<number[]>(() => {
  if (Array.isArray(data.value?.hourDist) && data.value?.hourDist?.length === 24) return data.value!.hourDist!
  const buckets = Array.from({ length: 24 }, () => 0)
  let hasHour = false
  ;(data.value?.donations ?? []).forEach((d) => {
    const m = /[ T](\d{1,2}):/.exec(d.createTime || '')
    if (m) {
      const h = Number(m[1])
      if (h >= 0 && h < 24) {
        buckets[h] += 1
        hasHour = true
      }
    }
  })
  return hasHour ? buckets : Array.from({ length: 24 }, () => 0)
})

const hasHourData = computed(() => hourDist.value.some((v) => v > 0))

const hourOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'axis', renderMode: 'richText', confine: true },
  grid: { left: 8, right: 8, top: 20, bottom: 4, containLabel: true },
  xAxis: {
    type: 'category',
    data: Array.from({ length: 24 }, (_, i) => `${i}`),
    axisLine: { lineStyle: { color: CHART_INK.axis } },
    axisTick: { show: false },
    axisLabel: { fontSize: 10, color: CHART_INK.label, interval: 2 },
  },
  yAxis: {
    type: 'value',
    minInterval: 1,
    splitLine: { lineStyle: { color: CHART_INK.split } },
    axisLabel: { fontSize: 10, color: CHART_INK.label },
  },
  series: [
    {
      type: 'bar',
      barMaxWidth: 14,
      itemStyle: { color: CHART_PALETTE[0], borderRadius: [3, 3, 0, 0] },
      data: hourDist.value,
    },
  ],
}))

const peakText = computed(() => {
  if (!hasHourData.value) return '暂无时段数据，后端补齐支持时间后展示高峰'
  const rows = hourDist.value
  let best = 0
  rows.forEach((v, i) => { if (v > rows[best]) best = i })
  return `支持最集中在 ${String(best).padStart(2, '0')}:00 前后，晚市时段可多回复买家留言`
})

/** 支持过我的人按爱心值降序（后端按时间返回，设计稿按爱心值排序） */
const sortedSupporters = computed(() =>
  (data.value?.supporters ?? []).slice().sort((a, b) => b.loveAmount - a.loveAmount),
)
</script>

<template>
  <div v-loading="loading" class="page">
    <el-alert
      v-if="loadError"
      type="warning"
      :closable="false"
      show-icon
      title="爱心数据暂时取不到"
      :description="loadError"
    />

    <el-alert
      v-if="data && !data.linked"
      type="info"
      :closable="false"
      show-icon
      title="本店还没关联助残农户档案"
      :description="data.tip"
    />

    <el-alert
      v-else-if="data?.linked && farmer"
      type="success"
      :closable="false"
      show-icon
      :title="`已关联农户档案：${farmer.name}（${farmer.certStatusText}）`"
      description="以下荣誉数据来自买家对本店的定向支持。"
    />

    <template v-if="data?.linked !== false">
      <!-- 农户抬头 -->
      <PanelCard body-class="farmer-hd-bd">
        <div class="farmer-head">
          <div class="avatar-lg">{{ farmer ? farmer.name.slice(0, 1) : '农' }}</div>
          <div class="fm-main">
            <div class="fm-name">
              {{ farmer?.name }}
              <StatusBadge :tone="certTone" :text="farmer?.certStatusText || '—'" />
            </div>
            <div class="fm-meta">
              <span v-if="farmer?.regionText">地区：{{ dedupeRegionText(farmer.regionText) }}</span>
              <span v-if="farmer?.disabilityType">残疾类型：{{ farmer.disabilityType }}</span>
              <span v-if="farmer?.businessType">经营类型：{{ farmer.businessType }}</span>
              <span class="text-muted">买家信息已脱敏展示</span>
            </div>
          </div>
          <div class="fm-medals">
            <b>{{ kpi?.medalCount ?? 0 }} 枚</b>
            <span class="text-dim">荣誉勋章</span>
          </div>
        </div>
      </PanelCard>

      <div class="kpi-grid">
        <KpiCard
          label="支持人次"
          :value="kpi?.supporterCount ?? 0"
          unit="人次"
          icon="Present"
          icon-bg="#3E8E5F"
          delta-text="累计定向支持本店"
        />
        <KpiCard
          label="累计收到爱心值"
          :value="kpi?.totalLove ?? 0"
          unit="个"
          icon="Star"
          icon-bg="#B45309"
          delta-text="爱心值按整数个计"
        />
        <KpiCard
          label="捐赠总额"
          :value="formatAmountCompact(kpi?.totalAmountFen ?? 0)"
          icon="Money"
          icon-bg="#2E6B4A"
          :delta-text="`其中归属本店 ${formatAmountCompact(kpi?.farmerAmountFen ?? 0)}`"
        />
        <KpiCard
          label="荣誉勋章"
          :value="kpi?.medalCount ?? 0"
          unit="枚"
          icon="Trophy"
          icon-bg="#2563EB"
          :delta-text="(kpi?.medalCount ?? 0) > 0 ? '来自平台勋章体系' : '继续经营可解锁'"
        />
      </div>

      <PanelCard title="荣誉勋章" subtitle="买家定向支持达成的荣誉">
        <div v-if="!(data?.medals.length ?? 0)" class="empty">
          还没有点亮勋章。保持稳定出单、完善店铺故事，会自动解锁。
        </div>
        <ul v-else class="medal-grid">
          <li v-for="m in data?.medals" :key="m.code" class="medal-card">
            <div class="mc-ico">{{ badgeChar(m.name) }}</div>
            <div class="mc-title">{{ m.name }}</div>
            <div class="mc-sub">{{ m.desc || (m.grantedAt ? `${String(m.grantedAt).slice(0, 10)} 点亮` : '平台颁发') }}</div>
          </li>
        </ul>
      </PanelCard>

      <div class="two-col">
        <PanelCard title="支持过我的人" subtitle="按支持爱心值排序（昵称已脱敏）">
          <div v-if="!sortedSupporters.length" class="empty">还没有人定向支持，先把店铺故事补完整</div>
          <ul v-else class="sup-list">
            <li v-for="(x, i) in sortedSupporters" :key="i" class="supporter-row">
              <span class="sa-ava">{{ x.nickname.slice(0, 1) }}</span>
              <span class="sa-name">{{ x.nickname }}</span>
              <span class="sa-val">{{ x.loveAmount }} 个</span>
            </li>
          </ul>
        </PanelCard>

        <PanelCard title="支持时段分布" :subtitle="peakText">
          <div v-if="!hasHourData" class="empty">暂无时段数据（捐赠记录未带小时）</div>
          <ChartBox v-else :option="hourOption" height="200px" :loading="loading" />
          <div v-if="hasHourData" class="peak-note">24 小时 · 按定向支持笔数</div>
        </PanelCard>
      </div>

      <PanelCard title="定向捐赠明细" subtitle="买家定向支持本店的捐赠记录" body-class="no-pad">
        <el-table :data="data?.donations ?? []" empty-text="还没有定向捐赠" style="width: 100%">
          <el-table-column label="捐赠编号" min-width="170" prop="donationNo" />
          <el-table-column label="支持人" min-width="120" prop="nickname" />
          <el-table-column label="爱心值" min-width="100">
            <template #default="{ row }">{{ row.loveAmount }} 个</template>
          </el-table-column>
          <el-table-column label="折算金额" min-width="120">
            <template #default="{ row }">
              <span class="price"><i class="cny">¥</i>{{ fen2yuan(row.amountFen) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="事由" min-width="200">
            <template #default="{ row }">{{ row.reason || '—' }}</template>
          </el-table-column>
          <el-table-column label="时间" min-width="120" prop="createTime" />
        </el-table>
      </PanelCard>
    </template>
  </div>
</template>

<style scoped lang="scss">
.farmer-hd-bd {
  padding: 16px 20px;
}

.farmer-head {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.avatar-lg {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: var(--green-700);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-xl);
  flex: 0 0 52px;
}

.fm-main {
  flex: 1;
  min-width: 0;
}

.fm-name {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--fs-xl);
  font-weight: 600;
  color: var(--ink);
}

.fm-meta {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  margin-top: 8px;
  font-size: var(--fs-sm);
  color: var(--ink-2);
}

.fm-medals {
  margin-left: auto;
  text-align: right;

  b {
    display: block;
    font-family: var(--font-serif);
    font-size: var(--fs-num);
    font-weight: 600;
    color: var(--amber-700);
    line-height: 1.1;
  }

  span {
    font-size: var(--fs-xs);
  }
}

/* 勋章网格：4 列等宽卡片 */
.medal-grid {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
}

.medal-card {
  padding: 18px 16px;
  text-align: center;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: hsl(var(--card));
}

.mc-ico {
  width: 52px;
  height: 52px;
  margin: 0 auto 12px;
  border-radius: 50%;
  background: var(--amber-100);
  border: 1px solid var(--amber-500);
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-serif);
  font-size: 24px;
  font-weight: 600;
  color: var(--amber-700);
}

.mc-title {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--ink);
}

.mc-sub {
  margin-top: 6px;
  font-size: var(--fs-xs);
  color: var(--ink-3);
}

/* 支持过我的人 */
.sup-list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 300px;
  overflow-y: auto;
}

.supporter-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line);

  &:last-child {
    border-bottom: 0;
  }
}

.sa-ava {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--green-100);
  color: var(--green-700);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-sm);
  flex: 0 0 32px;
}

.sa-name {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sa-val {
  font-family: var(--font-serif);
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--amber-700);
  white-space: nowrap;
}

.peak-note {
  margin-top: 8px;
  font-size: var(--fs-xs);
  color: var(--ink-3);
}

.empty {
  padding: 32px 0;
  text-align: center;
  font-size: var(--fs-sm);
  color: var(--ink-3);
}

@media (max-width: 1100px) {
  .kpi-grid,
  .medal-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
