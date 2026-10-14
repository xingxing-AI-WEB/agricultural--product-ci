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
import argparse, os, subprocess, sys, threading, time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..'))
DEFAULT_CHROME = r'C:\Program Files\Google\Chrome\Application\chrome.exe'

# 与 render_preview.py 的 PAGES 顺序一致
def page_names():
    """
    截图顺序必须与 render_preview.py 的 PAGES + EXTRA_STATES 一致。
    之前两边各自硬编码，新增页面时只改一处就会漏截，
    「预览通过」并不代表新页面被看过 —— 改为直接读 app.json 的注册顺序。
    """
    import json
    app = json.load(open(os.path.join(ROOT, 'app.json'), encoding='utf-8'))
    names = [p.split('/')[1] for p in app.get('pages', [])]
    # 同页第二状态（M3 自提订单详情）也需单独截一张
    if 'order-detail' in names:
        names.append('order-detail-pickup')
    return names


PAGE_NAMES = page_names()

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
    httpd = serve(args.port)
    time.sleep(0.3)

    w, h = PHONE_W + MARGIN * 2, PHONE_H + LABEL_H + MARGIN
    for i, name in enumerate(PAGE_NAMES):
        if args.only:
            keys = [k.strip() for k in args.only.split(',') if k.strip()]
            if not any(k in name for k in keys):
                continue
        p = os.path.join(args.out, f'{i + 1:02d}-{name}.png')
        url = f'http://127.0.0.1:{args.port}/preview/index.html?page={i}'
        shoot(args.chrome, url, p, w, h)
        print('  ->', os.path.basename(p))

    httpd.shutdown()
    print('完成：', args.out)


if __name__ == '__main__':
    main()
