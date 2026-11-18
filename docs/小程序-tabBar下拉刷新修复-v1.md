# 小程序 tabBar 在下拉刷新时跟着下移（Android）修复说明 v1

> 涉及端：微信小程序 `wx-app`
> 影响页面：`pages/home`（故事）、`pages/love`（我的爱心）、`pages/mine`（我的）
> 表现：Android 下拉刷新时，底部自定义 tabBar 跟着页面一起往下走，松手回弹；iOS 正常。

---

## 一、根因

不是 tabBar 的 `position: fixed` 写错了，是**「页面级下拉刷新」和「自定义 tabBar」在 Android 上天然打架**。

分三层看：

1. **tabBar 是页面里的 DOM，不是客户端原生层。**
   `app.json` 里 `tabBar.custom = true`，微信只负责把 `custom-tab-bar` 组件挂到每个 tab 页的页面节点里，长什么样、怎么定位全由我们自己的 WXSS 决定。

2. **Android 的下拉刷新是客户端手势，拖的是整个 WebView 表面。**
   三个 tab 页原来都开了 `enablePullDownRefresh: true`。在 Android 微信（X5/Chromium 内核）上，这个下拉由客户端原生层接管：手指往下拖，整个 WebView 表面被整体下移 N 像素，页面里所有内容——包括 `position: fixed` 的节点——都在那块被拖动的表面里。
   这种情况 **CSS 挡不住**：`fixed` 只能钉在「布局视口」上，管不了客户端对整块表面做的位移。

3. **iOS 为什么正常。**
   WKWebView 的 `fixed` 元素由 WebKit 单独合成一层并吸附在可视视口，回弹/下拉只动滚动内容层，所以 tabBar 不动。这也解释了为什么「只在 Android 复现」。

一句话：**只要 tab 页还在用页面级下拉刷新，Android 上 tabBar 就一定会跟着走，改 tabBar 的样式无效。**

---

## 二、三条假设的排查结论

| 假设 | 结论 | 证据 |
| --- | --- | --- |
| tabBar 被放进了下拉刷新/滚动容器 | **否** | `custom-tab-bar` 由框架挂在页面节点，不在任何 `scroll-view` 里；三个 tab 页是页面级滚动，没有包裹容器 |
| 祖先有 `transform` / `filter` 导致 fixed 失效 | **部分成立，但不是主因** | 全站没有给祖先加 `transform`；但 `custom-tab-bar/index.wxss` 自己带了 `transform: translate3d(0,0,0)` + `will-change: transform`，把 tabBar 提升成独立合成层。提升解决不了原生拖拽，部分内核上还会建出新的包含块，让 fixed 更像 absolute。已删除 |
| 用了 `scroll-view` / 下拉组件对页面做了 `translateY` | **否（但这就是修复方向）** | 之前没有 `scroll-view` 包页面，也没有 JS 改 `translateY`；页面级下拉的位移是客户端做的，不在 JS 层 |

另外两处此前的无效尝试，一并说明：

- `app.wxss` 的 `page { overscroll-behavior-y: contain }`：只对 WebKit 的回弹有效，管不了微信客户端在 Android 上的原生下拉。保留（iOS 有用），但注释已改成实话。
- `custom-tab-bar` 的 `translate3d + will-change`：已删除，理由同上。

---

## 三、修复方案

**核心：tab 页不再使用页面级下拉刷新，下拉改由 `scroll-view` 的 `refresher` 承担。**
页面本身不滚动、不参与原生下拉，`fixed` 的 tabBar 就真的钉在底部了。

### 3.1 改动清单

| 文件 | 改动 |
| --- | --- |
| `custom-tab-bar/index.wxss` | 删掉 `transform` / `will-change` / `backface-visibility`，只保留 `position: fixed` + `left/right/bottom` + safe-area `padding-bottom` |
| `app.wxss` | 修正 `overscroll-behavior-y` 的注释（保留属性） |
| `pages/love/index.json`、`pages/mine/index.json`、`pages/home/index.json` | `enablePullDownRefresh: true → false` |
| `pages/love/index.wxml` | 内容包进 `<scroll-view class="pg-scroll" refresher-enabled ...>`，`pb-tab` 留在滚动区内 |
| `pages/mine/index.wxml` | 同上；微信资料弹层 `.dlg-mask`（`position: fixed`）留在滚动区**外** |
| `pages/love/index.wxss`、`pages/mine/index.wxss` | 新增 `.pg-scroll { height: 100vh }` |
| `pages/love/index.js` | 新增 `refreshing` / `scrollTop`；`onPullDownRefresh` → `onRefresh`；`wx.pageScrollTo` → 改 `scroll-top`（0 / 0.01 来回切，值变了才生效） |
| `pages/mine/index.js` | 新增 `refreshing`；`onPullDownRefresh` → `onRefresh` |
| `pages/home/index.js` | 新增 `onRefresh`；在第一条故事上继续下拉 → 刷新（该手势原本在 `index 0` 是空操作，不与翻页抢） |

