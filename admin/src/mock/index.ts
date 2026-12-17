/**
 * Mock 路由层
 * - 路由表 + 可变内存数据（下单/接单/审核会真实改数据）
 * - 数据持久化到 localStorage，刷新不丢
 * - 单一开关：VITE_USE_MOCK
 */

import { storage } from '@/utils/storage'
import { CATEGORIES, PERMISSION_TREE, flattenPermCodes, BIZ } from '@/config/constants'
import {
  createSeed,
  MOCK_DB_KEY,
  CURRENT_DB_VERSION,
  placeholder,
  type MockDb,
  type OrderRow,
  type GoodsRow,
  type AdminRow,
  type ShopRow,
  type LedgerRow,
  type CommissionRecordRow,
  type StoryVideoRow,
  type DurationRow,
  type CharityProjectRow,
  type RiskEventRow,
} from './seed'

export interface MockResult<T = unknown> {
  code: number
  message: string
  data: T
  traceId: string
}

export interface MockRequestOptions {
  url: string
  method: string
  params?: Record<string, unknown>
  data?: Record<string, unknown>
  token?: string
}

/* ------------------------------ DB ------------------------------ */

let db: MockDb = loadDb()

/** Mock 媒体自增 id：只用于让「上传 → 轮询状态」这条链路在演示环境里走得通 */
let mockMediaSeq = 9000

function loadDb(): MockDb {
  const cached = storage.get<MockDb | null>(MOCK_DB_KEY, null)
  if (cached && cached.version === CURRENT_DB_VERSION) return cached
  const seed = createSeed()
  storage.set(MOCK_DB_KEY, seed)
  return seed
}

function save(): void {
  storage.set(MOCK_DB_KEY, db)
}

export function resetMockDb(): void {
  db = createSeed()
  save()
}

/* ------------------------------ 工具 ------------------------------ */

function ok<T>(data: T, message = 'ok'): MockResult<T> {
  return { code: 0, message, data, traceId: traceId() }
}

function fail(code: number, message: string): MockResult<null> {
  return { code, message, data: null, traceId: traceId() }
}

/**
 * 短视频资产（问题10 / 需求11 的离线演示数据）
 *
 * 覆盖全部状态各一条，让筛选栏每个胶囊都有数、状态机每个分支都能演示。
 * **失败态故意放两条**（上传失败 / 转码失败各一），好把需求11 的「阻断绑定」演给客户看。
 * 会话内可变：bind / publish / retry 改的是这份内存数据，刷新页面才重置。
 */
interface MockVideoAsset {
  videoId: number
  bizType: 'goods' | 'farmer'
  bizId: number
  bizName: string
  title: string
  videoUrl: string
  coverUrl: string
  durationSec: number
  status: 'uploaded' | 'queued' | 'processing' | 'ready' | 'published' | 'failed' | 'disabled'
  statusText: string
  failKind: '' | 'upload' | 'transcode'
  failReason: string
  progress: number
  createTime: string
  updateTime: string
}

let mockVideoAssetsCache: MockVideoAsset[] | null = null

function mockVideoAssets(): MockVideoAsset[] {
  if (mockVideoAssetsCache) return mockVideoAssetsCache
  mockVideoAssetsCache = [
    {
      videoId: 1, bizType: 'goods', bizId: 101, bizName: '高山有机番茄 3 斤装',
      title: '番茄采摘短视频', videoUrl: '/assets/uploads/video-tomato.mp4', coverUrl: '/assets/images/goods-tomato.jpg',
      durationSec: 18, status: 'published', statusText: '已发布', failKind: '', failReason: '', progress: 100,
      createTime: '2026-11-20 10:00:00', updateTime: '2026-11-21 09:12:00',
    },
    {
      videoId: 2, bizType: 'farmer', bizId: 1, bizName: '李大哥家庭农场',
      title: '李大哥的故事视频', videoUrl: '/assets/uploads/story-1.mp4', coverUrl: '/assets/images/charity-1.jpg',
      durationSec: 32, status: 'published', statusText: '已发布', failKind: '', failReason: '', progress: 100,
      createTime: '2026-11-18 15:30:00', updateTime: '2026-11-18 16:02:00',
    },
    {
      videoId: 3, bizType: 'goods', bizId: 201, bizName: '散养土鸡蛋 30 枚',
      title: '林下养鸡短视频', videoUrl: '/assets/uploads/video-egg.mp4', coverUrl: '',
      durationSec: 0, status: 'uploaded', statusText: '待绑定', failKind: '', failReason: '', progress: 0,
      createTime: '2026-11-26 14:20:00', updateTime: '2026-11-26 14:20:00',
    },
    {
      videoId: 4, bizType: 'goods', bizId: 301, bizName: '竹编手提篮',
      title: '竹编工艺短视频', videoUrl: '/assets/uploads/video-bamboo.mp4', coverUrl: '',
      durationSec: 25, status: 'queued', statusText: '等待处理', failKind: '', failReason: '', progress: 0,
      createTime: '2026-11-26 15:00:00', updateTime: '2026-11-26 15:01:00',
    },
    {
      videoId: 5, bizType: 'goods', bizId: 401, bizName: '土家腊味焖饭',
      title: '腊味制作短视频', videoUrl: '/assets/uploads/video-bacon.mp4', coverUrl: '',
      durationSec: 40, status: 'processing', statusText: '转码中', failKind: '', failReason: '', progress: 62,
      createTime: '2026-11-26 15:10:00', updateTime: '2026-11-26 15:12:00',
    },
    {
      videoId: 6, bizType: 'goods', bizId: 501, bizName: '五常稻花香米',
      title: '稻田实拍短视频', videoUrl: '/assets/uploads/video-rice.mp4', coverUrl: '',
      durationSec: 22, status: 'ready', statusText: '可发布', failKind: '', failReason: '', progress: 100,
      createTime: '2026-11-26 15:20:00', updateTime: '2026-11-26 15:25:00',
    },
    {
      // 需求11：上传失败 —— 必须显示「上传失败」，且绑定按钮禁用
      videoId: 7, bizType: 'goods', bizId: 601, bizName: '神农架土蜂蜜',
      title: '蜂蜜灌装短视频', videoUrl: '', coverUrl: '',
      durationSec: 0, status: 'failed', statusText: '上传失败', failKind: 'upload',
      failReason: '网络中断，文件只传了 38%（错误码 50302）', progress: 0,
      createTime: '2026-11-26 16:00:00', updateTime: '2026-11-26 16:00:40',
    },
    {
      // 需求11：转码失败 —— 显示「转码失败」而不是「待绑定」
      videoId: 8, bizType: 'goods', bizId: 701, bizName: '沙地红薯',
      title: '红薯收获短视频', videoUrl: '/assets/uploads/video-sweet.mp4', coverUrl: '',
      durationSec: 0, status: 'failed', statusText: '转码失败', failKind: 'transcode',
      failReason: 'ffmpeg 退出码 1：视频流损坏（moov atom 未找到）', progress: 0,
      createTime: '2026-11-26 16:20:00', updateTime: '2026-11-26 16:23:10',
    },
    {
      videoId: 9, bizType: 'farmer', bizId: 3, bizName: '赵大叔果园',
      title: '赵大叔果园实拍', videoUrl: '/assets/uploads/video-apple.mp4', coverUrl: '',
      durationSec: 15, status: 'disabled', statusText: '已停用', failKind: '', failReason: '', progress: 100,
      createTime: '2026-11-15 11:00:00', updateTime: '2026-11-22 10:00:00',
    },
  ]
  return mockVideoAssetsCache
}

function traceId(): string {
  return Math.random().toString(16).slice(2, 14)
}

function num(v: unknown, def = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : def
}

function str(v: unknown, def = ''): string {
  return v === undefined || v === null ? def : String(v)
}

function paginate<T>(list: T[], pageNum: number, pageSize: number) {
  const pn = Math.max(1, num(pageNum, 1))
  const ps = Math.max(1, num(pageSize, BIZ.PAGE_SIZE))
  return {
    list: list.slice((pn - 1) * ps, pn * ps),
    total: list.length,
    pageNum: pn,
    pageSize: ps,
  }
}

/** 公益时长账本视图（与 server loveValue.durationView 同字段） */
const DURATION_SOURCE_TEXT: Record<string, string> = {
  order: '购物获得',
  order_refund: '退款收回',
  admin_grant: '平台发放',
  love_exchange: '爱心值兑换',
  service: '服务兑换',
}
const DURATION_STATUS_TEXT = ['待审核', '已发放', '已拒绝']
function durationViewOf(x: DurationRow) {
  const source = x.source || 'love_exchange'
  const direction = x.direction === -1 ? -1 : 1
  return {
    ...x,
    source,
    sourceText: DURATION_SOURCE_TEXT[source] || source,
    direction,
    directionText: direction === 1 ? '入账' : '出账',
    signedHours: direction * x.hours,
    refNo: x.refNo || '',
    remark: x.remark || '',
    statusText: DURATION_STATUS_TEXT[x.status] || '',
  }
}

function dayKey(v: string | number | Date): string {
  const d = new Date(v)
  const p = (n: number) => (n < 10 ? `0${n}` : String(n))
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

const STORY_STATUS_TEXT: Record<StoryVideoRow['status'], string> = {
  uploaded: '待绑定',
  queued: '等待处理',
  processing: '转码中',
  ready: '可发布',
  failed: '处理失败',
  disabled: '已停用',
}

function storyVideoView(row: StoryVideoRow) {
  const farmer = db.farmers.find((item) => item.id === row.farmerId)
  const goods = db.goods.find((item) => item.id === row.goodsId)
  return {
    ...row,
    farmerName: farmer?.name ?? '',
    merchantContactName: '',
    productName: goods?.name ?? '',
    region: farmer?.region ?? '',
    statusText: STORY_STATUS_TEXT[row.status],
    canPublish: row.status === 'ready',
    canRetry: row.status === 'failed',
    canDisable: row.enabled,
  }
}

/* ------------------------------ Token ------------------------------ */

interface TokenPayload {
  id: number
  ts: number
}

function makeToken(adminId: number): string {
  return btoa(JSON.stringify({ id: adminId, ts: Date.now() } satisfies TokenPayload))
}

function parseToken(token?: string): TokenPayload | null {
  if (!token) return null
  try {
    const raw = token.replace(/^Bearer\s+/i, '')
    const payload = JSON.parse(atob(raw)) as TokenPayload
    return payload && typeof payload.id === 'number' ? payload : null
  } catch {
    return null
  }
}

function currentAdmin(token?: string): AdminRow | null {
  const payload = parseToken(token)
  if (!payload) return null
  return db.admins.find((a) => a.id === payload.id && a.status === 1) ?? null
}

function permissionsOf(admin: AdminRow): string[] {
  const set = new Set<string>()
  admin.roleCodes.forEach((code) => {
    const role = db.roles.find((r) => r.roleCode === code && r.status === 1)
    role?.permissions.forEach((p) => set.add(p))
  })
  return [...set]
}

function matchPerm(owned: string[], code: string): boolean {
  if (owned.includes('*')) return true
  if (owned.includes(code)) return true
  const [mod] = code.split(':')
  return owned.includes(`${mod}:*`)
}

/* ------------------------------ 日志 ------------------------------ */

function writeOperationLog(
  admin: AdminRow | null,
  module: string,
  action: string,
  targetId: string,
  targetDesc: string,
  before: unknown,
  after: unknown,
): void {
  const id = (db.seq.operationLog ?? db.operationLogs.length + 1) + 1
  db.seq.operationLog = id
  db.operationLogs.unshift({
    id,
    adminId: admin?.id ?? 0,
    adminName: admin?.name ?? '匿名',
    module,
    action,
    targetId,
    targetDesc,
    beforeJson: JSON.stringify(before ?? {}),
    afterJson: JSON.stringify(after ?? {}),
    // mock 环境没有真实请求上下文：不再伪造长沙地址，页面会显示「内网 / 未知」
    ip: '',
    location: '',
    createTime: new Date().toISOString(),
  })
}

function writeMaterialLog(admin: AdminRow, farmerId: number, farmerName: string, materialType: string): void {
  const id = db.materialLogs.length + 1
  db.materialLogs.unshift({
    id,
    farmerId,
    farmerName,
    adminId: admin.id,
    adminName: admin.name,
    materialType,
    action: 'view',
    purpose: '农户认证审核',
    ip: '',
    location: '',
    createTime: new Date().toISOString(),
  })
}

function pushMessage(type: 'cert' | 'order' | 'fund', title: string, content: string, link: string): void {
  const id = db.messages.length + 1
  db.messages.unshift({ id, type, title, content, link, readFlag: false, createTime: new Date().toISOString() })
}

/* ------------------------------ 脱敏 ------------------------------ */

function maskName(name: string): string {
  if (!name) return '-'
  if (name.length === 1) return name
  if (name.length === 2) return `${name[0]}*`
  return `${name[0]}${'*'.repeat(Math.min(name.length - 2, 2))}${name[name.length - 1]}`
}

/** 按用户 ID 脱敏昵称（与后端 maskNickname 对齐） */
function maskNickname(db: MockDb, userId: number): string {
  if (!userId) return '平台'
  // mock 无 users 表，用「爱心用户」+ ID 后两位作为昵称
  const tail = String(userId).slice(-2)
  return '爱心用户 ' + tail.padStart(4, '0')
}

/** 本地时间字符串（YYYY-MM-DD HH:mm:ss，与种子数据同格式；ISO 直接展示可读性差） */
function nowText(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19)
}

/* ---------------- P1：公益项目审核 / 风控复核视图助手（与 server 路由同语义） ---------------- */

/**
 * 捐赠归属口径与 server charityProject.donationBelongsTo 一致：
 * targetProjectId>0 归该项目；否则无农户目标 = 公共池捐赠归项目 1。
 */
function donationProjectId(x: { targetProjectId?: number; targetFarmerId?: number }): number {
  const pid = num(x.targetProjectId)
  if (pid) return pid
  return num(x.targetFarmerId) ? 0 : 1
}

function charityProjectView(row: CharityProjectRow) {
  const donations = db.donations.filter((x) => donationProjectId(x) === row.projectId)
  const raisedFen = donations.reduce((s, x) => s + num(x.amountFen), 0)
  const supporters = new Set(donations.map((x) => x.userId)).size
  /* L4：受益农户视图（与 server charityProject.viewOf 同构；名称取 mock 农户表，取不到退回 id） */
  const benefIds = String(row.beneficiaryFarmerIds || '')
    .split(',')
    .map((x) => Number(x))
    .filter((x) => x > 0)
  return {
    ...row,
    raisedFen,
    supporters,
    progress: row.goalFen > 0 ? Math.min(100, Math.round((raisedFen / row.goalFen) * 100)) : 0,
    beneficiaryFarmerIds: benefIds.join(','),
    beneficiaries: benefIds.map((fid) => {
      const f = db.farmers.find((x) => Number(x.id) === fid)
      return {
        farmerId: fid,
        name: f?.name ?? `农户 ${fid}`,
        regionText: f?.region ?? '',
        disabilityType: f?.disabilityType ?? '',
      }
    }),
  }
}

/** L4：捐赠协议当前版本（与 server/src/donationAgreement.js 保持一致） */
const DONATION_AGREEMENT_VERSION = 'v1.0'

/** L4：受益农户入参归一（数组/逗号串 → 去重正整数逗号串），与 server beneficiaryIdsOf 同口径 */
function benefIdsOf(raw: unknown): string {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',')
  const out: number[] = []
  list.forEach((x) => {
    const id = Number(String(x).trim())
    if (id > 0 && !out.includes(id)) out.push(id)
  })
  return out.join(',')
}

function riskEventView(x: RiskEventRow) {
  const farmer = x.targetFarmerId ? db.farmers.find((f) => f.id === x.targetFarmerId) : undefined
  const project = x.targetProjectId ? db.charityProjects.find((p) => p.projectId === x.targetProjectId) : undefined
  const statusText = x.status === 1 ? '确认违规' : x.status === 2 ? '误报放行' : '待复核'
  return {
    ...x,
    userNickname: maskNickname(db, x.userId),
    targetFarmerName: farmer?.name ?? '',
    targetProjectTitle: project?.title ?? '',
    statusText,
  }
}

/** ISO 时间偏移工具（与 seed.ts iso 对齐） */
function iso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString()
}

/** 订单状态文案（与 constants.ts ORDER_STATUS 对齐） */
const ORDER_STATUS: Record<number, { text: string }> = {
  0: { text: '待付款' }, 1: { text: '待发货' }, 2: { text: '待收货' },
  3: { text: '已完成' }, 4: { text: '已取消' }, 5: { text: '售后中' }, 6: { text: '已退款' },
}

/** 社区履约状态文案（批次 4：快递口径，与后端 fulfill.statusText 一致，不分履约方式） */
const FULFILL_STATUS: Record<number, Record<number, string>> = {
  2: { 0: '待付款', 1: '待发货', 2: '待收货', 3: '已完成', 4: '已取消', 5: '售后中', 6: '已退款' },
}

function maskOrderForList(o: OrderRow) {
  const first = o.items[0]
  const totalQty = o.items.reduce((s, it) => s + it.qty, 0)
  const goodsText =
    o.items.length > 1
      ? `${first.goodsName} ×${first.qty} 等 ${totalQty} 件`
      : `${first.goodsName} ×${first.qty}`
  return {
    orderNo: o.orderNo,
    buyerName: maskName(o.buyerName),
    goodsText,
    payAmountFen: o.payAmountFen,
    status: o.status,
    createTime: o.createTime,
    payTime: o.payTime,
    urgeCount: o.urgeCount,
  }
}

function isAcceptOverdue(o: OrderRow): boolean {
  if (o.status !== 1 || !o.payTime) return false
  return Date.now() - new Date(o.payTime).getTime() > BIZ.ACCEPT_TIMEOUT_MS
}

/* ------------------------------ 统计 ------------------------------ */

function completedOrders(): OrderRow[] {
  return db.orders.filter((o) => o.status === 3)
}

function charityIncomeTotal(): number {
  return completedOrders().reduce((s, o) => s + o.farmerIncomeFen, 0)
}

function trendData(days: number) {
  const dates: string[] = []
  const amounts: number[] = []
  const orders: number[] = []
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000)
    const key = dayKey(d)
    const dayOrders = db.orders.filter((o) => dayKey(o.createTime) === key && o.status !== 4)
    dates.push(`${d.getMonth() + 1}-${d.getDate()}`)
    orders.push(dayOrders.length)
    amounts.push(round2(dayOrders.reduce((s, o) => s + o.payAmountFen, 0) / 100))
  }
  return { dates, amounts, orders }
}

function categoryPie() {
  const map = new Map<string, number>()
  completedOrders().forEach((o) => {
    o.items.forEach((it) => {
      const g = db.goods.find((x) => x.id === it.goodsId)
      const name = g?.categoryName ?? '其他'
      map.set(name, (map.get(name) ?? 0) + it.priceFen * it.qty)
    })
  })
  return [...map.entries()].map(([name, fen]) => ({ name, value: round2(fen / 100) }))
}

function farmerTop(limit: number) {
  return [...db.farmers]
    .filter((f) => f.certStatus === 1)
    .map((f) => ({ name: f.name, value: round2(f.incomeFen / 100 / 10000), incomeFen: f.incomeFen }))
    .filter((f) => f.incomeFen > 0)
    .sort((a, b) => b.incomeFen - a.incomeFen)
    .slice(0, limit)
    .reverse()
}

function withinRange(iso: string, range: string): boolean {
  const t = new Date(iso).getTime()
  const now = Date.now()
  if (range === 'today') return dayKey(iso) === dayKey(now)
  if (range === '7d') return now - t <= 7 * 86400000
  if (range === '30d') return now - t <= 30 * 86400000
  if (range === 'month') {
    const d = new Date(iso)
    const n = new Date()
    return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth()
  }
  return true
}

/* ------------------------------ 路由分发 ------------------------------ */

const delay = () => new Promise((r) => setTimeout(r, 120 + Math.random() * 240))

