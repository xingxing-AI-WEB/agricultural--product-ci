#!/usr/bin/env bash
set -u

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
export NODE_ENV=test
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
run_test "server api" server tools/smoke_api.js
run_test "server admin" server tools/smoke_admin.js
run_test "notification idempotency" server tools/smoke_notify.js
run_test "account security" server tools/smoke_account_security.js
run_test "security" server tools/smoke_security.js
run_test "farmer onboarding" server tools/smoke_farmer_onboard.js
run_test "merchant onboarding" server tools/smoke_merchant_onboard.js
run_test "merchant scope" server tools/smoke_merchant_scope.js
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

# 评价准入的 MySQL 验收会 reset 库，用独立库隔离，避免毁掉上面 smoke3 里的数据
REVIEW_DB="${REVIEW_DB:-xiangzhu_youxuan_review_unlock}"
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
(cd "$ROOT/admin" && npm run build) | tee -a "$LOG"
BUILD_RC=${PIPESTATUS[0]}
[ "$BUILD_RC" -eq 0 ] || FAILED=1

echo ">>> admin production guard" | tee -a "$LOG"
(cd "$ROOT/admin" && node tools/verify_production_build.js) | tee -a "$LOG"
PROD_GUARD_RC=${PIPESTATUS[0]}
[ "$PROD_GUARD_RC" -eq 0 ] || FAILED=1

echo "" | tee -a "$LOG"
echo "=== REGRESSION DONE $(date) failed=$FAILED ===" | tee -a "$LOG"
exit "$FAILED"