合计 12 个文件、+91 / -21 行。

### 3.2 关键 diff

**① tabBar：只做「底部固定层」，不做合成层把戏**

```diff
 .tabbar {
   position: fixed;
   left: 20rpx;  right: 20rpx;  bottom: 0;
   box-sizing: content-box;
   padding-bottom: calc(14rpx + constant(safe-area-inset-bottom));
   padding-bottom: calc(14rpx + env(safe-area-inset-bottom));
-  transform: translate3d(0, 0, 0);
-  -webkit-transform: translate3d(0, 0, 0);
-  will-change: transform;
-  backface-visibility: hidden;
 }
```

**② 长页面（我的爱心 / 我的）：页面不滚动，交给 scroll-view**

```diff
 <view class="page">
+  <scroll-view
+    class="pg-scroll"
+    scroll-y="{{true}}"
+    refresher-enabled="{{true}}"
+    refresher-triggered="{{refreshing}}"
+    refresher-background="#FBF6E8"
+    bindrefresherrefresh="onRefresh"
+    bindscrolltolower="onReachBottom"
+    lower-threshold="120"
+    scroll-top="{{scrollTop}}"
+    scroll-with-animation="{{false}}"
+  >
   ...原内容不动，pb-tab 留在滚动区末尾...
+  </scroll-view>
 </view>
```

```css
.pg-scroll { height: 100vh; }   /* 页面内容正好一屏，页面本身不再溢出/滚动 */
```

```diff
-  onPullDownRefresh: function () {
-    this.load(true).then(function () { wx.stopPullDownRefresh(); });
-  },
+  onRefresh: function () {
+    const self = this;
+    this.setData({ refreshing: true });
+    this.load(true).then(function () { self.setData({ refreshing: false }); });
+  },
```

**③ 首页（100vh 全屏故事，没有可滚动层）：手势复用**

```diff
 if (ady >= 50 && ady > adx) {
   if (dy < 0) this.onNext();
-  else this.onPrev();
+  else if (Number(this.data.index) > 0) this.onPrev();
+  else this.onRefresh();   // 第一条再往下拉 = 刷新（原本这里什么都不发生）
   return;
 }
```

### 3.3 保持不变的东西

- tabBar 的视觉、`selected` 高亮切换、`wx.switchTab` 逻辑一行没动。
- 底部占位 `pb-tab`（160rpx + safe-area）保留，内容不会被 tabBar 压住。
- safe-area 处理方式不变：内容 100rpx，safe-area 加在 `padding-bottom` 上（`content-box`）。
- 下拉刷新的动作、接口、加载态完全不变，只是触发它的手势从「页面级」换成「滚动容器级」。

---

## 四、兼容性说明

| 项 | 说明 |
| --- | --- |
| 微信版本 | `scroll-view` 的 `refresher-enabled` 需基础库 **2.10.1+**；`refresher-background` 同版本。项目 `project.config.json` 的最低基础库远高于此，无需改动 |
| iOS | 表现不变（原本就正常）。下拉指示器现在出现在 `scroll-view` 顶部，视觉与原生下拉几乎一致 |
| Android | 下拉时只有内容层位移，tabBar 不动；`scroll-view` 的 refresher 在内容不满一屏时同样可触发 |
| 开发者工具 | 模拟器里 `refresher` 用鼠标拖拽模拟，可正常验证；真机表现以 Android 为准 |
| 嵌套滚动 | 「我的爱心」页内的横向 tab 条、「我的」页内的横向店铺条仍是 `scroll-view scroll-x`，嵌套在纵向 `scroll-view` 内属正常用法，横竖手势不冲突 |
| 页面回顶部 | 「我的爱心」切 tab 回来要回顶部：`wx.pageScrollTo` 对 `scroll-view` 无效，已改成 `scroll-top` 数据驱动 |
| 页面内 `position: fixed` | 「我的」页的微信资料弹层已挪到滚动容器外，避免 fixed 落在滚动容器里带来的机型差异 |

### 同类隐患（本次未动，供后续排期）

其他开了 `enablePullDownRefresh` 且有底部固定栏（`.pb-bar`）的页面（订单详情、商品详情、农户中心等）在 Android 上会有同样的「底栏跟着下拉走」现象。因为那些页面没有 tabBar、底栏是独立组件，观感影响小，暂不改；如果后续要统一，照本文的 3.2② 改法照抄即可。

---

## 五、Android / iOS 自测清单