export async function handleMockRequest<T = unknown>(options: MockRequestOptions): Promise<MockResult<T>> {
  await delay()
  const { url, method, params = {}, data = {}, token } = options
  const path = url.split('?')[0].replace(/^\/api\/admin/, '')
  const m = (method || 'GET').toUpperCase()

  const admin = currentAdmin(token)
  const perms = admin ? permissionsOf(admin) : []
  const need = (code: string): MockResult<null> | null =>
    matchPerm(perms, code) ? null : fail(40300, '无操作权限（服务端校验拦截）')

  switch (`${m} ${path}`) {
    /* -------------------------- 认证与权限 -------------------------- */
    case 'POST /auth/login': {
      const account = str(data.account).trim()
      const password = str(data.password)
      const target = db.admins.find((a) => a.account === account)
      if (!target || target.password !== password) {
        writeOperationLog(null, '登录', '登录失败', account, `账号 ${account}`, {}, { result: 'fail' })
        save()
        return fail(40001, '账号或密码错误') as MockResult<T>
      }
      // 40104 与后端 auth.js 同口径（P1-11：40002 已让位给「参数错误」通用码）
      if (target.status !== 1) return fail(40104, '账号已停用，请联系超级管理员') as MockResult<T>
      target.lastLoginTime = new Date().toISOString()
      writeOperationLog(target, '登录', '登录成功', target.account, target.name, {}, { result: 'success' })
      save()
      return ok({
        token: makeToken(target.id),
        userInfo: { id: target.id, account: target.account, name: target.name, orgName: target.orgName },
        roleCodes: target.roleCodes,
        permissions: permissionsOf(target),
      }) as MockResult<T>
    }
    case 'POST /auth/logout':
      return ok(true) as MockResult<T>
    case 'GET /auth/profile': {
      if (!admin) return fail(40100, '登录已失效') as MockResult<T>
      return ok({
        userInfo: { id: admin.id, account: admin.account, name: admin.name, orgName: admin.orgName },
        roleCodes: admin.roleCodes,
        permissions: perms,
      }) as MockResult<T>
    }

    /* -------------------------- 工作台 -------------------------- */
    case 'GET /dashboard/kpi': {
      const today = db.orders.filter((o) => dayKey(o.createTime) === dayKey(Date.now()))
      const yesterday = db.orders.filter(
        (o) => dayKey(o.createTime) === dayKey(Date.now() - 86400000),
      )
      const sum = (list: OrderRow[]) => list.reduce((s, o) => s + o.payAmountFen, 0)
      const delta = (cur: number, prev: number) =>
        prev === 0 ? (cur > 0 ? 100 : 0) : round2(((cur - prev) / prev) * 100)
      const pending = db.orders.filter((o) => o.status === 1)
      return ok({
        todayOrder: today.length,
        todayOrderDelta: delta(today.length, yesterday.length),
        todayAmountFen: sum(today),
        todayAmountDelta: delta(sum(today), sum(yesterday)),
        pendingAccept: pending.length,
        pendingAcceptOverdue: pending.filter(isAcceptOverdue).length,
        charityIncomeTotalFen: charityIncomeTotal(),
        farmerCount: db.farmers.filter((f) => f.certStatus === 1).length,
        villageCount: new Set(db.farmers.map((f) => f.region)).size,
      }) as MockResult<T>
    }
    case 'GET /dashboard/trend':
      return ok(trendData(num(params.days, 14))) as MockResult<T>
    case 'GET /dashboard/category-pie':
      return ok(categoryPie()) as MockResult<T>
    case 'GET /dashboard/todo': {
      const pending = db.orders.filter((o) => o.status === 1)
      const overdue = pending.filter(isAcceptOverdue)
      const waitAudit = db.farmers.filter((f) => f.certStatus === 0)
      const items = []
      if (pending.length) {
        const earliest = pending.map((o) => o.createTime).sort()[0]
        const d = new Date(earliest)
        items.push({
          type: 'order',
          title: `${pending.length} 笔订单待发货`,
          desc: `最早 ${dayKey(d)} 下单 · 超时 ${overdue.length} 笔`,
          targetPage: '/fulfill',
        })
      }
      if (waitAudit.length) {
        items.push({
          type: 'farmer',
          title: `${waitAudit.length} 位农户认证待审核`,
          desc: `${waitAudit[0].name} · 提交于 ${Math.max(
            1,
            Math.floor((Date.now() - new Date(waitAudit[0].submitTime).getTime()) / 86400000),
          )} 天前`,
          targetPage: '/farmer?certStatus=0',
        })
      }
      // 助残 Banner / 代建商家认领已下线，待办不再推已删除的页面
      return ok(items) as MockResult<T>
    }
    case 'GET /dashboard/latest-orders': {
      const list = [...db.orders]
        .sort((a, b) => +new Date(b.createTime) - +new Date(a.createTime))
        .slice(0, num(params.limit, 5))
        .map(maskOrderForList)
      return ok(list) as MockResult<T>
    }

    /* -------------------------- 商品 -------------------------- */
    case 'GET /goods/categories':
      return ok(CATEGORIES) as MockResult<T>
    case 'GET /goods/spec-templates':
      return ok([
        { name: '重量规格', values: ['250g', '500g', '1kg', '3斤装', '5斤装', '5kg', '10kg'] },
        { name: '包装规格', values: ['散装', '礼盒装', '家庭装'] },
        { name: '手作尺寸', values: ['小号', '中号', '大号'] },
      ]) as MockResult<T>
    case 'GET /goods/options':
      return ok({
        categories: CATEGORIES,
        goodsTypes: [
          { key: 1, code: 'primary', name: '生鲜 / 初级农产品' },
          { key: 2, code: 'processed_food', name: '加工食品' },
          { key: 3, code: 'craft', name: '工艺品 / 手工作品' },
        ],
        licenseTypes: [
          { key: 'food_production', name: '食品生产许可证' },
          { key: 'food_workshop', name: '食品小作坊登记证' },
          { key: 'food_business', name: '食品经营许可证' },
        ],
        categoriesByNature: Object.fromEntries(
          ['primary', 'processed_food', 'craft'].map((nature) => [
            nature,
            CATEGORIES.filter((c) => c.natureCode === nature),
          ]),
        ),
        // Mock 默认打开，便于离线演示加工食品表单
        allowProcessedFood: true,
        bannedWords: db.bannedWords.filter((r) => r.enabled === 1).map((r) => r.word),
      }) as MockResult<T>
    case 'GET /goods/qualification-context':
      return ok({
        required: true,
        reusable: true,
        uploadAllowed: false,
        uploadRequired: false,
        acceptedTypes: ['food_production', 'food_workshop', 'food_business'],
        farmerQualificationId: 1,
        typeCode: 'food_workshop',
        typeLabel: '食品小作坊登记证',
        status: 'approved',
        validTo: '2030-12-31',
        qualifications: [{
          qualificationId: 1,
          typeCode: 'food_workshop',
          typeLabel: '食品小作坊登记证',
          certificateNo: '测****0001',
          status: 'approved',
          validTo: '2030-12-31',
        }],
      }) as MockResult<T>
    case 'GET /goods/banned-words': {
      const deny = need('goods:goods:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.bannedWords]
      const keyword = str(params.keyword).toLowerCase()
      if (keyword) list = list.filter((r) => r.word.toLowerCase().includes(keyword))
      if (params.category && params.category !== 'all') list = list.filter((r) => r.category === params.category)
      if (params.level && params.level !== 'all') list = list.filter((r) => r.level === params.level)
      if (String(params.enabled) === '1') list = list.filter((r) => r.enabled === 1)
      if (String(params.enabled) === '0') list = list.filter((r) => r.enabled === 0)
      list.sort((a, b) => b.id - a.id)
      return ok(paginate(list, num(params.pageNum, 1), num(params.pageSize, 20))) as MockResult<T>
    }
    case 'POST /goods/banned-word/save': {
      const deny = need('goods:goods:save')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const id = num(payload.id, 0)
      const word = str(payload.word).trim()
      if (!word) return fail(40030, '请输入违禁词') as MockResult<T>
      const existed = db.bannedWords.find((r) => r.word.toLowerCase() === word.toLowerCase() && r.id !== id)
      if (existed) return fail(40030, `「${word}」已在词库中`) as MockResult<T>
      const now = iso(0)
      if (id) {
        const row = db.bannedWords.find((r) => r.id === id)
        if (!row) return fail(40400, '违禁词不存在') as MockResult<T>
        Object.assign(row, {
          word,
          category: str(payload.category, row.category),
          level: str(payload.level) === 'warn' ? 'warn' : 'block',
          enabled: num(payload.enabled, row.enabled) === 0 ? 0 : 1,
          updateTime: now,
        })
        return ok(row) as MockResult<T>
      }
      const row = {
        id: db.bannedWords.reduce((m, r) => Math.max(m, r.id), 0) + 1,
        word,
        category: str(payload.category, '其他违规'),
        level: str(payload.level) === 'warn' ? 'warn' as const : 'block' as const,
        enabled: num(payload.enabled, 1) === 0 ? 0 : 1,
        createTime: now,
        updateTime: now,
      }
      db.bannedWords.unshift(row)
      return ok(row) as MockResult<T>
    }
    case 'POST /goods/banned-word/delete': {
      const deny = need('goods:goods:save')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const id = num(payload.id, 0)
      const index = db.bannedWords.findIndex((r) => r.id === id)
      if (index < 0) return fail(40400, '违禁词不存在') as MockResult<T>
      db.bannedWords.splice(index, 1)
      return ok({ ok: true, id }) as MockResult<T>
    }
    case 'GET /goods/list': {
      const deny = need('goods:goods:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.goods]
      const categoryKey = str(params.categoryKey)
      const status = params.status
      const keyword = str(params.keyword).trim()
      const farmerId = params.farmerId
      if (categoryKey && categoryKey !== 'all') list = list.filter((g) => g.categoryKey === categoryKey)
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter((g) => g.status === num(status))
      }
      // 农户筛选：farmerId=0 表示纯商家自营商品（无挂农户）
      if (farmerId !== undefined && farmerId !== '' && farmerId !== null && farmerId !== 'all') {
        const fid = num(farmerId)
        list = list.filter((g) => g.farmerId === fid)
      }
      if (keyword) list = list.filter((g) => g.name.includes(keyword) || g.farmerName.includes(keyword))
      list.sort((a, b) => b.id - a.id)
      return ok(paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))) as MockResult<T>
    }
    case 'GET /goods/detail': {
      const g = db.goods.find((x) => x.id === num(params.goodsId))
      if (!g) return fail(40004, '商品不存在') as MockResult<T>
      return ok({
        ...g,
        /*
         * 统一媒体列表：mock 没有转码链路，保存什么就回显什么；
         * 老 mock 商品只有 image 字段，按后端 adminView 的口径推导成一张封面，
         * 否则编辑器打开就是空列表，保存会被“至少一张封面”拦住。
         */
        media: Array.isArray(g.media) && g.media.length
          ? g.media
          : (g.image
            ? [{
                id: 0, type: 'image', role: 'cover', url: g.image, posterUrl: '',
                thumbnailUrl: g.image, status: 'ready', statusText: '可发布',
              }]
            : []),
        skus: g.specs.map((spec, i) => ({
          skuId: g.id * 100 + i,
          spec,
          priceFen: g.priceFen,
          stock: Math.max(0, Math.round(g.stock / g.specs.length)),
          image: g.image,
        })),
        swiper: [g.image],
        description: `${g.name} · 产自${g.farmerName}，助残直供，收益直达农户。`,
      }) as MockResult<T>
    }
    case 'POST /goods/save': {
      const deny = need('goods:goods:save')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const id = num(payload.id, 0)
      const specs = (payload.specs as string[]) ?? ['默认']
      const farmerName = str(payload.farmerName)
      const farmer = db.farmers.find((f) => f.name === farmerName)
      const catName = CATEGORIES.find((c) => c.categoryKey === str(payload.categoryKey))?.name ?? ''
      if (id) {
        const g = db.goods.find((x) => x.id === id)
        if (!g) return fail(40004, '商品不存在') as MockResult<T>
        const before = { ...g }
        Object.assign(g, {
          name: str(payload.name, g.name),
          categoryKey: str(payload.categoryKey, g.categoryKey),
          categoryName: catName || g.categoryName,
          farmerId: farmer?.id ?? g.farmerId,
          farmerName: farmerName || g.farmerName,
          priceFen: num(payload.priceFen, g.priceFen),
          stock: num(payload.stock, g.stock),
          specs: specs.length ? specs : g.specs,
          isHandmade: num(payload.goodsType, 1) === 3,
          isCharity: false,
          ...(Array.isArray(payload.media) ? { media: payload.media } : {}),
        })
        writeOperationLog(admin, '商品管理', '编辑', String(id), g.name, before, g)
        save()
        return ok(g) as MockResult<T>
      }
      const newId = ++db.seq.goods
      const row: GoodsRow = {
        id: newId,
        name: str(payload.name, '未命名商品'),
        categoryKey: str(payload.categoryKey, 'veg'),
        categoryName: catName,
        farmerId: farmer?.id ?? 1,
        farmerName: farmerName || (farmer?.name ?? ''),
        priceFen: num(payload.priceFen, 0),
        stock: num(payload.stock, 0),
        status: 0,
        image: str(payload.image) || placeholder(str(payload.name, '商品').slice(0, 4), '#3E8E5F'),
        isCharity: false,
        isHandmade: num(payload.goodsType, 1) === 3,
        sales: 0,
        createdAt: new Date().toISOString(),
        specs: specs.length ? specs : ['默认'],
        media: Array.isArray(payload.media) ? payload.media : [],
      }
      db.goods.unshift(row)
      writeOperationLog(admin, '商品管理', '新增', String(newId), row.name, {}, row)
      save()
      return ok(row) as MockResult<T>
    }
    case 'POST /goods/status': {
      const deny = need('goods:goods:status')
      if (deny) return deny as MockResult<T>
      const g = db.goods.find((x) => x.id === num(data.goodsId))
      if (!g) return fail(40004, '商品不存在') as MockResult<T>
      const before = { status: g.status }
      const targetStatus = num(data.status)
      if (targetStatus === 2) {
        const reason = str(data.reason).trim()
        const suggestion = str(data.suggestion).trim()
        if (!reason || !suggestion) return fail(40011, '强制下架必须填写原因和整改建议') as MockResult<T>
        Object.assign(g, {
          status: 2,
          offlineReason: reason,
          offlineSuggestion: suggestion,
          offlineByName: admin?.name || '',
          offlineTime: new Date().toISOString().slice(0, 19).replace('T', ' '),
          reviewStatus: 'platform_off',
        })
      } else {
        Object.assign(g, {
          status: targetStatus === 1 ? 1 : 0,
          reviewStatus: targetStatus === 1 ? 'approved' : '',
        })
      }
      writeOperationLog(admin, '商品管理',
        (g as any).status === 2 ? '平台强制下架' : (g.status === 1 ? '上架' : '下架'),
        String(g.id), g.name, before, {
          status: g.status,
          reason: str((g as any).offlineReason),
        })
      save()
      return ok(g) as MockResult<T>
    }
    case 'POST /upload/image': {
      // Mock 环境不做真实上传，返回内联占位图
      return ok({ url: placeholder('已上传', '#3E8E5F', 400, 400) }) as MockResult<T>
    }
    case 'POST /upload/goods-video': {
      // Mock 不做真实转码：直接给一条「已完成」的媒体行，前端不用等轮询
      mockMediaSeq += 1
      return ok({
        id: mockMediaSeq,
        mediaId: mockMediaSeq,
        url: '/assets/images/goods-tomato.jpg',
        status: 'ready',
        statusText: '已完成',
        bytes: 0,
      }) as MockResult<T>
    }
    case 'GET /goods/media-status': {
      // 与真实接口同形：入参 ids=1,2 → 各返回一行媒体状态
      const ids = str(params.ids)
        .split(',')
        .map((x) => num(x))
        .filter(Boolean)
      return ok(
        ids.map((id) => ({
          id,
          type: 'video',
          role: 'product_video',
          url: '/assets/images/goods-tomato.jpg',
          posterUrl: '',
          thumbnailUrl: '',
          status: 'ready',
          statusText: '已完成',
          durationMs: 8000,
          errorMessage: '',
        })),
      ) as MockResult<T>
    }
    case 'POST /upload/video': {
      return ok({ url: '/assets/images/goods-tomato.jpg', bytes: 0 }) as MockResult<T>
    }
    /*
     * 视频分片上传（视频 v2，来自 d-wip）：服务端真实链路是
     * init → part（多片）→ complete，mock 不做真实落盘，直接回一个「一片传完」的会话，
     * 让运营端的分片上传 / 断点续传 UI 在离线演示环境里也能走通。
     */
    case 'POST /upload/video/init': {
      const name = str(data.name, 'video.mp4')
      return ok({
        uploadId: 'mock-chunk-' + String(Date.now()),
        chunkSize: 4 * 1024 * 1024,
        chunkCount: 1,
        received: [],
        resumed: false,
        name,
      }) as MockResult<T>
    }
    case 'POST /upload/video/part': {
      return ok({ received: [num(data.index)], done: true }) as MockResult<T>
    }
    case 'POST /upload/video/complete': {
      return ok({ url: '/assets/images/goods-tomato.jpg', bytes: 0 }) as MockResult<T>
    }
    /*
     * 故事视频挂载（视频 v2）：`farmerVideoApi.save` 把上传好的地址写进农户，
     * mock 里没有 story_videos 投影，回显入参即可，让上传 → 保存闭环不断。
     */
    case 'POST /farmer/video': {
      const payload = data as Record<string, unknown>
      const f = db.farmers.find((x) => x.id === Number(payload.farmerId))
      if (!f) return fail(40400, '农户不存在') as MockResult<T>
      return ok({
        farmerId: f.id,
        videoUrl: str(payload.videoUrl ?? ''),
        videoPoster: str(payload.videoPoster ?? ''),
        videoDurationSec: num(payload.videoDurationSec, 0),
      }) as MockResult<T>
    }

    /* -------------------------- 订单 -------------------------- */
    case 'GET /order/list': {
      const deny = need('order:order:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.orders]
      const status = params.status
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter((o) => o.status === num(status))
      }
      const range = str(params.timeRange)
      if (range && range !== 'all') list = list.filter((o) => withinRange(o.createTime, range))
      const orderNo = str(params.orderNo).trim()
      if (orderNo) list = list.filter((o) => o.orderNo.includes(orderNo))
      const buyer = str(params.buyer).trim()
      if (buyer) list = list.filter((o) => o.buyerName.includes(buyer))
      list.sort((a, b) => +new Date(b.createTime) - +new Date(a.createTime))
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))
      return ok({ ...page, list: page.list.map(maskOrderForList) }) as MockResult<T>
    }
    case 'GET /order/detail': {
      const o = db.orders.find((x) => x.orderNo === str(params.orderNo))
      if (!o) return fail(40005, '订单不存在') as MockResult<T>
      return ok({
        orderNo: o.orderNo,
        status: o.status,
        buyerName: maskName(o.buyerName),
        buyerPhone: o.buyerPhone.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2'),
        address: `${o.address.slice(0, 6)}***`,
        items: o.items.map((it) => ({
          ...it,
          priceYuan: round2(it.priceFen / 100),
          farmerIncomeYuan: round2(it.farmerIncomeFen / 100),
        })),
        goodsAmountFen: o.goodsAmountFen,
        freightFen: o.freightFen,
        payAmountFen: o.payAmountFen,
        farmerIncomeFen: o.farmerIncomeFen,
        createTime: o.createTime,
        payTime: o.payTime,
        shipTime: o.shipTime,
        // 批次 4 履约信息（快递公司 / 运单号轨迹；自提字段已删，与后端 adminOrderDetail 一致）
        fulfillType: o.fulfillType,
        fulfillTypeName: o.fulfillType === 2 ? '快递配送' : o.fulfillType === 1 ? '到店自提（历史订单）' : '',
        shopName: '鲜果园·麓山店',
        shopAddress: '岳麓区麓山南路 168 号',
        expressTraces: o.fulfillType === 2 ? o.expressTraces : [],
        expressCompany: o.fulfillType === 2 ? o.expressCompany : '',
        expressNo: o.fulfillType === 2 ? o.expressNo : '',
        urgeCount: o.urgeCount,
        urgeTimes: o.urgeTimes,
        refundReason: o.refundReason,
        refundRemark: o.refundRemark,
        refundVoucher: o.refundVoucher,
        afterSaleResult: o.afterSaleResult,
        acceptOverdue: isAcceptOverdue(o),
      }) as MockResult<T>
    }
    case 'POST /order/urge': {
      const deny = need('order:order:urge')
      if (deny) return deny as MockResult<T>
      const o = db.orders.find((x) => x.orderNo === str(data.orderNo))
      if (!o) return fail(40005, '订单不存在') as MockResult<T>
      if (o.status !== 0) return fail(40902, '仅待付款订单可催付') as MockResult<T>
      if (o.urgeCount >= BIZ.URGE_MAX_TIMES) {
        return fail(40903, `催付已达上限（同一订单最多 ${BIZ.URGE_MAX_TIMES} 次）`) as MockResult<T>
      }
      o.urgeCount += 1
      o.urgeTimes.push(new Date().toISOString())
      writeOperationLog(admin, '订单管理', '催付', o.orderNo, `第 ${o.urgeCount} 次催付`, {}, {
        urgeCount: o.urgeCount,
      })
      save()
      return ok({ urgeCount: o.urgeCount, max: BIZ.URGE_MAX_TIMES }) as MockResult<T>
    }
    case 'POST /order/aftersale/handle': {
      const deny = need('order:order:aftersale')
      if (deny) return deny as MockResult<T>
      const o = db.orders.find((x) => x.orderNo === str(data.orderNo))
      if (!o) return fail(40005, '订单不存在') as MockResult<T>
      if (o.status !== 5) return fail(40904, '订单状态已变更，请刷新') as MockResult<T>
      const result = str(data.result)
      const before = { status: o.status }
      if (result === 'agree') {
        o.status = 6
        o.afterSaleResult = '审核通过'
        // 场景 B：已结算退款 → 生成欠款挂账（下一期结算时批量抵扣）
        const settled = db.settlements.some(
          (s) => s.farmerId === o.items[0].farmerId && s.status === 3,
        )
        if (settled) {
          const id = db.debts.length + 1
          db.debts.unshift({
            id,
            farmerId: o.items[0].farmerId,
            farmerName: o.items[0].farmerName,
            orderNo: o.orderNo,
            refundNo: `TK${o.orderNo.slice(-6)}`,
            amountFen: o.farmerIncomeFen,
            status: 0,
            deductSettlementNo: '',
            createTime: new Date().toISOString(),
          })
          pushMessage('fund', '已生成农户欠款挂账', `订单 ${o.orderNo} 已结算后退款，生成挂账待下期抵扣`, '/settlement')
        }
        pushMessage('order', '售后已同意并退款', `订单 ${o.orderNo} 已退款给用户`, '/order')
      } else {
        o.status = 3
        o.afterSaleResult = '驳回'
      }
      o.remark = str(data.remark)
      writeOperationLog(admin, '订单管理', result === 'agree' ? '售后同意' : '售后驳回', o.orderNo, o.orderNo, before, {
        status: o.status,
        remark: o.remark,
      })
      save()
      return ok(o) as MockResult<T>
    }

    /* -------------------------- 农户 -------------------------- */
    case 'GET /farmer/summary': {
      const total = db.farmers.length
      const certified = db.farmers.filter((f) => f.certStatus === 1).length
      const incomeTotal = db.farmers.reduce((s, f) => s + f.incomeFen, 0)
      return ok({
        total,
        villageCount: new Set(db.farmers.map((f) => f.region)).size,
        certified,
        certRate: total ? round2((certified / total) * 100) : 0,
        incomeTotalFen: incomeTotal,
        avgIncomeFen: total ? Math.round(incomeTotal / total) : 0,
        pending: db.farmers.filter((f) => f.certStatus === 0).length,
      }) as MockResult<T>
    }
    case 'GET /farmer/list': {
      const deny = need('farmer:farmer:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.farmers]
      const certStatus = params.certStatus
      if (certStatus !== undefined && certStatus !== '' && certStatus !== null && certStatus !== 'all') {
        list = list.filter((f) => f.certStatus === num(certStatus))
      }
      const keyword = str(params.keyword).trim()
      if (keyword) list = list.filter((f) => f.name.includes(keyword) || f.region.includes(keyword))
      // 列表仅返回脱敏字段（合规硬要求）
      const safe = list.map((f) => ({
        id: f.id,
        name: f.name,
        region: f.region,
        disabilityType: f.disabilityType,
        disabilityLevel: 0,
        disabilityText: f.disabilityType,
        manageType: f.manageType,
        goodsCount: f.goodsCount,
        incomeFen: f.incomeFen,
        certStatus: f.certStatus,
        submitTime: f.submitTime,
        auditTime: f.auditTime,
        auditReason: f.auditReason,
      }))
      return ok(paginate(safe, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))) as MockResult<T>
    }
    case 'GET /farmer/detail': {
      const f = db.farmers.find((x) => x.id === num(params.farmerId))
      if (!f) return fail(40007, '农户不存在') as MockResult<T>
      return ok({
        id: f.id,
        name: f.name,
        region: f.region,
        disabilityType: f.disabilityType,
        disabilityLevel: 0,
        disabilityText: f.disabilityType,
        manageType: f.manageType,
        goodsCount: f.goodsCount,
        incomeFen: f.incomeFen,
        certStatus: f.certStatus,
        submitTime: f.submitTime,
        auditTime: f.auditTime,
        auditReason: f.auditReason,
        phone: f.phone.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2'),
        materialDeleted: f.materialDeleted,
        materialCount: f.materials.length,
        materialTypes: Array.from(new Set(f.materials.map((m) => m.type === 'id_card' ? 'id_card_front' : m.type))),
        qualifications: (f.qualifications ?? []).map((q) => ({ ...q, fileUrlHidden: false })),
        goods: db.goods
          .filter((g) => g.farmerId === f.id)
          .map((g) => ({ id: g.id, name: g.name, priceFen: g.priceFen, stock: g.stock, status: g.status })),
        incomeList: db.orders
          .filter((o) => o.status === 3 && o.items.some((it) => it.farmerId === f.id))
          .slice(0, 8)
          .map((o) => ({
            orderNo: o.orderNo,
            date: dayKey(o.createTime),
            incomeFen: o.items.filter((it) => it.farmerId === f.id).reduce((s, it) => s + it.farmerIncomeFen, 0),
          })),
      }) as MockResult<T>
    }
    case 'GET /farmer/material': {
      const deny = need('farmer:material:view')
      if (deny) return deny as MockResult<T>
      const f = db.farmers.find((x) => x.id === num(params.farmerId))
      if (!f) return fail(40007, '农户不存在') as MockResult<T>
      if (f.materialDeleted || !f.materials.length) {
        return fail(41001, '认证材料已按合规要求（通过/驳回后 24 小时内）删除或匿名化') as MockResult<T>
      }
      const type = str(params.type)
      const material = f.materials.find((x) => x.type === type) ?? f.materials[0]
      writeMaterialLog(admin as AdminRow, f.id, f.name, material.type)
      save()
      return ok({ type: material.type, name: material.name, url: material.url }) as MockResult<T>
    }
    case 'GET /farmer/qualification/material': {
      const deny = need('farmer:material:view')
      if (deny) return deny as MockResult<T>
      const qualificationId = num(params.qualificationId)
      const farmer = db.farmers.find((f) => (f.qualifications ?? []).some((q) => q.qualificationId === qualificationId))
      const qualification = farmer?.qualifications.find((q) => q.qualificationId === qualificationId)
      if (!farmer || !qualification?.fileUrl) return fail(41001, '该资质未上传原图或已归档') as MockResult<T>
      writeMaterialLog(admin as AdminRow, farmer.id, farmer.name, qualification.typeCode || 'food_license')
      save()
      return ok({
        type: qualification.typeCode || 'food_license',
        name: qualification.fileName || '加工食品资质',
        url: qualification.fileUrl,
      }) as MockResult<T>
    }
    case 'POST /farmer/qualification/audit': {
      const deny = need('farmer:farmer:audit')
      if (deny) return deny as MockResult<T>
      const qualificationId = num(data.qualificationId)
      const farmer = db.farmers.find((f) => (f.qualifications ?? []).some((q) => q.qualificationId === qualificationId))
      const qualification = farmer?.qualifications.find((q) => q.qualificationId === qualificationId)
      if (!farmer || !qualification) return fail(40007, '资质存档不存在') as MockResult<T>
      if (qualification.status !== 'pending') return fail(40030, '该资质已审核，请刷新') as MockResult<T>
      const result = num(data.result)
      const reason = str(data.reason).trim()
      if (result !== 1 && result !== 2) return fail(40008, '审核结果只能是 1 通过 / 2 驳回') as MockResult<T>
      if (result === 2 && !reason) return fail(40008, '驳回原因必填') as MockResult<T>
      const before = { status: qualification.status }
      qualification.status = result === 1 ? 'approved' : 'rejected'
      qualification.statusText = result === 1 ? '有效' : '已驳回'
      qualification.updateTime = new Date().toISOString()
      writeOperationLog(
        admin,
        '农户管理',
        result === 1 ? '食品资质审核通过' : '食品资质审核驳回',
        String(qualification.qualificationId),
        `${qualification.fileName || qualification.typeLabel} · 农户 ${farmer.id}`,
        before,
        { status: qualification.status, reason },
      )
      save()
      return ok(qualification) as MockResult<T>
    }
    case 'POST /farmer/audit': {
      const deny = need('farmer:farmer:audit')
      if (deny) return deny as MockResult<T>
      const f = db.farmers.find((x) => x.id === num(data.farmerId))
      if (!f) return fail(40007, '农户不存在') as MockResult<T>
      if (f.certStatus !== 0) return fail(40905, '该农户已审核，请刷新') as MockResult<T>
      const result = num(data.result)
      const reason = str(data.reason).trim()
      if (result === 2 && !reason) return fail(40008, '驳回原因必填') as MockResult<T>
      const before = { certStatus: f.certStatus }
      f.certStatus = result === 1 ? 1 : 2
      f.auditTime = new Date().toISOString()
      f.auditReason = reason
      // 合规演示：认证完成后删除原图（C-1，实际由服务端定时任务 24h 内执行）
      f.materials = []
      f.materialDeleted = true
      writeOperationLog(admin, '农户管理', result === 1 ? '审核通过' : '审核驳回', String(f.id), f.name, before, {
        certStatus: f.certStatus,
        reason,
      })
      pushMessage(
        'cert',
        result === 1 ? '农户认证已通过' : '农户认证已驳回',
        `${f.name} · 已短信通知农户`,
        '/farmer',
      )
      save()
      return ok({ farmerId: f.id, certStatus: f.certStatus }) as MockResult<T>
    }
    case 'GET /farmer/export': {
      const deny = need('farmer:farmer:export')
      if (deny) return deny as MockResult<T>
      writeOperationLog(admin, '农户管理', '导出名单', '', `导出农户 ${db.farmers.length} 条`, {}, {})
      save()
      return ok({
        filename: '农户名单',
        header: ['农户名称', '所在地区', '残疾类型/等级', '在售商品', '累计增收(元)', '认证状态'],
        rows: db.farmers.map((f) => [
          f.name,
          f.region,
          f.disabilityType,
          f.goodsCount,
          (f.incomeFen / 100).toFixed(2),
          f.certStatus === 1 ? '已认证' : f.certStatus === 0 ? '待审核' : '已驳回',
        ]),
      }) as MockResult<T>
    }

    /* -------------------------- 助残专区 -------------------------- */
    case 'GET /charity/summary': {
      const bannerImpressions = db.banners.reduce((s, b) => s + b.impressions, 0)
      const charityGoods = db.goods.filter((g) => g.isCharity || g.isHandmade)
      return ok({
        visitTotal: bannerImpressions,
        visitDelta: 23,
        orderCount: 2340,
        avgAmountFen: 4650,
        goodsCount: charityGoods.length,
        handmadeCount: db.goods.filter((g) => g.isHandmade).length,
      }) as MockResult<T>
    }
    case 'GET /charity/banner/list':
      return ok({
        list: db.banners
          .slice()
          .sort((a, b) => a.sort - b.sort)
          .map((b) => ({ ...b, ctr: b.impressions ? round2((b.clickCount / b.impressions) * 100) : 0 })),
        total: db.banners.length,
        pageNum: 1,
        pageSize: db.banners.length,
      }) as MockResult<T>
    case 'POST /charity/banner/save': {
      const deny = need('charity:banner:save')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const id = num(payload.id, 0)
      if (id) {
        const b = db.banners.find((x) => x.id === id)
        if (!b) return fail(40009, 'Banner 不存在') as MockResult<T>
        const before = { ...b }
        Object.assign(b, {
          title: str(payload.title, b.title),
          image: str(payload.image, b.image),
          position: str(payload.position, b.position),
          linkType: str(payload.linkType, b.linkType),
          linkValue: str(payload.linkValue, b.linkValue),
          sort: num(payload.sort, b.sort),
          startTime: str(payload.startTime),
          endTime: str(payload.endTime),
        })
        writeOperationLog(admin, '助残专区', '编辑 Banner', String(id), b.title, before, b)
        save()
        return ok(b) as MockResult<T>
      }
      const newId = ++db.seq.banner
      const row = {
        id: newId,
        title: str(payload.title, '未命名 Banner'),
        image: str(payload.image) || placeholder('Banner', '#2E6B4A', 750, 300),
        position: str(payload.position, 'home_main'),
        linkType: str(payload.linkType, 'category'),
        linkValue: str(payload.linkValue),
        status: 1 as const,
        impressions: 0,
        clickCount: 0,
        sort: num(payload.sort, 99),
        startTime: str(payload.startTime),
        endTime: str(payload.endTime),
        createTime: new Date().toISOString(),
      }
      db.banners.push(row)
      writeOperationLog(admin, '助残专区', '新增 Banner', String(newId), row.title, {}, row)
      save()
      return ok(row) as MockResult<T>
    }
    case 'POST /charity/banner/status': {
      const deny = need('charity:banner:status')
      if (deny) return deny as MockResult<T>
      const b = db.banners.find((x) => x.id === num(data.bannerId))
      if (!b) return fail(40009, 'Banner 不存在') as MockResult<T>
      const before = { status: b.status }
      b.status = num(data.status) === 1 ? 1 : 0
      writeOperationLog(admin, '助残专区', b.status === 1 ? '启用 Banner' : '下架 Banner', String(b.id), b.title, before, {
        status: b.status,
      })
      save()
      return ok(b) as MockResult<T>
    }
    case 'GET /charity/content/list': {
      let list = [...db.contents]
      const status = params.status
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter((c) => c.status === num(status))
      }
      list.sort((a, b) => b.id - a.id)
      return ok(paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))) as MockResult<T>
    }
    case 'POST /charity/content/save': {
      const deny = need('charity:content:save')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      if (!admin) return fail(40100, '登录已失效') as MockResult<T>
      const id = num(payload.id, 0)
      if (id) {
        const c = db.contents.find((x) => x.id === id)
        if (!c) return fail(40010, '内容不存在') as MockResult<T>
        const before = { ...c }
        Object.assign(c, {
          title: str(payload.title, c.title),
          contentType: str(payload.contentType, c.contentType),
          coverImage: str(payload.coverImage, c.coverImage),
          body: str(payload.body, c.body),
          farmerId: payload.farmerId === null || payload.farmerId === '' ? null : num(payload.farmerId, 0) || null,
          // 编辑后重新进入待审核
          auditStatus: 0,
          status: c.status === 1 ? 1 : 0,
          submitBy: admin.name,
        })
        writeOperationLog(admin, '助残专区', '编辑内容', String(id), c.title, before, c)
        save()
        return ok(c) as MockResult<T>
      }
      const newId = ++db.seq.content
      const row = {
        id: newId,
        title: str(payload.title, '未命名内容'),
        contentType: str(payload.contentType, '农户故事'),
        coverImage: str(payload.coverImage) || placeholder('内容封面', '#D97A2E', 400, 240),
        body: str(payload.body),
        farmerId: payload.farmerId ? num(payload.farmerId) : null,
        readCount: 0,
        status: 0,
        auditStatus: 0,
        auditBy: '',
        auditTime: '',
        publishTime: '',
        submitBy: admin.name,
        createTime: new Date().toISOString(),
      }
      db.contents.unshift(row)
      writeOperationLog(admin, '助残专区', '新增内容', String(newId), row.title, {}, row)
      save()
      return ok(row) as MockResult<T>
    }
    case 'POST /charity/content/audit': {
      const deny = need('charity:content:publish')
      if (deny) return deny as MockResult<T>
      const c = db.contents.find((x) => x.id === num(data.contentId))
      if (!c) return fail(40010, '内容不存在') as MockResult<T>
      if (!admin) return fail(40100, '登录已失效') as MockResult<T>
      // 一级审核：提交人不得自审（主文档 Q9）
      if (c.submitBy === admin.name) {
        return fail(40906, '提交人不得自审，请由其他审核人处理') as MockResult<T>
      }
      const result = num(data.result)
      const reason = str(data.reason).trim()
      if (result === 2 && !reason) return fail(40011, '驳回原因必填') as MockResult<T>
      const before = { auditStatus: c.auditStatus }
      c.auditStatus = result === 1 ? 1 : 2
      c.auditBy = admin.name
      c.auditTime = new Date().toISOString()
      writeOperationLog(admin, '助残专区', result === 1 ? '内容审核通过' : '内容审核驳回', String(c.id), c.title, before, {
        auditStatus: c.auditStatus,
        reason,
      })
      save()
      return ok(c) as MockResult<T>
    }
    case 'POST /charity/content/publish': {
      const deny = need('charity:content:publish')
      if (deny) return deny as MockResult<T>
      const c = db.contents.find((x) => x.id === num(data.contentId))
      if (!c) return fail(40010, '内容不存在') as MockResult<T>
      const target = num(data.status)
      if (target === 1 && c.auditStatus !== 1) {
        return fail(40907, '内容需先通过一级审核才能发布') as MockResult<T>
      }
      const before = { status: c.status }
      c.status = target
      c.publishTime = target === 1 ? new Date().toISOString() : c.publishTime
      writeOperationLog(admin, '助残专区', target === 1 ? '发布内容' : '撤回内容', String(c.id), c.title, before, {
        status: c.status,
      })
      save()
      return ok(c) as MockResult<T>
    }

    /* ---------------- P1 公益项目审核 + 额度勾稽（与 server/routes/admin/charity.js 同语义） ---------------- */

    case 'GET /charity/projects': {
      const deny = need('charity:content:view')
      if (deny) return deny as MockResult<T>
      // 运营端全量视图（includeUnaudited）：待审/驳回行也要出现在列表里
      const list = db.charityProjects
        .slice()
        .sort((a, b) => Number(b.recommended) - Number(a.recommended) || a.sort - b.sort || a.projectId - b.projectId)
        .map(charityProjectView)
      return ok(paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))) as MockResult<T>
    }
    case 'GET /charity/projects/summary': {
      const deny = need('charity:content:view')
      if (deny) return deny as MockResult<T>
      const views = db.charityProjects.map(charityProjectView)
      return ok({
        total: views.length,
        activeCount: db.charityProjects.filter((x) => x.status === 1).length,
        raisedFen: views.reduce((s, x) => s + x.raisedFen, 0),
        supporters: views.reduce((s, x) => s + x.supporters, 0),
      }) as MockResult<T>
    }
    case 'POST /charity/project/save': {
      const deny = need('charity:content:save')
      if (deny) return deny as MockResult<T>
      const title = str(data.title).trim()
      if (!title) return fail(40011, '项目标题必填') as MockResult<T>
      const goalFen = Math.max(0, num(data.goalFen))
      const requested = num(data.projectId ?? data.id)
      const row = requested ? db.charityProjects.find((x) => x.projectId === requested) : undefined
      const before = row ? { ...row } : null
      // 关键内容字段改动才触发重审（与 server AUDIT_KEY_FIELDS 对齐；L4 起含受益农户）
      const keyFields = ['title', 'cover', 'goalFen', 'startTime', 'endTime', 'beneficiaryFarmerIds'] as const
      const touched =
        !before ||
        keyFields.some((k) => String(before![k] ?? '') !== String((data as Record<string, unknown>)[k] ?? ''))
      const canAudit = matchPerm(perms, 'charity:project:audit')
      const auditFields = () => ({
        auditStatus: canAudit ? 1 : 0,
        auditNote: '',
        auditTime: canAudit ? nowText() : '',
        auditAdminName: canAudit ? admin?.name ?? '' : '',
      })
      let saved: CharityProjectRow
      if (!row) {
        saved = {
          projectId: db.charityProjects.reduce((m, x) => Math.max(m, x.projectId), 0) + 1,
          title: title.slice(0, 128),
          subTitle: str(data.subTitle).slice(0, 255),
          cover: str(data.cover),
          intro: str(data.intro).slice(0, 2000),
          goalFen,
          outcomes: Array.isArray(data.outcomes) ? (data.outcomes as CharityProjectRow['outcomes']) : [],
          updates: Array.isArray(data.updates) ? (data.updates as CharityProjectRow['updates']) : [],
          status: num(data.status, 1),
          recommended: !!data.recommended,
          sort: num(data.sort),
          startTime: str(data.startTime),
          endTime: str(data.endTime),
          beneficiaryFarmerIds: benefIdsOf(data.beneficiaryFarmerIds),
          updateTime: nowText(),
          ...(touched ? auditFields() : { auditStatus: 0, auditNote: '', auditTime: '', auditAdminName: '' }),
        }
        db.charityProjects.push(saved)
      } else {
        Object.assign(row, {
          title: title.slice(0, 128),
          subTitle: str(data.subTitle).slice(0, 255),
          cover: str(data.cover),
          intro: str(data.intro).slice(0, 2000),
          goalFen,
          outcomes: Array.isArray(data.outcomes) ? (data.outcomes as CharityProjectRow['outcomes']) : [],
          updates: Array.isArray(data.updates) ? (data.updates as CharityProjectRow['updates']) : [],
          status: num(data.status, 1),
          recommended: !!data.recommended,
          sort: num(data.sort),
          startTime: str(data.startTime),
          endTime: str(data.endTime),
          beneficiaryFarmerIds: benefIdsOf(data.beneficiaryFarmerIds),
          updateTime: nowText(),
        })
        if (touched) Object.assign(row, auditFields())
        saved = row
      }
      if (saved.recommended) {
        db.charityProjects.forEach((x) => {
          if (x.projectId !== saved.projectId) x.recommended = false
        })
      }
      writeOperationLog(admin, '助残专区', before ? '编辑公益项目' : '新增公益项目', String(saved.projectId), saved.title, {}, {
        title: saved.title,
        goalFen: saved.goalFen,
        auditStatus: saved.auditStatus,
      })
      save()
      return ok(charityProjectView(saved)) as MockResult<T>
    }
    case 'POST /charity/project/status': {
      const deny = need('charity:content:save')
      if (deny) return deny as MockResult<T>
      const row = db.charityProjects.find((x) => x.projectId === num(data.projectId))
      if (!row) return fail(40407, '公益项目不存在') as MockResult<T>
      const status = num(data.status)
      if (![0, 1, 2].includes(status)) return fail(40011, '项目状态只能是启用、停用或已完成') as MockResult<T>
      row.status = status
      row.updateTime = nowText()
      writeOperationLog(admin, '助残专区', '修改公益项目状态', String(row.projectId), row.title, {}, { status })
      save()
      return ok(charityProjectView(row)) as MockResult<T>
    }
    case 'POST /charity/project/recommend': {
      const deny = need('charity:content:save')
      if (deny) return deny as MockResult<T>
      const row = db.charityProjects.find((x) => x.projectId === num(data.projectId))
      if (!row) return fail(40407, '公益项目不存在') as MockResult<T>
      if (Number(row.status) !== 1) return fail(40011, '只有启用中的项目可设为推荐') as MockResult<T>
      db.charityProjects.forEach((x) => {
        x.recommended = x.projectId === row.projectId
      })
      row.updateTime = nowText()
      writeOperationLog(admin, '助残专区', '设置推荐公益项目', String(row.projectId), row.title, {}, { recommended: true })
      save()
      return ok(charityProjectView(row)) as MockResult<T>
    }
    case 'POST /charity/project/audit': {
      const deny = need('charity:project:audit')
      if (deny) return deny as MockResult<T>
      const row = db.charityProjects.find((x) => x.projectId === num(data.projectId))
      if (!row) return fail(40407, '公益项目不存在') as MockResult<T>
      const action = str(data.action)
      if (action !== 'approve' && action !== 'reject') {
        return fail(40011, '审核动作只能是 approve（通过）/ reject（驳回）') as MockResult<T>
      }
      const note = str(data.note).trim().slice(0, 200)
      if (action === 'reject' && !note) return fail(40011, '驳回必须填写原因') as MockResult<T>
      const before = { auditStatus: row.auditStatus }
      row.auditStatus = action === 'approve' ? 1 : 2
      row.auditNote = note
      row.auditTime = nowText()
      row.auditAdminName = admin?.name ?? ''
      writeOperationLog(admin, '助残专区', action === 'approve' ? '公益项目审核通过' : '公益项目审核驳回',
        String(row.projectId), row.title, before, { auditStatus: row.auditStatus, note })
      save()
      return ok(charityProjectView(row)) as MockResult<T>
    }
    /* ---- L4（2026-12-15）：爱心捐赠协议签署留档（只读） ---- */
    case 'GET /agreement/donations': {
      const deny = need('agreement:view')
      if (deny) return deny as MockResult<T>
      const q = (data ?? {}) as Record<string, unknown>
      const rows = (db.donationAgreementConsents || [])
        .filter((r) => {
          const uid = str(q.userId)
          if (uid && Number(r.userId) !== Number(uid)) return false
          if (Number(q.onlyRevoked) === 1 && Number(r.revoked) !== 1) return false
          return true
        })
        .slice()
        .sort((a, b) => Number(b.createTime) - Number(a.createTime))
      const list = rows.map((r) => ({
        id: Number(r.id),
        userId: Number(r.userId),
        nickname: maskNickname(db, Number(r.userId)),
        version: str(r.version),
        scene: str(r.scene),
        ip: str(r.ip),
        ua: str(r.ua),
        revoked: Number(r.revoked) === 1,
        revokeTime: Number(r.revokeTime ?? 0),
        createTime: Number(r.createTime ?? 0),
        createTimeText: Number(r.createTime) ? nowText() : '',
        revokeTimeText: Number(r.revokeTime) ? nowText() : '',
        isCurrent: str(r.version) === DONATION_AGREEMENT_VERSION,
      }))
      return ok({
        list,
        total: list.length,
        pageNum: num(q.pageNum, 1),
        pageSize: num(q.pageSize, 20),
        version: DONATION_AGREEMENT_VERSION,
        title: '爱心捐赠协议',
      }) as MockResult<T>
    }
    case 'GET /agreement/donations/summary': {
      const deny = need('agreement:view')
      if (deny) return deny as MockResult<T>
      const rows = db.donationAgreementConsents || []
      const users = new Set(rows.map((r) => Number(r.userId))).size
      return ok({
        summary: {
          total: rows.length,
          valid: rows.filter((r) => Number(r.revoked) !== 1).length,
          revoked: rows.filter((r) => Number(r.revoked) === 1).length,
          users,
          currentVersion: rows.filter((r) => Number(r.revoked) !== 1 && str(r.version) === DONATION_AGREEMENT_VERSION).length,
          version: DONATION_AGREEMENT_VERSION,
        },
        doc: { version: DONATION_AGREEMENT_VERSION, title: '爱心捐赠协议' },
      }) as MockResult<T>
    }
    case 'GET /charity/projects/reconciliation': {
      const deny = need('charity:content:view')
      if (deny) return deny as MockResult<T>
      const zero = () => ({ count: 0, amountFen: 0, platformFen: 0, merchantFen: 0, welfareLove: 0, giftLove: 0, cashLove: 0 })
      const sums: Record<number, ReturnType<typeof zero>> = {}
      db.donations.forEach((x) => {
        const belongs = donationProjectId(x)
        if (!belongs) return
        const s = sums[belongs] ?? (sums[belongs] = zero())
        s.count += 1
        s.amountFen += num(x.amountFen)
        s.platformFen += num(x.platformFen)
        s.merchantFen += num(x.merchantFen)
        s.welfareLove += num(x.welfareLove)
        s.giftLove += num(x.giftLove)
        s.cashLove += num(x.cashLove)
      })
      const list = db.charityProjects.map((row) => {
        const s = sums[row.projectId] ?? zero()
        const diffFen = s.amountFen - s.platformFen - s.merchantFen
        return {
          projectId: row.projectId,
          title: row.title,
          auditStatus: row.auditStatus,
          status: row.status,
          donationCount: s.count,
          amountFen: s.amountFen,
          platformFen: s.platformFen,
          merchantFen: s.merchantFen,
          welfareLove: s.welfareLove,
          giftLove: s.giftLove,
          cashLove: s.cashLove,
          loveTotal: s.welfareLove + s.giftLove + s.cashLove,
          diffFen,
          balanced: diffFen === 0,
        }
      })
      const total = Object.values(sums).reduce(
        (acc, s) => ({
          count: acc.count + s.count,
          amountFen: acc.amountFen + s.amountFen,
          platformFen: acc.platformFen + s.platformFen,
          merchantFen: acc.merchantFen + s.merchantFen,
          welfareLove: acc.welfareLove + s.welfareLove,
          giftLove: acc.giftLove + s.giftLove,
          cashLove: acc.cashLove + s.cashLove,
        }),
        zero(),
      )
      const totalDiffFen = total.amountFen - total.platformFen - total.merchantFen
      const pool = db.platformLedger.filter((r) => r.bizType === 'charity_pool')
      return ok({
        list,
        total: list.length,
        summary: {
          donationCount: total.count,
          amountFen: total.amountFen,
          platformFen: total.platformFen,
          merchantFen: total.merchantFen,
          loveTotal: total.welfareLove + total.giftLove + total.cashLove,
          diffFen: totalDiffFen,
          balanced: totalDiffFen === 0,
        },
        poolLedger: {
          count: pool.length,
          inFen: pool.filter((r) => r.direction === 1).reduce((s, r) => s + num(r.amountFen), 0),
          outFen: pool.filter((r) => r.direction === -1).reduce((s, r) => s + num(r.amountFen), 0),
          lastTime: pool.reduce((m, r) => (r.createTime > m ? r.createTime : m), ''),
        },
      }) as MockResult<T>
    }

    /* ---------------- P1 风控事件复核（与 server/routes/admin/risk.js 同语义） ---------------- */

    case 'GET /risk/events': {
      const deny = need('fund:risk:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.riskEvents]
      if (params.userId !== undefined && params.userId !== '') list = list.filter((x) => x.userId === num(params.userId))
      const rule = str(params.rule).trim()
      if (rule && rule !== 'all') list = list.filter((x) => x.rule === rule)
      const status = params.status
      if (status !== undefined && status !== '' && status !== null && String(status) !== 'all') {
        list = list.filter((x) => x.status === num(status))
      }
      list.sort((a, b) => b.id - a.id)
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      page.list = page.list.map(riskEventView)
      return ok(page) as MockResult<T>
    }
    case 'POST /risk/event/review': {
      const deny = need('fund:risk:dispose')
      if (deny) return deny as MockResult<T>
      const row = db.riskEvents.find((x) => x.id === num(data.id))
      if (!row) return fail(40408, '风控事件不存在') as MockResult<T>
      const action = str(data.action)
      if (action !== 'confirmed' && action !== 'dismissed') {
        return fail(40002, '复核动作只能是 confirmed（确认违规）/ dismissed（误报放行）') as MockResult<T>
      }
      const next = action === 'confirmed' ? 1 : 2
      if (row.status !== 0) {
        // 与 server 同一条幂等语义：同方向重复复核 = 重试成功；反方向翻案 40908
        if (row.status === next) {
          return ok({ ...riskEventView(row), duplicated: true }) as MockResult<T>
        }
        return fail(40908, '该事件已复核，不能变更复核结论') as MockResult<T>
      }
      const before = { status: row.status }
      row.status = next
      row.reviewNote = str(data.note).trim().slice(0, 200)
      row.reviewAdminId = admin?.id ?? 0
      row.reviewAdminName = admin?.name ?? ''
      row.reviewTime = nowText()
      writeOperationLog(admin, '风控复核', next === 1 ? '自捐拦截确认违规' : '自捐拦截误报放行',
        String(row.id), '用户 #' + row.userId + '，规则 ' + row.rule, before, { status: next, note: row.reviewNote })
      save()
      return ok(riskEventView(row)) as MockResult<T>
    }

    /* -------------------------- 数据统计 -------------------------- */
    case 'GET /stats/overview': {
      const range = str(params.range, '30d')
      const list = db.orders.filter((o) => withinRange(o.createTime, range) && o.status !== 4)
      const amountFen = list.reduce((s, o) => s + o.payAmountFen, 0)
      const count = list.length
      const buyers = new Set(list.map((o) => o.buyerName))
      const repeatBuyers = [...buyers].filter(
        (b) => db.orders.filter((o) => o.buyerName === b && o.status === 3).length > 1,
      ).length
      return ok({
        amountFen,
        orderCount: count,
        avgAmountFen: count ? Math.round(amountFen / count) : 0,
        repurchaseRate: buyers.size ? round2((repeatBuyers / buyers.size) * 100) : 0,
        delta: { amount: 18.2, order: 9.7, avg: 7.8, repurchase: -1.1 },
      }) as MockResult<T>
    }
    case 'GET /stats/trend':
      return ok(trendData(num(params.days, 30))) as MockResult<T>
    case 'GET /stats/order-state': {
      const states = [0, 1, 2, 5]
      return ok(
        states.map((s) => ({
          status: s,
          name: ['待付款', '待发货', '待收货', '售后中'][states.indexOf(s)],
          value: db.orders.filter((o) => o.status === s).length,
        })),
      ) as MockResult<T>
    }
    case 'GET /stats/category-pie':
      return ok(categoryPie()) as MockResult<T>
    case 'GET /stats/farmer-top':
      return ok(farmerTop(num(params.limit, 5))) as MockResult<T>
    case 'GET /stats/drill': {
      const deny = need('stats:stats:drill')
      if (deny) return deny as MockResult<T>
      const dimension = str(params.dimension)
      const value = str(params.value)
      if (dimension === 'category') {
        const cat = CATEGORIES.find((c) => c.name === value)
        return ok({ path: '/goods', query: { categoryKey: cat?.categoryKey ?? '' } }) as MockResult<T>
      }
      if (dimension === 'village') {
        return ok({ path: '/farmer', query: { keyword: value } }) as MockResult<T>
      }
      if (dimension === 'order') {
        return ok({ path: '/order', query: { status: value } }) as MockResult<T>
      }
      return ok({ path: '/order', query: {} }) as MockResult<T>
    }

    /* -------------------------- 结算管理 -------------------------- */
    case 'GET /payment/reconcile': {
      const deny = need('settlement:settlement:view')
      if (deny) return deny as MockResult<T>
      return ok({
        checkedAt: Date.now(),
        balanced: true,
        paymentCount: 0,
        refundCount: db.orders.filter((o) => Boolean(o.refundReason)).length,
        merchantSettlementCount: db.merchantSettlements.length,
        issueCount: 0,
        criticalCount: 0,
        highCount: 0,
        issues: [],
      }) as MockResult<T>
    }
    case 'GET /settlement/list': {
      if (!admin) return fail(40100, '登录已失效') as MockResult<T>
      let list = [...db.merchantSettlements]
      const status = params.status
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter((s) => s.status === num(status))
      }
      const shopId = params.shopId
      if (shopId !== undefined && shopId !== '' && shopId !== null) {
        list = list.filter((s) => s.shopId === num(shopId))
      }
      const keyword = str(params.keyword).trim()
      if (keyword) {
        list = list.filter((s) => s.settlementNo.includes(keyword) ||
          String(s.shopName || '').includes(keyword) || String(s.orderNo || '').includes(keyword))
      }
      list.sort((a, b) => String(b.createTime || '').localeCompare(String(a.createTime || '')))
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      const income = list.filter((s) => (s.sourceType || 'income') === 'income')
      page.summary = {
        pendingCount: income.filter((s) => Number(s.status) < 2).length,
        pendingFen: income.filter((s) => Number(s.status) < 2).reduce((sum, s) => sum + Number(s.actualFen || 0), 0),
        paidCount: income.filter((s) => Number(s.status) >= 2).length,
        paidFen: income.filter((s) => Number(s.status) >= 2).reduce((sum, s) => sum + Number(s.actualFen || 0), 0),
        reversalFen: list.filter((s) => s.sourceType === 'refund_reverse')
          .reduce((sum, s) => sum + Number(s.actualFen || 0), 0),
      }
      page.list = page.list.map((s: any) => {
        const st = Number(s.status || 0)
        const sourceType = s.sourceType || (String(s.settlementNo).startsWith('MSR') ? 'refund_reverse' : 'income')
        return {
          ...s,
          status: st,
          sourceType,
          sourceTypeText: sourceType === 'refund_reverse' ? '退款回冲' : '订单结算',
          statusText: sourceType === 'refund_reverse' && st === 3
            ? '已回冲'
            : (['待确认', '已确认', '已打款', '已结清'][st] || '未知'),
          feeFen: Number(s.platformFeeFen || 0) + Number(s.distFeeFen || 0) + Number(s.agentFeeFen || 0),
          canHandle: st < 3,
          nextStatus: st < 3 ? st + 1 : null,
          nextActionText: st === 0 ? '确认应付' : st === 1 ? '登记打款' : st === 2 ? '结清' : '',
          stateHistory: s.stateHistory ?? [],
        }
      })
      return ok(page) as MockResult<T>
    }
    case 'GET /settlement/detail': {
      const s = db.merchantSettlements.find((x) => x.settlementNo === str(params.settlementNo)) as any
      if (!s) return fail(40012, '商家结算单不存在') as MockResult<T>
      const order = db.orders.find((o) => o.orderNo === s.orderNo)
      return ok({
        ...s,
        statusText: s.sourceType === 'refund_reverse' && s.status === 3
          ? '已回冲'
          : (['待确认', '已确认', '已打款', '已结清'][s.status] || '未知'),
        order: order ? {
          orderNo: order.orderNo,
          status: order.status,
          payAmountFen: order.payAmountFen,
          completeTime: 0,
          items: order.items.map((it) => ({
            goodsName: it.goodsName,
            spec: it.spec,
            qty: it.qty,
            priceFen: it.priceFen,
            farmerId: it.farmerId,
            farmerName: it.farmerName,
          })),
        } : null,
        debts: db.debts.filter((d) => d.deductSettlementNo === s.settlementNo),
      }) as MockResult<T>
    }
    case 'POST /settlement/generate': {
      const deny = need('settlement:settlement:confirm')
      if (deny) return deny as MockResult<T>
      return fail(40011, '旧农户结算生成已停用，请在商家结算主账逐单确认与打款') as MockResult<T>
    }
    case 'POST /settlement/confirm': {
      const deny = need('settlement:settlement:confirm')
      if (deny) return deny as MockResult<T>
      const s = db.merchantSettlements.find((x) => x.settlementNo === str(data.settlementNo))
      if (!s) return fail(40012, '商家结算单不存在') as MockResult<T>
      const target = num(data.status, -1)
      if (target !== Number(s.status) + 1 || target < 1 || target > 3) {
        return fail(40906, '结算状态只能按“确认 → 打款 → 结清”顺序推进') as MockResult<T>
      }
      const voucherUrl = str(data.voucherUrl).trim()
      if (target === 2 && Number(s.actualFen) > 0 && !voucherUrl) {
        return fail(40011, '登记打款时必须上传打款凭证') as MockResult<T>
      }
      const before = { status: s.status, actualFen: s.actualFen }
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      s.status = target
      s.remark = str(data.remark, s.remark)
      if (target === 1) {
        s.confirmOperatorId = admin?.id ?? 0
        s.confirmTime = now
      } else if (target === 2) {
        s.payOperatorId = admin?.id ?? 0
        s.paidTime = now
        s.voucherUrl = voucherUrl
      } else {
        s.settleTime = now
      }
      s.stateHistory = [
        ...(s.stateHistory ?? []),
        {
          status: target,
          time: now,
          operatorId: admin?.id ?? 0,
          operatorName: admin?.name ?? '',
          note: str(data.remark) || ['待确认', '已确认', '已打款', '已结清'][target],
        },
      ]
      writeOperationLog(admin, '结算管理', ['', '确认应付', '登记打款', '结清'][target],
        s.settlementNo, s.shopName, before, { status: s.status, actualFen: s.actualFen })
      save()
      return ok(s) as MockResult<T>
    }
    case 'GET /settlement/legacy/list': {
      const deny = need('settlement:settlement:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.settlements]
      const status = params.status
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter((s) => s.status === num(status))
      }
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))
      return ok({ ...page, readOnly: true, notice: '历史农户结算只读' }) as MockResult<T>
    }
    case 'GET /settlement/legacy/detail': {
      const deny = need('settlement:settlement:view')
      if (deny) return deny as MockResult<T>
      const s = db.settlements.find((x) => x.settlementNo === str(params.settlementNo))
      if (!s) return fail(40012, '历史结算单不存在') as MockResult<T>
      return ok({
        ...s,
        readOnly: true,
        items: db.orders
          .filter((o) => o.status === 3 && o.items.some((it) => it.farmerId === s.farmerId))
          .slice(0, 50)
          .map((o) => ({
            orderNo: o.orderNo,
            date: dayKey(o.createTime),
            incomeFen: o.items.filter((it) => it.farmerId === s.farmerId)
              .reduce((sum, it) => sum + it.farmerIncomeFen, 0),
          })),
      }) as MockResult<T>
    }
    case 'GET /settlement/debt/list': {
      const deny = need('settlement:debt:view')
      if (deny) return deny as MockResult<T>
      return ok(paginate(db.debts, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))) as MockResult<T>
    }
    case 'GET /settlement/export': {
      const deny = need('settlement:settlement:export')
      if (deny) return deny as MockResult<T>
      writeOperationLog(admin, '结算管理', '导出商家结算单', '', `导出 ${db.merchantSettlements.length} 行`, {}, {})
      save()
      return ok({
        filename: '商家结算单',
        header: ['结算单号', '店铺', '订单号', '销售额(元)', '扣费(元)', '抵扣欠款(元)', '应付(元)', '状态'],
        rows: db.merchantSettlements.map((s) => [
          s.settlementNo,
          s.shopName,
          s.orderNo ?? '',
          (s.gmvFen / 100).toFixed(2),
          ((s.platformFeeFen + s.distFeeFen + s.agentFeeFen) / 100).toFixed(2),
          (Number(s.deductDebtFen ?? 0) / 100).toFixed(2),
          (s.actualFen / 100).toFixed(2),
          s.sourceType === 'refund_reverse' && s.status === 3
            ? '已回冲'
            : (['待确认', '已确认', '已打款', '已结清'][s.status] ?? '-'),
        ]),
      }) as MockResult<T>
    }
    case 'GET /settlement/legacy/export': {
      const deny = need('settlement:settlement:export')
      if (deny) return deny as MockResult<T>
      return ok({
        filename: '历史农户结算单',
        header: ['结算单号', '农户', '周期', '订单数', '应结(元)', '抵扣欠款(元)', '实结(元)', '状态'],
        rows: db.settlements.map((s) => [
          s.settlementNo,
          s.farmerName,
          `${dayKey(s.periodStart)} ~ ${dayKey(s.periodEnd)}`,
          s.orderCount,
          (s.incomeFen / 100).toFixed(2),
          (s.deductDebtFen / 100).toFixed(2),
          (s.actualFen / 100).toFixed(2),
          ['待确认', '已确认', '已打款', '已结算'][s.status] ?? '-',
        ]),
      }) as MockResult<T>
    }

    /* -------------------------- 消息中心 -------------------------- */
    case 'GET /message/list': {
      let list = [...db.messages]
      const type = str(params.type)
      if (type && type !== 'all') list = list.filter((m) => m.type === type)
      list.sort((a, b) => +new Date(b.createTime) - +new Date(a.createTime))
      return ok(paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))) as MockResult<T>
    }
    case 'GET /message/unread-count':
      return ok({ count: db.messages.filter((m) => !m.readFlag).length }) as MockResult<T>
    case 'POST /message/read': {
      const ids = (data.ids as number[]) ?? []
      if (ids.length) {
        db.messages.forEach((m) => {
          if (ids.includes(m.id)) m.readFlag = true
        })
      } else {
        db.messages.forEach((m) => (m.readFlag = true))
      }
      save()
      return ok(true) as MockResult<T>
    }

    /* -------------------------- 角色 / 账号 -------------------------- */
    case 'GET /system/permission/tree':
      return ok(PERMISSION_TREE) as MockResult<T>
    case 'GET /system/role/list':
      return ok({ list: db.roles, total: db.roles.length, pageNum: 1, pageSize: db.roles.length }) as MockResult<T>
    case 'POST /system/role/save': {
      const deny = need('system:role:save')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const id = num(payload.id, 0)
      const permissions = (payload.permissions as string[]) ?? []
      if (id) {
        const r = db.roles.find((x) => x.id === id)
        if (!r) return fail(40013, '角色不存在') as MockResult<T>
        if (r.builtin) return fail(40301, '内置角色不可修改') as MockResult<T>
        const before = { ...r }
        Object.assign(r, {
          roleName: str(payload.roleName, r.roleName),
          remark: str(payload.remark, r.remark),
          status: num(payload.status, r.status),
          permissions,
        })
        writeOperationLog(admin, '系统管理', '编辑角色', String(id), r.roleName, before, r)
        save()
        return ok(r) as MockResult<T>
      }
      const newId = ++db.seq.role
      const row = {
        id: newId,
        roleCode: str(payload.roleCode, `ROLE_${newId}`).toUpperCase(),
        roleName: str(payload.roleName, '未命名角色'),
        builtin: false,
        status: 1,
        remark: str(payload.remark),
        permissions,
      }
      db.roles.push(row)
      writeOperationLog(admin, '系统管理', '新增角色', String(newId), row.roleName, {}, row)
      save()
      return ok(row) as MockResult<T>
    }
    case 'POST /system/role/assign': {
      const deny = need('system:role:assign')
      if (deny) return deny as MockResult<T>
      const target = db.admins.find((a) => a.id === num(data.adminId))
      if (!target) return fail(40014, '账号不存在') as MockResult<T>
      const roleCodes = (data.roleCodes as string[]) ?? []
      const before = { roleCodes: target.roleCodes }
      target.roleCodes = roleCodes
      writeOperationLog(admin, '系统管理', '分配角色', String(target.id), target.name, before, { roleCodes })
      save()
      return ok(target) as MockResult<T>
    }
    case 'GET /system/admin/list':
      return ok({
        list: db.admins.map((a) => ({ ...a, password: undefined })),
        total: db.admins.length,
        pageNum: 1,
        pageSize: db.admins.length,
      }) as MockResult<T>
    case 'POST /system/admin/save': {
      const deny = need('system:admin:save')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const id = num(payload.id, 0)
      const roleCodes = (payload.roleCodes as string[]) ?? []
      const isSuper = roleCodes.includes('SUPER_ADMIN')
      const superCount = db.admins.filter((a) => a.roleCodes.includes('SUPER_ADMIN') && a.status === 1).length
      if (isSuper && !id && superCount >= BIZ.SUPER_ADMIN_LIMIT) {
        return fail(40302, `超级管理员账号数已达上限（≤ ${BIZ.SUPER_ADMIN_LIMIT}）`) as MockResult<T>
      }
      if (id) {
        const a = db.admins.find((x) => x.id === id)
        if (!a) return fail(40014, '账号不存在') as MockResult<T>
        const before = { ...a, password: '***' }
        Object.assign(a, {
          name: str(payload.name, a.name),
          orgName: str(payload.orgName, a.orgName),
          status: num(payload.status, a.status),
          roleCodes: roleCodes.length ? roleCodes : a.roleCodes,
        })
        writeOperationLog(admin, '系统管理', '编辑账号', String(id), a.name, before, { ...a, password: '***' })
        save()
        return ok({ ...a, password: undefined }) as MockResult<T>
      }
      const newId = ++db.seq.admin
      const row: AdminRow = {
        id: newId,
        account: str(payload.account, `user${newId}`),
        name: str(payload.name, '未命名账号'),
        password: str(payload.password, '123456'),
        orgName: str(payload.orgName, '乡村振兴项目组'),
        status: 1,
        lastLoginTime: '',
        roleCodes,
      }
      db.admins.push(row)
      writeOperationLog(admin, '系统管理', '新增账号', String(newId), row.name, {}, { ...row, password: '***' })
      save()
      return ok({ ...row, password: undefined }) as MockResult<T>
    }

    /* -------------------------- 审计 -------------------------- */
    case 'GET /audit/operation/list': {
      const deny = need('system:audit:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.operationLogs]
      const module = str(params.module)
      if (module && module !== 'all') list = list.filter((l) => l.module === module)
      const keyword = str(params.keyword).trim()
      if (keyword) {
        list = list.filter(
          (l) => l.adminName.includes(keyword) || l.targetDesc.includes(keyword) || l.action.includes(keyword),
        )
      }
      const range = str(params.timeRange)
      if (range && range !== 'all') list = list.filter((l) => withinRange(l.createTime, range))
      list.sort((a, b) => +new Date(b.createTime) - +new Date(a.createTime))
      return ok(paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))) as MockResult<T>
    }
    case 'GET /audit/material/list': {
      const deny = need('system:material-log:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.materialLogs]
      const keyword = str(params.keyword).trim()
      if (keyword) list = list.filter((l) => l.farmerName.includes(keyword) || l.adminName.includes(keyword))
      list.sort((a, b) => +new Date(b.createTime) - +new Date(a.createTime))
      return ok(paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))) as MockResult<T>
    }

    /* -------------------------- v0.4 D7 店铺管理 -------------------------- */
    case 'GET /shop/list': {
      const deny = need('shop:shop:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.shops]
      const status = params.status
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter((s) => s.status === num(status))
      }
      const shopType = params.shopType
      if (shopType !== undefined && shopType !== '' && shopType !== null && shopType !== 'all') {
        list = list.filter((s) => s.shopType === num(shopType))
      }
      const city = str(params.city).trim().toLowerCase()
      if (city) {
        list = list.filter(
          (s) =>
            s.city.toLowerCase().includes(city) || s.district.toLowerCase().includes(city),
        )
      }
      const keyword = str(params.keyword).trim()
      if (keyword) {
        list = list.filter((s) => s.name.includes(keyword) || s.address.includes(keyword))
      }
      if (num(params.noCoord) === 1) {
        list = list.filter((s) => s.lng === 0 || s.lat === 0)
      }
      // gap = 除「已核验」以外全部；其余按 state 精确匹配（与真后端同口径）
      const licenseState = str(params.licenseState).trim()
      if (licenseState) {
        list = list.filter((s) => {
          const sum = licenseSummaryOf(s)
          if (licenseState === 'gap') return sum.state !== 'verified'
          // 临期不是 state，是叠加在核验状态上的提醒标记
          if (licenseState === 'expiring') return sum.expiring
          return sum.state === licenseState
        })
      }
      list.sort((a, b) => b.shopId - a.shopId)
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, 50))
      const all = db.shops
      const license = {
        missing: 0, expired: 0, expiring: 0, pending: 0, rejected: 0,
        merchantSubmitted: 0, exempt: 0, verified: 0,
      }
      all.forEach((s) => {
        const sum = licenseSummaryOf(s)
        if (sum.state === 'verified') license.verified += 1
        else if (sum.state === 'expired') license.expired += 1
        else if (sum.state === 'rejected') license.rejected += 1
        else if (sum.state === 'pending') {
          license.pending += 1
          if (sum.submitAt > 0) license.merchantSubmitted += 1
        } else license.missing += 1
        if (sum.exempt) license.exempt += 1
        if (sum.expiring) license.expiring += 1
      })
      const summary = {
        total: all.length,
        open: all.filter((s) => s.status === 1).length,
        pending: all.filter((s) => s.status === 0).length,
        suspended: all.filter((s) => s.status === 3).length,
        noCoord: all.filter((s) => s.lng === 0 || s.lat === 0).length,
        license,
      }
      return ok({ ...page, list: page.list.map((s) => shopListRow(s)), summary }) as MockResult<T>
    }
    case 'GET /shop/detail': {
      const deny = need('shop:shop:view')
      if (deny) return deny as MockResult<T>
      const s = db.shops.find((x) => x.shopId === num(params.shopId))
      if (!s) return fail(40020, '店铺不存在') as MockResult<T>
      const base = shopListRow(s)
      // mock 订单 / 商品未挂 shopId，详情页商品 / 订单列表为空（离线演示可接受）
      return ok({
        ...base,
        logo: s.logo,
        intro: s.intro,
        phone: s.phone,
        province: s.province,
        geoHash: s.geoHash,
        settleCycle: s.settleCycle,
        totalRateBp: totalRateBp(s),
        maxTotalRateBp: 1000,
        // 详情里的 license 是摘要的超集（多主体名称、照片、主体类型下拉）
        license: {
          ...licenseSummaryOf(s),
          licenseName: s.licenseName || '',
          licenseImg: s.licenseImg || '',
          options: Object.keys(LICENSE_TYPE_LABEL).map((k) => ({
            key: k,
            name: LICENSE_TYPE_LABEL[k],
            desc: '',
            needLicense: !!LICENSE_NEED[k],
          })),
        },
        goods: [],
        orders: [],
      }) as MockResult<T>
    }
    case 'POST /shop/save': {
      const deny = need('shop:shop:save')
      if (deny) return deny as MockResult<T>
      if (!admin) return fail(40100, '登录已失效') as MockResult<T>
      const payload = data as Record<string, unknown>
      const shopId = num(payload.shopId, 0)
      const name = str(payload.name).trim()
      if (!name) return fail(40002, '店铺名称必填') as MockResult<T>
      const platformRate = Number(payload.platformRate)
      if (!Number.isFinite(platformRate) || platformRate < 0 || platformRate > 0.5) {
        return fail(40002, '平台费率范围 0 ~ 50%') as MockResult<T>
      }
      const lng = num(payload.lng, 0)
      const lat = num(payload.lat, 0)
      if (totalRateBp({ platformRate }) > 1000) {
        return fail(42301, '费率合计超过封顶 10%') as MockResult<T>
      }
      const now = new Date().toISOString()
      if (shopId) {
        const s = db.shops.find((x) => x.shopId === shopId)
        if (!s) return fail(40020, '店铺不存在') as MockResult<T>
        const before = { ...s }
        Object.assign(s, {
          name,
          shopType: num(payload.shopType, s.shopType),
          ownerUserId: num(payload.ownerUserId, 0),
          logo: str(payload.logo),
          intro: str(payload.intro),
          phone: str(payload.phone),
          province: str(payload.province, s.province),
          city: str(payload.city, s.city),
          district: str(payload.district, s.district),
          address: str(payload.address, s.address),
          lng,
          lat,
          geoHash: lng !== 0 && lat !== 0 ? `mock_${lng.toFixed(3)}_${lat.toFixed(3)}` : '',
          deliveryEnabled: num(payload.deliveryEnabled, 1) ? 1 : 0,
          deliveryFeeFen: Math.max(0, num(payload.deliveryFeeFen, 300)),
          freeDeliveryFen: Math.max(0, num(payload.freeDeliveryFen, 0)),
          minOrderFen: Math.max(0, num(payload.minOrderFen, 0)),
          businessHours: str(payload.businessHours, '08:00-22:00'),
          avgPrepareMin: Math.min(180, Math.max(0, num(payload.avgPrepareMin, 20))),
          agentId: 0,
          platformRate,
          settleCycle: str(payload.settleCycle, 'T+1'),
        })
        /*
         * 主体证照：只有显式传了 entityType 才改（不传 = 本次不改），
         * 改动任一证照字段就清零核验时间 —— 与 server 端 save 同口径。
         */
        if (payload.entityType !== undefined) {
          const next = {
            entityType: str(payload.entityType),
            licenseNo: str(payload.licenseNo).toUpperCase(),
            licenseName: str(payload.licenseName),
            licenseImg: str(payload.licenseImg),
            licenseExpire: str(payload.licenseExpire),
          }
          const keys = ['entityType', 'licenseNo', 'licenseName', 'licenseImg', 'licenseExpire'] as const
          const changed = keys.some((k) => String(s[k] ?? '') !== String(next[k] ?? ''))
          Object.assign(s, next)
          if (changed) {
            s.licenseVerifiedAt = 0
            // 运营重录 = 撤回上次驳回结论，否则商家端还挂着旧的「未通过」理由
            s.licenseRejectReason = ''
          }
        }
        writeOperationLog(admin, '店铺管理', '编辑店铺', String(shopId), s.name, before, {
          name: s.name,
          platformRate: s.platformRate,
        })
        save()
        return ok(shopListRow(s)) as MockResult<T>
      }
      const newId = ++db.seq.shop
      const row: ShopRow = {
        shopId: newId,
        name,
        shopType: num(payload.shopType, 1),
        ownerUserId: num(payload.ownerUserId, 0),
        logo: str(payload.logo),
        intro: str(payload.intro),
        phone: str(payload.phone),
        province: str(payload.province, '湖南'),
        city: str(payload.city, '长沙'),
        district: str(payload.district),
        address: str(payload.address),
        lng,
        lat,
        geoHash: lng !== 0 && lat !== 0 ? `mock_${lng.toFixed(3)}_${lat.toFixed(3)}` : '',
        businessHours: str(payload.businessHours, '08:00-22:00'),
        avgPrepareMin: Math.min(180, Math.max(0, num(payload.avgPrepareMin, 20))),
        deliveryEnabled: num(payload.deliveryEnabled, 1) ? 1 : 0,
        deliveryFeeFen: Math.max(0, num(payload.deliveryFeeFen, 300)),
        freeDeliveryFen: Math.max(0, num(payload.freeDeliveryFen, 0)),
        minOrderFen: Math.max(0, num(payload.minOrderFen, 0)),
        platformRate,
        agentId: 0,
        settleCycle: str(payload.settleCycle, 'T+1'),
        score: 5,
        soldCount: 0,
        status: 0,
        auditTime: '',
        auditReason: '',
        createTime: now,
        // 主体证照：新建可留空（分步录入），但审核时会被门禁拦
        entityType: str(payload.entityType),
        licenseNo: str(payload.licenseNo).toUpperCase(),
        licenseName: str(payload.licenseName),
        licenseImg: str(payload.licenseImg),
        licenseExpire: str(payload.licenseExpire),
        licenseVerifiedAt: 0,
        licenseSubmitAt: 0,
        licenseRejectReason: '',
      }
      db.shops.push(row)
      writeOperationLog(admin, '店铺管理', '新建店铺', String(newId), row.name, {}, {
        name: row.name,
        shopType: row.shopType,
        city: row.city,
      })
      pushMessage('order', '新店铺待审核', `店铺「${row.name}」已提交，待审核后开业`, '/shop?status=0')
      save()
      return ok(shopListRow(row)) as MockResult<T>
    }
    case 'POST /shop/verify-license': {
      const deny = need('shop:shop:audit')
      if (deny) return deny as MockResult<T>
      if (!admin) return fail(40100, '登录已失效') as MockResult<T>
      const s = db.shops.find((x) => x.shopId === num(data.shopId))
      if (!s) return fail(40020, '店铺不存在') as MockResult<T>

      // 与 server 端一致：action=pass（默认）/ reject（必须给理由，不校验四要素）
      const action = str(data.action, 'pass').trim()
      if (action === 'reject') {
        const reason = str(data.reason).trim()
        if (!reason) return fail(40002, '请填写驳回原因，商家需要知道改哪里') as MockResult<T>
        if (reason.length > 200) return fail(40002, '驳回原因不超过 200 字') as MockResult<T>
        const beforeReject = {
          licenseVerifiedAt: Number(s.licenseVerifiedAt ?? 0),
          licenseRejectReason: s.licenseRejectReason || '',
        }
        s.licenseVerifiedAt = 0
        s.licenseRejectReason = reason
        writeOperationLog(admin, '店铺管理', '驳见证照', String(s.shopId), s.name, beforeReject, {
          entityType: s.entityType || '',
          licenseRejectReason: reason,
        })
        save()
        return ok(licenseSummaryOf(s)) as MockResult<T>
      }
      if (action !== 'pass') {
        return fail(40002, 'action 只能是 pass 或 reject') as MockResult<T>
      }

      const elig = licenseSummaryOf(s)
      if (!elig.eligible) {
        return fail(40030, '证照未就绪，不能确认核验：' + elig.reason) as MockResult<T>
      }
      const before = { licenseVerifiedAt: Number(s.licenseVerifiedAt ?? 0) }
      s.licenseVerifiedAt = Date.now()
      // 通过即清掉驳回记录，否则商家端还挂着上一次的「未通过」理由
      s.licenseRejectReason = ''
      writeOperationLog(admin, '店铺管理', '核验证照', String(s.shopId), s.name, before, {
        entityType: s.entityType || '',
        licenseExpire: s.licenseExpire || '',
        licenseVerifiedAt: s.licenseVerifiedAt,
      })
      save()
      return ok(licenseSummaryOf(s)) as MockResult<T>
    }
    case 'POST /shop/audit': {
      const deny = need('shop:shop:audit')
      if (deny) return deny as MockResult<T>
      if (!admin) return fail(40100, '登录已失效') as MockResult<T>
      const shopId = num(data.shopId)
      const result = num(data.result) as 1 | 2
      if (result !== 1 && result !== 2) {
        return fail(40002, '审核结果无效（1 通过 / 2 驳回）') as MockResult<T>
      }
      const reason = str(data.reason).trim()
      if (result === 2 && !reason) return fail(40008, '驳回原因必填') as MockResult<T>
      const s = db.shops.find((x) => x.shopId === shopId)
      if (!s) return fail(40020, '店铺不存在') as MockResult<T>
      if (s.status !== 0) return fail(40920, '该店铺已审核，请刷新后重试') as MockResult<T>
      /*
       * 证照门禁（《电商法》第二十七条）：通过审核前必须完成主体核验登记。
       * 驳回不校验 —— 缺材料的店正是该被驳回的对象。
       */
      if (result === 1) {
        const elig = licenseSummaryOf(s)
        if (!elig.eligible) {
          return fail(40030, '证照未就绪，不能通过审核：' + elig.reason) as MockResult<T>
        }
      }
      const before = { status: s.status }
      s.status = result === 1 ? 1 : 2
      if (result === 1) {
        s.licenseVerifiedAt = Date.now()
        s.licenseRejectReason = ''
      }
      s.auditTime = new Date().toISOString()
      s.auditReason = result === 2 ? reason : ''
      writeOperationLog(
        admin,
        '店铺管理',
        result === 1 ? '店铺审核通过' : '店铺审核驳回',
        String(s.shopId),
        s.name,
        before,
        { status: s.status, reason },
      )
      pushMessage(
        'order',
        result === 1 ? '店铺已审核通过' : '店铺审核未通过',
        `店铺「${s.name}」${result === 1 ? '已通过审核，可以营业' : '未通过审核：' + reason}`,
        '/shop',
      )
      save()
      return ok(shopListRow(s)) as MockResult<T>
    }
    case 'POST /shop/status': {
      const deny = need('shop:shop:status')
      if (deny) return deny as MockResult<T>
      if (!admin) return fail(40100, '登录已失效') as MockResult<T>
      const shopId = num(data.shopId)
      const target = num(data.status) as 1 | 3
      if (target !== 1 && target !== 3) {
        return fail(40002, '目标状态无效（1 营业 / 3 停业）') as MockResult<T>
      }
      const s = db.shops.find((x) => x.shopId === shopId)
      if (!s) return fail(40020, '店铺不存在') as MockResult<T>
      if (s.status === 0 || s.status === 2) {
        return fail(40921, '待审核 / 已驳回店铺不能直接启停，请先走审核流程') as MockResult<T>
      }
      if (s.status === target) return fail(40922, '店铺当前已是该状态') as MockResult<T>
      /*
       * 复业门禁（与后端一致）：审核通过后停业、执照到期的店，
       * 不能靠「复业」绕开证照核验直接恢复营业。
       */
      if (target === 1) {
        const el = licenseSummaryOf(s)
        if (!el.eligible) {
          return fail(
            40030,
            `证照未通过核验，不能复业：${el.reason || '该店还没有登记主体证照'}`,
          ) as MockResult<T>
        }
      }
      const before = { status: s.status }
      s.status = target
      writeOperationLog(
        admin,
        '店铺管理',
        target === 1 ? '店铺复业' : '店铺停业',
        String(s.shopId),
        s.name,
        before,
        { status: s.status },
      )
      if (target === 3) {
        pushMessage(
          'order',
          '店铺已停业',
          `店铺「${s.name}」已停业，C 端不再展示，已成立的订单按原履约流程完成`,
          '/shop',
        )
      }
      save()
      return ok(shopListRow(s)) as MockResult<T>
    }
    case 'POST /shop/refresh-geo': {
      const deny = need('shop:shop:save')
      if (deny) return deny as MockResult<T>
      if (!admin) return fail(40100, '登录已失效') as MockResult<T>
      let refreshed = 0
      const ids: number[] = []
      db.shops.forEach((s) => {
        if (s.lng === 0 || s.lat === 0) return
        const newHash = `mock_${s.lng.toFixed(3)}_${s.lat.toFixed(3)}`
        if (newHash !== s.geoHash) {
          s.geoHash = newHash
          refreshed += 1
          ids.push(s.shopId)
        }
      })
      if (refreshed > 0) {
        writeOperationLog(admin, '店铺管理', '批量刷新坐标', `${ids.length} 家`, ids.join(','), {}, {
          refreshed,
        })
        save()
      }
      return ok({ refreshed, total: db.shops.length }) as MockResult<T>
    }

    /* -------------------------- 资金三层对账 -------------------------- */
    case 'GET /fund-audit/summary':
    case 'GET /dashboard/fund-alerts': {
      const deny = need('finance:ledger:view')
      if (deny) {
        // 首页横幅：无资金权限时静默隐藏，不报错
        if (url.includes('/dashboard/fund-alerts')) return ok({ visible: false, ok: true }) as MockResult<T>
        return deny as MockResult<T>
      }
      const ledgerSummary = buildLedgerSummary(db.platformLedger, [])
      const issues: Array<Record<string, unknown>> = []
      if (ledgerSummary.outflowExceedsInflow) {
        issues.push({
          code: 'outflow_exceeds_inflow', layer: 'ledger', layerText: '第三层 · 总账复核',
          severity: 'critical', orderNo: '',
          message: `资金流出 ¥${(ledgerSummary.totalOutFen / 100).toFixed(2)} > 资金流入 ¥${(ledgerSummary.totalInFen / 100).toFixed(2)}`,
        })
      }
      if (!ledgerSummary.balanced) {
        issues.push({
          code: 'ledger_chain_broken', layer: 'ledger', layerText: '第三层 · 总账复核',
          severity: 'critical', orderNo: '', message: ledgerSummary.balanceCheckText,
        })
      }
      db.settlementSnapshots.forEach((s) => {
        if (Number(s.status) === 0) return
        const diff = Number(s.amountFen || 0) -
          (Number(s.supplierFen || 0) + Number(s.platformFen || 0) + Number(s.promoterFen || 0))
        if (diff !== 0) {
          issues.push({
            code: 'split_sum_mismatch', layer: 'refund', layerText: '第二层 · 退款与结算',
            severity: 'critical', orderNo: s.orderNo, balanceDiffFen: diff,
            message: `分账差额核查不平：实付 ¥${(Number(s.amountFen || 0) / 100).toFixed(2)} − 各项分账合计差额 ¥${(diff / 100).toFixed(2)}`,
          })
        }
      })
      const layerOf = (key: string, name: string) => {
        const list = issues.filter((i) => i.layer === key)
        return {
          key, name, count: list.length,
          criticalCount: list.filter((i) => i.severity === 'critical').length,
          highCount: list.filter((i) => i.severity === 'high').length,
          issues: list,
        }
      }
      const now = new Date()
      const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
      const checkedAtText = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
      return ok({
        visible: true,
        checkedAt: now.getTime(),
        checkedAtText,
        ok: issues.length === 0,
        severity: issues.some((i) => i.severity === 'critical') ? 'critical' : (issues.length ? 'high' : 'ok'),
        issueCount: issues.length,
        criticalCount: issues.filter((i) => i.severity === 'critical').length,
        highCount: issues.filter((i) => i.severity === 'high').length,
        layers: {
          payment: layerOf('payment', '第一层 · 支付与订单'),
          refund: layerOf('refund', '第二层 · 退款与结算'),
          ledger: layerOf('ledger', '第三层 · 总账复核'),
        },
        issues,
        balance: {
          ledgerBalanceFen: ledgerSummary.ledgerBalanceFen,
          chainSumFen: ledgerSummary.ledgerBalanceFen,
          chainBalanced: ledgerSummary.balanced,
          totalInFen: ledgerSummary.totalInFen,
          totalOutFen: ledgerSummary.totalOutFen,
          netInFen: ledgerSummary.totalInFen - ledgerSummary.totalOutFen,
          outflowExceedsInflow: ledgerSummary.outflowExceedsInflow,
          orderInFen: ledgerSummary.orderInFen,
          refundOutFen: ledgerSummary.refundOutFen,
          merchantPaidFen: ledgerSummary.merchantPaidFen,
          platformFeeNetFen: ledgerSummary.platformFeeNetFen,
          otherCashOutFen: ledgerSummary.otherCashOutFen,
          otherCashInFen: ledgerSummary.otherCashInFen,
          formulaBalanceFen: ledgerSummary.withdrawableFen,
          cashBalanceFen: ledgerSummary.cashBalanceFen,
          formulaText: ledgerSummary.formulaText,
          live: true,
        },
        watch: { candidateCount: 0 },
      }) as MockResult<T>
    }
    case 'POST /fund-audit/run': {
      const deny = need('finance:ledger:adjust')
      if (deny) return deny as MockResult<T>
      if (!admin || !admin.roleCodes.includes('SUPER_ADMIN')) {
        return fail(40308, '资金对账跑批仅限超级管理员操作') as MockResult<T>
      }
      return ok({
        day: new Date().toISOString().slice(0, 10),
        issueCount: 0, criticalCount: 0, highCount: 0, logged: 1, notified: 0,
      }) as MockResult<T>
    }
    case 'GET /payment/statement': {
      const deny = need('finance:ledger:export')
      if (deny) return deny as MockResult<T>
      const startDate = str(params.startDate).trim()
      const endDate = str(params.endDate).trim()
      const ORDER_TEXT: Record<number, string> = { 0: '待付款', 1: '已支付', 2: '已支付', 3: '已支付', 5: '退款中', 6: '已退款' }
      const rows = db.orders.filter((o) => {
        const t = String(o.createTime || '').slice(0, 10)
        if (startDate && t < startDate) return false
        if (endDate && t > endDate) return false
        return true
      }).map((o) => ({
        orderNo: o.orderNo,
        transactionId: '（演示未接微信）',
        outTradeNo: 'DEMO-' + o.orderNo,
        amountFen: o.payAmountFen,
        payStatusText: ORDER_TEXT[o.status] || '未知',
        provider: '微信支付',
        createTime: o.createTime,
        successTime: o.payTime || '',
      }))
      // 与后端 CSV 列严格一致：前四列是财务对账必含项，后四列便于定位。
      const header = [
        '系统订单号', '微信交易号', '支付金额(元)', '支付状态',
        '商户单号', '支付渠道', '流水创建时间', '支付成功时间',
      ]
      const csv = '﻿' + header.join(',') + '\n' + rows.map((r) => [
        r.orderNo, r.transactionId, (r.amountFen / 100).toFixed(2), r.payStatusText,
        r.outTradeNo, r.provider, r.createTime, r.successTime,
      ].join(',')).join('\n')
      return ok({
        csv,
        filename: 'payment_statement_demo.csv',
        count: rows.length,
        totalAmountFen: rows.reduce((s, r) => s + r.amountFen, 0),
        columns: header,
      }) as MockResult<T>
    }

    /* -------------------------- v0.4 D6/D7 资金台账 -------------------------- */
    case 'GET /finance/ledger': {
      const deny = need('finance:ledger:view')
      if (deny) return deny as MockResult<T>
      let list = db.platformLedger.filter(visibleLedgerRow)
      const bizType = str(params.bizType).trim()
      if (bizType && bizType !== 'all') {
        list = list.filter((r) => r.bizType === bizType)
      }
      const direction = params.direction
      if (direction !== undefined && direction !== '' && direction !== 'all') {
        const d = num(direction)
        list = list.filter((r) => r.direction === d)
      }
      const shopId = num(params.shopId)
      if (shopId) list = list.filter((r) => r.shopId === shopId)
      const orderNo = str(params.orderNo).trim()
      if (orderNo) list = list.filter((r) => r.orderNo.includes(orderNo))
      // 期间筛选
      const startDate = str(params.startDate).trim()
      const endDate = str(params.endDate).trim()
      if (startDate || endDate) {
        list = list.filter((r) => {
          const t = String(r.createTime || '').slice(0, 10)
          if (startDate && t < startDate) return false
          if (endDate && t > endDate) return false
          return true
        })
      }
      list.sort((a, b) => b.id - a.id)
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, 50)) as ReturnType<
        typeof paginate<LedgerRow>
      > & { summary: ReturnType<typeof buildLedgerSummary> }
      // 视图已去掉代理字段；mock 的分页泛型仍按种子 LedgerRow 推导，这里做一次视图转换
      page.list = page.list.map((r) => ledgerView(r) as unknown as LedgerRow)
      page.summary = buildLedgerSummary(db.platformLedger, list)
      return ok(page) as MockResult<T>
    }
    case 'GET /finance/ledger/export': {
      const deny = need('finance:ledger:export')
      if (deny) return deny as MockResult<T>
      let list = db.platformLedger.filter(visibleLedgerRow)
      const bizType = str(params.bizType).trim()
      if (bizType && bizType !== 'all') {
        list = list.filter((r) => r.bizType === bizType)
      }
      const direction = params.direction
      if (direction !== undefined && direction !== '' && direction !== 'all') {
        const d = num(direction)
        list = list.filter((r) => r.direction === d)
      }
      const shopId = num(params.shopId)
      if (shopId) list = list.filter((r) => r.shopId === shopId)
      const orderNo = str(params.orderNo).trim()
      if (orderNo) list = list.filter((r) => r.orderNo.includes(orderNo))
      const startDate = str(params.startDate).trim()
      const endDate = str(params.endDate).trim()
      if (startDate || endDate) {
        list = list.filter((r) => {
          const t = String(r.createTime || '').slice(0, 10)
          if (startDate && t < startDate) return false
          if (endDate && t > endDate) return false
          return true
        })
      }
      list.sort((a, b) => a.id - b.id)
      const header = ['ID', '业务类型', '订单号', '店铺', '方向', '金额(元)', '累计余额(元)', '冲正原分录', '备注', '时间']
      const rows = list.map((r) => {
        const v = ledgerView(r)
        return [
          v.id, v.bizTypeText, v.orderNo, v.shopName || v.shopId,
          v.directionText, (v.amountFen / 100).toFixed(2), (v.balanceFen / 100).toFixed(2),
          v.reverseOf || '', v.remark.replace(/[\r\n,]/g, ' '), v.createTime,
        ].join(',')
      })
      const csv = '\uFEFF' + header.join(',') + '\n' + rows.join('\n')
      const now = new Date()
      const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
      const dateStr = '' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '_' + pad(now.getHours()) + pad(now.getMinutes())
      return ok({ csv, filename: 'platform_ledger_' + dateStr + '.csv', count: list.length }) as MockResult<T>
    }
    case 'POST /finance/ledger/adjust': {
      const deny = need('finance:ledger:adjust')
      if (deny) return deny as MockResult<T>
      if (!admin) return fail(40100, '登录已失效') as MockResult<T>
      // 角色二次校验：仅 SUPER_ADMIN
      if (!admin.roleCodes.includes('SUPER_ADMIN')) {
        return fail(40308, '人工冲正仅限超级管理员操作') as MockResult<T>
      }
      const originalId = num(data.originalId)
      if (!originalId) return fail(40002, 'originalId 必填') as MockResult<T>
      const reason = str(data.reason).trim()
      if (reason.length < 4) return fail(40008, '冲正原因至少 4 个字') as MockResult<T>
      const original = db.platformLedger.find((r) => r.id === originalId)
      if (!original) return fail(40020, '原分录不存在') as MockResult<T>
      const alreadyReversed = db.platformLedger.find((r) => r.reverseOf === originalId && r.bizType === 'adjust')
      if (alreadyReversed) return fail(40930, '该分录已被冲正，不可重复冲正') as MockResult<T>
      const last = db.platformLedger[db.platformLedger.length - 1]
      const lastBalance = last ? last.balanceFen : 0
      const newDirection = original.direction === 1 ? -1 : 1
      const amountFen = original.amountFen
      const newBalance = lastBalance + newDirection * amountFen
      const newId = db.platformLedger.length + 1
      original.adjustedBy = newId
      const now = new Date()
      const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
      const createTime = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds())
      const newRow: LedgerRow = {
        id: newId,
        bizType: 'adjust',
        orderNo: original.orderNo,
        shopId: original.shopId,
        agentId: original.agentId,
        userId: original.userId,
        direction: newDirection,
        amountFen,
        balanceFen: newBalance,
        reverseOf: originalId,
        remark: '人工冲正（原分录 id=' + originalId + '）：' + reason,
        createTime,
      }
      db.platformLedger.push(newRow)
      writeOperationLog(admin, '资金台账', '人工冲正', String(newId), '原分录 #' + originalId, { originalBalance: lastBalance }, { newBalance, direction: newDirection, amountFen, reason })
      pushMessage('order', '台账人工冲正', 'superadmin 已冲正分录 #' + originalId + '，金额 ¥' + (amountFen / 100).toFixed(2) + '，原因：' + reason, '/finance')
      save()
      return ok(ledgerView(newRow)) as MockResult<T>
    }

    /* ---------------- 批次 4 履约（全国快递） ---------------- */
    case 'GET /fulfill/orders': {
      const deny = need('order:fulfill:accept')
      if (deny) return deny as MockResult<T>
      // 只返回社区履约订单（批次 4：全国快递；fulfillType=1 为历史自提单，仅展示不可操作）
      // mock 种子订单统一挂麓山店（shopId=9），这里构造 3 条演示订单
      const now = Date.now()
      const mkFulfill = (orderNo: string, status: number, fulfillType: number, shopId: number, offsetMin: number) => {
        const shop = db.shops.find((s) => s.shopId === shopId)
        const g = db.goods.find((x) => x.id === 1)!
        return {
          orderNo,
          buyerName: '爱心用户 1234',
          goodsText: g.name + ' × 1',
          payAmountFen: g.priceFen,
          status,
          statusText: FULFILL_STATUS[2]?.[status] || ORDER_STATUS[status]?.text || '',
          fulfillType,
          fulfillTypeName: fulfillType === 2 ? '快递配送' : fulfillType === 1 ? '到店自提（历史订单）' : '',
          shopName: shop?.name || '',
          shopId,
          createTime: iso(-offsetMin * 60000),
          payTime: iso(-offsetMin * 60000 + 60000),
          urgeCount: 0,
        }
      }
      let list = [
        mkFulfill('20261013005', 1, 2, 9, 30),
        mkFulfill('20261012006', 2, 2, 9, 22 * 60),
        mkFulfill('20261010007', 3, 2, 9, 3 * 24 * 60),
      ]
      const fulfillType = params.fulfillType
      if (fulfillType !== undefined && fulfillType !== '' && fulfillType !== 'all') {
        list = list.filter((o) => o.fulfillType === num(fulfillType))
      }
      const status = params.status
      if (status !== undefined && status !== '' && status !== 'all') {
        list = list.filter((o) => o.status === num(status))
      }
      const orderNo = str(params.orderNo).trim()
      if (orderNo) list = list.filter((o) => o.orderNo.includes(orderNo))
      list.sort((a, b) => +new Date(b.createTime) - +new Date(a.createTime))
      return ok(paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))) as MockResult<T>
    }
    case 'POST /fulfill/accept': {
      const deny = need('order:fulfill:accept')
      if (deny) return deny as MockResult<T>
      // 接单即发货：expressCompany / expressNo 必填，缺一 40002（与后端 fulfill.js 同口径）
      const orderNo = str(params.orderNo).trim()
      const company = str(params.expressCompany || '').trim()
      const no = str(params.expressNo || '').trim()
      const o = db.orders.find((x) => x.orderNo === orderNo)
      if (!o) return fail(40005, '订单不存在') as MockResult<T>
      if (o.status !== 1) return fail(40901, '订单状态已变更，请刷新') as MockResult<T>
      if (Number(o.fulfillType) !== 2) {
        return fail(40006, '该订单不是快递履约订单（自提已停用，老路径请联系技术清理历史数据）') as MockResult<T>
      }
      if (!company) return fail(40002, '请填写快递公司') as MockResult<T>
      if (!no) return fail(40002, '请填写快递运单号') as MockResult<T>
      if (no.length > 64) return fail(40002, '运单号过长（64 位以内）') as MockResult<T>
      const now = Date.now()
      o.status = 2
      o.shipTime = iso(now)
      o.expressTraces = [
        { time: iso(now), text: '【已发货】' + company.slice(0, 32) + ' ' + no + '，包裹已交快递揽收' },
      ]
      o.expressCompany = company
      o.expressNo = no
      return ok({
        orderNo: o.orderNo,
        status: o.status,
        statusText: FULFILL_STATUS[2]?.[o.status] || '',
        expressCompany: o.expressCompany,
        expressNo: o.expressNo,
        expressTraces: o.expressTraces,
      }) as MockResult<T>
    }
    case 'GET /fulfill/summary': {
      const deny = need('order:fulfill:accept')
      if (deny) return deny as MockResult<T>
      const shops = db.shops.filter((s) => s.status === 1).map((s) => {
        // 演示数据：每个店铺的接单 / 完成统计
        const seed = (s.shopId * 7) % 10
        return {
          shopId: s.shopId,
          shopName: s.name,
          status: s.status,
          deliveryEnabled: s.deliveryEnabled === 1,
          fromTemplate: false,
          templateName: '',
          deliveryFeeFen: s.deliveryFeeFen || 300,
          deliveryFeeText: '¥' + ((s.deliveryFeeFen || 300) / 100).toFixed(2),
          freeDeliveryFen: s.freeDeliveryFen || 0,
          minOrderFen: s.minOrderFen || 0,
          total: seed,
          pendingAccept: seed > 2 ? 2 : seed,
          done: seed,
          doneToday: seed > 3 ? 3 : 1,
          amountFen: seed * 1280,
        }
      })
      return ok({
        deliveryPending: 1,
        pendingAccept: 1,
        todayCount: 2,
        todayAmountFen: 2560,
        deliveryDoneToday: 0,
        shops,
      }) as MockResult<T>
    }

    /* ---------------- v0.4 一级分销佣金（只记账） ---------------- */
    case 'GET /commission/list': {
      const deny = need('fund:commission:view')
      if (deny) return deny as MockResult<T>
      // 一级分销白名单：历史代理佣金（type=2）不进入新台账
      let list = db.commissionRecords.filter((c) => c.commissionType === 1)
      const status = params.status
      if (status !== undefined && status !== '' && status !== 'all') {
        list = list.filter((c) => c.status === num(status))
      }
      const type = params.commissionType
      if (type !== undefined && type !== '' && type !== 'all') {
        list = list.filter((c) => c.commissionType === num(type))
      }
      const orderNo = str(params.orderNo).trim()
      if (orderNo) list = list.filter((c) => c.orderNo.includes(orderNo))
      const toUserId = num(params.toUserId)
      if (toUserId) list = list.filter((c) => c.toUserId === toUserId)
      // 自动解冻：冻结到期 + 状态仍为 FROZEN → 转 WITHDRAWABLE
      const now = Date.now()
      list.forEach((c) => {
        if (c.status === 0 && c.freezeUntil && c.freezeUntil <= now) c.status = 1
      })
      list.sort((a, b) => b.id - a.id)
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      page.list = page.list.map((c: CommissionRecordRow) => commissionView(c))
      page.freedCount = page.list.filter((c: any) => c.status === 1 && c.freezeUntilText && c.freezeUntil).length
      return ok(page) as MockResult<T>
    }
    case 'GET /commission/summary': {
      const deny = need('fund:commission:view')
      if (deny) return deny as MockResult<T>
      const now = Date.now()
      // 自动解冻
      db.commissionRecords.forEach((c) => {
        if (c.status === 0 && c.freezeUntil && c.freezeUntil <= now) c.status = 1
      })
      const dist = db.commissionRecords.filter((c) => c.commissionType === 1)
      const sumBy = (fn: (c: CommissionRecordRow) => boolean) =>
        dist.filter(fn).reduce((s, c) => s + c.amountFen, 0)
      const pendingFen = sumBy((c) => c.status === 0)
      const payableFen = sumBy((c) => c.status === 1)
      const invalidFen = dist.filter((c) => c.status === 3).reduce((s, c) => s + c.amountFen, 0)
      // 按受益人聚合
      const byUser: Record<number, { userId: number; count: number; amountFen: number; frozenFen: number }> = {}
      dist.forEach((c) => {
        if (c.status === 3) return
        const k = c.toUserId
        if (!byUser[k]) byUser[k] = { userId: k, count: 0, amountFen: 0, frozenFen: 0 }
        byUser[k].count += 1
        byUser[k].amountFen += c.amountFen
        if (c.status === 0) byUser[k].frozenFen += c.amountFen
      })
      const top = Object.values(byUser)
        .sort((a, b) => b.amountFen - a.amountFen)
        .slice(0, 10)
        .map((r) => ({
          ...r,
          amountText: (r.amountFen / 100).toFixed(2),
          frozenText: (r.frozenFen / 100).toFixed(2),
          nickname: maskNickname(db, r.userId),
        }))
      const totalFen = payableFen + pendingFen
      // 比例读分账配置层（批次③补 settlementConfigs 种子后自动显示比例值），未配置明示「未配置」
      const cfgL1 = (db as { settlementConfigs?: { level: number; config: { promoterRateBp?: number | null } }[] }).settlementConfigs?.find((c) => c.level === 1)
      const promoBp = cfgL1?.config?.promoterRateBp
      const rateText = typeof promoBp === 'number' ? (promoBp / 100).toFixed(2).replace(/\.?0+$/, '') + '%' : '未配置'
      return ok({
        rateText,
        level: 1,
        freezeDays: 7,
        payableFen,
        payableText: (payableFen / 100).toFixed(2),
        pendingFen,
        pendingText: (pendingFen / 100).toFixed(2),
        invalidFen,
        invalidText: (invalidFen / 100).toFixed(2),
        totalFen,
        totalText: (totalFen / 100).toFixed(2),
        recordCount: db.commissionRecords.length,
        distributorCount: db.distributors.length,
        withdrawEnabled: false,
        notice: '佣金冻结 7 天期满后解冻，按汇率折算为爱心值发放（不发现金）；爱心值可在平台内兑换零钱。',
        top,
        freedCount: 0,
      }) as MockResult<T>
    }

    /* ---------------- v2.0 分账参数配置（与后端 settlementConfig.js 同码） ---------------- */
    case 'GET /settlement-config/list': {
      const deny = need('fund:settlement:view')
      if (deny) return deny as MockResult<T>
      const latest = (level: number, scopeId: string) =>
        db.settlementConfigs
          .filter((c) => c.level === level && c.scopeId === scopeId)
          .sort((a, b) => b.version - a.version)[0] ?? null
      return ok({
        global: latest(1, '0'),
        category: CATEGORIES.map((c) => latest(2, c.categoryKey)).filter(Boolean),
        sku: db.settlementConfigs.filter((c) => c.level === 3),
      }) as MockResult<T>
    }
    case 'GET /settlement-config/goods': {
      const deny = need('fund:settlement:view')
      if (deny) return deny as MockResult<T>
      const goodsId = num(params.goodsId)
      const g = db.goods.find((x) => x.id === goodsId)
      if (!g) return fail(40401, '商品不存在或已删除') as MockResult<T>
      const latest = (level: number, scopeId: string) =>
        db.settlementConfigs
          .filter((c) => c.level === level && c.scopeId === scopeId)
          .sort((a, b) => b.version - a.version)[0] ?? null
      // 字段级回退：L1 全局 → L2 品类 → L3 单品，未设置的取上层，最缺的用默认值兜底
      const SETTLE_DEFAULTS = {
        supplierRateBp: null, platformRateBp: null, promoterRateBp: null,
        commissionPoolRateBp: null, selfShareRateBp: 8000, referrerRateBp: 2000,
        techFeeMode: '', taxRateBp: 0, settleDays: 7, loveRate: 10,
        exchangeEnabled: 1, exchangeMinFen: 100, exchangeMaxFen: 0,
        noReferrerOwner: '',
      }
      const cfg1 = latest(1, '0')
      const cfg2 = latest(2, g.categoryKey)
      const merged: Record<string, unknown> = { ...SETTLE_DEFAULTS }
      const chain: { level: number; scopeId: string; recordId: number; version: number; fields: string[] }[] = []
      for (const cfg of [cfg1, cfg2]) {
        if (!cfg) continue
        const fields: string[] = []
        for (const [k, v] of Object.entries(cfg.config)) {
          if (v !== null && v !== '' && merged[k] !== v) {
            merged[k] = v
            fields.push(k)
          }
        }
        if (fields.length) chain.push({ level: cfg.level, scopeId: cfg.scopeId, recordId: cfg.id, version: cfg.version, fields })
      }
      const configured = ['supplierRateBp', 'platformRateBp', 'promoterRateBp'].every((k) => merged[k] !== null)
      const skus = (g.specs.length ? g.specs : ['默认规格']).map((spec, i) => {
        const skuId = goodsId * 100 + i
        const skuMerged = { ...merged }
        const own = latest(3, String(skuId))
        if (own) {
          const fields: string[] = []
          for (const [k, v] of Object.entries(own.config)) {
            if (v !== null && v !== '' && skuMerged[k] !== v) {
              skuMerged[k] = v
              fields.push(k)
            }
          }
          if (fields.length) chain.push({ level: 3, scopeId: String(skuId), recordId: own.id, version: own.version, fields })
        }
        return {
          skuId,
          spec,
          price: g.priceFen,
          stock: g.stock,
          soldOut: g.stock <= 0,
          effective: {
            sourceLevel: own ? 3 : cfg2 ? 2 : cfg1 ? 1 : 0,
            chain,
            config: skuMerged,
            configured,
          },
          // 覆盖表单只回显自己设置的值，未设置的显示空（继承上层）
          override: own ? own.config : null,
        }
      })
      return ok({
        goodsId,
        name: g.name,
        categoryKey: g.categoryKey,
        soldOut: g.stock <= 0,
        global: cfg1,
        category: cfg2,
        skus,
      }) as MockResult<T>
    }
    case 'POST /settlement-config/save': {
      const deny = need('fund:settlement:edit')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const level = num(payload.level)
      if (![1, 2, 3].includes(level)) return fail(40065, '层级非法') as MockResult<T>
      const scopeId = level === 1 ? '0' : str(payload.scopeId ?? '').trim()
      if (level > 1 && !scopeId) return fail(40065, '未指定 scopeId') as MockResult<T>
      const d = payload as Record<string, unknown>
      const pct = (v: unknown) => (v === null || v === undefined || v === '' ? null : Math.round(Number(v)))
      const three = ['supplierRateBp', 'platformRateBp', 'promoterRateBp'].map((k) => pct(d[k]))
      const filled = three.filter((v) => v !== null).length
      if (filled > 0 && filled < 3) return fail(40062, '三科目比例必须整层填写：要么全空，要么全填') as MockResult<T>
      if (filled === 3 && three.reduce((s: number, v) => s + (v ?? 0), 0) !== 10000) {
        return fail(40061, '三科目合计必须为 100%') as MockResult<T>
      }
      const pool = pct(d.commissionPoolRateBp)
      if (pool !== null && pool > 4000) return fail(40063, '佣金池比例不得超过 40%') as MockResult<T>
      if (filled === 3 && pool !== null && three[2] !== null && pool > (three[2] as number)) {
        return fail(40069, '佣金池比例不得超过推广员科目比例（自购抵扣会扣穿推广员科目）') as MockResult<T>
      }
      const tech = str(d.techFeeMode ?? '')
      if (filled === 3 && !['inside', 'separate'].includes(tech)) {
        return fail(40064, '请选择技术服务费口径') as MockResult<T>
      }
      const selfBp = pct(d.selfShareRateBp)
      const refBp = pct(d.referrerRateBp)
      if (selfBp !== null && refBp !== null && selfBp + refBp !== 10000) {
        return fail(40068, '本人份额 + 推荐奖励比必须合计 100%，当前合计 ' + ((selfBp + refBp) / 100).toFixed(2) + '%') as MockResult<T>
      }
      const noRef = str(d.noReferrerOwner ?? '')
      if (!['', 'platform', 'supplier', 'charity'].includes(noRef)) {
        return fail(40065, '无推荐人归属取值非法') as MockResult<T>
      }
      const sameLayer = db.settlementConfigs.filter((c) => c.level === level && c.scopeId === scopeId)
      const nextVersion = sameLayer.reduce((m, c) => Math.max(m, c.version), 0) + 1
      const rec = {
        id: ++db.seq.settleConfig,
        level: level as 1 | 2 | 3,
        scopeId,
        version: nextVersion,
        config: {
          supplierRateBp: three[0], platformRateBp: three[1], promoterRateBp: three[2],
          commissionPoolRateBp: pool, selfShareRateBp: selfBp, referrerRateBp: refBp,
          techFeeMode: tech, taxRateBp: pct(d.taxRateBp),
          settleDays: d.settleDays === '' || d.settleDays === undefined || d.settleDays === null ? null : num(d.settleDays),
          loveRate: d.loveRate === '' || d.loveRate === undefined || d.loveRate === null ? null : num(d.loveRate),
          exchangeEnabled: d.exchangeEnabled === '' || d.exchangeEnabled === undefined || d.exchangeEnabled === null ? null : num(d.exchangeEnabled),
          exchangeMinFen: null, exchangeMaxFen: null,
          noReferrerOwner: noRef,
        },
        operatorId: 1, operatorName: '超级管理员', createTime: new Date().toISOString().replace('T', ' ').slice(0, 19),
      }
      // 保存 = 追加新版本，绝不覆盖（否则历史/回滚测不出来）
      db.settlementConfigs.push(rec)
      return ok(rec) as MockResult<T>
    }
    case 'GET /settlement-config/history': {
      const deny = need('fund:settlement:view')
      if (deny) return deny as MockResult<T>
      const level = num(params.level)
      const scopeId = level === 1 ? '0' : str(params.scopeId ?? '').trim()
      const items = db.settlementConfigs
        .filter((c) => c.level === level && c.scopeId === scopeId)
        .sort((a, b) => b.version - a.version)
        .map((c, i, arr) => ({ ...c, beforeConfig: i + 1 < arr.length ? arr[i + 1].config : {} }))
      return ok({ items }) as MockResult<T>
    }
    case 'POST /settlement-config/rollback': {
      const deny = need('fund:settlement:edit')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const target = db.settlementConfigs.find((c) => c.id === num(payload.id))
      if (!target) return fail(40066, '配置版本不存在') as MockResult<T>
      // 回滚 = 把目标版本的配置写成一 条新版本（不改历史记录）
      const nextVersion = db.settlementConfigs
        .filter((c) => c.level === target.level && c.scopeId === target.scopeId)
        .reduce((m, c) => Math.max(m, c.version), 0) + 1
      const rec = {
        ...target,
        id: ++db.seq.settleConfig,
        version: nextVersion,
        operatorId: 1, operatorName: '超级管理员', createTime: new Date().toISOString().replace('T', ' ').slice(0, 19),
      }
      db.settlementConfigs.push(rec)
      return ok(rec) as MockResult<T>
    }
    case 'POST /settlement-config/trial': {
      const deny = need('fund:settlement:view')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const amountFen = Math.max(0, num(payload.amountFen) || 0)
      const goodsId = num(payload.goodsId)
      let categoryKey = str(payload.categoryKey ?? '')
      let skuId = num(payload.skuId) || 0
      if (goodsId) {
        const g = db.goods.find((x) => x.id === goodsId)
        if (g) {
          categoryKey = g.categoryKey
          if (!skuId) skuId = goodsId * 100
        }
      }
      const SETTLE_DEFAULTS = {
        supplierRateBp: null, platformRateBp: null, promoterRateBp: null,
        commissionPoolRateBp: null, selfShareRateBp: 8000, referrerRateBp: 2000,
        techFeeMode: '', taxRateBp: 0, settleDays: 7, loveRate: 10,
        exchangeEnabled: 1, exchangeMinFen: 100, exchangeMaxFen: 0,
        noReferrerOwner: '',
      }
      const chain: { level: number; scopeId: string; recordId: number; version: number; fields: string[] }[] = []
      const merged: Record<string, unknown> = { ...SETTLE_DEFAULTS }
      const latest = (level: number, scopeId: string) =>
        db.settlementConfigs
          .filter((c) => c.level === level && c.scopeId === scopeId)
          .sort((a, b) => b.version - a.version)[0] ?? null
      for (const cfg of [latest(1, '0'), categoryKey ? latest(2, categoryKey) : null, skuId ? latest(3, String(skuId)) : null]) {
        if (!cfg) continue
        const fields: string[] = []
        for (const [k, v] of Object.entries(cfg.config)) {
          if (v !== null && v !== '' && merged[k] !== v) {
            merged[k] = v
            fields.push(k)
          }
        }
        if (fields.length) chain.push({ level: cfg.level, scopeId: cfg.scopeId, recordId: cfg.id, version: cfg.version, fields })
      }
      const part = (bp: unknown) => (typeof bp === 'number' ? Math.round(amountFen * bp / 10000) : null)
      const side = () => ({
        sourceLevel: chain.length ? chain[chain.length - 1].level : 0,
        amountFen,
        supplierFen: part(merged.supplierRateBp),
        platformFen: part(merged.platformRateBp),
        promoterFen: part(merged.promoterRateBp),
        poolFen: part(merged.commissionPoolRateBp),
        settleDays: merged.settleDays as number,
        loveRate: merged.loveRate as number,
        exchangeEnabled: merged.exchangeEnabled as number,
        techFeeMode: merged.techFeeMode as string,
        selfShareRateBp: merged.selfShareRateBp as number,
        referrerRateBp: merged.referrerRateBp as number,
      })
      const before = side()
      const draft = (payload.draft ?? {}) as Record<string, unknown>
      for (const [k, v] of Object.entries(draft)) {
        if (v !== null && v !== undefined && v !== '') merged[k] = v
      }
      // trial 的 draft 只用于预览：after 必须按合并后重算，不能把 before 原样复制
      const after = side()
      return ok({ sourceLevel: before.sourceLevel, chain, before, after }) as MockResult<T>
    }

    /* ---------------- v2.0 结算对账 / 爱心值台账 / 兑换单 ---------------- */
    case 'GET /settlement-snapshot/list': {
      const deny = need('fund:settlement:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.settlementSnapshots]
      const status = params.status
      if (status !== undefined && status !== '' && status !== 'all') {
        list = list.filter((s) => s.status === num(status))
      }
      list.sort((a, b) => b.orderNo.localeCompare(a.orderNo))
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      page.list = page.list.map(snapshotView)
      return ok(page) as MockResult<T>
    }
    case 'GET /settlement-snapshot/detail': {
      const deny = need('fund:settlement:view')
      if (deny) return deny as MockResult<T>
      const snap = db.settlementSnapshots.find((s) => s.orderNo === str(params.orderNo).trim())
      if (!snap) return fail(40067, '该订单暂无结算快照') as MockResult<T>
      return ok(snapshotView(snap)) as MockResult<T>
    }
    case 'GET /merchant-settlement/list': {
      const deny = need('fund:settlement:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.merchantSettlements]
      const keyword = str(params.keyword ?? '').trim()
      if (keyword) list = list.filter((s) => s.settlementNo.includes(keyword) || s.remark.includes(keyword))
      list.sort((a, b) => b.createTime.localeCompare(a.createTime))
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any & { totalActualFen?: number }
      // totalActualFen 是「当前筛选条件下」的应收合计（不是只算当前页）
      page.totalActualFen = list.reduce((s, r) => s + r.actualFen, 0)
      page.list = page.list.map((r: any) => ({ ...r, actualText: (r.actualFen / 100).toFixed(2) }))
      return ok(page) as MockResult<T>
    }
    case 'GET /love/accounts': {
      const deny = need('fund:love:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.loveAccounts]
      const keyword = str(params.keyword ?? '').trim()
      if (keyword) list = list.filter((a) => String(a.userId).includes(keyword))
      return ok(paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE))) as MockResult<T>
    }
    case 'GET /love/transactions': {
      const deny = need('fund:love:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.loveTxs]
      if (params.userId !== undefined && params.userId !== '') list = list.filter((t) => t.userId === num(params.userId))
      const type = params.type
      if (type !== undefined && type !== '' && type !== 'all') list = list.filter((t) => t.type === type)
      list.sort((a, b) => b.id - a.id)
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      page.list = page.list.map((t: any) => ({
        ...t,
        typeText: LOVE_TX_TYPE_TEXT[t.type] ?? t.type,
        directionText: t.direction === 1 ? '收入' : '支出',
        baseText: (t.baseFen / 100).toFixed(2),
      }))
      return ok(page) as MockResult<T>
    }
    case 'GET /love/check': {
      const deny = need('fund:love:view')
      if (deny) return deny as MockResult<T>
      const flow = (userId: number) => {
        const ins = db.loveTxs.filter((t) => t.userId === userId && t.direction === 1).reduce((s, t) => s + t.amount, 0)
        const outs = db.loveTxs.filter((t) => t.userId === userId && t.direction === -1).reduce((s, t) => s + t.amount, 0)
        return { flowIn: ins, flowOut: outs }
      }
      const mismatch = db.loveAccounts
        .filter((a) => {
          const f = flow(a.userId)
          return a.balance !== f.flowIn - f.flowOut
        })
        .map((a) => {
          const f = flow(a.userId)
          return { userId: a.userId, balance: a.balance, totalIn: a.totalIn, totalOut: a.totalOut, flowIn: f.flowIn, flowOut: f.flowOut, reason: '余额 ≠ 累计发放 − 累计消耗' }
        })
      return ok({
        accounts: db.loveAccounts.length,
        transactions: db.loveTxs.length,
        totalBalance: db.loveAccounts.reduce((s, a) => s + a.balance, 0),
        totalIn: db.loveAccounts.reduce((s, a) => s + a.totalIn, 0),
        totalOut: db.loveAccounts.reduce((s, a) => s + a.totalOut, 0),
        balanced: mismatch.length === 0,
        mismatch,
      }) as MockResult<T>
    }
    case 'POST /love/grant': {
      const deny = need('fund:love:grant')
      if (deny) return deny as MockResult<T>
      if (!admin || !admin.roleCodes.includes('SUPER_ADMIN')) {
        return fail(40308, '发放爱心值仅限超级管理员操作') as MockResult<T>
      }
      const userId = num(data.userId)
      const amount = Math.round(num(data.amount))
      const reason = str(data.reason).trim()
      if (!userId) return fail(40008, '请填写用户 ID') as MockResult<T>
      if (!(amount > 0)) return fail(40008, '发放数量必须是正整数') as MockResult<T>
      if (amount > 100000) return fail(40008, '单次最多发放 100000 爱心值') as MockResult<T>
      if (!reason) return fail(40008, '请填写发放原因') as MockResult<T>
      let acc = db.loveAccounts.find((a) => a.userId === userId)
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      if (!acc) {
        acc = {
          userId, balance: 0, giftBalance: 0, exchangeableBalance: 0,
          totalIn: 0, totalOut: 0, createTime: now, updateTime: now,
        }
        db.loveAccounts.push(acc)
      }
      // 幂等键：同一次发放的重试命中原流水，直接返回，不再入账
      const requestNo = str(data.requestNo ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48)
      const refNo = requestNo ? 'ADJ-' + requestNo : 'ADJ-' + Date.now()
      if (requestNo) {
        const existed = db.loveTxs.find((t) =>
          t.userId === userId && t.type === 'admin_grant' && t.refNo === refNo)
        if (existed) {
          return ok({
            userId, amount: existed.amount, balance: acc.balance,
            txId: existed.id, createTime: existed.createTime,
          }) as MockResult<T>
        }
      }
      const before = acc.balance
      acc.balance += amount
      acc.totalIn += amount
      acc.exchangeableBalance = acc.balance - acc.giftBalance
      acc.updateTime = now
      db.seq.loveTx = (db.seq.loveTx ?? 0) + 1
      db.loveTxs.unshift({
        id: db.seq.loveTx, userId, type: 'admin_grant', direction: 1, amount,
        balanceAfter: acc.balance, baseFen: 0, loveRate: 0,
        refNo: refNo, remark: reason, createTime: now,
      })
      writeOperationLog(admin, '爱心值台账', '发放爱心值', String(userId), `用户 ${userId} +${amount}`, { balance: before }, { balance: acc.balance, reason })
      save()
      return ok({ userId, amount, balance: acc.balance, txId: db.seq.loveTx, createTime: now }) as MockResult<T>
    }
    case 'GET /love/exchanges': {
      const deny = need('fund:love:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.loveExchanges]
      const status = params.status
      if (status !== undefined && status !== '' && status !== 'all') list = list.filter((e) => e.status === num(status))
      const keyword = str(params.keyword ?? '').trim()
      if (keyword) list = list.filter((e) => e.exchangeNo.includes(keyword) || String(e.userId).includes(keyword))
      // 与后端同规则：待打款排最前，同状态按提交时间倒序（前端不要再排一遍）
      list.sort((a, b) => (a.status - b.status) || b.createTime.localeCompare(a.createTime))
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      page.list = page.list.map((e: any) => ({ ...e, statusText: EX_STATUS_TEXT[e.status] ?? '' }))
      return ok(page) as MockResult<T>
    }
    case 'POST /love/exchanges/handle': {
      const deny = need('fund:love:exchange')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const e = db.loveExchanges.find((x) => x.exchangeNo === str(payload.exchangeNo ?? '').trim())
      if (!e) return fail(40076, '兑换单不存在') as MockResult<T>
      // 状态机：只有 status=0 可处理；打款是资金动作，重放 = 重复付款/重复退款
      if (e.status !== 0) return fail(40077, '该单已处理过（当前状态：' + (EX_STATUS_TEXT[e.status] ?? e.status) + '），请刷新列表') as MockResult<T>
      const action = str(payload.action ?? '')
      if (action !== 'paid' && action !== 'reject') return fail(40078, 'action 非法') as MockResult<T>
      if (action === 'paid' && !str(payload.voucherUrl ?? '').trim()) {
        return fail(40079, '确认打款必须上传打款凭证') as MockResult<T>
      }
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      e.status = action === 'paid' ? 1 : 2
      e.channelNo = action === 'paid' ? str(payload.channelNo ?? '') : ''
      e.voucherUrl = action === 'paid' ? str(payload.voucherUrl ?? '').trim() : ''
      e.remark = action === 'reject' ? str(payload.remark ?? '').trim() || '不符合兑换条件' : ''
      e.auditAdminId = 1
      e.auditAdminName = '超级管理员'
      e.auditTime = now
      e.updateTime = now
      // 拒绝的爱心值退回由后端流水层完成，mock 台账余额同步演示（原额、按单内汇率快照）
      if (action === 'reject') {
        const acc = db.loveAccounts.find((a) => a.userId === e.userId)
        if (acc) {
          acc.balance += e.loveAmount
          acc.totalOut -= e.loveAmount
          acc.updateTime = now
          db.loveTxs.push({
            id: ++db.seq.loveTx, userId: e.userId, type: 'exchange_refund', direction: 1,
            amount: e.loveAmount, balanceAfter: acc.balance, baseFen: e.amountFen, loveRate: e.loveRate,
            refNo: e.exchangeNo, remark: '兑换被拒绝，按单内汇率快照原额退回', createTime: now,
          })
        }
      }
      return ok({ ...e, statusText: EX_STATUS_TEXT[e.status] ?? '' }) as MockResult<T>
    }

    /* ---------------- P1 退款回滚审计 + 透支追偿（与 server/routes/admin/love.js 同语义） ---------------- */

    case 'GET /love/refund-audit': {
      const deny = need('fund:risk:view')
      if (deny) return deny as MockResult<T>
      const REV = 'refund_reverse'
      const refunds = db.loveTxs.filter((t) => t.type === REV).sort((a, b) => b.id - a.id)
      const page = paginate(refunds, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      // 回收流水 refNo = 单号:来源类型，取冒号前段还原订单号
      page.list = page.list.map((t: any) => ({
        id: t.id,
        userId: t.userId,
        nickname: maskNickname(db, t.userId),
        typeText: '退款回收',
        direction: t.direction,
        amount: t.amount,
        balanceAfter: t.balanceAfter,
        orderNo: t.refNo.split(':')[0],
        refNo: t.refNo,
        remark: t.remark,
        createTime: t.createTime,
      }))
      const overdrafts = db.loveAccounts
        .filter((a) => a.overdraft === true || a.balance < 0)
        .map((a) => {
          const last = db.loveTxs
            .filter((t) => t.type === REV && t.userId === a.userId)
            .sort((x, y) => y.id - x.id)[0]
          const lastRef = last?.refNo ?? ''
          return {
            userId: a.userId,
            nickname: maskNickname(db, a.userId),
            balance: a.balance,
            totalIn: a.totalIn,
            totalOut: a.totalOut,
            overdraft: true,
            lastReverseTime: last?.createTime ?? '',
            lastOrderNo: lastRef.split(':')[0],
            updateTime: a.updateTime,
          }
        })
        .sort((a, b) => a.balance - b.balance)
      return ok({
        refunds: {
          list: page.list,
          total: refunds.length,
          pageNum: page.pageNum,
          pageSize: page.pageSize,
        },
        overdrafts,
        summary: {
          refundCount: refunds.length,
          refundLove: refunds.reduce((s, t) => s + num(t.amount), 0),
          overdraftCount: overdrafts.length,
        },
      }) as MockResult<T>
    }
    case 'POST /love/overdraft/recovery': {
      const deny = need('fund:risk:dispose')
      if (deny) return deny as MockResult<T>
      if (!admin || !admin.roleCodes.includes('SUPER_ADMIN')) {
        return fail(40308, '透支追偿登记仅限超级管理员操作') as MockResult<T>
      }
      const userId = num(data.userId)
      if (!userId) return fail(40002, '请填写要追偿的用户 ID') as MockResult<T>
      const requestId = str(data.requestId).trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48)
      if (!requestId) return fail(40002, '缺少 requestId（幂等键），请刷新页面重试') as MockResult<T>
      const note = str(data.note).trim().slice(0, 200)
      if (!note) return fail(40002, '请填写追偿说明（联系方式 / 约定还款时间）') as MockResult<T>
      const acc = db.loveAccounts.find((a) => a.userId === userId)
      if (!acc || (acc.overdraft !== true && acc.balance >= 0)) {
        return fail(40099, '该用户当前不是透支户，无需登记追偿') as MockResult<T>
      }
      // 幂等查重：同一 requestId 只登记一次（与 server 同：以操作日志 afterJson 为准）
      const existed = db.operationLogs.find((log) => {
        if (log.module !== '爱心值台账' || log.action !== '登记透支追偿') return false
        try {
          const after = JSON.parse(log.afterJson || '{}')
          return after.requestId === requestId && Number(after.userId) === userId
        } catch {
          return false
        }
      })
      if (existed) {
        return ok({
          userId,
          nickname: maskNickname(db, userId),
          requestId,
          duplicated: true,
          registeredAt: existed.createTime,
        }) as MockResult<T>
      }
      const registeredAt = nowText()
      writeOperationLog(admin, '爱心值台账', '登记透支追偿', String(userId), `用户 ${userId} 欠 ${acc.balance} 爱心值`,
        { balance: acc.balance }, { requestId, registeredAt, note })
      pushMessage('fund', '透支追偿已登记',
        `用户 #${userId}（${maskNickname(db, userId)}）因退款回收欠 ${acc.balance} 爱心值，已登记追偿（${requestId}）：${note}。`,
        '/fund/love')
      // 防御性清旗：余额已回正但旗标残留时才清（正常路径 credit() 已负责）
      if (acc.overdraft === true && acc.balance >= 0) acc.overdraft = false
      save()
      return ok({
        userId,
        nickname: maskNickname(db, userId),
        requestId,
        balance: acc.balance,
        overdraft: acc.overdraft === true,
        duplicated: false,
        registeredAt,
      }) as MockResult<T>
    }

    // ---- 短视频内容：一条记录绑定一个商家和一个商品 ----
    case 'GET /story-videos/options': {
      const deny = need('farmer:story:edit')
      if (deny) return deny as MockResult<T>
      const farmers = db.farmers
        .filter((farmer) => farmer.certStatus === 1)
        .map((farmer) => ({
          farmerId: farmer.id,
          name: farmer.name,
          contactName: '',
          regionText: farmer.region,
          goods: db.goods
            .filter((goods) => goods.farmerId === farmer.id)
            .map((goods) => ({
              goodsId: goods.id,
              name: goods.name,
              status: goods.status,
              defaultDisplayName: farmer.name + goods.name,
            })),
        }))
      return ok({ farmers, maxDurationSec: 300 }) as MockResult<T>
    }
    case 'GET /story-videos/list': {
      const deny = need('farmer:story:edit')
      if (deny) return deny as MockResult<T>
      let list = [...db.storyVideos]
      const status = str(params.status ?? 'all').trim()
      if (status && status !== 'all') list = list.filter((row) => row.status === status)
      const keyword = str(params.keyword ?? '').trim()
      if (keyword) {
        list = list.filter((row) => {
          const view = storyVideoView(row)
          return view.displayName.includes(keyword) || view.title.includes(keyword) ||
            view.farmerName.includes(keyword) || view.productName.includes(keyword)
        })
      }
      list.sort((a, b) => b.storyVideoId - a.storyVideoId)
      return ok(paginate(list.map(storyVideoView), num(params.pageNum, 1), num(params.pageSize, 20))) as MockResult<T>
    }
    case 'GET /story-videos/detail': {
      const deny = need('farmer:story:edit')
      if (deny) return deny as MockResult<T>
      const row = db.storyVideos.find((item) => item.storyVideoId === Number(params.storyVideoId))
      return (row ? ok(storyVideoView(row)) : fail(40401, '视频不存在')) as MockResult<T>
    }
    case 'POST /story-videos/upload': {
      const deny = need('farmer:story:edit')
      if (deny) return deny as MockResult<T>
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      const storyVideoId = Math.max(0, ...db.storyVideos.map((row) => row.storyVideoId)) + 1
      const sourceName = str(data.name ?? 'video.mp4').trim()
      const row: StoryVideoRow = {
        storyVideoId, farmerId: 0, shopId: 0, goodsId: 0,
        displayName: '', title: '', description: '',
        sourceName, sourceUrl: '/uploads/' + sourceName,
        videoUrl: '', posterUrl: '', durationSec: 0, width: 0, height: 0,
        status: 'uploaded', enabled: false, sort: 0, errorMessage: '', attemptCount: 0,
        uploadAdminName: admin?.name ?? '', publishTime: 0, createTime: now, updateTime: now,
      }
      db.storyVideos.push(row)
      save()
      return ok({ storyVideoId, status: row.status, sourceUrl: row.sourceUrl }) as MockResult<T>
    }
    case 'POST /story-videos/save': {
      const deny = need('farmer:story:edit')
      if (deny) return deny as MockResult<T>
      const row = db.storyVideos.find((item) => item.storyVideoId === Number(data.storyVideoId))
      if (!row) return fail(40401, '视频不存在') as MockResult<T>
      const farmerId = num(data.farmerId)
      const goodsId = num(data.goodsId)
      const farmer = db.farmers.find((item) => item.id === farmerId)
      const goods = db.goods.find((item) => item.id === goodsId && item.farmerId === farmerId)
      if (!farmer || !goods) return fail(40004, '商家或商品绑定无效') as MockResult<T>
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      row.farmerId = farmerId
      row.shopId = 0
      row.goodsId = goodsId
      row.displayName = str(data.displayName).trim() || farmer.name + goods.name
      row.title = str(data.title).trim() || farmer.name + ' · ' + goods.name
      row.description = str(data.description)
      row.status = 'ready'
      row.enabled = false
      row.errorMessage = ''
      row.updateTime = now
      save()
      return ok(storyVideoView(row)) as MockResult<T>
    }
    case 'POST /story-videos/action': {
      const deny = need('farmer:story:edit')
      if (deny) return deny as MockResult<T>
      const row = db.storyVideos.find((item) => item.storyVideoId === Number(data.storyVideoId))
      if (!row) return fail(40401, '视频不存在') as MockResult<T>
      const action = str(data.action)
      if (action === 'retry') {
        if (row.status !== 'failed') return fail(40931, '只有失败视频可以重试') as MockResult<T>
        row.status = 'queued'
      } else if (action === 'publish') {
        if (row.status !== 'ready' && row.status !== 'disabled') return fail(40931, '视频尚未处理完成') as MockResult<T>
        row.status = 'ready'
        row.enabled = true
        row.publishTime = Date.now()
      } else if (action === 'disable' || action === 'remove') {
        row.status = 'disabled'
        row.enabled = false
      } else {
        return fail(40002, '不支持的操作') as MockResult<T>
      }
      row.updateTime = new Date().toISOString().replace('T', ' ').slice(0, 19)
      save()
      return ok(storyVideoView(row)) as MockResult<T>
    }
    case 'GET /exposure-order/list': {
      const deny = need('content:exposure:view')
      if (deny) return deny as MockResult<T>
      return ok(paginate([], num(params.pageNum, 1), num(params.pageSize, 20))) as MockResult<T>
    }
    /* 内容数据看板（S3/C3）：mock 环境没有真实设备埋点，回空数据（页面显示空态） */
    case 'GET /content-stats/overview': {
      const deny = need('stats:stats:view')
      if (deny) return deny as MockResult<T>
      const empty = {
        exposure: 0, play: 0, playRate: 0, complete: 0, completeRate: 0, avgDwellSec: 0,
        toStore: 0, storeRate: 0, share: 0, skip: 0, orderCount: 0, orderAmountFen: 0, orderRate: 0,
      }
      return ok({
        range: str(params.range, '30d'),
        window: { start: 0, end: Date.now() },
        summary: empty,
        videos: [], farmers: [], goods: [],
      }) as MockResult<T>
    }
    case 'GET /content-stats/boost-roi': {
      const deny = need('content:exposure:view')
      if (deny) return deny as MockResult<T>
      return ok({ rows: [] }) as MockResult<T>
    }
    case 'POST /exposure-order/cancel': {
      const deny = need('content:exposure:edit')
      if (deny) return deny as MockResult<T>
      return fail(40401, '视频加热订单不存在') as MockResult<T>
    }

    // ---- 内容与荣誉（E 批次）：招商线索池 ----
    case 'GET /lead/list': {
      const deny = need('lead:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.leads]
      const status = params.status
      if (status !== undefined && status !== '' && status !== 'all') list = list.filter((l) => l.status === num(status))
      const keyword = str(params.keyword ?? '').trim()
      if (keyword) list = list.filter((l) => l.name.includes(keyword) || l.phone.includes(keyword))
      list.sort((a, b) => b.createTimeMs - a.createTimeMs)
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      return ok(page) as MockResult<T>
    }
    case 'POST /lead/follow': {
      const deny = need('lead:follow')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const l = db.leads.find((x) => x.id === Number(payload.id))
      if (!l) return fail(40081, '线索不存在') as MockResult<T>
      const status = Number(payload.status ?? 0)
      if (![0, 1, 2, 3].includes(status)) return fail(40081, '跟进状态非法') as MockResult<T>
      if (l.status === 2 || l.status === 3) return fail(40081, '该线索已终态（已入驻/无效），不能再次跟进') as MockResult<T>
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      l.status = status
      l.followNote = str(payload.followNote ?? '').trim()
      l.followTime = now
      l.followAdminName = '超级管理员'
      l.updateTime = now
      return ok(l) as MockResult<T>
    }

    // ---- 内容与荣誉（F 批次）：拍摄任务流（状态机与后端同口径） ----
    case 'GET /shoot/list': {
      const deny = need('content:shoot:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.shootTasks]
      const status = params.status
      if (status !== undefined && status !== '' && status !== 'all') list = list.filter((t) => t.status === num(status))
      if (params.farmerId) list = list.filter((t) => t.farmerId === num(params.farmerId))
      const keyword = str(params.keyword ?? '').trim()
      if (keyword) list = list.filter((t) => t.title.includes(keyword) || t.assignee.includes(keyword))
      list.sort((a, b) => b.id - a.id)
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      return ok(page) as MockResult<T>
    }
    case 'POST /shoot/save': {
      const deny = need('content:shoot:edit')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const existing = db.shootTasks.find((x) => x.id === Number(payload.id))
      const title = str(payload.title ?? (existing ? existing.title : '')).trim()
      const type = Number(payload.type ?? (existing ? existing.type : 1)) || 1
      if (!title) return fail(40001, '请填写任务标题') as MockResult<T>
      if (![1, 2, 3].includes(type)) return fail(40001, '任务类型非法') as MockResult<T>
      const farmerId = Number(payload.farmerId ?? (existing ? existing.farmerId : 0)) || 0
      if (!farmerId) return fail(40001, '请选择关联农户') as MockResult<T>
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      let row = existing
      if (!row) {
        const maxId = db.shootTasks.reduce((m, x) => Math.max(m, x.id), 0)
        row = { id: maxId + 1, farmerId: 0, goodsId: 0, type: 1, title: '', note: '', assignee: '', dueDate: '', status: 0, resultNote: '', resultTime: '', createTime: now, updateTime: now }
        db.shootTasks.push(row)
      }
      row.farmerId = farmerId
      if (payload.goodsId !== undefined) row.goodsId = Number(payload.goodsId) || 0
      row.type = type
      row.title = title
      if (payload.note !== undefined) row.note = str(payload.note).trim()
      if (payload.assignee !== undefined) row.assignee = str(payload.assignee).trim()
      if (payload.dueDate !== undefined) row.dueDate = str(payload.dueDate).trim()
      row.updateTime = now
      return ok(row) as MockResult<T>
    }
    case 'POST /shoot/status': {
      const deny = need('content:shoot:edit')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const t = db.shootTasks.find((x) => x.id === Number(payload.id))
      if (!t) return fail(40400, '任务不存在') as MockResult<T>
      const status = Number(payload.status ?? 0)
      const from = t.status
      const legal = (from === 0 && (status === 1 || status === 3)) || (from === 1 && (status === 2 || status === 3))
      if (!legal) return fail(40082, '该状态不允许此操作（已采用为终态）') as MockResult<T>
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      t.status = status
      t.resultNote = str(payload.resultNote ?? '').trim()
      t.resultTime = now
      t.updateTime = now
      return ok(t) as MockResult<T>
    }
    case 'POST /shoot/remove': {
      const deny = need('content:shoot:edit')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const t = db.shootTasks.find((x) => x.id === Number(payload.id))
      if (!t) return fail(40400, '任务不存在') as MockResult<T>
      if (t.status === 2) return fail(40082, '已采用的任务是素材台账，不能删除（可作废）') as MockResult<T>
      db.shootTasks = db.shootTasks.filter((x) => x.id !== t.id)
      return ok({ ok: true }) as MockResult<T>
    }

    // ---- 内容与荣誉（F 批次）：代发布·故事文案代编辑 ----
    case 'GET /farmer/story': {
      const deny = need('farmer:farmer:view')
      if (deny) return deny as MockResult<T>
      const f = db.farmers.find((x) => x.id === num((data as Record<string, unknown>).farmerId ?? params.farmerId))
      if (!f) return fail(40400, '农户不存在') as MockResult<T>
      return ok({ farmerId: f.id, story: f.story ?? '' }) as MockResult<T>
    }
    case 'POST /farmer/story': {
      const deny = need('farmer:story:edit')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const f = db.farmers.find((x) => x.id === Number(payload.farmerId))
      if (!f) return fail(40400, '农户不存在') as MockResult<T>
      const story = str(payload.story ?? '').trim()
      if (!story) return fail(40001, '请填写故事文案') as MockResult<T>
      if (story.length > 500) return fail(40001, '故事文案不能超过 500 字') as MockResult<T>
      f.story = story
      return ok({ farmerId: f.id, story: f.story }) as MockResult<T>
    }

    // ---- 内容与荣誉（F 批次）：爱心捐赠台账（只读，20/80 拆分同 server 口径） ----
    case 'GET /donation/list': {
      const deny = need('fund:donation:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.donations]
      const keyword = str(params.keyword ?? '').trim()
      if (keyword) list = list.filter((x) => x.donationNo.includes(keyword) || String(x.userId).includes(keyword))
      list.sort((a, b) => b.createTime.localeCompare(a.createTime))
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      return ok(page) as MockResult<T>
    }

    // ---- 公益时长台账（2026-11-12：购物自动发放 + 运营发放；历史兑换单仍可审核） ----
    case 'GET /duration/list': {
      const deny = need('fund:duration:view')
      if (deny) return deny as MockResult<T>
      let list = [...db.durationOrders]
      const st = params.status
      if (st !== undefined && st !== null && st !== '' && st !== 'all') {
        list = list.filter((x) => x.status === Number(st))
      }
      const src = params.source
      if (src !== undefined && src !== null && src !== '' && src !== 'all') {
        list = list.filter((x) => (x.source || 'love_exchange') === String(src))
      }
      const keyword = str(params.keyword ?? '').trim()
      if (keyword) {
        list = list.filter((x) =>
          (x.code || '').includes(keyword) ||
          (x.refNo || '').includes(keyword) ||
          (x.remark || '').includes(keyword) ||
          String(x.userId).includes(keyword))
      }
      list.sort((a, b) => {
        const sa = a.status === 0 ? 0 : 1
        const sb = b.status === 0 ? 0 : 1
        if (sa !== sb) return sa - sb
        return b.createTime.localeCompare(a.createTime)
      })
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      page.list = page.list.map((x: any) => ({
        ...durationViewOf(x),
        userName: maskNickname(db, x.userId),
      }))
      return ok(page) as MockResult<T>
    }

    case 'POST /duration/grant': {
      const deny = need('fund:duration:grant')
      if (deny) return deny as MockResult<T>
      const userId = num(data.userId)
      const hours = num(data.hours)
      const reason = str(data.reason).trim()
      if (!userId) return fail(40007, '用户不存在') as MockResult<T>
      // 与服务端一致：小数不能四舍五入「凑」成合法小时数
      if (!Number.isInteger(hours) || hours <= 0) return fail(40093, '发放小时数必须是正整数') as MockResult<T>
      if (hours > 10000) return fail(40093, '单次最多发放 10000 小时公益时长') as MockResult<T>
      if (!reason) return fail(40094, '请填写发放原因') as MockResult<T>
      // 幂等键：同一次发放的重试命中原记录，直接返回，不再入账
      const requestNo = str(data.requestNo ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48)
      const reqRef = requestNo ? 'REQ-' + requestNo : ''
      const balanceOf = (id: number): number => db.durationOrders
        .filter((x) => x.userId === id && x.status === 1)
        .reduce((s, x) => s + (x.direction === -1 ? -1 : 1) * x.hours, 0)
      if (reqRef) {
        const existed = db.durationOrders.find((x) =>
          x.userId === userId && x.source === 'admin_grant' && x.refNo === reqRef)
        if (existed) {
          return ok({ ...durationViewOf(existed), balance: balanceOf(userId) }) as MockResult<T>
        }
      }
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      const maxId = db.durationOrders.reduce((m, x) => Math.max(m, x.id), 0)
      const code = 'GD' + now.replace(/-/g, '').slice(0, 8) + String(maxId + 1).padStart(6, '0')
      const row: DurationRow = {
        id: maxId + 1, userId, amount: 0, hours, status: 1,
        source: 'admin_grant', direction: 1, refNo: reqRef || code, remark: reason.slice(0, 200),
        code, reviewNote: '', reviewTime: now,
        reviewAdminId: 1, reviewAdminName: admin?.name || '超级管理员', createTime: now,
      }
      db.durationOrders.unshift(row)
      const balance = balanceOf(userId)
      writeOperationLog(admin, '公益时长', '发放公益时长', String(userId),
        `用户 ${userId} +${hours} 小时`, { balance: balance - hours }, { balance, reason })
      save()
      return ok({ ...durationViewOf(row), balance }) as MockResult<T>
    }

    case 'POST /duration/review': {
      const deny = need('fund:duration:edit')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const row = db.durationOrders.find((x) => x.id === Number(payload.id))
      if (!row) return fail(40087, '公益时长申请单不存在') as MockResult<T>
      if (row.status !== 0) return fail(40088, '申请单已处理，不能重复审核') as MockResult<T>
      const action = str(payload.action ?? '')
      if (action !== 'pass' && action !== 'reject') {
        return fail(40088, '处理动作非法：只能是 pass（通过发放）/ reject（拒绝）') as MockResult<T>
      }
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      if (action === 'pass') {
        row.status = 1
        row.code = 'GD' + now.replace(/-/g, '').slice(0, 8) + String(row.id).padStart(6, '0')
        row.source = row.source || 'love_exchange'
        row.direction = row.direction === -1 ? -1 : 1
        row.refNo = row.code
        row.remark = row.remark || ('爱心值兑换 ' + row.hours + ' 小时')
      } else {
        row.status = 2
        row.reviewNote = str(payload.reviewNote ?? '').trim() || '不符合兑换条件'
      }
      row.reviewTime = now
      // Mock 单管理员环境，审核人硬编码（与兑换单 handle 同口径）
      row.reviewAdminId = 1
      row.reviewAdminName = '超级管理员'
      save()
      return ok(durationViewOf(row)) as MockResult<T>
    }

    // ---- 内容与荣誉（F 批次）：捐赠证书（编号体系 + 幂等，同 server 口径） ----
    case 'GET /cert/list': {
      const deny = need('content:cert:view')
      if (deny) return deny as MockResult<T>
      let list = db.certificates.filter((x) => x.type === 1)
      const st = params.status
      if (st !== undefined && st !== null && st !== '' && st !== 'all') {
        list = list.filter((x) => x.status === Number(st))
      }
      const keyword = str(params.keyword ?? '').trim()
      if (keyword) list = list.filter((x) => x.certNo.includes(keyword) || x.holderName.includes(keyword))
      list.sort((a, b) => b.issueTime.localeCompare(a.issueTime))
      const page = paginate(list, num(params.pageNum, 1), num(params.pageSize, BIZ.PAGE_SIZE)) as any
      page.list = page.list.map(certViewMock)
      return ok(page) as MockResult<T>
    }

    case 'POST /cert/issue': {
      const deny = need('content:cert:edit')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const type = Number(payload.type ?? 1)
      const refNo = str(payload.refNo ?? '').trim()
      if (type !== 1) return fail(40001, '证书类型非法（只支持 1 捐赠证书）') as MockResult<T>
      if (!refNo) return fail(40001, '证书业务单号（refNo）不能为空') as MockResult<T>
      const userId = Number(payload.userId ?? 0) || 0
      // Mock 环境不反查用户昵称，userId 传入时用占位名（与 server 行为近似）
      let holderName = str(payload.holderName ?? '').trim() || (userId ? '爱心用户 ' + userId : '')
      if (!holderName) return fail(40001, '请填写证书持有人名称') as MockResult<T>
      // 幂等：同 type+refNo 只发一张
      const exist = db.certificates.find((x) => x.type === type && x.refNo === refNo)
      if (exist) return ok(certViewMock(exist)) as MockResult<T>
      db.seq.cert = (db.seq.cert ?? 0) + 1
      db.seq.certNo = (db.seq.certNo ?? 0) + 1
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
      const row = {
        id: db.seq.cert,
        certNo: 'CERT-' + now.slice(0, 4) + '-' + String(db.seq.certNo).padStart(4, '0'),
        userId,
        holderName: holderName.slice(0, 32),
        type: 1,
        refNo,
        title: str(payload.title ?? '').trim().slice(0, 64) || '感谢您对助残公益事业的善意与支持',
        issueTime: now,
        status: 1,
        revokeNote: '',
        revokeAdminName: '',
        createTime: now,
        amountText: '',
        partnerSeq: null,
        targetName: '',
      }
      db.certificates.unshift(row)
      return ok(certViewMock(row)) as MockResult<T>
    }

    case 'POST /cert/revoke': {
      const deny = need('content:cert:edit')
      if (deny) return deny as MockResult<T>
      const payload = data as Record<string, unknown>
      const row = db.certificates.find((x) => x.id === Number(payload.id))
      if (!row) return fail(40400, '证书不存在') as MockResult<T>
      if (row.status !== 1) return fail(40089, '证书已作废，不能重复操作') as MockResult<T>
      row.status = 0
      row.revokeNote = str(payload.revokeNote ?? '').trim() || '信息有误，重新颁发'
      row.revokeAdminName = '超级管理员'
      return ok(certViewMock(row)) as MockResult<T>
    }

    /* ---------------- 短视频内容管理（问题10 / 需求11） ----------------
     *
     * 需求11 的核心在 mock 里同样要成立：失败态显示「上传失败 / 转码失败」而不是「待绑定」，
     * 且失败态**阻断**绑定与发布。离线演示模式不能把需求11 演示成「能绑定」。
     */
    case 'GET /video/list': {
      const rows = mockVideoAssets()
      const status = str(params.status, 'all')
      const bizType = str(params.bizType, 'all')
      const kw = str(params.keyword).trim()
      let list = rows
      if (status !== 'all' && status) list = list.filter((r) => r.status === status)
      if (bizType !== 'all' && bizType) list = list.filter((r) => r.bizType === bizType)
      if (kw) list = list.filter((r) => r.title.includes(kw) || r.bizName.includes(kw))
      // 失败的排最前面：运营第一件事是处理失败积压
      list = [...list].sort((a, b) => (a.status === 'failed' ? 0 : 1) - (b.status === 'failed' ? 0 : 1))
      const counts = {
        all: rows.length,
        uploaded: rows.filter((r) => r.status === 'uploaded').length,
        queued: rows.filter((r) => r.status === 'queued').length,
        processing: rows.filter((r) => r.status === 'processing').length,
        ready: rows.filter((r) => r.status === 'ready').length,
        published: rows.filter((r) => r.status === 'published').length,
        failed: rows.filter((r) => r.status === 'failed').length,
        disabled: rows.filter((r) => r.status === 'disabled').length,
      }
      return ok({ list, total: list.length, counts }) as MockResult<T>
    }
    case 'POST /video/bind': {
      const payload = data as Record<string, unknown>
      const id = num(payload.videoId)
      const row = mockVideoAssets().find((r) => r.videoId === id)
      if (!row) return fail(40400, '视频不存在') as MockResult<T>
      // 需求11：失败态必须阻断，不能让脏数据进库
      if (row.status === 'failed') {
        return fail(40002, `${row.failKind === 'transcode' ? '转码失败' : '上传失败'}，请先「重新转码」再绑定，避免产生脏数据`) as MockResult<T>
      }
      if (row.status !== 'uploaded' && row.status !== 'ready') {
        return fail(40002, `当前状态「${row.statusText}」不支持绑定商品`) as MockResult<T>
      }
      row.bizType = str(payload.bizType, row.bizType) as 'goods' | 'farmer'
      row.bizId = num(payload.bizId, row.bizId)
      row.bizName = str(payload.bizName, row.bizName)
      row.status = 'ready'
      row.statusText = '可发布'
      row.failKind = ''
      row.failReason = ''
      return ok(row) as MockResult<T>
    }
    case 'POST /video/publish': {
      const id = num((data as Record<string, unknown>).videoId)
      const row = mockVideoAssets().find((r) => r.videoId === id)
      if (!row) return fail(40400, '视频不存在') as MockResult<T>
      if (row.status !== 'ready') return fail(40002, `只有「可发布」状态才能发布（当前：${row.statusText}）`) as MockResult<T>
      row.status = 'published'
      row.statusText = '已发布'
      return ok(row) as MockResult<T>
    }
    case 'POST /video/retry': {
      const id = num((data as Record<string, unknown>).videoId)
      const row = mockVideoAssets().find((r) => r.videoId === id)
      if (!row) return fail(40400, '视频不存在') as MockResult<T>
      // 同服务端：只有 failed 才能重转（不能只靠迁移表）
      if (row.status !== 'failed') return fail(40002, `只有处理失败的视频才需要重新转码（当前：${row.statusText}）`) as MockResult<T>
      row.status = 'queued'
      row.statusText = '等待处理'
      row.progress = 0
      return ok(row) as MockResult<T>
    }
    case 'POST /video/status': {
      const payload = data as Record<string, unknown>
      const id = num(payload.videoId)
      const row = mockVideoAssets().find((r) => r.videoId === id)
      if (!row) return fail(40400, '视频不存在') as MockResult<T>
      const to = str(payload.status, 'ready') === 'disabled' ? 'disabled' : 'ready'
      row.status = to
      row.statusText = to === 'disabled' ? '已停用' : '可发布'
      return ok(row) as MockResult<T>
    }

    /* ---------------- 内容审核（设计稿 A40）：跨商品/视频/评价的违禁词命中聚合 ---------------- */
    case 'GET /content/audit/list': {
      const enabled = db.bannedWords.filter((r) => r.enabled === 1)
      const matchOf = (text: string) => {
        const src = String(text || '').toLowerCase()
        if (!src) return []
        const seen: Record<string, 'block' | 'warn'> = {}
        enabled.forEach((w) => {
          const word = String(w.word || '').toLowerCase()
          if (!word || src.indexOf(word) === -1) return
          const lv = w.level === 'warn' ? 'warn' : 'block'
          if (!seen[word] || lv === 'block') seen[word] = lv
        })
        return Object.keys(seen).map((word) => ({ word, level: seen[word] }))
      }
      const snip = (text: string, words: string[]) => {
        const src = String(text || '')
        let idx = -1
        words.forEach((w) => {
          const at = src.toLowerCase().indexOf(String(w).toLowerCase())
          if (at >= 0 && (idx < 0 || at < idx)) idx = at
        })
        if (idx < 0) return src.slice(0, 40)
        const start = Math.max(0, idx - 12)
        return (start > 0 ? '…' : '') + src.slice(start, start + 40)
      }

      type Row = {
        source: string; module: string; id: number | string; title: string; sub: string
        text: string; hitWords: string[]; level: 'block' | 'warn'
        submitter: string; time: string; _order: string
      }
      const rows: Row[] = []
      const push = (r: Row) => rows.push(r)

      db.goods.forEach((g) => {
        const nameHits = matchOf(g.name)
        if (nameHits.length) {
          push({
            source: '商品名称', module: '商品管理', id: g.id,
            title: snip(g.name, nameHits.map((h) => h.word)),
            sub: `商品 #${g.id} ${g.name}`, text: g.name,
            hitWords: nameHits.map((h) => h.word),
            level: nameHits.some((h) => h.level === 'block') ? 'block' : 'warn',
            submitter: g.farmerName || '—', time: g.createdAt || '', _order: g.createdAt || '',
          })
        }
      })
      db.storyVideos.forEach((v) => {
        const title = String((v as unknown as Record<string, unknown>).title || '')
        const hits = matchOf(title)
        if (hits.length) {
          push({
            source: '故事视频标题', module: '短视频内容', id: (v as unknown as Record<string, unknown>).storyVideoId as number || 0,
            title: snip(title, hits.map((h) => h.word)),
            sub: `视频 ${title}`, text: title,
            hitWords: hits.map((h) => h.word),
            level: hits.some((h) => h.level === 'block') ? 'block' : 'warn',
            submitter: '—', time: '', _order: '',
          })
        }
      })

      // 演示数据：真实业务里这些命中来自运营/商家填写的内容，
      // mock 的商品名都是合规的，这里补几条命中示例，页面才不会永远是空表。
      const DEMO_HITS: Array<{ source: string; module: string; id: number; text: string; submitter: string; time: string }> = [
        { source: '商品简介', module: '商品管理', id: 1, text: '天然蜂蜜，能治疗贫血，提高免疫力', submitter: '李大哥家庭农场 · 商家', time: '2026-12-01 10:23' },
        { source: '商品名称', module: '商品管理', id: 4, text: '农家自种，无农药残留，绿色健康', submitter: '陈大哥合作社 · 商家', time: '2026-12-01 09:18' },
        { source: '商品简介', module: '商品管理', id: 7, text: '三天见效，快速减肥瘦身', submitter: '周叔养蜂场 · 商家', time: '2026-11-30 16:42' },
        { source: '商品简介', module: '商品管理', id: 8, text: '手工熬制，无添加更安心', submitter: '张大姐竹编工坊 · 商家', time: '2026-11-30 14:37' },
        { source: '故事视频标题', module: '短视频内容', id: 12, text: '家乡的味道，最好吃的红薯干', submitter: '— · 运营', time: '2026-11-30 11:03' },
        { source: '买家评价', module: '买家评价', id: 9921, text: '这个蜂蜜对糖尿病有帮助吗？', submitter: '用户 183****7261 · 买家', time: '2026-11-30 09:21' },
      ]
      DEMO_HITS.forEach((d) => {
        const hits = matchOf(d.text)
        if (!hits.length) return
        rows.push({
          source: d.source, module: d.module, id: d.id,
          title: snip(d.text, hits.map((h) => h.word)),
          sub: `${d.source === '故事视频标题' ? '视频' : '内容'} #${d.id}`,
          text: d.text,
          hitWords: hits.map((h) => h.word),
          level: hits.some((h) => h.level === 'block') ? 'block' : 'warn',
          submitter: d.submitter, time: d.time, _order: d.time,
        })
      })

      let filtered = rows
      const level = str(params.level, 'all')
      const source = str(params.source, 'all')
      const keyword = str(params.keyword).trim().toLowerCase()
      if (level && level !== 'all') filtered = filtered.filter((r) => r.level === level)
      if (source && source !== 'all') filtered = filtered.filter((r) => r.source === source)
      if (keyword) {
        filtered = filtered.filter((r) =>
          (r.text + r.sub + r.submitter).toLowerCase().indexOf(keyword) >= 0)
      }

      const total = filtered.length
      const blocked = filtered.filter((r) => r.level === 'block').length
      const pageNum = Math.max(1, num(params.pageNum, 1))
      const pageSize = Math.min(100, Math.max(1, num(params.pageSize, 20)))
      const start = (pageNum - 1) * pageSize

      return ok({
        list: filtered.slice(start, start + pageSize).map((r) => {
          const { _order, ...rest } = r
          return rest
        }),
        total,
        pageNum,
        pageSize,
        summary: { total, blocked, warned: total - blocked },
      }) as MockResult<T>
    }
    case 'POST /content/audit/handle': {
      const action = str(data.action)
      const note = str(data.note).trim()
      if (!['block', 'pass', 'reject'].includes(action)) {
        return fail(40011, '处置类型只能是 block / pass / reject') as MockResult<T>
      }
      if ((action === 'block' || action === 'reject') && !note) {
        return fail(40011, '拦截下架与驳回整改必须填写原因') as MockResult<T>
      }
      writeOperationLog(admin, '内容审核',
        { block: '拦截下架', pass: '放行', reject: '驳回整改' }[action as 'block' | 'pass' | 'reject'],
        String(data.id || ''), str(data.sub || data.title), {}, { note, source: data.source })
      save()
      return ok({ ok: true, action, note }) as MockResult<T>
    }

    /* ---------------- 平台设置（设计稿 A45）：单行配置 ---------------- */
    case 'GET /system/platform-config': {
      const row = (db as unknown as Record<string, unknown>).platformSettings as Record<string, unknown>[] | undefined
      const cur = (Array.isArray(row) ? row[0] : null) || {}
      return ok({
        id: 1,
        platformName: '乡善集',
        appId: 'wx1a2b3c4d5e6f',
        operatorSubject: '会泽县瓦窑农产品有限公司',
        icpNo: '滇 ICP 备 2026×××××× 号',
        serviceFeeBp: 500,
        techFeeMode: 'order',
        taxRateBp: 150,
        damageWindowDays: 7,
        autoConfirmDays: 7,
        afterSaleDays: 15,
        deliverHours: 48,
        overtimeRemindHours: 24,
        expressWhitelist: '中通,圆通,申通,韵达,极兔,邮政',
        remoteProvinces: '新疆,西藏,青海,内蒙古',
        licensePublic: 1,
        foodQualRequired: 1,
        materialAutoDelete: 0,
        sensitiveMask: 1,
        updateTime: '',

        /* 内容运营（M29 启动页 / M47 证书 / M52 开屏活动位） */
        launchSloganTop: '小小善意\n也能长出大大的希望',
        launchHeroTitle: '一起做公益',
        launchHeroSide: '一个人的善意很小，一群人的善意能改一块田',
        launchNote1: '看|一个真实故事',
        launchNote2: '买|一份农户好物',
        launchNote3: '享|一次顺手转发',
        launchGoText: '推开集市门',
        launchFootTip: '汇聚乡村善意 · 轻点屏幕即可进入',
        appSubtitle: '助残增收 · 产地直供 · 乡村振兴',
        certSlogan: '助残公益 · 乡村振兴',
        certHeroSlogan: '善意让生活更有力',
        certCopyTpl: '感谢你与乡善集携手，为「{name}」{action}',
        stayTipSuffix: '（仅可捐赠，不可换零钱）',
        splashCampaignUrl: '',
        splashCampaignEnabled: 0,
        /* 客服与主体公示 */
        servicePhone: '400-800-1234',
        serviceWechat: 'xiangshanji-service',
        serviceQrUrl: '',
        ...cur,
      }) as MockResult<T>
    }
    case 'POST /system/platform-config': {
      const next = {
        id: 1,
        ...(data as Record<string, unknown>),
        updateTime: new Date().toISOString().replace('T', ' ').slice(0, 19),
      }
      /*
       * 必须写回 db.platformSettings，否则 GET 分支读 db.platformSettings[0]
       * 永远是 undefined —— 表现为「保存成功、刷新后回到默认值」，
       * 而操作日志里显示保存成功，最容易被误判成后端问题。
       */
      ;(db as unknown as Record<string, unknown>).platformSettings = [next]
      writeOperationLog(admin, '系统设置', '保存平台设置', '1', '平台设置', {}, next)
      save()
      return ok(next) as MockResult<T>
    }

    default:
      return fail(40400, `Mock 未实现的接口：${m} ${path}`) as MockResult<T>
  }
}

/* ---------- 主体证照（与 server/src/shopLicense.js 同口径的最小复刻） ---------- */
const LICENSE_NEED: Record<string, boolean> = {
  enterprise: true,
  individual_business: true,
  cooperative: true,
  individual: false,
}
const LICENSE_TYPE_LABEL: Record<string, string> = {
  enterprise: '企业',
  individual_business: '个体工商户',
  cooperative: '农民专业合作社',
  individual: '个人（自产农副产品直销）',
}
const LICENSE_FIELD_LABEL: Record<string, string> = {
  entityType: '主体类型',
  licenseNo: '统一社会信用代码',
  licenseName: '证照主体名称',
  licenseImg: '营业执照照片',
  licenseExpire: '证照有效期',
}
const LICENSE_STATE_TEXT: Record<string, string> = {
  missing: '未登记',
  incomplete: '待补齐',
  expired: '已过期',
  pending: '待核验',
  rejected: '已驳回',
  verified: '已核验',
}

/** 只判「到期没到期」，格式合法性在真实后端校验；mock 不重复造规则 */
function mockLicenseExpired(expire: string): boolean {
  if (!expire || expire === '长期') return false
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expire)) return false
  const end = new Date(expire + 'T23:59:59').getTime()
  return !Number.isNaN(end) && Date.now() > end
}

/** 30 天内到期（与后端 shopLicense.EXPIRING_DAYS 同口径）；已过期不算临期 */
function mockLicenseExpiring(expire: string): boolean {
  if (!expire || expire === '长期') return false
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expire)) return false
  if (mockLicenseExpired(expire)) return false
  const end = new Date(expire + 'T23:59:59').getTime()
  if (Number.isNaN(end)) return false
  return end - Date.now() <= 30 * 24 * 3600 * 1000
}

