# -*- coding: utf-8 -*-
"""
逐页截图：把 preview/index.html 的每一台手机单独截成一张 PNG，便于肉眼核对视觉。

依赖：Google Chrome（默认 C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe）
用法: python tools/shoot_preview.py [--chrome <path>] [--port 8791]

原理：
- preview/index.html 支持 `?page=N` 单页模式（由 render_preview.py 注入的内联脚本实现）
- 每页用固定窗口 782×1680 截一张，尺寸写死为常量，不依赖几何推算。
  早期版本用连通域检测机壳再裁剪，圆角与内容贴边会让边界抖动、偶发截断，已弃用。
"""
import argparse, json, os, subprocess, sys, threading, time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..'))
DEFAULT_CHROME = r'C:\Program Files\Google\Chrome\Application\chrome.exe'

# 与 render_preview.py 的 PAGES + EXTRA_STATES 顺序一致
def page_names():
    """
    截图顺序必须与 render_preview.py 的 PAGES + EXTRA_STATES 逐帧对应，
    因为 index.html?page=N 的 N 就是那个数组的下标。

    这里曾经硬编码了「再加一张 order-detail-pickup」，结果后面新增的
    售罄态 / 自购抵扣 / 搜索·结果态三帧压根没被截过 —— 截图脚本自己
    也在犯它在注释里批判的毛病。改为直接 import render_preview.EXTRA_STATES，
    只保留一处事实源。
    """
    import json
    app = json.load(open(os.path.join(ROOT, 'app.json'), encoding='utf-8'))

    def _slug(page_path):
        """
        截图文件名：把注册路径压成唯一短名。

        原来用 `p.split('/')[1]`，对二级页面（pages/merchant/shop/index）
        取到的是目录名 `merchant` —— 结果 12 个商家子页全叫 `43-merchant.png`…
        `54-merchant.png`，看上去像同一页截了 12 次，实际是 12 个不同页面，
        人工核对时根本对不上号（2026-12-07 发现）。
        现在改成取「pages/ 之后、index 之前」的全部段并用 - 连接：
          pages/merchant/shop/index  → merchant-shop
          pages/shop-home/index      → shop-home
        """
        parts = [s for s in page_path.split('/') if s]
        if parts and parts[0] == 'pages':
            parts = parts[1:]
        if parts and parts[-1] == 'index':
            parts = parts[:-1]
        return '-'.join(parts) or page_path

    names = [_slug(p) for p in app.get('pages', [])]

    if HERE not in sys.path:
        sys.path.insert(0, HERE)
    import render_preview as rp

    # data_key 是「状态键」不是真页面（如 goods-detail-soldout），
    # 真正校验的是它复用的 src_page 必须是已注册页面
    extra = [_slug(key) for key, _label, _src in rp.EXTRA_STATES]
    missing = [src for _k, _l, src in rp.EXTRA_STATES if src not in [p for p in app.get('pages', [])]]
    if missing:
        sys.exit('EXTRA_STATES 复用的页面不在 app.json：' + ', '.join(missing))
    return names + extra


PAGE_NAMES = page_names()
# EXTRA_STATES 帧追加在 PAGES 之后：这些是「同页第二状态」，内容常超一屏
# （如确认订单·自购抵扣的金额明细卡），用加高窗口 + full 模式截全，
# 否则被截掉的部分等于没被核对。
EXTRA_START = len(json.load(open(os.path.join(ROOT, 'app.json'), encoding='utf-8')).get('pages', []))
TALL_H = 2500   # full 模式下壳随内容撑开，窗口给足高度即可，底部多余部分是页面背景

PHONE_W = 782    # 750 + 16*2 内边距
PHONE_H = 1592   # 1560 + 16*2 内边距
LABEL_H = 64     # 顶部标题行
MARGIN = 8


def serve(port):
    handler = lambda *a, **kw: SimpleHTTPRequestHandler(*a, directory=ROOT, **kw)
    httpd = ThreadingHTTPServer(('127.0.0.1', port), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def shoot(chrome, url, out, width, height):
    cmd = [chrome, '--headless=new', '--disable-gpu', '--hide-scrollbars',
           '--force-device-scale-factor=1', '--virtual-time-budget=6000',
           f'--window-size={width},{height}', f'--screenshot={out}', url]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='ignore')
    if not os.path.exists(out):
        print(r.stdout, r.stderr)
        sys.exit('截图失败：' + url)
    return r.stdout.strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--chrome', default=DEFAULT_CHROME)
    ap.add_argument('--port', type=int, default=8791)
    ap.add_argument('--out', default=os.path.join(ROOT, 'preview', 'shots'))
    # 单次拉起太多 Chrome 可能触发环境限制（mojo/crashpad 拒绝访问），
    # 用 --only 分批截：--only farmer 只截名字含 farmer 的页面
    ap.add_argument('--only', default='', help='只截名称包含该关键字的页面，逗号分隔可多个')
    args = ap.parse_args()

    if not os.path.exists(args.chrome):
        sys.exit(f'找不到 Chrome: {args.chrome}，请用 --chrome 指定')

    os.makedirs(args.out, exist_ok=True)

    # 清掉上一轮的陈旧截图：页面改名 / 下线后，旧 PNG 会混在新截图里
    # 冒充「最新视觉」（就发生过已删的 cart / search 页截图还躺在目录里被当成现状看）。
    keep = {f'{i + 1:02d}-{n}.png' for i, n in enumerate(PAGE_NAMES)}
    for f in os.listdir(args.out):
        if f.endswith('.png') and f not in keep:
            os.remove(os.path.join(args.out, f))
            print('  清理陈旧截图:', f)

    httpd = serve(args.port)
    time.sleep(0.3)

    w, h = PHONE_W + MARGIN * 2, PHONE_H + LABEL_H + MARGIN
    for i, name in enumerate(PAGE_NAMES):
        if args.only:
            keys = [k.strip() for k in args.only.split(',') if k.strip()]
            if not any(k in name for k in keys):
                continue
        # EXTRA_STATES 帧：壳随内容撑开，用加高窗口截全整页
        tall = i >= EXTRA_START
        p = os.path.join(args.out, f'{i + 1:02d}-{name}.png')
        url = f'http://127.0.0.1:{args.port}/preview/index.html?page={i}' + ('&full=1' if tall else '')
        shoot(args.chrome, url, p, w, TALL_H if tall else h)
        print('  ->', os.path.basename(p))

    httpd.shutdown()
    print('完成：', args.out)


if __name__ == '__main__':
    main()
