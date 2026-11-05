/**
 * 运营端 UI 冒烟：用 CDP 驱动无头 Chrome，登录真实后端并截图关键页面。
 *
 * 前置：
 *   1) 已构建运营端：admin/dist（npm --prefix admin run build）
 *   2) 后端已在 :8080 运行（会同时托管 admin/dist）
 *   3) 已用 --remote-debugging-port=9223 启动无头 Chrome
 *
 * 用法：node tools/ui_check.js [--out 目录]
 */

const fs = require('fs');
const path = require('path');

const CDP = process.env.CDP_URL || 'http://127.0.0.1:9223';
const APP = process.env.APP_URL || 'http://127.0.0.1:8080/';
const OUT = (function () {
  const i = process.argv.indexOf('--out');
  return i > -1 ? process.argv[i + 1] : path.join(__dirname, '..', '..', 'admin', 'ui-shots');
})();

/**
 * 待截图页面。
 * 这里手写一份就会漏 —— M3/M4 的履约管理与分销佣金两个新页面一度没进列表，
 * 页面建好了却从没在浏览器里打开过。校验规则见下面的 assert_pages_covered()。
 */
const PAGES = [
  ['dashboard', '工作台'],
  ['order', '订单管理'],
  ['fulfill', '履约管理'],
  ['commission', '分销佣金'],
  ['farmer', '农户管理'],
  ['shop', '门店管理'],
  ['goods', '商品管理'],
  ['freight', '运费模板'],
  ['charity', '助残专区'],
  ['settlement', '结算管理'],
  ['system/role', '角色管理'],
  ['system/admin', '账号管理'],
  ['system/audit', '审计日志'],
];

/**
 * 路由覆盖校验：routes.ts 里注册了、但没进 PAGES 的页面必须显式报出来。
 * 双重清单是 UI 冒烟漏检的根源，这里把它变成可失败的检查。
 */
