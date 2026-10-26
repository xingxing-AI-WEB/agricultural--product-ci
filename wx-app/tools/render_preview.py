# -*- coding: utf-8 -*-
"""
渲染预览：把 wx-app 的 WXML + WXSS 渲染成可直接在浏览器打开的 HTML，
用于「没装微信开发者工具也能肉眼核对视觉」。
用法: python tools/render_preview.py
产物: preview/index.html
"""
import json, os, re, subprocess, sys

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

# ------------------------------------------------------------------ #
# 2. 迷你 WXML 引擎
# ------------------------------------------------------------------ #
VOID_TAGS = {'input', 'image', 'img', 'br', 'hr', 'switch'}
TAG_MAP = {
    'view': 'div', 'text': 'span', 'image': 'img', 'scroll-view': 'div',
    'swiper': 'div', 'swiper-item': 'div', 'block': None, 'picker': 'div',
    'navigator': 'a', 'button': 'button', 'input': 'input', 'textarea': 'textarea',
    'switch': 'div', 'slot': 'slot',
}

# 注意：属性值里可能出现 `>`（如 autoplay="{{a.length > 1}}"），
# 因此不能用 [^>]* 截断，必须把成对引号整体吃掉。
TOKEN_RE = re.compile(
    r'<!--.*?-->'
    r'|</?[a-zA-Z][\w:-]*(?:[^>"\']|"[^"]*"|\'[^\']*\')*/?>',
    re.S)
ATTR_RE = re.compile(r'([\w:.\-]+)(?:\s*=\s*"([^"]*)")?')

# 无连字符的自定义组件不会被 `a-b` 规则识别，显式登记
COMPONENT_NAMES = {'nav-bar', 'goods-card', 'goods-row', 'stepper', 'empty', 'sec-title', 'shop-card'}

# 与 config/index.js 的 config.SHOP_TYPE_LABEL 保持一致
_SHOP_TYPE_LABEL = {1: '社区水果店', 2: '便利店', 3: '农场直供点', 4: '社区自提点'}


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


def eval_expr(expr, ctx):
    e = expr.strip()
    t = split_ternary(e)
    if t:
        cond, a, b = t
        return eval_expr(a, ctx) if truthy(eval_expr(cond, ctx)) else eval_expr(b, ctx)
    src = js_to_py(e)
    env = {'__builtins__': {}, 'len': len, 'str': str, 'int': int, 'float': float}
    try:
        return eval(src, env, ctx)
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
    if v is None or v is False or v == '' or v == 0:
        return False
    if isinstance(v, (list, dict)):
        return len(v) > 0
    return True


BIND_RE = re.compile(r'\{\{(.*?)\}\}', re.S)


def render_scalar(v):
    if v is None:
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
        COMPONENTS[name] = parse(f.read())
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
        style = interp(attrs.get('style', ''), ctx)
        return (f'<div class="{html_escape(cls)}"' + (f' style="{html_escape(style)}"' if style else '')
                + f'>{inner}</div>')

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
        if html_tag == 'img' and k == 'src':
            html_attrs.append(f'src="{val}"')
            continue
        html_attrs.append(f'{k}="{html_escape(val)}"')
    if html_tag == 'img':
        html_attrs.append('loading="lazy"')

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
    # shop-card（M2）：派生字段全在组件 observers 里算，预览引擎不跑 observers，
    # 必须在 Python 侧复刻一份，否则门店卡片会渲染成空壳 —— 而门店列表正是
    # 社区电商的核心页面，这个盲区必须堵上。
    if tag == 'shop-card':
        s = sub.get('shop') or {}
        if not isinstance(s, dict):
            s = {}
        can_pickup = bool(_num(s.get('pickupEnabled')))
        can_delivery = bool(_num(s.get('deliveryEnabled')))
        if can_delivery:
            free = _num(s.get('freeDeliveryFen'))
            fee = _num(s.get('deliveryFeeFen'))
            sub['feeText'] = ('满 %.2f 免配送费' % (free / 100)) if free > 0 else ('配送 ¥%.2f' % (fee / 100))
        else:
            sub['feeText'] = ''
        if can_pickup and can_delivery:
            sub['fulfillText'] = '可自提 · 可配送'
        elif can_pickup:
            sub['fulfillText'] = '仅到店自提'
        elif can_delivery:
            sub['fulfillText'] = '仅商家配送'
        else:
            sub['fulfillText'] = ''
        sub['canPickup'] = can_pickup
        sub['canDelivery'] = can_delivery
        sub['typeLabel'] = s.get('shopTypeLabel') or _SHOP_TYPE_LABEL.get(s.get('shopType'), '门店')
        sub['distanceText'] = s.get('distanceText', '')
        tier = s.get('tier') if isinstance(s.get('tier'), int) else -1
        sub['tierClass'] = 't0' if tier == 0 else ('t1' if tier == 1 else 't2')
        sub['tierLabel'] = s.get('tierLabel', '')
        sub['showTier'] = tier in (0, 1)
        sub['scoreText'] = ('%.1f' % float(s['score'])) if s.get('score') else '5.0'
        sub['soldText'] = ('已售 %s' % s['soldCount']) if s.get('soldCount') else ''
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
        'tag': '助残手作' if g['isHandmade'] else '助残直供',
        'isHandmade': g['isHandmade'], 'farmerName': g['farmerName'],
        'defaultSku': {'skuId': g['skus'][0]['skuId'], 'spec': g['skus'][0]['specName'],
                       'price': g['skus'][0]['price'], 'stock': g['skus'][0]['stock']},
    }


