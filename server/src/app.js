/**
 * 乡善集 · 后端服务入口
 *
 * 特点：
 * - 零 npm 依赖（只用 Node 内置模块），clone 下来 `node src/app.js` 就能跑
 * - 同时服务小程序端 `/api/mp/*` 与运营端 `/api/admin/*`
 * - 统一响应体 {code, message, data, traceId}；业务错误 HTTP 200 + 业务 code
 * - 权限在服务端二次校验（前端隐藏按钮不算安全）
 *
 * 环境变量：
 *   PORT                监听端口（默认 8080，与运营端 vite proxy target 一致）
 *   XZ_DATA_DIR         数据目录（默认 server/data）
 *   XZ_JWT_SECRET       JWT 密钥（生产必须设置）
 *   WX_APPID/WX_SECRET  微信小程序 appid/secret；配置后 code2session 走真实微信接口
 *   XZ_DEMO_AUTO_SHIP   演示用「支付 60s 自动发货」，生产置 false
 *   XZ_DEMO_AUTO_CERT   演示用「认证提交 20s 自动过审」，生产置 false
 */

const http = require('http');
const store = require('./store');
const auth = require('./auth');
const sweep = require('./sweep');
const util = require('./util');
const adminRules = require('./adminRules');
// 代管人授权层（plans/009）：默认拒绝，只放行发货链路
const delegateGuard = require('./delegateGuard');
const staticServer = require('./static');
const scope = require('./scope');
const logger = require('./logger');
const { ok, fail, readBody, readRawBody, parseQuery, corsHeaders, bizError } = require('./http');
const { receiveToFile } = require('./streamUpload');
const { receiveMultipart } = require('./streamMultipart');
const upload = require('./upload');
const requestGate = require('./requestGate');
const uploadGate = require('./uploadGate');
const uploadLimits = require('./uploadLimits');
const fundLock = require('./fundLock');
const writeLock = require('./writeLock');
const staticGate = require('./staticGate');
const requestMeta = require('./requestMeta');
const oss = require('./oss');
const mediaSign = require('./mediaSign');

if (process.env.NODE_ENV === 'production' && store.driverName === 'json' &&
    String(process.env.XZ_ALLOW_JSON_PROD || '').toLowerCase() !== 'true') {
  console.error('[fatal] 生产环境禁止 DB_DRIVER=json（不支持事务/唯一约束/并发原子性）。请使用 MySQL。');
  process.exit(1);
}

/**
 * 资金写操作路径：这些 POST 在 readScope 之前拿全局资金锁。
 * 读接口不加锁；GET 永远不写资金。
 */
const FUND_LOCK_RE = /^\/api\/(?:mp\/(?:order|payment|love|distribute|fulfill|exposure|merchant\/refund)|admin\/(?:finance|settlement|settlement-config|love|payment|order|duration|exposure-order))\//;

/** 先写锁后资金锁；两种锁使用独立队列，禁止反向获取 */
async function acquireRequestLocks(needWrite, needFund) {
  let releaseWrite = null;
  let releaseFund = null;
  try {
    if (needWrite) releaseWrite = await writeLock.acquire(writeLock.LOCK_NAME, 30);
    if (needFund) releaseFund = await fundLock.acquire(fundLock.LOCK_NAME, 15);
    return async function releaseRequestLocks() {
      if (releaseFund) await releaseFund();
      if (releaseWrite) await releaseWrite();
    };
  } catch (e) {
    if (releaseFund) await releaseFund();
    if (releaseWrite) await releaseWrite();
    throw e;
  }
}

/** 后台/启动写作用域：与 API 写请求共用全局写锁 */
async function runWriteScope(fn) {
  const release = await writeLock.acquire(writeLock.LOCK_NAME, 30);
  try {
    return await store.runInScope(fn);
  } finally {
    await release();
  }
}

/** raw 二进制请求体的路由（路径 → 体积上限）：视频上传不走 JSON，base64 太浪费 */
const RAW_BODY_ROUTES = {
  'POST /api/admin/upload/video': uploadLimits.MAX_VIDEO_BYTES,
  'POST /api/admin/upload/goods-video': uploadLimits.MAX_VIDEO_BYTES,
  'POST /api/admin/story-videos/upload': uploadLimits.MAX_VIDEO_BYTES,
  'POST /api/mp/upload/goods-video': uploadLimits.MAX_VIDEO_BYTES,
  /*
   * 分片上传（视频管线 v2）：每片只有 CHUNK_SIZE=4MB，这里放 8MB 留余量。
   * 注意它**不走流式落盘**（见 STREAM_BODY_ROUTES 未列此项）：
   * uploadChunk.js 要求 ctx.body 是完整 Buffer 才能写片，分片本身就是内存上界，
   * 走 receiveToFile 反而要再读回 Buffer，没有收益。
   */
  'POST /api/admin/upload/video/part': 8 * 1024 * 1024,
  'POST /api/mp/payment/wechat/notify': 256 * 1024,
  'POST /api/mp/payment/wechat/refund-notify': 256 * 1024,
  'POST /api/mp/logistics/kuaidi100/callback': 256 * 1024,
};

/**
 * 走「流式落盘」的 raw 路由（2026-11-26，P1 + 待办 ①）。
 *
 * 这些路由的请求体只可能是大视频：改成边收边写临时文件，内存恒定在一个 chunk。
 *
 * 商家端 `POST /api/mp/upload/goods-video` 走 multipart/form-data，
 * 由 streamMultipart 做流式边界解析（不再需要完整 Buffer 做 indexOf）——
 * 这是原 P1 唯一没覆盖的上传路径，本轮补齐。
 *
 * 支付/物流回调不在此列 —— 它们是小 JSON，readRawBody 的 Buffer 语义更简单。
 *
 * 业务处理器通过 ctx.body 拿到 { path, bytes, sha256, name, cleanup }，
 * 由 app.js 在请求结束时统一 cleanup（无论成功失败）。
 */
const STREAM_BODY_ROUTES = {
  'POST /api/admin/upload/video': 'raw',
  'POST /api/admin/upload/goods-video': 'raw',
  'POST /api/admin/story-videos/upload': 'raw',
  'POST /api/mp/upload/goods-video': 'multipart',
};

/**
 * 审计日志的真实来源信息回填。
 *
 * 业务代码（农户/商品/结算等）只负责写“发生了什么”，不应该知道 HTTP 细节；
 * 请求结束时由这里统一把本次新增日志的 IP / 地点补成真实值。
 * 这样既不用改几十处 writeOperationLog 调用，也不会再出现写死的长沙地址。
 */
function maxLogId(list) {
  return (list || []).reduce(function (max, row) {
    return Math.max(max, Number(row && row.id) || 0);
  }, 0);
}

