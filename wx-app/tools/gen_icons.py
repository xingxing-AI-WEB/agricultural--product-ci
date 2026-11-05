# -*- coding: utf-8 -*-
"""
生成 utils/icons.wxss —— 用 base64 SVG 作为 WXSS background-image，免图片资源。
用法:
  python tools/gen_icons.py           # 生成 icons.wxss
  python tools/gen_icons.py --check   # 校验源码中用到的 ic-* 类是否都已生成
"""
import base64, os, re, sys, glob

# 24x24 viewBox，线性图标统一 stroke；stroke-linecap/join 已统一
STROKE_ICONS = {
    # ---- TabBar ----
    "home": '<path d="M3 10.5L12 3l9 7.5V21a1 1 0 01-1 1h-5v-7h-6v7H4a1 1 0 01-1-1v-10.5z"/>',
    "grid": '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/>',
    "cart": '<circle cx="9" cy="20" r="1.4"/><circle cx="17" cy="20" r="1.4"/><path d="M3 4h2.4l2.2 11h10.6l2.1-8H6.1"/>',
    "user": '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
    # ---- 通用 ----
    "search": '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
    "bell": '<path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M10.3 21a2 2 0 003.4 0"/>',
    "chevron-right": '<path d="M9 18l6-6-6-6"/>',
    "chevron-left": '<path d="M15 18l-6-6 6-6"/>',
    "chevron-down": '<path d="M6 9l6 6 6-6"/>',
    "arrow-right": '<path d="M5 12h14M13 6l6 6-6 6"/>',
    "plus": '<path d="M12 5v14M5 12h14"/>',
    "minus": '<path d="M5 12h14"/>',
    "check": '<path d="M5 12l5 5 9-10"/>',
    "close": '<path d="M6 6l12 12M18 6L6 18"/>',
    "share": '<circle cx="18" cy="5" r="2.6"/><circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="19" r="2.6"/><path d="M8.2 10.8l7.6-4.6M8.2 13.2l7.6 4.6"/>',
    "headset": '<path d="M4 13a8 8 0 0116 0M4 13v4a2 2 0 002 2h2v-6H4zM20 13v4a2 2 0 01-2 2h-2v-6h4z"/>',
    "shield": '<path d="M12 21s-7-4-7-10V6l7-3 7 3v5c0 6-7 10-7 10z"/>',
    "shield-check": '<path d="M12 21s-7-4-7-10V6l7-3 7 3v5c0 6-7 10-7 10z"/><path d="M9 12l2 2 4-4"/>',
    "location": '<path d="M12 21s-7-5.5-7-11a7 7 0 1114 0c0 5.5-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
    "info": '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.5"/>',
    "box": '<path d="M3 7l9-4 9 4v10l-9 4-9-4V7z"/><path d="M3 7l9 4 9-4M12 11v10"/>',
    "wallet": '<path d="M3 8l9-5 9 5-9 5-9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
    "truck": '<rect x="3" y="6" width="12" height="10" rx="1"/><path d="M15 9h4l3 3v4h-7z"/><circle cx="7" cy="18" r="1.6"/><circle cx="17.5" cy="18" r="1.6"/>',
    "check-circle": '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
    "file-text": '<path d="M6 3h12a2 2 0 012 2v16l-4-2-4 2-4-2-4 2V5a2 2 0 012-2z"/>',
    "gear": '<circle cx="12" cy="12" r="3"/><path d="M12 2.5l1.2 2.2 2.5-.5.4 2.5 2.3 1.1-1.2 2.2 1.2 2.2-2.3 1.1-.4 2.5-2.5-.5L12 21.5l-1.2-2.2-2.5.5-.4-2.5-2.3-1.1L6.8 14 5.6 11.8l2.3-1.1.4-2.5 2.5.5z"/>',
    "trash": '<path d="M4 6h16M9 6V4h6v2M6 6l1 13a2 2 0 002 2h6a2 2 0 002-2l1-13"/>',
    "clock": '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    # v0.4 社区电商：门店（发货店铺）
    "store": '<path d="M4 9h16v10a1 1 0 01-1 1H5a1 1 0 01-1-1V9z"/><path d="M3 9l1.6-4.2a1 1 0 01.95-.66h12.9a1 1 0 01.95.66L21 9"/><path d="M9 20v-6h6v6"/>',
    "edit": '<path d="M4 20h4l10-10-4-4L4 16v4z"/><path d="M14 6l4 4"/>',
    "phone": '<path d="M5 4h4l2 5-3 2a12 12 0 005 5l2-3 5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z"/>',
    "plus-circle": '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
    "leaf": '<path d="M20 4c-8 0-14 4-14 12 0 2 1 4 1 4 0-8 6-12 13-12z"/><path d="M6 20c4-1 8-4 10-8"/>',
    "copy": '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 012-2h10"/>',
    "refresh": '<path d="M20 11a8 8 0 10-2 5.7"/><path d="M20 5v6h-6"/>',
    "warn": '<path d="M12 3l9 16H3l9-16z"/><path d="M12 9v5M12 16.5v.5"/>',
    "star": '<path d="M12 3.5l2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 10l6.1-.9z"/>',
    "camera": '<rect x="3" y="7" width="18" height="13" rx="2"/><circle cx="12" cy="13.5" r="3.5"/><path d="M9 7l1.5-2h3L15 7"/>',
    "gift": '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M3 12h18M12 8v12"/>',
    "comment": '<path d="M21 12a8 8 0 01-11.6 7.1L3 21l1.9-6.4A8 8 0 1121 12z"/>',
    "smile": '<circle cx="12" cy="12" r="9"/><path d="M8.5 14a4 4 0 007 0M9 9.5v.5M15 9.5v.5"/>',
    "ticket": '<path d="M3 8a2 2 0 012-2h14a2 2 0 012 2v2a2 2 0 000 4v2a2 2 0 01-2 2H5a2 2 0 01-2-2v-2a2 2 0 000-4V8z"/><path d="M12 7v10" stroke-dasharray="2 2"/>',
    "list": '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.6" cy="6" r="1.1"/><circle cx="3.6" cy="12" r="1.1"/><circle cx="3.6" cy="18" r="1.1"/>',
    # ---- 故事流视频通道（首页静音开关，只在视频分支出现）----
    "volume": '<path d="M4 9.5h3.6L12 6v12l-4.4-3.5H4v-5z"/><path d="M16 9.2a4 4 0 010 5.6"/><path d="M18.6 6.6a8 8 0 010 10.8"/>',
    "volume-off": '<path d="M4 9.5h3.6L12 6v12l-4.4-3.5H4v-5z"/><path d="M16.4 9.6l5 4.8M21.4 9.6l-5 4.8"/>',
    # ---- 分类（金刚区） ----
    "cat-veg": '<path d="M4 13c0-5 3.5-8 8-8s8 3 8 8v1H4v-1z"/><path d="M4 14v3a3 3 0 003 3c1.5 0 2.6-.8 3-2M20 14v3a3 3 0 01-3 3c-1.5 0-2.6-.8-3-2"/>',
    "cat-fruit": '<circle cx="12" cy="14" r="7"/><path d="M9 14c1-3 3-5 5-7 1 2 2.5 3.5 4.5 4M12 21v-4"/>',
    "cat-grain": '<path d="M4 21h16M6 21V11l6-7 6 7v10M9.5 21v-4h5v4"/>',
    "cat-egg": '<ellipse cx="12" cy="13" rx="5.5" ry="7"/><path d="M12 8c2-2 3-4 2.5-6"/>',
    "cat-dry": '<path d="M12 3s6 4 6 10a6 6 0 01-12 0c0-6 6-10 6-10z"/><path d="M12 8v6M9 11h6"/>',
    "cat-honey": '<path d="M12 3l6 5v4l-6 9-6-9V8l6-5z"/><path d="M6 10h12M12 8V5"/>',
    "cat-hand": '<path d="M12 3l8 6v6l-8 6-8-6V9l8-6z"/><path d="M12 3v18M4 9l16 6M20 9L4 15"/>',
    "cat-more": '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    # ---- 勋章体系（批次 G）----
    "sun": '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8"/>',
    "heart": '<path d="M20.8 4.6a5.5 5.5 0 00-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 00-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 000-7.8z"/>',
    "calendar": '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/>',
    "users": '<circle cx="9" cy="8" r="3.4"/><path d="M2.5 20c.8-3.6 3.4-5.6 6.5-5.6s5.7 2 6.5 5.6"/><circle cx="17" cy="9" r="2.6"/><path d="M16.5 14.6c2.6.3 4.4 2 5 4.9"/>',
    "trending-up": '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
    "award": '<circle cx="12" cy="9" r="5.5"/><path d="M8.5 13.5L7 21l5-2.6L17 21l-1.5-7.5"/>',
    # ---- 故事流播放控件（清屏 / 暂停，v1 播放体验优化）----
    "expand": '<path d="M9 4H4v5M15 4h5v5M15 20h5v-5M9 20H4v-5"/>',
    "shrink": '<path d="M4 9h5V4M20 9h-5V4M20 15h-5v5M4 15h5v5"/>',
    # ---- 批次 G 二期：故事页按钮（牵手 / 爱心） ----
    "handshake": '<path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/>',
}