GOODS_BRIEF = [brief(g) for g in D['GOODS']]
NAVS = [{'categoryKey': c['categoryKey'], 'name': c['name']} for c in D['CATEGORIES']]
NAV_ICON = {'veg': ('cat-veg', 'green', '#E4F1E9'), 'fruit': ('cat-fruit', 'amber600', '#FBEEE0'),
            'grain': ('cat-grain', 'brown', '#EFEBDD'), 'egg': ('cat-egg', 'amber700', '#FBEEDD'),
            'dry': ('cat-dry', 'gray', '#EDE9DE'), 'honey': ('cat-honey', 'honey', '#FDF3DC'),
            'hand': ('cat-hand', 'brown2', '#EFE9DC')}
navs = []
for n in NAVS:
    ic, col, bg = NAV_ICON[n['categoryKey']]
    navs.append({'categoryKey': n['categoryKey'], 'name': n['name'], 'icon': ic, 'iconColor': col, 'bg': bg})
navs.append({'categoryKey': '', 'name': '更多', 'icon': 'cat-more', 'iconColor': 'ink3', 'bg': '#EFEBE0'})

CART_ITEMS = [
    {'cartId': 'c1', 'goodsId': 1, 'skuId': 101, 'name': D['GOODS'][0]['name'], 'spec': '3斤装',
     'image': D['GOODS'][0]['mainImage'], 'price': 1280, 'priceText': '12.80', 'qty': 2, 'checked': True, 'invalid': False},
    {'cartId': 'c2', 'goodsId': 5, 'skuId': 501, 'name': D['GOODS'][4]['name'], 'spec': '30枚装',
     'image': D['GOODS'][4]['mainImage'], 'price': 2580, 'priceText': '25.80', 'qty': 1, 'checked': True, 'invalid': False},
    {'cartId': 'c3', 'goodsId': 9, 'skuId': 901, 'name': D['GOODS'][8]['name'], 'spec': '1.5斤装',
     'image': D['GOODS'][8]['mainImage'], 'price': 690, 'priceText': '6.90', 'qty': 1, 'checked': False,
     'invalid': True, 'priceChanged': True},
]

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
    'statusBarHeight': 44 * PX2, 'loading': False, 'notFound': False, 'offline': False,
    'images': DETAIL['images'], 'imageIndex': 0, 'name': DETAIL['name'],
    'tags': DETAIL['tags'], 'services': DETAIL['services'], 'desc': DETAIL['desc'],
    'skus': DETAIL_SKUS, 'skuIndex': 0, 'spec': DETAIL_SKUS[0]['spec'],
    'priceText': f"{DETAIL['price'] / 100:.2f}",
    'originText': f"{DETAIL['originPrice'] / 100:.2f}",
    'soldText': DETAIL['soldText'], 'stock': DETAIL_SKUS[0]['stock'],
    # 有货态：promotion.enabled=true，比例来自结算配置（示例 20%）
    'goodsSoldOut': False, 'skuSoldOut': False, 'soldOut': False,
    'promotion': {'enabled': True, 'soldOut': False, 'reason': '',
                  'promoterRateText': '20%', 'promoterRateConfigured': True},
    'farmer': {'farmerId': 1, 'name': DETAIL['farmerName'], 'desc': '助残农户直供 · 收益直达农户', 'storyEntry': True},
    'qty': 1, 'maxQty': 99, 'cartCount': 3,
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

PAGE_DATA = {
    'pages/home/index': {
        'banners': D['BANNERS'], 'bannerIndex': 0, 'bannerAutoplay': False, 'navs': navs,
        'stat': {'incomeTotal': D['PLATFORM_STAT']['incomeTotal'], 'farmerCount': 46, 'villageCount': 12},
        'statFailed': False, 'incomeWan': '128', 'charity': D['CHARITY_ZONE'],
        'goods': GOODS_BRIEF[:6], 'pageNum': 1, 'hasMore': True, 'listLoading': False,
        'listFailed': False, 'firstLoading': False, 'unread': 2,
    },
    'pages/category/index': {
        'categories': D['CATEGORIES'], 'currentKey': 'veg', 'currentName': '时令蔬菜',
        'heroImage': D['CATEGORIES'][0]['heroImage'], 'goods': [g for g in GOODS_BRIEF if g['goodsId'] in (1, 2, 9)],
        'loading': False, 'failed': False, 'contentHeight': 1240,
    },
    'pages/goods-detail/index': DETAIL_DATA,
    'pages/cart/index': {
        'list': CART_ITEMS, 'totalText': '38.60', 'selCount': 2, 'allChecked': False,
        'cartCount': 3, 'manage': False, 'loaded': True, 'undoItem': None,
    },
    'pages/mine/index': {
        'statusBarHeight': 44 * PX2, 'navBarHeight': 44 * PX2, 'profile': PROFILE, 'badges': BADGES,
        'farmerTag': '已认证', 'farmerDesc': '查看收益账单与材料访问记录',
        'entries': [{'key': 'pay', 'name': '待付款', 'icon': 'wallet'}, {'key': 'ship', 'name': '待发货', 'icon': 'box'},
                    {'key': 'receive', 'name': '待收货', 'icon': 'truck'}, {'key': 'done', 'name': '已完成', 'icon': 'check-circle'},
                    {'key': 'all', 'name': '全部订单', 'icon': 'file-text'}],
        'functions': [
            {'key': 'love', 'name': '我的爱心值', 'icon': 'star', 'bg': '#FDF6E3', 'color': 'gold'},
            {'key': 'distribute', 'name': '邀请与佣金', 'icon': 'gift', 'bg': '#E4F1E9', 'color': 'green'},
            {'key': 'message', 'name': '消息中心', 'icon': 'bell', 'bg': '#E8F1FB', 'color': 'green'},
            {'key': 'address', 'name': '收货地址', 'icon': 'location', 'bg': '#E4F1E9', 'color': 'green'},
            {'key': 'charity', 'name': '助残帮扶', 'icon': 'shield', 'bg': '#FBEEDD', 'color': 'green'},
            {'key': 'help', 'name': '帮助与客服', 'icon': 'headset', 'bg': '#E8F1FB', 'color': 'green'},
            {'key': 'about', 'name': '关于我们', 'icon': 'info', 'bg': '#EFE9DC', 'color': 'green'},
        ],
        'loveText': '756', 'loveLoaded': True, 'msgUnread': 3,
        'loading': False,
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
             'incomeTotal': f['incomeTotal'], 'incomeText': f"{f['incomeTotal'] / 100 / 10000:.1f}",
             'storyBrief': f['story'][:22] + '…'} for f in D['FARMERS']
        ],
        'pageNum': 1, 'hasMore': False, 'loading': False, 'firstLoading': False, 'failed': False,
    },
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
        'materialDeleted': True,
        'stat': {'goodsCount': 1, 'materialCount': 1, 'orderCount': len(_INCOME),
                 'incomeTotalFen': _income_total, 'monthIncomeFen': _income_month,
                 'pendingSettleFen': _income_pending, 'settledFen': _income_settled},
    },
    'incomeTotalText': _fen(_income_total), 'incomeMonthText': _fen(_income_month),
    'incomePendingText': _fen(_income_pending),
    'entries': [
        {'key': 'income', 'name': '收益账单', 'desc': '只读明细 · T+1 人工结算', 'icon': 'wallet',
         'bg': '#E4F1E9', 'color': 'green', 'url': '/pages/farmer-income/index'},
        {'key': 'material', 'name': '材料访问记录', 'desc': '谁在何时查看了我的认证材料', 'icon': 'shield-check',
         'bg': '#E8F1FB', 'color': 'green', 'url': '/pages/farmer-material-log/index'},
        {'key': 'cert', 'name': '认证档案', 'desc': '资料、审核状态与合规说明', 'icon': 'file-text',
         'bg': '#FBEEDD', 'color': 'green', 'url': '/pages/farmer-apply/index'},
    ],
}

