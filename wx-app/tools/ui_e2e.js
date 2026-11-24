#!/usr/bin/env node
/**
 * 小程序 UI 自动化（12 条关键流程）
 *
 * 为什么需要它
 * ------------
 * `tools/verify.py` 只做静态契约校验（页面在不在、接口有没有声明、图标类有没有定义），
 * `tools/render_preview.py` 只做静态渲染截图。两者都**不点击**。
 * 也就是说「页面能渲染」和「点下去链路通」之间一直有个缺口：
 * 某个 bindtap 写错函数名、某个页面 onLoad 里读了一个 undefined 字段、
 * 某个跳转路径拼错 —— 静态检查全绿，用户点一下就白屏。
 * 这个脚本补的就是那一层。
 *
 * 前置条件（缺一不可）
 * ------------------
 *   1. 微信开发者工具**窗口保持打开**（关掉窗口自动化端口就没了）
 *   2. 该项目的窗口处于当前激活状态
 *   3. 自动化端口已开启，两种方式任选：
 *        a) 工具里：设置 → 安全设置 → 服务端口 打开
 *        b) 命令行（顺序不能反，先 open 再 auto）：
 *             cli.bat open --project "<项目绝对路径>"
 *             cli.bat auto --project "<项目绝对路径>" --auto-port 9420
 *
 * 用法
 * ----
 *   cd wx-app/tools && npm install          # 首次
 *   node ui_e2e.js                          # 连 9420，不碰 ENV（跑当前编译产物）
 *   node ui_e2e.js --port 9421              # 指定端口
 *   node ui_e2e.js --mock                   # 临时把 config ENV 切 mock：关项目 → 重编译启动 → 跑完还原
 *   node ui_e2e.js --cli "D:/.../cli.bat"   # 显式指定开发者工具 cli（默认自动找安装路径）
 *
 * --mock 会先 `cli close` 再 `cli open`（触发重新编译）然后起自动化端口，因为 ENV 是
 * 编译期常量：connect 连到的旧实例永远是旧产物。跑完源码里的 ENV 会自动还原，
 * 并且会再重编译一次，不留 mock 包在开发者工具里。
 *
 * 退出码
 * ------
 *   0 全部通过 / 1 有流程失败 / 2 环境不通（不是代码问题，别当回归失败看）
 *
 * 刻意不接进 run_regression.sh：它依赖开发者工具 GUI，属于「有人值守的验收」，
 * 塞进门禁只会让 CI 永远红。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const automator = require('miniprogram-automator');

const ARGS = process.argv.slice(2);
const PORT = (function () {
  const i = ARGS.indexOf('--port');
  if (i > -1 && ARGS[i + 1]) return Number(ARGS[i + 1]);
  return 9420;
})();
const USE_MOCK = ARGS.indexOf('--mock') > -1;

const WX_ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(WX_ROOT, 'config', 'index.js');

/** 开发者工具 cli 路径：--cli 参数 > WX_DEVTOOLS_CLI > 常见安装位置 */
const CLI_PATH = (function () {
  const i = ARGS.indexOf('--cli');
  if (i > -1 && ARGS[i + 1]) return ARGS[i + 1];
  if (process.env.WX_DEVTOOLS_CLI) return process.env.WX_DEVTOOLS_CLI;
  const candidates = [
    'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat',
    'C:/Program Files/Tencent/微信web开发者工具/cli.bat',
    '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
  ];
  for (let k = 0; k < candidates.length; k += 1) {
    if (fs.existsSync(candidates[k])) return candidates[k];
  }
  return '';
})();
const ENV_MARK = '/* ui-e2e-temp */';

/**
 * 临时把 ENV 切成 mock。
 *
 * 小程序是编译期打包，没有 process.env 可用，所以只能在源码层面改。
 * 为了不留下「跑完忘了改回来，正式包连 mock」这种事故：
 *   - 改的那一行打上 ENV_MARK 标记
 *   - 每次启动先检查标记，有残留说明上次异常退出，先还原
 *   - finally 无条件还原
 */
