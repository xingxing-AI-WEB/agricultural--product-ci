# 乡善集 · 媒体存储配置说明（XZ_PUBLIC_BASE_URL）

> 日期：2026-11-18
> 场景：生产环境已接入阿里云 OSS **私有桶**，需确认 `XZ_PUBLIC_BASE_URL` 应填什么
> 适用范围：`server/src/oss.js`、`server/src/app.js` 的 `/api/media` 代理

---

## 一、结论（先看这一段）

```
XZ_PUBLIC_BASE_URL=https://xsj.xingxingjob.com
```

**填后端 API 的公网站点域名，不是 OSS Endpoint，也不是 CDN 域名。**

本项目生产环境后端与运营端同域部署，所以这个值就等于小程序 `config.baseUrl` 的 prod 值：

| 位置 | 当前值 |
|---|---|
| `wx-app/config/index.js` → `BASE_URL.prod` | `https://xsj.xingxingjob.com` |
| `server/.env` → `WX_PAY_NOTIFY_URL` | `https://xsj.xingxingjob.com/api/mp/payment/wechat/notify` |
| **`server/.env` → `XZ_PUBLIC_BASE_URL`** | **`https://xsj.xingxingjob.com`**（当前缺失，需补） |

规则：**不带末尾斜杠、不带 `/api` 后缀、必须 HTTPS。**

---

## 二、为什么是这个值：代码证据

### 2.1 全局只有一处引用

```
server/src/oss.js:29   const APP_ORIGIN = env('XZ_PUBLIC_BASE_URL').replace(/\/+$/, '');
```

其他文件（含前端、小程序）零引用。所以这个变量的语义完全由 `oss.js` 决定。

### 2.2 它只用于拼「后端代理接口」

`server/src/oss.js:52-55`：

```js
function urlFor(key) {
  if (URL_MODE === 'public') return objectUrl(key);            // ← 公开直链，与 XZ_PUBLIC_BASE_URL 无关
  return (APP_ORIGIN || '') + '/api/media?key=' + encodeURIComponent(encodeKey(key));
}
```

结论明确：**`XZ_PUBLIC_BASE_URL` 后面永远接 `/api/media?key=...`**，这是后端自己的路由（`server/src/app.js:202`），不是 OSS 的路径。

`urlFor()` 的返回值就是**落库的商品图、农户材料、故事视频地址**，也是下发给小程序和运营端的东西。

### 2.3 `/api/media` 是 302 跳转，不是文件本身

`server/src/app.js:202-214`：

```js
if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/api/media') {
  const key = url.searchParams.get('key') || '';
  if (!oss.enabled() || !key || key.indexOf('..') > -1) return fail(res, 40400, '媒体文件不存在', 404);
  res.writeHead(302, {
    Location: oss.signedGetUrl(key, 6 * 3600),   // ← 6 小时有效的 OSS 签名直链
    'Cache-Control': 'private, no-store',
  });
  res.end();
}
```

完整链路：

```
小程序 <image src> / 浏览器 <img>
   ↓  GET {XZ_PUBLIC_BASE_URL}/api/media?key=story-videos/7/video.mp4
后端 /api/media
   ↓  302 Location: https://xiangshanji.oss-cn-beijing.aliyuncs.com/...?OSSAccessKeyId=...&Signature=...
OSS 私有桶
   ↓  校验签名后返回对象
```

三个设计细节是有意为之，不要改：

- **`Cache-Control: no-store`**：签名 6 小时过期，若让客户端缓存 302，过期后会一直用死链 → 图片永久裂。所以每次回源取新签名。
- **`HEAD` 也处理**：`<video>` 预检常用。
- **302 而非流式转发**：视频 Range 请求由 OSS 原生处理，后端不承担流量；这对 256MB 的故事视频是必须的。

---

## 三、三种填法的实测对比

用项目真实逻辑跑出来的结果（`key=story-videos/7/video.mp4`）：