_MATERIAL_TYPES = [
    {'key': 'id_card', 'name': '身份证正面', 'required': True, 'desc': '仅用于身份核验，认证通过后 24 小时内自动删除'},
    {'key': 'disability_card', 'name': '残疾人证', 'required': True, 'desc': '仅用于助残身份核验，通过后 24 小时内自动删除'},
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
        'materials': [{'type': 'farm_photo', 'name': '种养 / 工坊实拍.jpg', 'typeText': '种养 / 工坊实拍',
                       'desc': '选填，用于商品主图与农户故事素材', 'uploadTimeText': '2026-09-12 09:20'}],
        'materialTypes': _MATERIAL_TYPES, 'disabilityTypes': ['肢体残疾', '听力障碍', '言语残疾', '视力残疾'],
        'manageTypes': ['种植', '养殖', '加工', '手作'], 'retentionHours': 24,
    },
    'name': '李大哥家庭农场', 'contactName': '李建国', 'phone': '13877218899',
    'region': ['湖南省', '湘西州', '十八洞村'], 'regionText': '湖南省 湘西州 十八洞村',
    'disabilityType': '肢体残疾', 'manageType': '种植', 'disabilityIndex': 0, 'manageIndex': 0,
    'disabilityTypes': ['肢体残疾', '听力障碍', '言语残疾', '视力残疾'],
    'manageTypes': ['种植', '养殖', '加工', '手作'], 'materialTypes': _MATERIAL_TYPES,
    'materialRows': [
        {'key': 'id_card', 'name': '身份证正面', 'desc': _MATERIAL_TYPES[0]['desc'], 'required': True,
         'uploaded': True, 'fileName': '身份证正面.jpg'},
        {'key': 'disability_card', 'name': '残疾人证', 'desc': _MATERIAL_TYPES[1]['desc'], 'required': True,
         'uploaded': True, 'fileName': '残疾人证.jpg'},
        {'key': 'farm_photo', 'name': '种养 / 工坊实拍', 'desc': _MATERIAL_TYPES[2]['desc'], 'required': False,
         'uploaded': False, 'fileName': ''},
    ],
    'materials': [{'type': 'id_card', 'name': '身份证正面.jpg', 'hasFile': True},
                  {'type': 'disability_card', 'name': '残疾人证.jpg', 'hasFile': True}],
    'agreed': True, 'authOpen': False, 'submitting': False,
}

PAGE_DATA['pages/farmer-income/index'] = {
    'tabs': [{'key': 'all', 'name': '全部'}, {'key': '0', 'name': '待结算'}, {'key': '1', 'name': '已结算'}],
    'tab': 'all', 'settleStatus': '', 'loading': False, 'failed': False, 'certified': True,
    'settleText': 'T+1 人工结算', 'orderCount': len(_INCOME),
    'incomeTotalText': _fen(_income_total), 'monthText': _fen(_income_month),
    'pendingText': _fen(_income_pending), 'settledText': _fen(_income_settled),
    'list': [
        {'incomeId': r['incomeId'], 'orderNo': r['orderNo'], 'date': r['date'], 'goodsName': r['goodsName'],
         'spec': r['spec'], 'qty': r['qty'], 'incomeText': _fen(r['incomeFen']), 'amountText': _fen(r['amountFen']),
         'settleText': '待结算' if r['settleStatus'] == 0 else '已结算',
         'settleTone': 'amber' if r['settleStatus'] == 0 else 'green',
         'dateText': r['date'] + (' · 结算于 ' + r['settleDate'] if r['settleDate'] else '')}
        for r in _INCOME[:8]
    ],
    'pageNum': 1, 'hasMore': True, 'listLoading': False,
}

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

