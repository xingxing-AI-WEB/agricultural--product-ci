/**
 * CDP 截图工具（零依赖，Node 原生 WebSocket）
 *
 * 用途：以 mock 模式登录 admin 后按路由批量截图，供与设计稿对比。
 *
 * 关键实现要点（踩过的坑）：
 *  1. mock 的登录在 axios 拦截器里，fetch 打不到接口 → 直接注入 token；
 *     token 格式 = btoa({id:1, ts})，localStorage key = 'xiangzhu_admin__token'（值再 JSON.stringify 一层）。
 *  2. about:blank 上访问 localStorage 会被 SecurityError 拒绝 → 必须先导航到目标站点再注入。
 *  3. 注入后必须 Page.reload，userStore 才会重新读 token。
 *  4. 同文档改 location.hash 不会让 Vue Router 重渲染视图 →
 *     每页开一个新标签页直接加载完整 URL（localStorage 在同一 profile 内共享）。
 *
 * 用法：node shot-cdp.mjs [页面名...]（不传则截全部）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const BASE = 'http://localhost:5199'
const OUT = 'C:\\Users\\EDY\\Desktop\\agricultural--product\\.shots'
const PORT = 9333
const PROFILE = join(tmpdir(), 'chrome-cdp-shots')

const ROUTES = {
  login: '/#/adm',
  dashboard: '/#/dashboard',
  goods: '/#/goods',
  'goods-edit': '/#/goods/edit',
  'banned-words': '/#/goods/banned-words',
  order: '/#/order',
  farmer: '/#/farmer',
  users: '/#/users',
  stores: '/#/stores',
  'pickup-points': '/#/pickup-points',
  freight: '/#/freight',
  fulfill: '/#/fulfill',
  'settlement-config': '/#/fund/settlement-config',
  settlement: '/#/settlement',
  commission: '/#/commission',
  finance: '/#/finance',
  'settlement-audit': '/#/fund/settlement-audit',
  love: '/#/fund/love',
  'love-exchange': '/#/fund/love-exchange',
  donation: '/#/fund/donation',
  duration: '/#/fund/duration',
  'risk-events': '/#/fund/risk-events',
  'story-videos': '/#/content/story-videos',
  video: '/#/content/video',
  cert: '/#/content/cert',
  shoot: '/#/content/shoot',
  'exposure-orders': '/#/content/exposure-orders',
  charity: '/#/charity/projects',
  message: '/#/message',
  role: '/#/system/role',
  admin: '/#/system/admin',
  audit: '/#/system/audit',
  stats: '/#/stats',
  'merchant-dashboard': '/#/merchant/dashboard',
  'merchant-shop': '/#/merchant/shop',
  'merchant-stats': '/#/merchant/stats',
  'merchant-care': '/#/merchant/care',
  'merchant-settlement': '/#/merchant/settlement',
}

const targets = process.argv.slice(2)
const pages = targets.length ? targets : Object.keys(ROUTES)

mkdirSync(OUT, { recursive: true })
if (existsSync(PROFILE)) { try { rmSync(PROFILE, { recursive: true, force: true }) } catch {} }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => {
    ws.onopen = res
    ws.onerror = () => rej(new Error('ws connect failed'))
  })
  let id = 0
  const pending = new Map()
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id
      pending.set(mid, { resolve, reject })
      ws.send(JSON.stringify({ id: mid, method, params }))
    })
  return { send, close: () => ws.close() }
}

function makeEvaluate(cdp) {
  return async (expression) => {
    const r = await cdp.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    })
    if (r.exceptionDetails) return null
    return r.result?.value
  }
}

/** 等待页面渲染稳定：body 文本达到长度门槛且连续两次不变 */
async function waitStable(evaluate, minLen = 150, maxWait = 20000) {
  let last = -1
  let stable = 0
  const step = 400
  for (let t = 0; t < maxWait; t += step) {
    await sleep(step)
    const len = Number(await evaluate('document.body.innerText.length')) || 0
    if (len > minLen && len === last) { if (++stable >= 2) return len }
    else stable = 0
    last = len
  }
  return last
}

async function openTab(url) {
  const tab = await (await fetch(
    `http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }
  )).json()
  return tab
}

// 1) 启动 Chrome
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-crash-reporter',
  '--disable-crashpad', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`, '--hide-scrollbars', '--window-size=1440,900',
  'about:blank',
], { stdio: 'ignore' })

// 2) 等调试端口
let version = null
for (let i = 0; i < 40; i++) {
  await sleep(300)
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`)
    if (r.ok) { version = await r.json(); break }
  } catch {}
}
if (!version) { console.error('Chrome 调试端口未就绪'); chrome.kill(); process.exit(1) }
console.log('Chrome:', version.Browser)

// 3) 先在一个标签页里建立登录态（注入 token + reload）
const bootTab = await openTab(`${BASE}/#/adm`)
const boot = await connect(bootTab.webSocketDebuggerUrl)
await boot.send('Page.enable')
await boot.send('Runtime.enable')
const bootEval = makeEvaluate(boot)
await waitStable(bootEval, 50, 12000)

const token = await bootEval(`
  (() => {
    const t = btoa(JSON.stringify({ id: 1, ts: Date.now() }));
    localStorage.setItem('xiangzhu_admin__token', JSON.stringify(t));
    return localStorage.getItem('xiangzhu_admin__token');
  })()
`)
console.log('注入 token:', String(token))
await boot.send('Page.reload', { ignoreCache: false })
await waitStable(bootEval, 200, 20000)
console.log('登录态就绪, hash =', String(await bootEval('location.hash')))
boot.close()
await fetch(`http://127.0.0.1:${PORT}/json/close/${bootTab.id}`)

// 4) 逐页：先回 about:blank 再导航目标 URL，强制全新文档加载
//    （同文档改 hash 不会触发 SPA 重渲染，这是最可靠的切换方式；
//      localStorage 在同一 profile 内跨标签/跨导航共享，登录态不会丢）
for (const name of pages) {
  const path = ROUTES[name]
  if (!path) { console.log('SKIP 未知:', name); continue }

  // 回空白页，确保下一次导航是完整文档加载
  await boot.send('Page.navigate', { url: 'about:blank' })
  await sleep(300)
  await boot.send('Page.navigate', { url: `${BASE}${path}` })
  await waitStable(bootEval, 200, 20000)

  const hash = String(await bootEval('location.hash'))
  const want = path.replace(/^\/#/, '')
  if (!hash.replace(/^#/, '').startsWith(want)) {
    console.log(`⚠ ${name} 路由不符: 期望 ${want}, 实际 ${hash}`)
  }
  const shot = await boot.send('Page.captureScreenshot', { format: 'png' })
  const buf = Buffer.from(shot.data, 'base64')
  writeFileSync(join(OUT, `${name}.png`), buf)
  console.log(`OK   ${name.padEnd(20)} ${Math.round(buf.length / 1024)}KB  hash=${hash}`)
}

boot.close()
chrome.kill()
await sleep(500)
console.log('完成，共', pages.length, '页')
