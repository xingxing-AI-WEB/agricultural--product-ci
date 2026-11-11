import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const menu = fs.readFileSync(path.join(root, 'src/config/menu.ts'), 'utf8')
const routes = fs.readFileSync(path.join(root, 'src/router/routes.ts'), 'utf8')
const projectPage = fs.readFileSync(path.join(root, 'src/views/charity/projects.vue'), 'utf8')

assert.ok(menu.includes("title: '助残项目'"), '侧栏必须开放助残项目')
assert.ok(menu.includes("path: '/charity/projects'"), '侧栏必须指向助残项目页面')
assert.ok(routes.includes("path: 'charity/projects'"), '助残项目路由必须存在')
assert.ok(projectPage.includes('新建项目'), '助残项目页必须保留新建入口')
assert.ok(!projectPage.includes('Banner 管理'), '运营端不应再展示 Banner 管理')
assert.ok(!projectPage.includes('专区内容条目'), '运营端不应再展示专区内容管理')

console.log('[PASS] 助残项目入口存在，Banner 与专区内容管理已移除')