function stampRequestLogs(d, req, auditFrom, materialFrom) {
  if (!d) return;
  const ip = requestMeta.clientIp(req);
  const location = requestMeta.locationOf(req, ip);
  const stamp = function (row) {
    if (!row) return;
    row.ip = ip;
    row.location = location;
  };
  (d.auditLogs || []).forEach(function (row) {
    if (Number(row.id) > auditFrom) stamp(row);
  });
  (d.materialLogs || []).forEach(function (row) {
    if (Number(row.id) > materialFrom) stamp(row);
  });
}


const routes = Object.assign(
  {},
  require('./routes/mp.home'),
  require('./routes/mp.goods'),
  require('./routes/mp.trade'),
  require('./routes/mp.account'),
  require('./routes/mp.farmer'),
  require('./routes/mp.shop'),
  require('./routes/mp.fulfill'),
  require('./routes/mp.distribute'),
  require('./routes/mp.poster'),
  require('./routes/mp.track'),
  require('./routes/mp.settlement'),
  require('./routes/mp.love'),
  require('./routes/mp.care'),
  require('./routes/mp.cert'),
  require('./routes/mp.medal'),
  require('./routes/mp.merchant'),
  // 内容运营配置下发（M29 启动页 / M47 证书 / M52 开屏活动位）
  require('./routes/mp.content'),
  // 协议同意（2026-12-10）：微信隐私强校验接口的「同意 / 查状态 / 撤回」闭环
  require('./routes/mp.agreement'),
  // 商家代管（plans/009）：单独成文件，避免 mp.merchant.js 继续膨胀
  require('./routes/mp.delegate'),
  require('./routes/mp.logistics'),
  require('./routes/admin')
);

const PORT = parseInt(process.env.PORT, 10) || 8080;
const START_AT = Date.now();

/**
 * 构建版本号：优先取部署注入的 XZ_BUILD_SHA，其次读 git，最后回落 1.0.0。
 * 硬编码 '1.0.0' 让「线上跑的到底是不是新代码」无法验证——这是上线验收的硬需求。
 */
const BUILD_VERSION = (function () {
  const env = String(process.env.XZ_BUILD_SHA || '').trim();
  if (env) return env.slice(0, 12);
  try {
    return require('child_process').execSync('git rev-parse --short HEAD', {
      cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000,
    }).toString().trim() || '1.0.0';
  } catch (e) {
    return '1.0.0';
  }
})();

function newTraceId() {
  return String(Date.now()).slice(-8) + Math.random().toString(36).slice(2, 6);
}

/**
 * 500 文案策略：生产只给固定文案 + 编号，细节去日志里查；非生产保留原始信息。
 * 原来直接把 e.message 回传，会把 SQL 语句、服务器路径、上游返回体一起送到客户端。
 */
function internalErrorText(traceId, detail) {
  if (process.env.NODE_ENV === 'production') {
    return '服务器内部错误，请稍后重试（编号 ' + traceId + '）';
  }
  return '服务器内部错误：' + (detail || 'unknown');
}

/** 每个请求的上下文（d 来自请求级数据快照） */
function buildContext(req, url, body, d) {
  const ctx = {
    req: req,
    method: req.method,
    path: url.pathname,
    query: parseQuery(url.search),
    body: body || {},
    headers: req.headers,
    d: d,
    user: null,
    admin: null,
    save: function () {}, // 写回由请求结束时的作用域提交负责
  };
  // GET 用 query；POST/PUT 用 body；两者合并后再补 query（便于 POST 带查询参数）
  // raw 二进制（视频上传）不进 q：Buffer 的索引属性会被展开成几千万个键。
  // 流式落盘产物（{ path, bytes, sha256, cleanup }）同理不能合并进 q。
  const isStaged = !!(ctx.body && ctx.body.path && typeof ctx.body.cleanup === 'function');
  if (isStaged) {
    /*
     * 2026-11-26（code-review 修复）：流式 multipart 解析出的文本字段
     * （如 name）确实要合并进 q —— 原来只保留 ctx.query，file.fields 被丢弃，
     * 注释与实现不符，客户端把 name 放在表单字段里会静默失效。
     * 只合并解析出的 fields（白名单式的小对象），不合并文件段的其它内部属性。
     */
    ctx.q = Object.assign({}, ctx.query, ctx.body.fields || {});
  } else if (Buffer.isBuffer(ctx.body)) {
    ctx.q = Object.assign({}, ctx.query);
  } else {
    ctx.q = Object.assign({}, ctx.query, ctx.body);
  }
  return ctx;
}

