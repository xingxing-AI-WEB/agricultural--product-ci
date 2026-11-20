# Plan 005: 证件材料「审核后删除」要真的删掉文件，且文件名不可被枚举

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result. If a "STOP conditions" item occurs, stop and report.
>
> **Drift check (run first)**: `git diff --stat 46c0b99..HEAD -- server/src/routes/admin/_shared.js server/src/sweep.js server/src/routes/mp.account.js server/src/upload.js`
> On mismatch with "Current state", STOP.

## Status

- **Priority**: P0
- **Effort**: M
- **Risk**: MED
- **Depends on**: plans/001-regression-gate-completeness.md
- **Category**: security
- **Planned at**: commit `46c0b99`, 2026-11-20

## Why this matters

身份证、残疾证照片是敏感个人信息。代码里三处「审核通过后删除材料」的实现**只把数据库记录里的数组过滤掉**，磁盘上的图片文件一个字节都没动，而 `/uploads/*` 是**先于鉴权**的静态直出（`app.js:220-225`），OSS 模式下 `/api/media?key=` 同样不鉴权。也就是说：运营端显示"材料已按合规要求删除"，实际上任何拿到那个 URL 的人（或按 `userId + 时间戳 + 4 位随机` 枚举的人）仍能打开照片。

这和 `mp.farmer.js:5-7`、站内信文案（"证件材料已按合规要求删除"）里自述的合规承诺直接矛盾，属于上线即埋雷的项。

修完后：删除动作同时删文件（本地与 OSS 两条路径都覆盖）、文件名改为 128 位随机（不可枚举）、并提供一个存量清理脚本把历史上已经"删了记录但文件还在"的照片清掉。

## Current state

三处删除点，全部只 filter 数组：

```js
// server/src/routes/admin/_shared.js:126-137（farmerSelf 分支）
      const keep = function (m) { return farmerProfile.KEEP_AFTER_APPROVE.indexOf(m.type) > -1; };
      const removed = (f.materials || []).filter(function (m) { return !keep(m); });
      f.materials = (f.materials || []).filter(keep);
      f.materialDeleted = true;
      removed.forEach(function (m, i) {
        const log = adminRules.writeMaterialLog(d, admin, f.farmerId, f.name, m.type);
        log.time = now - i * 60 * 1000;
      });
```

```js
// server/src/routes/admin/_shared.js:151-158（多农户分支）
      const keep = function (m) { return farmerProfile.KEEP_AFTER_APPROVE.indexOf(m.type) > -1; };
      (meta.materials || []).forEach(function (m) {
        if (!keep(m)) adminRules.writeMaterialLog(d, admin, row.farmerId, row.name, m.type);
      });
      meta.materials = (meta.materials || []).filter(keep);
      meta.materialDeleted = true;
```

```js
// server/src/sweep.js:251-262（24 小时保留期兜底清理）
function sweepMaterialRetention(d, now) {
  let changed = false;
  d.farmerMaterials.forEach(function (m) {
    const base = m.auditTime || m.submitTime;
    if (!m.materialDeleted && base && now - base >= rules.CONST.MATERIAL_RETENTION_MS) {
      m.materialDeleted = true;
      m.materials = m.materials.filter(function (x) {
        return farmerProfile.KEEP_AFTER_APPROVE.indexOf(x.type) > -1;
      });
      changed = true;
    }
  });
  return changed;
}
```

已经有现成的删除能力，只是没人调用（`server/src/upload.js:203-214`）：

```js
function removeByUrl(url) {
  const s = String(url || '');
  if (oss.enabled()) {
    const remoteKey = oss.keyOfUrl(s);
    if (remoteKey) oss.remove(remoteKey).catch(function () {});
  }
  if (s.indexOf('/uploads/') !== 0) return;
  ...
  try { fs.unlinkSync(path.join(ROOT, name)); } catch (e) {}
}
```

文件名可枚举（`server/src/routes/mp.account.js:139-143`）：

```js
      const url = await upload.saveImage(
        scene + '-' + ctx.user.userId + '-' + Date.now() + '-' + Math.floor(Math.random() * 10000),
        data, ext, maxBytes
      );
```

静态直出先于鉴权（`server/src/app.js:219-225`）：

```js
  if (url.pathname.indexOf('/api/') !== 0) {
    if (staticServer.serveAsset(req, res, url.pathname)) return;
    if (staticServer.serveUpload(req, res, url.pathname)) return;
    if (staticServer.serve(req, res, url.pathname)) return;
  }
```