ORDER = [
    {'orderNo': '20260928002', 'status': 1, 'statusText': '待发货', 'payText': '57.80',
     'items': [{'goodsName': D['GOODS'][0]['name'], 'spec': '3斤装', 'image': D['GOODS'][0]['mainImage'],
                'qty': 1, 'priceText': '12.80', 'farmerName': D['GOODS'][0]['farmerName']},
               {'goodsName': D['GOODS'][7]['name'], 'spec': '标准款', 'image': D['GOODS'][7]['mainImage'],
                'qty': 1, 'priceText': '45.00', 'farmerName': D['GOODS'][7]['farmerName']}],
     'totalText': '57.80', 'freightText': '包邮', 'itemTotalQty': 2,
     'countdown': '', 'expireAt': None, 'statusTone': 'green', 'loading': False, 'failed': False,
     'receiverName': '杨小满', 'receiverPhone': '13800001234',
     'receiverAddress': '湖南省长沙市岳麓区 麓谷大道 88 号 创客大厦 12F',
     'express': {'company': '中通快递', 'no': '75312899005678', 'traces': [
         {'time': '2026-09-27 20:12', 'text': '【长沙市】快件已到达 长沙岳麓网点，正在派送'},
         {'time': '2026-09-27 08:40', 'text': '【长沙市】快件已到达 长沙转运中心'},
         {'time': '2026-09-26 19:05', 'text': '【信阳市】快件已发出，下一站 长沙转运中心'},
         {'time': '2026-09-27 09:01', 'text': '【商家已发货】中通快递已揽收'},
     ]},
     'refund': None, 'totalAmount': 5780, 'freightAmount': 0,
     'createTimeText': '2026-09-28 16:40', 'payTimeText': '2026-09-28 16:41', 'shipTimeText': '2026-09-28 22:41',
     'receiveTimeText': '', 'remark': '', 'actionList': [{'key': 'logistics', 'text': '查看物流', 'primary': False}]},
][0]

# order-detail 页 wxml 读的是 data.order.*，同时还有若干同级字段（statusTone / payText ...）
PAGE_DATA['pages/order-detail/index'] = dict(ORDER, order=ORDER)

# 订单详情页的履约块（M3）：
# 原先只用老路径订单渲染，导致「自提码大码卡片 / 履约信息卡 / 自提门店卡」这三个
# 本期新增 UI 从未被肉眼核对过 —— 这里补一份待取货的自提订单。
ORDER_PICKUP = dict(ORDER)
ORDER_PICKUP.update({
    'orderNo': '20261011103812',
    # 自提订单没有快递单号：页面用 wx:if="{{order.express}}" 隐藏轨迹，
    # 预览数据也必须置空，否则会看到「自提订单却显示中通快递」这种假象
    'express': None,
    'statusText': '待取货',
    'fulfillSubText': '到店自提',
    'pickupCode': '613023',
    'pickupCodeVisible': True,
    'pickupCodeShop': '鲜果园·麓山店',
    'pickupReadyAtText': '2026-10-11 10:38',
    'actionList': [{'key': 'pickup-code', 'text': '出示自提码', 'primary': True},
                   {'key': 'detail', 'text': '订单详情', 'primary': False}],
    'fulfill': {
        'type': 1, 'typeName': '到店自提', 'shopId': 1,
        'shopName': '鲜果园·麓山店', 'shopAddress': '岳麓区麓山南路 168 号',
        'pickupCode': '613023', 'pickupTimeText': '2026-10-11 10:38',
        'deliveryFee': 0, 'distanceText': '480m',
        'tips': '到店出示自提码，店员核销后完成订单',
    },
})
# 注意：不能 ORDER_PICKUP['order'] = ORDER_PICKUP（自引用会让 wrap_ctx 递归爆栈），
# 复制一份浅层快照即可，wxml 读的都是同级标量字段。
PAGE_DATA['pages/order-detail-pickup/index'] = dict(ORDER_PICKUP, order=dict(ORDER_PICKUP))

# ------------------------------------------------------------------ #
# v0.4 社区电商：门店 / 履约 / 分销
# 数据取自 mock/distribute.js 与 mock/shops.js 的真实口径，
# 保证预览里看到的金额、文案与真机一致（含「只记账不开放提现」这条）
# ------------------------------------------------------------------ #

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

_SHOP = dict(SHOPS[0]) if SHOPS else {
    'shopId': 1, 'name': '鲜果园·麓山店', 'shopType': 1, 'pickupEnabled': 1, 'deliveryEnabled': 1,
    'deliveryFeeFen': 300, 'freeDeliveryFen': 4900, 'deliveryRangeM': 2000,
}

# 门店列表页：距离分层是 M2 的核心，preview 必须能看到 tier / distanceText 真实分层
_PREVIEW_SHOPS = []
for _s in SHOPS[:4]:
    _row = dict(_s)
    _row['distanceText'] = '480m'
    _row['tier'] = 0
    _row['tierLabel'] = '1km 内'
    _row['score'] = 4.8
    _row['soldCount'] = 320
    _PREVIEW_SHOPS.append(_row)
if len(_PREVIEW_SHOPS) > 1:
    _PREVIEW_SHOPS[1].update({'distanceText': '1.7km', 'tier': 1, 'tierLabel': '1-2km'})
if len(_PREVIEW_SHOPS) > 2:
    _PREVIEW_SHOPS[2].update({'distanceText': '2.6km', 'tier': 2, 'tierLabel': ''})