function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  } catch (e) {
    return fail(res, 40000, '非法请求地址', 400);
  }

  // 记录请求来源，供 corsHeaders 做白名单回显（未配置白名单时忽略）
  res.__reqOrigin = req.headers.origin || '';
  // 客户端可能把响应里的签名 URL 原样回传；入库前统一剥离 exp/sig
  url.searchParams.forEach(function (v, k) {
    const stripped = mediaSign.stripSignature(v);
    if (stripped !== v) url.searchParams.set(k, stripped);
  });
  // 所有响应统一带 CORS 头（含健康检查/静态/错误）；send() 里的 writeHead 不会覆盖已设置的 Allow-Origin。
  const cors = corsHeaders(req.headers.origin);
  Object.keys(cors).forEach(function (h) { res.setHeader(h, cors[h]); });

  // CORS 预检：corsHeaders 已统一为 (origin) 签名，这里直接传当前请求 Origin
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req.headers.origin));
    return res.end();
  }

  /*
   * 公开健康检查：只报存活 + 版本。
   * 原响应把 store/表行数/OSS bucket/支付配置/内存明细全给未鉴权的任何人，
   * 等于把攻击者的侦察清单送到手上。明细搬到 /api/health/detail（需令牌）。
   */
  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      code: 0,
      message: 'ok',
      data: {
        status: 'ok',
        version: BUILD_VERSION,
        time: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      },
    }));
    return;
  }

  /*
   * 内部健康明细：必须带 x-health-token。
   * XZ_HEALTH_TOKEN 未配置时一律 401 —— 不能因为"没配"就退化成公开端点。
   */
  if (url.pathname === '/api/health/detail') {
    const expectToken = String(process.env.XZ_HEALTH_TOKEN || '').trim();
    const gotToken = String(req.headers['x-health-token'] || '').trim();
    if (!expectToken || gotToken !== expectToken) {
      fail(res, 40102, '未授权', 401);
      return;
    }
    return Promise.all([
      store.counts(),
      // ?fresh=1 跳过 60s 缓存，供压测 / 排障取实时值；常规监控走缓存避免自我压测
      (url.searchParams.get('fresh') === '1'
        ? require('./capacityGuard').inspect(store)
        : require('./capacityGuard').cached(store)),
      Promise.resolve(store.cacheStats ? store.cacheStats() : { enabled: false }),
      Promise.resolve(requestGate.stats()),
      Promise.resolve(writeLock.stats()),
      Promise.resolve(fundLock.stats()),
    ]).then(function (r) {
      const c = r[0] || {};
      const cap = r[1] || {};
      const snapshotCache = r[2] || { enabled: false };
      const gate = r[3] || {};
      const payCfg = require('./config').payment;
      const mem = process.memoryUsage();
      ok(res, {
        status: 'ok',
        version: BUILD_VERSION,
        store: store.driverName,
        uptimeSec: Math.round((Date.now() - START_AT) / 1000),
        goods: c.goods,
        orders: c.orders,
        wxLogin: auth.wxConfigured ? 'wechat-code2session' : 'demo-openid',
        payment: {
          mode: String(payCfg.mode || 'mock'),
          providerMode: String(payCfg.wechat.mode || 'direct'),
          configured: require('./wechatPay').credentialsReady(payCfg.wechat),
        },
        logistics: {
          mode: String(process.env.XZ_LOGISTICS_VERIFY_MODE || 'format'),
          provider: String(process.env.XZ_LOGISTICS_PROVIDER || 'kuaidi100'),
          configured: !!(process.env.KD100_CUSTOMER && process.env.KD100_KEY),
          required: process.env.XZ_LOGISTICS_PROVIDER_REQUIRED === 'true',
        },
        memoryMB: Math.round(mem.rss / 1048576),
        heapUsedMB: Math.round(mem.heapUsed / 1048576),
        storage: {
          driver: oss.enabled() ? 'oss' : 'local',
          bucket: oss.enabled() ? oss.BUCKET : '',
          endpoint: oss.enabled() ? oss.ENDPOINT : '',
        },
        capacity: {
          supported: cap.supported,
          level: cap.level,
          snapshotRowsPerRequest: cap.snapshotRows,
          tables: cap.tables,
          warnings: cap.warnings,
        },
        snapshotCache: snapshotCache,
        requestGate: gate,
        uploadGate: uploadGate.stats(),
        staticGate: staticGate.stats(),
        writeLock: r[4] || {},
        fundLock: r[5] || {},
        /*
         * 分片上传目录占用（问题：续传窗口 24h 后 .chunks 会累积半截文件）。
         * 挂进 /api/health 是为了让 ops_monitor 不用另开接口就能巡检到磁盘水位，
         * 超阈值时经 XZ_ALERT_WEBHOOK 推钉钉/企业微信告警。
         */
        uploadChunks: (function () {
          try {
            return require('./uploadChunked').usage();
          } catch (e) {
            // 失败也要带 maxBytes，否则 ops_monitor 的容量告警会静默失效
            return {
              sessions: 0, totalBytes: 0, expiredSessions: 0, activeSessions: 0,
              maxBytes: require('./uploadChunked').MAX_CHUNKS_BYTES || 0,
            };
          }
        })(),
        time: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      });
    }).catch(function (e) {
      const traceId = newTraceId();
      logger.error('健康检查明细失败', { traceId: traceId, message: String((e && e.message) || e) });
      fail(res, 50000, internalErrorText(traceId, e && e.message));
    });
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/api/media') {
    const key = url.searchParams.get('key') || '';
    if (!oss.enabled() || !key || key.indexOf('..') > -1) {
      fail(res, 40400, '媒体文件不存在', 404);
      return;
    }
    if (mediaSign.isPrivateMedia(url.pathname + url.search) &&
        !mediaSign.verifyUrl(url.pathname + url.search)) {
      fail(res, 40300, '媒体访问链接已失效，请重试', 403);
      return;
    }
    res.writeHead(302, {
      Location: oss.signedGetUrl(key, 6 * 3600),
      'Cache-Control': 'private, no-store',
    });
    res.end();
    return;
  }
 // 路径重写：前端 /admin/xxx → 后端 /api/admin/xxx
  if (url.pathname.startsWith('/admin/')) {
    url
.pathname = '/api' + url.pathname;
  }
  // 静态资源（运营端构建产物 admin/dist，可选）：非 /api/* 才有机会命中
  if (url.pathname.indexOf('/api/') !== 0) {
    const releaseStatic = staticGate.tryAcquire();
    if (!releaseStatic) {
      fail(res, 50301, '静态资源繁忙，请稍后重试', 503);
      return;
    }
    res.once('close', releaseStatic);
    const handled = staticServer.serveAsset(req, res, url.pathname) ||
      staticServer.serveUpload(req, res, url.pathname, url.searchParams) ||
      staticServer.serve(req, res, url.pathname);
    if (handled) return;
    res.removeListener('close', releaseStatic);
    releaseStatic();
  }

  const key = req.method + ' ' + url.pathname;
  const route = routes[key];
  if (!route) {
    return fail(res, 40400, '接口不存在：' + key, 404);
  }

  // 头像上传是允许大请求体的 JSON 接口（base64 图片，其余 JSON 接口保持 1MB 上限）。
  // 视频上传走 raw 二进制：2026-11-26 起改为「边收边写临时文件」，
  // 内存恒定在一个 chunk，不再把整个视频读进 Buffer。
  const rawLimit = RAW_BODY_ROUTES[key];
  const streamMode = rawLimit && STREAM_BODY_ROUTES[key];
  const readAndHandle = function () {
  // 流式分支：把一个 { path, bytes, sha256, cleanup } 交给业务层
  // 'multipart' → 流式 multipart 解析（商家端小程序 wx.uploadFile）
  // 'raw'       → 请求体即文件字节（运营端直传）
  let bodyPromise;
  if (!rawLimit) {
    // 头像与运营端图片上传都是 base64 JSON：原图 2MB 经 base64 膨胀约 2.7MB，
    // 沿用 1MB 会让「前端限 2MB、后端 1MB」自相矛盾，稍大的图必然 413。
    // 农户认证材料（farmer-cert）与退款凭证走同一条 /api/mp/upload/image：
    // 手机原图 base64 普遍 2~6MB，漏加这条路由会让农户认证 100% 提交失败（QA 阻塞项）。
    const jsonLimit = (url.pathname === '/api/mp/user/avatar' ||
      url.pathname === '/api/admin/upload/image' ||
      url.pathname === '/api/mp/upload/image') ? 4 * 1024 * 1024 : undefined;
    bodyPromise = readBody(req, jsonLimit);
  } else if (streamMode === 'multipart') {
    bodyPromise = receiveMultipart(req, {
      uploadRoot: upload.ROOT,
      limitBytes: rawLimit,
      defaultName: 'goods.mp4',
    }).then(function (parsed) {
      // 业务层只需要文件段；文本字段合并进 ctx.q 由 buildContext 处理
      const file = parsed.file;
      if (!file) throw bizError(40008, '缺少视频内容');
      file.fields = parsed.fields;
      return file;
    });
  } else if (streamMode === 'raw') {
    bodyPromise = receiveToFile(req, {
      uploadRoot: upload.ROOT,
      limitBytes: rawLimit,
      ext: String(url.searchParams.get('name') || 'mp4').toLowerCase().split('.').pop() || 'mp4',
    });
  } else {
    bodyPromise = readRawBody(req, rawLimit);
  }
  return Promise.resolve(bodyPromise)
    .then(function (body) {
      // 客户端回传的签名 URL 在进入业务前剥离签名，避免入库带过期参数
      body = mediaSign.stripIn(body);
      // 流式产物必须在本次请求内一定清理（成功由业务转存后删除，失败由 finally 兜底）
      const stagedFile = body && body.path && body.cleanup ? body : null;
      const finishWithCleanup = function (fn) {
        return Promise.resolve()
          .then(fn)
          .finally(function () {
            if (stagedFile) {
              return stagedFile.cleanup().catch(function () {});
            }
            return null;
          });
      };
      return finishWithCleanup(function () {
      /*
       * 两个 GET 会顺带写资金/佣金状态，必须一起上锁：
       *   GET /api/mp/story/feed       —— 每日暖心/连签爱心值入账
       *   GET /api/admin/commission/*  —— sweepFreeze 解冻佣金
       */
      const fundReadMutation = /^\/api\/(?:mp\/story\/feed|admin\/commission\/)/.test(url.pathname);
      const needFundLock = fundReadMutation || (req.method !== 'GET' && FUND_LOCK_RE.test(url.pathname));
      const needWriteLock = req.method !== 'GET' || fundReadMutation;
      /*
       * 所有写请求先拿写锁、再拿资金锁，且都在 requestGate 之外等待：
       * 等待者不占并发槽，也不会读到锁前的旧快照。
       */
      return acquireRequestLocks(needWriteLock, needFundLock).then(function (releaseRequestLocks) {
        return requestGate.run(function () {
        // JSON 驱动整份文件提交无法承受请求交错（并发购买会互相覆盖库存），
        // 由驱动提供串行锁；MySQL 下是空实现，不牺牲并发。
        return store.acquireRequestLock().then(function (releaseRequestLock) {
        // 请求级数据快照（直连查库）；处理完成后只把脏数据写回
        return store.readScope({ cache: req.method === 'GET' }).then(function (sc) {
        return scope.runWith(sc.data, sc, function () {
          /*
           * 上下文构造可能因为「查询串百分号编码非法」直接抛 40002
           * （见 http.safeDecode）。这类请求必须在**进入业务之前**就被拒掉，
           * 不能被当成 500，也不能把未解码的原文塞给 handler。
           * respondError 不依赖 ctx，所以先定义、再包住 buildContext。
           */
          const respondError = function (err) {
            const e = err || {};
            /*
             * 50011 = 访问了 tier=none 的集合（快照里没有这个集合）。
             * 这是内部实现错误，不是用户能处理的业务错误：
             * 原始 message 带集合名与分级机制，绝不能回显给小程序/后台/渠道方，
             * 但必须进日志，否则运维只看到一句"服务繁忙"根本查不出是哪个集合。
             */
            if (e.code === 50011) {
              logger.error('快照集合访问越界 ' + req.method + ' ' + url.pathname, {
                code: e.code, message: String(e.message || '').slice(0, 300),
              });
              return fail(res, 50011, '服务繁忙，请稍后重试');
            }
            if (e.biz) return fail(res, e.code, e.message);
            if (e.code && typeof e.code === 'number') return fail(res, e.code, e.message);
            const traceId = newTraceId();
            logger.error('未捕获异常 ' + req.method + ' ' + url.pathname, { traceId: traceId, message: e.message, stack: String(e.stack || '').slice(0, 800) });
            console.error('[500]', traceId, req.method, url.pathname, e && e.stack ? e.stack : e);
            fail(res, 50000, internalErrorText(traceId, e.message));
          };

          let ctx;
          try {
            ctx = buildContext(req, url, body, sc.data);
          } catch (e) {
            return respondError(e);
          }
          // 作用域句柄：业务层可登记「事务内钩子」（幂等判定等），见 spec §6.1
          ctx.scope = sc;
          // Release the request-body closure reference after building ctx. Raw
          // video routes then drop ctx.body as soon as the file is staged.
          body = null;

          return Promise.resolve()
            .then(function () {
              // 记下请求开始时的日志水位，结束后只回填本次新增的日志
              ctx.__auditFrom = maxLogId(ctx.d.auditLogs);
              ctx.__materialFrom = maxLogId(ctx.d.materialLogs);
              // 认证与权限：服务端二次校验，前端隐藏按钮不等于安全
              if (route.auth === 'mp') {
                ctx.user = auth.currentUser(req.headers);
                if (!ctx.user) {
                  fail(res, 40101, '登录态失效，请重新登录');
                  return null;
                }
                /*
                 * 代管人授权层（plans/009，D1「只能发货」）：默认拒绝，白名单放行。
                 * 放在 ctx.user 解析之后、handler 之前；判定与白名单见 src/delegateGuard.js。
                 *
                 * 必须走 HTTP 200 + 业务码 40305（fail 的默认行为），不能用 403：
                 * 小程序 request.js 只认 2xx，非 2xx 会被压成「网络异常，请稍后重试」，
                 * 用户就永远看不到「请联系店主」这句真正的指引。
                 */
                const denied = delegateGuard.check(ctx.d, ctx.user.userId, key);
                if (denied) {
                  adminRules.writeOperationLog(ctx.d, { adminId: 0, name: '小程序用户' + Number(ctx.user.userId) },
                    '商家管理', '越权访问被拦截', key, '代管人尝试调用非发货接口', {}, {});
                  return sc.commit().then(function () {
                    fail(res, delegateGuard.DENY_CODE, delegateGuard.DENY_TEXT);
                    return null;
                  });
                }
              } else if (route.auth === 'mp-optional') {
                // 可选登录：带 token 就解析用户（feed 每日暖心 / track 分享勋章），匿名也放行
                ctx.user = auth.currentUser(req.headers);
              } else if (route.auth === 'admin') {
                ctx.admin = auth.currentAdmin(req.headers);
                if (!ctx.admin) {
                  fail(res, 40102, '登录态失效，请重新登录');
                  return null;
                }
                /*
                 * perm 支持字符串或数组（数组 = 任一命中即可放行）。
                 * 用途：选人检索这类「多个业务模块都要用」的公共能力，
                 * 不能因为只在爱心值台账下开过一次，就让公益时长的运营被挡在外面。
                 */
                const needPerms = route.perm
                  ? (Array.isArray(route.perm) ? route.perm : [route.perm])
                  : [];
                const permOk = needPerms.length === 0 || needPerms.some(function (p) {
                  return adminRules.hasPermission(ctx.d, ctx.admin, p);
                });
                if (!permOk) {
                  // 越权访问：返回 403 并落告警日志（合规 C-2）
                  const log = adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理', '越权访问被拦截',
                    key, '缺少权限：' + needPerms.join(' / '), {}, {});
                  if (log) {
                    log.alert = true;
                    log.ip = requestMeta.clientIp(req);
                    log.location = requestMeta.locationOf(req, log.ip);
                  }
                  return sc.commit().then(function () {
                    fail(res, 40302, '无权限访问该资源', 403);
                    return null;
                  });
                }
              }
              return route.handle(ctx);
            })
            .then(function (data) {
              // 业务处理完、提交前回填审计来源（含处理中新增的操作/材料日志）
              stampRequestLogs(ctx.d, req, ctx.__auditFrom, ctx.__materialFrom);
              return data;
            })
            .then(function (data) {
              /*
               * 处理器返回 null = 成功语义的空结果（典型：详情被审核过滤后为空、
               * 无推荐项目）。必须回 200 + {code:0, data:null}：旧逻辑只跳过提交、
               * 没有写任何响应，请求挂起、连接被回收后客户端报「fetch failed /
               * other side closed」，且没有任何报错（smoke_love_admin 抓出）。
               * res.writableEnded 的分支（fail 已写出响应）保持原样。
               */
              if (res.writableEnded) return null;
              if (data === null) {
                return sc.commit().then(function () { ok(res, null); });
              }
              return sc.commit()
                .then(function () {
                  if (route.rawOk) {
                    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end();
                    return;
                  }
                  ok(res, data);
                })
                .catch(function (err) {
                  /*
                   * 重复回调（幂等钩子判重）：事务已整体回滚，什么都没写入。
                   * 对微信/渠道方来说「已经处理过」就是成功，必须回 200，
                   * 否则它会一直重推，把重复回调变成持续的 5xx 噪音。
                   */
                  if (err && err.duplicate === true) {
                    ok(res, { duplicate: true });
                    return;
                  }
                  /*
                   * 提交失败补偿（2026-11-20）：有些处理器在 commit 之前做了独立的库层写入
                   * （最典型是下单先 claimStock 扣库存）。提交回滚会让订单消失，那次写入
                   * 却不会跟着回滚 —— 弱网重试撞幂等键就会白扣一件库存。
                   * 由处理器注册 ctx.__onCommitError 自己归还，钩子必须自身幂等。
                   * 补偿失败不能掩盖原始错误，所以只记日志。
                   */
                  if (typeof ctx.__onCommitError !== 'function') throw err;
                  return Promise.resolve()
                    .then(ctx.__onCommitError)
                    .catch(function (e2) {
                      logger.error('提交失败补偿未完成', {
                        message: String((e2 && e2.message) || e2),
                      });
                    })
                    .then(function () { throw err; });
                });
            })
            .catch(respondError);
        });
        }).finally(function () {
          releaseRequestLock();
        });
        });
        }).finally(function () {
          return releaseRequestLocks();
        });
      });
      });
    });
  };
  (rawLimit ? uploadGate.run(readAndHandle) : readAndHandle())
    .catch(function (err) {
      const e = err || {};
      if (e.biz) return fail(res, e.code, e.message);
      if (e.code && typeof e.code === 'number') return fail(res, e.code, e.message);
      const traceId = newTraceId();
      console.error('[500]', traceId, req.method, url.pathname, e && e.stack ? e.stack : e);
      fail(res, 50000, internalErrorText(traceId, e.message));
    });
}

