#!/usr/bin/env bash
set -u

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
export NODE_ENV=test
# Hermetic：门禁不依赖本机 .env 的 OSS/CDN 配置；否则签名 URL 会让本地文件断言随机红。
export ALIYUN_OSS_BUCKET=''
export ALIYUN_OSS_ACCESS_KEY_ID=''
export ALIYUN_OSS_ACCESS_KEY_SECRET=''
export ALIYUN_OSS_PUBLIC_BASE=''
export XZ_PUBLIC_BASE_URL=''
# 微信登录也走确定性的测试 openid，避免本机 .env 的真实 WX 凭据让门禁请求微信接口。
export WX_APPID=''
export WX_SECRET=''
export XZ_FORCE_MP_DEMO_LOGIN=1
# Windows 下 esbuild 删除临时目录会受 ACL 影响；把门禁临时目录固定到仓库内。
TMPROOT="$ROOT/.scratch/regression-tmp"
mkdir -p "$TMPROOT"
if command -v cygpath >/dev/null 2>&1; then
  export TEMP="$(cygpath -w "$TMPROOT")" TMP="$(cygpath -w "$TMPROOT")"
fi
# 门禁必须是确定性的：server/.env 一旦配了 XZ_PAY_MODE=wechat，config.js 会优先取它，
# 于是 mock 用例真去打微信退款接口（404 订单不存在）、演示下单被真实支付拦截，
# 门禁红得莫名其妙。这里强制 mock，真实支付链路由 production_preflight 与线上验证负责。
export XZ_PAY_MODE=mock
# 同理锁死存储驱动：JSON 段必须真的跑 JSON。
# 不锁的话，run_test() 的子进程会读 server/.env 的 DB_DRIVER —— 谁把 .env 改成 mysql，
# 整段 JSON 就会静默去打本地 MySQL（连不上就一片 ECONNREFUSED，连得上就用真库跑假断言），
# 而矩阵照样每行 PASS。这是假绿的复入口，2026-11-24 已实测复现。
# MySQL 全量段不受影响：run_test_mysql() 用命令前缀 DB_DRIVER=mysql 覆盖，前缀优先于 export。
export DB_DRIVER=json
# 兜底隔离数据目录：任何忘了自己设 XZ_DATA_DIR 的冒烟脚本都不会读写到 server/data
# （12:47 那次事故就是某脚本在默认库上提交了空快照，把本地数据清空了）。
# 自己设了 XZ_DATA_DIR 的脚本不受影响（它们会覆盖这个值）。
export XZ_DATA_DIR="${TMPDIR:-/tmp}/xz-regression-$$"
mkdir -p "$XZ_DATA_DIR"
# Legacy checkout fixtures share the seeded merchant account with the buyer.
# The dedicated own-purchase test explicitly removes this test-only bypass.
export XZ_TEST_BYPASS_OWN_SHOP_GUARD=true
# openid 认领（P1-4，2026-11-25）：出厂默认关闭，只认显式 true。
# 但几十个历史脚本都假设「首次登录拿到种子 userId=1」（订单/地址/爱心值都挂在它上面），
# 不打开就是整片「订单不存在 / 请先添加收货地址」。门禁显式打开即可 ——
# 生产语义不受影响：app.js 启动自检对 production 下该开关是 fatal，
# 且认领目标必须是 seed 里显式标记 claimable 的那个用户。
export XZ_ALLOW_OPENID_CLAIM=true
# 注意：**不要**在这里设 XZ_SWEEP_DISABLED=true。
# 曾试过全局关掉 sweep 定时器（想消除资金告警噪声），结果 smoke_api 的
# 「待付款超时自动取消」直接红——超时取消就是 sweep 定时器干的（0 !== 4）。
# 这个开关只留给「起验收服务时不希望运营端出现历史告警」的场景，由人按需设：
#   XZ_SWEEP_DISABLED=true PORT=8080 node src/app.js

mkdir -p server/logs
LOG="server/logs/regression_$(date +%Y%m%d_%H%M%S).log"
FAILED=0

# ---------------------------------------------------------------- 运行模式
# 默认（不带参数）：JSON 驱动全量 + 现有 MySQL 专项段，行为与历史一致。
# bash run_regression.sh --mysql：在上面基础上追加「MySQL 全量段」——
#   29 个已适配脚本在 MySQL 驱动下逐个重跑。线上跑的是 MySQL，
#   只在 JSON 下绿过的门禁等于没验证生产路径。
MYSQL_FULL=0
for arg in "$@"; do
  case "$arg" in
    --mysql) MYSQL_FULL=1 ;;
  esac
done

# 库分配（会被 reset，名字必须含 _smoke，smoke_database_guard 会强制校验）
#   xiangzhu_youxuan_smoke3        主业务段：钱 / 订单 / 履约 / 结算 / 内容 / 安全
#   xiangzhu_youxuan_review_smoke  评价准入专项
#   xiangzhu_license_smoke         店铺证照专项
MYSQL_DB="${DB_NAME:-xiangzhu_youxuan_smoke3}"
MYSQL_SKIP_ALLOW="$ROOT/server/tools/mysql_skip_allowlist.txt"
MYSQL_MATRIX="server/logs/mysql_matrix_$(date +%Y%m%d_%H%M%S).md"

# 「脚本 × 驱动」矩阵：跑完可以直接贴进上线评审，不用再翻日志数断言
matrix_row() {
  local name="$1" driver="$2" verdict="$3" asserts="$4" skips="$5" dur="$6"
  printf '| %s | %s | %s | %s | %s | %ss |\n' "$name" "$driver" "$verdict" "$asserts" "$skips" "$dur" >> "$MYSQL_MATRIX"
}