/**
 * 证照摘要。mock 的 ShopRow 没有 farmerId 字段，所以「个人豁免需绑定农户」这一条
 * 在 mock 里视为已满足 —— 离线演示不覆盖这项门禁，真机行为以服务端为准。
 */
function licenseSummaryOf(s: ShopRow) {
  const type = s.entityType || ''
  const need = type ? !!LICENSE_NEED[type] : false
  const exempt = type === 'individual'
  const missing: string[] = []
  if (!type) missing.push('entityType')
  else if (need) {
    if (!s.licenseNo) missing.push('licenseNo')
    if (!s.licenseName) missing.push('licenseName')
    if (!s.licenseImg) missing.push('licenseImg')
    if (!s.licenseExpire) missing.push('licenseExpire')
  }
  const expired = need && missing.length === 0 && mockLicenseExpired(s.licenseExpire || '')
  const eligible = missing.length === 0 && !expired
  const verifiedAt = Number(s.licenseVerifiedAt ?? 0)
  const rejectReason = verifiedAt > 0 ? '' : String(s.licenseRejectReason || '')
  let state: keyof typeof LICENSE_STATE_TEXT = 'missing'
  if (eligible) state = verifiedAt > 0 ? 'verified' : 'pending'
  else if (expired) state = 'expired'
  else state = type ? 'incomplete' : 'missing'
  // 与 serve 端一致：已驳回优先级最高（除非已核验）
  if (!verifiedAt && rejectReason) state = 'rejected'

  let reason = ''
  if (!type) {
    reason = '未登记主体类型：请先确认这家店是企业、个体工商户、合作社，还是个人自产自销'
  } else if (missing.length) {
    reason =
      LICENSE_TYPE_LABEL[type] + '必须登记营业执照，缺少：' +
      missing.map((k) => LICENSE_FIELD_LABEL[k]).join('、')
  } else if (expired) {
    reason = `营业执照已于 ${s.licenseExpire} 到期，请更新证照后再审核`
  }

  return {
    entityType: type,
    entityTypeLabel: LICENSE_TYPE_LABEL[type] ?? '',
    licenseNo: s.licenseNo || '',
    licenseExpire: s.licenseExpire || '',
    verifiedAt,
    submitAt: Number(s.licenseSubmitAt ?? 0),
    rejected: !verifiedAt && !!rejectReason,
    rejectReason: rejectReason.slice(0, 80),
    eligible,
    exempt,
    expired,
    state,
    stateText: LICENSE_STATE_TEXT[state],
    expiring: !expired && mockLicenseExpiring(s.licenseExpire || ''),
    reason,
  }
}