材料的 URL 字段：每条 material 的字段名是 `url`（`admin/src/views/farmer/index.vue` 用 `m.url` 预览；旧数据可能没有 url，只有 type）。

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| 语法 | `node --check server/src/routes/admin/_shared.js` 等 | exit 0 |
| 存量清理（演练） | `cd server && node tools/purge_cert_files.js` | 只打印，不删除 |
| 存量清理（执行） | `cd server && node tools/purge_cert_files.js --apply` | 打印删除数量 |
| 入驻审核回归 | `cd server && XZ_PAY_MODE=mock XZ_EXPERIENCE_PAY=true node tools/smoke_farmer_onboard.js` | 全部 PASS |
| 全量门禁 | `bash run_regression.sh` | `failed=0` |

## Scope

**In scope**
- `server/src/routes/admin/_shared.js`（两处删除点收集 url 并调 `upload.removeByUrl`）
- `server/src/sweep.js`（24 小时兜底清理同样删文件）
- `server/src/routes/mp.account.js`（上传文件名随机段改为 128 位随机）
- `server/tools/purge_cert_files.js`（新建：存量清理）
- `server/tools/smoke_cert_material_purge.js`（新建：断言"审核通过后文件真的不在了"）

**Out of scope**
- **不**把证件读取改成签名 URL（见 Maintenance notes 的说明与理由）。
- 不改 `KEEP_AFTER_APPROVE` 名单（食品许可/合作社/村委会/政府推荐属于合规凭证，按现有设计保留）。
- 不改上传大小/类型校验（那是 Plan 006 之外的另一条发现，本计划不混着做）。

## Git workflow

- 提交信息：`fix(cert): 证件材料审核后真正删除文件，上传名改不可枚举`
- 不 push。

## Steps

### Step 1: 删除材料时同步删文件

`server/src/routes/admin/_shared.js` 顶部已 require 了 `farmerProfile`、`adminRules`，再补 `const upload = require('../../upload');`（注意相对路径：文件在 `server/src/routes/admin/`，upload 在 `server/src/upload.js`）。

farmerSelf 分支改为：

```js
      const keep = function (m) { return farmerProfile.KEEP_AFTER_APPROVE.indexOf(m.type) > -1; };
      const removed = (f.materials || []).filter(function (m) { return !keep(m); });
      f.materials = (f.materials || []).filter(keep);
      f.materialDeleted = true;
      removed.forEach(function (m, i) {
        // 合规红线：通过后必须删掉证件文件本身，不只是删记录
        if (m && m.url) upload.removeByUrl(m.url);
        const log = adminRules.writeMaterialLog(d, admin, f.farmerId, f.name, m.type);
        log.time = now - i * 60 * 1000;
      });
```

多农户分支改为：

```js
      const keep = function (m) { return farmerProfile.KEEP_AFTER_APPROVE.indexOf(m.type) > -1; };
      (meta.materials || []).forEach(function (m) {
        if (keep(m)) return;
        if (m && m.url) upload.removeByUrl(m.url);
        adminRules.writeMaterialLog(d, admin, row.farmerId, row.name, m.type);
      });
      meta.materials = (meta.materials || []).filter(keep);
      meta.materialDeleted = true;
```

`sweep.js:251-262` 同理（在 filter 之前收集被删项）：

```js
      const removed = (m.materials || []).filter(function (x) {
        return farmerProfile.KEEP_AFTER_APPROVE.indexOf(x.type) === -1;
      });
      removed.forEach(function (x) { if (x && x.url) require('./upload').removeByUrl(x.url); });
      m.materials = (m.materials || []).filter(function (x) {
        return farmerProfile.KEEP_AFTER_APPROVE.indexOf(x.type) > -1;
      });
```

**Verify**: `node --check server/src/routes/admin/_shared.js && node --check server/src/sweep.js` → exit 0；`grep -n "removeByUrl" server/src/routes/admin/_shared.js server/src/sweep.js` → 共 3 处。

### Step 2: 上传文件名改不可枚举

`server/src/routes/mp.account.js:139-143`，把 4 位随机改成 128 位随机（16 字节 hex）：

```js
      // 证件类文件名不能可枚举：原来是「userId + 毫秒 + 4 位随机」，知道时间窗就能暴破
      const rand = require('crypto').randomBytes(16).toString('hex');
      const url = await upload.saveImage(
        scene + '-' + ctx.user.userId + '-' + Date.now() + '-' + rand,
        data, ext, maxBytes
      );
```

注意 `upload.saveImage` 内部会对文件名做安全化处理（`server/src/upload.js:35-62`），确认 32 位 hex 不会被截断或过滤；若被截断，改为在 `saveImage` 调用前用可接受字符集（如 `rand = crypto.randomBytes(8).toString('hex')`，16 位）。