const server = http.createServer(function (req, res) {
  try {
    handleRequest(req, res);
  } catch (e) {
    console.error('[fatal]', e);
    fail(res, 50000, '服务器内部错误');
  }
});
server.requestTimeout = Number(process.env.XZ_REQUEST_TIMEOUT_MS || uploadLimits.REQUEST_TIMEOUT_MS);
server.headersTimeout = Number(process.env.XZ_HEADERS_TIMEOUT_MS || 15000);
server.keepAliveTimeout = Number(process.env.XZ_KEEPALIVE_TIMEOUT_MS || 5000);
server.timeout = Number(process.env.XZ_SOCKET_TIMEOUT_MS || (uploadLimits.REQUEST_TIMEOUT_MS + 60000));

/** 仅对瞬时连接错误做有限重试；认证/结构错误仍 fail-fast */
function isTransientDbInitError(e) {
  const code = String((e && e.code) || '');
  return ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH',
    'EAI_AGAIN', 'PROTOCOL_CONNECTION_LOST'].indexOf(code) > -1;
}

async function initStoreWithRetry() {
  const attempts = Math.max(1, parseInt(process.env.XZ_DB_INIT_RETRIES, 10) || 3);
  const delayMs = Math.max(0, parseInt(process.env.XZ_DB_INIT_DELAY_MS, 10) || 2000);
  for (let i = 1; i <= attempts; i += 1) {
    try {
      return await store.init();
    } catch (e) {
      if (i >= attempts || !isTransientDbInitError(e)) throw e;
      logger.warn('数据库初始化失败，准备重试', {
        attempt: i, maxAttempts: attempts, delayMs: delayMs,
        code: String((e && e.code) || ''), message: String((e && e.message) || e).slice(0, 300),
      });
      await new Promise(function (resolve) { setTimeout(resolve, delayMs); });
    }
  }
  throw new Error('数据库初始化重试次数已耗尽');
}

