# -*- coding: utf-8 -*-
"""
把 preview/shots/ 的逐页截图拼成一张总览图，便于评审时一屏看全。

用法: python tools/make_overview.py [--scale 0.5] [--cols 4] [--out preview/overview.jpg]
依赖: Pillow
"""
import argparse, glob, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..'))

LABELS = ['首页', '分类', '商品详情', '购物车', '我的', '我的订单', '订单详情', '助残专区',
          '农户中心', '农户认证', '收益账单', '材料访问记录']
PATHS = ['pages/home', 'pages/category', 'pages/goods-detail', 'pages/cart',
         'pages/mine', 'pages/order-list', 'pages/order-detail', 'pages/farmer-list',
         'pages/farmer-center', 'pages/farmer-apply', 'pages/farmer-income', 'pages/farmer-material-log']

FONT_CANDIDATES = [
    r'C:\Windows\Fonts\msyh.ttc',      # 微软雅黑
    r'C:\Windows\Fonts\msyhbd.ttc',
    r'C:\Windows\Fonts\simhei.ttf',
    '/System/Library/Fonts/PingFang.ttc',
]


def load_font(size):
    from PIL import ImageFont
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                continue
    return ImageFont.load_default()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--scale', type=float, default=0.5)
    ap.add_argument('--cols', type=int, default=4)
    ap.add_argument('--out', default=os.path.join(ROOT, 'preview', 'overview.jpg'))
    args = ap.parse_args()

    try:
        from PIL import Image, ImageDraw
    except ImportError:
        sys.exit('需要 Pillow：pip install pillow')

    shots = sorted(glob.glob(os.path.join(ROOT, 'preview', 'shots', '[0-9][0-9]-*.png')))
    if not shots:
        sys.exit('没找到截图，请先运行 python tools/shoot_preview.py')

    ims = [Image.open(p).convert('RGB') for p in shots]
    tw = int(ims[0].width * args.scale)
    th = int(ims[0].height * args.scale)
    ims = [im.resize((tw, th)) for im in ims]

    gap, pad, label_h, head_h = 28, 40, 56, 120
    cols = args.cols
    rows = (len(ims) + cols - 1) // cols
    W = pad * 2 + cols * tw + (cols - 1) * gap
    H = head_h + pad + rows * (label_h + th) + (rows - 1) * gap + pad

    canvas = Image.new('RGB', (W, H), (246, 242, 233))   # --cream
    d = ImageDraw.Draw(canvas)
    f_title = load_font(44)
    f_sub = load_font(24)
    f_lb = load_font(26)
    f_path = load_font(19)

    d.text((pad, 36), '乡助优选 · 小程序端 视觉预览', font=f_title, fill=(23, 69, 46))
    d.text((pad, 88), f'原生微信小程序 · {len(ims)} 个页面真实渲染（买家侧 8 + 农户侧 4，无头 Chrome 截图）',
           font=f_sub, fill=(111, 106, 94))

    for i, im in enumerate(ims):
        r, c = divmod(i, cols)
        x = pad + c * (tw + gap)
        y = head_h + pad + r * (label_h + th + gap)
        name = LABELS[i] if i < len(LABELS) else f'第 {i + 1} 页'
        path = PATHS[i] if i < len(PATHS) else ''
        d.text((x, y), f'{i + 1:02d}  {name}', font=f_lb, fill=(38, 35, 30))
        d.text((x + 200, y + 6), path, font=f_path, fill=(168, 162, 148))
        # 机壳描边，让浅色页面不糊在一起
        d.rectangle([x - 3, y + label_h - 3, x + tw + 2, y + label_h + th + 2],
                    outline=(180, 174, 160), width=2)
        canvas.paste(im, (x, y + label_h))

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    if args.out.lower().endswith(('.jpg', '.jpeg')):
        # 含大量照片内容，PNG 有 1MB+，JPEG 体积小一个量级且不影响看版式
        canvas.save(args.out, quality=90, optimize=True, progressive=True)
    else:
        canvas.save(args.out, optimize=True)
    print(f'OK -> {args.out}')
    print(f'size = {canvas.size[0]}x{canvas.size[1]}, {os.path.getsize(args.out) / 1024:.0f} KB')


if __name__ == '__main__':
    main()