**Verify**: `node --check server/src/routes/mp.account.js` → exit 0；并手工跑一次上传（见 Step 4 的测试脚本）确认返回 URL 里随机段长度 ≥ 16。

### Step 3: 存量清理脚本

新建 `server/tools/purge_cert_files.js`，行为：

- 读取当前库（`require('../src/store')`），收集所有 `farmers`/`farmerMaterials`/`farmerSelf` 里**仍存在**的 `materials[].url` 作为白名单。
- 扫描 `server/data/uploads/` 下所有以 `farmer-cert-` 开头的文件（OSS 模式下列出 `oss.list('farmer-cert')`，若 `oss.js` 没有 list 能力，则只处理本地并打印 `SKIP: oss list not implemented`）。
- 不在白名单里的文件 = 孤儿（审核已删记录但文件还在）→ 默认只打印 `WOULD DELETE <name>`，`--apply` 才真删。
- 双驱动都要能跑：用 `store.readScope` 或 `store.load()`，与 `server/tools/fix_merchant_state.js` 的写法保持一致。
- 输出结尾打印 `scanned=<n> orphan=<n> deleted=<n>`。

**Verify**: `cd server && node tools/purge_cert_files.js` → 打印 `scanned=... orphan=... deleted=0`（dry-run 不删）。

### Step 4: 写"审核通过后文件真的不在了"的测试

新建 `server/tools/smoke_cert_material_purge.js`，结构照 `server/tools/smoke_farmer_onboard.js`（它已经解决了"起服务 + 演示登录 + 提交入驻材料 + 运营审核"的全流程）：

1. 提交一户入驻，带 3 类材料（`id_card_front` / `id_card_back` / `disability_card`），每类先调 `POST /api/mp/upload/image` 拿真实 URL。
2. 运营审核通过。
3. 断言：`GET /api/mp/merchant/context` 或运营端 `farmer/detail` 返回的 materials 里这三类**已不存在**；且 `fs.existsSync(<本地路径>) === false`（从 URL 反推相对路径）。
4. 断言：保留类材料（如 `food_license`）的 URL 文件**仍然存在**。
5. 断言：新上传的文件名随机段长度 ≥ 16。

**Verify**: `cd server && node tools/smoke_cert_material_purge.js` → 全部 PASS。

### Step 5: 全量门禁

**Verify**: `bash run_regression.sh; echo "exit=$?"` → `exit=0`。

## Test plan

- 新增 `smoke_cert_material_purge.js`（上面 5 条断言），结构照 `smoke_farmer_onboard.js`。
- `smoke_farmer_onboard.js` 的既有断言不应变化（它只看 materials 记录，不看文件）。
- 文件名长度断言防止以后有人把随机段改回去。

## Done criteria

- [ ] `grep -n "removeByUrl" server/src/routes/admin/_shared.js server/src/sweep.js` 共 3 处
- [ ] `cd server && node tools/purge_cert_files.js` 可运行且默认不删
- [ ] `cd server && node tools/smoke_cert_material_purge.js` 全部 PASS
- [ ] `bash run_regression.sh` exit 0
- [ ] `git status` 只含 in-scope 文件
- [ ] `plans/README.md` 状态行更新

## STOP conditions

- `upload.saveImage` 会对 32 位 hex 做长度截断，导致文件名仍可枚举。
- `oss.js` 没有 list 能力且需要在生产上清理 OSS 存量（此时先只做本地清理，把 OSS 清理写成 `--oss-prefix` 的手工步骤报回来，不要自己发明 API）。
- 审核通过流程里存在**另一条**保留材料的路径（`grep -rn "KEEP_AFTER_APPROVE" server/src` 命中超过 4 处），说明有遗漏的删除点。

## Maintenance notes

- **为什么本次不改读取鉴权**：运营端用 `<el-image :src="url">` 直接渲染，改成签名 URL 需要同时改列表接口、详情接口、前端预览组件与缓存策略，属于 M 以上的跨端改动；而文件在审核通过后立刻删除、名字改成 128 位随机后，被匿名读到的窗口只剩"审核期间 + URL 泄露"，风险已从"合规红线"降到"残余风险"。这条已记录为后续迭代项，不假装解决。
- 以后新增任何"敏感材料"场景，必须同时定义：保留期、删除时点、删除是否含文件、文件命名熵。
- OSS 模式下 `removeByUrl` 依赖 `oss.keyOfUrl` 能正确解析 `/api/media?key=` 形式的 URL；若线上是 public 模式（`ALIYUN_OSS_PUBLIC_BASE` 直链），需确认 `keyOfUrl` 也能解析直链，否则 OSS 侧文件删不掉。
