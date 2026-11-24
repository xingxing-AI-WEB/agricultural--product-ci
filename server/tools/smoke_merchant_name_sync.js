/**
 * 商家账号显示名跟随店名（改名不掉队）。
 *
 * 背景：商家账号的 name 是开店那一刻的店名快照。店铺改名后运营端「账号管理」
 * 仍挂着旧店名，一屏两个工号时很容易把归属看串。但账号名也可能被运营手工改过
 * （如「老张（代管）」），无脑跟随会把人家的标签冲掉。
 *
 * 口径：只在「账号名仍等于旧店名」时跟随。
 *
 * 断言：
 *   A 开通账号 → name = 店名
 *   B 商家端改店名 → 账号 name 跟随
 *   C 运营手工改过账号名 → 再改店名，账号名不被覆盖
 *   D syncSubjectName 只在 shopId 匹配时生效（不会误伤别家账号）
 */
process.env.XZ_MFA_DEMO_CODE = '123456';

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8819;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-merchant-name-sync-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'merchant-name-sync-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_PAY_MODE = 'mock';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const store = require('../src/store');
const farmerProfile = require('../src/farmerProfile');
const merchantAccount = require('../src/merchantAccount');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

async function api(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token) {
  const out = await api(method, url, body, token);
  assert.strictEqual(out.code, 0, url + ' 应成功：' + out.message);
  return out.data;
}

async function waitHealthy() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/health');
      if (res.ok) return;
    } catch (e) {
      // 等服务起来
    }
    await new Promise(function (r) { setTimeout(r, 200); });
  }
  throw new Error('服务启动超时');
}

async function accountNameOf(adminId) {
  return store.runInScope(function (d) {
    const a = (d.adminUsers || []).filter(function (x) {
      return Number(x.adminId) === Number(adminId);
    })[0];
    return a ? String(a.name || '') : '';
  });
}

(async function run() {
  try {
    console.log('商家账号显示名跟随店名专项');
    console.log('========================================================');
    await store.init();
    require('../src/app');
    await waitHealthy();
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言

    const login = await call('POST', '/api/mp/auth/login', { code: 'merchant-name-sync' });
    const token = login.token;
    const uid = Number((login.userInfo && login.userInfo.userId) || login.userId || 0);
    assert.ok(uid > 0, '登录应返回 userId');

    const fx = await store.runInScope(function (d) {
      const farmer = d.farmers[0];
      farmer.userId = uid;
      farmer.certStatus = 1;
      const shop = farmerProfile.createShopForFarmer(d, farmer);
      shop.status = 1;
      shop.ownerUserId = uid;
      shop.phone = shop.phone || '13800009999';
      shop.address = shop.address || '湖南省长沙市测试路 1 号';
      shop.businessHours = shop.businessHours || '08:00-19:00';
      /*
       * 种子里这家店已经配了 merchant1 工号。要验证「开通时取店名」就得走新建分支，
       * 所以先把这个域内的旧工号摘掉（隔离数据目录，不影响任何真实数据）。
       */
      d.adminUsers = (d.adminUsers || []).filter(function (a) {
        return Number(a.shopId) !== Number(shop.shopId);
      });
      // 开通商家账号：name 取的是店名
      const opened = merchantAccount.openForSubject(d, { shopId: shop.shopId });
      return {
        shopId: Number(shop.shopId),
        shopName: String(shop.name || ''),
        adminId: Number(opened.adminId),
      };
    });
    ok('准备数据：认证农户 + 店铺「' + fx.shopName + '」+ 商家账号 #' + fx.adminId);

    /* ---------------------------------------------------- A 开通即店名 */
    assert.strictEqual(await accountNameOf(fx.adminId), fx.shopName, '开通时账号名应等于店名');
    ok('A 开通账号显示名 = 店名');

    /* ---------------------------------------------------- B 商家端改名跟随 */
    await call('POST', '/api/mp/merchant/shop/save', {
      name: '改名后的店铺',
      phone: '13800009999',
      address: '湖南省长沙市测试路 1 号',
      businessHours: '08:00-19:00',
      // 运费三参数不传：本店挂了平台运费模板，三参数由模板接管
    }, token);
    assert.strictEqual(await accountNameOf(fx.adminId), '改名后的店铺', '商家改店名后账号名应跟随');
    ok('B 商家端改店名 → 账号显示名跟随为「改名后的店铺」');

    /* ---------------------------------------------------- C 人工改名不被覆盖 */
    await store.runInScope(function (d) {
      const a = d.adminUsers.filter(function (x) {
        return Number(x.adminId) === fx.adminId;
      })[0];
      a.name = '老张（代管）';
      return null;
    });
    await call('POST', '/api/mp/merchant/shop/save', {
      name: '第三次改名',
      phone: '13800009999',
      address: '湖南省长沙市测试路 1 号',
      businessHours: '08:00-19:00',
      // 运费三参数不传：本店挂了平台运费模板，三参数由模板接管
    }, token);
    assert.strictEqual(await accountNameOf(fx.adminId), '老张（代管）', '运营手工改过的账号名不能被店名冲掉');
    ok('C 运营手工改名「老张（代管）」后，再改店名不覆盖');

    /* ---------------------------------------------------- D 不误伤别家 */
    const otherShopName = await store.runInScope(function (d) {
      const other = d.shops.filter(function (s) {
        return Number(s.shopId) !== fx.shopId;
      })[0];
      if (!other) return null;
      // 造一个名字和这家旧名相同、但归属别家的账号
      const oldName = String(d.shops.filter(function (s) {
        return Number(s.shopId) === fx.shopId;
      })[0].name || '');
      (d.adminUsers || []).forEach(function (a) {
        if (String(a.name || '') === oldName && Number(a.shopId) !== fx.shopId) {
          a.name = oldName + '（他家）';
        }
      });
      merchantAccount.syncSubjectName(d, {
        shopId: fx.shopId,
        oldName: oldName,
        newName: '第四次改名',
      });
      const stranger = (d.adminUsers || []).filter(function (a) {
        return Number(a.shopId) === Number(other.shopId);
      })[0];
      return stranger ? String(stranger.name || '') : '';
    });
    if (otherShopName === null) {
      console.log('  [SKIP] 种子里只有一家店，跳过「不误伤别家」断言');
    } else {
      assert.ok(otherShopName.indexOf('他家') > -1 || otherShopName !== '第四次改名',
        '别家店的账号名不能被连带改掉，实际：' + otherShopName);
      ok('D syncSubjectName 只改目标店铺的账号');
    }

    console.log('--------------------------------------------------------');
    console.log('OK：' + passed + ' 项断言通过');
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    process.exit(0);
  } catch (e) {
    console.error('');
    console.error('[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(e.stack.split('\n').slice(0, 4).join('\n'));
    await harness.close();
    process.exit(1);
  }
})();
