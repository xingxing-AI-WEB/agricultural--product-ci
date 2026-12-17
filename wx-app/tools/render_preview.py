# -*- coding: utf-8 -*-
"""
渲染预览：把 wx-app 的 WXML + WXSS 渲染成可直接在浏览器打开的 HTML，
用于「没装微信开发者工具也能肉眼核对视觉」。
用法: python tools/render_preview.py
产物: preview/index.html
"""
import json, math, os, re, subprocess, sys

# Windows 控制台默认 GBK，打印「✅ / ⚠️」会 UnicodeEncodeError；
# 预览已经生成却以退出码 1 结束，会被误判成渲染失败。
try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..'))
def _find_node():
    """
    node 可执行文件路径会随 WorkBuddy 版本变化，写死会让脚本在某次升级后静默失效
    （subprocess 报 FileNotFoundError，但看起来像「预览功能坏了」）。这里按目录探测。
    显式指定可用环境变量 XZ_NODE 覆盖。
    """
    env = os.environ.get('XZ_NODE')
    if env and os.path.exists(env):
        return env
    base = os.path.expanduser('~/.workbuddy/binaries/node/versions')
    if os.path.isdir(base):
        cands = []
        for d in os.listdir(base):
            p = os.path.join(base, d, 'node.exe')
            if os.path.exists(p):
                cands.append(p)
        if cands:
            return sorted(cands, reverse=True)[0]
    return 'node'


NODE = _find_node()

# ------------------------------------------------------------------ #
# 1. 取 mock 数据（data.js 是纯 JS，无 wx 依赖，可用 node 直接导出）
# ------------------------------------------------------------------ #
def load_mock():
    out = subprocess.run(
        [NODE, '-e', "console.log(JSON.stringify(require('./mock/data.js')))"],
        cwd=ROOT, capture_output=True, text=True, encoding='utf-8')
    if out.returncode != 0:
        print(out.stderr)
        sys.exit(1)
    return json.loads(out.stdout)

D = load_mock()


def load_shops():
    """门店数据来自 mock/shops.js（需 wx 桩才能 require，这里只取纯数据）。"""
    js = ("global.wx={getStorageSync:function(){return ''},setStorageSync:function(){}};"
          "const S=require('./mock/shops.js');"
          "console.log(JSON.stringify({shops:S.SHOPS}));")
    out = subprocess.run([NODE, '-e', js], cwd=ROOT, capture_output=True,
                         text=True, encoding='utf-8')
    if out.returncode != 0:
        print(out.stderr)
        return []
    return json.loads(out.stdout)['shops']


SHOPS = load_shops()


def _shop_name_of(shop_id):
    for s in SHOPS:
        if int(s.get('shopId') or 0) == int(shop_id):
            return s.get('name', '')
    return ''


def _shop_addr_of(shop_id):
    for s in SHOPS:
        if int(s.get('shopId') or 0) == int(shop_id):
            return s.get('address', '')
    return ''


def _img_of(key):
    """按 mock/data.js 的 IMG 表取图路径（tomato / honey / eggs / basket ...）。"""
    img_map = {
        'tomato': '/assets/images/goods-tomato.jpg',
        'greens': '/assets/images/goods-greens.jpg',
        'apple': '/assets/images/goods-apple.jpg',
        'rice': '/assets/images/goods-rice.jpg',
        'eggs': '/assets/images/goods-eggs.jpg',
        'fungus': '/assets/images/goods-fungus.jpg',
        'honey': '/assets/images/goods-honey.jpg',
        'basket': '/assets/images/goods-basket.jpg',
    }
    return img_map.get(key, '')

# ------------------------------------------------------------------ #
# 2. 迷你 WXML 引擎
# ------------------------------------------------------------------ #
VOID_TAGS = {'input', 'image', 'img', 'br', 'hr', 'switch'}
TAG_MAP = {
    'view': 'div', 'text': 'span', 'image': 'img', 'scroll-view': 'div',
    'swiper': 'div', 'swiper-item': 'div', 'block': None, 'picker': 'div',
    'navigator': 'a', 'button': 'button', 'input': 'input', 'textarea': 'textarea',
    'switch': 'div', 'slot': 'slot',
    # video 是原生组件，预览里没有播放器 → 用 div 兜底，把 poster 铺成背景，
    # 这样「视频分支」的排版（遮罩 / 进度条 / 字幕是否压住画面）仍然能被核对
    'video': 'div',
}

# 注意：属性值里可能出现 `>`（如 autoplay="{{a.length > 1}}"），
# 因此不能用 [^>]* 截断，必须把成对引号整体吃掉。
TOKEN_RE = re.compile(
    r'<!--.*?-->'
    r'|</?[a-zA-Z][\w:-]*(?:[^>"\']|"[^"]*"|\'[^\']*\')*/?>',
    re.S)
ATTR_RE = re.compile(r'([\w:.\-]+)(?:\s*=\s*"([^"]*)")?')

# 无连字符的自定义组件不会被 `a-b` 规则识别，显式登记
COMPONENT_NAMES = {'nav-bar', 'goods-card', 'goods-row', 'stepper', 'empty', 'sec-title'}

# components/ 目录里的组件一律纳入：之前只靠上面这份手写清单，
# 新增组件的标签会被当成未知 HTML 标签（样式有、结构没有），
# 预览「全部通过」但组件其实是空壳 —— 和 _component_css_parts 踩的是同一个坑。
for _c in sorted(os.listdir(os.path.join(ROOT, 'components'))) if os.path.isdir(os.path.join(ROOT, 'components')) else []:
    if os.path.exists(os.path.join(ROOT, 'components', _c, 'index.wxml')):
        COMPONENT_NAMES.add(_c)

# <template name="x"> 定义表：WXML 的模板是「先注册后使用」，
# 引擎必须在渲染前把页面/组件里所有定义收进来（cert-reveal 用一份证书版式
# 填上下两个对折半页，不收模板的话预览里那两半是空的，动效等于没核对）。
TEMPLATES = {}


def collect_templates(tree):
    for node in tree.get('children', []):
        if node['tag'] == 'template' and 'name' in node['attrs']:
            TEMPLATES[_strip_bind(node['attrs']['name'])] = node
        collect_templates(node)
    return tree


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0


def parse(wxml):
    wxml = re.sub(r'<!--.*?-->', '', wxml, flags=re.S)
    root = {'tag': '#root', 'attrs': {}, 'children': []}
    stack = [root]
    pos = 0
    for m in TOKEN_RE.finditer(wxml):
        text = wxml[pos:m.start()]
        if text.strip():
            stack[-1]['children'].append({'tag': '#text', 'text': text})
        pos = m.end()
        tok = m.group(0)
        if tok.startswith('</'):
            if len(stack) > 1:
                stack.pop()
            continue
        # 内层正则必须与 TOKEN_RE 同样「引号感知」，否则属性值里带 > 的标签会被整段丢弃
        m2 = re.match(r"<([a-zA-Z][\w:-]*)((?:[^>\"']|\"[^\"]*\"|'[^']*')*)/?>$", tok, re.S)
        if not m2:
            continue
        tag = m2.group(1)
        attr_str = m2.group(2) or ''
        attrs = {}
        for am in ATTR_RE.finditer(attr_str):
            k = am.group(1)
            v = am.group(2)
            attrs[k] = v if v is not None else ''
        node = {'tag': tag, 'attrs': attrs, 'children': []}
        stack[-1]['children'].append(node)
        if not tok.endswith('/>') and tag.lower() not in VOID_TAGS:
            stack.append(node)
    if pos < len(wxml):
        tail = wxml[pos:]
        if tail.strip():
            root['children'].append({'tag': '#text', 'text': tail})
    return root


DEBUG = bool(os.environ.get('XZ_PREVIEW_DEBUG'))


_MISS = object()


class Obj(dict):
    """
    模拟 JS 对象：支持 obj.key 取值，缺字段返回 None（渲染为空串）。

    两个必须守住的点：
    1. 不能重写 __getitem__ 让它对缺失键返回 None —— eval 的 LOAD_NAME 依赖 KeyError
       才能回落到 globals/builtins，否则连 `len` 都会被解析成 None。
    2. 因为继承 dict，`order.items` 会命中 dict.items 这个方法而不是数据键。
       WXML 里 `order.items` / `goods.keys` 这类键名很常见，所以同名键必须优先返回数据。
    """

    _SOFT = frozenset(('items', 'keys', 'values', 'get', 'pop', 'copy',
                       'update', 'clear', 'setdefault', 'fromkeys'))

    def __getattr__(self, k):
        # 只有常规属性查找失败才会走到这里，说明 k 不是 dict 的方法名
        if k.startswith('_'):
            raise AttributeError(k)
        return dict.get(self, k)

    def __missing__(self, k):
        # JS 里 obj[key] 取不到是 undefined，不是异常。之前让它抛 KeyError，
        # eval_expr 会把「整条表达式」当成 undefined —— 于是 `!imgFail[index].photo`
        # 也变成 undefined（真值判定为假），证书卡的照片被错误地换成了灰色占位块。
        # 返回 UNDEF 让缺失只影响它自己那一层，后面的 `!` / 比较照常成立。
        return UNDEF

    def __getattribute__(self, k):
        if k not in Obj._SOFT:
            return dict.__getattribute__(self, k)
        v = dict.get(self, k, _MISS)   # 显式调用未绑定的 dict.get，避免递归
        return dict.__getattribute__(self, k) if v is _MISS else v


def wrap(v):
    """把 mock 数据递归转成 Obj，否则 WXML 里的 `item.image` 这类点号取值会报错"""
    if isinstance(v, dict):
        return Obj({k: wrap(x) for k, x in v.items()})
    if isinstance(v, list):
        return [wrap(x) for x in v]
    return v


def wrap_ctx(d):
    """顶层作用域保持普通 dict，避免干扰 eval 的名称解析"""
    return {k: wrap(x) for k, x in d.items()}


def js_to_py(e):
    e = e.strip()
    e = e.replace('===', '==').replace('!==', '!=')
    e = re.sub(r'\bnull\b', 'None', e)
    e = re.sub(r'\bundefined\b', 'None', e)
    e = re.sub(r'\btrue\b', 'True', e)
    e = re.sub(r'\bfalse\b', 'False', e)
    # a.length -> len(a)，支持 order.actionList.length 这类带点号的链式取值
    e = re.sub(r'\b([A-Za-z_][\w.]*)\.length\b', r'len(\1)', e)
    # 逻辑运算
    e = re.sub(r'(?<![=!<>])!(?![=])', ' not ', e)
    e = e.replace('&&', ' and ').replace('||', ' or ')
    return e


def split_ternary(e):
    """返回 (cond, a, b) 或 None。必须跳过引号内的 ? : （如 'padding-right:' 里的冒号）"""
    def scan(start, stop):
        depth = 0
        quote = None
        for i in range(start, stop):
            ch = e[i]
            if quote:
                if ch == quote:
                    quote = None
                continue
            if ch in '"\'':
                quote = ch
            elif ch in '([{':
                depth += 1
            elif ch in ')]}':
                depth -= 1
            elif ch == '?' and depth == 0:
                return ('q', i)
            elif ch == ':' and depth == 0:
                return ('c', i)
        return None

    hit = scan(0, len(e))
    while hit and hit[0] != 'q':
        nxt = scan(hit[1] + 1, len(e))
        hit = nxt
    if not hit:
        return None
    q = hit[1]
    h2 = scan(q + 1, len(e))
    while h2 and h2[0] != 'c':
        h2 = scan(h2[1] + 1, len(e))
    if not h2:
        return None
    return e[:q], e[q + 1:h2[1]], e[h2[1] + 1:]


# JS 里 `'px;' + num + 'px'` 会自动把 num 转字符串；Python 不会。
# 仅在首次求值抛拼接错时，对「字符串字面量夹标识符」这种确定的形态补 str() 重试。
CONCAT_FIX_RE = re.compile(r"(?<=')\s*\+\s*([A-Za-z_][\w.]*)\s*\+\s*(?=')")


def strip_parens(e):
    """
    去掉整体包裹的括号：`(a ? b : c)` → `a ? b : c`

    为什么需要：split_ternary 只在「深度 0」上认 ? 和 :，
    所以 `x ? 1 : (y ? 2 : 0)` 的 else 分支被括号包住时，
    三元永远匹配不到，落到 Python eval 直接语法错、整段属性插值成空。
    表现为「预览里样式全是空值」，但真机是好的 —— 这种假告警最容易让人误判。
    """
    e = e.strip()
    while len(e) > 1 and e.startswith('(') and e.endswith(')'):
        depth = 0
        quote = None
        wraps = True
        for i, ch in enumerate(e):
            if quote:
                if ch == quote:
                    quote = None
                continue
            if ch in '"\'':
                quote = ch
            elif ch == '(':
                depth += 1
            elif ch == ')':
                depth -= 1
                if depth == 0 and i != len(e) - 1:
                    wraps = False
                    break
        if not wraps:
            break
        e = e[1:-1].strip()
    return e


class _Undef:
    """WXML 里未定义的变量在真机是 undefined：布尔为假、`!x` 为真、渲染成空串。

    之前 eval 抛 NameError 就整段返回 ''，于是 `wx:if="{{!multiShop}}"` 被判成假，
    商品清单卡、服务承诺行等成片内容在预览里静默消失 —— 自检只查「有没有泄漏」，
    查不出「少了整块」，所以截图看着全对，其实页面是残的。
    """
    __slots__ = ()

    def __bool__(self):
        return False

    def __eq__(self, other):
        return isinstance(other, _Undef)

    def __hash__(self):
        return 0

    def __getattr__(self, k):
        return self

    def __getitem__(self, k):
        return self

    def __len__(self):
        return 0

    def __str__(self):
        return ''

    def __repr__(self):
        return 'undefined'


UNDEF = _Undef()
_LOAD_NAME_RE = re.compile(r'\b([A-Za-z_]\w*)\b')


def _undef_missing(src, ctx, env):
    """把表达式里没数据的名字补成 UNDEF（内置名与上下文已有的键除外）。"""
    for nm in set(_LOAD_NAME_RE.findall(src)):
        if nm not in ctx and nm not in env:
            env[nm] = UNDEF


def eval_expr(expr, ctx):
    e = strip_parens(expr)
    t = split_ternary(e)
    if t:
        cond, a, b = t
        return eval_expr(a, ctx) if truthy(eval_expr(cond, ctx)) else eval_expr(b, ctx)
    src = js_to_py(e)
    env = {'__builtins__': {}, 'len': len, 'str': str, 'int': int, 'float': float}
    _undef_missing(src, ctx, env)
    try:
        return eval(src, env, ctx)
    except (IndexError, KeyError):
        return UNDEF          # JS 里 arr[i] / obj[k] 取不到都是 undefined，不是异常
    except TypeError as ex:
        if 'concatenate' in str(ex):
            try:
                return eval(CONCAT_FIX_RE.sub(r" + str(\1) + ", src), env, ctx)
            except Exception:
                pass
        if DEBUG:
            print(f'[eval FAIL] {e!r} -> {ex}', file=sys.stderr)
        return ''
    except Exception as ex:
        if DEBUG:
            print(f'[eval FAIL] {e!r} -> {ex}', file=sys.stderr)
        return ''


def truthy(v):
    if v is None or v is False or v is UNDEF or v == '' or v == 0:
        return False
    if isinstance(v, (list, dict)):
        return len(v) > 0
    return True


BIND_RE = re.compile(r'\{\{(.*?)\}\}', re.S)


def render_scalar(v):
    if v is None or v is UNDEF:
        return ''
    if v is True:
        return 'true'
    if v is False:
        return 'false'
    if isinstance(v, (dict, list)):
        return ''
    return str(v)


def interp(s, ctx):
    """属性值插值（调用方负责转义）"""
    return BIND_RE.sub(lambda m: render_scalar(eval_expr(m.group(1), ctx)), s)


def conv_rpx(css):
    """内联 style 里的 rpx 浏览器不认：整条声明会被丢掉，fixed 元素直接掉回文档流顶部。
    预览视口就是 750，1rpx = 1px，直接换算。"""
    return re.sub(r'(\d*\.?\d+)rpx', r'\1px', css)


def interp_text(s, ctx):
    """
    文本节点插值：必须先插值再转义。
    若先 html_escape，`{{a > b}}` 会被写成 `{{a &gt; b}}` 导致求值失败。
    """
    out = []
    last = 0
    for m in BIND_RE.finditer(s):
        out.append(html_escape(s[last:m.start()]))
        out.append(html_escape(render_scalar(eval_expr(m.group(1), ctx))))
        last = m.end()
    out.append(html_escape(s[last:]))
    return ''.join(out)


COMPONENTS = {}


def load_component(name):
    if name in COMPONENTS:
        return COMPONENTS[name]
    path = os.path.join(ROOT, 'components', name, 'index.wxml')
    if not os.path.exists(path):
        path = os.path.join(ROOT, 'custom-tab-bar', 'index.wxml')
    with open(path, encoding='utf-8') as f:
        COMPONENTS[name] = collect_templates(parse(f.read()))
    return COMPONENTS[name]


SLOT_RE = re.compile(r'<slot\s*(?:name="([^"]*)")?\s*/?>(?:</slot>)?')


