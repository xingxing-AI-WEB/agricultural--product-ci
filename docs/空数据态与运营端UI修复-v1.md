# 乡善集 · 空数据态与运营端 UI 修复说明

> 日期：2026-11-19
> 背景：生产数据清理后（商品 / 农户 / 店铺 / 故事全 0），小程序出现三处"空数据态错乱"，外加运营端「用户查询」页头排版问题

---

## 一、问题与结论速览

| # | 现象 | 根因 | 结论 |
|---|---|---|---|
| 1 | 「我的」页显示**商家资料待确认 / 入驻资料已提交**，但用户从未提交过 | 后端 `merchantContext` 缺 `certStatus = -1` 分支，掉进"没有店铺"判断；且 `userId = 0` 时误命中历史单例 `farmerSelf` | 已修（后端 2 处） |
| 2 | 没有故事时，**农户中心 / 逛集市**入口整条消失 | 三个出口写死在 `wx:else` 分支里，空态走 `wx:elif="{{!total}}"` 时一起不渲染 | 已修（抽模板 + 空态常驻） |
| 3 | 集市进不去（其实只是没商品） | 同 #2：唯一入口被藏掉，集市本身有"这个分类下还没有商品"空态 | 随 #2 一起解决 |
| 4 | 运营端「用户查询」标题与说明**挤成一句话** | `.title` 只加了 `font-weight:600`，字号仍是 14px，和 12px 说明在视觉上连读 | 已修（字号 + 字重 + 间距三层拉开） |

---

## 二、问题 1：凭空出现的「入驻资料已提交」

### 根因（两处叠加）

`server/src/routes/mp.merchant.js` 原实现：

```js
function merchantContext(d, userId) {
  let farmer = farmerProfile.findByUserId(d, userId);
  if (!farmer && d.farmerSelf && Number(d.farmerSelf.userId) === Number(userId)) {
    farmer = d.farmerSelf;          // ① userId=0 时也会命中
  }
  if (!farmer) return { state: 'not_applied', ... };
  const certStatus = Number(farmer.certStatus);
  if (certStatus === 0) { /* pending */ }
  if (certStatus === 2) { /* rejected */ }
  // ② certStatus = -1 没有分支，直接往下走
  const shop = farmerProfile.shopOfFarmer(d, farmer.farmerId);
  if (!shop) {
    return { state: 'shop_missing',
             reason: '入驻资料已提交，店铺尚未开通，请联系平台' };  // ← 假话
  }
}
```

两处缺陷：

**① `userId = 0` 误命中历史单例**
清库后 `farmerSelf.userId = 0`。若请求没有有效用户（userId 也是 0），
`Number(0) === Number(0)` 成立 → 把"没有用户"当成"这个用户就是那个农户"。
`findByUserId` 自己是有 `if (!uid) return null` 守卫的，但这个手写兜底绕过了它。

**② `certStatus = -1` 未处理**
`-1` 表示"从未提交入驻"。代码只处理了 `0/1/2`，`-1` 一路穿到"没有店铺"分支，
于是输出"入驻资料已提交"——**把"没提交"说成了"提交了但没开店"**。

### 修复

```js
function notApplied() {
  return { canSwitch: false, state: 'not_applied', farmerId: 0,
           name: '', certStatus: -1, reason: '尚未提交助残农户认证' };
}

function merchantContext(d, userId) {
  const uid = Number(userId || 0);
  if (!uid) return notApplied();                       // ① 无用户直接判未入驻

  let farmer = farmerProfile.findByUserId(d, uid);
  if (!farmer && d.farmerSelf && Number(d.farmerSelf.userId) === uid) {
    farmer = d.farmerSelf;
  }
  if (!farmer) return notApplied();

  const certStatus = Number(farmer.certStatus);
  // ② -1 / undefined / 非法值都算未入驻
  if (certStatus !== 0 && certStatus !== 1 && certStatus !== 2) return notApplied();

  if (certStatus === 0) { /* pending */ }
  if (certStatus === 2) { /* rejected */ }
  const shop = farmerProfile.shopOfFarmer(d, farmer.farmerId);
  if (!shop) { /* shop_missing：此时确实已认证，文案成立 */ }
  /* approved */
}
```

