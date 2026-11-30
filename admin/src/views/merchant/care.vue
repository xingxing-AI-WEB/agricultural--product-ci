<script setup lang="ts">
/**
 * 商家 · 爱心与荣誉
 *
 * 平台口径是「商家 = 助残农户」，所以这一页对所有商家开放，不按店铺/农户区分。
 * 农户档案由服务端解析：农户账号直接取，店铺商家按「本店供货农户」推断。
 * 推断不到时返回 linked=false，这里给明确的空态，而不是让页面报错或显示一堆 0。
 *
 * 设计上刻意不放「爱心值可提现」这类暗示：爱心值是 C 端用户侧的资产，
 * 商家这里看到的是「有多少人愿意定向支持我」——这是荣誉，不是余额。
 */
import { computed, onMounted, ref } from 'vue'
import { merchantApi, type MerchantCare } from '@/api/merchant'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
import { dedupeRegionText } from '@/utils/region'
import KpiCard from '@/components/KpiCard.vue'
import PanelCard from '@/components/PanelCard.vue'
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

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    data.value = await merchantApi.care()
  } catch (e) {
    loadError.value = (e as Error)?.message || '爱心数据加载失败'
  } finally {
    loading.value = false
  }
}

onMounted(load)

/** 勋章图标是语义名（leaf / award / trending-up），后台直接取名字首字做徽记 */
function badgeChar(name: string): string {
  return (name || '荣').slice(0, 1)
}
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
      style="margin-bottom: 16px"
    />

    <el-alert
      v-if="data && !data.linked"
      type="info"
      :closable="false"
      show-icon
      title="本店还没关联助残农户档案"
      :description="data.tip"
      style="margin-bottom: 16px"
    />

    <template v-if="data?.linked !== false">
    <section v-if="farmer" class="hero">
      <div class="hero-main">
        <div class="hero-title">
          {{ farmer.name }}
          <StatusBadge :tone="certTone" :text="farmer.certStatusText" />
        </div>
        <div class="hero-meta">
          <span v-if="farmer.regionText">{{ dedupeRegionText(farmer.regionText) }}</span>
          <span v-if="farmer.disabilityType">· {{ farmer.disabilityType }}</span>
          <span v-if="farmer.businessType">· {{ farmer.businessType }}</span>
        </div>
        <p class="hero-note">
          这些爱心来自买家在小程序里的定向支持。昵称已脱敏，平台只公示善意、不公示身份。
        </p>
      </div>
      <div class="hero-badge">
        <span class="hero-badge-n">{{ kpi?.medalCount ?? 0 }}</span>
        <span class="hero-badge-l">枚荣誉勋章</span>
      </div>
    </section>

    <div class="kpi-grid">
      <KpiCard
        label="支持人次"
        :value="kpi?.supporterCount ?? 0"
        unit="次"
        icon="Present"
        icon-bg="#3E8E5F"
        :delta-text="(kpi?.supporterCount ?? 0) > 0 ? '有人在为你加油' : '还没有定向支持'"
      />
      <KpiCard
        label="累计收到爱心值"
        :value="kpi?.totalLove ?? 0"
        icon="Star"
        icon-bg="#d97706"
        delta-text="买家捐赠折算"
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
        icon-bg="#2563eb"
        :delta-text="(kpi?.medalCount ?? 0) > 0 ? '来自平台勋章体系' : '继续经营可解锁'"
      />
    </div>

    <PanelCard title="荣誉勋章" subtitle="平台按经营与贡献自动点亮">
      <div v-if="!(data?.medals.length ?? 0)" class="empty">
        还没有点亮勋章。保持稳定出单、完善店铺故事，会自动解锁。
      </div>
      <ul v-else class="medal-list">
        <li v-for="m in data?.medals" :key="m.code" class="medal">
          <span class="medal-badge">{{ badgeChar(m.name) }}</span>
          <div class="medal-main">
            <div class="medal-nm">{{ m.name }}</div>
            <div class="medal-desc">{{ m.desc }}</div>
            <div v-if="m.grantedAt" class="medal-time">{{ String(m.grantedAt).slice(0, 10) }} 点亮</div>
          </div>
        </li>
      </ul>
    </PanelCard>

    <div class="two-col">
      <PanelCard title="支持过我的人" :subtitle="`共 ${kpi?.supporterCount ?? 0} 人次（昵称已脱敏）`">
        <div v-if="!(data?.supporters.length ?? 0)" class="empty">还没有人定向支持，先把店铺故事补完整</div>
        <ul v-else class="sup-list">
          <li v-for="(x, i) in data?.supporters" :key="i" class="sup">
            <span class="sup-nick">{{ x.nickname }}</span>
            <span class="sup-love">+{{ x.loveAmount }} 爱心值</span>
            <span class="sup-time">{{ x.time }}</span>
          </li>
        </ul>
      </PanelCard>

      <PanelCard title="支持时段分布" subtitle="按捐赠发生日期">
        <div v-if="!(data?.donations.length ?? 0)" class="empty">暂无捐赠记录</div>
        <ul v-else class="sup-list">
          <li v-for="d in data?.donations.slice(0, 12)" :key="d.donationNo" class="sup">
            <span class="sup-nick">{{ d.nickname }}</span>
            <span class="sup-love">¥{{ fen2yuan(d.amountFen) }}</span>
            <span class="sup-time">{{ d.createTime }}</span>
          </li>
        </ul>
      </PanelCard>
    </div>

    <PanelCard title="定向捐赠明细" subtitle="只含指定支持本店的捐赠" body-class="no-pad">
      <el-table :data="data?.donations ?? []" empty-text="还没有定向捐赠" style="width: 100%">
        <el-table-column label="捐赠单号" min-width="170" prop="donationNo" />
        <el-table-column label="支持者" min-width="120" prop="nickname" />
        <el-table-column label="爱心值" min-width="100" prop="loveAmount" />
        <el-table-column label="捐赠金额" min-width="110">
          <template #default="{ row }">
            <span class="price"><i>¥</i>{{ fen2yuan(row.amountFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="本店所得" min-width="110">
          <template #default="{ row }">
            <span class="price"><i>¥</i>{{ fen2yuan(row.farmerFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="日期" min-width="120" prop="createTime" />
      </el-table>
    </PanelCard>
    </template>
  </div>
</template>

<style scoped lang="scss">
.hero {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 18px 20px;
  margin-bottom: 16px;
  border-radius: var(--radius);
  background: linear-gradient(120deg, #1d4f36 0%, #2e6b4a 60%, #3e8e5f 100%);
  color: #fff;
}

.hero-main {
  flex: 1;
  min-width: 0;
}

.hero-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-family: var(--font-serif, serif);
  font-size: 20px;
  font-weight: 600;
}

.hero-meta {
  margin-top: 8px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.78);
  display: flex;
  flex-wrap: wrap;
  gap: 4px 6px;
}

.hero-note {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: rgba(255, 255, 255, 0.66);
}

.hero-badge {
  flex: 0 0 auto;
  text-align: center;
  padding: 10px 18px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.14);
}

.hero-badge-n {
  display: block;
  font-family: var(--font-serif, serif);
  font-size: 26px;
  font-weight: 700;
}

.hero-badge-l {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.7);
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}

.two-col {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  margin: 12px 0;
}

.medal-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}

.medal {
  display: flex;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--paper);
}

.medal-badge {
  flex: 0 0 40px;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-serif, serif);
  font-size: 18px;
  font-weight: 700;
  color: #fff;
  background: linear-gradient(140deg, #e8933f, #c96a20);
}

.medal-main {
  min-width: 0;
}

.medal-nm {
  font-size: 14px;
  font-weight: 500;
}

.medal-desc {
  margin-top: 4px;
  font-size: 12px;
  color: var(--ink-2);
  line-height: 1.5;
}

.medal-time {
  margin-top: 4px;
  font-size: 11px;
  color: var(--ink-3);
}

.sup-list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 300px;
  overflow-y: auto;
}

.sup {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 0;
  border-bottom: 1px solid var(--line);
  font-size: 13px;

  &:last-child {
    border-bottom: 0;
  }
}

.sup-nick {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sup-love {
  color: #d97a2e;
  font-weight: 500;
}

.sup-time {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--ink-3);
}

.empty {
  padding: 32px 0;
  text-align: center;
  font-size: 13px;
  color: var(--ink-3);
}

@media (max-width: 1100px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .two-col {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