/** 先初始化存储（MySQL 需要先建表并载入数据），再开始监听 */
initStoreWithRetry().then(function () {
  // v0.4 社区电商数据自检：门店缺失 / 商品未挂门店时，C 端结算页会直接下不了单
  // （提示「部分商品未关联门店，暂时无法下单」）。这里按 seed 的确定性规则补齐，
  // 只补不删、可重复执行；如需人工介入，置 XZ_AUTO_REPAIR_COMMUNITY=false 只告警不写库。
  return require('./communityData').ensureData(store).then(function (r) {
    // 老路径（快递）残留只报警、绝不自动删数据（删订单要走 purge_legacy_path.js --apply）
    return require('./legacyCleanup').inspect(store).then(function (l) {
      return require('./domainData').ensureStore(store).then(function (domain) {
        return { community: r, legacy: l, domain: domain };
      });
    });
  });
}).then(function (repair) {
  sweep.start();
  // 第一层防漏单：每 5 分钟主动向微信查单，补偿丢失的支付回调
  require('./paymentWatch').start();
  require('./videoProcessor').start();
  // 商品视频转码队列（720×720 + 自动封面），与故事视频队列相互独立
  require('./goodsVideoProcessor').start();
  // 上传临时文件定期清理（.incoming 目录孤儿文件）
  require('./uploadCleanup').startPeriodic(upload.ROOT);
  /*
   * 故事视频状态迁移（2026-11-26，P3）：把历史「ready + enabled=true」
   * 归一为显式 status='published'。幂等，迁移条数写日志但不阻断启动。
   */
  Promise.resolve(runWriteScope(function (d) {
    const n = require('./storyVideos').migratePublishedStatus(d);
    if (n > 0) console.log('  故事视频状态迁移 : ' + n + ' 条 ready+enabled → published');
    return null;
  })).catch(function (e) {
    console.error('故事视频状态迁移失败（不影响启动，可稍后手动执行）：' + String((e && e.message) || e));
  });
  server.listen(PORT, function () {
    /*
     * 把运营配的「自动确认 / 售后窗口」同步进 config.BIZ.order（审计 003）。
     * rules.js / fulfill.js 是纯函数（只拿到 order，没有 d），靠这个同步让
     * C 端入口渲染与服务端判定同源；否则后台改 30 天、前端还按 env 的 7 天藏入口。
     */
    Promise.resolve(runWriteScope(function (d) {
      require('./settlementConfig').syncBizDays(d);
      return null;
    })).catch(function (e) {
      console.error('同步结算天数失败（沿用环境变量兜底）：' + String((e && e.message) || e));
    });
    const target = store.describe();
    console.log('========================================================');
    console.log('乡善集 · 后端服务已启动');
    console.log('  地址      : http://127.0.0.1:' + PORT);
    console.log('  健康检查  : http://127.0.0.1:' + PORT + '/api/health');
    console.log('  存储驱动  : ' + target.driver + '  →  ' + target.target);
    console.log('  存储模式  : ' + (target.mode || '-'));
    console.log('  路由数量  : ' + Object.keys(routes).length);
    console.log('  静态托管  : ' + (staticServer.enabled() ? staticServer.ROOT : '未启用（未找到 admin/dist）'));
    console.log('  微信登录  : ' + (auth.wxConfigured ? '已配置 appid/secret（走真实 code2session）' : '未配置（使用确定性 demo openid）'));
    /*
     * 横幅必须反映「实际生效」的开关，不能再看 process.env：
     * 2026-11-20 起默认值是关闭（只有显式 =true 且非生产才开），
     * 继续读 env 会把「没配」误显示成「已关闭/已开启」而与真实行为不符。
     */
    const sweepFlags = require('./sweep');
    console.log('  演示自动接单/自动过审 : ' + (sweepFlags.DEMO_AUTO_SHIP ? '接单开启' : '接单已关闭') +
      ' / ' + (sweepFlags.DEMO_AUTO_CERT ? '过审开启' : '过审已关闭'));
    if (repair && repair.community) console.log('  社区数据自检 : ' + repair.community.message);
    if (repair && repair.legacy && repair.legacy.needed) console.log('  老路径残留   : ' + repair.legacy.message);
    /*
     * 分片上传目录（.chunks）启动清扫：续传窗口 24h，中途弃单的 .tmp 会占磁盘。
     * 启动时先扫一遍过期会话 + 超额占用，把残留清干净再开始接流量；
     * 运行期由每次 /upload/video/init 顺手再扫（见 uploadChunked.sweep）。
     */
    try {
      const cs = require('./uploadChunked').sweep();
      console.log('  分片上传目录 : ' + (cs.sessions || 0) + ' 个会话 / ' +
        (cs.totalBytes / 1024 / 1024).toFixed(1) + 'MB' +
        (cs.removedByTtl || cs.removedByCap
          ? '（启动清理 ' + cs.removedByTtl + ' 个过期 + ' + cs.removedByCap + ' 个超额）'
          : ''));
    } catch (e) {}
    // 记录 PID（按端口命名，避免测试用的临时实例覆盖主服务的 PID 文件）
    try {
      const fs = require('fs');
      const path = require('path');
      const dir = logger.dir;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'server-' + PORT + '.pid'), String(process.pid));
    } catch (e) {}
    store.counts().then(function (c) {
      console.log('  数据概览  : 商品 ' + c.goods + ' / 农户 ' + c.farmers + ' / 订单 ' + c.orders);
      console.log('========================================================');
      securitySelfCheck();
    }).catch(function () {
      console.log('========================================================');
      securitySelfCheck();
    });
  });
}).catch(function (e) {
  console.error('启动失败：' + e.message);
  /*
   * 新装库最常见的一条：库是空的（0 张表），直接启动必撞 ER_NO_SUCH_TABLE。
   *
   * 不提示的话，运维只能看到「Table 'xx.categories' doesn't exist」，很容易误判成
   * 「代码或结构坏了」，转而手工建表 —— 结果建出一套与 schema.sql 不一致的结构，
   * 后面真正的 schema_diff 反而更难对齐。所以这里直接把正确动作摆出来。
   *
   * 注意：启动过程会通过 ensureSchemaStatements 顺手建掉一小部分表（banned_words 等），
   * 空库失败后库里会留下 9 张「半初始化」表。它们都是 IF NOT EXISTS，不影响后续
   * setup_mysql 幂等补齐，不需要手工清理。
   */
  if (e && e.code === 'ER_NO_SUCH_TABLE') {
    let driver = '';
    try { driver = require('./config').driver; } catch (err) {}
    if (driver === 'mysql') {
      console.error('  原因：MySQL 库结构不完整（新装库，或代码升级后没同步结构）。');
      console.error('  做法：先在 server/ 下补齐结构，再启动服务 ——');
      console.error('        node tools/setup_mysql.js --schema-only   # 只补结构，不动已有数据');
      console.error('        node tools/setup_mysql.js --init           # 空库首次安装（建表 + 灌种子；已有数据会跳过）');
    }
  }
  process.exit(1);
});