# 从输出里抠出断言数：各脚本文案不统一（共 N 项 / N 项断言通过 / 通过：N 项）
parse_asserts() {
  printf '%s\n' "$1" | grep -oE '共 [0-9]+ 项|通过 [0-9]+ 项|[0-9]+ 项断言|通过：[0-9]+ 项|[0-9]+ 项$' \
    | grep -oE '[0-9]+' | tail -1
}

mysql_skip_budget() {
  [ -f "$MYSQL_SKIP_ALLOW" ] || { echo 0; return; }
  awk -v s="$1" '$1 == s { print $2; found = 1 } END { if (!found) print 0 }' "$MYSQL_SKIP_ALLOW"
}

run_test() {
  local name="$1"
  local dir="$2"
  local script="$3"
  echo "" | tee -a "$LOG"
  echo ">>> [START] $name :: $(date +%H:%M:%S)" | tee -a "$LOG"
  local out started dur
  started=$(date +%s)
  out=$(
    cd "$ROOT/$dir"
    # 双重保险：顶部 export 管住本脚本派生的进程，这里的前缀管住「本函数被别处 source 复用」的情况。
    # SMOKE_DRIVER=json 让 _smoke_harness.applyDriver() 也走 JSON 分支，两层都钉死。
    DB_DRIVER=json SMOKE_DRIVER=json timeout 240 node "$script" 2>&1
  )
  local rc=$?
  dur=$(( $(date +%s) - started ))
  echo "$out" | tee -a "$LOG"
  if [ "$rc" -eq 0 ]; then
    echo "[PASS] $name" | tee -a "$LOG"
    matrix_row "$name" json PASS "$(parse_asserts "$out")" "$(printf '%s\n' "$out" | grep -c '^  \[SKIP\]')" "$dur"
  else
    echo "[FAIL] $name (exit=$rc)" | tee -a "$LOG"
    matrix_row "$name" json "FAIL(exit=$rc)" "-" "-" "$dur"
    FAILED=1
  fi
}

# MySQL 驱动跑一个脚本。与 run_test 的差别只有三点：
#   1) 强制 DB_DRIVER=mysql（脚本自己的 SMOKE_DRIVER 开关再切一次，双保险）
#   2) 段内串行 —— 每个脚本都会 reset 库，并行会互相清数据
#   3) SKIP 哨兵：`  [SKIP]` 行数超过 mysql_skip_allowlist.txt 登记条数即判失败
run_test_mysql() {
  local name="$1"
  local dir="$2"
  local script="$3"
  local port="${4:-}"
  local base out rc skip budget started dur verdict asserts
  base=$(basename "$script")
  echo "" | tee -a "$LOG"
  echo ">>> [START] $name (mysql) :: $(date +%H:%M:%S)" | tee -a "$LOG"
  started=$(date +%s)
  if [ -n "$port" ]; then
    out=$(
      cd "$ROOT/$dir"
      DB_DRIVER=mysql SMOKE_DRIVER=mysql DB_NAME="$MYSQL_DB" SMOKE_PORT="$port" \
        timeout 300 node "$script" 2>&1
    )
  else
    out=$(
      cd "$ROOT/$dir"
      DB_DRIVER=mysql SMOKE_DRIVER=mysql DB_NAME="$MYSQL_DB" \
        timeout 300 node "$script" 2>&1
    )
  fi
  rc=$?
  dur=$(( $(date +%s) - started ))
  echo "$out" | tee -a "$LOG"
  skip=$(printf '%s\n' "$out" | grep -c '^  \[SKIP\]')
  budget=$(mysql_skip_budget "$base")
  asserts=$(parse_asserts "$out")
  if [ "$rc" -ne 0 ]; then
    verdict="FAIL(exit=$rc)"
  elif [ "$skip" -gt "$budget" ]; then
    # 跳过的断言不许悄悄变多：新增 [SKIP] 必须回 mysql_skip_allowlist.txt 登记理由
    verdict="FAIL(skip $skip > allow $budget)"
  else
    verdict=PASS
  fi
  if [ "$verdict" = PASS ]; then
    echo "[PASS] $name (mysql, skip=$skip/$budget)" | tee -a "$LOG"
  else
    echo "[FAIL] $name (mysql, $verdict)" | tee -a "$LOG"
    FAILED=1
  fi
  matrix_row "$name" mysql "$verdict" "${asserts:--}" "$skip" "$dur"
}

echo "=== REGRESSION START $(date) ===" | tee "$LOG"
mkdir -p "$(dirname "$MYSQL_MATRIX")"
{
  echo "# 回归矩阵（脚本 × 驱动）"
  echo ""
  echo "- 时间：$(date '+%Y-%m-%d %H:%M:%S')"
  echo "- 模式：$([ "$MYSQL_FULL" -eq 1 ] && echo 'JSON 全量 + MySQL 全量' || echo 'JSON 全量 + MySQL 专项')"
  echo "- MySQL 库：$MYSQL_DB"
  echo ""
  echo '| 用例 | 驱动 | 结果 | 断言数 | SKIP | 耗时 |'
  echo '|---|---|---|---|---|---|'
} > "$MYSQL_MATRIX"