/** v0.4 D7 店铺列表行（与后端 shopListRow 字段一致） */
function shopListRow(s: ShopRow) {
  const hasGeo = s.lng !== 0 && s.lat !== 0
  return {
    shopId: s.shopId,
    name: s.name,
    shopType: s.shopType,
    shopTypeLabel: SHOP_TYPE_LABEL[s.shopType] ?? '店铺',
    city: s.city,
    district: s.district,
    address: s.address,
    lng: s.lng,
    lat: s.lat,
    hasGeo,
    businessHours: s.businessHours,
    avgPrepareMin: s.avgPrepareMin,
    deliveryEnabled: s.deliveryEnabled === 1,
    deliveryFeeFen: s.deliveryFeeFen,
    freeDeliveryFen: s.freeDeliveryFen,
    minOrderFen: s.minOrderFen,
    platformRate: s.platformRate,
    score: s.score,
    soldCount: s.soldCount,
    status: s.status,
    statusText: SHOP_STATUS_TEXT[s.status] ?? '未知',
    createTime: s.createTime,
    license: licenseSummaryOf(s),
    goodsCount: 0,
    orderCount: 0,
    pendingOrders: 0,
  }
}

/** 平台费率（bp）：代理概念已下线，只算平台费 */
function totalRateBp(s: { platformRate: number }): number {
  return Math.round(s.platformRate * 10000)
}