顺带给 `server/src/routes/mp.farmer.js:178`（`care-visible`）的同类兜底加了 `uid > 0` 守卫，
同一个坑不从别的入口复现。

### 验证（直接调真实 handler + 真实空库）

```
库状态: users=0 farmers=0 shops=0
farmerSelf: userId=0 certStatus=-1
  userId=0   -> not_applied   | 尚未提交助残农户认证      ← 修复前是 shop_missing
  userId=1   -> not_applied   | 尚未提交助残农户认证
  userId=999 -> not_applied   | 尚未提交助残农户认证
  [已认证无店铺] -> shop_missing | 入驻资料已提交，店铺尚未开通   ← 正确保留
  [审核中]       -> pending      | 认证资料正在审核中             ← 正确保留
```

> 注：`shop_missing` 文案本身没错，错的是它被 `-1` 误命中。修复后它只在"已认证但没建店"时出现。

---

## 三、问题 2 & 3：没有故事，入口就没了

### 根因

`pages/home/index.wxml` 原本是四段式条件链：

```
wx:if="{{loading}}"  → 骨架
wx:elif="{{failed}}" → 失败
wx:elif="{{!total}}" → 空态「暂时还没有故事」
wx:else              → 故事本体（.story-body 里含 slogan + 三个出口）
```

三个出口（我来帮 / 农户中心 / 逛集市）写在 `wx:else` 的 `.story-body` 里。
**没有故事时走第三支，整条入口栏不渲染**——而集市没有独立 tabBar 入口，
唯一的路就是这条栏。结果：故事为空 → 集市和农户中心全部进不去。

### 修复

把出口抽成根级模板，三支共用：

```xml
<template name="storyExits">
  <view class="story-links">
    <view class="story-more" catchtap="onFarmerGoodsTap">我来帮</view>
    <view class="story-sell" catchtap="onSellTap">农户中心</view>
    <view class="story-market" catchtap="onMarketTap">逛集市</view>
  </view>
</template>
```

- 故事态：`<template is="storyExits" />`（原位置不变，视觉零改动）
- 失败态 / 空态：包在 `.fail-exits` 里，绝对定位贴底

底边距与 `.story-body` **完全一致**（`calc(env(safe-area-inset-bottom) + 150rpx)`），
所以故事 ↔ 空态切换时按钮位置不跳动；`.clearing` 清屏态也一并隐藏。

### 空态不显示「我来帮」

`onFarmerGoodsTap` 逻辑是"买当前这条故事所属农户的货"，没有故事时直接 `return`：

```js
const cur = this.data.current;
if (!cur || !cur.farmerId) return;
```

留着就是个点了没反应的死按钮。用一行 CSS 在空态隐藏，只留两个能独立进入的入口：

```css
.fail-exits .story-more { display: none; }
```

空态文案也顺带从「运营正在拍摄录入，晚点再来看看」改成
「运营正在拍摄录入；也可以先逛逛集市」——告诉用户这里还有别的路。

### 集市本身

`pages/category/index.wxml` 早就有空态分支，没商品是正常展示：

```xml
<empty wx:else icon="box" iconColor="ink3" text="这个分类下还没有商品" />
```

所以不需要动集市页面，**入口恢复即可**。

---

## 四、问题 4：运营端「用户查询」标题贴着说明

### 根因

```css
.title { font-weight: 600; }              /* 字号仍是继承的 14px */
.tip   { margin-left: 10px; font-size: 12px; }
```