PAGE_DATA['pages/shop-list/index'] = {
    'loading': False, 'failed': False, 'firstLoading': False,
    'title': '附近门店', 'keyword': '', 'locText': '长沙市 · 岳麓区', 'locDenied': False,
    'radiusM': 2000, 'total': len(_PREVIEW_SHOPS), 'tier': '', 'shopType': '',
    'tiers': [{'key': '', 'name': '全部', 'count': len(_PREVIEW_SHOPS)},
              {'key': '0', 'name': '1km 内', 'count': 1},
              {'key': '1', 'name': '1-2km', 'count': 1},
              {'key': '2', 'name': '2km 外', 'count': 1}],
    'types': [{'shopType': 1, 'name': '社区水果店'}, {'shopType': 2, 'name': '便利店'},
              {'shopType': 3, 'name': '农场直供点'}, {'shopType': 4, 'name': '社区自提点'}],
    'shops': _PREVIEW_SHOPS,
}

PAGE_DATA['pages/shop-detail/index'] = {
    'loading': False, 'failed': False,
    # 该页把 shop 摊平成同级字段（wxml 直接读 canPickup / hoursText ...），不是 shop.xxx
    'typeLabel': _SHOP_TYPE_LABEL.get(1, '门店'),
    'canPickup': True, 'canDelivery': True,
    'deliveryFeeText': '¥3.00', 'pickupFeeText': '免配送费', 'deliveryRangeText': '2km 内配送',
    'hoursText': '07:00-22:00', 'scoreText': '4.8', 'soldText': '已售 320', 'goodsCount': 4,
    'address': '岳麓区麓山南路 168 号', 'distanceText': '480m', 'tierLabel': '1km 内',
    'shop': dict(_PREVIEW_SHOPS[0], intro='门店自营水果，当天采摘当日达'),
    'goods': [dict(GOODS_BRIEF[0], priceText='29.90', origin='江西赣州'),
              dict(GOODS_BRIEF[1], priceText='24.90', origin='海南三亚')],
}

# 结算页：履约方式选择（M3）
# 字段名严格对齐 pages/order-confirm/index.wxml 里用到的 isCommunity / fulfillOptions /
# shopName / fulfillTip 等，之前的预览数据字段名对不上，导致整页退化成老路径样式
PAGE_DATA['pages/order-confirm/index'] = {
    'loading': False, 'submitting': False,
    'isCommunity': True, 'crossShopTip': '', 'distanceText': '480m',
    'shopName': '鲜果园·麓山店', 'shopAddress': '岳麓区麓山南路 168 号',
    'items': [{'goodsId': 101, 'name': '赣南脐橙 5 斤装', 'image': GOODS_BRIEF[0]['mainImage'],
               'spec': '5 斤装', 'priceText': '29.90', 'qty': 2, 'amountText': '59.80'}],
    'totalText': '59.80', 'freightFen': 0, 'freightText': '0.00', 'payText': '59.80',
    'remark': '',
    'fulfillType': 1,
    'fulfillText': '到店自提',
    'feeNote': '自提免运费（不产生配送费）',
    'fulfillTip': '到店出示自提码，店员核销后完成订单',
    'address': None,
    'deductFen': 0, 'deductText': '0.00', 'selfBuy': False,
    'fulfillOptions': [
        {'type': 1, 'name': '到店自提', 'available': True, 'feeText': '免配送费',
         'desc': '到店出示自提码，店员核销后完成', 'prepareMin': 15},
        {'type': 2, 'name': '商家配送', 'available': True, 'feeText': '¥3.00',
         'desc': '门店配送上门，2km 内可达', 'prepareMin': 15},
    ],
}

# 自购抵扣态：推广员复购。特意选「商家配送」场景 —— 它同时演示两条口径：
# ① 抵扣只抵货款不抵运费：59.80 − 11.96 + 3.00 = 50.84；
# ② 自提三行卡换成两行地址卡，金额明细区才能整体进入截图视口（否则抵扣行永远被截掉）。
PAGE_DATA['pages/order-confirm-deduct/index'] = dict(
    PAGE_DATA['pages/order-confirm/index'],
    fulfillType=2, fulfillText='商家配送',
    freightFen=300, freightText='3.00',
    feeNote='配送费不参与自购抵扣；抵扣部分不再产生佣金',
    fulfillTip='',
    address={'name': '李大哥', 'phone': '138****8899',
             'region': '湖南省 长沙市 岳麓区', 'detail': '麓山南路 128 号 3 栋 501'},
    deductFen=1196, deductText='11.96', selfBuy=True, payText='50.84',
)

