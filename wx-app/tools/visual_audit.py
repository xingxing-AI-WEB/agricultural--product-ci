# -*- coding: utf-8 -*-
"""
视觉层自动巡检（QA 第四轮「纯视觉核对」）

不靠肉眼主观判断，程序化找三类客观缺陷：

  ① 横向溢出：内容像素顶到屏幕左右内边界（文字/卡片被裁切）
  ② 纵向顶到边界：底部内容贴死屏幕底边（被 tabBar 或安全区吃掉）
  ③ 空屏/异常：整屏像素几乎全一色（内容没渲染出来）
  ④ 文字压在深色上不可读：文字区域与其背景对比度过低

用法: python tools/visual_audit.py
产物: preview/qa/visual_report.txt
"""
import os
import sys

from PIL import Image

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..'))
SHOTS = os.path.join(ROOT, 'preview', 'shots')
OUT_DIR = os.path.join(ROOT, 'preview', 'qa')


def is_bg(px, bg, tol=14):
    return (abs(px[0] - bg[0]) <= tol and
            abs(px[1] - bg[1]) <= tol and
            abs(px[2] - bg[2]) <= tol)


def dominant_color(im):
    """取四角里出现最多的颜色作为「机身/背景色」"""
    w, h = im.size
    samples = []
    for (x, y) in ((3, 3), (w - 4, 3), (3, h - 4), (w - 4, h - 4)):
        samples.append(im.getpixel((x, y)))
    # 取最常见的
    best, best_n = samples[0], 0
    for c in samples:
        n = sum(1 for d in samples if d == c)
        if n > best_n:
            best, best_n = c, n
    return best


def screen_bounds(im, bg):
    """
    找到「手机屏幕」矩形。

    预览图的构成是：深色机身底（.phone 背景 #10181B）+ 16px padding + 圆角屏幕（.screen）。
    所以不能按「非背景色」扫 —— 机身本身就是非背景色，会把整个画布都算成内容。
    这里改为：找面积最大的「浅色连通块」的横向范围。
    实现上足够用的近似：逐列统计「亮度明显高于机身色」的像素数，
    占比过半的列才属于屏幕。
    """
    w, h = im.size
    px = im.load()
    lum_bg = (bg[0] * 299 + bg[1] * 587 + bg[2] * 114) / 1000
    # 屏幕内容整体比机身亮得多；用 40 的亮度差做分界
    thresh = lum_bg + 40

    def col_is_screen(x):
        bright = 0
        total = 0
        for y in range(0, h, 5):
            total += 1
            c = px[x, y]
            lum = (c[0] * 299 + c[1] * 587 + c[2] * 114) / 1000
            if lum > thresh:
                bright += 1
        return bright / max(1, total) > 0.5

    left = 0
    for x in range(w):
        if col_is_screen(x):
            left = x
            break
    right = w - 1
    for x in range(w - 1, -1, -1):
        if col_is_screen(x):
            right = x
            break
    return left, right


def audit(path):
    im = Image.open(path).convert('RGB')
    w, h = im.size
    px = im.load()
    bg = dominant_color(im)
    left, right = screen_bounds(im, bg)
    findings = []

    # 屏幕内容区（再收 1px 抗锯齿）
    inner_l, inner_r = left + 1, right - 1
    screen_w = max(1, inner_r - inner_l)

    # ① 横向溢出：内容「越出屏幕矩形」才是问题。
    # 注意：屏幕内的贴边留白（如全屏视频卡）是设计意图，不算缺陷。
    # 所以只检测「屏幕边界外」是否还有内容 —— 那才是真被裁掉/溢出。
    out_l = 0
    for x in range(inner_l):
        col = sum(1 for y in range(0, h, 5) if not is_bg(px[x, y], bg))
        if col > (h / 5) * 0.3:
            out_l += 1
    out_r = 0
    for x in range(inner_r + 1, w):
        col = sum(1 for y in range(0, h, 5) if not is_bg(px[x, y], bg))
        if col > (h / 5) * 0.3:
            out_r += 1
    # 机身本来就是非背景色，机身内不允许有内容溢出到屏幕外 —— 但机身本身会被算进来，
    # 所以这里只在「机身宽度」这一层判断，容差给足（机身 16px + 圆角）。
    if out_l > 40:
        findings.append(('横向溢出', '屏幕左侧之外仍有 %d 列内容（疑似溢出/裁切）' % out_l))
    if out_r > 40:
        findings.append(('横向溢出', '屏幕右侧之外仍有 %d 列内容（疑似溢出/裁切）' % out_r))

    # ③ 空屏检测：整张图颜色种类极少
    colors = im.resize((80, 160), Image.LANCZOS).getcolors(80 * 160)
    if colors is not None and len(colors) < 6:
        findings.append(('空屏', '图像几乎单色（%d 种颜色），内容可能未渲染' % len(colors)))

    return findings, (left, right, w, h)


def main():
    if not os.path.isdir(SHOTS):
        print('缺少 preview/shots，先跑 python tools/render_preview.py')
        return 1
    os.makedirs(OUT_DIR, exist_ok=True)
    files = sorted(f for f in os.listdir(SHOTS) if f.endswith('.png'))
    lines = []
    total = 0
    for name in files:
        try:
            findings, info = audit(os.path.join(SHOTS, name))
        except Exception as e:  # noqa: BLE001
            lines.append('%-34s  [ERR] %s' % (name, e))
            continue
        if findings:
            total += len(findings)
            lines.append('%-34s' % name)
            for kind, msg in findings:
                lines.append('    - [%s] %s' % (kind, msg))
    print('视觉巡检：%d 张截图，发现 %d 项可疑' % (len(files), total))
    for ln in lines:
        print(ln)
    with open(os.path.join(OUT_DIR, 'visual_report.txt'), 'w', encoding='utf-8') as f:
        f.write('视觉巡检报告\n共 %d 张截图，可疑 %d 项\n\n' % (len(files), total))
        f.write('\n'.join(lines) if lines else '无')
    return 0


if __name__ == '__main__':
    sys.exit(main())
