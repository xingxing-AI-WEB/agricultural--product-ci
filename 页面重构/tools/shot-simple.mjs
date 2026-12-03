/**
 * 简化版截图脚本：单标签页 + about:blank 中转，带超时保护
 * 用法：node shot-simple.mjs [页面名...]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const BASE = 'http://localhost:5199'
const OUT = 'C:\\Users\\EDY\\Desktop\\agricultural--product\\.shots'
const PORT = 9334
const PROFILE = join(tmpdir(), 'chrome-shots-simple')

const ROUTES = {
  dashboard: '/#/dashboard', goods: '/#/goods', 'goods-edit': '/#/goods/edit',
  'banned-words': '/#/goods/banned-words', order: '/#/order', farmer: '/#/farmer',
  users: '/#/users', stores: '/#/stores', 'pickup-points': '/#/pickup-points',
  freight: '/#/freight', fulfill: '/#/fulfill',
  'settlement-config': '/#/fund/settlement-config', settlement: '/#/settlement',
  commission: '/#/commission', finance: '/#/finance',
  'settlement-audit': '/#/fund/settlement-audit', love: '/#/fund/love',
  'love-exchange': '/#/fund/love-exchange', donation: '/#/fund/donation',
  duration: '/#/fund/duration', 'risk-events': '/#/fund/risk-events',
  'story-videos': '/#/content/story-videos', video: '/#/content/video',
  cert: '/#/content/cert', shoot: '/#/content/shoot',
  'exposure-orders': '/#/content/exposure-orders', charity: '/#/charity/projects',
  message: '/#/message', role: '/#/system/role', admin: '/#/system/admin',
  audit: '/#/system/audit', stats: '/#/stats',
  'merchant-dashboard': '/#/merchant/dashboard', 'merchant-shop': '/#/merchant/shop',
  'merchant-stats': '/#/merchant/stats', 'merchant-care': '/#/merchant/care',
  'merchant-settlement': '/#/merchant/settlement',
  login: '/#/adm', e403: '/#/403',
  'love-rules': '/#/fund/love-rules',
  'content-audit': '/#/content/audit',
  'platform-settings': '/#/system/platform-settings',
}

const targets = process.argv.slice(2)
const pages = targets.length ? targets : Object.keys(ROUTES)

mkdirSync(OUT, { recursive: true })
if (existsSync(PROFILE)) { try { rmSync(PROFILE, { recursive: true, force: true }) } catch {} }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws failed')) })
  let id = 0
  const pending = new Map()
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id)
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result)
    }
  }
  return {
    send: (method, params = {}) => new Promise((resolve, reject) => {
      const mid = ++id; pending.set(mid, { resolve, reject })
      ws.send(JSON.stringify({ id: mid, method, params }))
    }),
    close: () => ws.close(),
  }
}

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-crash-reporter',
  '--disable-crashpad', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`, '--hide-scrollbars', '--window-size=1440,900',
  'about:blank',
], { stdio: 'ignore' })

let ver = null
for (let i = 0; i < 50; i++) {
  await sleep(300)
  try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) { ver = await r.json(); break } } catch {}
}
if (!ver) { console.error('Chrome 未就绪'); chrome.kill(); process.exit(1) }
console.log('Chrome:', ver.Browser.split('/')[0])

// 获取已存在的标签页（Chrome 启动时自带 about:blank）
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
if (!page) { console.error('无可用标签页'); chrome.kill(); process.exit(1) }
const cdp = await connect(page.webSocketDebuggerUrl)
await cdp.send('Page.enable')
await cdp.send('Runtime.enable')
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

const ev = async (expr) => {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  return r.exceptionDetails ? null : r.result?.value
}

// 建立登录态
await cdp.send('Page.navigate', { url: `${BASE}/#/adm` })
await sleep(4000)
console.log('token 注入:', String(await ev(`(() => { const t = btoa(JSON.stringify({id:1,ts:Date.now()})); localStorage.setItem('xiangzhu_admin__token', JSON.stringify(t)); return t; })()`)))
await cdp.send('Page.reload', { ignoreCache: false })
await sleep(5000)
console.log('登录后 hash:', String(await ev('location.hash')))

// 逐页截图（单标签，回 about:blank 中转）
/** 轮询等待页面内容渲染稳定（body 文本超过门槛且连续两次不变） */
async function waitStable(minLen = 150, maxMs = 30000) {
  let last = -1, stable = 0
  for (let t = 0; t < maxMs; t += 400) {
    await sleep(400)
    const len = Number(await ev('document.body.innerText.length')) || 0
    // 侧栏菜单本身就有 ~600 字，单看长度会误判；
    // 额外要求「内容区有面板/表格」才算真的渲染完
    const hasBody = Number(await ev(`document.querySelectorAll('.panel, .el-table, .page-head').length`)) || 0
    if (len > minLen && hasBody > 0 && len === last) { if (++stable >= 2) return len }
    else stable = 0
    last = len
  }
  return last
}

for (const name of pages) {
  const path = ROUTES[name]
  if (!path) { console.log('SKIP', name); continue }
  await cdp.send('Page.navigate', { url: 'about:blank' })
  await sleep(250)
  await cdp.send('Page.navigate', { url: `${BASE}${path}` })
  const finalLen = await waitStable(150, 25000)
  const hash = String(await ev('location.hash'))
  const want = path.replace(/^\/#/, '')
  const ok = hash.replace(/^#/, '').startsWith(want)
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const buf = Buffer.from(shot.data, 'base64')
  writeFileSync(join(OUT, `${name}.png`), buf)
  console.log(`${ok ? 'OK ' : '⚠  '} ${name.padEnd(20)} ${Math.round(buf.length / 1024)}KB  len=${finalLen}  hash=${hash}`)
}

cdp.close()
chrome.kill()
console.log('完成')
process.exit(0)