const SHOP_TYPE_LABEL: Record<number, string> = {
  1: '社区水果店',
  2: '便利店',
  3: '农场直供点',
  4: '直供服务点',
}

const SHOP_STATUS_TEXT: Record<number, string> = {
  0: '待审核',
  1: '营业中',
  2: '已驳回',
  3: '已停业',
}

/** v0.4 D6 台账 biz_type 文案 */
const LEDGER_BIZ_TYPE_TEXT: Record<string, string> = {
  order_in: '收单入账',
  refund_out: '退款出账',
  platform_fee: '平台技术服务费',
  dist_commission: '分销佣金',
  shop_settle: '商家结算',
  charity_pool: '公益池',
  freight_settle: '运费结算',
  love_exchange_out: '爱心值换零钱',
  withdraw: '提现',
  adjust: '人工冲正',
}

/** 已下线业务类型：只保留在库里，查询时硬过滤 */
const LEGACY_LEDGER_TYPES = ['agent_bonus']
function visibleLedgerRow(r: LedgerRow): boolean {
  return LEGACY_LEDGER_TYPES.indexOf(String(r.bizType || '')) === -1
}

/** 台账行视图（运营视角，补充文案） */
function ledgerView(r: LedgerRow) {
  const shop = r.shopId ? db.shops.find((s) => s.shopId === r.shopId) : null
  return {
    id: r.id,
    bizType: r.bizType,
    bizTypeText: LEDGER_BIZ_TYPE_TEXT[r.bizType] || r.bizType,
    orderNo: r.orderNo,
    shopId: r.shopId,
    shopName: shop ? shop.name : '',
    userId: r.userId,
    direction: r.direction,
    directionText: r.direction === 1 ? '入账' : '出账',
    amountFen: r.amountFen,
    balanceFen: r.balanceFen,
    reverseOf: r.reverseOf,
    adjustedBy: r.adjustedBy || 0,
    remark: r.remark,
    createTime: r.createTime,
  }
}