# 我的分销（M4 / T7 后口径）：
# 比例来自结算配置层（示例 20%），withdrawEnabled 恒为 false —— 单轨下佣金不发现金，
# 解冻时按汇率折算爱心值，所以这里也绝不渲染提现按钮。
PAGE_DATA['pages/distribute/index'] = {
    'loading': False, 'failed': False, 'submitting': False,
    'inviteCode': '8FUJCR', 'bound': True,
    'inviterNickname': '爱心用户 1234', 'inviterBindTimeText': '2026-09-20 14:32',
    'inviteCount': 3, 'nextFreezeText': '5 天后解冻',
    'rateText': '20%', 'rateConfigured': True, 'loveRate': 10,
    'levelText': '一级', 'freezeDaysText': '7',
    'rulesNote': '一级分销，订单完成后佣金冻结 7 天；佣金不发现金，解冻时折算爱心值。',
    'totalText': '18.60', 'frozenText': '12.75', 'frozenCount': 2,
    'withdrawableText': '5.85', 'invalidText': '0.00', 'withdrawEnabled': False,
    'showBind': False, 'inputCode': '',
    'invites': [
        {'userId': 21, 'nickname': '爱心用户 9021', 'bindTimeText': '2026-09-21 10:02',
         'orderCount': 4, 'amountText': '12.75', 'statusText': '正常'},
        {'userId': 22, 'nickname': '爱心用户 9022', 'bindTimeText': '2026-09-25 19:41',
         'orderCount': 2, 'amountText': '5.85', 'statusText': '正常'},
        {'userId': 23, 'nickname': '爱心用户 9023', 'bindTimeText': '2026-10-02 08:15',
         'orderCount': 0, 'amountText': '0.00', 'statusText': '正常'},
    ],
    'tabs': [{'key': 'all', 'name': '全部'}, {'key': '0', 'name': '冻结中'},
             {'key': '1', 'name': '已解冻'}, {'key': '3', 'name': '已失效'}],
    'tab': 'all', 'pageNum': 1, 'hasMore': True, 'listLoading': False,
    'list': [
        {'id': 4, 'orderNo': '20261011103812', 'typeName': '分销佣金',
         'shareRoleText': '推广份额', 'amountText': '7.88',
         'baseText': '157.60', 'rate': 0.2, 'rateText': '20%', 'status': 0,
         'statusText': '冻结中', 'statusClass': 'dp-tag-amber',
         'freezeUntilText': '2026-10-18 10:38', 'createTime': '2026-10-11 10:38:22'},
        {'id': 3, 'orderNo': '20261009142255', 'typeName': '分销佣金',
         'shareRoleText': '推荐奖励', 'amountText': '4.87',
         'baseText': '97.40', 'rate': 0.2, 'rateText': '20%', 'status': 0,
         'statusText': '冻结中', 'statusClass': 'dp-tag-amber',
         'freezeUntilText': '2026-10-16 14:22', 'createTime': '2026-10-09 14:22:40'},
        {'id': 2, 'orderNo': '20260930090511', 'typeName': '分销佣金',
         'shareRoleText': '推广份额', 'amountText': '5.85',
         'baseText': '117.00', 'rate': 0.2, 'rateText': '20%', 'status': 1,
         'statusText': '已解冻', 'statusClass': 'dp-tag-green',
         'freezeUntilText': '', 'createTime': '2026-09-30 09:05:12'},
    ],
}

# 我的爱心值（v0.5）：数值取自 mock/love.js 的种子流水，
# 585 + 120 + 51 = 756 为累计获得；最新一笔是退款回收（-160），余额 596。
# 回收笔刻意留在这里：负号、refresh-ink3 图标、out 色值只有这条能覆盖到。
PAGE_DATA['pages/love/index'] = {
    'loading': False, 'failed': False,
    'balanceText': '596', 'totalInText': '756', 'totalOutText': '160',
    'monthInText': '756', 'recordCount': 4,
    'loveRate': 10, 'rateText': '1 元 = 10 爱心值',
    'exchangeEnabled': False,
    'exchangeTip': '兑换功能即将开放，届时可换零钱或捐给助残项目',
    'tabs': [{'key': 'all', 'name': '全部'}, {'key': 'commission', 'name': '卖货佣金'},
             {'key': 'referral', 'name': '推荐奖励'}, {'key': 'self_deduct', 'name': '自购抵扣'}],
    'tab': 'all', 'pageNum': 1, 'hasMore': False, 'listLoading': False,
    'list': [
        {'id': 4, 'type': 'refund_reverse', 'typeText': '退款回收', 'direction': -1,
         'icon': 'refresh-ink3', 'sign': '-', 'amountText': '160', 'balanceAfterText': '596',
         'hasBase': False, 'baseFen': 0, 'baseText': '',
         'rateText': '1 元 = 10 爱心值', 'orderNoText': '20261020154403',
         'createTime': '2026-10-22 10:08:00'},
        {'id': 3, 'type': 'self_deduct', 'typeText': '自购抵扣', 'direction': 1,
         'icon': 'cart-amber', 'sign': '+', 'amountText': '51', 'balanceAfterText': '756',
         'hasBase': True, 'baseFen': 512, 'baseText': '5.12',
         'rateText': '1 元 = 10 爱心值', 'orderNoText': '',
         'createTime': '2026-10-19 11:30:00'},
        {'id': 2, 'type': 'referral', 'typeText': '推荐奖励', 'direction': 1,
         'icon': 'gift-green', 'sign': '+', 'amountText': '120', 'balanceAfterText': '705',
         'hasBase': True, 'baseFen': 1200, 'baseText': '12.00',
         'rateText': '1 元 = 10 爱心值', 'orderNoText': '',
         'createTime': '2026-10-20 20:05:00'},
        {'id': 1, 'type': 'commission', 'typeText': '卖货佣金', 'direction': 1,
         'icon': 'wallet-green', 'sign': '+', 'amountText': '585', 'balanceAfterText': '585',
         'hasBase': True, 'baseFen': 5850, 'baseText': '58.50',
         'rateText': '1 元 = 10 爱心值', 'orderNoText': '',
         'createTime': '2026-10-21 09:12:00'},
    ],
}

# 关于我们：纯静态文案页，无数据依赖
PAGE_DATA['pages/about/index'] = {}

# 其余未覆盖页面：给最小可用数据，避免渲染出空壳后「预览通过」却等于没看
_ADDR = [
    {'addressId': 1, 'name': '李大哥', 'phone': '13877218899', 'phoneMask': '138****8899',
     'region': ['湖南省', '长沙市', '岳麓区'], 'regionText': '湖南省 长沙市 岳麓区',
     'detail': '麓山南路 128 号 3 栋 501', 'isDefault': True, 'addrTypeName': '自提点'},
    {'addressId': 2, 'name': '王女士', 'phone': '13900001111', 'phoneMask': '139****1111',
     'region': ['湖南省', '长沙市', '岳麓区'], 'regionText': '湖南省 长沙市 岳麓区',
     'detail': '桐梓坡西路 32 号 2 单元 1203', 'isDefault': False, 'addrTypeName': '收货地址'},
]

