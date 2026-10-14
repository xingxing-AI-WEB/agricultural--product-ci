# -*- coding: utf-8 -*-
"""
下载设计稿素材并压缩到 assets/images/，让小程序离线可跑、免域名白名单。
用法: <venv>/Scripts/python.exe tools/fetch_images.py
"""
import io, os, sys, urllib.request
from PIL import Image, ImageOps

BASE = "https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/"

# 文件名 -> (资源ID, 目标尺寸(宽,高或None表示按比例), 质量)
JOBS = [
    ("goods-tomato", "QxovbDkcYolEkJxkaQbcHpsznEc", (600, 600), 74),
    ("goods-greens", "YcWxbonB4oZ9xMxYL4WcXJXBnjg", (600, 600), 74),
    ("goods-apple",  "FiOIbBM0qoQdIkxpvHwcUe6bnkg", (600, 600), 74),
    ("goods-rice",   "L25qbgBN8oxFdExD6tZclMQXnUh", (600, 600), 74),
    ("goods-eggs",   "DlIqblP8Lo0oz7x4NWJc9Y6TnrV", (600, 600), 74),
    ("goods-fungus", "TVBobc4JTo94vpxc1T8cM42knXf", (600, 600), 74),
    ("goods-honey",  "MlDlbFjB5oyCYixx7i3cCYjonqb", (600, 600), 74),
    ("goods-basket", "WHewbXDsBoNRHQxzH0bc93nPnGg", (600, 600), 74),
    ("banner-1",     "QQdMbMDHcooDZexUnXKcq9NMnZQ", (750, 250), 76),
    ("banner-2",     "K9XMbO0epo9w2WxzgLjcPknlnsn", (750, 250), 76),
    ("charity-1",    "K9XMbO0epo9w2WxzgLjcPknlnsn", (400, 220), 74),
    ("charity-2",    "WHewbXDsBoNRHQxzH0bc93nPnGg", (400, 220), 74),
    ("cat-veg",      "YcWxbonB4oZ9xMxYL4WcXJXBnjg", (600, 340), 74),
    ("cat-fruit",    "FiOIbBM0qoQdIkxpvHwcUe6bnkg", (600, 340), 74),
    ("cat-grain",    "L25qbgBN8oxFdExD6tZclMQXnUh", (600, 340), 74),
    ("cat-egg",      "DlIqblP8Lo0oz7x4NWJc9Y6TnrV", (600, 340), 74),
    ("cat-dry",      "TVBobc4JTo94vpxc1T8cM42knXf", (600, 340), 74),
    ("cat-honey",    "MlDlbFjB5oyCYixx7i3cCYjonqb", (600, 340), 74),
    ("cat-hand",     "WHewbXDsBoNRHQxzH0bc93nPnGg", (600, 340), 74),
]

def main():
    here = os.path.dirname(os.path.abspath(__file__))
    out_dir = os.path.normpath(os.path.join(here, "..", "assets", "images"))
    os.makedirs(out_dir, exist_ok=True)

    total = 0
    for name, rid, size, q in JOBS:
        dst = os.path.join(out_dir, name + ".jpg")
        if os.path.exists(dst):
            total += os.path.getsize(dst)
            print(f"skip  {name}.jpg ({os.path.getsize(dst)//1024}KB)")
            continue
        url = BASE + rid
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        raw = urllib.request.urlopen(req, timeout=60).read()
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        im = ImageOps.fit(im, size, method=Image.LANCZOS, centering=(0.5, 0.5))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=q, optimize=True, progressive=True)
        data = buf.getvalue()
        with open(dst, "wb") as f:
            f.write(data)
        total += len(data)
        print(f"ok    {name}.jpg  {im.size}  {len(data)//1024}KB")

    print(f"\nTOTAL {total/1024:.0f}KB -> {out_dir}")

if __name__ == "__main__":
    main()
