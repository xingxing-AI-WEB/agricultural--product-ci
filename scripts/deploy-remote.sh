#!/bin/bash
# ============================================================================
# 乡善集 远程部署脚本（2026-12-14）
#   目标：/www/wwwroot/xiangzhu-server（裸机 + PM2 + nginx + MySQL）
#   做法：备份 → 解包 → 结构补齐(--schema-only) → 清失效权限码 → 原子切换 → 重启 → 健康检查
#   失败：自动回滚到备份并重启
# ============================================================================
set -uo pipefail

ROOT=/www/wwwroot/xiangzhu-server
TS=$(date +%Y%m%d_%H%M%S)
BAK=/root/xiangzhu-deploy-backups/$TS
NEW="$ROOT/.deploy-new-$TS"
OLD="$ROOT/.deploy-old-$TS"
TGZ=/tmp/xz-deploy.tgz
LOG=/root/xiangzhu-deploy-backups/$TS.log
APP=xiangzhu-server
# 由发布命令显式传入：DEPLOY_SHA=<git commit sha> bash scripts/deploy-remote.sh
DEPLOY_SHA="${DEPLOY_SHA:-}"

mkdir -p "$BAK"
log() { echo "[$(date +%H:%M:%S)] $*" | tee -a "$LOG"; }

rollback() {
  local why="$1"
  log "!! 失败：$why —— 开始回滚"
  cd "$ROOT" || exit 9
  local restored=0
  for d in src sql tools; do
    if [ -e "$OLD/$d" ]; then
      rm -rf "$d"
      mv "$OLD/$d" "$d" || { log "!! 恢复 $d 失败，需人工介入：$OLD/$d"; }
      restored=1
    fi
  done
  if [ -e "$OLD/dist" ]; then
    rm -rf admin/dist
    mv "$OLD/dist" admin/dist || { log "!! 恢复 admin/dist 失败，需人工介入：$OLD/dist"; }
    restored=1
  fi
  if [ -e "$OLD/package.json" ]; then
    cp -a "$OLD/package.json" package.json 2>/dev/null || true
  fi
  if [ -e "$OLD/package-lock.json" ]; then
    cp -a "$OLD/package-lock.json" package-lock.json 2>/dev/null || true
  fi
  if [ "$restored" = "1" ]; then
    pm2 restart "$APP" >>"$LOG" 2>&1
    sleep 5
    local h
    h=$(curl -s -m 8 -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/api/health || echo 000)
    log "回滚后健康检查: $h"
    if [ "$h" = "200" ]; then log "回滚成功，线上已恢复旧版本"; else log "!! 回滚后仍不健康，需人工介入：备份在 $BAK"; fi
  else
    log "尚未切换代码，线上未受影响"
  fi
  if [ -d "$BAK/db" ]; then
    log "数据库恢复源（需人工导入）: $BAK/db"
  fi
  exit 4
}

log "================ 部署开始 $TS ================"
log "备份目录: $BAK"

# 只清理上次中断留下的解包目录；不要删除 .deploy-old-*，它可能是失败回滚的唯一副本
cd "$ROOT" && rm -rf .deploy-new-* 2>/dev/null

# ---------------------------------------------------------------- 1 备份
log "== 1/7 备份当前版本 =="
cd "$ROOT" || exit 9
tar czf "$BAK/code.tgz" src sql tools package.json package-lock.json 2>>"$LOG" || { log "!! 代码备份失败"; exit 3; }
tar czf "$BAK/admin-dist.tgz" admin/dist 2>>"$LOG" || { log "!! 静态包备份失败"; exit 3; }
cp -a .env "$BAK/.env" 2>/dev/null
cp -a DEPLOYED_COMMIT "$BAK/DEPLOYED_COMMIT" 2>/dev/null
log "备份完成（$(du -sh "$BAK" | cut -f1)）"

# ---------------------------------------------------------------- 2 解包
log "== 2/7 解包新版本 =="
[ -f "$TGZ" ] || { log "!! 找不到 $TGZ"; exit 3; }
rm -rf "$NEW"; mkdir -p "$NEW"
tar xzf "$TGZ" -C "$NEW" || { log "!! 解包失败"; exit 3; }
# 部署版本必须可追溯到真实 commit SHA：优先 DEPLOY_SHA，其次包内 .deploy-commit/DEPLOY_COMMIT，最后才尝试 git。
if [ -z "${DEPLOY_SHA:-}" ]; then
  for f in "$NEW/.deploy-commit" "$NEW/DEPLOY_COMMIT"; do
    if [ -f "$f" ]; then
      DEPLOY_SHA=$(tr -d '\r\n' < "$f" | head -c 64)
      break
    fi
  done
