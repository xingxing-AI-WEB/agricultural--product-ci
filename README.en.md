# Xiangshanji (乡善集) — Community E-commerce Platform for Farmers with Disabilities

> A rural-revitalization public-welfare project · increasing income for farmers with disabilities · direct farm-to-consumer supply.
> **Shopping is giving back.** We help farmers with disabilities sell their produce nationwide, and let people who share their stories earn "Love Value" (爱心值). Order revenue goes directly to the farmers.

This repository is the full engineering implementation of **Xiangshanji**, comprising a **WeChat Mini Program**, an **operations Web console**, a **merchant console**, and a **Node.js + MySQL 8 backend**.

- Production domain: `https://xsj.xingxingjob.com`
- Brand: renamed from the old name "乡助优选" on 2026-10-29. Internal technical identifiers (`xiangzhu_*`, DB name `xiangzhu_youxuan`, package names) are legacy and **do not denote a different product**.
- Single source of truth for product rules: [`docx/乡善集-项目主文档.md`](docx/乡善集-项目主文档.md).

[中文文档](README.md)

---

## 1. Components

| Component | Directory | Stack | Audience | API prefix |
| --- | --- | --- | --- | --- |
| WeChat Mini Program (consumer / farmer / promoter / merchant edition) | [`wx-app/`](wx-app/) | Native WeChat Mini Program, zero npm dependencies | Buyers, farmers with disabilities, promoters, merchants | `/api/mp/*` |
| Operations Web console | [`admin/`](admin/) | Vue 3 + Vite + TypeScript + Element Plus + Pinia + ECharts | Platform ops, review, finance | `/api/admin/*` |
| Merchant console | `admin/` (`/#/merch`) + `wx-app/pages/merchant/*` | same as above / native Mini Program | Merchants (one shop ↔ one farmer's direct-supply point) | `/api/mp/*`, `/api/admin/*` |
| Backend service | [`server/`](server/) | Plain Node.js `http` module (no framework), MySQL 8, only `mysql2` dependency | shared by all clients | all |

The backend also hosts `admin/dist`; visiting `http://127.0.0.1:8080/` opens the operations console with API and pages on the same origin.

---

## 2. Tech stack & layout

```
.
├── wx-app/     native Mini Program: story feed, orders, love value, farmer side, merchant edition, L1 distribution
├── admin/      Vue3 ops Web (/#/adm) + merchant portal (/#/merch)
├── server/     plain Node.js service + MySQL 8 (sql/schema.sql) + ops/self-test scripts
├── docs/       design specs, QA reports, go-live / ops docs
├── docx/       master PRD, requirements, delivery notes, test cases
└── plans/      iterations and regression gates
```

Each component has its own detailed README — read them before making changes:

- [server/README.md](server/README.md) — configuration, environment variables, API list, storage model, concurrency, ops
- [admin/README.md](admin/README.md) — demo accounts, feature paths, env vars, UI checks
- [wx-app/README.md](wx-app/README.md) — WeChat DevTools import, Mock/backend switch, self-test scripts

---

## 3. Quick start

Requirements: **Node.js ≥ 18**, **MySQL 8** (backend).

### 1. Start the backend

```bash
cd server
npm install                       # installs mysql2 (once)
copy .env.example .env            # Windows; use cp on Linux/macOS
# edit .env: at minimum set DB_USER / DB_PASSWORD / XZ_JWT_SECRET
node tools/setup_mysql.js         # create DB + tables + seed (idempotent; wipes & reseeds by default)
node src/app.js                   # http://127.0.0.1:8080
```

- Offline demo without MySQL: `DB_DRIVER=json node src/app.js` (single-file JSON driver).
- Upgrading an existing DB: back up first with `node tools/backup_db.js`, then run `node tools/setup_mysql.js --schema-only`.
- Once running, the backend hosts the ops console build; it can also run as pure API if `admin/dist` is absent.

### 2. Run the operations Web console

```bash
cd admin
npm install
npm run dev        # http://localhost:5173, vite proxies /api -> 127.0.0.1:8080
npm run build      # typecheck + production build into admin/dist
```

On Windows, if `npm` is blocked by execution policy, use `npm.cmd`.

### 3. Run the WeChat Mini Program

Import `wx-app/` in **WeChat DevTools** → use a test AppID or guest mode → enable "Do not check legal domains..." in local settings → compile.

- In `wx-app/config/index.js`, top-level `ENV`: `mock` (offline, no backend) / `dev` (LAN debugging) / `prod` (production `https://xsj.xingxingjob.com`, current default).
- Non-`mock` mode auto-runs `wx.login → /api/mp/auth/login` to obtain a token; configure the HTTPS request domain in the WeChat console for production.

### Demo accounts

| Account | Password | Role |
| --- | --- | --- |
| `superadmin` | `123456` | Super admin (one-step login, all permissions) |
| `merchant9` | `123456` | Merchant (Zhao's orchard direct-supply point, scoped to one shop) |

> `operator` / `auditor` are internal roles used only for authorization regression tests. **Change default passwords before production** — the server refuses to start on weak credentials.

---

## 4. Core business features

- **Story-first shopping**: the homepage is a vertical farmer-story video feed; "watch story → visit her shop → buy now → WeChat Pay → receive → after-sale". Prototype v2 removed the cart, category, search and shop-list entries — orders are single-item direct purchase only.
- **Orders & fulfillment**: status machine `0 unpaid / 1 to ship / 2 to receive / 3 done / 4 cancelled / 5 after-sale / 6 refunded`; unpaid orders auto-cancel in 15 minutes and release stock; nationwide express only (self-pickup retired); default free shipping over **¥49**, with remote-area surcharge (Xinjiang/Tibet/Inner Mongolia/Qinghai/Ningxia/Hainan) that does not qualify for free shipping; freight templates configurable in ops.
- **Farmer side**: certification application & status, read-only income bills (T+1 manual settlement, no self-withdrawal), material-access logs; ID/disability images deleted within 24h after approval with an audit trail.
- **Love Value**: signature mechanism. Current model converts commission into love value at **1 CNY = 10 points**; exits are "cash exchange / charity donation / order deduction". Public-welfare hours are granted automatically on order confirmation and reclaimed on refund. **Red line: no fund pool.** See [`docs/specs/爱心值体系重构-资产分层与风控闭环-v1.md`](docs/specs/爱心值体系重构-资产分层与风控闭环-v1.md).
- **Settlement & split**: three-level nearest-effective config (global/category/item), deal-time snapshot (one snapshot per order), three-way split (supplier / platform / promoter), T+1 settlement, commission unfrozen T+7; reconciliation, fund ledgers, debt deduction. **Funds first enter the platform merchant account then manual payout — secondary-clearing compliance requires legal review.**
- **Distribution (L1)**: invite-code binding, commission frozen 7 days then converted to love value (no cash payout); C-side copy avoids words like "commission / rebate / agent / upline / downline / team / level / withdraw".
- **Content ops**: short-video batch upload/bind/transcode/publish, video-boost orders (exposure slots), shooting tasks, charity projects, banners/content first-level review (submitter cannot self-review).

---

## 5. Compliance & security

- All money is transmitted and computed as **integer cents** — no floating-point errors.
- Farmer ID / disability card numbers are stored only in DB, never returned to C-side; masked in all lists/details; viewing materials always writes an append-only audit log.
- Ops login is "account + password" one-step (**MFA removed 2026-11-17**); passwords hashed with scrypt; 5 failed logins lock the account for 15 minutes.
- JWT HS256 self-signed; production must set a sufficiently long `XZ_JWT_SECRET`.
- Go-live hard gates: real WeChat Pay, HTTPS + filed domain, production MySQL, demo data cleanup, weak-credential/secret fixes, food/fresh produce licenses, secondary-clearing legal review. See [`docs/go-live-checklist-v1.md`](docs/go-live-checklist-v1.md).

---

## 6. Self-test & ops

```bash
# backend (under server/)
node tools/smoke_api.js          # MP chain self-test
node tools/smoke_admin.js        # ops API contract self-test
node tools/smoke_mysql.js        # MySQL storage & concurrency self-test
node tools/backup_db.js          # DB backup (keeps last 14)

# Mini Program (under wx-app/)
python tools/verify.py           # static checks
node tools/smoke_mock.js         # mock full-chain test
node tools/e2e_backend.js        # real backend contract (needs server running)
python tools/render_preview.py   # browser HTML preview
```

Production uses bare metal + PM2 + nginx + MySQL with staged rollout; record at [`docs/发布-20261214-灰度方案.md`](docs/发布-20261214-灰度方案.md). Ops manual: [`docs/运维手册.md`](docs/运维手册.md).

---

## 7. Avoiding misreading

The **code/config** is authoritative when older docs disagree:

- Free-shipping threshold is **¥49 (4900 cents)**, not ¥99 (`server/src/config.js`, `wx-app/config/index.js`).
- Table count: refer to [`server/sql/schema.sql`](server/sql/schema.sql); old "38/43 tables" figures are stale.
- Mini Program page count: refer to `wx-app/app.json`; old README "24/32 pages" figures are inaccurate.
- `XZ_DEMO_AUTO_SHIP` / `XZ_DEMO_AUTO_CERT` default to off; do not enable demo auto-ship/auto-approve in production.
- Internal `xiangzhu_*` identifiers are historical naming; the product name is "乡善集".

---

## 8. Documentation index

- Product/requirements: [master doc](docx/乡善集-项目主文档.md), [requirements v0.1](docx/残疾人农副产品销售小程序需求文档-v0.1.md), [community e-commerce transformation](docx/乡善集-社区电商转型产品修改文档.md)
- Design specs: [docs/specs/](docs/specs/), [architecture review](docs/架构评审报告-2026-11-24.md)
- Go-live/ops: [go-live checklist](docs/go-live-checklist-v1.md), [ops manual](docs/运维手册.md), [production init SOP](docs/乡善集-生产环境初始化与数据清理SOP-v1.md)
- QA: [docs/qa/](docs/qa/), [pre-launch audit](docs/上线前审计报告-2026-11-20.md)

## 9. Contributing & license

Fork → create a `Feat_xxx` branch → commit → PR. See [.github/workflows/ci.yml](.github/workflows/ci.yml).
License: [LICENSE](LICENSE).
