# -*- coding: utf-8 -*-
"""
wx-app 静态校验
用法: python tools/verify.py
校验项：
  1) 所有 .js 语法（node --check）
  2) 所有 .json 可解析
  3) app.json 中每个页面的 4 个文件齐备
  4) usingComponents 指向的组件目录/文件存在
  5) wxml 里用到的自定义组件标签均已在对应 json 中声明
  6) wxml 里用到的 ic-xxx-yyy 图标类均已在 utils/icons.wxss 中生成
  7) api/mp.js 调用的接口路径均在 mock/index.js 中有实现
  8) 引用的本地图片资源存在
  9) custom-tab-bar 存在且 app.json 声明 custom
"""
import json, os, re, subprocess, sys, glob

# Windows 控制台默认 GBK，打印「✅」会 UnicodeEncodeError（校验其实已通过）。
# 统一按 UTF-8 输出，避免「检查通过但进程退出码 1」这种假失败。
try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..'))
NODE = r"C:\Users\EDY\.workbuddy\binaries\node\versions\22.22.2-6\node.exe"

errors = []
warns = []


def rel(p):
    return os.path.relpath(p, ROOT).replace('\\', '/')


def read(p):
    with open(p, encoding='utf-8') as f:
        return f.read()


def collect(pattern):
    return [p for p in glob.glob(os.path.join(ROOT, pattern), recursive=True)]


# ---------- 1. JS 语法 ----------
js_files = collect('**/*.js')
js_files = [p for p in js_files if 'node_modules' not in p]
for p in js_files:
    r = subprocess.run([NODE, '--check', p], capture_output=True, text=True)
    if r.returncode != 0:
        errors.append(f'[JS语法] {rel(p)}\n{r.stderr.strip()[:400]}')

# ---------- 2. JSON ----------
json_files = collect('**/*.json')
for p in json_files:
    try:
        json.loads(read(p))
    except Exception as e:
        errors.append(f'[JSON] {rel(p)}: {e}')

# ---------- 3/4. 页面文件与组件路径 ----------
app_json = json.loads(read(os.path.join(ROOT, 'app.json')))
pages = app_json.get('pages', [])
for page in pages:
    for ext in ('.js', '.json', '.wxml', '.wxss'):
        f = os.path.join(ROOT, page + ext)
        if not os.path.exists(f):
            errors.append(f'[页面缺文件] {page}{ext}')

component_dirs = set()
for jf in collect('**/*.json'):
    try:
        data = json.loads(read(jf))
    except Exception:
        continue
    uc = data.get('usingComponents') or {}
    for name, path in uc.items():
        target = path
        if target.startswith('/'):
            target = os.path.join(ROOT, target.lstrip('/'))
        else:
            target = os.path.normpath(os.path.join(os.path.dirname(jf), target))
        component_dirs.add(os.path.dirname(target))
        for ext in ('.js', '.json', '.wxml', '.wxss'):
            if not os.path.exists(target + ext):
                errors.append(f'[组件缺文件] {rel(jf)} 声明的 {name} -> {rel(target)}{ext} 不存在')

# ---------- 5. wxml 自定义组件标签 ----------
for wxml in collect('**/*.wxml'):
    base = wxml[:-5]
    jf = base + '.json'
    if not os.path.exists(jf):
        continue
    data = json.loads(read(jf))
    declared = set((data.get('usingComponents') or {}).keys())
    txt = read(wxml)
    tags = set(re.findall(r'<([a-z][a-z0-9-]*)\b', txt))
    for t in tags:
        if '-' in t and t not in declared:
            # 排除原生带连字符的标签
            if t in ('scroll-view', 'swiper-item', 'movable-area', 'movable-view',
                     'picker-view', 'picker-view-column', 'functional-page-navigator',
                     'official-account', 'open-data', 'web-view', 'cover-view',
                     'cover-image', 'match-media', 'page-container', 'share-element',
                     'keyboard-accessory', 'root-portal', 'channel-live', 'channel-video',
                     'voip-room', 'ad-custom', 'page-meta', 'navigation-bar',
                     # 原生表单类组件（带连字符，非自定义组件）
                     'checkbox-group', 'checkbox', 'radio-group', 'radio',
                     'picker-view', 'rich-text', 'web-view'):
                continue
            errors.append(f'[组件未声明] {rel(wxml)} 使用了 <{t}> 但未在 {rel(jf)} 的 usingComponents 中声明')

