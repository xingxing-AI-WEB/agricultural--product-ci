#!/bin/bash
# 生产备份（在服务器上执行）：备份 src/sql/tools/admin-dist/.env
set -e
cd /www/wwwroot/xiangzhu-server
TS=$(date +%Y%m%d-%H%M%S)
BK="/www/wwwroot/xiangzhu-deploy-backups/$TS"
mkdir -p "$BK"
cp -a src "$BK/" 2>/dev/null || true
cp -a sql "$BK/" 2>/dev/null || true
cp -a tools "$BK/" 2>/dev/null || true
cp -a admin/dist "$BK/dist" 2>/dev/null || true
cp -a .env "$BK/" 2>/dev/null || true
cp -a DEPLOYED_COMMIT "$BK/" 2>/dev/null || true
cp -a package.json "$BK/" 2>/dev/null || true
echo "$BK" > /tmp/xz_backup_path.txt
echo "BACKUP_PATH=$BK"
du -sh "$BK"
ls "$BK"