> 前置：真机 + 微信开发者工具；Android 至少覆盖一台 X5 内核机型（如华为/小米）+ 一台原生 Chromium 内核机型（如 Pixel）。

### A. 核心回归（必测）

| # | 用例 | 预期 |
| --- | --- | --- |
| A1 | Android「故事」页，任意位置下拉 | tabBar 全程不动，不跟随下移、不回弹抖动 |
| A2 | Android「我的爱心」页，列表顶部下拉 | tabBar 不动；顶部出现刷新指示器；松手后数据重拉 |
| A3 | Android「我的」页，页面顶部下拉 | tabBar 不动；资料/角标/关注/未读全部重拉 |
| A4 | 三个 tab 页在 Android 上连续下拉 10 次 | tabBar 位置零漂移；无卡死、无白屏 |
| A5 | iOS 三个 tab 页下拉 | 与改动前一致，tabBar 不动，刷新正常 |

### B. tab 切换与选中态

| # | 用例 | 预期 |
| --- | --- | --- |
| B1 | 三个 tab 互相切换各 5 次 | 高亮项跟随正确，无残留 |
| B2 | 「我的爱心」滑到列表中部 → 切到「我的」→ 切回 | 回到顶部（原逻辑保留） |
| B3 | 「我的爱心」点「我的小摊」进子页 → 返回 | 保留原浏览位置 |
| B4 | 快速连点同一个 tab | 不重复 `switchTab`、不闪屏 |

### C. 刷新与分页

| # | 用例 | 预期 |
| --- | --- | --- |
| C1 | 「我的爱心」下拉刷新后切 tab 筛选 | 列表按新筛选重置到第 1 页 |
| C2 | 「我的爱心」下拉刷新后继续上滑 | 触底分页正常，不重复、不丢项 |
| C3 | 弱网（限速/断网）下拉 | 指示器能收起，出现失败态与「重新加载」 |
| C4 | 刷新过程中继续下拉 | 不重复发请求、指示器不叠加 |

### D. 底部占位与安全区

| # | 用例 | 预期 |
| --- | --- | --- |
| D1 | 「我的爱心」滚到最底部 | 最后一行内容不被 tabBar 压住，留白与改动前一致 |
| D2 | 「我的」滚到最底部（页脚印章） | 页脚完整可见 |
| D3 | iPhone 刘海机型 / Android 手势导航条 | tabBar 底部留出安全区，不贴边、不被系统条遮挡 |
| D4 | 小屏（如 iPhone SE / 5.5 寸 Android） | tabBar 高度、圆角、图标不挤压变形 |

### E. 首页手势冲突（重点看 A1 之外）

| # | 用例 | 预期 |
| --- | --- | --- |
| E1 | 「故事」页在**非第一条**往下拉 | 上一条故事，**不触发**刷新 |
| E2 | 「故事」页在**第一条**往下拉 | 触发刷新（骨架屏 → 新故事） |
| E3 | 「故事」页上滑 | 下一条，与改动前一致 |
| E4 | 拖进度条时横滑 | 不进下一条（原有 `_dragging` 保护仍生效） |

### F. 弹层与滚动

| # | 用例 | 预期 |
| --- | --- | --- |
| F1 | 「我的」点头像 → 微信资料弹层 | 弹层全屏遮罩正常，滚动区不穿透 |
| F2 | 弹层打开时上下拖 | 背景不滚动（弹层在滚动容器外） |
| F3 | 「我的爱心」横向 tab 条左右滑 | 只切筛选，不带动整页纵向滚动 |
| F4 | 「我的」横向店铺条左右滑 | 同上 |

---

## 六、回滚方式

改动集中在 12 个文件，且没有数据/接口变更，回滚成本低：

```bash
git checkout -- wx-app/custom-tab-bar/index.wxss wx-app/app.wxss \
  wx-app/pages/home/index.js wx-app/pages/home/index.json \
  wx-app/pages/love/index.js wx-app/pages/love/index.json \
  wx-app/pages/love/index.wxml wx-app/pages/love/index.wxss \
  wx-app/pages/mine/index.js wx-app/pages/mine/index.json \
  wx-app/pages/mine/index.wxml wx-app/pages/mine/index.wxss
```

回滚后 tabBar 会恢复「Android 下拉跟着走」的旧表现，但功能不受影响。

---

## 七、验收记录

- `python tools/verify.py`：98 js / 62 json / 49 页全通过；唯一告警是既有的 `POST /api/mp/message/delete` 缺 mock 路由，与本次无关。
- `python tools/render_preview.py`：`故事` / `我的爱心` / `我的` 三页渲染正常，无结构断裂。
- 真机双端用例：见第五节，需在发布前逐条勾选。