/** 台账汇总：按 biz_type 聚合 + 借贷平衡校验 */
function buildLedgerSummary(all: LedgerRow[], filtered: LedgerRow[]) {
  const visible = all.filter(visibleLedgerRow)
  const excluded = all.filter((r) => !visibleLedgerRow(r))
  const byBiz: Record<string, { bizType: string; bizTypeText: string; count: number; inFen: number; outFen: number }> = {}
  visible.forEach((r) => {
    const k = r.bizType || 'unknown'
    if (!byBiz[k]) byBiz[k] = { bizType: k, bizTypeText: LEDGER_BIZ_TYPE_TEXT[k] || k, count: 0, inFen: 0, outFen: 0 }
    byBiz[k].count += 1
    if (r.direction === 1) byBiz[k].inFen += r.amountFen
    else byBiz[k].outFen += r.amountFen
  })
  const bizBreakdown = Object.keys(byBiz).map((k) => byBiz[k]).sort((a, b) => (b.inFen + b.outFen) - (a.inFen + a.outFen))
  const sumDirection = all.reduce((s, r) => s + r.direction * r.amountFen, 0)
  const lastBalance = all.length ? all[all.length - 1].balanceFen : 0
  const balanced = sumDirection === lastBalance
  const filteredIn = filtered.filter((r) => r.direction === 1).reduce((s, r) => s + r.amountFen, 0)
  const filteredOut = filtered.filter((r) => r.direction === -1).reduce((s, r) => s + r.amountFen, 0)
  const totalInFen = visible.filter((r) => r.direction === 1).reduce((s, r) => s + r.amountFen, 0)
  const totalOutFen = visible.filter((r) => r.direction === -1).reduce((s, r) => s + r.amountFen, 0)

  /* 图1 可提现余额（与 server/src/fundAudit.balanceMetrics 同口径） */
  const sumBy = (bizType: string, direction: number) =>
    visible.filter((r) => r.bizType === bizType && r.direction === direction)
      .reduce((s, r) => s + r.amountFen, 0)
  const orderInFen = sumBy('order_in', 1)
  const refundOutFen = sumBy('refund_out', -1)
  const platformFeeNetFen = sumBy('platform_fee', -1) - sumBy('platform_fee', 1)
  const merchantPaidFen = (db.merchantSettlements || [])
    .filter((row) => (row.sourceType || 'income') === 'income' && [2, 3].includes(Number(row.status)))
    .reduce((s, row) => s + Number(row.actualFen || 0), 0)
  const otherCashOutFen =
    sumBy('love_exchange_out', -1) + sumBy('withdraw', -1) + sumBy('dist_commission', -1) + sumBy('adjust', -1)
  const otherCashInFen = sumBy('adjust', 1)
  /* 平台服务费是平台留存收入，不扣减可提现余额（与服务端 fundAudit.balanceMetrics 同口径） */
  const formulaBalanceFen = orderInFen - refundOutFen - merchantPaidFen - otherCashOutFen + otherCashInFen
  const cashBalanceFen = formulaBalanceFen
  const fmt = (fen: number) => (fen / 100).toFixed(2)
  const shopOptions = Array.from(new Set(visible.map((r) => Number(r.shopId || 0)).filter(Boolean)))
    .map((shopId) => ({
      shopId,
      shopName: db.shops.find((s) => Number(s.shopId) === shopId)?.name || `店铺 #${shopId}`,
    }))

  return {
    totalCount: visible.length,
    excludedCount: excluded.length,
    excludedFen: excluded.reduce((s, r) => s + Math.abs(r.amountFen), 0),
    totalInFen,
    totalOutFen,
    lastBalanceFen: lastBalance,
    withdrawableFen: formulaBalanceFen,
    cashBalanceFen,
    ledgerBalanceFen: lastBalance,
    orderInFen,
    refundOutFen,
    merchantPaidFen,
    platformFeeNetFen,
    otherCashOutFen,
    otherCashInFen,
    formulaText:
      `累计收款 ¥${fmt(orderInFen)} − 累计退款 ¥${fmt(refundOutFen)} − ` +
      `累计结算打款 ¥${fmt(merchantPaidFen)} − 爱心值换零钱/提现等其他出账 ¥${fmt(otherCashOutFen)}` +
      ` + 账目更正 ¥${fmt(otherCashInFen)} = ¥${fmt(formulaBalanceFen)}` +
      `（平台服务费 ¥${fmt(platformFeeNetFen)} 为平台留存收入，不扣减）`,
    outflowExceedsInflow: totalOutFen > totalInFen,
    balanced,
    balanceCheckText: balanced
      ? '借贷平衡：Σ(direction × amount) = ' + (lastBalance / 100).toFixed(2) + ' 元'
      : '借贷不平：Σ = ' + (sumDirection / 100).toFixed(2) + '，末条余额 = ' + (lastBalance / 100).toFixed(2),
    bizBreakdown,
    filteredCount: filtered.length,
    filteredInFen: filteredIn,
    filteredOutFen: filteredOut,
    filteredNetFen: filteredIn - filteredOut,
    shopOptions,
  }
}