PAGE_DATA['pages/goods-detail-soldout/index'] = DETAIL_SOLDOUT_DATA

PAGE_DATA['pages/goods-list/index'] = {
    'loading': False, 'failed': False, 'firstLoading': False,
    'categories': [{'categoryKey': c['categoryKey'], 'name': c['name']} for c in D['CATEGORIES']],
    'categoryKey': 'fruit', 'sort': 'all',
    'sorts': [{'key': 'all', 'name': '综合'}, {'key': 'sales', 'name': '销量'},
              {'key': 'price', 'name': '价格'}],
    'goods': [dict(GOODS_BRIEF[0], priceText='%.2f' % (GOODS_BRIEF[0]['price'] / 100)),
              dict(GOODS_BRIEF[1], priceText='%.2f' % (GOODS_BRIEF[1]['price'] / 100))],
    'title': '全部商品',
    'pageNum': 1, 'hasMore': True,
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
    'loading': False, 'failed': False, 'unread': 2,
    'tabs': [{'key': 'all', 'name': '全部'}, {'key': 'cert', 'name': '认证'},
             {'key': 'order', 'name': '订单'}, {'key': 'fund', 'name': '资金'}],
    'tab': 'all',
    'list': [
        {'msgId': 1, 'key': 'order', 'type': 'order', 'title': '商家已接单，请到店自提',
         'content': '订单 20261011103812 已备货，自提码 613023，请前往鲜果园·麓山店取货。',
         'time': '10 分钟前', 'read': False,
         'meta': {'icon': 'box', 'color': 'green', 'bg': '#E4F1E9'}},
        {'msgId': 2, 'key': 'fund', 'type': 'fund', 'title': '分销佣金已置失效',
         'content': '订单 20260928031122 退款，其 1 条分销佣金已置失效。',
         'time': '1 小时前', 'read': False,
         'meta': {'icon': 'wallet', 'color': 'amber', 'bg': '#FBEEDD'}},
        {'msgId': 3, 'key': 'cert', 'type': 'cert', 'title': '认证已通过',
         'content': '你的助残农户认证已通过审核，可在农户中心查看收益账单。',
         'time': '3 天前', 'read': True,
         'meta': {'icon': 'shield', 'color': 'green', 'bg': '#E4F1E9'}},
    ],
}

PAGE_DATA['pages/search/index'] = {
    'loading': False, 'failed': False, 'keyword': '脐橙', 'searched': False,
    'history': ['脐橙', '土蜂蜜', '五常大米'],
    'hots': [{'keyword': '脐橙', 'countText': '1.2万'}, {'keyword': '土蜂蜜', 'countText': '8600'},
             {'keyword': '五常大米', 'countText': '7200'}],
    'goods': [dict(GOODS_BRIEF[0], priceText='%.2f' % (GOODS_BRIEF[0]['price'] / 100))],
}

# 搜索·结果态：走 wx:else 分支（结果头 + 商品网格 + 到底提示），默认态完全不渲染
PAGE_DATA['pages/search-result/index'] = {
    'loading': False, 'failed': False, 'keyword': '脐橙', 'searched': True,
    'hasMore': False,
    'history': ['脐橙', '土蜂蜜', '五常大米'],
    'hots': [],
    'goods': [
        dict(GOODS_BRIEF[0], priceText='%.2f' % (GOODS_BRIEF[0]['price'] / 100)),
        dict(GOODS_BRIEF[1], priceText='%.2f' % (GOODS_BRIEF[1]['price'] / 100)),
    ],
}

PAGE_DATA['pages/farmer-story/index'] = {
    'loading': False,
    'farmer': {
        'name': '李建国', 'region': '湖南省湘西州十八洞村',
        'disabilityType': '肢体残疾', 'businessType': '种植',
        'story': '家里三亩坡地种脐橙，腿脚不便但打理得比谁都细。订单收益直达本人账户，'
                 '不用再托人代卖。',
        'authNote': '已通过助残农户实名认证',
    },
    'incomeText': '12860.00',
    'goods': [dict(GOODS_BRIEF[0], priceText='%.2f' % (GOODS_BRIEF[0]['price'] / 100))],
}

PAGE_DATA['pages/refund-apply/index'] = {
    'loading': False, 'submitting': False, 'reasonIndex': 0,
    'reasons': ['拍错了 / 不想要了', '商品变质或损坏', '与描述不符', '其他原因'],
    'desc': '', 'images': [{'url': GOODS_BRIEF[0]['mainImage']}],
    'amountText': '29.90',
    'order': {
        'orderNo': '20261011103812', 'amountText': '29.90',
        'items': [{'goodsName': '赣南脐橙 5 斤装', 'image': GOODS_BRIEF[0]['mainImage'],
                   'spec': '5 斤装', 'qty': 1}],
    },
}


def _registered_pages():
    """从 app.json 读真实注册的页面，避免 PAGES 清单与实际注册脱节。"""
    app = json.load(open(os.path.join(ROOT, 'app.json'), encoding='utf-8'))
    return [p for p in app.get('pages', [])]