def html_escape(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def render_nodes(nodes, ctx, slots=None):
    out = []
    i = 0
    while i < len(nodes):
        node = nodes[i]
        tag = node['tag']

        if tag == '#text':
            out.append(interp_text(node['text'], ctx))
            i += 1
            continue

        attrs = node['attrs']

        # <template name> 只注册不输出；<template is data> 展开成片段
        if tag == 'template':
            if 'is' in attrs:
                out.append(render_template(attrs, ctx, slots))
            i += 1
            continue

        # wx:if / wx:elif / wx:else
        if 'wx:if' in attrs:
            chain = [node]
            j = i + 1
            while j < len(nodes) and nodes[j]['tag'] != '#text' and (
                    'wx:elif' in nodes[j]['attrs'] or 'wx:else' in nodes[j]['attrs']):
                chain.append(nodes[j])
                j += 1
            chosen = None
            for n in chain:
                a = n['attrs']
                if 'wx:if' in a:
                    if truthy(eval_expr(_strip_bind(a['wx:if']), ctx)):
                        chosen = n
                        break
                elif 'wx:elif' in a:
                    if truthy(eval_expr(_strip_bind(a['wx:elif']), ctx)):
                        chosen = n
                        break
                else:
                    chosen = n
                    break
            if chosen:
                out.append(render_node(chosen, ctx, slots))
            i = j
            continue

        out.append(render_node(node, ctx, slots))
        i += 1
    return ''.join(out)


def _strip_bind(v):
    m = BIND_RE.search(v)
    return m.group(1) if m else v


def _split_top_commas(s):
    """按顶层逗号切分，跳过引号与嵌套括号（模板 data 里常见嵌套对象）"""
    parts, cur, depth, quote = [], '', 0, None
    for ch in s:
        if quote:
            cur += ch
            if ch == quote:
                quote = None
            continue
        if ch in '"\'':
            quote = ch
            cur += ch
            continue
        if ch in '{[(':
            depth += 1
        elif ch in '}])':
            depth -= 1
        if ch == ',' and depth == 0:
            parts.append(cur)
            cur = ''
        else:
            cur += ch
    if cur.strip():
        parts.append(cur)
    return parts


def render_template(attrs, ctx, slots):
    """<template is="x" data="{{a: a, b: obj.b}}" />：data 是对象字面量，逐项求值后作为模板作用域"""
    name = _strip_bind(attrs['is'])
    tpl = TEMPLATES.get(name)
    if tpl is None:
        if DEBUG:
            print(f'[template FAIL] 未找到模板 {name!r}', file=sys.stderr)
        return ''
    raw = _strip_bind(attrs.get('data', '') or '')
    sub = {}
    for pair in _split_top_commas(raw):
        if ':' not in pair:
            continue
        k, v = pair.split(':', 1)
        k = k.strip().strip('"\'')
        v = v.strip()
        if not k:
            continue
        try:
            sub[k] = eval_expr(v, ctx)
        except Exception as ex:
            if DEBUG:
                print(f'[template data FAIL] {name}:{k} = {v!r} -> {ex}', file=sys.stderr)
            sub[k] = ''
    return render_nodes(tpl['children'], wrap_ctx(sub), slots)



def expand_iteration(node, ctx, slots):
    """展开带 wx:for 的节点，返回每个迭代项的 HTML 片段列表"""
    raw = _strip_bind(node['attrs']['wx:for'])
    items = eval_expr(raw, ctx)
    if isinstance(items, dict):
        items = list(items.values())
    if not isinstance(items, list):
        items = []
    item_name = node['attrs'].get('wx:for-item', 'item')
    idx_name = node['attrs'].get('wx:for-index', 'index')
    clone = dict(node)
    clone['attrs'] = {k: v for k, v in node['attrs'].items() if k != 'wx:for'}
    buf = []
    for idx, it in enumerate(items):
        sub = dict(ctx)
        sub[item_name] = it
        sub[idx_name] = idx
        buf.append(render_node(clone, sub, slots))
    return buf


def expand_children(node, ctx, slots):
    """展开子节点（wx:for 会展开为多项），用于 swiper 这类需要按页取项的容器"""
    out = []
    for c in node['children']:
        if c['tag'] == '#text':
            continue
        if 'wx:for' in c['attrs']:
            out.extend(expand_iteration(c, ctx, slots))
        else:
            out.append(render_node(c, ctx, slots))
    return out


def render_node(node, ctx, slots=None):
    tag = node['tag']
    attrs = node['attrs']

    # wx:for
    if 'wx:for' in attrs:
        return ''.join(expand_iteration(node, ctx, slots))

    # 组件（显式登记，避免无连字符组件漏判）
    if tag in COMPONENT_NAMES:
        return render_component(tag, node, ctx)

    if tag == 'slot':
        name = attrs.get('name', '')
        if slots and name in slots:
            return slots[name]
        if slots and '' in slots:
            return slots['']
        return ''

    html_tag = TAG_MAP.get(tag, tag)
    if html_tag is None:  # block
        return render_nodes(node['children'], ctx, slots)

    # scroll-view 在真机是「会裁剪 + 可滚」的容器；映射成普通 div 后没有 overflow，
    # 横向内容会直接溢出到相邻元素上。之前小摊工具条的 chip 叠在「列表/筛选」上面看不出来，
    # 是因为药丸按钮有不透明底色偶然盖住了它 —— 底色一透明就露馅。
    # 只管 scroll-x：纵向滚动容器保持原样全量渲染，截图才看得见一整屏之外的内容。
    if tag == 'scroll-view' and 'scroll-x' in attrs:
        # 裸写 scroll-x 在 parse 里存成空串，空串 = 开；只有显式 false / {{false}} 才是关
        raw = attrs.get('scroll-x')
        if raw in (None, '') or interp(raw, ctx) not in ('false', 'False', ''):
            cls = interp(attrs.get('class', ''), ctx)
            style = conv_rpx(interp(attrs.get('style', ''), ctx))
            sb = attrs.get('show-scrollbar')
            sb_off = sb not in (None, '') and interp(sb, ctx) in ('false', 'False', '')
            if sb_off:
                cls = (cls + ' pv-no-sb').strip()
            ov = 'overflow-x:auto;overflow-y:hidden'
            inner = render_nodes(node['children'], ctx, slots)
            return (f'<div class="{html_escape(cls)}" '
                    f'style="{html_escape((style + ";" + ov) if style else ov)}">{inner}</div>')

    # swiper：真机只显示 current 那一页，其余 swiper-item 不可见。
    # 预览若全量渲染，绝对定位的 item 会互相叠字（banner 顶部出现重影）。
    if tag == 'swiper':
        items = expand_children(node, ctx, slots)
        cur = eval_expr(_strip_bind(attrs.get('current', '0')) or '0', ctx)
        try:
            cur = int(cur)
        except (TypeError, ValueError):
            cur = 0
        if not 0 <= cur < len(items):
            cur = 0
        inner = items[cur] if items else ''
        cls = interp(attrs.get('class', ''), ctx)
        style = conv_rpx(interp(attrs.get('style', ''), ctx))
        return (f'<div class="{html_escape(cls)}"' + (f' style="{html_escape(style)}"' if style else '')
                + f'>{inner}</div>')

    # video：预览里没有播放器，poster 铺成背景图充当首帧，
    # 其余播放控制属性（autoplay / muted / show-*）对 div 无意义，直接丢弃
    if tag == 'video':
        cls = interp(attrs.get('class', ''), ctx)
        style = conv_rpx(interp(attrs.get('style', ''), ctx))
        poster = interp(attrs.get('poster', ''), ctx)
        if poster:
            style = (style + ';' if style else '') + (
                'background-image:url(' + poster + ');background-size:cover;background-position:center')
        return (f'<div class="{html_escape(cls)}"' + (f' style="{html_escape(style)}"' if style else '')
                + '></div>')

    # 属性
    html_attrs = []
    for k, v in attrs.items():
        if k.startswith('wx:') or k.startswith('bind:') or k.startswith('bind') or k.startswith('catch') \
                or k.startswith('data-') and False:
            continue
        if k in ('slot', 'open-type', 'mode', 'lazy-load', 'enhanced', 'show-scrollbar',
                 'scroll-y', 'scroll-x', 'circular', 'autoplay', 'interval', 'duration',
                 'confirm-type', 'placeholder-class', 'maxlength', 'auto-height', 'type',
                 'scroll-top', 'focus', 'disabled', 'value', 'current'):
            continue
        if k.startswith('bind') or k.startswith('catch'):
            continue
        val = interp(v, ctx) if '{{' in v else v
        if k == 'style':
            val = conv_rpx(val)
        if html_tag == 'img' and k == 'src':
            html_attrs.append(f'src="{val}"')
            continue
        html_attrs.append(f'{k}="{html_escape(val)}"')
    if html_tag == 'img':
        html_attrs.append('loading="lazy"')
    # 输入框的已填值单独透传：value 不能走通用循环（它在跳过名单里，避免给非输入节点挂 value），
    # 但预览里「用户已经填了 5 元」这件事必须看得见 —— 否则兑换页的金额行永远像空表单。
    if html_tag in ('input', 'textarea') and 'value' in attrs:
        v = interp(attrs['value'], ctx)
        if v:
            html_attrs.append('value="' + html_escape(v) + '"')

    inner = render_nodes(node['children'], ctx, slots)
    attr_str = (' ' + ' '.join(html_attrs)) if html_attrs else ''

    if html_tag in ('img', 'input'):
        return f'<{html_tag}{attr_str}>'
    if html_tag == 'div' and tag == 'switch':
        return f'<div class="sw-mock" style="width:80px;height:46px;border-radius:23px;background:#2E6B4A"></div>'
    return f'<{html_tag}{attr_str}>{inner}</{html_tag}>'


# 组件自身的 data / properties 默认值（镜像各组件 index.js，保证预览不缺字段）
# 注意：预览视口 750px 宽 = 2 倍设计稿，故 px 类尺寸（状态栏/导航栏/胶囊）统一 ×2
PX2 = 2
COMPONENT_DEFAULTS = {
    'nav-bar': {'statusBarHeight': 44 * PX2, 'navBarHeight': 44 * PX2, 'navTotalHeight': 88 * PX2,
                'capsuleWidth': 101 * PX2, 'title': '', 'mode': 'title', 'back': False,
                'fixed': True, 'bg': '#F6F2E9', 'searchText': '搜索农副产品 / 助残农户'},
    'empty': {'icon': 'cart', 'iconColor': 'ink3', 'text': '暂无数据', 'desc': '',
              'actionText': '', 'size': 'lg'},
    'sec-title': {'title': '', 'extra': '', 'plain': False},
    'stepper': {'value': 1, 'min': 1, 'max': 99, 'disabled': False, 'size': 'md'},
    'goods-card': {'goods': None, 'from': 'home_rec'},
    'goods-row': {'goods': None, 'from': 'category'},
}


def render_component(tag, node, ctx):
    tpl = load_component(tag)
    sub = dict(COMPONENT_DEFAULTS.get(tag, {}))
    for k, v in node['attrs'].items():
        if k.startswith('wx:') or k.startswith('bind') or k.startswith('catch'):
            continue
        sub[k] = eval_expr(_strip_bind(v), ctx) if '{{' in v else v
    # 组件的 observers 结果（简化：仅 goods-card / goods-row 需要的派生字段）
    g = sub.get('goods')
    if isinstance(g, dict):
        sub['priceText'] = f"{g.get('price', 0) / 100:.2f}"
        sub['soldOut'] = isinstance(g.get('stock'), (int, float)) and g['stock'] <= 0
    if tag == 'goods-card' and isinstance(g, dict):
        sub['tag'] = g.get('tag', '')
    # cert-reveal：无头像时用昵称首字兜底，真机在组件 observers 里算，
    # 预览引擎不跑 observers —— 不补这一步证书上的头像就是空的
    if tag == 'cert-reveal':
        c = sub.get('cert')
        c = c if isinstance(c, dict) else {}
        nm = str(c.get('holderName') or '').strip()
        sub['initial'] = nm[:1] if nm else '爱'
    # 数值型 props 归一（WXML 里 `min="1"` 这种字面量会解析成字符串）
    for k in ('value', 'min', 'max'):
        v = sub.get(k)
        if isinstance(v, str) and v.strip() != '':
            try:
                sub[k] = int(v)
            except ValueError:
                try:
                    sub[k] = float(v)
                except ValueError:
                    pass

    # slots
    slots = {}
    for child in node['children']:
        if child['tag'] == '#text':
            continue
        sname = child['attrs'].get('slot', '')
        slots[sname] = render_node(child, ctx)
    return render_nodes(tpl['children'], sub, slots)


# ------------------------------------------------------------------ #
# 3. 页面数据（镜像各页面 JS 的 data，供预览使用）
# ------------------------------------------------------------------ #
IMG = D['IMG']


def brief(g):
    return {
        'goodsId': g['goodsId'], 'name': g['name'], 'price': g['price'],
        'originPrice': g['originPrice'], 'mainImage': g['mainImage'],
        'soldText': g['soldText'], 'stock': g['stock'],
        # 评价口径（仅预览展示；真实值由接口计算）
        'reviewCount': 4, 'goodRate': 100,
        'tag': '助残手作' if g['isHandmade'] else '助残直供',
        'isHandmade': g['isHandmade'], 'farmerName': g['farmerName'],
        'defaultSku': {'skuId': g['skus'][0]['skuId'], 'spec': g['skus'][0]['specName'],
                       'price': g['skus'][0]['price'], 'stock': g['skus'][0]['stock']},
    }


GOODS_BRIEF = [brief(g) for g in D['GOODS']]

# 首页纯视频流：每条记录来自 storyVideos，并绑定一个商家与一个商品。
STORY_FEED = []
for _video in D['STORY_VIDEOS']:
    _farmer = [f for f in D['FARMERS'] if f['farmerId'] == _video['farmerId']][0]
    _goods = [g for g in D['GOODS'] if g['goodsId'] == _video['goodsId']][0]
    STORY_FEED.append({
        'cardType': 'story', 'storyVideoId': _video['storyVideoId'],
        'farmerId': _farmer['farmerId'], 'goodsId': _goods['goodsId'],
        'displayName': _video['displayName'], 'name': _farmer['name'], 'region': _farmer['regionFull'],
        'story': _farmer['story'], 'goodsName': _goods['name'],
        'minPriceFen': _goods['price'], 'minPriceText': '%.2f' % (_goods['price'] / 100),
        # 首页便签用主图（设计稿 M30）
        'goodsImage': _goods.get('mainImage', ''),
        'whoInitial': _video['displayName'][0],
        'whoSub': _farmer['regionFull'] + ' · ' + _goods['name'] + ' · 48 小时发货',
        'videoUrl': _video['videoUrl'], 'videoPoster': _video['posterUrl'],
        'videoDurationSec': _video['durationSec'], 'weight': 1, 'boosted': False,
    })

# 供货入驻表单（E 批次）：曝光位「招募卡」与「我的」页入口的落点
LEAD_FORM_DATA = {
    'name': '', 'phone': '', 'region': [], 'regionText': '',
    'category': '', 'scale': '', 'note': '', 'submitting': False,
}

PROFILE = {'nickname': '爱心用户 1234', 'avatar': '', 'roleTag': '助残同行者',
           'loveOrderCount': 8, 'couponCount': 2, 'lovePoint': 126}

BADGES = {'pay': 1, 'ship': 1, 'receive': 1, 'done': 3, 'all': 6, 'total': 6}

ORDERS = [
    {'orderNo': '20260930001', 'status': 0, 'statusText': '待付款', 'payText': '17.80', 'totalQty': 2,
     'expireAt': 1, 'countdown': '12:34', 'expired': False,
     'items': [{'goodsName': D['GOODS'][1]['name'], 'spec': '2斤装', 'image': D['GOODS'][1]['mainImage'], 'qty': 2}],
     'actionList': [{'key': 'pay', 'text': '去支付', 'primary': True}, {'key': 'cancel', 'text': '取消订单', 'primary': False}]},
    {'orderNo': '20260928002', 'status': 1, 'statusText': '待发货', 'payText': '57.80', 'totalQty': 2,
     'expireAt': None, 'countdown': '', 'expired': False,
     'items': [{'goodsName': D['GOODS'][0]['name'], 'spec': '3斤装', 'image': D['GOODS'][0]['mainImage'], 'qty': 1},
               {'goodsName': D['GOODS'][7]['name'], 'spec': '标准款', 'image': D['GOODS'][7]['mainImage'], 'qty': 1}],
     'actionList': [{'key': 'logistics', 'text': '查看物流', 'primary': False}]},
    {'orderNo': '20260927003', 'status': 2, 'statusText': '待收货', 'payText': '51.60', 'totalQty': 2,
     'expireAt': None, 'countdown': '', 'expired': False,
     'items': [{'goodsName': D['GOODS'][4]['name'], 'spec': '30枚装', 'image': D['GOODS'][4]['mainImage'], 'qty': 2}],
     'actionList': [{'key': 'logistics', 'text': '查看物流', 'primary': False},
                    {'key': 'confirm', 'text': '确认收货', 'primary': True}]},
]

DETAIL = D['GOODS'][0]
DETAIL_SKUS = [{'skuId': s['skuId'], 'spec': s['specName'], 'price': s['price'], 'stock': s['stock']}
               for s in DETAIL['skus']]

DETAIL_DATA = {
    'statusBarHeight': 44 * PX2, 'navTotalHeight': 88 * PX2,
    'loading': False, 'notFound': False, 'offline': False,
    'images': DETAIL['images'], 'imageIndex': 0, 'name': DETAIL['name'],
    # 统一媒体轮播（视频/图片同一个 Swiper）：预览用主图列表
    'media': [{'key': 'img' + str(i), 'type': 'image', 'url': u, 'posterUrl': ''}
              for i, u in enumerate(DETAIL['images'])],
    'mediaIndex': 0,
    'sellingPoint': '乡村振兴 · 产地直发',
    'reviewSummary': {'count': 4, 'goodCount': 4, 'goodRate': 100, 'avgRating': 4.8, 'avgText': '4.8'},
    'reviewSheet': False, 'reviews': [], 'reviewsLoading': False, 'reviewsFailed': False,
    'shippingInfo': {
        'origin': '长沙 岳麓区', 'originDetail': '岳麓区西湖街道十八洞村直供点',
        'deliveryTime': '商家接单后约 30 分钟内发出',
        'courier': '中通快递 / 圆通速递 / 韵达快递（以商家实际发货为准）',
        'promise': '坏果包赔 · 平台售后协调',
    },
    'tags': DETAIL['tags'], 'services': DETAIL['services'], 'desc': DETAIL['desc'],
    'skus': DETAIL_SKUS, 'skuIndex': 0, 'spec': DETAIL_SKUS[0]['spec'],
    'priceText': f"{DETAIL['price'] / 100:.2f}",
    'freightPreview': {'thresholdText': '49.00', 'needText': '36.20', 'reached': False, 'progress': 26,
                       'feeText': '3.00', 'weightText': '单件 3.0kg', 'weightFeeText': '4.00', 'singleFreightText': '7.00'},
    'originText': f"{DETAIL['originPrice'] / 100:.2f}",
    'soldText': DETAIL['soldText'], 'stock': DETAIL_SKUS[0]['stock'],
    # 有货态：promotion.enabled=true，比例来自结算配置（示例 20%）
    'goodsSoldOut': False, 'skuSoldOut': False, 'soldOut': False,
    'isOwnGoods': False,
    'promotion': {'enabled': True, 'soldOut': False, 'reason': '',
                  'promoterRateText': '20%', 'promoterRateConfigured': True},
    'farmer': {'farmerId': 1, 'name': DETAIL['farmerName'], 'desc': '助残农户直供 · 收益直达农户', 'storyEntry': True},
    # 商家主体信息公示入口（《电商法》第十五条）：已核验的店才会出现这一行，
    # 默认帧出「营业执照已公示」，豁免户的文案在 shop-license 预览里单独核对
    'merchant': {'shopId': 9, 'name': '鲜果园·麓山店', 'licenseDisclosed': True, 'licenseExempt': False},
    'qty': 1, 'maxQty': 99,
}

# 售罄态：全部规格无货 → promotion.enabled=false + 原因，底部按钮改「已售罄」、顶部收起分享
DETAIL_SOLDOUT_DATA = dict(
    DETAIL_DATA,
    stock=0, skuSoldOut=True, goodsSoldOut=True, soldOut=True,
    skus=[dict(s, stock=0) for s in DETAIL_SKUS],
    promotion={'enabled': False, 'soldOut': True,
               'reason': '该商品已售罄，已停止推广分发',
               'promoterRateText': '', 'promoterRateConfigured': False},
)
DETAIL_OWN_DATA = dict(DETAIL_DATA, isOwnGoods=True)

# 「谁关爱了 Ta」演示数据：故事流与农户主页共用一份口径，
# 昵称已脱敏（首字 + **），无头像的走首字圆形兜底 —— 与线上真实返回一致。
CARE_CARERS = [
    {'userId': 2, 'nickname': '阿**', 'avatar': '', 'initial': '阿', 'bg': '#8A7A4F', 'timeText': '10:33', 'mine': False,
     'hasMedal': True, 'medal': {'count': 2, 'top': {'code': 'first-sun', 'name': '初遇暖阳', 'icon': 'sun'}}},
    {'userId': 3, 'nickname': '小**', 'avatar': '', 'initial': '小', 'bg': '#B4653C', 'timeText': '昨天', 'mine': False,
     'hasMedal': False, 'medal': {'count': 0, 'top': None}},
    {'userId': 4, 'nickname': '南**', 'avatar': '', 'initial': '南', 'bg': '#5A6E86', 'timeText': '昨天', 'mine': False,
     'hasMedal': True, 'medal': {'count': 1, 'top': {'code': 'first-voice', 'name': '举手之劳', 'icon': 'share'}}},
    {'userId': 5, 'nickname': '一**', 'avatar': '', 'initial': '一', 'bg': '#7A5C7E', 'timeText': '11-01', 'mine': False,
     'hasMedal': False, 'medal': {'count': 0, 'top': None}},
    {'userId': 6, 'nickname': '白**', 'avatar': '', 'initial': '白', 'bg': '#4F6B58', 'timeText': '11-01', 'mine': False,
     'hasMedal': False, 'medal': {'count': 0, 'top': None}},
]
CARE_DEMO = {
    'loaded': True, 'careTotal': 9, 'myTotal': 0, 'caredToday': False,
    'followed': False, 'animating': False,
    'carers': CARE_CARERS, 'carersTotal': 9, 'carersHidden': False,
    'bursts': [], 'note': '等 9 人关爱了 Ta',
}

PAGE_DATA = {
    # 启动页：文案走运营端「内容运营」配置下发，预览用默认值（与 server DEFAULTS 同口径）
    'pages/launch/index': {
        'stackTopPx': 96,
        'tapeTopPx': 90,
        'content': {
            'sloganLines': [
                {'k': 's0_小小善意', 't': '小小善意'},
                {'k': 's1_也能长出大大的希望', 't': '也能长出大大的希望'},
            ],
            'heroChars': [
                {'k': 'c0_一', 't': '一'}, {'k': 'c1_起', 't': '起'},
                {'k': 'c2_做', 't': '做'}, {'k': 'c3_公', 't': '公'},
                {'k': 'c4_益', 't': '益'},
            ],
            'heroTitle': '一起做公益',
            'heroSide': '一个人的善意很小，一群人的善意能改一块田',
            'notes': [
                {'k': '看', 't': '一个真实故事'},
                {'k': '买', 't': '一份农户好物'},
                {'k': '享', 't': '一次顺手转发'},
            ],
            'goText': '推开集市门',
            'footTip': '汇聚乡村善意 · 轻点屏幕即可进入',
            'appSubtitle': '助残增收 · 产地直供 · 乡村振兴',
        },
    },
    # 我的评价（2026-11-20 补入）：此前 app.json 注册了页面、mine 页也能跳进来，
    # 但预览清单没有 fixture，「预览通过」并不代表这一屏被看过。
    'pages/my-reviews/index': {
        'tab': 'pending',
        'pendingCount': 1, 'pendingItemCount': 2,
        'pending': [{
            'orderNo': '202612010001',
            'goodsId': 20,
            'goodsName': GOODS_BRIEF[0]['name'],
            'goodsImage': GOODS_BRIEF[0]['mainImage'],
            'createTimeText': '2023-12-01 14:26',
            'receiveTimeText': '2026-11-19 16:20',
            'statusText': '待评价',
            # 商品行带价格（设计稿 M04）
            'items': [
                {'skuId': 1, 'goodsName': GOODS_BRIEF[0]['name'], 'spec': '500g', 'qty': 1,
                 'image': GOODS_BRIEF[0]['mainImage'],
                 'priceText': '58.00'},
                {'skuId': 2, 'goodsName': '深山香菇 山野干货', 'spec': '500g', 'qty': 1,
                 'image': GOODS_BRIEF[1]['mainImage'] if len(GOODS_BRIEF) > 1 else GOODS_BRIEF[0]['mainImage'],
                 'priceText': '38.00'},
            ],
        }],
        'reviewed': [], 'reviewedTotal': 0,
        'loading': False, 'failed': False,
    },
    # 首页 = 故事流（原型 v2）：没有 banner / 分类九宫格 / 搜索框 / 种草列表，
    # 只有「一条故事 + 分段进度 + 两个按钮」。extra 的两种态在 EXTRA_STATES 里补。
    'pages/home/index': {
        'loading': False, 'failed': False,
        # 关爱他一下：默认已拉到汇总、今日未关爱
        'care': dict(CARE_DEMO, caredToday=False, myTotal=0),
        'stories': STORY_FEED, 'total': len(STORY_FEED),
        'index': 0, 'current': STORY_FEED[0] if STORY_FEED else None,
        # 这两个是「设备 px」口径的值，wxml 里以 {{storyTopPad}}px 直接写进 style；
        # 预览视口 750px 里 1px = 1rpx = 0.5 设备 px，不乘 PX2 会把顶部 chrome 和
        # 暖心横幅一起抬高，实机不重叠的排版在预览里看着像压住了胶囊。
        'statusBarHeight': 44 * PX2, 'storyTopPad': 54 * PX2, 'showWho': True, 'unread': 2,
        'videoOn': True, 'videoLoading': False, 'videoError': False,
        'videoMuted': True, 'videoRatio': 42,
        # 播放控件（v1 播放体验优化）：默认态=无视频，控件一律不出现
        'clearMode': False, 'chromeOn': True, 'paused': False,
        'pbarFill': 42, 'dragOn': False, 'dragRatio': 0,
        'timeCurText': '00:08', 'timeDurText': '00:18',
        'carersSheet': False, 'carersAll': [], 'carersAllTotal': 0,
    },
    'pages/goods-detail/index': DETAIL_DATA,
    'pages/goods-detail-own/index': DETAIL_OWN_DATA,
    # 商家主体信息公示（《电商法》第十五条）：默认帧 = 普通主体（营业执照）。
    # 「豁免户」和「未核验」走的是 wxml 里另外两支，只出默认帧等于这两支从没被看过，
    # 所以用 EXTRA_STATES 各补一帧。
    'pages/shop-license/index': {
        'shopId': 9, 'name': '鲜果园·麓山店',
        'loading': False, 'error': '', 'gone': False,
        'license': {
            'disclosed': True, 'exempt': False,
            'entityType': 'individual_business', 'entityTypeLabel': '个体工商户',
            'licenseName': '长沙市岳麓区鲜果园水果店',
            'licenseNo': '92430104MA4L3K2X09',
            'licenseExpire': '长期',
            'title': '营业执照',
            'note': '以上主体信息由平台核验登记，与营业执照登记信息一致。',
            'verifiedAt': 1791280800000, 'verifiedDate': '2026-10-08',
        },
    },
    'pages/shop-license-exempt/index': {
        'shopId': 13, 'name': '李大哥家庭农场',
        'loading': False, 'error': '', 'gone': False,
        'license': {
            'disclosed': True, 'exempt': True,
            'entityType': 'individual', 'entityTypeLabel': '个人（自产农副产品直销）',
            'licenseName': '', 'licenseNo': '', 'licenseExpire': '',
            'title': '依法无需办理市场主体登记',
            'note': '本店销售农户自产的农副产品，依《电子商务法》第十条免于办理市场主体登记；'
                    '经营者身份已由平台核验，并已关联实名认证农户。',
            'verifiedAt': 1791280800000, 'verifiedDate': '2026-10-08',
        },
    },
    'pages/shop-license-none/index': {
        'shopId': 12, 'name': '果鲜生·观沙岭店',
        'loading': False, 'error': '', 'gone': False,
        'license': {'disclosed': False},
    },
    'pages/mine/index': {
        'statusBarHeight': 44 * PX2, 'navBarHeight': 44 * PX2, 'profile': PROFILE, 'profileDone': True, 'badges': BADGES,
        'avatarUrl': '',
        # 头像勋章角标：3 枚已点亮，最近一枚「初遇暖阳」
        'medalCount': 3, 'medalTop': {'code': 'first-sun', 'name': '初遇暖阳', 'icon': 'sun'},
        'medalIcon': 'ic-sun-gold',
        'farmerTag': '已认证', 'farmerDesc': '查看收益账单与材料访问记录',
        'entries': [{'key': 'pay', 'name': '待付款', 'icon': 'wallet'}, {'key': 'ship', 'name': '待发货', 'icon': 'box'},
                    {'key': 'receive', 'name': '待收货', 'icon': 'truck'}, {'key': 'done', 'name': '已完成', 'icon': 'check-circle'},
                    {'key': 'all', 'name': '全部订单', 'icon': 'file-text'}],
        'functions': [
            {'key': 'love', 'name': '我的爱心值', 'icon': 'star', 'bg': '#F8EBCB', 'color': 'gold'},
            {'key': 'distribute', 'name': '我的小摊', 'icon': 'gift', 'bg': '#DDE9DA', 'color': 'green'},
            {'key': 'message', 'name': '消息中心', 'icon': 'bell', 'bg': '#EFE7D3', 'color': 'green'},
            {'key': 'recent_views', 'name': '最近浏览', 'icon': 'clock', 'bg': '#F8EBCB', 'color': 'amber'},
            {'key': 'address', 'name': '收货地址', 'icon': 'location', 'bg': '#DDE9DA', 'color': 'green'},
            {'key': 'charity', 'name': '助残帮扶', 'icon': 'shield', 'bg': '#FAE6D2', 'color': 'green'},
            {'key': 'lead', 'name': '我要供货', 'icon': 'handshake', 'bg': '#DDE9DA', 'color': 'green'},
            {'key': 'help', 'name': '帮助与客服', 'icon': 'headset', 'bg': '#EFE7D3', 'color': 'green'},
            {'key': 'about', 'name': '关于我们', 'icon': 'info', 'bg': '#F6EEDC', 'color': 'green'},
        ],
        'followedStores': [
            {'farmerId': f['farmerId'], 'name': f['name'],
             'cover': _img_of(['tomato', 'greens', 'apple', 'rice'][i % 4]),
             'disabilityText': f['disabilityType'] + '残疾', 'goodsCount': 2,
             'priceText': ['18', '28', '19', '22'][i % 4]}
            for i, f in enumerate(D['FARMERS'][:4])
        ],
        'followedTotal': 8, 'followedLoaded': True, 'followedFailed': False,
        'recentViewCount': 7,
        # 「爱心值」这一格走 mine 页的 loveText = 爱心汇总 balance，
        # 必须和爱心页余额（606）一致，不能填成累计获得数。
        'loveText': '606', 'loveLoaded': True, 'msgUnread': 3,
        'loading': False,
    },
    'pages/my-following/index': {
        'loading': False, 'firstLoading': False, 'failed': False, 'total': 8,
        'pageNum': 1, 'hasMore': False,
        'list': [
            {'farmerId': f['farmerId'], 'name': f['name'], 'region': f['regionFull'],
             'disabilityText': f['disabilityType'] + '残疾', 'cover': '',
             'goodsCount': 2, 'priceText': '12.80'} for f in D['FARMERS'][:4]
        ],
    },
    'pages/farmer-views/index': {
        'loading': False, 'firstLoading': False, 'failed': False, 'total': 3,
        'pageNum': 1, 'hasMore': False,
        'list': [
            {'farmerId': f['farmerId'], 'name': f['name'], 'region': f['regionFull'],
             'disabilityText': f['disabilityType'] + '残疾', 'cover': '',
             'goodsCount': 2, 'priceText': '12.80', 'viewCount': 3,
             'viewTimeText': '2026-11-10 13:20'} for f in D['FARMERS'][:3]
        ],
    },
    'pages/order-list/index': {
        'tabs': [{'key': 'all', 'name': '全部'}, {'key': 'pay', 'name': '待付款'}, {'key': 'ship', 'name': '待发货'},
                 {'key': 'receive', 'name': '待收货'}, {'key': 'done', 'name': '已完成'}],
        'status': 'all', 'navTotalHeight': 88 * PX2, 'orders': ORDERS, 'pageNum': 1, 'hasMore': False,
        'loading': False, 'firstLoading': False, 'failed': False,
    },
    'pages/farmer-list/index': {
        'filters': [{'key': '', 'name': '全部'}, {'key': '肢体', 'name': '肢体残疾'}, {'key': '听力', 'name': '听力残疾'},
                    {'key': '言语', 'name': '言语残疾'}, {'key': '视力', 'name': '视力残疾'}],
        'filter': '', 'list': [
            {'farmerId': f['farmerId'], 'name': f['name'], 'region': f['regionFull'],
             'disabilityType': f['disabilityType'], 'businessType': f['businessType'],
             'incomeTotal': f['incomeTotal'], 'incomeText': "{:,}".format(int(round(f['incomeTotal'] / 100))),
             'storyBrief': f['story'],
             # 农户名片（设计稿 M14）：头像首字 + 助残印章（与 goods-list M02 同款）
             'initial': f['name'][:1] if f.get('name') else '',
             'certified': True,
            } for f in D['FARMERS']
        ],
        'pageNum': 1, 'hasMore': False, 'loading': False, 'firstLoading': False, 'failed': False,
    },
    'pages/merchant/workbench/index': {
        'loading': False, 'failed': False,
        'ctx': {'farmerId': 8, 'name': '张大姐', 'shopName': '张大姐手作工坊', 'shopId': 8,
                'onSaleCount': 3, 'pendingShipCount': 1, 'afterSaleCount': 1,
                'pendingAmountText': '128.60', 'paidAmountText': '280.00',
                'reversalAmountText': '0.00', 'reversalAmountFen': 0,
                'pendingSettlementCount': 1, 'stockAlertCount': 1,
                'reviewCount': 6, 'pendingReplyCount': 2,
                'todayOrderCount': 2, 'shopStatusText': '店铺正常营业',
                # 2026-12-07：卡片文案是「现在是{{shopSetupFeeText}}…」，
                # 预览数据缺这两个字段就会渲染成「现在是。确认运费…」读不通
                'shopSetupDone': False,
                'shopSetupFeeText': '快递费 ¥8.00',
                'shopSetupMinOrderText': '¥29.00',
                'shopSetupMissing': ['联系电话']},
        'todayViewText': '18', 'unreadBadge': '2',
        'goods': [
            {'goodsId': 1, 'name': '竹编果篮', 'priceFen': 3900, 'priceText': '39.00',
             'stock': 3, 'stockText': '剩 3 件', 'stockTone': 'low', 'stockTag': '快卖完了',
             'status': 1, 'mainImage': D['GOODS'][0].get('mainImage', '')},
            {'goodsId': 2, 'name': '手工竹篮', 'priceFen': 5200, 'priceText': '52.00',
             'stock': 12, 'stockText': '剩 12 件', 'stockTone': 'normal', 'stockTag': '',
             'status': 1, 'mainImage': D['GOODS'][1].get('mainImage', '')},
        ],
    },
    'pages/merchant-workbench-empty/index': {
        'loading': False, 'failed': False,
        'ctx': {'farmerId': 8, 'name': '肖作龙', 'shopName': '肖作龙的小店', 'shopId': 105,
                'onSaleCount': 0, 'pendingShipCount': 0, 'afterSaleCount': 0,
                'pendingAmountText': '0.00', 'paidAmountText': '0.00',
                'reversalAmountText': '0.00', 'reversalAmountFen': 0,
                'pendingSettlementCount': 0, 'stockAlertCount': 0,
                'reviewCount': 0, 'pendingReplyCount': 0,
                'todayOrderCount': 0, 'shopStatusText': '店铺正常营业'},
        'todayViewText': '--', 'unreadBadge': '',
        'goods': [],
    },
    'pages/merchant/goods-list/index': {
        'loading': False, 'failed': False, 'tab': '1',
        'tabs': [{'key': 'all', 'name': '全部', 'count': 8}, {'key': '1', 'name': '在售', 'count': 5},
                 {'key': '0', 'name': '已下架', 'count': 2}, {'key': '2', 'name': '平台下架', 'count': 1}],
        'stockFilter': '',
        'list': [
            {'goodsId': 1, 'name': '秦岭山野土蜂蜜', 'subTitle': '天然成熟蜜 500g',
             'priceFen': 5800, 'priceText': '58.00', 'stock': 12,
             'stockState': '', 'stockTag': '', 'status': 1, 'statusText': '在售', 'goodsType': 1,
             'mainImage': D['GOODS'][0].get('mainImage', '')},
            {'goodsId': 2, 'name': '山野菌菇礼盒', 'subTitle': '来自大山的鲜美味道',
             'priceFen': 5800, 'priceText': '58.00', 'stock': 12,
             'stockState': '', 'stockTag': '', 'status': 0, 'statusText': '已下架', 'goodsType': 1,
             'mainImage': D['GOODS'][1].get('mainImage', '')},
            {'goodsId': 3, 'name': '手工竹编收纳篮', 'subTitle': '一寸一编 传承手艺',
             'priceFen': 5800, 'priceText': '58.00', 'stock': 12,
             'stockState': '', 'stockTag': '', 'status': 2, 'statusText': '平台下架',
             'reviewStatus': 'platform_off', 'goodsType': 3,
             'offlineReason': '商品描述含医疗功效宣称',
             'offlineSuggestion': '删除「治疗」相关表述后重新提交',
             'mainImage': D['GOODS'][2].get('mainImage', '')},
        ],
        'pageNum': 1, 'hasMore': False, 'toggling': 0,
    },
    'pages/merchant-goods-platform-off/index': {
        'loading': False, 'failed': False, 'tab': '2', 'stockFilter': '',
        'tabs': [{'key': 'all', 'name': '全部', 'count': 8}, {'key': '1', 'name': '在售', 'count': 5},
                 {'key': '0', 'name': '已下架', 'count': 2}, {'key': '2', 'name': '平台下架', 'count': 1}],
        'list': [{
            'goodsId': 3, 'name': '手工竹编收纳篮', 'subTitle': '一寸一编 传承手艺',
            'priceFen': 5800, 'priceText': '58.00',
            'stock': 12, 'stockState': '', 'stockTag': '',
            'status': 2, 'statusText': '平台下架', 'reviewStatus': 'platform_off',
            'offlineReason': '商品描述含医疗功效宣称',
            'offlineSuggestion': '删除「治疗」相关表述后重新提交',
            'goodsType': 3, 'mainImage': D['GOODS'][2].get('mainImage', ''),
        }],
        'pageNum': 1, 'hasMore': False, 'toggling': 0,
    },
        'pages/merchant/goods-edit/index': {
        'id': 42, 'loading': False, 'saving': False, 'resubmit': True,
        # 平台下架态 —— 让警告条出现
        'status': 2, 'reviewStatus': 'platform_off',
        'offlineReason': '商品描述含医疗功效宣称',
        'offlineSuggestion': '删除「治疗」相关表述后重新提交',
        'offlineByName': '平台审核组', 'offlineTime': '2024-11-28 14:32',
        'categories': [{'key': 'honeycraft', 'name': '手作工艺 · 蜂产品'},
                       {'key': 'hand', 'name': '手作工艺'}],
        'goodsTypes': [{'key': 1, 'name': '生鲜初级'},
                       {'key': 3, 'name': '工艺品手作'},
                       {'key': 2, 'name': '加工食品', 'disabled': True}],
        'licenseTypes': [{'key': 'coop_certificate', 'name': '合作社证明'}],
        'categoryIndex': 0, 'goodsTypeIndex': 1, 'licenseTypeIndex': 0,
        'name': '高山土蜂蜜 今年最后一季',
        'nameWarnHits': ['最'], 'bannedWordList': [], 'nameBannedHits': [],
        'skus': [
            {'skuId': 1, 'spec': '500g 装', 'price': '58.00', 'stock': '12'},
            {'skuId': 2, 'spec': '500g 装', 'price': '58.00', 'stock': '12'},
            {'skuId': 3, 'spec': '500g 装', 'price': '58.00', 'stock': '12'},
        ],
        # 多图 —— 让 6 宫格出现更多元素
        'images': [
            D['GOODS'][0].get('mainImage', ''),
            D['GOODS'][1].get('mainImage', ''),
            D['GOODS'][2].get('mainImage', ''),
        ],
        # 视频处于转码中 —— 显示进度条
        'videoUploading': False, 'videoStatus': 'transcoding', 'videoStatusText': '转码中 62%',
        'videoProgress': 62, 'videoMediaId': 'm42',
        'videoPoster': D['GOODS'][0].get('mainImage', ''),
        'videoUrl': '',
        'description': '海拔 2100 米的野花蜜，一年只取一季。\n李大姐自己摇蜜、自己装瓶、不加糖不加水。',
        'descLen': 86,  # 让 textarea 右下角 86/300 出现
        'licenseUrl': '', 'licenseIssuer': '', 'specs': ['500g 装'], 'uploading': '',
        'qualificationLoading': False, 'qualificationReusable': False,
    },
    'pages/merchant/order-list/index': {
        'loading': False, 'failed': False, 'tab': '1',
        'tabs': [{'key': '1', 'name': '待发货', 'count': 3}, {'key': '2', 'name': '待收货', 'count': 0},
                 {'key': '5', 'name': '售后中', 'count': 1}, {'key': 'all', 'name': '全部', 'count': 4}],
        'list': [
            {'orderNo': '2026120100001', 'status': 1, 'statusText': '待发货', 'payText': '116.00',
             'canShip': True, 'canAuditRefund': False,
             'totalCount': 2,
             'items': [{'goodsName': '山野土蜂蜜', 'spec': '500g', 'qty': 1,
                        'image': _img_of('honey')},
                       {'goodsName': '林下散养土鸡蛋', 'spec': '10 枚', 'qty': 1,
                        'image': _img_of('eggs')}],
             'receiverName': '李秀兰', 'receiverPhone': '138****8000',
             'receiverAddress': '云南省曲靖市会泽县者海镇瓦窑村 3 组 27 号', 'express': None},
            {'orderNo': '2026120100002', 'status': 2, 'statusText': '待收货', 'payText': '116.00',
             'canShip': False, 'canAuditRefund': False,
             'totalCount': 2,
             'items': [{'goodsName': '手工棉麻方巾', 'spec': '原色', 'qty': 1,
                        'image': _img_of('greens')},
                       {'goodsName': '手绘青花马克杯', 'spec': '380ml', 'qty': 1,
                        'image': _img_of('basket')}],
             'receiverName': '李秀兰', 'receiverPhone': '138****8000',
             'receiverAddress': '云南省曲靖市会泽县者海镇瓦窑村 3 组 27 号',
             'express': {'company': '中通快递', 'no': 'ZT20261201001'}},
        ],
        'pageNum': 1, 'hasMore': False, 'shipping': '',
    },
    'pages/merchant/order-detail/index': {
        'loading': False, 'failed': False, 'shipping': False, 'auditing': False,
        'order': {
            'orderNo': '20261106123456', 'status': 5, 'statusText': '售后中',
            'orderPayText': '28.60', 'refundAmountText': '28.60', 'needsSplit': False,
            'items': [{'goodsId': 1, 'goodsName': '竹编果篮', 'spec': '默认', 'qty': 1,
                       'priceFen': 2860, 'priceText': '28.60', 'image': ''}],
            'receiverName': '杨小满', 'receiverPhone': '138****2345',
            'receiverAddress': '湖南 长沙 岳麓区 麓谷大道 88 号', 'remark': '',
            'express': None,
            'refund': {'refundNo': 'RF202611060001', 'reason': '未收到货',
                       'desc': '物流长时间未更新', 'rejectReason': ''},
            'canAuditRefund': True, 'canShip': False,
            'statusLogs': [
                {'fromStatus': 1, 'toStatus': 2, 'time': '2026-11-06 10:00', 'remark': '商家发货'},
                {'fromStatus': 2, 'toStatus': 5, 'time': '2026-11-06 12:00', 'remark': '买家申请仅退款'},
            ],
        },
    },
    'pages/merchant/settlement/index': {
        'loading': False, 'failed': False,
        'summary': {'pendingCount': 3, 'pendingText': '3,860', 'paidCount': 12,
                    'paidText': '10,540', 'reversalText': '116', 'reversalCount': 1,
                    'cycleText': 'T+3'},
        'rows': [
            {'settlementNo': 'JS2026120100001', 'sourceTypeText': '订单结算',
             'createTime': '2026-12-01 09:24', 'amountText': '86.00', 'signText': '+',
             'statusText': '待打款', 'tone': 'pending'},
            {'settlementNo': 'JS2026120100002', 'sourceTypeText': '订单结算',
             'createTime': '2026-12-01 10:15', 'amountText': '120.00', 'signText': '+',
             'statusText': '已打款', 'tone': 'paid'},
            {'settlementNo': 'JS2026120100003', 'sourceType': 'refund_reverse',
             'sourceTypeText': '退款回冲',
             'createTime': '2026-12-01 11:03', 'amountText': '116.00', 'signText': '-',
             'statusText': '退款扣回', 'tone': 'reversal'},
        ],
    },
    'pages/merchant/shop/index': {
        'loading': False, 'saving': False, 'failed': False,
        'form': {'name': '张大姐手作工坊', 'phone': '13800002222',
                 'address': '四川省青神县兰沟村', 'businessHours': '08:00-19:00',
                 'intro': '手工竹编，每一只纹理都不同。', 'logo': '', 'deliveryEnabled': True},
    },
    'pages/merchant/search/index': {
        'keyword': '蜂蜜', 'loading': False, 'failed': False, 'searched': True,
        'history': ['蜂蜜', '李秀兰', '20261201', '山货礼盒', '土鸡蛋', '菌子'],
        'order': [], 'resultCount': 6, 'buyers': [
            {'buyerKey': 'u:1', 'initial': '李', 'nickname': '李*兰',
             'phoneMasked': '138****8000', 'orderCount': 3,
             'latestOrderNo': '2026120100001', 'latestStatusText': '待发货'},
        ],
        'orders': [
            {'orderNo': '2026120100001', 'status': 1, 'statusText': '待发货',
             'goodsSummary': '高山土蜂蜜 500g ×1', 'amountText': '58.00',
             'receiverName': '王小明', 'createTimeText': '2024-12-01 14:28'},
            {'orderNo': '202611280045', 'status': 3, 'statusText': '已完成',
             'goodsSummary': '高山土蜂蜜 500g ×1', 'amountText': '58.00',
             'receiverName': '李秀兰', 'createTimeText': '2024-11-28 10:16'},
            {'orderNo': '202611150032', 'status': 3, 'statusText': '已完成',
             'goodsSummary': '高山土蜂蜜 500g ×1', 'amountText': '58.00',
             'receiverName': '张建国', 'createTimeText': '2024-11-15 16:20'},
        ],
        'goods': [
            {'goodsId': 1, 'name': '高山土蜂蜜 500g', 'priceText': '58.00',
             'stockText': '库存 12', 'stockState': '', 'status': 1,
             'mainImage': _img_of('honey')},
            {'goodsId': 2, 'name': '野生百花蜜 500g', 'priceText': '58.00',
             'stockText': '库存 12', 'stockState': '', 'status': 1,
             'mainImage': _img_of('basket')},
        ],
    },
    'pages/merchant/videos/index': {
        'loading': False, 'failed': False, 'activeVideo': None,
        'list': [
            {
                'storyVideoId': 1,
                'title': '山里的蜂蜜是怎么来的',
                'displayName': '李大姐高山土蜂蜜',
                'videoSrc': 'https://xsj.xingxingjob.com/uploads/demo-story.mp4',
                'posterSrc': _img_of('honey'),
                'durationText': '01:24',
                'publishDate': '2026-11-20',
                'goodsNames': ['高山土蜂蜜'],
            },
            {
                'storyVideoId': 2,
                'title': '一筐菌子从山里到城里',
                'displayName': '李大姐野山菌礼盒',
                'videoSrc': 'https://xsj.xingxingjob.com/uploads/demo-story.mp4',
                'posterSrc': _img_of('fungus'),
                'durationText': '02:08',
                'publishDate': '2026-11-26',
                'goodsNames': ['野山菌礼盒'],
            },
        ],
    },
}


# ------------------------------------------------------------------ #
# 购物车 / 分类 / 搜索（随 Desktop 副本合并回来的 4 个页面）
# ------------------------------------------------------------------ #
def _goods_card_fixture(g):
    """商品卡数据：brief() 的口径 + 页面需要的 priceText / shopId。"""
    out = dict(brief(g))
    out['priceText'] = f"{g['price'] / 100:.2f}"
    out['shopId'] = int(g.get('shopId') or 0)
    out['categoryKey'] = g.get('categoryKey', '')
    out['soldOut'] = int(g.get('stock') or 0) <= 0
    # 服务承诺行（设计稿 M01 商品卡）：与 mock briefGoods 同口径
    out['serviceText'] = '产地直供 · %d 小时发货' % int(g.get('deliverHours') or 48)
    return out


_CAT_KEY = 'veg'
_CAT_GOODS = [g for g in D['GOODS'] if g.get('categoryKey') == _CAT_KEY][:3]
# 商家店铺设置 · 主体证照区块（商家自助上传入口）
# 用「已驳回 + 编辑态」这一帧：一次覆盖状态徽章、驳回提示、顶部待办条、
# 主体类型 picker、四项输入、长期开关与照片上传占位 —— 新增的 UI 都在这一帧里。
_LICENSE_OPTIONS = [
    {'key': 'enterprise', 'name': '企业', 'desc': '有限公司等企业法人，需营业执照',
     'needLicense': True, 'disabled': False},
    {'key': 'individual_business', 'name': '个体工商户', 'desc': '个体工商户营业执照',
     'needLicense': True, 'disabled': False},
    {'key': 'cooperative', 'name': '农民专业合作社', 'desc': '农民专业合作社法人营业执照',
     'needLicense': True, 'disabled': False},
    {'key': 'individual', 'name': '个人（自产农副产品直销）',
     'desc': '依《电商法》第十条免于登记，需平台核实', 'needLicense': False, 'disabled': True},
]
_LICENSE_SELECTABLE = [o for o in _LICENSE_OPTIONS if not o['disabled']]

PAGE_DATA['pages/merchant/shop/index'] = dict(
    PAGE_DATA['pages/merchant/shop/index'],
    licenseOptions=_LICENSE_OPTIONS,
    licenseSelectable=_LICENSE_SELECTABLE,
    licenseSelectableNames=[o['name'] for o in _LICENSE_SELECTABLE],
    licenseTypeIndex=1,
    licenseTypeName='个体工商户',
    licenseNeedDoc=True,
    licenseExpireLong=False,
    licenseSaving=False,
    licenseEditing=True,
    licenseForm={
        'entityType': 'individual_business',
        'licenseNo': '92430104MA4L3K2X8P',
        'licenseName': '长沙市岳麓区鲜果园水果店',
        'licenseImg': '',
        'licenseExpire': '2028-06-30',
    },
    license={
        'entityType': 'individual_business',
        'entityTypeLabel': '个体工商户',
        'licenseNo': '92430104MA4L3K2X8P',
        'licenseName': '长沙市岳麓区鲜果园水果店',
        'licenseImg': '',
        'licenseExpire': '2028-06-30',
        'verifiedAt': 0,
        'submitAt': 0,
        'rejected': True,
        'rejectReason': '执照照片反光，主体名称看不清',
        'expired': False,
        'expiring': False,
        'exempt': False,
        'state': 'rejected',
        'stateText': '已驳回',
        'options': _LICENSE_OPTIONS,
        'tip': '平台未通过核验：执照照片反光，主体名称看不清。请修改后重新提交。',
    },
)

PAGE_DATA['pages/category/index'] = {
    'categories': D['CATEGORIES'],
    'currentKey': _CAT_KEY, 'currentName': '时令蔬菜',
    'heroImage': D['CATEGORIES'][0]['heroImage'],
    'goods': [_goods_card_fixture(g) for g in _CAT_GOODS],
    'loading': False, 'failed': False, 'contentHeight': 980,
}

# 搜索页初始态（历史 + 热搜）：这是用户刚进页面的真实样子；
# 结果态由商品卡组件在别的页面覆盖，不额外占一帧。
PAGE_DATA['pages/search/index'] = {
    # 设计稿 M45：已搜索「蜂蜜」，有结果列表
    'keyword': '蜂蜜',
    'history': ['蜂蜜', '土鸡蛋', '野山菌', '李大姐', '红薯粉', '菌子礼盒'],
    'hots': ['高山蜂蜜', '非遗竹编', '糙米', '听障农户'],
    'searched': True,
    'goods': [
        {'goodsId': 101, 'name': '高山土蜂蜜 今年最后一季', 'price': 5800,
         'priceText': '58.00', 'sold': 213,
         'mainImage': D['GOODS'][0].get('mainImage', ''),
         'subtitle': '深山百花 自然成熟', 'tags': [{'key': 'source', 'name': '产地直供'}],
         'soldOut': False},
        {'goodsId': 102, 'name': '高山土蜂蜜 今年最后一季', 'price': 5800,
         'priceText': '58.00', 'sold': 213,
         'mainImage': D['GOODS'][1].get('mainImage', ''),
         'subtitle': '深山百花 自然成熟', 'tags': [{'key': 'source', 'name': '产地直供'}],
         'soldOut': False},
        {'goodsId': 103, 'name': '高山土蜂蜜 今年最后一季', 'price': 5800,
         'priceText': '58.00', 'sold': 213,
         'mainImage': D['GOODS'][2].get('mainImage', ''),
         'subtitle': '深山百花 自然成熟', 'tags': [{'key': 'source', 'name': '产地直供'}],
         'soldOut': False},
        {'goodsId': 104, 'name': '高山土蜂蜜 今年最后一季', 'price': 5800,
         'priceText': '58.00', 'sold': 213,
         'mainImage': D['GOODS'][0].get('mainImage', ''),
         'subtitle': '深山百花 自然成熟', 'tags': [{'key': 'source', 'name': '产地直供'}],
         'soldOut': True},
    ],
    'totalText': '8', 'pageNum': 1, 'hasMore': True,
    'loading': False, 'failed': False,
}


# ------------------------------------------------------------------ #
# 农户端（M8）：工作台 / 认证 / 收益账单 / 材料访问记录
# ------------------------------------------------------------------ #
_INCOME = D.get('FARMER_INCOME', [])


def _fen(v):
    return f'{v / 100:.2f}'


_income_total = sum(r['incomeFen'] for r in _INCOME)
_income_pending = sum(r['incomeFen'] for r in _INCOME if r['settleStatus'] == 0)
_income_settled = sum(r['incomeFen'] for r in _INCOME if r['settleStatus'] == 1)
_income_month = sum(r['incomeFen'] for r in _INCOME if r['date'][:7] == '2026-09')

PAGE_DATA['pages/farmer-center/index'] = {
    'loading': False, 'failed': False, 'certified': True, 'certTone': 'green',
    'ctaText': '查看认证档案',
    'center': {
        'farmerId': 1, 'name': '李大哥家庭农场', 'contactName': '李建国',
        'phoneMasked': '138****8899', 'regionText': '湖南省 湘西州 十八洞村',
        'disabilityType': '肢体残疾', 'manageType': '种植',
        'certStatus': 1, 'certText': '已认证', 'certTone': 'green',
        'certDesc': '认证已通过，商品可正常上架销售', 'rejectReason': '',
        'submitTimeText': '2026-10-20 09:12', 'certTimeText': '2026-10-21 10:05',
        'materialDeleted': True,
        'stat': {'goodsCount': 1, 'materialCount': 1, 'orderCount': len(_INCOME),
                 'incomeTotalFen': _income_total, 'monthIncomeFen': _income_month,
                 'pendingSettleFen': _income_pending, 'settledFen': _income_settled},
    },
    'incomeTotalText': _fen(_income_total), 'incomeMonthText': _fen(_income_month),
    'incomePendingText': _fen(_income_pending), 'careReceivedText': '89',
    'timeline': [
        {'key': 'submit', 'label': '提交材料', 'date': '2024-10-08', 'state': 'done'},
        {'key': 'review', 'label': '平台审核', 'date': '2024-10-10', 'state': 'done'},
        {'key': 'result', 'label': '认证通过', 'date': '2024-11-12', 'state': 'done'},
    ],
    'entries': [
        {'key': 'material', 'name': '材料访问记录', 'desc': '谁在何时查看了我的认证材料', 'icon': 'shield-check',
         'bg': '#EFE7D3', 'color': 'green', 'url': '/pages/farmer-material-log/index'},
        {'key': 'cert', 'name': '认证档案', 'desc': '资料、审核状态与合规说明', 'icon': 'file-text',
         'bg': '#FAE6D2', 'color': 'green', 'url': '/pages/farmer-apply/index'},
    ],
}

PAGE_DATA['pages/exposure-buy/index'] = {
    'loading': False, 'failed': False, 'certified': True,
    'plans': [
        {'cycle': 'day', 'cycleText': '1 天', 'fen': 1990, 'text': '19.90', 'loveCost': 5, 'recommended': False},
        {'cycle': 'week', 'cycleText': '7 天', 'fen': 9900, 'text': '99.00', 'loveCost': 30, 'recommended': False},
        {'cycle': 'month', 'cycleText': '30 天', 'fen': 29900, 'text': '299.00', 'loveCost': 100, 'recommended': True},
    ],
    'cycle': 'month', 'weight': 3, 'loveCost': 100, 'orders': [], 'creating': False, 'payingNo': '',
    'dates': [
        {'value': '2026-10-28', 'label': '今天 10-28'}, {'value': '2026-10-29', 'label': '明天 10-29'},
        {'value': '2026-10-30', 'label': '10-30 周五'}, {'value': '2026-10-31', 'label': '10-31 周六'},
        {'value': '2026-11-01', 'label': '11-01 周日'}, {'value': '2026-11-02', 'label': '11-02 周一'},
        {'value': '2026-11-03', 'label': '11-03 周二'},
    ],
    'dateIndex': 0,
    'orders': [
        {'orderNo': 'BH1810613468', 'status': 2, 'statusText': '生效中', 'weight': 3,
         'startText': '2026-12-01', 'endText': '2026-12-31', 'cycleText': '30 天',
         'loveCost': 100, 'viewCount': 1204, 'clickCount': 86, 'cancelNote': ''},
        {'orderNo': 'BH1810547142', 'status': 1, 'statusText': '待支付', 'weight': 3,
         'startText': '2026-12-01', 'endText': '2026-12-31', 'cycleText': '30 天',
         'loveCost': 100, 'viewCount': 1204, 'clickCount': 86, 'cancelNote': ''},
    ],
}

# 农户中心·审核中：认证进度条只在 status=0 时出现「审核中」这一态
_fc = PAGE_DATA['pages/farmer-center/index']
PAGE_DATA['pages/farmer-center-pending/index'] = dict(
    _fc,
    center=dict(
        _fc['center'],
        certStatus=0, certText='待审核', certTone='amber',
        certDesc='材料已提交，运营会在 1 个工作日内完成审核',
        rejectReason='', certTimeText='',
    ),
    timeline=[
        {'key': 'submit', 'label': '提交材料', 'desc': '已提交 2026-10-20 09:12', 'state': 'done'},
        {'key': 'review', 'label': '平台审核', 'desc': '审核中 · 预计 1 个工作日内完成', 'state': 'doing'},
        {'key': 'result', 'label': '认证结果', 'desc': '待出结果', 'state': 'todo'},
    ],
    certified=False,
)

_MATERIAL_TYPES = [
    {'key': 'id_card_front', 'name': '身份证正面', 'required': True, 'desc': '仅用于身份核验，认证通过后 24 小时内自动删除'},
    {'key': 'id_card_back', 'name': '身份证反面', 'required': True, 'desc': '仅用于身份核验，认证通过后 24 小时内自动删除'},
    {'key': 'disability_card', 'name': '残疾人证', 'required': True, 'desc': '仅用于助残身份核验，通过后 24 小时内自动删除'},
    {'key': 'food_license', 'name': '食品加工资质', 'required': False,
     'desc': '有食品生产许可证、小作坊登记证或食品经营许可证时上传'},
    {'key': 'farm_photo', 'name': '种养 / 工坊实拍', 'required': False, 'desc': '选填，用于商品主图与农户故事素材'},
]

PAGE_DATA['pages/farmer-apply/index'] = {
    'loading': False, 'failed': False, 'title': '认证档案', 'editable': False, 'readonly': True,
    'cert': {
        'farmerId': 1, 'name': '李大哥家庭农场', 'contactName': '李建国', 'phone': '13877218899',
        'phoneMasked': '138****8899', 'region': ['湖南省', '湘西州', '十八洞村'],
        'regionText': '湖南省 湘西州 十八洞村', 'disabilityType': '肢体残疾', 'manageType': '种植',
        'certStatus': 1, 'certText': '已认证', 'certTone': 'green',
        'certDesc': '认证已通过，商品可正常上架销售', 'submitTimeText': '2026-09-12 09:20',
        'certTimeText': '2026-09-12 15:40', 'rejectReason': '', 'materialDeleted': True,
        'materials': [
            {'type': 'food_license', 'name': '食品经营许可证.jpg', 'typeText': '食品/生鲜类目资质',
             'desc': '食品生产/经营许可证或生鲜类目资质', 'uploadTimeText': '2026-09-12 09:20'},
            {'type': 'farm_photo', 'name': '种养 / 工坊实拍.jpg', 'typeText': '种养 / 工坊实拍',
             'desc': '选填，用于商品主图与农户故事素材', 'uploadTimeText': '2026-09-12 09:20'},
        ],
        'materialTypes': _MATERIAL_TYPES, 'disabilityTypes': ['肢体残疾', '听力障碍', '言语残疾', '视力残疾'],
        'manageTypes': ['种植', '养殖', '加工', '手作'], 'retentionHours': 24,
    },
    'name': '李大哥家庭农场', 'contactName': '李建国', 'phone': '13877218899',
    'region': ['湖南省', '湘西州', '十八洞村'], 'regionText': '湖南省 湘西州 十八洞村',
    'disabilityType': '肢体残疾', 'manageType': '种植', 'disabilityIndex': 0, 'manageIndex': 0,
    'disabilityTypes': ['肢体残疾', '听力障碍', '言语残疾', '视力残疾'],
    'manageTypes': ['种植', '养殖', '加工', '手作'], 'materialTypes': _MATERIAL_TYPES,
    'materialRows': [
        {'key': 'id_card_front', 'name': '身份证正面', 'desc': _MATERIAL_TYPES[0]['desc'], 'required': True,
         'uploaded': True, 'fileName': '身份证正面.jpg', 'sizeText': '1.7MB', 'state': 'done'},
        {'key': 'id_card_back', 'name': '身份证反面', 'desc': _MATERIAL_TYPES[1]['desc'], 'required': True,
         'uploaded': True, 'fileName': '身份证反面.jpg', 'sizeText': '1.6MB', 'state': 'done'},
        {'key': 'disability_card', 'name': '残疾人证', 'desc': _MATERIAL_TYPES[2]['desc'], 'required': True,
         'uploaded': True, 'fileName': '残疾人证.jpg', 'sizeText': '1.2MB', 'state': 'done'},
        {'key': 'food_license', 'name': '食品加工资质', 'desc': _MATERIAL_TYPES[3]['desc'], 'required': False,
         'uploaded': True, 'fileName': '食品经营许可证.jpg', 'sizeText': '920KB', 'state': 'done'},
        {'key': 'farm_photo', 'name': '种养 / 工坊实拍', 'desc': _MATERIAL_TYPES[4]['desc'], 'required': False,
         'uploaded': False, 'fileName': '', 'sizeText': '', 'state': 'idle'},
    ],
    'materials': [{'type': 'id_card_front', 'name': '身份证正面.jpg', 'hasFile': True},
                  {'type': 'id_card_back', 'name': '身份证反面.jpg', 'hasFile': True},
                  {'type': 'disability_card', 'name': '残疾人证.jpg', 'hasFile': True},
                  {'type': 'food_license', 'name': '食品经营许可证.jpg', 'hasFile': True}],
    'agreed': True, 'authOpen': False, 'submitting': False,
}

# 首次认证的可编辑态：已选 / 失败重试 / 未选三种材料状态同屏
_fa = PAGE_DATA['pages/farmer-apply/index']
PAGE_DATA['pages/farmer-apply-edit/index'] = dict(
    _fa,
    editable=True, readonly=False, agreed=True,
    cert=dict(
        _fa['cert'],
        certStatus=-1, certText='待提交', certTone='ink3',
        certDesc='填好信息并选择材料后，由运营在 1 个工作日内审核',
        rejectReason='', materialDeleted=False, materials=[],
        submitTimeText='', certTimeText='',
    ),
    materials=[{'type': 'id_card_front', 'name': '身份证正面.jpg', 'hasFile': True, 'size': 1782579},
               {'type': 'food_license', 'name': '食品经营许可证.jpg', 'hasFile': True, 'size': 942080}],
    materialRows=[
        {'key': 'id_card_front', 'name': '身份证正面', 'desc': _MATERIAL_TYPES[0]['desc'], 'required': True,
         'uploaded': True, 'fileName': '身份证正面.jpg', 'sizeText': '1.7MB', 'state': 'done'},
        {'key': 'id_card_back', 'name': '身份证反面', 'desc': _MATERIAL_TYPES[1]['desc'], 'required': True,
         'uploaded': False, 'fileName': '', 'sizeText': '', 'state': 'fail'},
        {'key': 'disability_card', 'name': '残疾人证', 'desc': _MATERIAL_TYPES[2]['desc'], 'required': True,
         'uploaded': False, 'fileName': '', 'sizeText': '', 'state': 'idle'},
        {'key': 'food_license', 'name': '食品加工资质', 'desc': _MATERIAL_TYPES[3]['desc'], 'required': False,
         'uploaded': True, 'fileName': '食品经营许可证.jpg', 'sizeText': '920KB', 'state': 'done'},
        {'key': 'farm_photo', 'name': '种养 / 工坊实拍', 'desc': _MATERIAL_TYPES[4]['desc'], 'required': False,
         'uploaded': False, 'fileName': '', 'sizeText': '', 'state': 'idle'},
    ],
)

def _group_income(rows):
    """与 farmer-income/index.js 的 groupByOrder 同口径：一单一卡，卡内是商品行"""
    groups = []
    for r in rows:
        g = next((x for x in groups if x['orderNo'] == r['orderNo']), None)
        if not g:
            g = {
                'orderNo': r['orderNo'], 'dateText': r['date'],
                'settleText': '待结算' if r['settleStatus'] == 0 else '已结算',
                'settleTone': 'amber' if r['settleStatus'] == 0 else 'green',
                'incomeFen': 0, 'amountFen': 0, 'items': [], 'expanded': False,
            }
            groups.append(g)
        g['incomeFen'] += r['incomeFen']
        g['amountFen'] += r['amountFen']
        g['items'].append({
            'incomeId': r['incomeId'], 'goodsName': r['goodsName'], 'spec': r['spec'], 'qty': r['qty'],
            'incomeText': _fen(r['incomeFen']), 'amountText': _fen(r['amountFen']),
        })
    for g in groups:
        g['incomeText'] = _fen(g['incomeFen'])
        g['amountText'] = _fen(g['amountFen'])
        g['count'] = len(g['items'])
    return groups


PAGE_DATA['pages/farmer-income/index'] = {
    'tabs': [{'key': 'all', 'name': '全部'}, {'key': '0', 'name': '待结算'}, {'key': '1', 'name': '已结算'}],
    'tab': 'all', 'settleStatus': '', 'loading': False, 'failed': False, 'certified': True,
    'settleText': '次日人工打款', 'orderCount': len(_INCOME),
    'incomeTotalText': _fen(_income_total), 'monthText': _fen(_income_month),
    'pendingText': _fen(_income_pending), 'settledText': _fen(_income_settled),
    'list': _group_income(_INCOME[:8]),
    'pageNum': 1, 'hasMore': True, 'listLoading': False,
}

# 展开态：默认收起，点开才看商品明细，单独出一帧核对
_income_groups = _group_income(_INCOME[:4])
if _income_groups:
    _income_groups[0] = dict(_income_groups[0], expanded=True)
PAGE_DATA['pages/farmer-income-expanded/index'] = dict(
    PAGE_DATA['pages/farmer-income/index'],
    list=_income_groups,
)

PAGE_DATA['pages/farmer-material-log/index'] = {
    'loading': False, 'failed': False, 'certText': '已认证', 'retentionHours': 24,
    'materialDeleted': True, 'hasLog': True,
    'notice': '认证材料属敏感个人信息，仅认证审核人员在审核期间可查看，且每次查看都会留痕。认证通过后 24 小时内自动删除。',
    'list': [
        {'logId': 101, 'adminName': '农户审核员', 'action': '查看认证材料', 'materialType': 'id_card',
         'materialName': '身份证正面.jpg', 'materialTypeText': '身份证正面',
         'purpose': '助残农户认证一级审核', 'time': 0, 'timeText': '2026-09-12 15:32'},
        {'logId': 100, 'adminName': '农户审核员', 'action': '查看认证材料', 'materialType': 'disability_card',
         'materialName': '残疾人证.jpg', 'materialTypeText': '残疾人证',
         'purpose': '助残农户认证一级审核', 'time': 0, 'timeText': '2026-09-12 15:31'},
    ],
}

# 订单详情默认态 = 待收货·运输中。
# 之前这份数据自相矛盾：状态写「待发货」，轨迹却已经「正在派送」；一单里混了两个不同
# 发货方的商品（真实下单按店铺拆单，一单只会有一个发货方）；轨迹时间还比下单时间早。
# 现在统一成：同店 4 份番茄（¥51.20 已过包邮门槛）→ 揽收 → 发出 → 转运 → 派送。
ORDER = [
    {'orderNo': '20260928002', 'status': 2, 'statusText': '待收货', 'payText': '51.20',
     'items': [{'goodsName': D['GOODS'][0]['name'], 'spec': '3斤装', 'image': D['GOODS'][0]['mainImage'],
                'qty': 4, 'priceText': '12.80', 'farmerName': D['GOODS'][0]['farmerName']}],
     'totalText': '51.20', 'freightText': '包邮', 'itemTotalQty': 4,
     'countdown': '', 'expireAt': None, 'statusTone': 'green', 'loading': False, 'failed': False,
     'receiverName': '杨小满', 'receiverPhone': '13800001234',
     'receiverAddress': '湖南省长沙市岳麓区 麓谷大道 88 号 创客大厦 12F',
     'fulfill': {
         'type': 2, 'typeName': '全国快递', 'shopId': 13,
         'shopName': _shop_name_of(13), 'shopAddress': _shop_addr_of(13),
         'deliveryFee': 0, 'deliveryFeeText': '包邮', 'tips': '包裹已发出，请注意查收',
     },
     'express': {'company': '中通快递', 'no': '75312899005678', 'traces': [
         {'time': '2026-09-28 09:12', 'text': '【长沙市】快件已到达 长沙岳麓网点，正在派送'},
         {'time': '2026-09-27 20:40', 'text': '【长沙市】快件已到达 长沙转运中心'},
         {'time': '2026-09-26 19:05', 'text': '【湘西州】快件已发出，下一站 长沙转运中心'},
         {'time': '2026-09-26 18:30', 'text': '【商家已发货】中通快递已在花垣揽收'},
     ]},
     'refund': None, 'totalAmount': 5120, 'freightAmount': 0,
     'createTimeText': '2026-09-25 10:12', 'payTimeText': '2026-09-25 10:13', 'shipTimeText': '2026-09-26 18:30',
     'receiveTimeText': '', 'remark': '',
     'actionList': [{'key': 'logistics', 'text': '查看进度', 'primary': False},
                    {'key': 'confirm', 'text': '确认收货', 'primary': True}]},
][0]

# order-detail 页 wxml 读的是 data.order.*，同时还有若干同级字段（statusTone / payText ...）
PAGE_DATA['pages/order-detail/index'] = dict(ORDER, order=ORDER)

# 订单详情页的快递履约块（批次 4）：
# 「快递公司 + 运单号 + 轨迹」这三块 UI 只在待收货状态出现，
# 默认态（待付款）永远渲染不到，必须单独出一份肉眼核对。
ORDER_EXPRESS = dict(ORDER)
ORDER_EXPRESS.update({
    'orderNo': '20261011103812',
    # 这一态专门演示「未达包邮门槛 → 收快递费」，所以货款/运费/实付要一起改，
    # 不能沿用默认态的「包邮」，否则配送信息里 ¥3.00 和金额明细里的包邮互相打脸
    'items': [{'goodsName': D['GOODS'][0]['name'], 'spec': '3斤装', 'image': D['GOODS'][0]['mainImage'],
               'qty': 2, 'priceText': '12.80', 'farmerName': D['GOODS'][0]['farmerName']}],
    'itemTotalQty': 2, 'totalText': '25.60', 'freightText': '¥3.00', 'payText': '28.60',
    'totalAmount': 2560, 'freightAmount': 300,
    'createTimeText': '2026-10-10 21:05', 'payTimeText': '2026-10-10 21:06',
    'shipTimeText': '2026-10-11 10:38',
    'express': {
        'company': '中通快递',
        'no': 'ZT7852012345678',
        'traces': [
            {'time': '2026-10-11 10:38', 'text': '【已发货】包裹已交中通快递揽收'},
        ],
    },
    'statusText': '待收货',
    'fulfillSubText': '包裹已发出，请注意查收',
    'actionList': [{'key': 'logistics', 'text': '查看进度', 'primary': False},
                   {'key': 'confirm', 'text': '确认收货', 'primary': True}],
    'fulfill': {
        # 发货方按商品真实归属取（这单是 GOODS[0] = 高山有机番茄 → shopId 13），
        # 之前手抄了一个不相干的门店名，截图上的「发货店铺」和真机对不上
        'type': 2, 'typeName': '全国快递', 'shopId': 13,
        'shopName': _shop_name_of(13), 'shopAddress': _shop_addr_of(13),
        'deliveryFee': 300, 'deliveryFeeText': '¥3.00', 'tips': '包裹已发出，请注意查收',
    },
})
# 注意：不能 ORDER_EXPRESS['order'] = ORDER_EXPRESS（自引用会让 wrap_ctx 递归爆栈），
# 复制一份浅层快照即可，wxml 读的都是同级标量字段。
PAGE_DATA['pages/order-detail-express/index'] = dict(ORDER_EXPRESS, order=dict(ORDER_EXPRESS))

# ------------------------------------------------------------------ #
# v0.4 社区电商：门店 / 履约 / 分销
# 数据取自 mock/distribute.js 与 mock/shops.js 的真实口径，
# 保证预览里看到的金额、文案与真机一致（含「只记账不开放提现」这条）
# ------------------------------------------------------------------ #

def _registered_pages():
    """从 app.json 读真实注册的页面，避免 PAGES 清单与实际注册脱节。"""
    app = json.load(open(os.path.join(ROOT, 'app.json'), encoding='utf-8'))
    return [p for p in app.get('pages', [])]


def load_page_defaults():
    """
    取每个页面自己 Page({data}) 里的默认值。
    fixture 只写「这一屏要演示的状态」，页面新增的 data 键 fixture 永远不知道要补 ——
    结果就是「我的小摊」整个选品货架（shelf.* 在 wxml 里出现 21 次）从没被渲染过，
    截图看着正常，其实页面是残的。把页面默认 data 当作底层，fixture 覆盖在上层。
    页面 js 需要 wx/App/Component/getApp 桩；用 Proxy 兜住任意 wx.* 防止模块级调用崩掉。
    """
    js = (
        'var pages=' + json.dumps(_registered_pages()) + ';'
        'global.wx=new Proxy({},{get:function(){return function(){return "";};}});'
        'global.App=function(){};global.Component=function(){};'
        'global.getApp=function(){return {globalData:{}};};'
        'var out={};'
        'pages.forEach(function(p){var cap=null;global.Page=function(o){cap=o;};'
        'try{require("./"+p+".js");out[p]=(cap&&cap.data)?cap.data:{};}'
        'catch(e){out[p]={};process.stderr.write("[page-data FAIL] "+p+" -> "+e.message+"\\n");}});'
        'console.log(JSON.stringify(out));')
    out = subprocess.run([NODE, '-e', js], cwd=ROOT, capture_output=True,
                         text=True, encoding='utf-8')
    if out.returncode != 0:
        print(out.stderr)
        return {}
    if out.stderr.strip():
        print(out.stderr.strip())
    return json.loads(out.stdout)


PAGE_DEFAULTS = load_page_defaults()


def load_shelf():
    """
    选品货架数据直接打 mock 路由 GET /api/mp/distribute/share-goods，
    并按 pages/distribute/index.js 的 loadShelf 映射补 loveLabel，
    这样预览里的金额、爱心值文案与真机同源，不是手抄的假数据。
    """
    js = (
        "global.wx={getStorageSync:function(){return ''},setStorageSync:function(){}};"
        "const m=require('./mock/index.js'),money=require('./utils/money.js');"
        "m.handle({method:'GET',url:'/api/mp/distribute/share-goods',"
        "data:{pageNum:1,pageSize:8}}).then(function(r){"
        "const d=r.data||{};"
        "console.log(JSON.stringify({"
        "list:(d.list||[]).map(function(g){return Object.assign({},g,{"
        "loveLabel:(g.love===null||g.love===undefined)?'比例待配置'"
        ":('成交约 '+money.groupInt(g.love)+' 爱心值')});}),"
        "total:d.total||0,farmers:d.farmers||[],categories:d.categories||[]}));});")
    out = subprocess.run([NODE, '-e', js], cwd=ROOT, capture_output=True,
                         text=True, encoding='utf-8')
    if out.returncode != 0:
        print(out.stderr)
        return {'list': [], 'total': 0, 'farmers': [], 'categories': []}
    return json.loads(out.stdout)


SHELF = load_shelf()

# 结算页：配送方式（批次 4：唯一选项 = 全国快递）
# 字段名严格对齐 pages/order-confirm/index.wxml 里用到的 isCommunity / fulfillOptions /
# shopName / fulfillTip 等，之前的预览数据字段名对不上，导致整页退化成老路径样式
PAGE_DATA['pages/order-confirm/index'] = {
    'loading': False, 'submitting': False,
    # multiShop 必须显式给 False：预览引擎把「fixture 里没给的字段」求值成空串，
    # wx:if="{{!multiShop}}" 会被判成假，整张商品清单卡在截图里凭空消失
    # 产品口径：一单一店，跨店分支仅作兜底，正常下单路径不走
    'multiShop': False, 'shopCount': 0, 'shopGroups': [],
    'isCommunity': True, 'crossShopTip': '',
    'shopName': _shop_name_of(D['GOODS'][0]['shopId']),
    'items': [{'goodsId': GOODS_BRIEF[0]['goodsId'], 'skuId': GOODS_BRIEF[0]['defaultSku']['skuId'],
               'name': GOODS_BRIEF[0]['name'], 'image': GOODS_BRIEF[0]['mainImage'],
               'spec': GOODS_BRIEF[0]['defaultSku']['spec'],
               'priceText': f"{GOODS_BRIEF[0]['price'] / 100:.2f}",
               'qty': 1, 'amountText': f"{GOODS_BRIEF[0]['price'] / 100:.2f}"}],
    'totalText': f"{GOODS_BRIEF[0]['price'] / 100:.2f}",
    'freightFen': 800, 'freightText': '8.00', 'freightTotalText': '8.00',
    'payText': f"{(GOODS_BRIEF[0]['price'] + 800) / 100:.2f}",
    'remark': '麻烦包装结实点，谢谢',
    'fulfillType': 2,
    'fulfillText': '快递配送',
    # feeNote 留空：口径已经写在上面所选配送方式的 ff-desc 里，费用与履约卡再抄一遍就是重复
    'feeNote': '',
    'fulfillTip': '商家接单后由产地发出，全国快递配送上门',
    'address': {'addressId': 1, 'name': '李秀兰', 'phone': '138****8000',
                'region': '云南省曲靖市会泽县者海镇', 'detail': '瓦窑村 3 组 27 号'},
    'deductFen': 0, 'deductText': '0.00', 'selfBuy': False,
    'loveDeductEligible': True, 'useLoveDeduct': True,
    'loveDeductMaxText': '20', 'loveDeductFen': 2000, 'loveDeductText': '20.00',
    'fulfillOptions': [
        {'type': 2, 'name': '快递配送', 'available': True, 'feeText': '运费 ¥8.00',
         'desc': '重量计费：首重 1kg 8 元，续重 2 元'},
        {'type': 1, 'name': '到店自提', 'available': True, 'feeText': '免运费',
         'desc': '会泽县者海镇履约点'},
    ],
}

# 自购抵扣态：推广员复购。它同时演示两条口径：
# ① 抵扣只抵货款不抵快递费：货款 20% = 25.60 − 5.12 + 3.00 = 23.48；
# ② 地址卡 + 快递费行同屏，金额明细区才能整体进入截图视口（否则抵扣行永远被截掉）。
# 货款改成 2 份（25.60）：之前货款 64.00 已过 ¥49 包邮门槛、配送方式写着「包邮」，
# 下面却收 ¥3.00 快递费，截图上两处金额互相打脸。
_OC_D_PRICE = GOODS_BRIEF[0]['price']
_OC_D_TOTAL = _OC_D_PRICE * 2
PAGE_DATA['pages/order-confirm-deduct/index'] = dict(
    PAGE_DATA['pages/order-confirm/index'],
    items=[{'goodsId': GOODS_BRIEF[0]['goodsId'], 'skuId': GOODS_BRIEF[0]['defaultSku']['skuId'],
            'name': GOODS_BRIEF[0]['name'], 'image': GOODS_BRIEF[0]['mainImage'],
            'spec': GOODS_BRIEF[0]['defaultSku']['spec'],
            'priceText': f"{_OC_D_PRICE / 100:.2f}",
            'qty': 2, 'amountText': f"{_OC_D_TOTAL / 100:.2f}"}],
    totalText=f"{_OC_D_TOTAL / 100:.2f}",
    freightFen=300, freightText='3.00',
    fulfillOptions=[
        {'type': 2, 'name': '全国快递', 'available': True, 'feeText': '¥3.00',
         'desc': '再买 ¥' + f"{(4900 - _OC_D_TOTAL) / 100:.2f}" + ' 包邮'},
    ],
    # 抵扣口径由金额明细下面的 oc-deduct-note 说，费用说明不重复一遍
    feeNote='',
    address={'name': '李大哥', 'phone': '138****8899',
             'region': '湖南省 长沙市 岳麓区', 'detail': '麓山南路 128 号 3 栋 501'},
    deductFen=512, deductText='5.12', selfBuy=True, payText='23.48',
)


# 支付成功 · 助农凭证（原型 v2）：农户实得取快照供货方科目，推广人爱心值取佣金池份额 × 汇率
PAGE_DATA['pages/pay-result/index'] = {
    'loading': False, 'failed': False, 'orderNo': '20261026195960',
    'farmerId': 1, 'farmerName': D['FARMERS'][0]['name'] if D['FARMERS'] else '这位农户',
    # 支付成功页主行落「人」，主体名放副行（与页面 personOf 的口径一致）
    'farmerPerson': (D['FARMERS'][0]['name'] if D['FARMERS'] else '这位农户')
        .replace('家庭农场', '').replace('合作社', '').replace('蔬菜基地', '')
        .replace('生态养殖场', '').replace('养殖场', '').replace('果园', '')
        .replace('山货坊', '').replace('养蜂场', '').replace('农场', '') or '这位农户',
    'farmerRegion': D['FARMERS'][0]['regionFull'] if D['FARMERS'] else '',
    # 普通单（有推广人带来的成交）：无自购抵扣 —— 抵扣与「有推广人」互斥，
    # 自购单必然没有上级，两个标签同时出现是假场景
    'payText': '25.60', 'freightText': '0.00', 'deductText': '0.00',
    'showFreight': False, 'showDeduct': False,
    'configured': True, 'farmerIncomeText': '17.92',
    'hasPromoter': True, 'promoterLove': 32, 'settleDays': 7, 'loveRate': 10,
}

# 结算配置未就绪：金额必须显示「配置生效后自动计算」，不能给预计数
PAGE_DATA['pages/pay-result-pending/index'] = dict(
    PAGE_DATA['pages/pay-result/index'],
    configured=False, farmerIncomeText='', hasPromoter=False, promoterLove=None,
)

# 我的小摊（原型 v2 第一屏 + 第二屏合并）：
# 全页只谈爱心值，不谈钱；比例来自结算配置层（示例 20%），
# 换零钱/捐赠属批次 3，页面只出占位提示，不渲染任何提现入口。
PAGE_DATA['pages/distribute/index'] = {
    'loading': False, 'failed': False, 'submitting': False,
    # 余额 5,596 里含 10 点每日暖心，不可换零钱 → 可兑 5,586 ≈ ¥558.60
    'monthInText': '4,860', 'balanceText': '5,596', 'exchangeableText': '5,586', 'yuanText': '558.60', 'loveRate': 10,
    'monthOrderCount': 28, 'pendingLoveText': '512', 'pendingCount': 2,
    'nextFreezeText': '5 天后到账', 'inviteeCount': 2,
    'invitees': [
        {'userId': 21, 'nickname': '爱心用户 0021', 'initial': '1', 'bindTimeText': '2026-10-20 09:12',
         'orderCount': 3, 'loveText': '96', 'statusText': '正常'},
        {'userId': 22, 'nickname': '爱心用户 0022', 'initial': '2', 'bindTimeText': '2026-10-18 20:40',
         'orderCount': 1, 'loveText': '24', 'statusText': '正常'},
    ],
    'earnTotalText': '4,860', 'earnSelfText': '4,480', 'earnSelfCount': 28,
    'earnReferralText': '380', 'earnReferralCount': 3,
    'earnDeductText': '0', 'earnDeductCount': 0,
    # 选品货架：整块状态用页面自己的默认值打底，只把「已加载出数据」这一层覆盖上去。
    # 旧 fixture 里写的是 shareGoods —— 那个字段精选位早就被货架接管、不再上屏，
    # 所以货架一直是空的，截图里根本没出现过。
    'shelf': dict(PAGE_DEFAULTS['pages/distribute/index']['shelf'],
                  inited=True, total=SHELF['total'], list=SHELF['list'],
                  farmers=SHELF['farmers'], categories=SHELF['categories']),
    'inviteCode': '8FUJCR', 'bound': True,
    'inviterNickname': '爱心用户 1234', 'inviterBindTimeText': '2026-09-20 14:32',
    'inputCode': '', 'showBind': False,
    'recent': [
        {'id': 9, 'typeText': '卖货回馈', 'remark': '订单 20261020154403 回馈解冻',
         'amountText': '585', 'out': False},
        {'id': 8, 'typeText': '推荐奖励', 'remark': '你推荐的人成交，推荐奖励折算',
         'amountText': '120', 'out': False},
        {'id': 7, 'typeText': '退款收回', 'remark': '订单 20261018153921 退款收回',
         'amountText': '160', 'out': True},
    ],
    'rateText': '20%', 'rateConfigured': True, 'freezeDaysText': '7',
    'rulesNote': '推荐关系只有一层：你直接推荐的人成交，回馈归你；他们再推荐的人，与你无关。',
}

# 我的爱心值（v0.5）：逐笔对齐 mock/love.js 的种子流水 + 每日暖心，不做「好看但假」的数。
# 10-19 购货赠送 +51 → 10-20 推荐奖励 +120 → 10-21 卖货回馈 +585（累计 756）
# → 10-22 退款收回 -160（余 596）→ 11-05 每日暖心 +10（余 606）。
# 累计获得 766、消耗 160、余额 606；每日暖心 10 只能捐赠，可兑 596 正好兑满 59 元。
# 本月获得只有 10：种子流水都在 10 月，跨月后「本月」这一格就只剩当月那笔暖心。
# 退款收回那笔是演示用的（真实种子没有退款流水）：负号、refresh-ink3 图标、out 色值只有它能覆盖到。
# tabs 必须与 pages/love/index.js 的 TABS 一致 —— 之前这里还挂着已下线的「首单奖励」。
PAGE_DATA['pages/love/index'] = {
    'loading': False, 'failed': False,
    'balanceText': '1,280', 'giftBalance': 160, 'giftText': '160',
    # 三桶账户（P1）：设计稿 M31 横排展示，缺一组就会退回单一余额降级态
    'hasThreeAccounts': True,
    'cashBalance': 800, 'cashText': '800',
    'welfareBalance': 320, 'welfareText': '320',
    'hasPendingLove': True, 'pendingLoveText': '86',
    'totalInText': '1,440', 'totalOutText': '160',
    'monthInText': '86', 'recordCount': 4,
    'loveRate': 10, 'rateText': '1 元 = 10 爱心值',
    'exchangeEnabled': True,
    'exchangeTip': '兑换功能即将开放，届时可换零钱或捐给助残项目',
    # 公益时长卡（设计稿 M31）：独立白卡
    'durationVisible': True, 'durationBalanceText': '12.5', 'durationYuanText': '10',
    'dailyStayLove': 2, 'stayStreak7Love': 10,
    'tabs': [{'key': 'all', 'name': '全部'}, {'key': 'commission', 'name': '卖货回馈'},
             {'key': 'referral', 'name': '推荐奖励'}, {'key': 'daily_stay', 'name': '每日暖心'},
             {'key': 'self_deduct', 'name': '历史自购抵扣'}, {'key': 'expense', 'name': '支出'}],
    'tab': 'all', 'pageNum': 1, 'hasMore': False, 'listLoading': False,
    'list': [
        {'id': 5, 'type': 'commission', 'typeText': '卖货回馈', 'direction': 1,
         'icon': 'ticket-green', 'sign': '+', 'amountText': '86', 'balanceAfterText': '1,280',
         'hasBase': False, 'baseFen': 0, 'baseText': '',
         'rateText': '1 元 = 10 爱心值', 'orderNoText': '2026120100001', 'giftOnly': False,
         'createTime': '12-01 09:24'},
        {'id': 4, 'type': 'referral', 'typeText': '推荐奖励', 'direction': 1,
         'icon': 'users-green', 'sign': '+', 'amountText': '12', 'balanceAfterText': '1,194',
         'hasBase': False, 'baseFen': 0, 'baseText': '',
         'rateText': '1 元 = 10 爱心值', 'orderNoText': '202611300482', 'giftOnly': False,
         'createTime': '11-30 16:20'},
        {'id': 3, 'type': 'daily_stay', 'typeText': '每日暖心', 'direction': 1,
         'icon': 'calendar-green', 'sign': '+', 'amountText': '5', 'balanceAfterText': '1,182',
         'hasBase': False, 'baseFen': 0, 'baseText': '',
         'rateText': '1 元 = 10 爱心值', 'orderNoText': '', 'giftOnly': True,
         'createTime': '12-01 08:05'},
        {'id': 2, 'type': 'exchange', 'typeText': '兑换消耗', 'direction': -1,
         'icon': 'box-green', 'sign': '-', 'amountText': '100', 'balanceAfterText': '1,177',
         'hasBase': False, 'baseFen': 0, 'baseText': '',
         'rateText': '1 元 = 10 爱心值', 'orderNoText': '', 'giftOnly': False,
         'createTime': '11-28 14:30'},
    ],
}

# 换零钱（批次 3）：默认态 = 已输入 5 元、余额 596（最多兑 59 元）。
# 596 / 10 = 59 元整，除不尽的情况在结果态与提示文案里覆盖。
PAGE_DATA['pages/love-exchange/index'] = {
    # 设计稿 M51：换零钱
    'loading': False, 'failed': False,
    'balance': 800, 'balanceText': '800',
    'cashBalance': 800, 'cashText': '800',
    'exchangeable': 800, 'exchangeableText': '800',
    'giftBalance': 160, 'giftText': '160',
    'welfareBalance': 320, 'welfareText': '320',
    'loveRate': 10, 'rateText': '1 元 = 10 爱心值',
    'minYuan': 10, 'minText': '10', 'maxYuan': 200, 'maxYuanText': '200',
    'canExchange': True, 'shortTip': '',
    'amount': '50', 'amountText': '50', 'loveAmount': 500, 'loveAmountText': '500',
    'inputTip': '',
    'submitting': False, 'result': None,
    # 收款账户（预填）
    'payeeType': 'wechat',
    'payeeName': '李秀兰', 'payeeAccount': 'lixiulan_wx', 'payeePhone': '13800138000',
    'payeeTip': '',
    # 兑换记录
    'list': [
        {'exchangeNo': '', 'amountText': '30.00', 'loveAmount': 300,
         'loveAmountText': '300', 'loveRate': 10, 'status': 0, 'statusText': '待打款',
         'tone': 'amber', 'remark': '尾号 8000', 'rateText': '汇率 1:10',
         'createTime': '2026-11-25'},
        {'exchangeNo': 'EX20261118003', 'amountText': '20.00', 'loveAmount': 200,
         'loveAmountText': '200', 'loveRate': 10, 'status': 1, 'statusText': '已打款',
         'tone': 'green', 'remark': '', 'rateText': '',
         'createTime': '2026-11-18'},
    ],
    'total': 6, 'pageNum': 1, 'hasMore': False, 'listLoading': False, 'listFailed': False,
}

# 结果态：提交成功后整块换成结果卡 + 记录列表，输入区消失 —— 不单独出一帧就永远看不到
PAGE_DATA['pages/love-exchange-done/index'] = dict(
    PAGE_DATA['pages/love-exchange/index'],
    **{
        'balance': 556, 'balanceText': '556', 'maxYuan': 54,
        'amount': '', 'amountText': '', 'loveAmount': 0, 'loveAmountText': '0',
        'result': {
            'exchangeNo': 'EX20261027000003', 'amountText': '5.00', 'loveAmount': 50,
            'loveAmountText': '50', 'loveRate': 10, 'status': 0, 'statusText': '待打款',
            'tone': 'amber',
        },
        'list': [{'exchangeNo': 'EX20261027000003', 'amountText': '5.00', 'loveAmount': 50,
                  'loveAmountText': '50', 'loveRate': 10, 'status': 0, 'statusText': '待打款',
                  'tone': 'amber', 'remark': '', 'rateText': '1 元 = 10 爱心值',
                  'createTime': '2026-10-27 10:08:00'}],
        'total': 1,
    }
)

# 余额不够起兑：输入区整块换成一句说明，canExchange=false 的分支只有这一帧能看到
PAGE_DATA['pages/love-exchange-short/index'] = dict(
    PAGE_DATA['pages/love-exchange/index'],
    **{
        'balance': 10, 'balanceText': '10', 'exchangeable': 0, 'exchangeableText': '0',
        'maxYuan': 0, 'canExchange': False,
        'shortTip': '可换零钱 0 个，10 个来自每日暖心，仅可用于捐赠',
        'amount': '', 'amountText': '', 'loveAmount': 0, 'loveAmountText': '0',
        'list': [], 'total': 0,
    }
)

# 爱心捐赠（F 批次）：默认态 = 已输入 50 个、约折 5 元。捐赠无状态机（不可撤回），
# 记录没有 status 标签流转，只有「已生效」
PAGE_DATA['pages/love-donate/index'] = {
    'loading': False, 'failed': False,
    # 设计稿 M46：捐赠对象（wxml 用 targetName + picker）
    'targetName': '李大姐 · 云南曲靖',
    'targetFarmerId': 1,
    'farmerOptions': [{'farmerId': 1, 'name': '李大姐 · 云南曲靖', 'selfRelated': False}],
    'farmerNames': ['李大姐 · 云南曲靖'],
    'farmerIndex': 0,
    # 可用爱心值（buildAssets 生成：assets / assetsText / hasBuckets + 三栏）
    'assets': 1280, 'assetsText': '1,280',
    'hasBuckets': True,
    'giftBalance': 160, 'giftText': '160',      # 暖心值
    'welfareBalance': 320, 'welfareText': '320',  # 公益积分
    'cashBalance': 800, 'cashText': '800',         # 公益余额
    'loveRate': 10, 'rateText': '1 爱心值约合 ¥0.10',
    'donateEnabled': True, 'minLove': 1, 'canDonate': True, 'shortTip': '',
    # 快选 pills（JS buildAssets 生成 tiers）
    'tiers': [
        {'love': 1, 'label': '1'}, {'love': 5, 'label': '5'},
        {'love': 20, 'label': '20'}, {'love': 50, 'label': '50'},
        {'love': 1280, 'label': '全部'},
    ],
    # 当前选中值
    'amount': '50', 'amountText': '50', 'amountFen': 500, 'fenText': '5.00',
    'inputTip': '',
    'submitting': False, 'result': None,
    # 捐赠记录
    'list': [
        {'donationNo': 'DN202611200012', 'loveAmount': 50, 'loveAmountText': '50',
         'amountFen': 500, 'amountText': '5.00', 'loveRate': 10,
         'targetName': '李大姐', 'createTime': '2026-11-20 09:12:00'},
        {'donationNo': 'DN202611200011', 'loveAmount': 50, 'loveAmountText': '50',
         'amountFen': 500, 'amountText': '5.00', 'loveRate': 10,
         'targetName': '李大姐', 'createTime': '2026-11-20 08:45:00'},
    ],
    'total': 12, 'pageNum': 1, 'hasMore': False, 'listLoading': False,
    # hero 标语（已经在 wxml 里硬编码）
    'merchantBanner': False,
}

# 捐赠结果态：结果卡强调「不可撤回 / 去向说明」，默认态（输入框）渲染不到
PAGE_DATA['pages/love-donate-done/index'] = dict(
    PAGE_DATA['pages/love-donate/index'],
    **{
        'balance': 556, 'balanceText': '556', 'canDonate': True,
        'amount': '', 'amountText': '', 'amountFen': 0, 'fenText': '0.00',
        'result': {
            'donationNo': 'DN20261028000002', 'loveAmount': 50,
            'loveAmountText': '50', 'amountFen': 500, 'amountText': '5.00',
            'loveRate': 10, 'targetFarmerId': 7, 'targetName': '周叔养蜂场',
        },
        'list': [{'donationNo': 'DN20261028000002', 'loveAmount': 50,
                  'loveAmountText': '50', 'amountFen': 500, 'amountText': '5.00',
                  'loveRate': 10, 'createTime': '2026-10-28 10:08:00',
                  'targetFarmerId': 7, 'targetName': '周叔养蜂场'},
                 {'donationNo': 'DN20261028000001', 'loveAmount': 20,
                  'loveAmountText': '20', 'amountFen': 200, 'amountText': '2.00',
                  'loveRate': 10, 'createTime': '2026-10-28 09:12:00'}],
        'total': 2,
    }
)

# 余额不够最低捐赠额：输入区整块换成一句说明
# 证书发放动效（1105 反馈 item 6）：捐成功当场展开证书，
# 底板用受捐农户的照片（真机取该农户的视频封面），必须核对对折展开后的证书版式
PAGE_DATA['pages/love-donate-cert/index'] = dict(
    PAGE_DATA['pages/love-donate/index'],
    revealShow=True,
    revealCert={
        'id': 3, 'certNo': 'CERT-2026-0003', 'holderName': '阿狸', 'initial': '阿',
        'type': 1, 'typeText': '捐赠证书', 'title': '爱心捐赠 30.00 元 · 捐赠证书',
        'issueTime': '2026-11-05 09:12:00', 'issueDate': '2026-11-05',
        'status': 1, 'statusText': '有效',
        'photo': '/assets/images/goods-honey.jpg', 'avatar': '',
        'amountText': '30.00', 'partnerSeq': 3, 'targetFarmerId': 7,
        'targetName': '周叔养蜂场',
        'copy': '你是第 3 位爱心伙伴，感谢你与乡善集携手，为「周叔养蜂场」捐赠 30.00 元',
        'brand': {'name': '乡善集', 'logo': '/assets/images/launch-logo.png', 'slogan': '助残公益 · 乡村振兴'},
    },
    result=dict(PAGE_DATA['pages/love-donate/index'].get('result') or {},
                certNo='CERT-2026-0003', loveAmountText='300', amountText='30.00',
                donationNo='DON-20261105-0003', targetName='周叔养蜂场'),
)

PAGE_DATA['pages/love-donate-short/index'] = dict(
    PAGE_DATA['pages/love-donate/index'],
    **{
        'balance': 5, 'balanceText': '5', 'canDonate': False,
        'shortTip': '当前爱心值不足 10 个，攒够就能捐啦',
        'amount': '', 'amountText': '', 'amountFen': 0, 'fenText': '0.00',
        'list': [], 'total': 0,
    }
)

# 公益时长（2026-11-12 新口径）：只读余额 + 获取方式 + 明细，不再有档位与申请提交。
# 明细里刻意同框「购物入账 / 平台发放 / 退款收回 / 历史爱心值兑换」，
# 出账用暖色，避免用户把退款收回看成获得
PAGE_DATA['pages/love-duration/index'] = {
    'loading': False, 'failed': False,
    'balanceText': '16',
    'durationYuanText': '10',
    'list': [
        {'id': 6, 'sourceText': '购物获得', 'direction': 1, 'tone': 'green',
         'signedText': '+3', 'tagText': '入账', 'code': 'GD20261112000123',
         'refNo': 'XZ202611120001', 'remark': '购物实付 ¥35.00，得 3 小时',
         'createTime': '2026-11-12 10:20:00', 'reviewTime': ''},
        {'id': 5, 'sourceText': '平台发放', 'direction': 1, 'tone': 'green',
         'signedText': '+5', 'tagText': '入账', 'code': 'GD20261110000045',
         'refNo': 'GD20261110000045', 'remark': '助残日公益活动发放',
         'createTime': '2026-11-10 09:00:00', 'reviewTime': ''},
        {'id': 4, 'sourceText': '退款收回', 'direction': -1, 'tone': 'amber',
         'signedText': '−2', 'tagText': '出账', 'code': 'GD20261108000021',
         'refNo': 'XZ202611050008', 'remark': '订单退款，收回购物获得的 2 小时',
         'createTime': '2026-11-08 14:30:00', 'reviewTime': ''},
        {'id': 3, 'sourceText': '爱心值兑换', 'direction': 1, 'tone': 'green',
         'signedText': '+10', 'tagText': '已发放', 'code': 'GD20261027000088',
         'refNo': 'GD20261027000088', 'remark': '爱心值兑换 10 小时',
         'createTime': '2026-10-27 10:05:00', 'reviewTime': '2026-10-27 16:40:00'},
    ],
    'total': 4, 'pageNum': 1, 'hasMore': False, 'listLoading': False,
}

# 空态：新用户还没确认收货，明细区只渲染 empty 分支，默认帧看不到
PAGE_DATA['pages/love-duration-empty/index'] = dict(
    PAGE_DATA['pages/love-duration/index'],
    **{
        'balanceText': '0', 'list': [], 'total': 0, 'hasMore': False,
    }
)

# 勋章墙（批次 G 二期）：已点亮 / 未达成 / 即将上线三种状态同框
PAGE_DATA['pages/medal-wall/index'] = {
    'loading': False, 'failed': False,
    'groups': [
        {'group': 'user', 'groupText': '爱心用户', 'granted': 1, 'medals': [
            {'code': 'first-sun', 'name': '初遇暖阳', 'icon': 'sun', 'active': True,
             'granted': True, 'grantedAt': '2026-10-30 10:00:00',
             'percentText': '仅 1.54% 拥有', 'locked': False, 'lockText': ''},
            {'code': 'regular-warm', 'name': '常客暖心', 'icon': 'heart', 'active': True,
             'granted': False, 'grantedAt': '', 'percentText': '', 'locked': False, 'lockText': '未达成'},
            {'code': 'month-keeper', 'name': '月度之约', 'icon': 'calendar', 'active': True,
             'granted': False, 'grantedAt': '', 'percentText': '', 'locked': False, 'lockText': '未达成'},
            {'code': 'share-star', 'name': '传声筒', 'icon': 'share', 'active': True,
             'granted': False, 'grantedAt': '', 'percentText': '', 'locked': False, 'lockText': '未达成'},
            {'code': 'invite-heart', 'name': '引路人', 'icon': 'users', 'active': False,
             'granted': False, 'grantedAt': '', 'percentText': '', 'locked': True, 'lockText': '即将上线'},
            {'code': 'lamp-keeper', 'name': '点灯人', 'icon': 'sun', 'active': True,
             'granted': False, 'grantedAt': '', 'percentText': '', 'locked': False, 'lockText': '未达成'},
        ]},
        {'group': 'sharer', 'groupText': '爱心推销员', 'granted': 1, 'medals': [
            {'code': 'first-voice', 'name': '举手之劳', 'icon': 'share', 'active': True,
             'granted': True, 'grantedAt': '2026-10-30 09:00:00',
             'percentText': '仅 0.77% 拥有', 'locked': False, 'lockText': ''},
            {'code': 'stall-open', 'name': '小摊开张', 'icon': 'gift', 'active': False,
             'granted': False, 'grantedAt': '', 'percentText': '', 'locked': True, 'lockText': '即将上线'},
        ]},
        {'group': 'farmer', 'groupText': '残友创业者', 'granted': 0, 'medals': [
            {'code': 'open-door', 'name': '开门迎客', 'icon': 'leaf', 'active': True,
             'granted': False, 'grantedAt': '', 'percentText': '', 'locked': False, 'lockText': '未达成'},
            {'code': 'steadily', 'name': '稳步前行', 'icon': 'trending-up', 'active': True,
             'granted': False, 'grantedAt': '', 'percentText': '', 'locked': False, 'lockText': '未达成'},
        ]},
    ],
    'activeGroup': 'user',
    'grantedCount': 2, 'totalCount': 14, 'litPercent': 14,
    'isFarmer': False, 'savingCard': False,
}

# 勋章图标：部分勋章没有 -gold 变体，统一按前端同一套兜底规则补 iconClass
_MEDAL_ICON_FALLBACK = {'calendar': 'award', 'share': 'award', 'users': 'award',
                        'leaf': 'award', 'trending-up': 'award', 'gift': 'award'}
for _g in PAGE_DATA['pages/medal-wall/index']['groups']:
    for _m in _g['medals']:
        _m['iconClass'] = 'ic-' + _MEDAL_ICON_FALLBACK.get(_m['icon'], _m['icon']) + (
            '-gold' if _m['granted'] else '-ink3')

# 我的证书（2026-11-02 改版）：抖音公益式证书卡（照片 + Hi 昵称 + 第 N 位 + 乡善集落款），有效/作废同框
PAGE_DATA['pages/cert-list/index'] = {
    'loading': False, 'failed': False,
    # 设计稿 M47：3 张证书（2 有效 1 作废）
    'list': [
        {
            'id': 101, 'certNo': 'CERT-2026-001286', 'holderName': '小兰', 'initial': '小',
            'type': 1, 'typeText': '捐赠证书',
            'issueTime': '2026-11-20 09:12:00', 'issueDate': '2026-11-20',
            'status': 1, 'statusText': '有效', 'revoked': False,
            'photo': '/assets/images/charity-1.jpg', 'avatar': '',
            'amountText': '50', 'partnerSeq': 86, 'targetName': '李大姐',
            'slogan': '善意让\n生活更有力',
            'copy': '你把 50 个爱心值交给了李大姐，\n山里的冬天会暖一点。',
            'brand': {'name': '乡善集', 'logo': '/assets/images/launch-logo.png', 'slogan': '每一单都帮到一个具体的人'},
        },
        {
            'id': 102, 'certNo': 'CERT-2026-001102', 'holderName': '小兰', 'initial': '小',
            'type': 1, 'typeText': '捐赠证书',
            'issueTime': '2026-10-15 09:31:00', 'issueDate': '2026-10-15',
            'status': 1, 'statusText': '有效', 'revoked': False,
            'photo': '/assets/images/goods-basket.jpg', 'avatar': '',
            'amountText': '30', 'partnerSeq': 102, 'targetName': '助残公益',
            'slogan': '一份支持\n让更多可能发生',
            'copy': '你和 30 位伙伴一起，\n帮残友把山货卖了出去。',
            'brand': {'name': '乡善集', 'logo': '/assets/images/launch-logo.png', 'slogan': '每一单都帮到一个具体的人'},
        },
        {
            'id': 103, 'certNo': 'CERT-2026-000743', 'holderName': '小兰', 'initial': '小',
            'type': 1, 'typeText': '捐赠证书',
            'issueTime': '2026-08-03 09:31:00', 'issueDate': '2026-08-03',
            'status': 0, 'statusText': '已作废', 'revoked': True,
            'photo': '/assets/images/goods-eggs.jpg', 'avatar': '',
            'amountText': '20', 'partnerSeq': 1, 'targetName': '',
            'slogan': '微小的善意\n也能汇成大大的温暖',
            'copy': '感谢你曾经的支持，\n善意从不被遗忘。',
            'brand': {'name': '乡善集', 'logo': '/assets/images/launch-logo.png', 'slogan': '每一单都帮到一个具体的人'},
        },
    ],
    'total': 3, 'pageNum': 1, 'hasMore': False, 'listLoading': False, 'savingId': 0,
    'brand': {'name': '乡善集', 'logo': '/assets/images/launch-logo.png', 'slogan': '助残公益 · 乡村振兴'},
}

# 关于我们：纯静态文案页，无数据依赖
# 关于我们：整页是静态富文本，只有版本号来自 config.version，
# 不补这一行，截图里的版本号永远是空的（真机有值，肉眼比对时最容易误判成「数据没到」）
with open(os.path.join(ROOT, 'config', 'index.js'), encoding='utf-8') as _f:
    _cfg_ver = re.search(r"\n *version: '([^']+)'", _f.read())
PAGE_DATA['pages/about/index'] = {
    'version': _cfg_ver.group(1) if _cfg_ver else '',
    # 主体与客服信息由运营端「平台设置」下发，预览用一份已配置的样例
    'operatorSubject': '会泽县瓦窑农产品有限公司',
    'icpNo': '滇ICP备2024056789号-1',
    'servicePhone': '400-800-1234',
    'serviceWechat': 'xiangshanji-service',
    'serviceQrUrl': '/assets/images/launch-logo.png',
}
# 农户入驻介绍（设计稿 M56，2026-12-07 新增）：纯静态页，数据与 index.js 的 data 一致
PAGE_DATA['pages/farmer-apply-intro/index'] = {
    'benefits': [
        {'icon': 'camera', 'title': '免费拍故事视频', 'desc': '运营上门拍摄并发布'},
        {'icon': 'file-text', 'title': '帮你写商品说明', 'desc': '有违禁词会提前提醒你'},
        {'icon': 'wallet', 'title': '钱直接到你账户', 'desc': '确认收货后 T+3 打款'},
        {'icon': 'truck', 'title': '有人帮你发货', 'desc': '可让家人代管'},
    ],
    'duties': ['有真实的手艺或山货', '能按 48 小时发货', '提供残疾证与身份证明用于认证'],
    'materials': ['身份证正反西（用于身份核验）', '残疾证（用于资质认证）', '手写授权书（我们提供模板）'],
    'moneyFacts': [
        '平台服务费 5%，由平台承担不从中扣',
        '卖不出去不收费，也没有任何保证金',
        '每一笔都能在「收益账单」里查到',
    ],
}
# 协议与隐私（设计稿 M53，2026-12-07 新增）：预览默认展开第一份，便于核对面板样式
_AG_DOCS = [
    ('service', '用户服务协议', '下单、退款与责任边界', 'v1.2'),
    ('privacy', '隐私政策', '头像、地址与认证材料', 'v1.3'),
    ('love', '爱心值规则', '获得、抵扣、捐赠与兑换', 'v1.1'),
    ('farmer', '农户认证与授权说明', '材料留存 24 小时与删除', 'v1.0'),
    ('trade', '平台交易与售后标准', '坏果包赔与发货时效', 'v1.0'),
]
# QA 视觉核对：协议各份文档的 points 必须取自真实源码 agreement/index.js，
# 否则预览里 5 份文档显示同一套文案，视觉核对看到的不是线上文案。
_AG_POINTS = {
    'service': [
        '收集什么：下单所需的收货人、手机号、收货地址，以及支付流水号。',
        '怎么用：仅用于履约发货、售后处理与订单查询，不用于营销推送。',
        '怎么撤回：订单完成前可申请取消；完成后可申请售后，30 天后可要求删除订单记录。',
    ],
    'privacy': [
        '收集什么：微信头像昵称（可拒绝）、收货地址、农户认证材料。',
        '怎么用：头像用于评价与关爱墙展示（可关闭）；认证材料仅审核人员在审核期查看并留痕。',
        '怎么撤回：可在「我的 → 隐私」关闭头像展示；认证材料审核通过后 24 小时内删除或匿名化。',
    ],
    'love': [
        '收集什么：爱心值账户余额、获得与消耗流水，不采集额外个人信息。',
        '怎么用：用于下单抵扣、定向捐赠与换零钱；三账户（公益余额 / 公益积分 / 暖心值）互不转账。',
        '怎么撤回：爱心值不可兑现金，换零钱只动用公益余额；退款会按单原路回收对应爱心值。',
    ],
    'farmer': [
        '收集什么：身份证正反面、残疾证、手写授权书。',
        '怎么用：仅用于身份与资质核验，审核人员在受控范围内查看且每次访问留痕。',
        '怎么撤回：审核通过后 24 小时内删除或匿名化；可随时申请撤回并注销认证。',
    ],
    'trade': [
        '收集什么：订单商品、金额、物流单号与售后申请原因。',
        '怎么用：用于判定履约与售后责任，金额全链路以「分」记录，可随时核对。',
        '怎么撤回：售后申请可在审核前撤回；退款按原支付渠道退回。',
    ],
}
PAGE_DATA['pages/agreement/index'] = {
    'docs': [
        {'key': k, 'title': t, 'desc': d, 'version': v,
         'points': _AG_POINTS.get(k, [])}
        for (k, t, d, v) in _AG_DOCS
    ],
    'openKey': 'service',
    'updateDate': '2026-11-20',
    'plainPoints': [
        '我们只收集下单和认证必需的信息',
        '你的认证材料审核通过后 24 小时内删除或匿名化',
        '爱心值不能兑现金，换零钱只动用公益余额',
    ],
}
PAGE_DATA['pages/help/index'] = {
    # 客服联系方式由运营端下发；预览给一份已配置的样例
    'servicePhone': '400-800-1234',
    'serviceWechat': 'xiangshanji-service',
    'faqs': [
        {'id': 'order', 'title': '订单、支付与取消', 'open': True,
         'text': '待付款订单可在订单详情取消；支付后由商家发货。'},
        {'id': 'refund', 'title': '退款与售后', 'open': False,
         'text': '待收货或已完成订单可申请仅退款。'},
        {'id': 'farmer', 'title': '农户认证与商家版', 'open': False,
         'text': '认证并认领店铺后，农户中心会显示进入商家版。'},
        {'id': 'love', 'title': '爱心值与捐赠', 'open': False,
         'text': '每日暖心获得的爱心值只能捐赠。'},
    ],
}

PAGE_DATA['pages/love-donate-entry/index'] = {
    'projectLoading': False,
    'recommended': {
        'projectId': 1,
        'title': '乡村助残公益项目',
    },
}
PAGE_DATA['pages/love-project-list/index'] = {
    'loading': False,
    'failed': False,
    'list': [{
        'projectId': 1,
        'cover': '/assets/images/charity-1.jpg',
        'title': '乡村助残公益项目',
        'subTitle': '支持残疾人农户稳定生产与销售',
        'recommended': True,
        'progress': 68,
        'raisedText': '68,420',
        'goalText': '100,000',
        'supporters': 1286,
    }],
}
PAGE_DATA['pages/love-project-detail/index'] = {
    # 设计稿 M50：公益项目详情
    'loading': False, 'failed': False, 'submitting': False,
    'projectId': 1,
    'project': {
        'projectId': 1,
        'cover': '/assets/images/charity-1.jpg',
        'slogan': '山里的好物\n也有出路',
        'title': '帮 30 位残友\n把山货卖出去',
        'subTitle': '每卖出一单，多一份收入',
        'intro': '我们与山区残友合作社合作，帮助残友把家乡的山货搬上更多人的餐桌。通过产品包装、渠道支持和技能培训，让他们靠双手获得稳定的收入，走向更有尊严的生活。',
        'progress': 68,
        'raisedText': '68,420', 'raisedYuan': 68420,
        'goalText': '100,000', 'goalYuan': 100000,
        'supporters': 1286, 'supportersText': '1,286',
        'outcomes': [
            {'id': 1, 'text': '已完成 12 位残友的打包技能培训',
             'subText': '提升了包装能力，增加就业机会',
             'time': '11-20', 'costText': '18,000'},
            {'id': 2, 'text': '建成 2 个共享打包工位',
             'subText': '配备包装工具，供更多残友使用',
             'time': '11-08', 'costText': '26,000'},
            {'id': 3, 'text': '首批物流补贴已发放',
             'subText': '减轻发货成本，帮助产品走出去',
             'time': '10-26', 'costText': '12,000'},
        ],
        'updates': [
            {'date': '2024-11-15', 'title': '残友合作社完成首月对账', 'text': '合作社运营逐步走上正轨'},
            {'date': '2024-10-28', 'title': '新增 4 位残友入驻货架', 'text': '更多家乡好物开始被看见'},
        ],
    },
    # 可用爱心资产（三栏）
    'assets': 1280, 'assetsText': '1,280',
    'hasBuckets': True,
    'giftBalance': 160, 'giftText': '160',
    'welfareBalance': 320, 'welfareText': '320',
    'cashBalance': 800, 'cashText': '800',
    'loveRate': 10, 'rateText': '1 元 = 10 个',
    'minLove': 1, 'canDonate': True,
    # 快选 pills + 选中 20
    'tiers': [
        {'love': 1, 'label': '1'}, {'love': 5, 'label': '5'},
        {'love': 20, 'label': '20'}, {'love': 50, 'label': '50'},
    ],
    'selectedTier': 2,
    'amount': '20', 'amountText': '20', 'fenText': '2.00',
    'tip': '约合 ¥2.00 · 最低 1 个',
}

# 供货入驻（E 批次）：招商表单，曝光位「招募卡」与「我的」页入口的落点
PAGE_DATA['pages/lead-form/lead-form'] = LEAD_FORM_DATA


# 其余未覆盖页面：给最小可用数据，避免渲染出空壳后「预览通过」却等于没看
_ADDR = [
    # 设计稿 M49 第一条：默认地址
    {'addressId': 1, 'name': '李秀兰', 'phone': '13800008000', 'phoneMask': '138****8000',
     'region': ['云南省', '曲靖市', '会泽县'], 'regionText': '云南省曲靖市会泽县',
     'detail': '者海镇瓦窑村 3 组 27 号', 'isDefault': True},
    # 第二条：非默认，底部有"设为默认"
    {'addressId': 2, 'name': '岩温叫', 'phone': '15900002211', 'phoneMask': '159****2211',
     'region': ['云南省', '西双版纳州', '勐海县'], 'regionText': '云南省西双版纳州勐海县',
     'detail': '打洛镇边寨村 12 号', 'isDefault': False},
    # 第三条：非默认，底部有"设为默认"
    {'addressId': 3, 'name': '王小妹', 'phone': '13700005566', 'phoneMask': '137****5566',
     'region': ['浙江省', '杭州市', '余杭区'], 'regionText': '浙江省杭州市余杭区',
     'detail': '仓前街道良睦路 128 号 3 栋 502', 'isDefault': False},
]

PAGE_DATA['pages/goods-detail-soldout/index'] = DETAIL_SOLDOUT_DATA

# 「TA 的产品」：从首页故事卡点「我来帮」进来，只按 farmerId 列货。
# 没有分类 chips / 搜索 / 排序 —— 这几块 UI 随分类页一起下线了。
PAGE_DATA['pages/goods-list/index'] = {
    'loading': False, 'failed': False, 'firstLoading': False,
    'farmerId': 1, 'farmerName': D['FARMERS'][0]['name'] if D['FARMERS'] else '',
    # 标题口径同 pages/goods-list/index.js onLoad：有农户名就用「XX的产品」，
    # 兜底是「TA 的产品」（原来写死「她的产品」，李大哥进来也显示「她」）。
    'title': (D['FARMERS'][0]['name'] if D['FARMERS'] else 'TA') + '的产品',
    # 农户名片（设计稿 M02）：头像首字 / 副标 / 认证印章
    'farmerInitial': (D['FARMERS'][0]['name'][:1] if D['FARMERS'] else ''),
    'farmerDesc': '肢体残疾 · 云南曲靖 · 已认证农户',
    'isCertified': True,
    # 列表按 farmerId 过滤（真机走 GET /api/mp/goods/list?farmerId=）。
    # 原来直接取 GOODS_BRIEF[0] 和 [1]，两行分属李大哥和王阿姨，
    # 于是标题是「李大哥家庭农场的产品」，第二行却写着王阿姨 —— 看着像数据串了。
    'goods': [dict(g, priceText='%.2f' % (g['price'] / 100))
              for g in GOODS_BRIEF if g['farmerName'] == D['FARMERS'][0]['name']],
    'pageNum': 1, 'hasMore': False,
}

PAGE_DATA['pages/address-list/index'] = {
    'loading': False, 'failed': False, 'list': _ADDR,
}

PAGE_DATA['pages/address-edit/index'] = {
    'loading': False, 'submitting': False, 'isEdit': True,
    'name': '李大哥', 'phone': '13877218899', 'region': ['湖南省', '长沙市', '岳麓区'],
    'regionText': '湖南省 长沙市 岳麓区', 'detail': '麓山南路 128 号 3 栋 501', 'isDefault': True,
}

PAGE_DATA['pages/message/index'] = {
    # 设计稿 M48：商家视角消息中心
    'loading': False, 'failed': False, 'unread': 2,
    # tab 顺序：全部 → 订单 → 资金 → 认证 → 商品
    'tabs': [{'key': 'all', 'name': '全部'}, {'key': 'order', 'name': '订单'},
             {'key': 'fund', 'name': '资金'}, {'key': 'cert', 'name': '认证'},
             {'key': 'goods', 'name': '商品'}],
    'tab': 'all', 'type': 'all',
    'list': [
        {'msgId': 1, 'key': 'order', 'type': 'order', 'title': '订单待发货提醒', 'unread': True,
         'content': '李大姐的山货铺 · 订单 202612010001\n已超 24 小时未发货',
         'time': '09:24', 'read': False,
         'meta': {'icon': 'box', 'color': 'amber', 'bg': '#F8EBCB'}},
        {'msgId': 2, 'key': 'fund', 'type': 'fund', 'title': '爱心值已入账', 'unread': True,
         'content': '卖货回馈 +86 个 · 订单 202612010001',
         'time': '昨天', 'read': False,
         'meta': {'icon': 'wallet', 'color': 'green', 'bg': '#DDE9DA'}},
        {'msgId': 3, 'key': 'cert', 'type': 'cert', 'title': '农户认证已通过', 'unread': False,
         'content': '恭喜，你可以进入商家版上架商品了',
         'time': '11-20', 'read': True,
         'meta': {'icon': 'shield', 'color': 'green', 'bg': '#DDE9DA'}},
        {'msgId': 4, 'key': 'goods', 'type': 'goods', 'goodsId': 1,
         'title': '商品已下架', 'unread': False,
         'content': '高山土蜂蜜 因描述含医疗功效宣称被平台下架',
         'time': '11-18', 'read': True,
         'meta': {'icon': 'file-text', 'color': 'amber', 'bg': '#F8EBCB'}},
    ],
    'total': 8, 'totalText': '8', 'allRead': False, 'hasMore': False,
}

_F0 = D['FARMERS'][0] if D['FARMERS'] else {}
PAGE_DATA['pages/farmer-story/index'] = {
    'loading': False,
    # 悬浮返回/更多按钮
    'statusBarHeight': 44 * PX2, 'navBarHeight': 44 * PX2, 'capsuleWidth': 88 * PX2,
    # 与 mock GET /api/mp/farmer/detail 同口径（原来这里自造了一个「李建国 + 脐橙」，
    # 和首页故事卡、商品图完全对不上，肉眼核对时会误判成数据 bug）
    'farmer': {
        'farmerId': _F0.get('farmerId'), 'name': _F0.get('name'), 'region': _F0.get('regionFull'),
        'disabilityType': _F0.get('disabilityType'), 'businessType': _F0.get('businessType'),
        'story': _F0.get('story'),
        'authNote': '本故事已取得农户本人书面授权后发布',
        'supporters': {
            'total': 3, 'totalLove': 180,
            'list': [
                {'nickname': '阿**', 'loveAmount': 100, 'time': '2026-11-12'},
                {'nickname': '小**', 'loveAmount': 50, 'time': '2026-11-10'},
                {'nickname': '南**', 'loveAmount': 30, 'time': '2026-11-08'},
            ],
        },
    },
    'disabilityText': (_F0.get('disabilityType') or '') + '残疾',
    'incomeText': '{:,}'.format(int(round((_F0.get('incomeTotal') or 0) / 100))),
    'heroImage': GOODS_BRIEF[0]['mainImage'],
    'videoUrl': '', 'videoPoster': '',
    'displayStory': _F0.get('story'), 'hasStory': True,
    'followed': False, 'followBusy': False,
    'goods': [dict(GOODS_BRIEF[0], priceText='%.2f' % (GOODS_BRIEF[0]['price'] / 100))],
    'goodsLoading': False, 'goodsFailed': False,
    'supportSheet': False, 'supportBalance': 120, 'supportMinLove': 10,
    'supportAmount': 50, 'supportPresets': [10, 50, 100], 'supportBlessing': '',
    'supportSubmitting': False, 'supportRequestId': '', 'supportRate': 10,
    'supportShortTip': '',
    # 谁关爱了 Ta（农户主页版）：头卡里头像叠放 + 人数
    'careTotal': 9, 'carers': CARE_CARERS, 'carersHidden': False,
    'careNote': '等 9 人关爱了 Ta',
    'carersSheet': False, 'carersAll': [], 'carersAllTotal': 0,
}

PAGE_DATA['pages/farmer-story-support/index'] = dict(
    PAGE_DATA['pages/farmer-story/index'], supportSheet=True,
    supportBalance=120, supportMinLove=10, supportAmount=50,
    supportPresets=[10, 50, 100], supportBlessing='', supportSubmitting=False,
    supportShortTip='', supportRate=10)

# 店铺主页（设计稿 M44，2026-12-07 新增）
# 商品复用 mock 的卡片数据，KPI 用一份「有评价、有成交」的样例，便于核对三栏排版
_SHOP_GOODS = [
    {'goodsId': 1, 'name': '土蜂蜜 500g', 'mainImage': _img_of('honey'),
     'priceText': '58.00', 'soldCount': 213, 'soldOut': False,
     'serviceText': '深山百花 自然成熟'},
    {'goodsId': 6, 'name': '野生松茸干片 100g', 'mainImage': _img_of('fungus'),
     'priceText': '128.00', 'soldCount': 86, 'soldOut': False,
     'serviceText': '高山采摘 香气浓郁'},
    {'goodsId': 3, 'name': '山核桃 500g', 'mainImage': _img_of('apple'),
     'priceText': '36.00', 'soldCount': 215, 'soldOut': False,
     'serviceText': '自然晾晒 颗粒饱满'},
    {'goodsId': 4, 'name': '高山玉米糁 1kg', 'mainImage': _img_of('rice'),
     'priceText': '28.00', 'soldCount': 142, 'soldOut': False,
     'serviceText': '农家种植 粗粮健康'},
    {'goodsId': 5, 'name': '农家干辣椒 250g', 'mainImage': _img_of('greens'),
     'priceText': '25.00', 'soldCount': 97, 'soldOut': False,
     'serviceText': '自然晾晒 微辣提香'},
    {'goodsId': 7, 'name': '野生黑木耳 100g', 'mainImage': _img_of('fungus'),
     'priceText': '32.00', 'soldCount': 320, 'soldOut': True,
     'serviceText': '山林采摘 肉厚爽脆'},
]
PAGE_DATA['pages/shop-home/index'] = {
    'farmerId': '1',
    'loading': False,
    'failed': False,
    'home': {
        'farmerId': 1,
        'shopId': 1,
        'name': '李大姐',
        # 头像只显示首字（设计稿 M44），JS 里算的逻辑预览不执行，这里直接给
        'initial': '李',
        'shopName': '李大姐的山货铺',
        'intro': '山里的好东西，自己晒、自己装',
        'region': '云南曲靖会泽县',
        'disabilityType': '肢体残疾',
        'disabilityText': '肢体残疾',
        'businessHours': '08:00-20:00',
        'notice': '冬季蜜源少，本月每日限 20 瓶，拍完等下一季',
        'openNow': True,
        'onSaleCount': 12,
        'dealCount': 86,
        'goodRate': 98,
        'hasReview': True,
        'categories': [
            {'categoryKey': 'honey', 'name': '蜂蜜', 'count': 3},
            {'categoryKey': 'dry', 'name': '山菌', 'count': 2},
            {'categoryKey': 'grain', 'name': '粮油', 'count': 4},
            {'categoryKey': 'hand', 'name': '手作物', 'count': 3},
        ],
        'followed': False,
    },
    'activeCat': '',
    'goods': _SHOP_GOODS,
    'goodsLoading': False,
    'goodsFailed': False,
    'hasMore': False,
    'pageNum': 1,
    'firstLoading': False,
    'following': False,
    'followBusy': False,
}
# 同页「无评价」态：好评率要显示「—」而不是 0%
PAGE_DATA['pages/shop-home-noreview/index'] = dict(
    PAGE_DATA['pages/shop-home/index'],
    home=dict(PAGE_DATA['pages/shop-home/index']['home'],
              hasReview=False, goodRate=0, dealCount=0, onSaleCount=1),
    goods=_SHOP_GOODS[:1])

# 认证结果 · 入驻通过（设计稿 M60，2026-12-07 新增）
_CERT_OK = {
    'farmerId': 1, 'name': '李大姐', 'certStatus': 1, 'certText': '已认证',
    'regionText': '云南曲靖会泽县', 'disabilityText': '肢体残疾',
    'certTimeText': '2026-11-12 15:40',
}
PAGE_DATA['pages/farmer-cert-result/index'] = {
    'loading': False,
    'failed': False,
    'cert': _CERT_OK,
    'merchant': {
        'account': 'merch_100286',
        'name': '李大姐',
        'unactivated': True,
        'activateCode': '7K3P9W',
        'activateExpireAt': 0,
        'activateExpireText': '2026-11-13 15:40',
    },
    'steps': [
        {'n': 1, 'title': '设置店铺发货信息', 'desc': '运费与营业地址，不设置无法打单',
         'url': '/pages/merchant/shop/index'},
        {'n': 2, 'title': '上架第一件商品', 'desc': '拍照、写价格与库存，默认下架需手动上架',
         'url': '/pages/merchant/goods-edit/index'},
        {'n': 3, 'title': '让运营帮你拍故事', 'desc': '拍完自动发布到首页',
         'url': '/pages/merchant/videos/index'},
    ],
}

PAGE_DATA['pages/goods-detail-reviews/index'] = dict(
    DETAIL_DATA, reviewSheet=True, reviewsLoading=False, reviewsFailed=False,
    reviews=[
        {'reviewId': 1, 'nickname': '刘**', 'rating': 5, 'content': '给爸妈买的，他们说和老家味道一样。',
         'specText': '3斤装', 'createTimeText': '2026-11-12'},
        {'reviewId': 2, 'nickname': '李**', 'rating': 5, 'content': '收到就拆了，很新鲜，包装也扎实，家里老人很喜欢。',
         'specText': '3斤装', 'createTimeText': '2026-11-11'},
        {'reviewId': 3, 'nickname': '王**', 'rating': 4, 'content': '物流比预期快，个头匀称，会再买。',
         'specText': '3斤装', 'createTimeText': '2026-11-10'},
        {'reviewId': 4, 'nickname': '陈**', 'rating': 5, 'content': '分量足，坏果很少，客服回复也及时。',
         'specText': '3斤装', 'createTimeText': '2026-11-09'},
    ])

PAGE_DATA['pages/order-review/index'] = {
    'orderNo': '202612010001', 'loading': False, 'failed': False,
    'order': {'orderNo': '202612010001', 'status': 3},
    'stars': [1, 2, 3, 4, 5],
    'ratingTexts': {1: '差评', 2: '一般', 3: '还行', 4: '满意', 5: '非常满意'},
    'scaleLabels': ['差评', '一般', '还行', '满意', '非常满意'],
    'hasPending': True, 'submitting': False,
    'items': [
        {'goodsId': 1, 'skuId': 101,
         'goodsName': '高山土蜂蜜', 'spec': '500g',
         'qty': 1, 'image': _img_of('honey'), 'priceText': '58.00',
         'reviewed': True, 'rating': 3,
         'content': '蜂蜜很纯，冲水后有野花香气，包装也仔细，一瓶都没漏。',
         'replyContent': ''},
        {'goodsId': 2, 'skuId': 102,
         'goodsName': '野山菌礼盒', 'spec': '250g',
         'qty': 1, 'image': _img_of('fungus'), 'priceText': '46.00',
         'reviewed': False, 'rating': 0, 'content': '', 'replyContent': ''},
    ],
}

PAGE_DATA['pages/merchant/reviews/index'] = {
    'loading': False, 'failed': False, 'pageNum': 1, 'hasMore': False, 'total': 24,
    'stars': [1, 2, 3, 4, 5],
    'replySheet': False, 'replyReview': None, 'replyContent': '', 'replySubmitting': False,
    'list': [
        {'reviewId': 1, 'nickname': '小*兰', 'nicknameInitial': '小', 'rating': 5,
         'createTimeText': '2026-11-28',
         'goodsName': '高山土蜂蜜', 'goodsImage': _img_of('honey'),
         'specText': '500g×1',
         'content': '蜂蜜很纯，老人孩子都喜欢，包装也仔细。',
         'replyContent': '谢谢喜欢，下一季蜜下来给您留两瓶。', 'replyTimeText': '2026-11-29',
         'replyByName': '李大姐'},
        {'reviewId': 2, 'nickname': '岩*叫', 'nicknameInitial': '岩', 'rating': 5,
         'createTimeText': '2026-11-28',
         'goodsName': '野山菌礼盒', 'goodsImage': _img_of('fungus'),
         'specText': '250g×1',
         'content': '菌子很香，煮汤颜色正，就是物流慢了一天。',
         'replyContent': '', 'replyTimeText': '', 'replyByName': ''},
    ],
}

# ---- plans/009 家人代管：代管发货台（D1「只能发货」） ----
# 这两屏是「授权边界」的界面证据：横幅必须写清只能发货，卡片不给金额。
PAGE_DATA['pages/merchant/deliver/index'] = {
    'loading': False, 'failed': False, 'shipping': '', 'total': 3,
    'ctx': {'delegated': True, 'role': 'deliver', 'ownerName': '李大姐',
            'shopName': '李大姐的店铺', 'pendingShipCount': 3},
    'list': [
        {'orderNo': '2024051700012345', 'createTimeText': '2024-05-17 14:32',
         'summary': '高山土蜂蜜 500g ×1',
         'goodsBrief': ['高山土蜂蜜 500g ×1', '野山菌礼盒 ×1'],
         'receiverName': '王小雨', 'receiverPhone': '138 0013 8000',
         'receiverAddress': '云南省昆明市五华区学府路56号 立德花园3栋802室', 'canShip': True},
        {'orderNo': '2024051700012346', 'createTimeText': '2024-05-17 13:20',
         'summary': '高山土蜂蜜 500g ×1',
         'goodsBrief': ['高山土蜂蜜 500g ×1', '野山菌礼盒 ×1'],
         'receiverName': '李明', 'receiverPhone': '186 1234 5678',
         'receiverAddress': '云南省大理州大理市下关街道人民路128号 洱海名筑5栋301室', 'canShip': False},
    ],
}

# ---- plans/009 家人代管：店主管理页（邀请码已生成、已有 1 位代管人） ----
PAGE_DATA['pages/merchant/delegate/index'] = {
    'loading': False, 'failed': False, 'asDelegate': False, 'canInvite': True,
    'creating': False, 'busyMemberId': 0, 'memberCount': 1, 'maxMembers': 3,
    'inviteLeft': '剩余 47 秒后失效',
    'inviteShort': '825 374',
    'invite': {'code': '9f3c1a7d2b45e80694c1d3f70a2b5e8c', 'ttlHours': 24},
    'scope': {
        'canDo': ['查看订单与收件信息', '填写快递单号发货', '查看待发货数量'],
        'cannot': ['改价、改库存、上下架商品', '审核退款', '查看结算金额', '修改店铺设置'],
        'note': '此码 24 小时内有效，仅能使用一次。',
    },
    'members': [
        {'memberId': 1, 'nickname': '李小明', 'avatarChar': '李', 'role': 'deliver', 'roleText': 'deliver',
         'bindTimeText': '2026-11-28'},
    ],
}

# ---- plans/009 家人代管：代管人加入页（未代管 = 输入邀请码） ----
PAGE_DATA['pages/mine/delegate-join/index'] = {
    'loadingCurrent': False, 'submitting': False, 'current': None, 'code': '',
}

PAGE_DATA['pages/delegate-join-joined/index'] = {
    'loadingCurrent': False, 'submitting': False, 'code': '',
    'current': {'ownerName': '王秀兰', 'shopName': '秀兰农家小院',
                'role': 'deliver', 'pendingShipCount': 2},
}

PAGE_DATA['pages/refund-apply/index'] = {
    'loading': False, 'submitting': False, 'reasonIndex': 0, 'received': 0,
    'reasons': ['未收到货', '快递长时间未送达', '与商家协商一致', '商品信息描述不符', '其他'],
    # images 是「URL 字符串数组」（wxml 里 src="{{item}}"、wx:key="*this"），
    # 之前写成 [{url: …}] 对象，缩略图渲染成破图
    'desc': '已经 5 天没发货，物流也没有揽收记录',
    'images': [_img_of('honey')],
    'amountText': '116.00',
    'order': {
        'orderNo': '20261011103812', 'amountText': '116.00',
        'items': [
            {'goodsName': '高山土蜂蜜', 'image': _img_of('honey'),
             'spec': '500g', 'qty': 1, 'priceText': '58.00'},
            {'goodsName': '高山土蜂蜜', 'image': _img_of('honey'),
             'spec': '500g', 'qty': 1, 'priceText': '58.00'},
        ],
    },
}

# 生成海报（原型第三屏）：屏幕这张卡与 canvas 出图同一套坐标。
# 用「未配置小程序码」这一态做默认预览 —— 它是当前真实状态（服务端没有 AppSecret），
# 走的是「推荐码 + 微信搜索」分支；有码分支靠 e2e 断言守，不靠截图。
PAGE_DATA['pages/poster/index'] = {
    'loading': False, 'failed': False, 'saving': False,
    'goodsId': 3101,
    'mainImage': GOODS_BRIEF[5]['mainImage'],
    'name': '手工晒萝卜干',
    'quote': '她一个人种两亩地，晒的萝卜够脆，一冬天能切八百斤。',
    'sign': '王秀兰 · 助残农户',
    'region': '河北保定 · 肢体残疾',
    'hasCode': False, 'codeSrc': '', 'codeBase64': '',
    'inviteCode': '8FUJCR',
    'codeTip': '「乡善集」\n填推荐码 8FUJCR 找到我',
    'tip': '朋友在微信里搜「乡善集」小程序，填推荐码 8FUJCR 也能找到你',
}

# 小摊的未配置 + 未绑定态：比例没配时货架每件货显示「比例待配置」，
# 未绑定时显示「填推荐码」。默认态这两块 UI 都不出现，必须单独出一帧。
PAGE_DATA['pages/stall-noconfig/index'] = dict(
    PAGE_DATA['pages/distribute/index'],
    bound=False, inviterNickname='', inviterBindTimeText='',
    rateText='未配置', rateConfigured=False,
    pendingLoveText='0', pendingCount=0, nextFreezeText='',
    invitees=[], inviteeCount=0,
    # 头部「本月爱心值 / 本月成交」与下方「近 30 天回馈」是同一个口径，
    # 回馈清零了这两处还留 4,860 / 28 就是自相矛盾的数据
    monthInText='0', monthOrderCount=0,
    exchangeableText='0', yuanText='0.00',
    earnTotalText='0', earnSelfText='0', earnSelfCount=0,
    earnReferralText='0', earnReferralCount=0,
    recent=[],
    # 未配置比例时货架上每件货的爱心值都是 null → 「比例待配置」+ 灰态样式，
    # 这是货架唯一的降级分支，不在这里造数据就永远核对不到
    shelf=dict(PAGE_DATA['pages/distribute/index']['shelf'],
               list=[dict(g, love=None, loveText='', loveLabel='比例待配置')
                     for g in SHELF['list'][:2]]),
)

# 我的·未完善资料态：已授权但没填昵称/头像时，头部应显示「完善资料」而不是「点击登录」
PAGE_DATA['pages/mine-incomplete/index'] = dict(
    PAGE_DATA['pages/mine/index'],
    profileDone=False,
)
# 故事流空态：所有农户都没在售商品。
# 不给第二份数据，「暂时还没有故事」这屏就没人核对过。
PAGE_DATA['pages/home-empty/index'] = dict(
    PAGE_DATA['pages/home/index'],
    stories=[], total=0, index=0, current=None, showWho=False,
)

# 故事流视频态：config.STORY_VIDEO.enabled 打开 + 这条真的配了竖版视频才走 video 分支。
# 线上开关默认关着，所以默认帧永远看不到这块 UI —— 单独出一帧，
# 将来客户给了视频、「只改一个开关」就上线时，至少这段排版是被核对过的。
_STORY_VIDEO_ONE = dict(
    STORY_FEED[0],
    videoUrl='https://cdn.x-zhu.example.com/story/demo-9x16.mp4',
    videoDurationSec=15,
)
PAGE_DATA['pages/home-video/index'] = dict(
    PAGE_DATA['pages/home/index'],
    stories=[_STORY_VIDEO_ONE] + STORY_FEED[1:],
    current=_STORY_VIDEO_ONE,
    videoOn=True, videoMuted=True, videoRatio=38,
    # 播放控件：播放中、进度条已唤出（3s 会自动收起，这里是「刚点过」的形态）
    chromeOn=True, paused=False, pbarFill=38,
    timeCurText='00:05', timeDurText='00:15',
)
PAGE_DATA['pages/home-video-error/index'] = dict(
    PAGE_DATA['pages/home/index'],
    stories=STORY_FEED, current=STORY_FEED[0] if STORY_FEED else None,
    videoOn=False, videoLoading=False, videoError=True,
)

# 清屏态：文字层全部隐藏，只剩画面 + 底部细进度线 + 退出提示。
# 这一帧是需求一的验收依据 —— 默认态永远看不到它。
PAGE_DATA['pages/home-clear/index'] = dict(
    PAGE_DATA['pages/home-video/index'],
    clearMode=True, chromeOn=False,
)

# 拖动进度条：拖动中=暂停 + 时间跟着手指走（01:10 / 00:15 这种错位就是 bug）
PAGE_DATA['pages/home-seek/index'] = dict(
    PAGE_DATA['pages/home-video/index'],
    dragOn=True, dragRatio=0.72, pbarFill=72, paused=True,
    timeCurText='00:10', timeDurText='00:15',
)

# 关爱者完整列表：点「等 N 人关爱了 Ta」才展开，默认态看不到
PAGE_DATA['pages/home-carers/index'] = dict(
    PAGE_DATA['pages/home-video/index'],
    carersSheet=True, carersAll=CARE_CARERS, carersAllTotal=9,
)

# 每日暖心到账横幅：只在当天首次进故事流出现一次，之前 Mock 不发放 stay，这块 UI 从来没被核对过。
# 文案 20 字，要确认顶部横幅不截断、不压住导航栏。
PAGE_DATA['pages/home-stay/index'] = dict(
    PAGE_DATA['pages/home-video/index'],
    stayTip='每日暖心 +10 爱心值（可捐赠，不可换零钱）',
)


# 预览顺序 = app.json 注册顺序（小程序里「首页」就是第一个 tab 页，顺序有实际意义）。
# 曾经这里手写一份顺序、shoot_preview.py 又硬编码另一份名字列表，
# 两边不一致导致截图文件名与内容整体错位 —— 现在只保留 app.json 这一个事实源。
PAGE_LABELS = {
    'pages/launch/index': '启动页',
    'pages/home/index': '故事', 'pages/mine/index': '我的',
    'pages/my-following/index': '我收藏的店铺',
    'pages/farmer-views/index': '最近浏览',
    'pages/category/index': '分类',
    'pages/goods-list/index': 'TA 的产品', 'pages/goods-detail/index': '商品详情',
    'pages/search/index': '搜索',
    'pages/order-confirm/index': '确认订单', 'pages/pay-result/index': '支付成功·助农凭证',
    'pages/poster/index': '一起做公益',
    'pages/order-list/index': '我的订单',
    'pages/order-detail/index': '订单详情', 'pages/refund-apply/index': '申请售后',
    'pages/order-review/index': '评价订单',
    'pages/farmer-list/index': '助残专区',
    'pages/merchant/workbench/index': '我的卖货台',
    'pages/merchant/goods-list/index': '商家商品',
    'pages/merchant/goods-edit/index': '商家上货',
    'pages/merchant/order-list/index': '商家订单',
    'pages/merchant/order-detail/index': '商家订单详情',
    'pages/merchant/reviews/index': '商家评价',
    'pages/merchant/settlement/index': '商家结算',
    'pages/merchant/shop/index': '商家店铺设置',
    'pages/merchant/search/index': '商家搜索',
    'pages/merchant/videos/index': '商家故事视频',
    'pages/farmer-story/index': '农户故事', 'pages/address-list/index': '地址管理',
    'pages/address-edit/index': '编辑地址', 'pages/message/index': '消息中心',
    'pages/farmer-center/index': '农户中心', 'pages/farmer-apply/index': '农户认证',
    'pages/farmer-income/index': '收益账单', 'pages/farmer-material-log/index': '材料访问记录',
    'pages/exposure-buy/index': '视频加热',
    'pages/distribute/index': '我的小摊',
    'pages/love/index': '我的爱心',
    'pages/love-exchange/index': '换零钱',
    'pages/love-donate/index': '爱心捐赠',
    'pages/love-duration/index': '公益时长',
    'pages/cert-list/index': '我的证书',
    'pages/medal-wall/index': '我的勋章',
    'pages/lead-form/lead-form': '供货入驻',
    'pages/about/index': '关于我们',
    'pages/help/index': '帮助与客服',
    # 2026-12-07 新增两页（设计稿 M56 / M53）
    'pages/farmer-apply-intro/index': '农户入驻介绍',
    'pages/agreement/index': '协议与隐私',
    'pages/shop-home/index': '店铺主页',
    'pages/farmer-cert-result/index': '认证结果·通过',
}
PAGES = [(p, PAGE_LABELS.get(p, p.split('/')[1])) for p in _registered_pages()]

# 关键状态补充：同一个页面往往有多套 UI（老路径 / 快递待收货 / 已完成…），
# 只渲染「默认状态」等于漏检。EXTRA_STATES 声明同页的第二个状态，
# 复用同一份 wxml/wxss，只换 PAGE_DATA。
EXTRA_STATES = [
    ('pages/merchant-workbench-empty/index', '我的卖货台·空店铺',
     'pages/merchant/workbench/index'),
    # plans/009：代管人已经加入后的加入页（没有输入框，只有当前代管关系）
    ('pages/delegate-join-joined/index', '加入商家·已在代管',
     'pages/mine/delegate-join/index'),
    ('pages/merchant-goods-platform-off/index', '商家商品·平台下架',
     'pages/merchant/goods-list/index'),
    ('pages/order-detail-express/index', '订单详情·待收货',
     'pages/order-detail/index'),    ('pages/goods-detail-soldout/index', '商品详情·已售罄',
     'pages/goods-detail/index'),
    ('pages/goods-detail-own/index', '商品详情·自己店铺商品',
     'pages/goods-detail/index'),
    ('pages/order-confirm-deduct/index', '确认订单·自购抵扣',
     'pages/order-confirm/index'),
    # 首页故事流的三态里，「加载失败 / 还没有故事」只有 wx:elif/else 分支才渲染，
    # 默认有故事态永远看不到，必须单独出一份
    ('pages/home-empty/index', '故事·空态',
     'pages/home/index'),
    ('pages/home-video/index', '故事·视频播放',
     'pages/home/index'),
    ('pages/home-video-error/index', '故事·视频无法播放',
     'pages/home/index'),
    # 清屏 / 拖动进度条 / 关爱者列表：三个都是「点击之后」才出现的状态，
    # 只出默认帧等于这三块 UI 从来没被核对过
    ('pages/home-clear/index', '故事·清屏态',
     'pages/home/index'),
    ('pages/home-seek/index', '故事·拖动进度条',
     'pages/home/index'),
    ('pages/home-carers/index', '故事·关爱者列表',
     'pages/home/index'),
    # 每日暖心到账横幅：只在当天首次进故事流出现一次，默认帧里从来没有这块 UI
    ('pages/home-stay/index', '故事·暖心到账',
     'pages/home/index'),
    # 结算配置未就绪时的凭证：金额整块换成「配置生效后自动计算」，默认态看不到
    ('pages/pay-result-pending/index', '助农凭证·未配置',
     'pages/pay-result/index'),
    # 小摊未配置 + 未绑定：「比例待配置」「填推荐码」两块只在降级态出现
    ('pages/stall-noconfig/index', '我的小摊·未配置',
     'pages/distribute/index'),
    # 已授权但没填昵称/头像：头部文案与角色区是另一条分支
    ('pages/mine-incomplete/index', '我的·未完善资料',
     'pages/mine/index'),
    # 农户认证进度：审核中与已通过是两条分支
    ('pages/farmer-center-pending/index', '农户中心·审核中',
     'pages/farmer-center/index'),
    # 收益账单：默认按订单收起，点开才看商品明细
    ('pages/farmer-income-expanded/index', '收益账单·展开订单',
     'pages/farmer-income/index'),
    # 首次认证的可编辑态：已选 / 失败重试 / 未选三种材料状态
    ('pages/farmer-apply-edit/index', '认证档案·可编辑',
     'pages/farmer-apply/index'),
    # 兑换页两态：提交成功后的结果卡、余额不够起兑的锁定说明，
    # 默认态（有输入框）都渲染不到，不各出一帧等于这两块 UI 永远没被核对过
    ('pages/love-exchange-done/index', '换零钱·已提交',
     'pages/love-exchange/index'),
    ('pages/love-exchange-short/index', '换零钱·不足起兑额',
     'pages/love-exchange/index'),
    # 捐赠页两态：结果卡（不可撤回说明）与余额不足锁定，默认态都渲染不到
    ('pages/love-donate-done/index', '爱心捐赠·已捐出',
     'pages/love-donate/index'),
    ('pages/love-donate-short/index', '爱心捐赠·不足起捐额',
     'pages/love-donate/index'),
    ('pages/love-donate-cert/index', '证书发放动效',
     'pages/love-donate/index'),
    # 时长页空态：新用户还没确认收货，明细区只渲染 empty 分支，默认帧看不到
    ('pages/love-duration-empty/index', '公益时长·空态',
     'pages/love-duration/index'),
    # 2026-11-16 改版：评价弹层与爱心支持弹层都是点击后才出现，默认帧看不到
    ('pages/goods-detail-reviews/index', '商品详情·评价弹层',
     'pages/goods-detail/index'),
    ('pages/farmer-story-support/index', '农户故事·爱心支持弹层',
     'pages/farmer-story/index'),
    # 主体信息公示的另两支：豁免户（个人自销农副产品）与「已录未核验」，
    # 默认帧走的是「营业执照」那支，这两块 UI 不单独出帧就等于没核对
    ('pages/shop-license-exempt/index', '经营主体·免登记说明',
     'pages/shop-license/index'),
    ('pages/shop-license-none/index', '经营主体·暂未公示',
     'pages/shop-license/index'),
]

# app.json 里 tabBar.list 的三个页签；主状态与副状态都要按这个下标高亮
TAB_INDEX = {'pages/home/index': 0, 'pages/love/index': 1, 'pages/mine/index': 2}

# 结构天生就短的页面：表单、单一列表、纯提示页。用 1500B 阈值量它们没有意义，
# 但也不能一律放过 —— 所以白名单不是「免检」而是「改查关键文案」：
# 每条写清为什么短 + 渲染结果里必须出现的文案，文案对不上照样报错。
# 这样纯提示页（如故事流空态，只有两行字 < 600B）不会被长度误判成空白。
SHORT_PAGE_OK = {
    'pages/address-edit/index': ('新增 / 编辑地址表单，4 行输入 + 开关 + 保存按钮', ['保存']),
    # 搜索初始态只有搜索框 + 历史 + 热搜，没有商品列表，字节数天然少；
    # 必须核对两块区块和热搜词真的渲染出来（不是空白页）
    'pages/search/index': ('搜索初始态，历史 + 热搜两块', ['搜索历史', '大家都在搜', '土鸡蛋']),
    # 分类 / 搜索 / 排序全部下线后，这页就只剩一串商品 + 到底提示
    'pages/goods-list/index': ('TA 的产品：单一商品列表，无筛选无搜索', ['李大哥家庭农场的产品']),
    # 空态本就只有一句话 + 一行说明
    'pages/home-empty/index': ('故事流空态，纯提示页', ['暂时还没有故事']),
    'pages/home-video-error/index': ('视频加载失败态', ['视频暂时无法播放', '重试', '下一条']),
    # 未配置态比默认态少了抵扣 / 推广人两行，但必须出现「配置生效后自动计算」这句兜底文案
    'pages/pay-result-pending/index': ('助农凭证未配置态，少两行明细',
                                       ['商家负责商品质量与发货', '平台提供订单留痕']),
    # 海报页没有列表，只有一张卡：字节数天然少，必须核对「码位降级」这两句在不在
    'pages/poster/index': ('海报单卡，无列表', ['每一单都帮到一个具体的人', '微信搜索小程序', '8FUJCR']),
    # 证书列表就两张卡，字节数天然少；必须核对捐赠证书文案/编号/品牌/位次真的渲染出来了
    'pages/cert-list/index': ('证书列表，两张卡', ['捐赠证书', '乡善集', 'CERT-2026-0001', '第 2 位爱心伙伴', '已作废']),
    # 勋章墙三种状态同框：已点亮 / 未达成 / 即将上线，稀缺度文案必须出现
    'pages/medal-wall/index': ('勋章墙三态同框', ['初遇暖阳', '仅 1.54% 拥有', '未达成', '即将上线', '保存勋章卡']),
    # 启动页只有标题 + logo + 一句话，字节数天然少；三处文案必须都在
    'pages/launch/index': ('启动页纯视觉，标题/按钮/口号', ['乡善集', '一起做公益', '汇聚乡村善意']),
    # 商家版列表页：单条演示数据 + 底部提示，字节数天然少；核对关键操作文案
    'pages/merchant/goods-list/index': ('商家商品：单条演示数据', ['我的商品', '竹编果篮', '上架新商品', '在售']),
    'pages/merchant/order-list/index': ('商家发货：单条演示订单', ['待发货', '去发货', '杨小满', '运单号']),
    'pages/merchant/videos/index': ('商家只读故事视频：单条演示',
                                    ['故事视频由运营帮你发布', '运营已发布', '清晨果园里的第一筐番茄']),
    'pages/merchant/settlement/index': ('商家结算摘要：卡片 + 单条记录',
                                        ['待收货款', '钱款记录', '128.60', '等待平台确认']),
    'pages/goods-detail-own/index': ('自己店铺商品：购买入口收起',
                                     ['这是您自己的商品', '无法购买']),
    # plans/009：代管人加入页是表单页，只有说明 + 输入框 + 权限边界，
    # 「不能做什么」这段是授权的核心信息，必须逐条核到
    'pages/mine/delegate-join/index': ('代管加入表单：说明 + 输入 + 权限边界',
                                       ['加入并开始代管', '填写快递公司和运单号完成发货',
                                        '审核退款', '查看结算金额', '随时可以在']),
    # 同页「已在代管」态：没有输入框，只剩状态卡 + 退出按钮
    'pages/delegate-join-joined/index': ('代管加入页·已在代管',
                                         ['你在代管', '仅发货权限', '进入代管发货', '退出代管']),
    # ----- 2026-12-07 补登记：以下三页此前未登记，被「内容过短」误判成 WARN -----
    # 它们本来就是单卡 / 单条内容页，字节数天然少；关键是核对内容真的渲染出来了。
    # 逐条验证过以下几处文案都在产物里，不是空白页。
    # 公益项目列表：单卡（封面 + 推荐标 + 标题 + 副标题 + 进度 + 三列金额）
    'pages/love-project-list/index': ('公益项目列表：单卡',
                                      ['公益项目', '乡村助残公益项目', '推荐', '已筹', '目标', '68%', '人支持']),
    # 经营主体页的两个极简态：正文只有一句说明 + 返回，属设计稿要求的最简状态
    'pages/shop-license-exempt/index': ('经营主体·免登记说明（极简态）',
                                        ['经营主体', '免登记']),
    'pages/shop-license-none/index': ('经营主体·暂未公示（极简态）',
                                      ['经营主体', '暂未公示']),
}


def _check_coverage():
    """
    未给 PAGE_DATA 的页面必须显式告警。
    之前 PAGES 硬编码 12 页，M2/M3 新增的门店/履约页面全部漏掉，
    「预览通过」并不代表新页面被看过 —— 这个检查就是为了堵这个洞。
    """
    return [p for p, _ in PAGES if p not in PAGE_DATA], []


# EXTRA_STATES 的 key 是合成的（pages/xxx-yyy），真正跑的是 src_page 那一列的页面
_BASE_OF = {k: src for k, _label, src in EXTRA_STATES}

# ------------------------------------------------------------------ #
# 3.5 页面默认值打底：fixture 只写「这一屏要演示的那几个状态」，
#     其余键由页面自己的 Page({data}) 提供（见 load_page_defaults）。
#     没有这一层，页面新增的 data 键在预览里永远是缺失的，
#     依赖它的 wx:if 判假 → 整块内容静默消失，而自检只看「有没有泄漏」，看不见「少了整块」。
# ------------------------------------------------------------------ #
for _key, _data in PAGE_DATA.items():
    _defaults = PAGE_DEFAULTS.get(_BASE_OF.get(_key, _key))
    if _defaults:
        for _k, _v in _defaults.items():
            _data.setdefault(_k, _v)


# ------------------------------------------------------------------ #
# 4. 样式：拼装 + rpx→px（按 750px 视口，1rpx = 1px）
# ------------------------------------------------------------------ #
IMPORT_RE = re.compile(r'@import\s+(?:url\()?["\']([^"\']+)["\']\)?\s*;')


def read_css(path, seen=None):
    """
    读取 wxss 并递归展开本地 @import（如 app.wxss 里引的 utils/icons.wxss）。
    早期版本直接删掉 @import，导致预览里所有图标（.ic-*）全丢，视觉核对形同虚设。
    远程 @import 一律丢弃（预览不联外网）。
    """
    seen = seen if seen is not None else set()
    key = os.path.normcase(os.path.abspath(path))
    if key in seen or not os.path.exists(path):
        return ''
    seen.add(key)
    src = open(path, encoding='utf-8').read()

    def rep(m):
        target = m.group(1)
        if re.match(r'^\w+:', target):  # http(s) 等远程
            return ''
        return read_css(os.path.join(os.path.dirname(path), target), seen)

    return IMPORT_RE.sub(rep, src)


def _component_css_parts():
    """
    扫 components/ 目录自动纳入样式，不再硬编码组件清单。
    之前写死 6 个组件，M2 新增的 shop-card 被漏掉，门店卡片在预览里完全没有样式
    （门店名重复、分层标签掉到卡片外），而「预览通过」完全看不出来。
    """
    comp_dir = os.path.join(ROOT, 'components')
    parts = []
    if os.path.isdir(comp_dir):
        for c in sorted(os.listdir(comp_dir)):
            wxss = os.path.join(comp_dir, c, 'index.wxss')
            if os.path.exists(wxss):
                parts.append(read_css(wxss))
    return parts


def load_css():
    parts = [read_css(os.path.join(ROOT, 'app.wxss'))]
    # 全局组件样式（预览里全部加载，避免遗漏）
    parts.extend(_component_css_parts())
    parts.append(read_css(os.path.join(ROOT, 'custom-tab-bar', 'index.wxss')))
    for page, _ in PAGES:
        parts.append(read_css(os.path.join(ROOT, page + '.wxss')))
    css = '\n'.join(p for p in parts if p)
    css = re.sub(r'(\d*\.?\d+)rpx', lambda m: f'{m.group(1)}px', css)
    css = css.replace('page {', 'body {').replace('page{', 'body{')
    css = css.replace('100vh', '1560px')
    return css


def render_tabbar(page):
    tb = load_component('tabbar')
    return render_nodes(tb["children"], wrap_ctx({
        'selected': TAB_INDEX[page],
        'list': [{'pagePath': '/pages/home/index', 'text': '故事', 'icon': 'leaf'},
                 {'pagePath': '/pages/love/index', 'text': '我的爱心', 'icon': 'star'},
                 {'pagePath': '/pages/mine/index', 'text': '我的', 'icon': 'user'}],
    }))


def build():
    css = load_css()
    frames = []
    for page, label in PAGES:
        wxml = open(os.path.join(ROOT, page + '.wxml'), encoding='utf-8').read()
        tree = collect_templates(parse(wxml))
        ctx = wrap_ctx(PAGE_DATA.get(page, {}))
        body = render_nodes(tree['children'], ctx)
        tabbar = ''
        # 三个 tab 页才挂页签；自定义 TabBar 是 fixed 浮层，预览里必须一起渲染，
        # 否则「按钮被页签压住」这类问题截图看不出来
        if page in TAB_INDEX:
            tabbar = render_tabbar(page)
        frames.append(
            f'<div class="dev"><div class="dev-label">{label}<span>{page}</span></div>'
            f'<div class="phone"><div class="screen"><div class="viewport">{body}</div>{tabbar}</div></div></div>'
        )

    # 同页的第二状态：复用模板只换数据，用于核对「老路径 / 社区」等分支 UI
    for data_key, label, src_page in EXTRA_STATES:
        tree = collect_templates(parse(open(os.path.join(ROOT, src_page + '.wxml'), encoding='utf-8').read()))
        body = render_nodes(tree['children'], wrap_ctx(PAGE_DATA.get(data_key, {})))
        # 副状态同样要挂页签：空态/清屏态/各弹窗态的底部安全区问题只在主状态里看不全
        tabbar = render_tabbar(src_page) if src_page in TAB_INDEX else ''
        frames.append(
            f'<div class="dev"><div class="dev-label">{label}<span>{src_page}</span></div>'
            f'<div class="phone"><div class="screen"><div class="viewport">{body}</div>{tabbar}</div></div></div>'
        )

    html = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<title>乡善集 · 小程序端视觉预览</title>
<style>
/* ===== 预览外壳（不参与小程序构建） ===== */
body{{margin:0;background:#ECE9E0;font-family:"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif}}
.stage{{display:flex;flex-wrap:wrap;gap:48px;padding:40px;align-items:flex-start}}
.dev-label{{font-size:20px;font-weight:700;color:#17452E;margin-bottom:14px}}
.dev-label span{{font-size:12px;font-weight:400;color:#A8A294;margin-left:10px}}
.phone{{width:750px;height:1560px;border-radius:56px;background:#10181B;padding:16px;box-shadow:0 20px 50px rgba(30,40,32,.28)}}
/* transform 让 .screen 成为 position:fixed 后代的包含块：
   小程序里 fixed 是相对屏幕，预览里默认会相对浏览器视口（导航栏跑到机屏外），
   加这一行即可让 nav-bar / 底部操作栏 / tabbar 全部正确贴在机屏内。 */
.screen{{width:100%;height:100%;border-radius:44px;background:#F6F2E9;overflow:hidden;position:relative;transform:translateZ(0)}}
.viewport{{width:100%;height:100%;overflow-y:auto;overflow-x:hidden}}
.viewport::-webkit-scrollbar{{display:none}}
/* scroll-view 显式 show-scrollbar="{{false}}" 时真机不出滚动条，预览也要藏掉 */
.pv-no-sb::-webkit-scrollbar{{display:none}}
.pv-no-sb{{scrollbar-width:none}}
/* ?full=1：壳高随内容撑开，配合截图脚本对超一屏的状态帧截全 */
html.full .phone{{height:auto;min-height:1560px}}
html.full .screen,html.full .viewport{{height:auto;min-height:1560px}}
html.full .stage{{align-items:flex-start}}
{'.page{min-height:100%}' if True else ''}
/* 小程序默认样式补偿 */
img{{display:block}}
input,textarea{{border:none;outline:none;background:transparent}}
button{{border:none;background:transparent;padding:0}}
{'' if False else ''}
</style>
<style>{css}</style>
</head>
<body><div class="stage">{''.join(frames)}</div>
<script>
/* 单页模式：?page=N 只显示第 N 台手机，便于逐页精确截图（tools/shoot_preview.py 使用）。
   ?full=1 额外让手机壳高度随内容撑开（下限仍 1560px），用于内容超过一屏的
   状态帧 —— 否则金额明细这类靠下的卡片永远被截在视口外，等于没被核对。 */
(function () {{
  var sp = new URLSearchParams(location.search);
  var q = sp.get('page');
  if (q === null) return;
  var devs = document.querySelectorAll('.dev');
  for (var i = 0; i < devs.length; i++) {{
    if (String(i) !== q) devs[i].style.display = 'none';
  }}
  var st = document.querySelector('.stage');
  st.style.padding = '0';
  st.style.gap = '0';
  if (sp.get('full')) {{
    document.documentElement.className += ' full';
  }}
  /* 单页模式一律把 CSS 动画拨到终点再暂停：无头 Chrome 的虚拟时间不会推进
     时间轴（页面挂着上百张懒加载图时 currentTime 停在 0），于是
     「opacity:0 + animation ... forwards」的入场元素在截图里全是空白，
     看着像页面没渲染，其实只是动画没跑。核对的是入场完成后的版式；
     真机上动画照常播放。无限循环动画（骨架屏 shimmer）跳过。 */
  /* ?anim=0.45：停在动画的 45% 处，用来核对「展开到一半」这类中间态；
     不给就是拨到终点看落位版式。 */
  var frac = 1;
  if (sp.get('anim') !== null) {{
    var f = parseFloat(sp.get('anim'));
    if (isFinite(f)) frac = f;
  }}
  try {{
    document.getAnimations().forEach(function (a) {{
      if (!a.effect || !a.effect.getComputedTiming) return;
      var t = a.effect.getComputedTiming();
      var d = t.activeDuration;
      if (!isFinite(d)) return;
      a.currentTime = (t.delay || 0) + d * frac;
      a.pause();
    }});
  }} catch (e) {{ /* 老引擎不支持 getAnimations：退回原样，只是截图可能空白 */ }}
}})();
</script>
</body></html>"""
    out_dir = os.path.join(ROOT, 'preview')
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, 'index.html')
    # 小程序里图片写 /assets/...（绝对路径，真机正确）；
    # 预览页在 preview/ 子目录下，改成 ../assets/... 才能同时支持 file:// 直接打开与本机 http 服务。
    html = html.replace('src="/assets/', 'src="../assets/')
    with open(out, 'w', encoding='utf-8') as f:
        f.write(html)
    print('OK ->', out)
    print('size = %.1f KB' % (os.path.getsize(out) / 1024))
    check(frames)
    check_coverage()


def check_coverage():
    """
    预览页数与 app.json 注册页数对不上时必须显式失败。
    历史教训：PAGES 硬编码 12 页，M2/M3 的门店页、履约页全漏，
    「预览通过」并不代表新页面被看过。
    """
    missing, ghost = _check_coverage()
    if ghost:
        print('\n[WARN] PAGES 里登记了 app.json 未注册的页面：%s' % ', '.join(ghost))
    if missing:
        print('\n[FAIL] 以下页面未纳入预览，视觉核对存在盲区：')
        for m in missing:
            print('   -', m)
        print('   请在 PAGES 列表中补充，并为 PAGE_DATA 提供数据。')
        sys.exit(1)
    print('\n预览覆盖：%d/%d 页面，与 app.json 注册一致 ✅'
          % (len(PAGES), len(_registered_pages())))


def check(frames):
    """
    自检：本引擎是「够用就好」的迷你实现，一旦抽风会静默把页面渲染成空白。
    所以每次生成后都逐页做三项体检，避免拿错渲染结果去核对视觉。
    """
    print('-' * 56)
    bad = 0
    no_src = re.compile(r'<img(?![^>]*\ssrc=)')
    # EXTRA_STATES 追加在 PAGES 之后，索引要对应上
    all_items = list(PAGES) + [(k, l) for k, l, _ in EXTRA_STATES]
    for idx, (page, label) in enumerate(all_items):
        if idx >= len(frames):
            break
        frag = frames[idx]
        problems = []
        for pat in ('{{', '}}', 'wx:if', 'wx:for', 'bindtap', 'catchtap', 'slot='):
            if pat in frag:
                problems.append(f'泄漏 {pat!r}')
        n = len(no_src.findall(frag))
        if n:
            problems.append(f'{n} 张图缺 src')
        # 长度只能证明「渲染了东西」，不能证明「渲染对了」。表单页天然短，
        # 已在 SHORT_PAGE_OK 里声明的页改查关键文案 —— 文案对得上就放行，
        # 对不上就报错，比一律按字节数卡更准（纯提示页只有两行字）。
        short_ok, short_must = SHORT_PAGE_OK.get(page, (None, []))
        if len(frag) < 1500:
            if not short_ok:
                problems.append(f'内容过短({len(frag)}B)')
            else:
                miss = [t for t in short_must if t not in frag]
                if miss:
                    problems.append(f'短页关键文案缺失({"/".join(miss)})')
        if problems:
            bad += 1
        note = '  （已声明为短页）' if (short_ok and not problems) else ''
        print(f'{"OK " if not problems else "WARN"} {label:<6} {page:<26} {len(frag):>6}B  '
              + '; '.join(problems) + note)
    print('-' * 56)
    if bad:
        print(f'⚠️  {bad} 个页面存在问题，请先修渲染引擎再看视觉')
    else:
        print('全部页面渲染自检通过 ✅')


if __name__ == '__main__':
    build()