14px/600 与 12px 灰色说明在视觉上是一个量级，读起来像一句话：
「**用户查询**按昵称或用户 ID 定位同一个人…」。光加间距解决不了，缺的是层级。

### 修复

用「字号 + 字重 + 间距」三层拉开：

```css
.title {
  font-size: var(--fs-lg);   /* 16px，与面板题同级 */
  font-weight: var(--fw-bold);
  color: var(--ink);
  letter-spacing: 0.01em;
  white-space: nowrap;       /* 窄屏也不让标题折行 */
}

.tip {
  margin-left: 8px;          /* 叠加 toolbar 的 10px gap = 18px 总间距 */
  font-size: var(--fs-xs);
  line-height: 1.5;
}
```

---

## 五、改动清单

| 文件 | 改动 |
|---|---|
| `server/src/routes/mp.merchant.js` | 新增 `notApplied()`；`merchantContext` 加 `uid > 0` 守卫与 `certStatus` 白名单校验 |
| `server/src/routes/mp.farmer.js` | `care-visible` 单例兜底加 `uid > 0` 守卫 |
| `wx-app/pages/home/index.wxml` | 抽出 `<template name="storyExits">`；失败态与空态各加一处 `.fail-exits` |
| `wx-app/pages/home/index.wxss` | 新增 `.fail-exits` 定位（底边距同 `.story-body`）；空态隐藏「我来帮」；`.clearing` 一并隐藏 |
| `admin/src/views/user/index.vue` | `.title` / `.tip` 重建层级与间距 |
| `admin/dist/*` | 已重新构建 |

---

## 六、验证记录

| 项 | 结果 |
|---|---|
| `merchantContext` 四状态（0 / 未知 / 已认证无店 / 审核中） | ✅ 全部符合预期 |
| `smoke_merchant_app.js`（`XZ_PAY_MODE=mock`） | ✅ 21 项通过 |
| `smoke_farmer_onboard.js`（mock + 体验支付） | ✅ 17 项通过 |
| `tools/verify.py` | ✅ 98 js / 62 json / 49 页；唯一告警是既有的 `POST /api/mp/message/delete` 缺 mock 路由 |
| `check_story_layers.js` | ✅ 视频三态互斥正常 |
| `smoke_story_entry_video.js` | ✅ 12 项通过 |
| `smoke_stall_fallback.js` | ✅ 通过 |
| `render_preview.py`「故事·空态」 | ✅ 渲染出 `农户中心` + `逛集市`，`.story-more` 被隐藏 |
| `vue-tsc --noEmit` | ✅ 通过 |
| `vite build` | ✅ 通过（入口 `assets/index-CeswT0Ok.js`） |
| 构建产物含新样式 | ✅ `.title{font-size:var(--fs-lg);...}`、`.tip{margin-left:8px;...}` |

> 两个 smoke 脚本在默认环境（真实微信支付）下会在退款/支付环节失败，
> 原因是 `.env` 已切 `XZ_PAY_MODE=wechat`，脚本会真调微信接口。
> 用 `XZ_PAY_MODE=mock` 隔离后全绿，与本次改动无关。

---

## 七、部署

1. **后端**：重启服务（`mp.merchant.js` 有改动）
2. **运营端**：整包替换 `admin/dist` 并强刷（入口 hash 已变）
3. **小程序**：重新编译上传，「我的」页应显示
   **商家入驻 / 尚未提交入驻申请，完成助残农户认证后即可使用**

## 八、仍待你确认的体验点

- 空态隐藏「我来帮」后，只剩「农户中心」「逛集市」两个按钮，居中排列。
  如果你希望空态也保留「我来帮」并指向「助农专区」（而不是静默失效），
  可以改成跳 `/pages/farmer-list/index`，说一句我就改。
- 「我的」页在未入驻时仍展示「商家入驻」入口卡片（只是文案改成如实描述）。
  如果希望完全隐藏，也可以按 `merchantState === 'not_applied'` 条件移除。