fi
if [ -z "${DEPLOY_SHA:-}" ] && command -v git >/dev/null 2>&1; then
  DEPLOY_SHA=$(git -C "$NEW" rev-parse --verify HEAD 2>/dev/null || true)
fi
if ! printf '%s' "${DEPLOY_SHA:-}" | grep -Eq '^[0-9a-fA-F]{7,40}$'; then
  log "!! 缺少有效 DEPLOY_SHA（需 7-40 位 commit SHA）；请用 DEPLOY_SHA=<sha> 传入，或在包内放置 .deploy-commit"
  exit 3
fi
log "部署 commit SHA: $DEPLOY_SHA"
# config.js 按 `src/../.env` 解析配置；新目录里没有 .env 会导致
# 迁移脚本用空密码连库（Access denied ... using password: NO）。
# 这里把线上 .env 复制进新目录（仅复制，不改动原文件）。
cp -a "$ROOT/.env" "$NEW/.env" 2>/dev/null || { log "!! 复制 .env 失败"; exit 3; }
log "新版本文件数: $(find "$NEW" -type f | wc -l)"

# ---------------------------------------------------------------- 2.5 数据库备份
log "== 2.5/7 数据库完整备份（任何 DB 变更之前）=="
mkdir -p "$BAK/db"
XZ_BACKUP_DIR="$BAK/db" XZ_BACKUP_REDACT=false node "$ROOT/tools/ops_backup.js" --once >>"$LOG" 2>&1
RC=$?
if [ $RC -ne 0 ]; then
  log "!! 数据库备份失败 rc=$RC（未改动数据库/线上代码）"
  tail -40 "$LOG"
  exit 3
fi
log "数据库备份完成: $BAK/db"

# ---------------------------------------------------------------- 3 结构补齐
log "== 3/7 数据库结构补齐（--schema-only，绝不清库）=="
node "$NEW/tools/setup_mysql.js" --schema-only >>"$LOG" 2>&1
RC=$?
if [ $RC -ne 0 ]; then
  log "!! 结构补齐失败 rc=$RC（未改动线上代码，线上无影响）"
  tail -40 "$LOG"
  exit 3
fi
log "结构补齐 OK"

# ---------------------------------------------------------------- 3.5 统一迁移
log "== 3.5/7 执行未记录的数据库迁移 =="
node "$NEW/tools/migrate_all.js" --apply >>"$LOG" 2>&1
RC=$?
if [ $RC -ne 0 ]; then
  log "!! 数据库迁移失败 rc=$RC（未改动线上代码）"
  tail -40 "$LOG"
  exit 3
fi
log "数据库迁移 OK"

# ---------------------------------------------------------------- 4 清失效权限码
log "== 4/7 清理失效权限码 =="
cat > /tmp/xz_purge.js <<'JSEOF'
const fs = require('fs');
const sqlFile = process.argv[2];   // 迁移 SQL
const cfgRoot = process.argv[3];   // 用新代码的 config（读新目录 .env 副本）
const modRoot = process.argv[4];   // 用线上 node_modules（包内不含依赖）
const c = require(cfgRoot + '/src/config');
(async () => {
  const m = require(modRoot + '/node_modules/mysql2/promise');
  const k = await m.createConnection({
    host: c.mysql.host, port: c.mysql.port,
    user: c.mysql.user, password: c.mysql.password,
    database: c.mysql.database, multipleStatements: true,
  });
  const sql = fs.readFileSync(sqlFile, 'utf8');
  const [r] = await k.query(sql);
  const affected = Array.isArray(r)
    ? r.filter(Boolean).map((x) => x.affectedRows).join(',')
    : r.affectedRows;
  console.log('purged affectedRows:', affected);
  await k.end();
})().catch((e) => { console.error('PURGE_ERR', e.message); process.exit(1); });
JSEOF
node /tmp/xz_purge.js "$NEW/sql/migrate_20261214_purge_dead_permission.sql" "$NEW" "$ROOT" 2>&1 | tee -a "$LOG"
RC=${PIPESTATUS[0]}
if [ $RC -ne 0 ]; then
  log "!! 清理失效权限码失败 rc=$RC（线上代码未改动）"
  exit 3
