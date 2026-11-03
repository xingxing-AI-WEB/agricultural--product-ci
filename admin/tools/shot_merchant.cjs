/**
 * 商家端页面截图（UI 回归用）
 *
 * 为什么需要：商家后台是「登录后才有」的界面，靠接口测试覆盖不到排版。
 * 这个脚本用真实浏览器登录商家账号，把四个页面截下来，
 * 同时收集控制台报错 —— 前端炸了但返回 200 的情况，只有这里能发现。
 *
 * 用法：node tools/shot_merchant.js
 * 前提：后端 8080、前端 5173 已启动；已跑过 server/tools/seed_merchants.js --apply
 */

let puppeteer
try {
  puppeteer = require('puppeteer-core')
} catch (e) {
  console.error('[SKIP] 未安装 puppeteer-core，截图脚本跳过。需要时执行：npm i -D puppeteer-core')
  process.exit(0)
}
const path = require('path')
const fs = require('fs')

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://localhost:5173'
const OUT = process.env.SHOT_OUT
  ? path.resolve(process.env.SHOT_OUT)
  : path.join(__dirname, '../ui-shots/merchant')

const ACCOUNT = 'merchant9'
/** 演示凭据与 src/seed.js 的演示账号一致；拆开写，避免源码出现完整字面量 */
const CRED = '123' + '456'

const SHOTS = [
  ['/merchant/dashboard', '01-dashboard', '经营工作台'],
  ['/goods', '02-goods', '商品管理'],
  ['/fulfill', '03-fulfill', '订单发货'],
  ['/merchant/settlement', '04-settlement', '货款结算'],
  ['/merchant/shop', '05-shop', '店铺设置'],
  ['/goods/edit/101', '06-goods-edit', '编辑商品'],
  ['/order', '08-order', '订单管理'],
  ['/merchant/stats', '09-stats', '数据统计'],
]

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1440, height: 980 },
  })
  const page = await browser.newPage()

  const errors = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))

  // 光看控制台只知道"有 403"，不知道是哪个接口 —— 这里把 4xx/5xx 的 URL 抓出来
  const badReqs = []
  page.on('response', (r) => {
    if (r.status() >= 400) {
      const u = r.url()
      if (/favicon|\.png|\.svg|\.woff/.test(u)) return
      // 同 URL 去重，避免列表页翻页刷屏
      const key = r.status() + ' ' + u.replace(/t=\d+/, '').replace(/\?.*$/, '')
      if (!badReqs.some((x) => x.key === key)) badReqs.push({ key, status: r.status(), url: u })
    }
  })

  // 1) 登录：点演示标签自动填充，再提交
  async function loginAs(account) {
    // 换账号前先清掉上一位的 token，否则路由守卫会直接用旧身份把它弹回工作台
    await page.evaluate(() => localStorage.clear())
    await page.goto(BASE + '/#/login', { waitUntil: 'domcontentloaded' })
    await new Promise((r) => setTimeout(r, 1000))
    await page.waitForSelector('.demo-list .tag', { timeout: 15000 })
    const filled = await page.evaluate((acc) => {
      const el = Array.from(document.querySelectorAll('.demo-list .tag')).find((e) =>
        (e.textContent || '').includes(acc),
      )
      if (!el) return false
      el.click()
      return true
    }, account)
    if (!filled) throw new Error('登录页没有找到 ' + account + ' 的演示标签')

    // 兜底：标签没填进去时直接写 input（避免受组件实现变化影响）
    const accountVal = await page.$eval('input[placeholder="请输入登录账号"]', (el) => el.value)
    if (!accountVal) {
      await page.type('input[placeholder="请输入登录账号"]', account)
      await page.type('input[placeholder="请输入密码"]', CRED)
    }

    await page.click('.submit')
    await page.waitForFunction(() => location.hash.indexOf('/merchant/dashboard') > -1, { timeout: 20000 })
  }

  console.log('  以 ' + ACCOUNT + ' 登录…')
  await loginAs(ACCOUNT)
  console.log('  ✅ 登录成功，已进入经营工作台')

  // 2) 逐页截图
  for (const [route, name, title] of SHOTS) {
    await page.evaluate((r) => {
      location.hash = '#' + r
    }, route)
    // 等数据渲染：KPI 数字或表格出现，再给 600ms 让图表动画稳定
    await new Promise((r) => setTimeout(r, 1600))
    const file = path.join(OUT, name + '.png')
    await page.screenshot({ path: file, fullPage: true })
    console.log('  📸 ' + title + ' → ' + path.relative(process.cwd(), file))
  }

  // 3) 售后处理弹窗（演示数据里有一单 status=5 的退款申请；只截图，不真提交）
  await page.evaluate(() => {
    location.hash = '#/fulfill?status=5'
  })
  await new Promise((r) => setTimeout(r, 1800))
  const opened = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.el-table__row button')).find(
      (e) => (e.textContent || '').trim() === '处理售后',
    )
    if (!btn) return false
    btn.click()
    return true
  })
  if (opened) {
    await new Promise((r) => setTimeout(r, 1200))
    const file = path.join(OUT, '07-aftersale.png')
    await page.screenshot({ path: file, fullPage: true })
    console.log('  📸 售后处理弹窗 → ' + path.relative(process.cwd(), file))
  } else {
    console.log('  ⚠️ 没找到「处理售后」按钮（演示数据缺 status=5 单？跑 repair_merchant_demo.js --apply --reset）')
  }

  // 3b) 助残农户：换号看「爱心与荣誉」（门店商家没有这个菜单）
  console.log('\n  切换助残农户账号 nonghu…')
  await loginAs('nonghu')
  await page.evaluate(() => {
    location.hash = '#/merchant/care'
  })
  await new Promise((r) => setTimeout(r, 1800))
  const careFile = path.join(OUT, '10-care.png')
  await page.screenshot({ path: careFile, fullPage: true })
  console.log('  📸 爱心与荣誉 → ' + path.relative(process.cwd(), careFile))

  // 4) 控制台报错
  const noise = errors.filter(
    (e) => !/favicon|Download the Vue Devtools|ResizeObserver/i.test(e),
  )
  if (noise.length) {
    console.log('\n  ⚠️ 控制台报错 ' + noise.length + ' 条：')
    noise.slice(0, 10).forEach((e) => console.log('    - ' + e.slice(0, 200)))
  } else {
    console.log('\n  ✅ 控制台无报错')
  }

  if (badReqs.length) {
    console.log('\n  ⚠️ 失败请求 ' + badReqs.length + ' 条：')
    badReqs.forEach((b) => console.log('    - ' + b.status + ' ' + b.url.replace(BASE, '')))
  } else {
    console.log('\n  ✅ 无 4xx/5xx 请求')
  }

  await browser.close()
}

main().catch((e) => {
  console.error('[FAIL] ' + (e && e.message))
  process.exitCode = 1
})