# 实心图标：pause / play 用描边会变成「空心条」，暂停键必须是有厚度的两条实心竖块、
# 播放键必须是实心三角，这两个走 fill 分支，其余仍走 stroke。
FILL_ICONS = {
    "pause": '<rect x="7.8" y="4.6" width="3.4" height="14.8" rx="1.5"/><rect x="12.8" y="4.6" width="3.4" height="14.8" rx="1.5"/>',
    "play": '<path d="M8.4 4.9c0-.9 1-1.4 1.7-1l9.4 6.4c.7.5.7 1.5 0 2l-9.4 6.4c-.7.4-1.7-.1-1.7-1V4.9z"/>',
}

COLORS = {
    "ink": "#3B3226", "ink2": "#7A6C58", "ink3": "#A79A84", "white": "#FFFFFF",
    "green": "#2F5C46", "green300": "#8FB3A0", "amber": "#D97838", "amber600": "#C9642F",
    "amber700": "#B55627", "brown": "#8A7A4F", "brown2": "#8A7452", "gray": "#7A6C58",
    "honey": "#C98A24", "red": "#C44B3B", "gold": "#E2B44E",
}

# 每个图标按需生成的颜色（控制体积）
BASE = ["ink", "ink3", "white", "green", "amber"]
ICON_COLORS = {
    "cat-veg": ["green", "white", "amber"],
    "cat-fruit": ["amber600", "white", "green"],
    "cat-grain": ["brown", "white", "green"],
    "cat-egg": ["amber700", "white", "green"],
    "cat-dry": ["gray", "white", "green"],
    "cat-honey": ["honey", "white", "green"],
    "cat-hand": ["brown2", "white", "green"],
    "cat-more": ["ink3", "white", "green"],
    "share": ["ink", "white"],
    "handshake": ["white", "green"],
    "chevron-left": ["ink", "white"],
    "chevron-down": ["ink", "ink3", "white"],
    "arrow-right": ["white", "green", "ink", "ink3"],
    "plus": ["white", "ink", "ink3", "green", "amber"],
    "minus": ["ink2", "ink3", "ink", "white"],
    "check": ["white", "green", "ink"],
    "close": ["ink3", "ink", "white"],
    "bell": ["ink", "white", "ink3", "amber"],
    "search": ["ink3", "ink", "ink2", "white", "green"],
    "shield": ["green", "white", "amber", "gold"],
    "shield-check": ["green", "white", "gold", "amber"],
    "wallet": ["green", "white", "amber"],
    "truck": ["green", "white", "ink3"],
    "check-circle": ["green", "ink3", "white", "amber"],
    "clock": ["amber", "amber600", "ink3", "white"],
    "store": ["green", "white", "ink3", "amber"],
    "gift": ["amber", "ink3", "ink", "white"],
    "star": ["amber", "gold", "ink3"],
    "warn": ["red", "amber"],
    "refresh": ["ink3", "ink", "white", "green"],
    "ticket": ["amber", "green", "ink3", "white"],
    "smile": ["ink3", "green", "white"],
    "comment": ["green", "ink3", "white"],
    "copy": ["ink3", "ink", "white"],
    "edit": ["ink3", "ink", "white", "green"],
    "trash": ["ink3", "ink", "white", "red"],
    "location": ["green", "white", "ink3", "amber"],
    "phone": ["green", "white", "ink"],
    "leaf": ["green", "white", "amber"],
    "camera": ["ink3", "ink", "white"],
    "plus-circle": ["green", "ink3", "white"],
    "list": ["ink3", "ink", "green", "white"],
    # 静音开关叠在深色视频上，只用白色一档（其余通用色由 ALWAYS_COLORS 补齐）
    "volume": ["white"],
    "volume-off": ["white"],
    # 播放控件同样只出现在视频画面上，白色一档足够
    "expand": ["white"],
    "shrink": ["white"],
    "pause": ["white"],
    "play": ["white"],
    # 勋章体系（批次 G）：金色/绿色为主
    "sun": ["amber", "gold", "green"],
    "heart": ["green", "white", "ink3", "gold", "amber"],
    "calendar": ["green", "ink3"],
    "users": ["green", "ink3"],
    "trending-up": ["green", "amber"],
    "award": ["gold", "amber", "green"],
}
DEFAULT_COLORS = BASE + ["ink2", "green300", "amber600", "red"]