/** 结算快照视图：补三科目差额 / 尾差（与后端 settlementSnapshot.viewOf 对齐） */
function snapshotView(s: any) {
  const diff = s.configured
    ? Number(s.amountFen || 0) - (Number(s.supplierFen || 0) + Number(s.platformFen || 0) + Number(s.promoterFen || 0))
    : 0
  return { ...s, balanceDiffFen: diff, roundingFen: Number(s.roundingFen || 0) }
}

/** v0.4 佣金流水视图（与后端 distribute.commissionView 对齐） */
const COMMISSION_TYPE_TEXT: Record<number, string> = {
  1: '分销佣金', 3: '履约奖励', 4: '入驻奖励', 5: '推荐奖励',
}
/** 单轨口径：解冻即折爱心值，不再有「可提现」态 */
const COMMISSION_STATUS_TEXT: Record<number, string> = {
  0: '冻结中', 1: '已解冻', 2: '已结算', 3: '已失效',
}
/** 份额角色（与后端 distribute.SHARE_ROLE_TEXT 同源） */
const SHARE_ROLE_TEXT: Record<string, string> = { self: '推广份额', upline: '推荐奖励' }
/** 爱心值流水类型（与后端 loveValue.TX_TYPE 同源） */
const LOVE_TX_TYPE_TEXT: Record<string, string> = {
  commission: '卖货佣金', referral: '推荐奖励', self_deduct: '自购抵扣',
  first_order: '首单奖励', daily_stay: '每日暖心',
  buy_bonus: '买货赠送（已停发）', exchange: '兑换消耗', exchange_refund: '兑换退回',
  refund_reverse: '退款回收', donate: '爱心捐赠', duration: '公益时长',
  admin_grant: '运营发放',
}
/** 兑换单状态 */
const EX_STATUS_TEXT: Record<number, string> = { 0: '待打款', 1: '已打款', 2: '已拒绝' }

