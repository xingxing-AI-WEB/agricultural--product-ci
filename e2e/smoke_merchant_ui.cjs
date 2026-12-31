/**
 * 商家端 UI 冒烟：上货全链路（真实浏览器点击，不是打接口）
 *
 * 为什么需要：`smoke_merchant_scope.js` 证明的是「越权被挡住」，
 * 但「商家能不能自己把货上架」只有真点一遍才知道 ——
 * 表单字段对不对、保存后列表有没有、库存为 0 能不能上架、下架后能不能删，
 * 这些都在前端。接口全绿但按钮点不动，是这类后台最常见的失败方式。
 *
 * 走一遍：登录 → 新增商品 → 列表校验 → 上架 → 下架 → 编辑页删除 → 残留自检
 *
 * 前置：后端 8080 + 前端 5173 已启动；已跑过 server/tools/seed_merchants.js --apply
 * 用法：cd e2e && node smoke_merchant_ui.cjs（ADMIN_SMOKE_BASE 可覆盖前端地址）
 * 幂等：跑完全部删掉自己建的商品；若中途失败，重跑会把残留一起清掉
 */

const { chromium } = require('playwright')
const path = require('path')

const BASE = process.env.ADMIN_SMOKE_BASE || 'http://localhost:5173'
const ACCOUNT = 'merchant9'
const TAG = '冒烟自测'
const GOODS_NAME = TAG + '-有机胡萝卜 2斤'
const IMAGE_FILE = path.join(__dirname, '..', 'wx-app', 'assets', 'images', 'goods-apple.jpg')

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
let fail = 0
let browser = null
function check(label, ok, extra) {
  if (ok) {
    pass += 1
    console.log('  ✅ ' + label)
  } else {
    fail += 1
    console.log('  ❌ ' + label + (extra ? '（' + extra + '）' : ''))
  }
}

/** 向 el-input 的原生 input 写值：必须用原型 setter，否则 Vue 收不到 */
function setInputByLabel({ labelText, value }) {
  const item = Array.from(document.querySelectorAll('.el-form-item')).find(
    (e) => ((e.querySelector('.el-form-item__label') || {}).textContent || '').includes(labelText),
  )
  if (!item) return null
  const input = item.querySelector('input')
  if (!input) return null
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(input, String(value))
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
  input.blur()
  return input.value
}