/**
 * 启动安全自检：把「能跑但上线就是事故」的配置摆到明面上。
 *
 * 2026-11-20 起分两级：
 *   - 生产环境命中 fatal 项 → 打印原因后 process.exit(1)，配置错了就不该能跑；
 *   - 非生产环境一律只告警，避免本地联调被挡。
 * 与 tools/production_preflight.js 的口径保持一致（那边是手动跑，这里是启动即生效）。
 */
function securitySelfCheck() {
  const auth = require('./auth');
  const passwordLib = require('./password');
  const warnings = [];
  const fatals = [];
  const isProd = process.env.NODE_ENV === 'production';
  const flush = function () {
    if (warnings.length) {
      console.log('\n⚠️  安全自检告警（上线前必须处理）');
      warnings.forEach(function (w) { console.log('   · ' + w); });
    }
    if (fatals.length) {
      console.error('\n❌ 生产环境配置不合规，拒绝启动：');
      fatals.forEach(function (f) { console.error('   · ' + f); });
      console.error('\n修好后重启。注意：配置类问题看 .env；账号密码类问题不在 .env 里，' +
        '用 node tools/reset_admin_password.js --list 查看并改密。');
      console.error('本地联调请用 NODE_ENV=test。\n');
      process.exit(1);
    }
    if (warnings.length || fatals.length) console.log('');
  };

  if (!process.env.WX_APPID || !process.env.WX_SECRET) {
    const text = '微信登录未配置（WX_APPID/WX_SECRET）→ 当前走演示 openid，用户身份可伪造';
    if (isProd) fatals.push(text); else warnings.push(text);
  }
  /* 以下几项只在生产有意义（本地就是要开演示登录），非生产不刷屏 */
  if (isProd && auth.demoLoginEnabled) {
    fatals.push('演示登录开启（XZ_ALLOW_DEMO_LOGIN）→ 任何人可换取他人身份');
  }
  if (String(process.env.XZ_JWT_SECRET || '').trim().length < 32) {
    const text = 'XZ_JWT_SECRET 缺失或长度不足 32 位 → 兜底密钥是公开的，任何人都能伪造 admin token';
    if (isProd) fatals.push(text); else warnings.push(text);
  }
  /* 体验版开关：生产环境必须是 false，否则等同于留下后门 */
  ['XZ_EXPERIENCE_PAY', 'XZ_EXPERIENCE_LOGIN'].forEach(function (key) {
    if (String(process.env[key] || '').toLowerCase() !== 'true') return;
    const text = key + ' 在生效 → 体验版模拟通道，正式环境必须关闭';
    if (isProd) fatals.push(text); else warnings.push(text);
  });
  if (process.env.XZ_EXPERIENCE_PAY === 'true') {
    warnings.push('体验版模拟支付开启（XZ_EXPERIENCE_PAY）→ 测试结束后必须关闭并重启');
  }
  /* 演示自动化：sweep.js 已保证生产恒关，这里只提示「有人显式开了」 */
  ['XZ_DEMO_AUTO_SHIP', 'XZ_DEMO_AUTO_CERT'].forEach(function (key) {
    if (String(process.env[key] || '').toLowerCase() !== 'true') return;
    const text = key + '=true → 演示自动化开关被显式打开';
    if (isProd) fatals.push(text); else warnings.push(text);
  });
  /*
   * P1-4（2026-11-25）：openid 认领在生产是硬红线。
   *
   * 认领 = 「第一个来登录的微信接管库里某个预置账号及其全部资产（订单、地址、爱心值）」。
   * 这个开关原来靠 `NODE_ENV === 'production'` 严格相等兜底，容器漏写/写成 prod、
   * 预发用真实数据时就默认开着，且不在任何自检清单里 —— 误开不告警。
   * 现在：默认关闭（见 auth.js ①）+ 生产显式打开即拒绝启动。
   */
  if (isProd && auth.openidClaimEnabled) {
    fatals.push('XZ_ALLOW_OPENID_CLAIM=true → 首个微信登录者可认领预置账号并继承其全部资产，生产环境禁止');
  }
  /*
   * P2-9（2026-11-25）：其余三个「配错了只会静默降级」的开关。
   */
  if (String(process.env.XZ_LOGISTICS_CALLBACK_ALLOW_UNSIGNED || '').toLowerCase() === 'true') {
    const text = 'XZ_LOGISTICS_CALLBACK_ALLOW_UNSIGNED=true → 物流回调不验签，任何人都能伪造「已签收」轨迹';
    if (isProd) fatals.push(text); else warnings.push(text);
  }
  if (String(process.env.XZ_LOGISTICS_PROVIDER || '').trim() === 'kuaidi100' &&
      !String(process.env.KD100_KEY || '').trim()) {
    // fail-closed 的副作用：没配 KD100_KEY 时回调全部 40110，物流轨迹永远不更新
    warnings.push('KD100_KEY 未配置 → 快递100 回调按 fail-closed 一律拒绝，运单轨迹不会更新' +
      '（若未接入快递100请把 XZ_LOGISTICS_PROVIDER 改回空/format）');
  }
  if (isProd && !String(process.env.XZ_CORS_ORIGINS || '').trim()) {
    warnings.push('XZ_CORS_ORIGINS 未配置 → CORS 回退 Access-Control-Allow-Origin: *，任意站点可读接口响应');
  }
  const payCfg = require('./config').payment;
  if (payCfg.mode !== 'wechat') {
    const text = '支付模式不是 wechat（当前 ' + payCfg.mode + '）→ 生产环境无法收真实款项';
    if (isProd) fatals.push(text); else warnings.push(text);
  }
  if (payCfg.mode === 'wechat') {
    if (!require('./wechatPay').credentialsReady(payCfg.wechat)) {
      const text = '真实微信支付已开启但商户参数不完整 → 下单会返回 50301，请检查 WX_PAY_* 配置';
      if (isProd) fatals.push(text); else warnings.push(text);
    }
    if (!/^https:\/\//i.test(String(payCfg.wechat.notifyUrl || ''))) {
      const text = '微信支付回调地址未配置或不是 HTTPS → 支付成功后无法可靠回调';
      if (isProd) fatals.push(text); else warnings.push(text);
    }
  }

  /*
   * 媒体存储自检（2026-11-18）：私有桶 + proxy 模式下，媒体 URL 形如
   *   {XZ_PUBLIC_BASE_URL}/api/media?key=...
   * 这是后端代理接口，不是 OSS 原生地址。填错（填 Endpoint / CDN）不会报错，
   * 只会在小程序端白屏、图片 404 —— 属于「本地能跑、上线就是事故」。
   */
  const ossMod = require('./oss');
  if (ossMod.enabled()) {
    const urlMode = String(
      process.env.ALIYUN_OSS_URL_MODE ||
      (process.env.ALIYUN_OSS_PUBLIC_BASE ? 'public' : 'proxy')
    ).toLowerCase();
    const appOrigin = String(process.env.XZ_PUBLIC_BASE_URL || '').trim();
    if (urlMode !== 'public' && !appOrigin) {
      warnings.push('OSS 已启用但 XZ_PUBLIC_BASE_URL 未配置 → 媒体地址退化为 /api/media 相对路径，小程序与独立域名的运营端无法加载');
    }
    if (appOrigin && /aliyuncs\.com|myqcloud\.com|aliyuncs\.com\.cn/i.test(appOrigin)) {
      warnings.push('XZ_PUBLIC_BASE_URL 疑似填成了 OSS/CDN 的存储域名（' + appOrigin + '）→ 该变量应填后端 API 公网域名，否则 /api/media 代理会 404；CDN 直链请改用 ALIYUN_OSS_PUBLIC_BASE');
    }
    if (appOrigin && !/^https:\/\//i.test(appOrigin)) {
      warnings.push('XZ_PUBLIC_BASE_URL 不是 HTTPS（' + appOrigin + '）→ 小程序正式版不允许 HTTP 资源，图片视频会被拦截');
    }
    if (appOrigin) {
      try {
        const u = new URL(appOrigin);
        if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) {
          warnings.push('XZ_PUBLIC_BASE_URL 必须是站点根域名（不含路径、查询或账号信息）：' + appOrigin);
        }
      } catch (e) {
        warnings.push('XZ_PUBLIC_BASE_URL 不是合法 URL：' + appOrigin);
      }
    }
  }

  // 弱密码检测：需要数据作用域，异步跑完再统一输出（不改库，只提醒）
  const store2 = require('./store');
  store2.runInScope(function (d) {
    const weak = ['123456', '123456', '12345678', '111111', '000000', 'admin', 'password'];
    /*
     * 生产环境必须 fatal，不能只告警。
     *
     * 理由：运营端登录页是公网可访问的，seed 里 5 个账号统一 123456，
     * 带着默认密码上线等于把后台明码交出去 —— 平台里有钱、有订单、有证件照。
     * 而且「弱密码」只是启动日志里的一行告警，夹在几十行日志中间极易被忽略，
     * 等发现时通常已经出了事。这与本函数「配置错了就不该能跑」的定位一致。
     *
     * 逃生阀 XZ_ALLOW_WEAK_ADMIN_PASSWORD=true：给「已经在跑的老环境升级代码」留的，
     * 避免因为存量账号密码没换而直接停机（那会变成由升级引发的事故）。
     * 新装环境不要用它，先改密码：
     *   node tools/reset_admin_password.js --list
     *   printf '%s' "$NEW_PWD" | node tools/reset_admin_password.js --account superadmin --password-stdin --apply
     */
    const allowWeak = String(process.env.XZ_ALLOW_WEAK_ADMIN_PASSWORD || '').toLowerCase() === 'true';
    (d.adminUsers || []).forEach(function (a) {
      for (let i = 0; i < weak.length; i++) {
        if (passwordLib.verify(weak[i], a.password)) {
          const text = '账号 ' + a.account + ' 仍使用弱密码（' + weak[i] + '）→ 必须修改';
          if (isProd && !allowWeak) fatals.push(text + '（生产环境禁止带默认密码启动）');
          else warnings.push(text + (isProd ? '（已用 XZ_ALLOW_WEAK_ADMIN_PASSWORD 放行，尽快改）' : ''));
          break;
        }
      }
    });
  }).catch(function () {}).then(flush);
  capacitySelfCheck();
  seedDriftSelfCheck();
}

