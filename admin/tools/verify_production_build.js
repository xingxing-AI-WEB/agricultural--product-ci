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

/*
 * 下线入口检查（2026-12-14 修正判据）
 *
 * 原实现是 `bundle.includes('助残专区')` —— 用「整包搜字符串」判断菜单入口是否被加回。
 * 这个判据是错的，而且在本轮补权限树后直接假红：
 *   PERMISSION_TREE 里的**分组名**就叫「助残专区」（权限树分组，不是菜单入口），
 *   另外 charity/projects.vue 的用户提示文案也含这四个字。
 * 结果：真正该保证的事（菜单里没有 Banner/图文管理入口）被一串合法文案卡住了。
 *
 * 正确做法：检查「入口会不会出现」的唯一来源 —— menu.ts 的 MENU_GROUPS
 * 和 routes.ts 的路由表。这两个文件才是"把入口加回来"必须改的地方。
 */
const offlinePaths = ['/charity/banners', '/charity/contents', 'charity/banners', 'charity/contents']
const offlineTitles = ['助残专区']

const menuSrc = fs.readFileSync(path.join(root, 'src/config/menu.ts'), 'utf8')
const routeSrc = fs.readFileSync(path.join(root, 'src/router/routes.ts'), 'utf8')

// 只取 MENU_GROUPS 常量块，避免把注释里提到的历史名字也当入口
const menuBlock = /export const MENU_GROUPS[\s\S]*?\n\]/.exec(menuSrc)
const menuBody = menuBlock ? menuBlock[0] : menuSrc

offlinePaths.forEach((p) => {
  // path: '/charity/banners'
  const re = new RegExp("path:\\s*'" + p.replace(/[/\\]/g, '\\$&') + "'")
  if (re.test(menuBody)) failures.push('下线入口仍在菜单中：' + p)
  if (re.test(routeSrc)) failures.push('下线入口仍有路由：' + p)
})
offlineTitles.forEach((t) => {
  const re = new RegExp("title:\\s*'" + t + "'")
  if (re.test(menuBody)) failures.push('下线入口仍在菜单中（标题）：' + t)
})

if (/127\.0\.0\.1:8080|localhost:8080/.test(bundle)) failures.push('生产包包含本地接口地址')
if (!bundle.includes('https://xsj.xingxingjob.com/api')) {
  failures.push('生产包没有生产 API 基地址')
}

if (failures.length) {
  failures.forEach((failure) => console.error('[FAIL] ' + failure))
  process.exit(1)
}

console.log('[PASS] 生产后台未包含下线入口（菜单/路由），接口指向生产域名')