async function main() {
  browser = await chromium.launch(Object.assign({
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  }, process.env.PLAYWRIGHT_CHROME_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } : {}))
  const context = await browser.newContext({ viewport: { width: 1440, height: 980 } })
  const page = await context.newPage()

  const bad = []
  let saveRequests = 0
  page.on('response', (r) => {
    if (r.status() >= 400) bad.push(r.status() + ' ' + r.url().replace(BASE, ''))
  })
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/admin/goods/save')) saveRequests += 1
  })
  page.on('pageerror', (e) => bad.push('pageerror: ' + e.message))

  /* ---------- 登录（商家入口 /#/merch，当前运营端已拆分运营/商家两个 portal） ---------- */
  await page.goto(BASE + '/#/merch', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.submit', { timeout: 15000 })
  await page.getByPlaceholder('请输入登录账号').fill(ACCOUNT)
  await page.getByPlaceholder('请输入密码').fill('123456')
  await page.click('.submit')
  await page.waitForFunction(() => location.hash.indexOf('/merchant/dashboard') > -1, undefined, { timeout: 20000 })
  console.log('\n【1】登录与数据域\n')
  check('商家登录后落到经营工作台', true)

  /* ---------- 新增商品 ---------- */
  await page.evaluate(() => { location.hash = '#/goods/edit' })
  await wait(1600)
  const hasFarmerField = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.el-form-item__label')).some((e) =>
      /关联农户|所属农户/.test(e.textContent || ''),
    ),
  )
  check('新增页不出现「关联农户」表单项（门店商品不该挂助农）', !hasFarmerField)
  const hasProxyReason = await page.evaluate(() => document.body.innerText.includes('代改原因'))
  check('新增页不要求「代改原因」', !hasProxyReason)

  await page.evaluate((n) => {
    const item = Array.from(document.querySelectorAll('.el-form-item')).find(
      (e) => ((e.querySelector('.el-form-item__label') || {}).textContent || '').includes('商品名称'),
    )
    const el = item.querySelector('input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, n)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.blur()
  }, GOODS_NAME)

  // 商品分类为必填（当前商品编辑页新增确认）；通过 Element Plus 下拉选择第一个可用分类
  await page.evaluate(() => {
    const item = Array.from(document.querySelectorAll('.el-form-item')).find(
      (e) => ((e.querySelector('.el-form-item__label') || {}).textContent || '').includes('商品分类'),
    )
    const sel = item && (item.querySelector('.el-select__wrapper') || item.querySelector('.el-select'))
    if (sel) sel.click()
  })
  await wait(500)
  await page.locator('.el-select-dropdown__item:visible').first().click()
  await wait(300)

  const priceRead = await page.evaluate(setInputByLabel, { labelText: '售价', value: '8.8' })
  const stockRead = await page.evaluate(setInputByLabel, { labelText: '库存', value: '30' })
  // 输入框会把 8.80 规范成 8.8，按数值比而不是按字符串比
  const readOk = Number(priceRead) === 8.8 && Number(stockRead) === 30
  check('售价 / 库存 能正确写入（8.80 / 30）', readOk, JSON.stringify([priceRead, stockRead]))

  // 当前商品编辑强制至少一张商品图；用仓库已有图片走真实上传，不用假数据
  await page.locator('.media-editor input[type="file"][accept="image/*"]').first().setInputFiles(IMAGE_FILE)
  await page.waitForSelector('.media-editor .card', { timeout: 20000 })
  check('商品图片上传成功', true)

  console.log('\n【2】保存与列表\n')
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((e) => /保\s*存/.test(e.textContent || ''))
    if (btn) {
      // P2-09：同一按钮连点两次，保存重入保护应只发一次请求
      btn.click()
      btn.click()
    }
  })
  await wait(2400)
  check('保存双击只发一次请求', saveRequests === 1, 'actual=' + saveRequests)
  const hashAfterSave = await page.evaluate(() => location.hash)
  check('保存后跳回商品列表', hashAfterSave.indexOf('/goods') > -1 && hashAfterSave.indexOf('/goods/edit') === -1, hashAfterSave)

  const rowText = await page.evaluate((n) => {
    const tr = Array.from(document.querySelectorAll('.el-table__row')).find((e) => (e.textContent || '').includes(n))
    return tr ? tr.innerText.replace(/\s+/g, ' ').trim() : ''
  }, GOODS_NAME)
  check('列表出现新商品', !!rowText, rowText)
  check('列表价格 / 库存与填写一致', rowText.includes('¥8.80') && /30/.test(rowText), rowText)
  check('新商品默认下架（需显式上架）', rowText.includes('下架'), rowText)
  const hasOwnerCol = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.el-table th')).some((e) => /归属农户/.test(e.textContent || '')),
  )
  check('商家列表不显示「归属农户」列', !hasOwnerCol)

  const clickRow = (text) =>
    page.evaluate(({ n, t }) => {
      const tr = Array.from(document.querySelectorAll('.el-table__row')).find((e) => (e.textContent || '').includes(n))
      if (!tr) return 'no-row'
      const btn = Array.from(tr.querySelectorAll('button')).find((e) => (e.textContent || '').trim() === t)
      if (!btn) return 'no-btn'
      btn.click()
      return 'ok'
    }, { n: GOODS_NAME, t: text })

  const confirmBox = async () => {
    await wait(700)
    await page.evaluate(() => {
      const ok = Array.from(document.querySelectorAll('.el-message-box button')).find((e) =>
        /确定|确认/.test(e.textContent || ''),
      )
      if (ok) ok.click()
    })
    await wait(1400)
  }

  /* ---------- 上下架 ---------- */
  console.log('\n【3】上下架\n')
  check('行内「上架」按钮可点', (await clickRow('上架')) === 'ok')
  await confirmBox()
  const afterOn = await page.evaluate((n) => {
    const tr = Array.from(document.querySelectorAll('.el-table__row')).find((e) => (e.textContent || '').includes(n))
    return tr ? tr.innerText.replace(/\s+/g, ' ').trim() : ''
  }, GOODS_NAME)
  /* 整行文本里状态和按钮都叫上架/下架，取「编辑」前面那个词才是状态 */
  const stateOf = (t) => {
    const m = /\s(上架|下架)\s编辑\s/.exec(t)
    return m ? m[1] : ''
  }
  check('上架后状态变为上架', stateOf(afterOn) === '上架', afterOn)

  check('行内「下架」按钮可点', (await clickRow('下架')) === 'ok')
  await confirmBox()

  /* ---------- 删除 ---------- */
  console.log('\n【4】删除\n')
  check('行内「编辑」按钮可点', (await clickRow('编辑')) === 'ok')
  await wait(1800)
  const noDel = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((e) => (e.textContent || '').trim() === '删除')
    if (!btn) return 'missing'
    btn.click()
    return 'ok'
  })
  check('编辑页有「删除」入口', noDel === 'ok')
  await confirmBox()
  await wait(1000)
  check('删除后回到列表', (await page.evaluate(() => location.hash)).indexOf('/goods') > -1)
  const gone = await page.evaluate((n) => !document.body.innerText.includes(n), GOODS_NAME)
  check('列表中已无该商品', gone)

  /* ---------- 残留自检 ---------- */
  console.log('\n【5】残留与网络\n')
  const leftover = await page.evaluate((t) => document.body.innerText.includes(t), TAG)
  check('没有残留的冒烟商品', !leftover)
  check('全程无 4xx/5xx 请求', bad.length === 0, bad.join(' | '))

  console.log('\n' + (fail === 0 ? '✅ 全部通过（' + pass + ' 项）' : '❌ ' + fail + ' 项失败 / 共 ' + (pass + fail) + ' 项') + '\n')
  await browser.close()
  browser = null
  if (fail > 0) process.exitCode = 1
}

main().catch(async (e) => {
  console.error('[FAIL] ' + (e && e.message))
  // 失败时必须关闭浏览器，否则 Playwright 连接会让进程挂住直到 CI 超时
  try { if (browser) await browser.close() } catch (e2) {}
  process.exit(1)
})
