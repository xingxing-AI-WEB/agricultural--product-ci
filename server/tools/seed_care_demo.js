/**
 * 「谁关爱了他」演示数据（幂等）
 *
 * 为什么需要：关爱者的头像列表是新功能，但当前库里 `users` 只有 1 条、
 * `careLogs` 是空的 —— 功能打开后页面上永远只有一句「等 0 人关爱了他」，
 * 客户看不到效果，也没法验收「其他人能看到谁关爱了他」这条需求。
 *
 * 灌什么：
 *   - 9 个演示爱心用户（昵称各异、无头像 → 前端用首字圆形兜底，
 *     不重复用同一张脸，比 9 个一样的人头更像真的）
 *   - 给「故事流里有视频」的农户各写 9 条关爱记录，其余认证农户 5 条，
 *     时间跨 24 小时以上，保证列表里有「今天 / 昨天 / 更早」三种时间文案
 *
 * 口径：只写 users / careLogs 两个集合，**不动** follows、爱心值、证书 ——
 * 演示数据不应该产生真实业务副作用（证书、爱心值都是用户资产）。
 *
 * 用法：
 *   node tools/seed_care_demo.js            # 预演，只报告
 *   node tools/seed_care_demo.js --apply    # 真的写库
 *
 * JSON 驱动是进程内镜像：脚本写完后正在运行的后端需重启才能读到。
 */

const store = require('../src/store');

const APPLY = process.argv.indexOf('--apply') > -1;
// --reset：先清掉上一版演示数据再重灌（改了几条/时间轴之后要重来）
const RESET = process.argv.indexOf('--reset') > -1;
const SEED_TAG = 'care-demo-v1';
const CARE_COUNT_VIDEO = 9;
const CARE_COUNT_OTHER = 5;

/** 演示用户：昵称刻意取得像真人，但全部虚构，不含任何真实用户信息 */
const DEMO_USERS = ['阿岚', '小满', '林间', '苏禾', '柒月', '沉舟', '白露', '一诺', '南山'];

function pad(n) {
  return n < 10 ? '0' + n : String(n);
}

function fmt(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

async function main() {
  await store.init();
  const sc = await store.readScope();
  const d = sc.data;
  if (!d.users) d.users = [];
  if (!d.careLogs) d.careLogs = [];

  const farmers = (d.farmers || []).filter(function (f) { return Number(f.certStatus) === 1; });
  const withVideo = farmers.filter(function (f) { return !!f.videoUrl; });

  // --reset：清掉旧演示数据（只删带 seed 标记的记录与演示用户，不碰真实数据）
  if (RESET && APPLY) {
    const beforeLogs = d.careLogs.length;
    d.careLogs = d.careLogs.filter(function (x) { return x.seed !== SEED_TAG; });
    d.users = d.users.filter(function (u) { return u.demoTarget !== SEED_TAG; });
    console.log('  ↺ 已清理旧演示数据：关爱记录 ' + (beforeLogs - d.careLogs.length) + ' 条');
  }

  // 已有演示用户（幂等）：靠 demoTarget 标记识别，不靠昵称猜
  const demoUserIds = d.users
    .filter(function (u) { return u.demoTarget === SEED_TAG; })
    .map(function (u) { return Number(u.userId); });
  const extraNames = DEMO_USERS.filter(function (n) {
    return !d.users.some(function (u) { return u.nickname === n; });
  });
  const seeded = d.careLogs.some(function (x) { return x.seed === SEED_TAG; });
  const targets = withVideo.concat(farmers.filter(function (f) { return !f.videoUrl; }).slice(0, 2));
  const willLogs = seeded ? 0 : targets.reduce(function (sum, f) {
    return sum + (f.videoUrl ? CARE_COUNT_VIDEO : CARE_COUNT_OTHER);
  }, 0);

  console.log('');
  console.log('  故事流农户：' + farmers.length + ' 位（有视频 ' + withVideo.length + '）');
  console.log('  待补演示用户：' + extraNames.length + ' 个'
    + (extraNames.length ? '：' + extraNames.join('、') : '（已存在）'));
  console.log('  待补关爱记录：' + (seeded ? '已灌过（幂等，跳过）' : willLogs + ' 条'));
  console.log('');

  if (!APPLY) {
    console.log('  以上为预演，未修改任何数据。确认后执行：node tools/seed_care_demo.js --apply');
    return;
  }
  if (seeded && !extraNames.length) {
    console.log('  ✅ 数据已完整，无需修补（幂等：可重复执行）。');
    return;
  }

  const now = Date.now();
  let maxUserId = d.users.reduce(function (m, u) { return Math.max(m, Number(u.userId) || 0); }, 0);
  extraNames.forEach(function (nick) {
    maxUserId += 1;
    d.users.push({
      userId: maxUserId,
      openid: 'demo_care_' + maxUserId,
      nickname: nick,
      // 故意留空头像：前端用昵称首字 + 底色兜底，避免一排一模一样的头像
      avatar: '',
      roleTag: '助残同行者',
      couponCount: 0,
      isLogin: false,
      loveOrderCountBase: 0,
      lovePointBase: 0,
      inviteCode: '',
      inviterUserId: 0,
      inviterBindTime: 0,
      // 标记：仅脚本复用，业务代码不读
      demoTarget: SEED_TAG,
    });
    demoUserIds.push(maxUserId);
  });

  let addedLogs = 0;
  if (!seeded && demoUserIds.length) {
    let maxId = d.careLogs.reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0);
    targets.forEach(function (f, fi) {
      const count = Math.min(demoUserIds.length, f.videoUrl ? CARE_COUNT_VIDEO : CARE_COUNT_OTHER);
      for (let i = 0; i < count; i++) {
        maxId += 1;
        /**
         * 时间轴必须与 id 同向递增：列表按 id 倒序（列表真实时序），
         * 若 i 越大时间越早，倒序后就会「最旧的排最前」—— 看起来像时间倒序做错了。
         * 这里 i 越大越新：i=count-1 → 2 小时前（今天），i=0 → 26 小时前（昨天）。
         */
        const ts = now - (((count - i) * 3 - 1) * 3600 + (i % 4) * 11 * 60) * 1000 - fi * 60 * 1000;
        const uid = demoUserIds[(fi + i) % demoUserIds.length];
        d.careLogs.push({
          id: maxId,
          userId: uid,
          farmerId: f.farmerId,
          careDate: fmt(ts).slice(0, 10),
          careNo: 'CARE-' + String(maxId).padStart(6, '0'),
          createTime: fmt(ts),
          seed: SEED_TAG,
        });
        addedLogs += 1;
      }
    });
  }

  await sc.commit();
  console.log('  ✅ 写入演示用户 ' + (extraNames.length) + ' 个；关爱记录 ' + addedLogs + ' 条。');
  console.log('  下一步：重启后端（JSON 驱动有进程内快照）→ 打开首页故事流即可看到头像列表。');
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exitCode = 1;
}).then(function () {
  return Promise.resolve(store.close()).catch(function () {});
});