function switchEnv(toMock) {
  if (!fs.existsSync(CONFIG_PATH)) return { skipped: true };
  const src = fs.readFileSync(CONFIG_PATH, 'utf8');
  const lineRe = /^const ENV = '(\w+)';([ \t]*\/\* ui-e2e-temp \*\/)?$/m;

  // 先清掉上次异常退出留下的标记
  if (src.indexOf(ENV_MARK) > -1) {
    fs.writeFileSync(CONFIG_PATH, src.replace(/[ \t]*\/\* ui-e2e-temp \*\//g, ''), 'utf8');
    console.log('  [注意] 发现上次运行残留的 ENV 标记，已先还原');
  }
  if (!toMock) return { skipped: true };

  const cur = src.match(lineRe);
  if (!cur) return { skipped: true, reason: '没找到 `const ENV = \'xxx\';` 这一行' };
  if (cur[1] === 'mock') return { skipped: true, reason: '当前已是 mock' };

  fs.writeFileSync(CONFIG_PATH, src.replace(lineRe, "const ENV = 'mock';" + ENV_MARK), 'utf8');
  return { original: cur[1] };
}

function restoreEnv(info) {
  if (!info || !info.original) return;
  try {
    const src = fs.readFileSync(CONFIG_PATH, 'utf8');
    fs.writeFileSync(CONFIG_PATH,
      src.replace(/^const ENV = 'mock';([ \t]*\/\* ui-e2e-temp \*\/)?$/m, "const ENV = '" + info.original + "';"),
      'utf8');
    console.log('  ENV 已还原为 ' + info.original);
  } catch (e) {
    console.error('  [严重] ENV 还原失败，请手动把 config/index.js 改回 ' + info.original);
  }
}

/** 流程之间传值用：比如先从首页拿到一个真实 goodsId，再进详情页。 */
const CACHE = {};

/** mock 模式专用端口：和手动开的 9420 分开，免得抢同一个会话 */
const MOCK_PORT = (function () {
  const i = ARGS.indexOf('--port');
  if (i > -1 && ARGS[i + 1]) return Number(ARGS[i + 1]);
  return 9430;
})();

/**
 * 调开发者工具 cli。
 *
 * 为什么不用 automator.launch：它在 Node 18.20+ 上直接 spawn `cli.bat` 会 EINVAL
 * （新版本禁止不经 shell 启动 .bat），报错是 "Failed to launch wechat web devTools"，
 * 看着像路径写错，其实是 Node 的安全限制。这里统一走 shell。
 */
function runCli(args, timeoutMs) {
  if (!CLI_PATH) return null;
  const quote = function (s) { return /[\s]/.test(String(s)) ? '"' + s + '"' : String(s); };
  const cmd = [quote(CLI_PATH)].concat(args.map(quote)).join(' ');
  try {
    return spawnSync(cmd, { shell: true, timeout: timeoutMs || 180000, encoding: 'utf8' });
  } catch (e) {
    return null;
  }
}

/**
 * 连上之后自检一次「跑的是不是旧编译产物」。
 *
 * 判断依据：mock 种子里 goodsId=1 一定存在，页面却报 notFound —— 只可能是还在跑旧的
 * prod 包（或 prod 后端不可达）。这条自检不是断言，只是把最难查的那种失败提前说清楚，
 * 免得后面 10 条流程莫名其妙地红。
 */
async function warnIfStaleBuild(mp) {
  try {
    const p = await mp.reLaunch('/pages/goods-detail/index?goodsId=1');
    await p.waitFor(1800);
    const d = await p.data();
    if (!d || d.loading !== false || !d.notFound) return;
    console.log('');
    console.log('  [警告] 连上的很可能是旧编译产物：mock 里 goodsId=1 存在，页面却报 notFound。');
    console.log('         close/open 是异步编译，auto 抢在前面就会连回旧运行时。手动跑这三步最稳：');
    console.log('           cli close --project "' + WX_ROOT.replace(/\\/g, '/') + '"');
    console.log('           cli open  --project "' + WX_ROOT.replace(/\\/g, '/') + '"   # 等 20 秒让编译跑完');
    console.log('           cli auto  --project "' + WX_ROOT.replace(/\\/g, '/') + '" --auto-port 9420');
    console.log('         然后 node ui_e2e.js（不带 --mock，直接连当前实例）');
    console.log('');
  } catch (e) { /* 自检本身失败不影响主流程 */ }
}

/** 连自动化端口，带重试：刚编译完的项目要一会儿才应答 */
async function connectWithRetry(port, tries, gapMs) {
  let lastErr = null;
  for (let i = 0; i < (tries || 1); i += 1) {
    try {
      return await automator.connect({ wsEndpoint: 'ws://127.0.0.1:' + port });
    } catch (e) {
      lastErr = e;
      await new Promise(function (r) { setTimeout(r, gapMs || 3000); });
    }
  }
  throw lastErr || new Error('connect 失败');
}

/**
 * 挨个候选端口试。
 * 为什么不只认 cli 报的端口：项目窗口已经持有自动化会话时，cli 会忽略 --auto-port，
 * 而且 close/open 之后会话可能被 IDE 重新挂回原端口，报出来的值不一定可靠。
 * 与其猜，不如把候选都试一遍——连上了就是对的。
 */
async function connectFirst(ports, triesEach, gapMs) {
  const uniq = ports.filter(function (p, i) { return p && ports.indexOf(p) === i; });
  let lastErr = null;
  for (let i = 0; i < uniq.length; i += 1) {
    try {
      const mp = await connectWithRetry(uniq[i], triesEach, gapMs);
      console.log('  自动化端口：' + uniq[i]);
      return mp;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('所有候选端口都连不上');
}

function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

/**
 * 让开发者工具按当前源码重新编译：关项目 → 打开（编译）→ 起自动化端口。
 * 返回实际自动化端口：cli 的 --auto-port 只是「期望值」，项目窗口已经有会话时
 * 它会直接复用原端口并在输出里回一个 autoPort，所以必须解析输出，不能假设。
 *
 * 注意这里的两次等待不是保险，是必须的：`open` 打印成功时只代表窗口起来了，
 * 编译还在后台跑。抢在编译完成前 auto/connect，连上的就是旧产物——
 * 表现为「源码明明改了，测试里还是老行为」，最难查。
 */
async function rebuildAndServe(port) {
  if (!CLI_PATH) return port;
  console.log('  正在让开发者工具重新编译（close → open → auto）…');
  runCli(['close', '--project', WX_ROOT], 60000);
  await delay(2000);
  runCli(['open', '--project', WX_ROOT], 180000);
  await delay(15000);
  const r = runCli(['auto', '--project', WX_ROOT, '--auto-port', String(port)], 120000);
  await delay(3000);
  const out = (r && (r.stdout || '')) || '';
  const m = out.match(/"autoPort"\s*:\s*(\d+)/);
  if (m) {
    const real = Number(m[1]);
    if (real !== port) console.log('  cli 实际给的自动化端口是 ' + real + '（' + port + ' 未被采用）');
    return real;
  }
  return port;
}


/**
 * 把 mock 身份切成「代管人」。
 *
 * 为什么需要：发货台 onLoad 里有一条守卫——非代管人会 redirectTo 工作台。
 * 守卫本身是对的，但测试如果直接用默认身份（店主）进去，量到的是工作台的 data，
 * 永远看不到发货台。所以先走一遍真实链路：店主生成邀请码 → 家人兑换 → 身份切换。
 *
 * 已代管则直接跳过（反复跑不会堆垃圾邀请码/成员）。
 */
async function ensureDelegateIdentity(mp) {
  const joinUrl = '/pages/mine/delegate-join/index';
  let join = await mp.reLaunch(joinUrl);
  await join.waitFor(1200);
  let jd = await join.data();
  if (jd && jd.current) return;

  const store = await mp.reLaunch('/pages/merchant/delegate/index');
  await store.waitFor(1500);
  await store.callMethod('onInvite');
  await store.waitFor(1200);
  const sd = await store.data();
  const code = sd && sd.invite && sd.invite.code;
  if (!code) throw new Error('生成邀请码失败：delegate 页拿不到 invite.code');

  join = await mp.reLaunch(joinUrl);
  await join.waitFor(1200);
  await join.callMethod('onInput', { detail: { value: code } });
  await join.callMethod('onSubmit');
  // 兑换成功的弹窗没有自动确认，但 mock 侧的身份标记在弹窗之前就已落盘，
  // 所以这里只要等接口回来即可，不需要模拟点「去发货」。
  await join.waitFor(1500);
}

/** 还原「非代管人」身份：不还原的话第二次跑时代管管理页会被守卫直接送去发货台。 */
async function revokeDelegateIdentity(mp) {
  const join = await mp.reLaunch('/pages/mine/delegate-join/index');
  await join.waitFor(1200);
  const d = await join.data();
  if (!d || !d.current) return;

  // onExit 里有 wx.showModal 确认框，自动化点不到弹窗：把 showModal 临时 mock 成「确认」。
  await mp.mockWxMethod('showModal', { confirm: true, cancel: false });
  try {
    await join.callMethod('onExit');
    await join.waitFor(1500);
  } finally {
    await mp.restoreWxMethod('showModal');
  }
}

/** 12 条流程。check 返回 falsy 即算该流程失败，返回值会打印出来便于定位。 */
const FLOWS = [
  { name: '首页', url: '/pages/home/index', check: function (d) { return d && (d.goods || d.list || d.banners || Object.keys(d).length > 3); } },
  { name: '分类页', url: '/pages/category/index', check: function (d) { return d && Object.keys(d).length > 2; } },
  { name: '商品列表', url: '/pages/goods-list/index', check: function (d) { return d && Object.keys(d).length > 2; } },
  {
    name: '商品详情',
    // 首页是沉浸式故事流，data 里没有商品数组；商品列表页才有。
    // 从列表页拿真实 goodsId，别硬编码：种子数据一改，硬编码就会走进 notFound，
    // 看着像页面坏了，其实是测试数据选错。
    setup: async function (mp) {
      const list = await mp.reLaunch('/pages/goods-list/index');
      await list.waitFor(1500);
      const ld = await list.data();
      const first = ((ld && ld.goods) || [])[0] || {};
      CACHE.goodsId = first.goodsId || 1;
      CACHE.skuId = (first.defaultSku && first.defaultSku.skuId) || '';
    },
    url: function () { return '/pages/goods-detail/index?goodsId=' + CACHE.goodsId; },
    // 详情页没有 goods 这个字段（把商品字段摊平到 data 顶层了），
    // 所以判「加载完成 + 没进 notFound/loadError + 拿到了名字和规格」。
    check: function (d) {
      const ok = d && d.loading === false && !d.notFound && !d.loadError && d.name && (d.skus || []).length > 0;
      // 顺手把真实 skuId 带出来给下一条「下单确认页」用
      if (ok && !CACHE.skuId) CACHE.skuId = d.skus[0].skuId;
      return ok;
    },
  },
  {
    name: '下单确认页',
    // 同样用真实 goodsId/skuId：假的 id 只会得到一个空页面，keys 照样超过 2，
    // 老写法「keys>2」就是这个坑——页面全空也能通过。
    url: function () {
      return '/pages/order-confirm/index?goodsId=' + CACHE.goodsId + '&skuId=' + CACHE.skuId + '&qty=1';
    },
    check: function (d) { return d && d.loading === false && (d.items || []).length > 0; },
  },
  { name: '订单列表', url: '/pages/order-list/index', check: function (d) { return d && Object.keys(d).length > 2; } },
  { name: '我的', url: '/pages/mine/index', check: function (d) { return d && Object.keys(d).length > 3; } },
  { name: '爱心页', url: '/pages/love/index', check: function (d) { return d && Object.keys(d).length > 2; } },
  { name: '消息中心', url: '/pages/message/index', check: function (d) { return d && Object.keys(d).length > 2; } },
  // —— plans/009 家人代管三屏：新增页面最容易出「跳转路径写错 / onLoad 读 undefined」 ——
  {
    name: '加入商家（代管）',
    url: '/pages/mine/delegate-join/index',
    check: function (d) {
      // 页面必须有输入框状态和「已在代管」判断位，两样缺一就说明 onLoad 没跑起来
      return d && ('code' in d) && ('current' in d);
    },
  },
  {
    name: '家人代管管理',
    // 只判字段存在会假通过：data 的默认值就带 members/canInvite，
    // 接口挂了页面 failed=true 也照样「通过」。必须连 loading/failed 一起看。
    url: '/pages/merchant/delegate/index',
    check: function (d) {
      return d && d.loading === false && d.failed === false && ('members' in d) && ('canInvite' in d);
    },
  },
  {
    name: '代管发货台',
    // 守卫会拦非代管人（redirectTo 工作台），所以先把身份切成代管人再进页面；
    // 跑完立刻还原，否则下次跑代管管理页又会被守卫送走。
    setup: ensureDelegateIdentity,
    teardown: revokeDelegateIdentity,
    url: '/pages/merchant/deliver/index',
    check: function (d) {
      return d && d.loading === false && d.failed === false && ('list' in d || 'orders' in d);
    },
  },
];

const INSTRUCTION = [
  '',
  '自动化端口连不上。这不是代码问题，是开发者工具没准备好。请按顺序做：',
  '',
  '  1. 打开微信开发者工具，导入项目：',
  '     ' + WX_ROOT.replace(/\\/g, '/'),
  '  2. 工具里打开：设置 → 安全设置 → 服务端口（打开）',
  '  3. 保持工具窗口开着，然后重跑本脚本。',
  '',
  '  命令行方式（顺序不能反，先 open 再 auto）：',
  '     cli.bat open --project "' + WX_ROOT.replace(/\\/g, '/') + '"',
  '     cli.bat auto --project "' + WX_ROOT.replace(/\\/g, '/') + '" --auto-port ' + PORT,
  '',
].join('\n');

(async function main() {
  console.log('小程序 UI 自动化 · 12 条关键流程');
  console.log('='.repeat(60));

  let envInfo = null;
  if (USE_MOCK) {
    envInfo = switchEnv(true);
    console.log('  ENV 已临时切到 mock' + (envInfo.skipped ? '（' + (envInfo.reason || '无需切换') + '）' : ''));
  }

  let mp = null;
  const results = [];
  const consoleErrors = [];

  try {
    try {
      if (USE_MOCK) {
        /*
         * mock 模式为什么必须重编译，而不是直接 connect：
         * config/index.js 的 ENV 是编译期常量，改源码之后不重新编译就不生效。
         * 而 connect 连的是「已经在跑的那个实例」——它还是改之前编译的产物，
         * 于是页面照旧请求真实后端，拿不到数据 → 一堆看着莫名其妙的 FAIL。
         * （踩过：mock 路由明明加了、判断也改了，测试照样红，白查半小时。）
         */
        const realPort = await rebuildAndServe(MOCK_PORT);
        mp = await connectFirst([realPort, MOCK_PORT, 9420, 9421], 8, 3000);
        console.log('  已按 mock 源码重新编译并连上');
        await warnIfStaleBuild(mp);
      } else {
        mp = await connectWithRetry(PORT, 1, 0);
      }
    } catch (e) {
      console.error(INSTRUCTION);
      console.error('  原始错误：' + e.message);
      restoreEnv(envInfo);
      process.exit(2);
    }

    // 页面里的 console.error 是白屏的前兆：onLoad 抛异常通常只留一条 error
    if (mp.on) {
      mp.on('console', function (msg) {
        if (msg && msg.type === 'error') {
          consoleErrors.push(String((msg.args || []).join(' ')).slice(0, 160));
        }
      });
    }

    // 刚 connect 上时 IDE 往往还在编译项目，直接 reLaunch 会「等不到 automator 响应」超时。
    // 先轮询 currentPage() 证明小程序一侧已能应答，再开始跑流程。
    let ready = false;
    for (let i = 0; i < 15; i += 1) {
      try {
        const cur = await mp.currentPage();
        if (cur) { ready = true; break; }
      } catch (e) { /* 还没就绪，继续等 */ }
      await new Promise(function (r) { setTimeout(r, 2000); });
    }
    if (!ready) console.log('  [注意] 就绪探测 30 秒未成功，仍然继续尝试');

    for (let i = 0; i < FLOWS.length; i += 1) {
      const f = FLOWS[i];
      const label = '流程 ' + String(i + 1).padStart(2, '0') + ' ' + f.name;
      const before = consoleErrors.length;
      let ok = false;
      let detail = '';
      try {
        let page = null;
        // setup 必须在前：url 可能是函数，要靠 setup 里探到的真实 goodsId / skuId 拼出来。
        // 顺序反了就会拿空 id 去请求，页面走 notFound，看着像详情页坏了。
        if (f.setup) await f.setup(mp);
        const url = typeof f.url === 'function' ? f.url() : f.url;
        // 首条容易撞上编译尾期，失败就再等一轮重试一次
        for (let attempt = 0; attempt < 2 && !page; attempt += 1) {
          try {
            page = await mp.reLaunch(url);
          } catch (e) {
            if (attempt === 1) throw e;
            await new Promise(function (r) { setTimeout(r, 3000); });
          }
        }
        await page.waitFor(1200);
        const d = await page.data();
        const res = f.check(d);
        if (res) {
          ok = true;
          detail = 'keys=' + Object.keys(d || {}).length;
        } else {
          // 失败时把状态位一起打出来，只给一串 key 名很难判断是「页面坏了」还是「数据没到」
          const hint = {};
          ['loading', 'notFound', 'loadError', 'failed', 'offline', 'error'].forEach(function (k) {
            if (d && Object.prototype.hasOwnProperty.call(d, k)) hint[k] = d[k];
          });
          detail = '校验未通过 keys=' + JSON.stringify(Object.keys(d || {}).slice(0, 8)) +
            ' 状态=' + JSON.stringify(hint);
        }
        const errs = consoleErrors.slice(before);
        if (ok && errs.length) {
          ok = false;
          detail = 'console.error：' + errs[0];
        }
      } catch (e) {
        detail = e.message;
      }
      // 收尾失败不改变本条结论，但要把话说明白，免得下次跑出「莫名其妙」的失败
      if (f.teardown) {
        try {
          await f.teardown(mp);
        } catch (e) {
          detail += '（收尾未完成：' + e.message + '）';
        }
      }
      results.push({ label: label, ok: ok, detail: detail });
      console.log('  ' + (ok ? '[PASS] ' : '[FAIL] ') + label + (ok ? '  ' + detail : '  → ' + detail));
    }
  } finally {
    restoreEnv(envInfo);
    if (mp) { try { await mp.disconnect(); } catch (e) { /* 收尾失败不影响结论 */ } }
    // 源码已还原成 prod，再编译一次，别让开发者工具里留着一个连 mock 的包
    if (USE_MOCK) await rebuildAndServe(MOCK_PORT);
  }

  const pass = results.filter(function (r) { return r.ok; }).length;
  const fail = results.length - pass;
  console.log('='.repeat(60));
  console.log((fail === 0 ? '全部通过 ✅' : '存在失败 ❌') + '  共 ' + results.length + ' 条流程（通过 ' + pass + ' / 失败 ' + fail + '）');
  if (consoleErrors.length) {
    console.log('页面 console.error 汇总：');
    consoleErrors.slice(0, 10).forEach(function (e) { console.log('  - ' + e); });
  }
  process.exit(fail === 0 ? 0 : 1);
})().catch(function (e) {
  console.error('脚本异常：' + (e && e.stack));
  process.exit(1);
});
