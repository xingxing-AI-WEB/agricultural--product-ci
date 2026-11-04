/**
 * 首页故事画面层渲染检查（纯静态，不需要开发者工具）
 *
 * 为什么需要：首页画面层是 wx:if / wx:elif / wx:else 的**兄弟链**，
 * 中间插入任何带 wx:if 的节点都会把链打断 —— 后面的 wx:elif 会认它当链头，
 * 结果「视频分支」下图片层照样渲染，图片覆盖在 video 上，
 * 表现就是「明明配了视频，看到的却全是图片」（2026-11-04 客户反馈，即此坑）。
 *
 * 这类错误 WXML 不报错、编译也过，只有真机肉眼能发现，所以用脚本把
 * 每种数据情形下「到底渲染了哪一层」直接算出来。
 *
 * 用法：node wx-app/tools/check_story_layers.js
 */

const fs = require('fs')
const path = require('path')

const WXML = path.join(__dirname, '..', 'pages', 'home', 'index.wxml')
const lines = fs.readFileSync(WXML, 'utf8').split(/\r?\n/)

/** 画面层 = story 容器内、遮罩之前的那些并列节点 */
const startIdx = lines.findIndex((l) => l.indexOf('class="story"') > -1)
const endIdx = lines.findIndex((l) => l.indexOf('class="story-veil"') > -1)
if (startIdx < 0 || endIdx < 0) {
  console.error('[FAIL] 找不到故事画面层，请检查 index.wxml 结构')
  process.exit(1)
}

/** 把多行标签压成一行，便于解析属性（多行 <!-- --> 注释要整段跳过，否则会被当成标签内容） */
const segments = []
let buf = ''
let inComment = false
for (let i = startIdx; i < endIdx; i++) {
  const text = lines[i].trim()
  if (!text) continue
  if (inComment) {
    if (text.indexOf('-->') > -1) inComment = false
    continue
  }
  const commentAt = text.indexOf('<!--')
  if (commentAt > -1) {
    if (text.indexOf('-->', commentAt) === -1) inComment = true
    continue
  }
  buf += ' ' + text
  if (text.indexOf('>') > -1) {
    segments.push(buf.trim())
    buf = ''
  }
}

const nodes = []
segments.forEach((seg) => {
  if (seg.indexOf('</') === 0) return                       // 闭合标签
  const tag = (seg.match(/^<([a-zA-Z-]+)/) || [])[1]
  if (!tag) return
  const cls = (seg.match(/class="([^"]*)"/) || [])[1] || ''
  if (cls.trim() === 'story') return                        // 容器自身（wx:else），不是画面层
  const cond = (seg.match(/wx:(if|elif|else)(?:="([^"]*)")?/) || [])
  nodes.push({
    tag,
    cls,
    kind: cond[1] || '',          // if / elif / else / ''
    expr: cond[2] ? cond[2].replace(/^\{\{|\}\}$/g, '').trim() : '',
  })
})

/**
 * 按 WXML 规则建链：wx:if 开新链，wx:elif / wx:else 只能在**紧邻**上一节点属于同链时接上；
 * 遇到无条件属性节点就断链（下一个 elif 会被当成新链头 —— 这正是 bug 的成因）。
 */
const chains = []
let current = null
const broken = []
nodes.forEach((n) => {
  if (n.kind === 'if') {
    current = [n]
    chains.push(current)
    return
  }
  if (n.kind === 'elif' || n.kind === 'else') {
    if (current) {
      current.push(n)
    } else {
      broken.push(n)
    }
    return
  }
  current = null
})

const cases = [
  { name: '曝光卡（有图）', data: { videoOn: false, videoLoading: false, current: { cardType: 'exposure', image: '/x.jpg', coverImage: '/c.jpg' } } },
  { name: '故事卡（有视频，加载中）', data: { videoOn: true, videoLoading: true, current: { cardType: 'story', coverImage: '/c.jpg', videoUrl: 'http://a/b.mp4' } } },
  { name: '故事卡（有视频，已起播）', data: { videoOn: true, videoLoading: false, current: { cardType: 'story', coverImage: '/c.jpg', videoUrl: 'http://a/b.mp4' } } },
  { name: '故事卡（无视频，有主图）', data: { videoOn: false, videoLoading: false, current: { cardType: 'story', coverImage: '/c.jpg' } } },
  { name: '故事卡（无视频，无主图）', data: { videoOn: false, videoLoading: false, current: { cardType: 'story' } } },
]

/** 求值：条件表达式是纯 JS，直接放进沙箱跑 */
function evalExpr(expr, data) {
  if (!expr) return true
  try {
    // eslint-disable-next-line no-new-func
    return !!new Function('d', 'with (d) { return (' + expr + ') }')(data)
  } catch (e) {
    return false
  }
}

console.log('')
console.log('画面层条件链：' + chains.map((c) => c.map((n) => n.tag + (n.cls ? '.' + n.cls.split(' ')[0] : '')).join(' → ')).join('  |  '))
if (broken.length) {
  console.log('  ⚠️ 有 ' + broken.length + ' 个 wx:elif/else 没接上任何链（会成为独立节点）')
}

let bad = 0
cases.forEach((c) => {
  const rendered = []
  chains.forEach((chain) => {
    for (let i = 0; i < chain.length; i++) {
      const n = chain[i]
      let hit = false
      if (n.kind === 'if') hit = evalExpr(n.expr, c.data)
      else if (n.kind === 'elif') hit = evalExpr(n.expr, c.data) && !chain.slice(0, i).some((p) => evalExpr(p.expr, c.data))
      else hit = !chain.slice(0, i).some((p) => evalExpr(p.expr, c.data))
      if (hit) {
        rendered.push(n.tag + (n.cls ? '[' + n.cls.split(' ')[0] + ']' : ''))
        break
      }
    }
  })
  // 画面基底（图 / 视频）只能有一个；video-loading 是叠在视频上的占位，不算冲突
  const base = rendered.filter((r) => /story-img|story-video/.test(r))
  const overlay = rendered.filter((r) => /video-loading/.test(r))
  const ok = base.length === 1
  if (!ok) bad++
  const overlayText = overlay.length ? '（叠加占位：' + overlay.join(' + ') + '）' : ''
  console.log('  ' + (ok ? '✅' : '❌') + ' ' + c.name.padEnd(22) + ' 渲染：' + (base.join(' + ') || '(无画面层)') + overlayText)
})

console.log('')
if (bad) {
  console.log('❌ ' + bad + ' 种情形渲染了多个/零个画面层 —— 条件链被拆断了，视频会被图片盖住。')
  process.exit(1)
}
console.log('✅ 全部情形都只渲染一个画面层（图片与视频不会互相覆盖）。')