/**
 * 种子漂移自检（P1-12）：把「种子里有、库里没有」的角色/账号当场揪出来。
 *
 * 背景：AU（商家）角色曾只写在手工 SQL 里、没进 seed.js，结果商家端
 * 「登录得上但什么都干不了」—— 功能安静地不工作，是最难查的一类故障。
 * 现在种子只认 seed.js 一个源（store.reset / setup_mysql 灌的都是它），
 * 这里再兜一层：库中缺任何种子角色/账号/权限就大声告警，不给它安静的机会。
 */
function seedDriftSelfCheck() {
  const seed = require('./seed');
  const warningsSeed = [];
  const expectRoles = (seed.ROLES || []).map(function (r) { return r.roleCode; });
  const expectAdmins = (seed.ADMIN_USERS || []).map(function (a) { return a.account; });
  const ignoreAdmins = String(process.env.XZ_SEED_DRIFT_IGNORE || '')
    .split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  require('./store').runInScope(function (d) {
    const haveRole = {};
    (d.roles || []).forEach(function (r) {
      haveRole[r.roleCode] = r.permissions || [];
    });
    expectRoles.forEach(function (code) {
      if (!haveRole[code]) {
        warningsSeed.push('种子角色 ' + code + ' 在库中不存在 → 该角色功能将整体不可用，请执行 node tools/setup_mysql.js --schema-only 或核对 seed.js');
      } else if (!(haveRole[code] || []).length) {
        warningsSeed.push('种子角色 ' + code + ' 在库中没有任何权限 → 登录后全部 403，请核对 role_permissions');
      }
    });
    const haveAdmin = {};
    (d.adminUsers || []).forEach(function (a) { haveAdmin[a.account] = a; });
    expectAdmins.forEach(function (acc) {
      if (ignoreAdmins.indexOf(acc) !== -1) return;
      if (!haveAdmin[acc]) {
        warningsSeed.push('种子账号 ' + acc + ' 在库中不存在 → 请核对 admin_roles / admin_users');
      }
    });
  }).catch(function () {}).then(function () {
    if (!warningsSeed.length) return;
    console.log('\n⚠️  种子漂移告警（种子定义与数据库不一致）');
    warningsSeed.forEach(function (w) { console.log('   · ' + w); });
    console.log('');
  });
}

