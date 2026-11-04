/**
 * 恢复 4 位「故事视频」农户（farmerId 15–18）+ 各自门店 + 各自在售商品，并挂上视频
 *
 * 背景：
 *   「农户即商家」口径收敛时，把 15–18 这 4 位连同门店、商品一起删了 ——
 *   而这 4 位正是唯一有真实故事视频的供货人（素材 2026-10-29 由肖作龙提供）。
 *   删完之后小程序故事流全是「无视频」分支，视频通道等于白埋。
 *
 * 为什么用 runInScope 而不是手写 INSERT：
 *   手写 SQL 极易与 mysqlStore 的字段映射漂移（shops.farmer_id 就是这么丢的）。
 *   这里复用 seed 的原始定义 + 运行时自己的 store 写入，保证与线上口径完全同源。
 *
 * 视频为什么直接写库而不是走运营端上传：
 *   4 个 mp4 已在 data/uploads/ 下，走上传链路会再生成一份副本。
 *   这里按「运营端已上传」的结果态直接定库，URL 与 upload.js 返回格式一致。
 *   seed 本身仍不写视频（保持「上传即生效」的真实路径）。
 *
 * 素材缺失怎么办：
 *   2026-11-04 复查发现 v1–v4 的 mp4 已不在工作区，光跑本脚本会把 videoUrl
 *   指到不存在的文件（视频 404 → 又降级回图片）。所以素材到位时请用
 *   `node tools/restore_story_videos.js --apply`（本文件导出 restoreFarmersInScope 供它复用），
 *   它会把 data/inbox/story-videos 里的 v1–v4.mp4 复制进上传目录再挂库。
 *
 * 用法：node tools/restore_video_farmers.js
 */

const path = require('path');
const store = require(path.join(__dirname, '..', 'src', 'store'));
const seed = require(path.join(__dirname, '..', 'src', 'seed'));

/** 4 位视频农户：farmerId → 视频文件（上传目录下）与时长 */
const VIDEOS = {
  15: { file: 'v1-mvuberzjp72n.mp4', sec: 42, title: '土家秀妈小灶' },
  16: { file: 'v2-mvubes3csd29.mp4', sec: 36, title: '单手强哥农家院' },
  17: { file: 'v3-mvubes65cg7i.mp4', sec: 28, title: '阿远花生铺' },
  18: { file: 'v4-mvubes9utovx.mp4', sec: 33, title: '无腿小军家庭农场' },
};
const IDS = Object.keys(VIDEOS).map(Number);

/**
 * 在已打开的 scope 上补齐 4 位农户 / 门店 / 商品 / SKU，并写入视频字段。
 *
 * @param {object} d      store scope 里的 db 对象
 * @param {object} built  seed.buildSeed() 的结果
 * @param {object} [urlMap] { [farmerId]: { url, sec } } —— 素材重新上传后用它覆盖旧文件名
 * @returns {{added: object, videos: Array}}
 */
function restoreFarmersInScope(d, built, urlMap) {
  const wantFarmers = built.farmers.filter(function (f) { return IDS.indexOf(Number(f.farmerId)) > -1; });
  const wantShops = built.shops.filter(function (s) { return IDS.indexOf(Number(s.farmerId)) > -1; });
  const wantGoods = built.goods.filter(function (g) { return IDS.indexOf(Number(g.farmerId)) > -1; });
  const goodsIds = wantGoods.map(function (g) { return Number(g.goodsId); });
  const wantSkus = built.skus.filter(function (s) { return goodsIds.indexOf(Number(s.goodsId)) > -1; });

  if (wantFarmers.length !== 4) throw new Error('seed 里找不到 4 位视频农户，实际 ' + wantFarmers.length);
  if (wantShops.length !== 4) throw new Error('seed 里找不到 4 家门店，实际 ' + wantShops.length);

  const added = { farmers: 0, shops: 0, goods: 0, skus: 0, videos: 0 };
  const has = function (list, key, val) {
    return list.some(function (x) { return Number(x[key]) === Number(val); });
  };
  const videos = [];

  wantFarmers.forEach(function (f) {
    const v = VIDEOS[f.farmerId];
    const override = urlMap && urlMap[f.farmerId];
    const videoUrl = override ? override.url : '/uploads/' + v.file;
    const sec = override && override.sec ? override.sec : v.sec;
    const exist = d.farmers.filter(function (x) { return Number(x.farmerId) === Number(f.farmerId); })[0];
    if (exist) {
      // 已存在也要补视频字段：这条链路的目的就是「把它挂上视频」，跳过等于没做事
      exist.videoUrl = videoUrl;
      exist.videoPoster = '';
      exist.videoDurationSec = sec;
    } else {
      d.farmers.push(Object.assign({}, f, {
        // 故事流靠 videoUrl 是否为空决定走视频分支还是图文分支
        videoUrl: videoUrl,
        videoPoster: '', // 留空 → story/feed 下发空封面，起播前用占位层而不是商品图
        videoDurationSec: sec,
      }));
      added.farmers += 1;
    }
    added.videos += 1;
    videos.push({ farmerId: f.farmerId, name: f.name, videoUrl: videoUrl, sec: sec });
  });

  wantShops.forEach(function (s) {
    if (has(d.shops, 'shopId', s.shopId)) return;
    d.shops.push(Object.assign({}, s));
    added.shops += 1;
  });

  wantGoods.forEach(function (g) {
    if (has(d.goods, 'goodsId', g.goodsId)) return;
    d.goods.push(Object.assign({}, g));
    added.goods += 1;
  });

  wantSkus.forEach(function (s) {
    if (d.skus.some(function (x) { return Number(x.skuId) === Number(s.skuId); })) return;
    d.skus.push(Object.assign({}, s));
    added.skus += 1;
  });

  return { added: added, videos: videos, total: { farmers: d.farmers.length, shops: d.shops.length, goods: d.goods.length } };
}

async function main() {
  await store.init();
  const built = seed.buildSeed();
  const summary = await store.runInScope(function (d) {
    return restoreFarmersInScope(d, built);
  });

  console.log('============================================================');
  console.log('恢复 4 位故事视频农户');
  console.log('============================================================');
  console.log('新增：农户 ' + summary.added.farmers + ' / 门店 ' + summary.added.shops +
    ' / 商品 ' + summary.added.goods + ' / SKU ' + summary.added.skus);
  console.log('当前：农户 ' + summary.total.farmers + ' / 门店 ' + summary.total.shops +
    ' / 商品 ' + summary.total.goods);
  summary.videos.forEach(function (v) {
    console.log('  #' + v.farmerId + ' ' + v.name + ' → ' + v.videoUrl + '（' + v.sec + 's）');
  });
  console.log('');
  console.log('提示：服务需重启或下一次请求才会重读快照；');
  console.log('      然后访问 GET /api/mp/story/feed 应看到 4 条带 videoUrl 的故事。');
  await store.close();
  process.exit(0);
}

module.exports = { VIDEOS: VIDEOS, IDS: IDS, restoreFarmersInScope: restoreFarmersInScope };

if (require.main === module) {
  main().catch(function (e) {
    console.error('[FAIL] ' + e.message);
    if (process.env.VERBOSE) console.error(e.stack);
    process.exit(1);
  });
}
