/**
 * A3 真机验证检查（只读，不写库）
 *
 * 前置：
 *   1) 生产/本机 server/.env 已合并 WX_APPID / WX_SECRET；
 *   2) 服务已重启，/api/health 的 wxLogin = wechat-code2session；
 *   3) 用两个不同微信账号分别打开小程序并完成一次登录。
 *
 * 用法：node tools/check_wx_login.js
 */
const store = require('../src/store');

function mask(s) {
  const v = String(s || '');
  if (v.length <= 10) return v;
  return v.slice(0, 6) + '****' + v.slice(-4);
}

(async function run() {
  if (!process.env.WX_APPID || !process.env.WX_SECRET) {
    throw new Error('WX_APPID / WX_SECRET 未配置：请先把 server/.env.production.wechat 合并进 server/.env');
  }
  await store.init();
  const sc = await store.readScope();
  const d = sc.data;
  const users = (d.users || []).filter(function (u) { return !!u.openid; });
  const real = users.filter(function (u) { return String(u.openid).indexOf('demo_') !== 0; });

  console.log('微信配置：WX_APPID=' + process.env.WX_APPID + ' / WX_SECRET=已配置');
  console.log('登录用户：' + users.length + ' 个，其中真实微信 openid ' + real.length + ' 个');
  real.forEach(function (u) {
    console.log('  userId=' + u.userId + '  openid=' + mask(u.openid) +
      '  nickname=' + (u.nickname || ''));
  });

  if (real.length < 2) {
    throw new Error('真实微信用户不足 2 个：请用两个不同微信账号分别登录后再跑一次');
  }
  const userIds = real.map(function (u) { return String(u.userId); });
  const openids = real.map(function (u) { return String(u.openid); });
  if (new Set(userIds).size !== userIds.length) {
    throw new Error('存在 userId 重复：多用户隔离未生效');
  }
  if (new Set(openids).size !== openids.length) {
    throw new Error('存在 openid 重复：微信登录映射异常');
  }
  console.log('PASS 真机登录多用户隔离验证通过：' + real.length + ' 个微信 → ' + real.length + ' 个 userId');
})().then(function () {
  return store.close();
}).then(function () {
  process.exit(0);
}).catch(function (err) {
  console.error('FAIL ' + ((err && err.message) || err));
  store.close().then(function () { process.exit(1); });
});