run_test "wx mock" wx-app tools/smoke_mock.js
run_test "wx money format" wx-app tools/smoke_money.js
run_test "wx merchant interactions" wx-app tools/smoke_merchant_interactions.js
run_test "wx stall fallback" wx-app tools/smoke_stall_fallback.js
run_test "wx story video control" wx-app tools/smoke_farmer_story_video.js
run_test "wx story entry video" wx-app tools/smoke_story_entry_video.js
run_test "wx layout dedup" wx-app tools/smoke_layout_dedup.js
run_test "wx launch visibility" wx-app tools/check_launch_visibility.js
run_test "wx contract e2e" wx-app tools/e2e_backend.js
run_test "error code policy" server tools/smoke_error_code_policy.js
run_test "backup export esc" server tools/smoke_backup_export.js
run_test "schema roundtrip" server tools/audit_roundtrip.js
run_test "prod guards" server tools/check_prod_guards.js
run_test "server api" server tools/smoke_api.js
run_test "server admin" server tools/smoke_admin.js
run_test "notification idempotency" server tools/smoke_notify.js
run_test "account security" server tools/smoke_account_security.js
run_test "security" server tools/smoke_security.js
run_test "openid claim" server tools/smoke_openid_claim.js
run_test "farmer onboarding" server tools/smoke_farmer_onboard.js
run_test "merchant onboarding" server tools/smoke_merchant_onboard.js
run_test "merchant scope" server tools/smoke_merchant_scope.js
run_test "merchant name sync" server tools/smoke_merchant_name_sync.js
run_test "shop license gate" server tools/smoke_shop_license.js
run_test "batch1 regressions" server tools/smoke_batch1.js
run_test "tester issue regressions" server tools/smoke_tester_issues.js
run_test "merchant app" server tools/smoke_merchant_app.js
# 商家代管（plans/009）：D1「只能发货」的验收核心，17 条越权/放行用例
run_test "merchant delegate" server tools/smoke_merchant_delegate.js
run_test "dashboard stats" server tools/smoke_dashboard_stats.js
run_test "own purchase guard" server tools/smoke_own_purchase_guard.js
run_test "fulfillment" server tools/smoke_fulfill.js
run_test "payment refund" server tools/smoke_payment_refund.js
run_test "settlement engine" server tools/smoke_settlement_engine.js
run_test "settlement config" server tools/smoke_settlement_config.js
run_test "settlement snapshot" server tools/smoke_settlement_snapshot.js
run_test "commission split" server tools/smoke_commission_split.js
run_test "love value" server tools/smoke_love_value.js
# 爱心值有效期（L8）：配置定格 / FIFO 批次 / 到期扣减幂等 / 临期提醒
run_test "love expire" server tools/smoke_love_expire.js
# 公益透明化（L4）：受益农户公示 + 自捐拦截接通；捐赠协议签署留档与权限
run_test "love donation agreement" server tools/smoke_love_donation_agreement.js
run_test "love exchange" server tools/smoke_love_exchange.js
run_test "content" server tools/smoke_content.js
# 2026-12-04 补：P0/P1/P2 三批爱心值改造的核心回归，此前既没进门禁也没登记豁免，
# gate_coverage.js 长期报 MISSING。它们覆盖自捐拦截 40312、三桶混合扣减、
# 关联身份 L5 聚类、回捐闭环、风控大盘接口 —— 全是资金安全面，必须进门禁。
run_test "love guard" server tools/smoke_love_guard.js
run_test "love admin" server tools/smoke_love_admin.js
run_test "love p2" server tools/smoke_love_p2.js
run_test "logistics" server tools/smoke_logistics.js
# 发货时效 / 超时提醒判定（F1/F6）：锁住「平台设置 → shipSla → 所有消费方」单一口径，
# 防止有人把超时判定改回 24h 硬编码。
run_test "ship sla" server tools/smoke_ship_sla.js
# 运行时日志脱敏（S0-3）：手机号/身份证/银行卡/姓名不得以明文落 logs/。
run_test "logger redaction" server tools/smoke_logger_redaction.js
# 售后规则（F2）：原因编码目录 / 举证要求 / 坏果包赔窗口，纯函数口径。
run_test "after sale" server tools/smoke_after_sale.js
# 备份脱敏（S0-3）：按表+列掩码，身份证/手机/姓名/地址/openid/口令不得明文进备份。
run_test "backup redact" server tools/smoke_backup_redact.js
# 内容数据看板（S3/C3）：完播/停留/进店/下单归因 + 视频加热 ROI 口径。
run_test "content stats" server tools/smoke_content_stats.js
run_test "regional freight" server tools/smoke_freight_regions.js
run_test "love projects" server tools/smoke_love_projects.js
run_test "love deduction" server tools/smoke_love_deduction.js
run_test "medals" server tools/smoke_medal.js
run_test "story videos" server tools/smoke_story_videos.js
# 首页故事流 ⇄ 农户故事页 视频一致性（入口 storyVideoId 锁定）
run_test "story consistency (json)" server tools/smoke_story_consistency.js
# 评价准入（确认收货后即可评价）—— 显式锁 DB_DRIVER=json，不碰开发库/生产库
run_test "review unlock (json)" server tools/smoke_review_unlock.js
run_test "product store v2" server tools/smoke_product_store_v2.js
run_test "bootstrap data" server tools/smoke_bootstrap_real_data.js
# ---------------------------------------------------------------------------
# 上线前审计补入（2026-11-20）：这 16 个脚本此前没进门禁，其中超卖、资金对账、
# 发货同步、实时结算正是「出事最疼」的几块。未纳入的脚本见 server/tools/gate_allowlist.txt。
# ---------------------------------------------------------------------------
run_test "oversell" server tools/smoke_oversell.js
run_test "fund audit" server tools/smoke_fund_audit.js
run_test "wechat shipping" server tools/smoke_wechat_shipping.js
run_test "settlement realtime" server tools/smoke_settlement_realtime.js
run_test "oss" server tools/smoke_oss.js
run_test "donate" server tools/smoke_donate.js
run_test "shop setup gate" server tools/smoke_shop_setup_gate.js
run_test "store name" server tools/smoke_store_name.js
run_test "admin fixes" server tools/smoke_admin_fixes.js
run_test "audit redaction" server tools/smoke_audit_redaction.js
run_test "consistency" server tools/smoke_consistency.js
run_test "database guard" server tools/smoke_database_guard.js
run_test "duration config" server tools/smoke_duration.js
run_test "message" server tools/smoke_message.js
run_test "mp settlement params" server tools/smoke_mp_settlement_params.js
run_test "recent views" server tools/smoke_recent_views.js
run_test "order commit compensation" server tools/smoke_order_commit_compensation.js
run_test "health exposure" server tools/smoke_health_exposure.js
run_test "txn hooks" server tools/smoke_txn_hooks.js
# 静态自检：相对 require 写错层级只能在跑到那一行时炸，冷分支里等于埋雷。
run_test "require paths" server tools/smoke_require_paths.js
run_test "notify dedup" server tools/smoke_notify_dedup.js
run_test "cert material purge" server tools/smoke_cert_material_purge.js
# 协议同意记录（2026-12-10）：合规留痕 —— 同意/撤回/版本升级重签/前后端版本一致性
run_test "agreement consent" server tools/smoke_agreement_consent.js

