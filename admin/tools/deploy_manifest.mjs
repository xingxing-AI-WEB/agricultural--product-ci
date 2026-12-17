/**
 * 发布包完整性校验 + 清单生成（2026-12-14）
 *
 * 目的：把 admin/dist 变成「可交付、可核对」的发布物 ——
 *   ① index.html 引用的每个 asset 都真实存在（缺一个前端就白屏）
 *   ② 产物里没有 sourcemap / .map 泄漏（生产不该带）
 *   ③ 生成 SHA256 清单，部署后可比对是否同一份包
 *
 * 只读 dist，写清单到 admin/dist/DEPLOY_MANIFEST.txt。
 * 用法：node tools/deploy_manifest.mjs
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const dist = path.join(root, 'dist')
const failures = []

if (!fs.existsSync(dist)) {
  console.error('[FAIL] 缺少 admin/dist，请先执行 npm run build')
  process.exit(1)
}

const indexFile = path.join(dist, 'index.html')
if (!fs.existsSync(indexFile)) {
  console.error('[FAIL] 缺少 admin/dist/index.html')
  process.exit(1)
}
const index = fs.readFileSync(indexFile, 'utf8')

/* ① index.html 引用的资源必须都在 */
const refs = []
for (const m of index.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) refs.push(m[1])
for (const m of index.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) refs.push(m[1])
const uniqRefs = [...new Set(refs)]
uniqRefs.forEach((ref) => {
  const p = path.join(dist, ref.replace(/^\/+/, ''))
  if (!fs.existsSync(p)) failures.push('index.html 引用的资源缺失：' + ref)
})

/* ② 不该有 sourcemap */
const all = []
;(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full)
    else all.push(full)
  }
})(dist)
const maps = all.filter((f) => f.endsWith('.map'))
if (maps.length) failures.push('发布包包含 ' + maps.length + ' 个 sourcemap（生产不应带）')

/* ③ 清单 */
const rows = all
  .filter((f) => !f.endsWith('DEPLOY_MANIFEST.txt'))
  .map((f) => {
    const buf = fs.readFileSync(f)
    return {
      rel: path.relative(dist, f).replace(/\\/g, '/'),
      size: buf.length,
      sha: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16),
    }
  })
  .sort((a, b) => a.rel.localeCompare(b.rel))

const totalBytes = rows.reduce((s, r) => s + r.size, 0)
const lines = [
  '# admin 生产发布包清单',
  '# 生成时间: ' + new Date().toISOString(),
  '# 文件数: ' + rows.length + '  总大小: ' + (totalBytes / 1024 / 1024).toFixed(2) + ' MB',
  '# 校验：部署后用 sha256 前 16 位比对，不一致说明不是同一份包',
  '',
  'sha256(16)       size       path',
]
rows.forEach((r) => {
  lines.push(r.sha.padEnd(17) + String(r.size).padEnd(11) + r.rel)
})
const outFile = path.join(dist, 'DEPLOY_MANIFEST.txt')
fs.writeFileSync(outFile, lines.join('\n'), 'utf8')

console.log('manifest: ' + path.relative(root, outFile))
console.log('文件数: ' + rows.length + '，总大小: ' + (totalBytes / 1024 / 1024).toFixed(2) + ' MB')
console.log('index.html 引用资源: ' + uniqRefs.length + ' 个，全部存在: ' + (uniqRefs.length > 0 && failures.filter((f) => f.includes('缺失')).length === 0))

/* 关键产物抽查 */
const entryRef = uniqRefs.find((r) => /\/assets\/index-.*\.js$/.test(r))
if (entryRef) {
  const entryPath = path.join(dist, entryRef.replace(/^\/+/, ''))
  const entry = fs.readFileSync(entryPath, 'utf8')
  console.log('入口 chunk: ' + entryRef + ' (' + (entry.length / 1024).toFixed(1) + ' KB)')
  console.log('  · 含生产 API 域名: ' + entry.includes('https://xsj.xingxingjob.com/api'))
  /*
   * 只判「开发用的接口基地址」是否被打进生产包（127.0.0.1:8080 / localhost:8080）。
   * 不能用 /localhost/ 泛匹配 —— axios 自带一句
   *   window.location.href || "http://localhost"
   * 属于库内兜底常量，任何 axios 产物里都有，泛匹配会恒假红（已实测）。
   */
  const devBase = /127\.0\.0\.1:8080|localhost:8080/.test(entry)
  console.log('  · 含开发接口基地址: ' + devBase)
  if (devBase) failures.push('入口 chunk 含开发接口基地址（127.0.0.1:8080 / localhost:8080）')
}

if (failures.length) {
  failures.forEach((f) => console.error('[FAIL] ' + f))
  process.exit(1)
}
console.log('\n发布包完整性校验通过 ✅')