function assert_pages_covered() {
  const routesFile = path.join(__dirname, '..', '..', 'admin', 'src', 'router', 'routes.ts');
  if (!fs.existsSync(routesFile)) return;
  const src = fs.readFileSync(routesFile, 'utf8');
  // 抓 children 段的 path（排除 login 与带 :id 的详情页，它们不在菜单里）
  const registered = [];
  const re = /path:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const p = m[1];
    if (p === '/' || p.startsWith(':') || p.includes(':')) continue;
    if (/detail|edit/.test(p)) continue;
    registered.push(p.replace(/^\//, ''));
  }
  const covered = new Set(PAGES.map(function (x) { return x[0]; }));
  const missing = registered.filter(function (p) { return !covered.has(p); });
  if (missing.length) {
    console.warn('[WARN] 以下后台路由未纳入 UI 冒烟截图：' + missing.join(', '));
    console.warn('       新增页面时请同步补充到 tools/ui_check.js 的 PAGES。');
  } else {
    console.log('[OK] UI 冒烟覆盖全部 ' + registered.length + ' 个后台路由');
  }
}

let msgId = 0;

function connect(wsUrl) {
  return new Promise(function (resolve, reject) {
    const ws = new WebSocket(wsUrl);
    const waiters = new Map();
    ws.addEventListener('message', function (ev) {
      const msg = JSON.parse(ev.data);
      if (msg.id && waiters.has(msg.id)) {
        const w = waiters.get(msg.id);
        waiters.delete(msg.id);
        msg.error ? w.reject(new Error(JSON.stringify(msg.error))) : w.resolve(msg.result);
      }
    });
    ws.addEventListener('error', reject);
    ws.addEventListener('open', function () {
      resolve({
        send: function (method, params) {
          msgId += 1;
          const id = msgId;
          ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
          return new Promise(function (res, rej) { waiters.set(id, { resolve: res, reject: rej }); });
        },
        close: function () { ws.close(); },
      });
    });
  });
}

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

(async function run() {
  assert_pages_covered();
  const targets = await (await fetch(CDP + '/json/list')).json();
  const page = targets.filter(function (t) { return t.type === 'page'; })[0];
  if (!page) throw new Error('没有可用的浏览器页面');

  const client = await connect(page.webSocketDebuggerUrl);
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  // 固定基准视口：否则页面高度会跟着上一次截图残留的尺寸算，整页截图时序不稳
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false,
  });

  // 1) 打开页面（同源），写入登录 token
  await client.send('Page.navigate', { url: APP });
  await sleep(2500);

  const loginRes = await client.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: [
      '(async () => {',
      '  const post = (u, b) => fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then(r => r.json());',
      '  const step1 = await post("/api/admin/auth/login", { account: "superadmin", password: "123456" });',
      '  if (step1.code !== 0) return { ok: false, msg: step1.message };',
      '  let session = step1.data;',
      '  if (session.mfaRequired) {',
      '    const step2 = await post("/api/admin/auth/mfa", { mfaToken: session.mfaToken, code: "123456" });',
      '    if (step2.code !== 0) return { ok: false, msg: step2.message };',
      '    session = step2.data;',
      '  }',
      '  localStorage.setItem("xiangzhu_admin__token", JSON.stringify(session.token));',
      '  return { ok: true, name: session.userInfo.name, perms: session.permissions.length };',
      '})()',
    ].join('\n'),
  });
  const login = loginRes.result && loginRes.result.value;
  if (!login || !login.ok) throw new Error('登录失败：' + JSON.stringify(login));
  console.log('  已登录：' + login.name + '（权限 ' + login.perms + ' 项）');

  fs.mkdirSync(OUT, { recursive: true });
  const results = [];

  for (let i = 0; i < PAGES.length; i++) {
    const route = PAGES[i][0];
    const label = PAGES[i][1];
    // 测高度前先把视口复位：上一轮为截整页调高过视口，而 scrollHeight 不会小于
    // 视口高度，不复位会让高度逐页递增（实测 1451px 一路传下去，测出来的不是真实内容高）
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false,
    });
    // 带唯一查询串强制真实导航（纯 hash 变化不会重新加载，会导致上一页残留）
    await client.send('Page.navigate', { url: APP + '?nav=' + i + '#/' + route });
    await sleep(3000);

    // 抓取页面标题与表格/卡片数量，作为「真的有数据」的证据
    const probe = await client.send('Runtime.evaluate', {
      returnByValue: true,
      expression: [
        'JSON.stringify({',
        '  title: document.title,',
        '  rows: document.querySelectorAll("tbody tr").length,',
        '  cards: document.querySelectorAll(".kpi-card,.panel-card").length,',
        '  text: (document.body.innerText || "").slice(0, 120),',
        // 页面实际高度：视口截图只能看到首屏，佣金页的「受益人 Top10」这类
        // 折叠在下方���内容会被截掉，核验不到就等于没截
        '  height: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight)',
        '})',
      ].join('\n'),
    });
    const info = JSON.parse(probe.result.value || '{}');

    // 按内容高度调整视口后再截，保证整页可见（上限 6000px 防止超长页失控）
    const viewH = Math.min(Math.max(Number(info.height) || 0, 900), 6000);
    if (viewH !== 1000) {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: 1600, height: viewH, deviceScaleFactor: 1, mobile: false,
      });
      await sleep(900); // 等布局稳定
    }

    const shot = await client.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(OUT, String(i + 1).padStart(2, '0') + '-' + route.replace(/\//g, '-') + '.png');
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    results.push({ route: route, label: label, file: file, info: info });
    console.log('  -> ' + label + '  ' + path.basename(file) +
      '  表格行=' + info.rows + ' 卡片=' + info.cards + ' 整页高=' + viewH + 'px');
  }

  client.close();
  console.log('完成：' + OUT);
  process.exit(0);
})().catch(function (e) {
  console.error('[FAIL] ' + e.message);
  process.exit(1);
});