# 所有图标都必须具备的通用色（保证动态拼写 className 时不会缺类）
ALWAYS_COLORS = ["ink", "ink3", "white", "green"]

def b64(svg: str) -> str:
    return base64.b64encode(svg.encode("utf-8")).decode("ascii")

def build_svg(inner: str, color: str, filled: bool = False) -> str:
    if filled:
        return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="{color}">{inner}</g></svg>'
    if inner.strip().startswith("<circle") and inner.count("<") >= 3 and "path" not in inner and "rect" not in inner:
        # 纯圆点类（cat-more）用填充
        return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="{color}">{inner}</g></svg>'
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" '
        f'stroke="{color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'
        f'{inner}</svg>'
    )

def render():
    lines = [
        "/* ============================================================",
        " * icons.wxss —— 自动生成，请勿手动修改",
        " * 生成器：tools/gen_icons.py   校验：python tools/gen_icons.py --check",
        " * 用法：<view class=\"ic ic-home-green\"></view>",
        " * ============================================================ */",
        ".ic{display:inline-block;width:40rpx;height:40rpx;background-repeat:no-repeat;background-position:center;background-size:100% 100%;flex-shrink:0}",
        "",
    ]
    n = 0
    all_icons = list(STROKE_ICONS.items()) + list(FILL_ICONS.items())
    for name, inner in all_icons:
        colors = ICON_COLORS.get(name, DEFAULT_COLORS)
        # 去重且保证通用色齐备（顺序：通用色 → 专属色）
        ordered = list(ALWAYS_COLORS) + [c for c in colors if c not in ALWAYS_COLORS]
        for ckey in ordered:
            chex = COLORS[ckey]
            svg = build_svg(inner, chex, filled=(name in FILL_ICONS))
            lines.append(f'.ic-{name}-{ckey}{{background-image:url("data:image/svg+xml;base64,{b64(svg)}")}}')
            n += 1
        lines.append("")
    return "\n".join(lines), n