fi

# ---------------------------------------------------------------- 5 原子切换
log "== 5/7 切换代码与静态包 =="
cd "$ROOT" || exit 9
mkdir -p "$OLD"
for d in src sql tools; do
  if [ -e "$d" ]; then mv "$d" "$OLD/$d" || rollback "备份 $d 失败"; fi
  mv "$NEW/$d" "$d" || rollback "移动 $d 失败"
done
if [ -e admin/dist ]; then mv admin/dist "$OLD/dist" || rollback "备份 admin/dist 失败"; fi
mv "$NEW/admin/dist" admin/dist || rollback "移动 admin/dist 失败"
[ -e package.json ] && cp -a package.json "$OLD/package.json" 2>/dev/null
[ -e package-lock.json ] && cp -a package-lock.json "$OLD/package-lock.json" 2>/dev/null
cp -a "$NEW/package.json" package.json 2>/dev/null || rollback "复制 package.json 失败"
cp -a "$NEW/package-lock.json" package-lock.json 2>/dev/null || rollback "复制 package-lock.json 失败"
log "切换完成"

# ---------------------------------------------------------------- 6 重启
log "== 6/7 安装依赖并重启 PM2 =="
npm ci --omit=dev >>"$LOG" 2>&1
RC=$?
if [ $RC -ne 0 ]; then
  rollback "npm ci 失败"
fi
pm2 restart "$APP" --update-env >>"$LOG" 2>&1
RC=$?
if [ $RC -ne 0 ]; then
  pm2 restart "$APP" >>"$LOG" 2>&1
  RC=$?
fi
[ $RC -ne 0 ] && rollback "pm2 restart 失败"
sleep 3
pm2 list 2>/dev/null | head -8 | tee -a "$LOG"

# ---------------------------------------------------------------- 7 健康检查
log "== 7/7 健康检查 =="
OK=0
for i in $(seq 1 20); do
  H=$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/api/health || echo 000)
  log "  第 $i 次 /api/health => $H"
  if [ "$H" = "200" ]; then OK=1; break; fi
  sleep 3
done
[ $OK -ne 1 ] && rollback "健康检查 20 次未通过"

log "健康检查通过"
curl -s -m 8 http://127.0.0.1:8080/api/health | tee -a "$LOG"
echo "" | tee -a "$LOG"

# 关键接口：协议同意（未登录应返回 401xx 业务码，说明路由存在且鉴权生效）
log "抽查 /api/mp/agreement/status"
curl -s -m 8 http://127.0.0.1:8080/api/mp/agreement/status | tee -a "$LOG"
echo "" | tee -a "$LOG"

# 静态包是否换新（新构建里有 agreement-*.js chunk）
AGREE_CHUNK=$(ls admin/dist/assets 2>/dev/null | grep -c '^agreement-' || true)
log "新静态包 agreement chunk 数量: $AGREE_CHUNK"
log "assets 文件数: $(ls admin/dist/assets 2>/dev/null | wc -l)"

# 失效权限码体检（应无输出/为 0）
log "权限码体检"
cd "$ROOT" && node tools/check_role_permissions.js 2>&1 | tail -8 | tee -a "$LOG"

# ---------------------------------------------------------------- 收尾
printf '%s (dist=%s)\n' "$DEPLOY_SHA" "$(ls admin/dist/assets 2>/dev/null | wc -l)" > "$ROOT/DEPLOYED_COMMIT"
log "已写入 DEPLOYED_COMMIT: $DEPLOY_SHA"

# 保留最近 5 份备份，其余清理
ls -1dt /root/xiangzhu-deploy-backups/*/ 2>/dev/null | tail -n +6 | xargs -r rm -rf
rm -f "$TGZ" /tmp/xz_purge.js
rm -rf "$NEW"
rm -rf "$ROOT"/.deploy-old-* 2>/dev/null

log "================ 部署成功 $TS ================"
log "回滚点: $BAK"
exit 0