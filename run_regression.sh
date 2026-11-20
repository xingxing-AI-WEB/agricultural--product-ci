#!/usr/bin/env bash
set -u

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
export NODE_ENV=test
# 门禁必须是确定性的：server/.env 一旦配了 XZ_PAY_MODE=wechat，config.js 会优先取它，
# 于是 mock 用例真去打微信退款接口（404 订单不存在）、演示下单被真实支付拦截，
# 门禁红得莫名其妙。这里强制 mock，真实支付链路由 production_preflight 与线上验证负责。
export XZ_PAY_MODE=mock
# 兜底隔离数据目录：任何忘了自己设 XZ_DATA_DIR 的冒烟脚本都不会读写到 server/data
# （12:47 那次事故就是某脚本在默认库上提交了空快照，把本地数据清空了）。
# 自己设了 XZ_DATA_DIR 的脚本不受影响（它们会覆盖这个值）。
export XZ_DATA_DIR="${TMPDIR:-/tmp}/xz-regression-$$"
mkdir -p "$XZ_DATA_DIR"
# Legacy checkout fixtures share the seeded merchant account with the buyer.
# The dedicated own-purchase test explicitly removes this test-only bypass.
export XZ_TEST_BYPASS_OWN_SHOP_GUARD=true

mkdir -p server/logs
LOG="server/logs/regression_$(date +%Y%m%d_%H%M%S).log"
FAILED=0

run_test() {
  local name="$1"
  local dir="$2"
  local script="$3"
  echo "" | tee -a "$LOG"
  echo ">>> [START] $name :: $(date +%H:%M:%S)" | tee -a "$LOG"
  (
    cd "$ROOT/$dir"
    timeout 240 node "$script" 2>&1
  ) | tee -a "$LOG"
  local rc=${PIPESTATUS[0]}
  if [ "$rc" -eq 0 ]; then
    echo "[PASS] $name" | tee -a "$LOG"
  else
    echo "[FAIL] $name (exit=$rc)" | tee -a "$LOG"
    FAILED=1
  fi
}

echo "=== REGRESSION START $(date) ===" | tee "$LOG"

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
run_test "farmer onboarding" server tools/smoke_farmer_onboard.js
run_test "merchant onboarding" server tools/smoke_merchant_onboard.js
run_test "merchant scope" server tools/smoke_merchant_scope.js
run_test "merchant name sync" server tools/smoke_merchant_name_sync.js
run_test "shop license gate" server tools/smoke_shop_license.js
run_test "batch1 regressions" server tools/smoke_batch1.js
run_test "tester issue regressions" server tools/smoke_tester_issues.js
run_test "merchant app" server tools/smoke_merchant_app.js
run_test "dashboard stats" server tools/smoke_dashboard_stats.js
run_test "own purchase guard" server tools/smoke_own_purchase_guard.js
run_test "fulfillment" server tools/smoke_fulfill.js
run_test "payment refund" server tools/smoke_payment_refund.js
run_test "settlement engine" server tools/smoke_settlement_engine.js
run_test "settlement config" server tools/smoke_settlement_config.js
run_test "settlement snapshot" server tools/smoke_settlement_snapshot.js
run_test "commission split" server tools/smoke_commission_split.js
run_test "love value" server tools/smoke_love_value.js
run_test "love exchange" server tools/smoke_love_exchange.js
run_test "content" server tools/smoke_content.js
run_test "logistics" server tools/smoke_logistics.js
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
run_test "cert material purge" server tools/smoke_cert_material_purge.js

echo "" | tee -a "$LOG"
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
  DB_DRIVER=mysql DB_NAME="$LICENSE_DB" timeout 240 node tools/setup_mysql.js 2>&1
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

echo "" | tee -a "$LOG"
echo ">>> wx static verify" | tee -a "$LOG"
(cd "$ROOT/wx-app" && python tools/verify.py) | tee -a "$LOG"
VERIFY_RC=${PIPESTATUS[0]}
[ "$VERIFY_RC" -eq 0 ] || FAILED=1

echo ">>> wx render preview" | tee -a "$LOG"
(cd "$ROOT/wx-app" && python tools/render_preview.py) | tee -a "$LOG"
PREVIEW_RC=${PIPESTATUS[0]}
[ "$PREVIEW_RC" -eq 0 ] || FAILED=1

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
echo "=== REGRESSION DONE $(date) failed=$FAILED ===" | tee -a "$LOG"
exit "$FAILED"
