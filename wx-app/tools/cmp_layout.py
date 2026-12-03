# -*- coding: utf-8 -*-
"""
设计稿 vs 截图 的程序化版式比对。

不依赖看图：把两张图缩到同一宽度，按「行」求平均色，
然后输出：
  1) 两图的整体主色（背景色判断）
  2) 逐行色差曲线 → 找出差异最大的纵向区段（版式错位/缺块）
  3) 深色块（深绿 hero 之类）在两图中的纵向位置
用法: py -3 tools/cmp_layout.py <设计稿png> <截图png>
"""
import sys
from PIL import Image


def load_rows(path, width=390):
    im = Image.open(path).convert('RGB')
    w, h = im.size
    nh = max(1, int(h * width / w))
    im = im.resize((width, nh), Image.LANCZOS)
    px = im.load()
    rows = []
    for y in range(nh):
        r = g = b = 0
        for x in range(0, width, 2):
            p = px[x, y]
            r += p[0]
            g += p[1]
            b += p[2]
        n = len(range(0, width, 2))
        rows.append((r // n, g // n, b // n))
    return rows, width, nh


def hexs(c):
    return '#%02X%02X%02X' % c


def dist(a, b):
    return abs(a[0] - b[0]) + abs(a[1] - b[1]) + abs(a[2] - b[2])


def dark_bands(rows, thr=150):
    """找出平均亮度低于 thr 的连续纵向区段（深色块）"""
    bands, cur = [], None
    for i, c in enumerate(rows):
        lum = (c[0] + c[1] + c[2]) / 3
        if lum < thr:
            if cur is None:
                cur = [i, i]
            else:
                cur[1] = i
        else:
            if cur is not None:
                if cur[1] - cur[0] >= 2:
                    bands.append(tuple(cur))
                cur = None
    if cur is not None and cur[1] - cur[0] >= 2:
        bands.append(tuple(cur))
    return bands


def main():
    if len(sys.argv) < 3:
        print('用法: py -3 tools/cmp_layout.py <设计稿png> <截图png>')
        return
    dpath, spath = sys.argv[1], sys.argv[2]

    d, W, DH = load_rows(dpath)
    s, _, SH = load_rows(spath)

    print('设计稿: %s  行数=%d' % (dpath.split('\\')[-1], DH))
    print('截图  : %s  行数=%d' % (spath.split('\\')[-1], SH))
    print()

    # 背景色：取顶部 6 行与底部 6 行的众数
    print('设计稿 顶部色 %s  底部色 %s' % (hexs(d[2]), hexs(d[-3])))
    print('截图   顶部色 %s  底部色 %s' % (hexs(s[2]), hexs(s[-3])))
    print()

    # 深色块
    print('设计稿 深色块(纵向行段):', dark_bands(d) or '无')
    print('截图   深色块(纵向行段):', dark_bands(s) or '无')
    print()

    # 按百分比对齐逐段比色
    N = 40
    print('纵向 %-6s %-22s %-22s %s' % ('区段', '设计稿主色', '截图主色', '色差'))
    worst = []
    for i in range(N):
        di = int(DH * i / N)
        si = int(SH * i / N)
        dc = d[min(di, DH - 1)]
        sc = s[min(si, SH - 1)]
        diff = dist(dc, sc)
        worst.append((diff, i * 100 // N, dc, sc))
        if diff > 60:
            print('%3d%%   %-22s %-22s %d  <<<' % (i * 100 // N, hexs(dc), hexs(sc), diff))

    worst.sort(reverse=True)
    print()
    print('差异最大的 5 个区段:')
    for diff, pct, dc, sc in worst[:5]:
        print('  %3d%%  设计稿 %s   截图 %s   色差 %d' % (pct, hexs(dc), hexs(sc), diff))


if __name__ == '__main__':
    main()
