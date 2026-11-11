/**
 * 生产后台构建守卫。
 *
 * 防止两类已经发生过的问题：
 *   1. 明确下线的运营入口被重新加回菜单；
 *   2. 生产包误打进 localhost / 127.0.0.1 接口地址。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const indexFile = path.join(dist, 'index.html')

if (!fs.existsSync(indexFile)) {
  throw new Error('缺少 admin/dist/index.html，请先执行 npm run build')
}

const index = fs.readFileSync(indexFile, 'utf8')
const assets = Array.from(index.matchAll(/src="([^"]+\.js)"/g))
  .map((match) => match[1])
  .filter((file) => file.startsWith('/assets/'))
  .map((file) => path.join(dist, file.replace(/^\/+/, '')))
  .filter((file) => fs.existsSync(file))

if (!assets.length) throw new Error('生产入口没有可检查的 JS 资源')

const bundle = assets.map((file) => fs.readFileSync(file, 'utf8')).join('\n')
const failures = []

if (bundle.includes('助残专区')) failures.push('下线入口「助残专区」仍在生产包中')
if (/127\.0\.0\.1:8080|localhost:8080/.test(bundle)) failures.push('生产包包含本地接口地址')
if (!bundle.includes('https://xsj.xingxingjob.com/api')) {
  failures.push('生产包没有生产 API 基地址')
}

if (failures.length) {
  failures.forEach((failure) => console.error('[FAIL] ' + failure))
  process.exit(1)
}

console.log('[PASS] 生产后台未包含下线入口，接口指向生产域名')
