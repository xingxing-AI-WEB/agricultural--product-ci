# -*- coding: utf-8 -*-
"""
切图脚本 v2：把 页面重构/小程序.png（16384x1996 超宽截图）按内容块精确裁剪为单页设计稿。
v2 修正：
  - 顶部带：列检测阈值收紧到 0.5，段间间隙 < 40px 合并，避免照片浅色区被误切；
  - 底部带：块内做列级颜色分段，分离深绿分隔条与白色画板。
输出：页面重构/设计稿/小程序/ 下的 PNG（原始分辨率，不插值放大）。
"""
import os
from collections import Counter
from PIL import Image
import numpy as np

SRC = r"C:\Users\EDY\Desktop\agricultural--product\页面重构\小程序.png"
OUT = r"C:\Users\EDY\Desktop\agricultural--product\页面重构\设计稿\小程序"
os.makedirs(OUT, exist_ok=True)

img = Image.open(SRC).convert("RGB")
w, h = img.size
a = np.asarray(img).astype(np.int32)
print(f"源图: {w}x{h}")

cnt = Counter(map(tuple, a[0])) + Counter(map(tuple, a[-1]))
bg = np.array(cnt.most_common(1)[0][0], dtype=np.int32)
print(f"背景色: {tuple(int(v) for v in bg)}")

diff = np.abs(a - bg).sum(axis=2)
bg_mask = diff < 10

# ---- 行带检测 ----
row_bg = bg_mask.mean(axis=1)
content_rows = np.where(row_bg < 0.9)[0]
bands = []
if len(content_rows):
    start = content_rows[0]; prev = content_rows[0]
    for r in content_rows[1:]:
        if r - prev > 100:
            bands.append((start, prev)); start = r
        prev = r
    bands.append((start, prev))
print(f"内容行带: {[(int(s), int(e)) for s, e in bands]}")


def segment_band(y0, y1, col_thr, merge_gap, label):
    """在行带内切内容块。col_thr: 列背景占比阈值；merge_gap: 段间间隙合并阈值。"""
    col_bg = bg_mask[y0:y1].mean(axis=0)
    cols = np.where(col_bg < col_thr)[0]
    raw = []
    if len(cols):
        s0 = cols[0]; prev = cols[0]
        for c in cols[1:]:
            if c - prev > 3:
                raw.append((s0, prev)); s0 = c
            prev = c
        raw.append((s0, prev))
    # 合并小间隙
    segs = []
    for (x0, x1) in raw:
        if segs and x0 - segs[-1][1] - 1 < merge_gap:
            segs[-1] = (segs[-1][0], x1)
        else:
            segs.append((x0, x1))
    blocks = []
    for (x0, x1) in segs:
        if x1 - x0 < 30:
            continue
        sub = a[y0:y1, x0:x1]
        mean = sub.reshape(-1, 3).mean(axis=0).round(0).astype(int)
        blocks.append((x0, x1, tuple(int(v) for v in mean)))
    print(f"[{label}] y[{y0},{y1}] 内容块: {len(blocks)}")
    return blocks


saved, skipped = [], []

# ---- 顶部横幅区 ----
for (y0, y1) in bands:
    if y1 < 900:
        blocks = segment_band(y0, y1, 0.5, 40, "顶部横幅")
        idx = 0
        for (x0, x1, mean) in blocks:
            idx += 1
            name = f"横幅图-{idx:02d}.png"
            crop = img.crop((x0, y0, x1 + 1, y1 + 1))
            crop.save(os.path.join(OUT, name))
            saved.append(name)
            print(f"  保存 {name}: {crop.size} 平均色{mean}")
    elif y0 > 1200:
        blocks = segment_band(y0, y1, 0.9, 8, "底部画板区")
        pidx = 0; bidx = 0
        for (x0, x1, _mean) in blocks:
            # 块内列级颜色分段
            colmean = a[y0:y1, x0:x1].mean(axis=0)          # (width, 3)
            is_green = (colmean[:, 1] < 120) & (colmean[:, 0] < 90) & (colmean[:, 2] < 110)
            segs = []
            s0 = 0; prev = 0
            for c in range(1, len(is_green)):
                if is_green[c] != is_green[prev]:
                    segs.append((s0, prev, bool(is_green[s0]))); s0 = c
                prev = c
            segs.append((s0, len(is_green) - 1, bool(is_green[s0])))
            for (s, e, green) in segs:
                cx0, cx1 = x0 + s, x0 + e
                if e - s < 20:
                    continue
                if green:
                    bidx += 1
                    skipped.append(f"分隔条-{bidx:02d}(x{cx0}-{cx1}, 宽{e - s})")
                else:
                    pidx += 1
                    name = f"页面画板-{pidx:02d}.png"
                    crop = img.crop((cx0, y0, cx1 + 1, y1 + 1))
                    crop.save(os.path.join(OUT, name))
                    saved.append(name)
                    mm = colmean[s:e + 1].mean(axis=0).round(0).astype(int)
                    print(f"  保存 {name}: {crop.size} 平均色{tuple(int(v) for v in mm)}")

print(f"\n完成：保存 {len(saved)} 张，跳过分隔条 {len(skipped)} 条")
for s in skipped:
    print("  ", s)
