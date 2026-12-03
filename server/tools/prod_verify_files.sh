#!/bin/bash
# 生产服务器代码语法自检 + 关键文件到位检查
cd /www/wwwroot/xiangzhu-server || exit 1

echo "=== 关键文件是否到位 ==="
for f in src/streamUpload.js src/streamMultipart.js src/processRunner.js \
         src/videoTranscoder.js src/ossMultipart.js src/uploadCleanup.js \
         src/uploadGate.js src/uploadLimits.js src/upload.js src/oss.js \
         src/routes/admin/storyVideos.js src/routes/admin/goods.js \
         src/routes/mp.farmer.js src/routes/mp.shop.js src/routes/mp.merchant.js \
         src/routes/admin/farmer.js src/distribute.js src/storyVideos.js \
         src/farmerProfile.js src/exposureAds.js src/goodsMedia.js src/app.js; do
  if [ -f "$f" ]; then echo "OK   $f"; else echo "MISS $f"; fi
done

echo ""
echo "=== 全部 src JS 语法自检 ==="
node tools/check_syntax.js src 2>/dev/null || node -e '
const fs=require("fs"),path=require("path"),vm=require("vm");
const bad=[];
function walk(d){
  for(const e of fs.readdirSync(d,{withFileTypes:true})){
    const p=path.join(d,e.name);
    if(e.isDirectory())walk(p);
    else if(e.name.endsWith(".js")){
      try{ new vm.Script(fs.readFileSync(p,"utf8"),{filename:p}); }
      catch(err){ bad.push(p+" :: "+err.message); }
    }
  }
}
walk("src");
if(bad.length){ console.log("SYNTAX BAD:\n"+bad.join("\n")); process.exit(1); }
console.log("ALL SRC JS SYNTAX OK");
'