/**
 * 数据量守卫自检（P0-3）：请求级快照每次请求 SELECT * 全表，
 * 数据量越过阈值后接口延迟与 RSS 线性上涨且不报任何错。
 * 这里只告警不拦截，运维在启动日志里就能看到容量红线。
 */
function capacitySelfCheck() {
  const guard = require('./capacityGuard');
  guard.inspect(require('./store')).then(function (r) {
    if (!r.supported || !r.warnings.length) return;
    console.log('\n⚠️  数据量守卫告警（请求级快照每次 SELECT * 全表）');
    guard.formatWarnings(r).forEach(function (w) { console.log(w); });
    console.log('   每请求至少载入 ' + r.snapshotRows + ' 行；改造方案见 docs/数据量压测与架构守卫报告.md');
    console.log('');
  }).catch(function () {});
}

/*
 * 进程级崩溃兜底
 *
 * 为什么必须加：Node 15+ 起 `unhandledRejection` 默认就是抛异常，
 * 加上没有任何兜底时，一个异步回调里的小错就会让整个进程**静默退出** ——
 * 日志里只留下一行「服务没了」，没有堆栈、没有上下文，事后完全没法定位。
 * 表现就是「服务莫名其妙挂了」，而这正是最难查的一类故障。
 *
 * 处理方式（不是「吞掉异常继续跑」）：
 *   - 先把完整堆栈落到日志，保证事后能查
 *   - 然后给 3 秒时间让在途请求写完日志，再退出
 *   - **不尝试继续服务**：进程级异常意味着内存里的状态可能已经不可信，
 *     带病运行只会把脏数据写进库，比重启一次代价大得多。
 *     重启交给外面的守护（pm2 / systemd / keepalive 脚本）。
 */
function fatal(tag, err) {
  const stack = String((err && err.stack) || err || '').slice(0, 4000);
  try {
    logger.error('进程级异常 · ' + tag, { message: (err && err.message) || String(err), stack: stack });
  } catch (e) {}
  console.error('\n[' + tag + '] ' + ((err && err.message) || err));
  console.error(stack);
  // 留一点时间把日志 flush 出去，然后交给守护进程重启
  setTimeout(function () { process.exit(1); }, 3000).unref();
}

process.on('uncaughtException', function (e) { fatal('uncaughtException', e); });
process.on('unhandledRejection', function (e) { fatal('unhandledRejection', e); });

process.on('SIGINT', function () {
  console.log('\n收到退出信号，正在关闭数据库连接...');
  Promise.resolve(store.close())
    .catch(function () {})
    .then(function () { process.exit(0); });
});

process.on('exit', function () {
  try {
    const fs = require('fs');
    const path = require('path');
    const pidFile = path.join(logger.dir, 'server-' + PORT + '.pid');
    if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) {
      fs.unlinkSync(pidFile);
    }
  } catch (e) {}
});

module.exports = server;
/* 供 smoke 用例断言 500 文案策略；server 仍是主导出，不影响调用方 */
module.exports.internalErrorText = internalErrorText;
module.exports.BUILD_VERSION = BUILD_VERSION;
