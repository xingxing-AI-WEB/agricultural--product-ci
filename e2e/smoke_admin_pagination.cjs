/**
 * P2-10 运营端大数据分页全量加载回归。
 * 通过 Playwright 路由拦截 farmer/list，返回 250 条 / 每页 100 条，
 * 验证商品编辑页全量加载会请求第 1、2、3 页。
 *
 * 前置：与 smoke_merchant_ui.cjs 相同的 admin-ui CI 环境。
 */
const { chromium } = require('playwright')

const BASE = process.env.ADMIN_SMOKE_BASE || 'http://localhost:5173'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
let fail = 0
function check(label, ok, extra) {
  if (ok) {
    pass += 1
    console.log('  ✅ ' + label)
  } else {
    fail += 1
    console.log('  ❌ ' + label + (extra ? '（' + extra + '）' : ''))
  }
}

async function main() {
  const browser = await chromium.launch(Object.assign({
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  }, process.env.PLAYWRIGHT_CHROME_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } : {}))
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 980 } })
    const page = await context.newPage()
    const farmerPages = []

    await page.route('**/api/admin/farmer/list**', async (route) => {
      const u = new URL(route.request().url())
      const pageNum = Number(u.searchParams.get('pageNum') || 1)
      farmerPages.push(pageNum)
      const total = 250
      const pageSize = Number(u.searchParams.get('pageSize') || 100)
      const start = (pageNum - 1) * pageSize
      const list = Array.from({ length: Math.max(0, Math.min(pageSize, total - start)) }, (_, i) => ({
        farmerId: start + i + 1,
        name: '分页农户' + (start + i + 1),
        certStatus: 1,
      }))
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ code: 0, message: 'ok', data: { list, total, pageNum, pageSize } }),
      })
    })

    await page.goto(BASE + '/#/adm', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.submit', { timeout: 15000 })
    await page.getByPlaceholder('请输入登录账号').fill('superadmin')
    await page.getByPlaceholder('请输入密码').fill('123456')
    await page.click('.submit')
    await page.waitForFunction(() => location.hash.indexOf('/dashboard') > -1, undefined, { timeout: 20000 })

    await page.evaluate(() => { location.hash = '#/goods/edit' })
    const deadline = Date.now() + 20000
    while (Date.now() < deadline && !(farmerPages.includes(1) && farmerPages.includes(2) && farmerPages.includes(3))) {
      await wait(300)
    }
    const unique = Array.from(new Set(farmerPages)).sort((a, b) => a - b)
    check('商品编辑页触发 farmer/list 第 1/2/3 页全量分页', unique.includes(1) && unique.includes(2) && unique.includes(3), 'pages=' + unique.join(','))
    check('farmer/list 请求页码覆盖 250 条数据所需分页', unique.length >= 3, 'pages=' + unique.join(','))

    console.log('\n' + (fail === 0 ? '✅ P2-10 全部分页全量加载断言通过（' + pass + ' 项）' : '❌ P2-10 失败 ' + fail + ' 项') + '\n')
    process.exitCode = fail > 0 ? 1 : 0
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error('[FAIL] ' + (e && e.message))
  process.exit(1)
})
if (fail > 0) process.exitCode = 1