echo "" | tee -a "$LOG"

# ---------------------------------------------------------------- MySQL 前置探活
# 连不上就在开头说清一次，不要让 20 多个脚本各报一遍 ECONNREFUSED（实测会刷 46 行 FAIL，
# 真正的根因只有一行「连的是 3306，实例其实在 3307」）。
# 连接参数优先级：调用方 env > server/.env。本地独立实例这样跑：
#   DB_PORT=3307 DB_USER=root bash run_regression.sh --mysql   # 密码仍由环境变量提供，3307 实例为空串
MYSQL_READY=1
probe_out=$(cd "$ROOT/server" && node -e "
  const cfg = require('./src/config').mysql;
  require('mysql2/promise').createConnection({
    host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password,
  }).then(function (c) { return c.end(); })
    .then(function () { process.exit(0); })
    .catch(function (e) {
      console.error('[MYSQL] 连不上 ' + cfg.host + ':' + cfg.port + '（' + (e.code || e.message) + '）');
      process.exit(1);
    });
" 2>&1)
probe_rc=$?
if [ "$probe_rc" -ne 0 ]; then
  echo "$probe_out" | tee -a "$LOG"
  echo "[FAIL] MySQL 前置检查：数据库连不上，MySQL 段整体跳过（不是每个用例都坏了）" | tee -a "$LOG"
  echo "        显式传参数可复现：DB_PORT=3307 DB_USER=root bash run_regression.sh --mysql" | tee -a "$LOG"
  FAILED=1
  MYSQL_READY=0
fi

if [ "$MYSQL_READY" -eq 1 ]; then
echo ">>> [START] MySQL schema (DB_NAME=${DB_NAME:-xiangzhu_youxuan_smoke3})" | tee -a "$LOG"
(
  cd "$ROOT/server"
  DB_NAME="${DB_NAME:-xiangzhu_youxuan_smoke3}" timeout 240 node tools/setup_mysql.js --schema-only 2>&1
) | tee -a "$LOG"
SCHEMA_RC=${PIPESTATUS[0]}
if [ "$SCHEMA_RC" -eq 0 ]; then
  echo "[PASS] MySQL schema" | tee -a "$LOG"
else
  echo "[FAIL] MySQL schema (exit=$SCHEMA_RC)" | tee -a "$LOG"
  FAILED=1
fi

echo ">>> [START] MySQL smoke (DB_NAME=${DB_NAME:-xiangzhu_youxuan_smoke3})" | tee -a "$LOG"
(
  cd "$ROOT/server"
  DB_NAME="${DB_NAME:-xiangzhu_youxuan_smoke3}" timeout 240 node tools/smoke_mysql.js 2>&1
) | tee -a "$LOG"
MYSQL_RC=${PIPESTATUS[0]}
if [ "$MYSQL_RC" -eq 0 ]; then
  echo "[PASS] MySQL smoke" | tee -a "$LOG"
else
  echo "[FAIL] MySQL smoke (exit=$MYSQL_RC)" | tee -a "$LOG"
  FAILED=1
fi

# 快照分级 + 并发幂等：只有真 InnoDB 才能撞出并发同 eventId
echo ">>> [START] MySQL snapshot tier (DB_NAME=${DB_NAME:-xiangzhu_youxuan_smoke3})" | tee -a "$LOG"
(
  cd "$ROOT/server"
  DB_NAME="${DB_NAME:-xiangzhu_youxuan_smoke3}" SMOKE_DRIVER=mysql \
    timeout 240 node tools/smoke_snapshot_tier_mysql.js 2>&1
) | tee -a "$LOG"
TIER_RC=${PIPESTATUS[0]}
if [ "$TIER_RC" -eq 0 ]; then
  echo "[PASS] MySQL snapshot tier" | tee -a "$LOG"
else
  echo "[FAIL] MySQL snapshot tier (exit=$TIER_RC)" | tee -a "$LOG"
  FAILED=1
fi

# 状态流水窗口化（M3）：窗口只在 mysqlStore 生效，JSON 下测窗口是恒真假绿
echo ">>> [START] MySQL snapshot window (DB_NAME=${DB_NAME:-xiangzhu_youxuan_smoke3})" | tee -a "$LOG"
(
  cd "$ROOT/server"
  DB_NAME="${DB_NAME:-xiangzhu_youxuan_smoke3}" SMOKE_DRIVER=mysql \
    timeout 240 node tools/smoke_snapshot_window_mysql.js 2>&1
) | tee -a "$LOG"
WINDOW_RC=${PIPESTATUS[0]}
if [ "$WINDOW_RC" -eq 0 ]; then
  echo "[PASS] MySQL snapshot window" | tee -a "$LOG"
else
  echo "[FAIL] MySQL snapshot window (exit=$WINDOW_RC)" | tee -a "$LOG"
  FAILED=1
fi

# 台账聚合对拍（M4）：SQL 版与内存版必须逐字段相等，这是资金口径的唯一防线
echo ">>> [START] MySQL ledger metrics parity (DB_NAME=${DB_NAME:-xiangzhu_youxuan_smoke3})" | tee -a "$LOG"
(
  cd "$ROOT/server"
  DB_NAME="${DB_NAME:-xiangzhu_youxuan_smoke3}" SMOKE_DRIVER=mysql \
    timeout 240 node tools/smoke_ledger_metrics.js 2>&1
) | tee -a "$LOG"
LEDGER_RC=${PIPESTATUS[0]}
if [ "$LEDGER_RC" -eq 0 ]; then
  echo "[PASS] MySQL ledger metrics" | tee -a "$LOG"
else
  echo "[FAIL] MySQL ledger metrics (exit=$LEDGER_RC)" | tee -a "$LOG"
  FAILED=1
fi

# 归档能力（M5）：含 DDL 与搬数，是唯一「回滚需要回灌数据」的阶段
echo ">>> [START] MySQL archive (DB_NAME=${DB_NAME:-xiangzhu_youxuan_smoke3})" | tee -a "$LOG"
(
  cd "$ROOT/server"
  DB_NAME="${DB_NAME:-xiangzhu_youxuan_smoke3}" SMOKE_DRIVER=mysql \
    timeout 300 node tools/smoke_archive_mysql.js 2>&1
) | tee -a "$LOG"
ARCHIVE_RC=${PIPESTATUS[0]}
if [ "$ARCHIVE_RC" -eq 0 ]; then
  echo "[PASS] MySQL archive" | tee -a "$LOG"
else
  echo "[FAIL] MySQL archive (exit=$ARCHIVE_RC)" | tee -a "$LOG"
  FAILED=1
fi

# 库存补偿必须在 MySQL 下验证才算数：JSON 驱动靠进程内串行锁，天然不会暴露
# 「事务回滚了但库存没还」这类问题。本用例会 reset 库，放在 smoke_mysql 之后跑。
echo ">>> [START] MySQL stock compensation (DB_NAME=${DB_NAME:-xiangzhu_youxuan_smoke3})" | tee -a "$LOG"
(
  cd "$ROOT/server"
  DB_NAME="${DB_NAME:-xiangzhu_youxuan_smoke3}" SMOKE_DRIVER=mysql \
    timeout 240 node tools/smoke_order_commit_compensation.js 2>&1
) | tee -a "$LOG"
COMP_RC=${PIPESTATUS[0]}
if [ "$COMP_RC" -eq 0 ]; then
  echo "[PASS] MySQL stock compensation" | tee -a "$LOG"
else
  echo "[FAIL] MySQL stock compensation (exit=$COMP_RC)" | tee -a "$LOG"
  FAILED=1
fi

# 评价准入的 MySQL 验收会 reset 库，用独立库隔离，避免毁掉上面 smoke3 里的数据
# 库名必须含 _smoke：smoke_database_guard 会拒绝任何非 _smoke 库（reset 保护）
REVIEW_DB="${REVIEW_DB:-xiangzhu_youxuan_review_smoke}"
echo ">>> [START] MySQL review unlock schema (DB_NAME=$REVIEW_DB)" | tee -a "$LOG"
(
  cd "$ROOT/server"
  DB_NAME="$REVIEW_DB" timeout 240 node tools/setup_mysql.js --schema-only 2>&1
) | tee -a "$LOG"
REVIEW_SCHEMA_RC=${PIPESTATUS[0]}
[ "$REVIEW_SCHEMA_RC" -eq 0 ] || FAILED=1

echo ">>> [START] MySQL review unlock (DB_NAME=$REVIEW_DB)" | tee -a "$LOG"
(
  cd "$ROOT/server"
  DB_NAME="$REVIEW_DB" SMOKE_DRIVER=mysql \
    timeout 240 node tools/smoke_review_unlock.js 2>&1
) | tee -a "$LOG"
REVIEW_MYSQL_RC=${PIPESTATUS[0]}
if [ "$REVIEW_MYSQL_RC" -eq 0 ]; then
  echo "[PASS] MySQL review unlock" | tee -a "$LOG"
else
  echo "[FAIL] MySQL review unlock (exit=$REVIEW_MYSQL_RC)" | tee -a "$LOG"
  FAILED=1
fi

echo ">>> [START] MySQL story consistency (DB_NAME=$REVIEW_DB)" | tee -a "$LOG"
(
  cd "$ROOT/server"
  DB_NAME="$REVIEW_DB" SMOKE_DRIVER=mysql SMOKE_PORT=8794 \
    timeout 240 node tools/smoke_story_consistency.js 2>&1
) | tee -a "$LOG"
STORY_MYSQL_RC=${PIPESTATUS[0]}
if [ "$STORY_MYSQL_RC" -eq 0 ]; then
  echo "[PASS] MySQL story consistency" | tee -a "$LOG"
else
  echo "[FAIL] MySQL story consistency (exit=$STORY_MYSQL_RC)" | tee -a "$LOG"
  FAILED=1
fi

echo "" | tee -a "$LOG"
# 店铺证照：独立库，避免与 review 用例互相污染（本套件会写数据）
LICENSE_DB="${LICENSE_DB:-xiangzhu_license_smoke}"
echo ">>> [START] MySQL shop license schema (DB_NAME=$LICENSE_DB)" | tee -a "$LOG"
(
  cd "$ROOT/server"
  # 必须显式带 DB_DRIVER=mysql：首次建库时若依赖默认值，reset() 会静默写不进种子
  # （2026-11-20 实测踩到，setup_mysql 已加自检兜底）
  DB_DRIVER=mysql DB_NAME="$LICENSE_DB" timeout 240 node tools/setup_mysql.js --reset --force 2>&1
) | tee -a "$LOG"
LICENSE_SETUP_RC=${PIPESTATUS[0]}
if [ "$LICENSE_SETUP_RC" -eq 0 ]; then
  echo "[PASS] MySQL shop license schema" | tee -a "$LOG"
else
  echo "[FAIL] MySQL shop license schema (exit=$LICENSE_SETUP_RC)" | tee -a "$LOG"
  FAILED=1
fi

echo ">>> [START] MySQL shop license (DB_NAME=$LICENSE_DB)" | tee -a "$LOG"
(
  cd "$ROOT/server"
  SMOKE_DRIVER=mysql DB_NAME="$LICENSE_DB" SMOKE_PORT=8796 \
    timeout 240 node tools/smoke_shop_license.js 2>&1
) | tee -a "$LOG"
LICENSE_MYSQL_RC=${PIPESTATUS[0]}
if [ "$LICENSE_MYSQL_RC" -eq 0 ]; then
  echo "[PASS] MySQL shop license" | tee -a "$LOG"
else
  echo "[FAIL] MySQL shop license (exit=$LICENSE_MYSQL_RC)" | tee -a "$LOG"
  FAILED=1
fi
fi  # MYSQL_READY：连不上库时，以上 MySQL 专项段整体跳过

# ---------------------------------------------------------------- MySQL 全量段
# 为什么值得单开一段：以上都是「专项」，总共只覆盖 5 个脚本；而 run_test 里
# 55 条全跑在 JSON 驱动上，线上跑的却是 MySQL（config.js 默认 mysql）。
# 这一段把已适配的 29 个脚本在 MySQL 下重跑一遍，实测总耗时约 90 秒。
if [ "$MYSQL_FULL" -eq 1 ] && [ "$MYSQL_READY" -eq 1 ]; then
  echo "" | tee -a "$LOG"
  echo ">>> [START] MySQL full sweep (DB_NAME=$MYSQL_DB)" | tee -a "$LOG"

  # 钱路径：事务回滚、行锁、唯一约束的差异只在这里暴露
  run_test_mysql "payment refund" server tools/smoke_payment_refund.js
  # 判重必须在真事务下验证：JSON 驱动是「钩子全成功才落盘」的内存等价实现，
  # 主键唯一约束、行锁、InnoDB 回滚都只是模拟。漏了这一段 = 只在新库路径上验证过。
  run_test_mysql "notify dedup" server tools/smoke_notify_dedup.js
  run_test_mysql "fund audit" server tools/smoke_fund_audit.js
  run_test_mysql "settlement realtime" server tools/smoke_settlement_realtime.js
  run_test_mysql "own purchase guard" server tools/smoke_own_purchase_guard.js
  run_test_mysql "merchant scope" server tools/smoke_merchant_scope.js
  run_test_mysql "oversell" server tools/smoke_oversell.js
  # 入驻与店铺设置
  run_test_mysql "farmer onboard" server tools/smoke_farmer_onboard.js
  run_test_mysql "merchant onboard" server tools/smoke_merchant_onboard.js
  run_test_mysql "merchant name sync" server tools/smoke_merchant_name_sync.js
  run_test_mysql "shop setup gate" server tools/smoke_shop_setup_gate.js
  run_test_mysql "mp settlement params" server tools/smoke_mp_settlement_params.js
  # 运营端：聚合查询在 MySQL 下口径可能不同
  run_test_mysql "admin" server tools/smoke_admin.js
  run_test_mysql "merchant app" server tools/smoke_merchant_app.js
  # 代管关系落在独立表：JSON 下走文件、MySQL 下走 merchant_members，两边都必须绿
  run_test_mysql "merchant delegate" server tools/smoke_merchant_delegate.js
  run_test_mysql "dashboard stats" server tools/smoke_dashboard_stats.js
  run_test_mysql "recent views" server tools/smoke_recent_views.js
  run_test_mysql "audit redaction" server tools/smoke_audit_redaction.js
  # 内容与爱心值：JSON 数组字段 → 关系表，最易错
  run_test_mysql "content" server tools/smoke_content.js
  run_test_mysql "medal" server tools/smoke_medal.js
  run_test_mysql "donate" server tools/smoke_donate.js
  run_test_mysql "duration" server tools/smoke_duration.js
  run_test_mysql "story videos" server tools/smoke_story_videos.js
  # 安全与其余
  run_test_mysql "security" server tools/smoke_security.js
  run_test_mysql "health exposure" server tools/smoke_health_exposure.js
  run_test_mysql "cert material purge" server tools/smoke_cert_material_purge.js
  run_test_mysql "batch1 regressions" server tools/smoke_batch1.js
  run_test_mysql "tester issue regressions" server tools/smoke_tester_issues.js
  run_test_mysql "message" server tools/smoke_message.js
  run_test_mysql "store name" server tools/smoke_store_name.js
  run_test_mysql "goods l3 cleanup" server tools/smoke_goods_l3_cleanup.js
  run_test_mysql "purge legacy" server tools/smoke_purge_legacy.js

  # -------------------------------------------------- 小程序契约（Stage 4.4）
  # e2e_backend 用小程序端真实代码（config + utils/request + api/mp）打真实后端，
  # 是唯一能发现「后端字段改名了、小程序还在读老字段」的测试。
  # MySQL 的 dateStrings / BIGINT / NULL vs undefined 会让小程序端走不同分支，
  # 所以 JSON 下 40 项全绿不代表线上绿 —— 这里用独立库再跑一遍。
  WX_E2E_DB="${WX_E2E_DB:-xiangzhu_wx_e2e_smoke}"
  echo "" | tee -a "$LOG"
  echo ">>> [START] MySQL wx e2e schema (DB_NAME=$WX_E2E_DB)" | tee -a "$LOG"
  (
    cd "$ROOT/server"
    DB_DRIVER=mysql DB_NAME="$WX_E2E_DB" timeout 300 node tools/setup_mysql.js --reset --force 2>&1
  ) | tee -a "$LOG"
  WX_E2E_SCHEMA_RC=${PIPESTATUS[0]}
  if [ "$WX_E2E_SCHEMA_RC" -eq 0 ]; then
    wx_started=$(date +%s)
    wx_out=$(
      cd "$ROOT/wx-app"
      DB_DRIVER=mysql SMOKE_DRIVER=mysql DB_NAME="$WX_E2E_DB" timeout 300 node tools/e2e_backend.js 2>&1
    )
    WX_E2E_RC=$?
    wx_dur=$(( $(date +%s) - wx_started ))
    echo "$wx_out" | tee -a "$LOG"
    if [ "$WX_E2E_RC" -eq 0 ]; then
      echo "[PASS] wx contract e2e (mysql)" | tee -a "$LOG"
      matrix_row "wx contract e2e" mysql PASS "$(parse_asserts "$wx_out")" \
        "$(printf '%s\n' "$wx_out" | grep -c '^  \[SKIP\]')" "$wx_dur"
    else
      echo "[FAIL] wx contract e2e (mysql, exit=$WX_E2E_RC)" | tee -a "$LOG"
      matrix_row "wx contract e2e" mysql "FAIL(exit=$WX_E2E_RC)" "-" "-" "$wx_dur"
      FAILED=1
    fi
  else
    echo "[FAIL] MySQL wx e2e schema (exit=$WX_E2E_SCHEMA_RC)" | tee -a "$LOG"
    matrix_row "wx contract e2e" mysql "FAIL(schema exit=$WX_E2E_SCHEMA_RC)" "-" "-" "-"
    FAILED=1
  fi

  echo "" | tee -a "$LOG"
  echo "MySQL 全量段完成，矩阵：$MYSQL_MATRIX" | tee -a "$LOG"
fi

echo "" | tee -a "$LOG"
# ---------------------------------------------------------------- 页面级静态复核
# QA 第四轮「按页面复核」：三个纯静态检查，秒级完成，专抓「能编译能运行但错了」的缺陷。
#   ① 四件套齐全 / json 合法 / wxml 绑定的方法是否真的定义 / 组件是否声明 / 下拉刷新开关
#   ② setData 写入的字段是否在 data 声明（首帧 undefined 闪白）
#   ③ 前端调用的接口路径是否在服务端注册（调不存在的接口 = 运行时 404）
echo ">>> wx page structure" | tee -a "$LOG"
(cd "$ROOT/wx-app" && node tools/check_pages.js) | tee -a "$LOG"
PAGES_RC=${PIPESTATUS[0]}
[ "$PAGES_RC" -eq 0 ] || FAILED=1

echo ">>> wx page data fields" | tee -a "$LOG"
(cd "$ROOT/wx-app" && node tools/check_page_data.js) | tee -a "$LOG"
PAGEDATA_RC=${PIPESTATUS[0]}
[ "$PAGEDATA_RC" -eq 0 ] || FAILED=1

echo ">>> wx page states" | tee -a "$LOG"
(cd "$ROOT/wx-app" && node tools/check_page_states.js) | tee -a "$LOG"
PAGESTATE_RC=${PIPESTATUS[0]}
[ "$PAGESTATE_RC" -eq 0 ] || FAILED=1

# 上滑引导约定（首条 3 秒淡出）：时长对齐 / 生命周期清理 / 只启动一次 / 动画不阻断淡出
echo ">>> wx swipe hint" | tee -a "$LOG"
(cd "$ROOT/wx-app" && node tools/check_swipe_hint.js) | tee -a "$LOG"
SWIPEHINT_RC=${PIPESTATUS[0]}
[ "$SWIPEHINT_RC" -eq 0 ] || FAILED=1

echo ">>> admin views" | tee -a "$LOG"
(cd "$ROOT/admin" && node tools/check_views.cjs) | tee -a "$LOG"
VIEWS_RC=${PIPESTATUS[0]}
[ "$VIEWS_RC" -eq 0 ] || FAILED=1

echo ">>> api contract" | tee -a "$LOG"
node "$ROOT/tools/check_api.js" | tee -a "$LOG"
API_RC=${PIPESTATUS[0]}
[ "$API_RC" -eq 0 ] || FAILED=1

# 导入解析：本机跑不了 vite build（esbuild spawn EPERM），用「所有 import/require/
# usingComponents 都能解析到真实文件」作为构建可行性的代理检查。
# 小程序侧没有打包期校验，这条尤其重要。
echo ">>> import resolution" | tee -a "$LOG"
node "$ROOT/tools/check_imports.js" | tee -a "$LOG"
IMPORTS_RC=${PIPESTATUS[0]}
[ "$IMPORTS_RC" -eq 0 ] || FAILED=1

# 表结构双源一致性：schema.sql（新库）vs mysqlStore（老库启动自愈）。
# 不连库，纯文本比对列定义；两份漂移 = 老库缺列导致功能静默失效。
echo ">>> schema parity" | tee -a "$LOG"
(cd "$ROOT/server" && node tools/check_schema_parity.js) | tee -a "$LOG"
SCHEMA_RC=${PIPESTATUS[0]}
[ "$SCHEMA_RC" -eq 0 ] || FAILED=1

# Python 解释器选择：`python` 在部分 Windows 环境是 App Execution Alias 或已损坏
# （本机实测裸 python 直接 0xC0000409 崩溃，用自带解释器才正常）。
# 允许用 XZ_PYTHON 显式指定，否则按 python → python3 → py -3 依次探测第一个能用的。
if [ -z "${XZ_PYTHON:-}" ]; then
  for cand in python python3 "py -3"; do
    if $cand -c "print(1)" >/dev/null 2>&1; then
      XZ_PYTHON="$cand"
      break
    fi
  done
fi
if [ -z "${XZ_PYTHON:-}" ]; then
  echo ">>> [WARN] 未找到可用 Python，wx static verify / render preview 段将跳过" | tee -a "$LOG"
fi
export XZ_PYTHON

echo ">>> wx static verify" | tee -a "$LOG"
if [ -n "${XZ_PYTHON:-}" ]; then
  (cd "$ROOT/wx-app" && $XZ_PYTHON tools/verify.py) | tee -a "$LOG"
  VERIFY_RC=${PIPESTATUS[0]}
  [ "$VERIFY_RC" -eq 0 ] || FAILED=1
else
  # 没有可用 Python 视为门禁失败：verify.py 会校验 wxml/wxss 静态合规，跳过等于放行未验证代码
  FAILED=1
fi

echo ">>> wx render preview" | tee -a "$LOG"
if [ -n "${XZ_PYTHON:-}" ]; then
  (cd "$ROOT/wx-app" && $XZ_PYTHON tools/render_preview.py) | tee -a "$LOG"
  PREVIEW_RC=${PIPESTATUS[0]}
  [ "$PREVIEW_RC" -eq 0 ] || FAILED=1
else
  FAILED=1
fi

echo "" | tee -a "$LOG"
echo ">>> admin money format" | tee -a "$LOG"
(cd "$ROOT/admin" && node tools/smoke_money.mjs) | tee -a "$LOG"
MONEY_RC=${PIPESTATUS[0]}
[ "$MONEY_RC" -eq 0 ] || FAILED=1

echo ">>> admin charity navigation" | tee -a "$LOG"
(cd "$ROOT/admin" && node tools/smoke_charity_admin.mjs) | tee -a "$LOG"
CHARITY_RC=${PIPESTATUS[0]}
[ "$CHARITY_RC" -eq 0 ] || FAILED=1

echo ">>> admin build" | tee -a "$LOG"
# vite 构建前会清空 dist（上一次的 1100+ 个文件）。Windows 沙箱对「一次删上千个文件」
# 有保护，rm 会被拒 → 构建卡在清理阶段、退出码非 0，看起来像「编译失败」。
# 这里先自己清：rm 不行就整目录改名（等价于清空，且不触发批量删除保护）。
(cd "$ROOT/admin" && { rm -rf dist 2>/dev/null || mv dist ".dist-stale-$(date +%s)" 2>/dev/null || true; }) 
(cd "$ROOT/admin" && npm run build) | tee -a "$LOG"
BUILD_RC=${PIPESTATUS[0]}
if [ "$BUILD_RC" -eq 0 ]; then
  echo "[PASS] admin build" | tee -a "$LOG"
else
  # 构建失败一定要留 [FAIL] 行：vite 清理 outDir 被外部策略拦截时，
  # 日志里只有 "Build failed"，没有这一行就分不清「编译错误」和「环境拦截」
  echo "[FAIL] admin build (exit=$BUILD_RC)" | tee -a "$LOG"
  FAILED=1
fi

echo ">>> admin production guard" | tee -a "$LOG"
(cd "$ROOT/admin" && node tools/verify_production_build.js) | tee -a "$LOG"
PROD_GUARD_RC=${PIPESTATUS[0]}
[ "$PROD_GUARD_RC" -eq 0 ] || FAILED=1

# 漏跑检测：新增 smoke_*.js 必须接进门禁或在 gate_allowlist.txt 写理由，
# 否则「门禁全绿」就不代表「全跑过」。
echo ">>> gate coverage" | tee -a "$LOG"
node "$ROOT/server/tools/gate_coverage.js" | tee -a "$LOG"
GATE_RC=${PIPESTATUS[0]}
[ "$GATE_RC" -eq 0 ] || FAILED=1

echo "" | tee -a "$LOG"
if [ -f "$MYSQL_MATRIX" ]; then
  echo ">>> 脚本 × 驱动矩阵：$MYSQL_MATRIX" | tee -a "$LOG"
  echo "    PASS $(grep -c '| PASS |' "$MYSQL_MATRIX") / FAIL $(grep -c 'FAIL' "$MYSQL_MATRIX")" | tee -a "$LOG"
fi
echo "=== REGRESSION DONE $(date) failed=$FAILED ===" | tee -a "$LOG"
exit "$FAILED"