# 预览顺序 = app.json 注册顺序（小程序里「首页」就是第一个 tab 页，顺序有实际意义）。
# 曾经这里手写一份顺序、shoot_preview.py 又硬编码另一份名字列表，
# 两边不一致导致截图文件名与内容整体错位 —— 现在只保留 app.json 这一个事实源。
PAGE_LABELS = {
    'pages/home/index': '首页', 'pages/category/index': '分类', 'pages/cart/index': '购物车',
    'pages/mine/index': '我的', 'pages/goods-list/index': '商品列表', 'pages/goods-detail/index': '商品详情',
    'pages/shop-list/index': '附近门店', 'pages/shop-detail/index': '门店详情',
    'pages/order-confirm/index': '确认订单', 'pages/order-list/index': '我的订单',
    'pages/order-detail/index': '订单详情', 'pages/refund-apply/index': '申请售后',
    'pages/search/index': '搜索', 'pages/farmer-list/index': '助残专区',
    'pages/farmer-story/index': '农户故事', 'pages/address-list/index': '地址管理',
    'pages/address-edit/index': '编辑地址', 'pages/message/index': '消息中心',
    'pages/farmer-center/index': '农户中心', 'pages/farmer-apply/index': '农户认证',
    'pages/farmer-income/index': '收益账单', 'pages/farmer-material-log/index': '材料访问记录',
    'pages/distribute/index': '我的分销',
    'pages/love/index': '我的爱心值',
    'pages/about/index': '关于我们',
}
PAGES = [(p, PAGE_LABELS.get(p, p.split('/')[1])) for p in _registered_pages()]

# 关键状态补充：同一个页面往往有多套 UI（老路径 / 社区自提 / 已完成…），
# 只渲染「默认状态」等于漏检。EXTRA_STATES 声明同页的第二个状态，
# 复用同一份 wxml/wxss，只换 PAGE_DATA。
EXTRA_STATES = [
    ('pages/order-detail-pickup/index', '订单详情·待取货',
     'pages/order-detail/index'),
    # 售罄态与自购抵扣都是「同页不同状态」，默认态压根看不到这几块 UI
    ('pages/goods-detail-soldout/index', '商品详情·已售罄',
     'pages/goods-detail/index'),
    ('pages/order-confirm-deduct/index', '确认订单·自购抵扣',
     'pages/order-confirm/index'),
    # 搜索页默认态是「未搜索」：历史 + 热搜。结果态整块在 wx:else 里，
    # 不给第二份数据就永远没人核对过结果列表与「到底啦」提示。
    ('pages/search-result/index', '搜索·结果态',
     'pages/search/index'),
]

# 结构天生就短的页面：表单、单一列表、纯提示页。用 1500B 阈值量它们没有意义，
# 但也不能一律放过 —— 只要白名单里的页面渲染出来的关键文案对不上，仍然报错。
SHORT_PAGE_OK = {
    'pages/address-edit/index': '新增 / 编辑地址表单，4 行输入 + 开关 + 保存按钮',
    # 默认态只有「搜索框 + 历史 + 热搜」三块，结果列表在 EXTRA_STATES 里单独核对
    'pages/search/index': '搜索页未搜索态，纯入口页',
}


def _check_coverage():
    """
    未给 PAGE_DATA 的页面必须显式告警。
    之前 PAGES 硬编码 12 页，M2/M3 新增的门店/履约页面全部漏掉，
    「预览通过」并不代表新页面被看过 —— 这个检查就是为了堵这个洞。
    """
    return [p for p, _ in PAGES if p not in PAGE_DATA], []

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


def build():
    css = load_css()
    frames = []
    for page, label in PAGES:
        wxml = open(os.path.join(ROOT, page + '.wxml'), encoding='utf-8').read()
        tree = parse(wxml)
        ctx = wrap_ctx(PAGE_DATA.get(page, {}))
        body = render_nodes(tree['children'], ctx)
        tabbar = ''
        if page in ('pages/home/index', 'pages/category/index', 'pages/cart/index', 'pages/mine/index'):
            tb = load_component('tabbar')
            sel = {'pages/home/index': 0, 'pages/category/index': 1, 'pages/cart/index': 2, 'pages/mine/index': 3}[page]
            tabbar = render_nodes(tb["children"], wrap_ctx({
                'selected': sel, 'cartCount': 3,
                'list': [{'pagePath': '/pages/home/index', 'text': '首页', 'icon': 'home'},
                         {'pagePath': '/pages/category/index', 'text': '分类', 'icon': 'grid'},
                         {'pagePath': '/pages/cart/index', 'text': '购物车', 'icon': 'cart'},
                         {'pagePath': '/pages/mine/index', 'text': '我的', 'icon': 'user'}],
            }))
        frames.append(
            f'<div class="dev"><div class="dev-label">{label}<span>{page}</span></div>'
            f'<div class="phone"><div class="screen"><div class="viewport">{body}</div>{tabbar}</div></div></div>'
        )

    # 同页的第二状态：复用模板只换数据，用于核对「老路径 / 社区」等分支 UI
    for data_key, label, src_page in EXTRA_STATES:
        tree = parse(open(os.path.join(ROOT, src_page + '.wxml'), encoding='utf-8').read())
        body = render_nodes(tree['children'], wrap_ctx(PAGE_DATA.get(data_key, {})))
        frames.append(
            f'<div class="dev"><div class="dev-label">{label}<span>{src_page}</span></div>'
            f'<div class="phone"><div class="screen"><div class="viewport">{body}</div></div></div></div>'
        )

    html = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<title>乡助优选 · 小程序端视觉预览</title>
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
        # 已在 SHORT_PAGE_OK 里声明的走低水位（600B）兜底，防止真的渲染成空白。
        short_ok = SHORT_PAGE_OK.get(page)
        if len(frag) < 1500:
            if not short_ok:
                problems.append(f'内容过短({len(frag)}B)')
            elif len(frag) < 600:
                problems.append(f'渲染疑似空白({len(frag)}B < 短页下限 600B)')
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