# ---------- 6. 图标类 ----------
icons_css = read(os.path.join(ROOT, 'utils', 'icons.wxss'))
defined = set(re.findall(r'\.(ic-[a-z0-9-]+)\{', icons_css))
used = set()
for wxml in collect('**/*.wxml'):
    txt = read(wxml)
    for m in re.findall(r'(?<![a-z0-9-])(ic-[a-z0-9-]+)', txt):
        used.add(m)

# 动态拼写：icon="x" + iconColor="y" 的笛卡尔积必须存在
dy_icons, dy_colors = set(), set()
for wxml in collect('**/*.wxml'):
    txt = read(wxml)
    if 'ic-{{icon}}-{{iconColor}}' in txt or 'ic-{{icon}}' in txt:
        for m in re.findall(r'\bicon="([a-z0-9-]+)"', txt):
            dy_icons.add(m)
        for m in re.findall(r'\biconColor="([a-z0-9-]+)"', txt):
            dy_colors.add(m)
for i in sorted(dy_icons):
    for c in sorted(dy_colors):
        used.add(f'ic-{i}-{c}')
# custom-tab-bar：3 个 tab × 2 态（图标名写在 custom-tab-bar/index.js 的 list 里，
# wxml 用 {{item.icon}} 拼类名，正则扫不到，只能在这里点名）
for i in ('leaf', 'star', 'user'):
    for c in ('ink3', 'green'):
        used.add(f'ic-{i}-{c}')

dynamic = []
missing = sorted(used - defined)
for m in missing:
    errors.append(f'[图标类缺失] {m} 在 icons.wxss 中未生成')

# ---------- 7. API ↔ Mock 路由 ----------
api_txt = read(os.path.join(ROOT, 'api', 'mp.js'))
api_paths = re.findall(r"http\.(get|post)\('([^']+)'", api_txt)
mock_txt = read(os.path.join(ROOT, 'mock', 'index.js'))
mock_routes = set(re.findall(r"'((?:GET|POST) /api/mp/[^']+)'", mock_txt))
for method, path in api_paths:
    key = method.upper() + ' ' + path
    if key not in mock_routes:
        errors.append(f'[Mock 路由缺失] {key}')

unused_mock = sorted(mock_routes - set(m.upper() + ' ' + p for m, p in api_paths))

# ---------- 8. 本地图片 ----------
img_refs = set()
for f in collect('mock/*.js') + collect('pages/**/*.wxss') + collect('pages/**/*.wxml'):
    for m in re.findall(r"/assets/images/[A-Za-z0-9_\-\.]+\.(?:jpg|png|jpeg)", read(f)):
        img_refs.add(m)
for ref in sorted(img_refs):
    if not os.path.exists(os.path.join(ROOT, ref.lstrip('/'))):
        errors.append(f'[图片缺失] {ref}')

# ---------- 9. tabBar ----------
if not (app_json.get('tabBar') or {}).get('custom'):
    errors.append('[tabBar] app.json 未声明 tabBar.custom = true')
for f in ('index.js', 'index.json', 'index.wxml', 'index.wxss'):
    p = os.path.join(ROOT, 'custom-tab-bar', f)
    if not os.path.exists(p):
        errors.append(f'[tabBar] custom-tab-bar/{f} 缺失')

# ---------- 输出 ----------
print('=' * 60)
print(f'扫描: {len(js_files)} 个 js / {len(json_files)} 个 json / {len(pages)} 个页面')
print(f'图标类: 使用 {len(used)} 个，已定义 {len(defined)} 个')
print(f'接口: {len(api_paths)} 个，Mock 路由 {len(mock_routes)} 个')
print(f'本地图片引用: {len(img_refs)} 个')
if dynamic:
    print(f'动态拼写图标类（需人工确认）: {", ".join(sorted(dynamic))}')
if unused_mock:
    print(f'未被 api 层调用的 Mock 路由（正常，可能仅调试用）: {", ".join(unused_mock)}')
print('=' * 60)
if errors:
    print(f'发现 {len(errors)} 个问题：')
    for e in errors:
        print(' -', e)
    sys.exit(1)
print('全部校验通过 ✅')