| # | `XZ_PUBLIC_BASE_URL` | 实际生成的媒体地址 | 结果 |
|---|---|---|---|
| A | 留空 | `/api/media?key=story-videos%2F7%2Fvideo.mp4` | ❌ 相对路径。运营端（同域）能显示，**小程序正式版无法解析** |
| **B** | **`https://xsj.xingxingjob.com`** | `https://xsj.xingxingjob.com/api/media?key=...` | ✅ **正确** |
| C | `https://xiangshanji.oss-cn-beijing.aliyuncs.com` | `https://xiangshanji.oss-cn-beijing.aliyuncs.com/api/media?key=...` | ❌ OSS 上没有 `/api/media` 这个路径 → **全部 404** |
| D | `https://cdn.xxx.com` | `https://cdn.xxx.com/api/media?key=...` | ❌ CDN 回源也找不到该路径 → **404**（除非专门配了回源规则） |

> 对 C 的补充：填成 OSS Endpoint 不会引发任何启动报错，上传也正常，**只在用户看到白屏时才会暴露**。这是本次最容易踩的坑。

---

## 四、三个「域名」变量，各管一件事（务必区分）

`.env.example` 里同时存在三个看起来都能填域名的变量，职责完全不同：

| 变量 | 作用 | proxy（私有桶，本项目） | public（公共读 / CDN） |
|---|---|---|---|
| `ALIYUN_OSS_ENDPOINT` | OSS 存储端点，**只用于签名请求**（`objectUrl`） | `oss-cn-beijing.aliyuncs.com` | 同左 |
| `ALIYUN_OSS_PUBLIC_BASE` | **公开直链域名**，仅 `URL_MODE=public` 时生效 | 不需要 | `https://cdn.xxx.com`（留空则用 `https://{bucket}.{endpoint}`） |
| `XZ_PUBLIC_BASE_URL` | **后端 API 公网域名**，proxy 模式下媒体 URL 前缀 | ✅ 必填 | 不参与拼接（仅作相对地址解析基准） |

`URL_MODE` 的默认值由 `ALIYUN_OSS_PUBLIC_BASE` 是否存在决定（`oss.js:28`）：

```js
const URL_MODE = (env('ALIYUN_OSS_URL_MODE') || (PUBLIC_BASE ? 'public' : 'proxy')).toLowerCase();
```

即：**不填 `ALIYUN_OSS_PUBLIC_BASE` 就是 proxy 模式；填了会自动变 public。** 私有桶场景下不要填 `ALIYUN_OSS_PUBLIC_BASE`，否则会切到 public，生成 OSS 直链而私有桶又拒绝匿名访问 → 403。

---

## 五、自查与验证

### 5.1 服务器上一键诊断

```bash
cd /path/to/server
node tools/check_media_config.js
```

会打印：当前配置、形态校验结果、实际生成的媒体 URL、签名地址是否可生成。加 `--curl` 顺带实测本机 `/api/media` 是否 302。

也可以指定对象 Key：

```bash
node tools/check_media_config.js --key=images/xxx.jpg --curl
```

### 5.2 启动自检（已内置）

`src/app.js` 的 `securitySelfCheck()` 现已在以下情况大声告警：

| 情况 | 告警文案 |
|---|---|
| OSS 启用但变量为空 | `OSS 已启用但 XZ_PUBLIC_BASE_URL 未配置 → 媒体地址退化为 /api/media 相对路径…` |
| 填成 OSS / CDN 域名 | `疑似填成了 OSS/CDN 的存储域名…应填后端 API 公网域名，否则 /api/media 代理会 404` |
| 非 HTTPS | `不是 HTTPS…小程序正式版不允许 HTTP 资源，图片视频会被拦截` |

正确配置时**不输出任何媒体相关告警**。

### 5.3 curl 直验（最快确认链路通）