def check():
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.normpath(os.path.join(here, ".."))
    used = set()
    for pat in ("pages/**/*.wxml", "components/**/*.wxml", "custom-tab-bar/**/*.wxml"):
        for fp in glob.glob(os.path.join(root, pat), recursive=True):
            with open(fp, encoding="utf-8") as f:
                txt = f.read()
            # 只在 class 属性里取类名，再按非标识符字符切开逐 token 判断。
            # 早先直接在整段 wxml 上跑 `\bic-[a-z0-9-]+`，会把普通类名
            # `order-entry-ic-wrap` 里的 `ic-wrap` 也当成图标（连字符是词边界），
            # 结果 --check 天天报一个根本不存在的 MISSING: ic-wrap，等于把告警教会了人忽略。
            for attr in re.findall(r'class\s*=\s*"([^"]*)"', txt):
                for tok in re.findall(r"[a-z0-9-]+", attr):
                    # 动态拼的类名（`ic-{{item.icon}}-{{item.color}}`）切开后只剩 `ic-`，
                    # 不是真类名，跳过；真正的图标名至少 `ic-x`
                    if tok.startswith("ic-") and len(tok) > 3 and not tok.endswith("-"):
                        used.add(tok)
    css, _ = render()
    defined = set(re.findall(r"\.(ic-[a-z0-9-]+)\{", css))
    missing = sorted(used - defined)
    print(f"used={len(used)} defined={len(defined)}")
    if missing:
        print("MISSING:", ", ".join(missing))
        return 1
    print("OK: 所有用到的图标类均已生成")
    return 0

if __name__ == "__main__":
    if "--check" in sys.argv:
        sys.exit(check())
    here = os.path.dirname(os.path.abspath(__file__))
    out_path = os.path.normpath(os.path.join(here, "..", "utils", "icons.wxss"))
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    css, n = render()
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(css)
    print(f"OK -> {out_path}\nclasses={n}, size={os.path.getsize(out_path)/1024:.1f}KB")