function commissionView(c: CommissionRecordRow) {
  const fmtTime = (t: number) => t ? new Date(t).toISOString().replace('T', ' ').slice(0, 19) : ''
  return {
    id: c.id,
    orderNo: c.orderNo,
    type: c.commissionType,
    typeName: COMMISSION_TYPE_TEXT[c.commissionType] || '佣金',
    shareRole: c.shareRole || '',
    shareRoleText: SHARE_ROLE_TEXT[c.shareRole] || '',
    baseFen: c.baseFen,
    rate: c.rate,
    rateText: (c.rate * 100).toFixed(0) + '%',
    amountFen: c.amountFen,
    amountText: (c.amountFen / 100).toFixed(2),
    status: c.status,
    statusText: COMMISSION_STATUS_TEXT[c.status] || '',
    freezeUntil: c.freezeUntil,
    freezeUntilText: c.freezeUntil ? fmtTime(c.freezeUntil) : '',
    createTime: c.createTime,
    shopId: c.shopId,
    fromUserId: c.fromUserId,
    toUserId: c.toUserId,
    distLevel: c.distLevel,
    fromUserName: maskNickname(db, c.fromUserId),
    toUserName: maskNickname(db, c.toUserId),
  }
}

/** 供页面使用：权限树（避免重复计算） */
export const mockPermissionCodes = flattenPermCodes(PERMISSION_TREE)

/** 捐赠证书视图（与后端 certificate.certView 同口径：品牌/金额/位次 + 状态文案） */
function certViewMock(x: {
  id: number
  certNo: string
  userId: number
  holderName: string
  type: number
  refNo: string
  title: string
  issueTime: string
  status: number
  revokeNote: string
  revokeAdminName: string
  amountText?: string
  partnerSeq?: number | null
  targetName?: string
}) {
  const amountText = x.amountText ?? ''
  const targetName = x.targetName ?? ''
  const seq = x.partnerSeq ?? null
  const name = targetName || '助残公益项目'
  return {
    id: x.id,
    certNo: x.certNo,
    userId: x.userId,
    holderName: x.holderName,
    type: x.type,
    typeText: x.type === 1 ? '捐赠证书' : '',
    refNo: x.refNo,
    title: x.title,
    issueTime: x.issueTime,
    issueDate: String(x.issueTime).slice(0, 10),
    status: x.status,
    statusText: x.status === 1 ? '有效' : '已作废',
    amountText,
    partnerSeq: seq,
    targetName,
    copy: seq && amountText
      ? `你是第 ${seq} 位爱心伙伴，感谢你与乡善集携手，为「${name}」捐赠 ${amountText} 元`
      : (amountText
        ? `感谢你与乡善集携手，为「${name}」捐赠 ${amountText} 元`
        : `感谢你与乡善集携手，为「${name}」捐出一份爱心`),
    brand: { name: '乡善集', logo: '/assets/images/launch-logo.png', slogan: '助残公益 · 乡村振兴' },
    template: { header: '乡善集 · 捐赠证书', footer: '乡善集  颁发', issuer: '乡善集公益', bgImage: '' },
    revokeNote: x.revokeNote,
    revokeAdminName: x.revokeAdminName,
  }
}