```bash
# 1) 代理接口是否 302 到 OSS（把 key 换成库里真实存在的对象）
curl -sI "https://xsj.xingxingjob.com/api/media?key=story-videos%2F7%2Fvideo.mp4"

# 期望：
#   HTTP/2 302
#   location: https://xiangshanji.oss-cn-beijing.aliyuncs.com/...?OSSAccessKeyId=...&Signature=...

# 2) 跟随跳转看是否真的能取到字节
curl -sL -o /tmp/probe.jpg -w "%{http_code} %{size_download}\n" \
  "https://xsj.xingxingjob.com/api/media?key=images/xxx.jpg"
```

判定：

- `302` + `location` 指向 `oss-*.aliyuncs.com` → 代理正常
- `404` → 对象 Key 不存在，或后端 OSS 未启用（`oss.enabled()` 为 false 直接 404）
- `403` → 签名 AccessKey 与 Bucket 不匹配，或 Bucket 开了「拒绝非签名访问」但密钥无 GetObject 权限

### 5.4 真机自测清单（必做）

在**开发版 + 正式版**各跑一遍（开发版勾不勾「不校验合法域名」结果不同，必须两个都看）：

| # | 场景 | 期望 |
|---|---|---|
| 1 | 首页故事流：视频首帧 + 自动播放 | 封面正常、视频可播放、可拖进度条 |
| 2 | 商品详情：主图轮播 + 详情图 | 全部加载，无破图 |
| 3 | 商品列表 / 搜索结果：缩略图 | 全部加载（列表量大，观察是否有个别裂图） |
| 4 | 农户故事页：头像 + 故事视频 | 正常 |
| 5 | 我的：头像（微信头像与上传头像各一张） | 正常 |
| 6 | 农户认证材料：上传后立即回显 | 正常（验证上传返回 URL 可访问） |
| 7 | 商家端：商品编辑回显视频 | 正常 |
| 8 | 运营端（浏览器）：农户审核 → 查看材料 | 图片正常，可全屏预览 |
| 9 | **弱网切换**（4G↔WiFi）后回看第 1、2 项 | 仍正常（验证签名过期场景） |
| 10 | 放置 7 小时后再打开首页故事 | 仍正常（验证 6 小时签名过期后重新签发） |

第 9、10 项是本方案特有的坑：`/api/media` 不做缓存，**每次访问都重新签发**，理论上不会出现过期死链；但如果中途把 `Cache-Control` 改成可缓存，第 10 项就会裂图 —— 属于回归保护项。

### 5.5 若真机报「不在合法域名列表」

`<image>` / `<video>` / `wx.downloadFile` 走的是 **downloadFile 合法域名**，且 302 的跳转目标（OSS 域名）很可能也需要在白名单里。按顺序处理：

1. 微信公众平台 → 开发 → 开发设置 → 服务器域名 → **downloadFile 合法域名** 加入 `https://xsj.xingxingjob.com`
2. 仍失败 → 再加入 `https://xiangshanji.oss-cn-beijing.aliyuncs.com`
3. 若 OSS 域名无法添加（备案/归属校验不通过）→ 改走 CDN：配 `ALIYUN_OSS_PUBLIC_BASE=https://cdn.xxx.com` + `ALIYUN_OSS_URL_MODE=public`，Bucket 侧开「私有桶 + CDN 回源鉴权」，白名单只需 CDN 一个域名

> 域名每月修改次数有限，建议一次把 1、2 都配上。

---

## 六、填错时的症状对照

| 症状 | 原因 |
|---|---|
| 运营端图片正常，小程序全部白屏 | `XZ_PUBLIC_BASE_URL` 留空 → 相对路径，小程序无 origin 可解析 |
| 图片 404，运营端也 404 | 填成了 OSS Endpoint / CDN 域名 |
| 图片 403（OSS 返回 AccessDenied） | 误填了 `ALIYUN_OSS_PUBLIC_BASE` → 切到 public 模式，私有桶拒绝匿名读取 |
| 图片被拦截、控制台提示域名不合法 | 没配 downloadFile 合法域名（或 302 目标 OSS 域名未配） |
| 图片能加载但视频不能播 | 视频 Key 后缀不是 mp4/mov，或上传失败只留了本地临时文件 |
| 偶发裂图 | 曾把 `/api/media` 的 `Cache-Control` 改成可缓存，签名字符串过期 |

---

## 七、与历史数据的兼容性（不用迁移）

改这个变量**不会让已有数据失效**。`keyOfUrl()`（`oss.js:57-73`）同时识别两种形态：

```js
new URL(raw, APP_ORIGIN || 'https://local.invalid')
if (u.pathname === '/api/media') key = u.searchParams.get('key');
else if (/^https?:\/\//i.test(raw)) key = decodeURIComponent(u.pathname...);
```

- 存量 `/api/media?key=...`（相对）→ 能取出 key
- 存量绝对 URL（旧的 OSS 直链）→ 也能取出 key

所以：**从「留空」改成填域名，或以后从 proxy 切到 CDN，旧记录都能被 `remove()` / `downloadToFile()` 正确解析，不需要数据迁移脚本。**

---

## 八、性能与演进建议（非本次必做）

当前 proxy 模式每个媒体资源多一次 302 往返。定量看：一屏 20 张图 = 20 次额外 RTT；4G 下约 20×80ms ≈ 1.6s 额外首屏延迟。

按量级分三档：

| 阶段 | 方案 | 改动 |
|---|---|---|
| 上线初期（当前） | proxy 302 | 无需改动，运维成本最低，签名可控 |
| 图片量上涨 | CDN + 私有桶回源鉴权，`ALIYUN_OSS_PUBLIC_BASE` + `URL_MODE=public` | 只改 `.env`，代码零改动 |
| 视频为主 | CDN + 阿里云「URL 鉴权」+ 视频转码/截帧 | 需接 CDN 鉴权签名 |

**建议上线后观察**：OSS 的 GetObject 请求数（每次 `<image>` 一次 302 + 一次 GET）与外网流量。若 302 请求数远超对象数，说明前端重复渲染多，可考虑在 `urlFor` 返回值上做前端缓存（但别缓存 302 本身）。

---

## 九、本次改动清单

| 文件 | 改动 |
|---|---|
| `server/.env.example` | 重写 OSS 段注释，明确三个域名变量的分工与错误后果 |
| `server/src/app.js` | `securitySelfCheck()` 增加媒体配置自检（缺变量 / 填成存储域名 / 非 HTTPS 三类告警） |
| `server/tools/check_media_config.js` | **新增** 配置诊断工具，可 `--curl` 实测代理链路 |
| `docs/go-live-checklist-v1.md` | 补充 downloadFile 白名单与 302 目标域名注意事项 |

**需要你在生产服务器上做的唯一一件事**：

```bash
# server/.env
XZ_PUBLIC_BASE_URL=https://xsj.xingxingjob.com

# 确认没有误配（私有桶场景应为空）
# ALIYUN_OSS_PUBLIC_BASE=

# 验证
node tools/check_media_config.js --curl
```

---

## 十、验收记录

| 项 | 结果 |
|---|---|
| `tools/check_media_config.js` 语法 | ✅ 通过 |
| 诊断工具：留空 / 正确 / OSS域名 / HTTP / 带 `/api` | ✅ 5 种场景全部正确识别 |
| 启动自检：缺变量 | ✅ 告警命中 |
| 启动自检：填成 OSS 域名 | ✅ 告警命中 |
| 启动自检：非 HTTPS | ✅ 告警命中 |
| 启动自检：正确配置 | ✅ 安静无告警 |
| `tools/smoke_oss.js` | ✅ 5 项全通过（URL↔Key 互转、ACL/签名、流式上传、删除、签名地址） |
| `tools/production_preflight.js` | ⚠️ FAIL：`DB_DRIVER must be mysql`（**既有已知项**，本机无 MySQL，与本次改动无关） |
| 真机图片/视频加载 | ⏳ 待你在测试环境执行 5.4 清单 |
