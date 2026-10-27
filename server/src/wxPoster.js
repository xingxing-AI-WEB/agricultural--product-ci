/**
 * 小程序码（海报用）
 *
 * 海报是原型 v2 第三屏，也是 MVP 里唯一「能带走」的东西：卖货人把它发给朋友，
 * 朋友扫码进来才建立推荐关系。所以海报上必须有码。
 *
 * 为什么不在前端画码：
 *   微信不提供前端生成小程序码的能力，只能用服务端 interface.wxacode.getUnlimited，
 *   而它需要 AppSecret。AppSecret 不能下发到小程序（反编译即可拿到），
 *   所以码必须由服务端换取后以图片形式下发。
 *
 * 未配置 AppSecret 时的降级：
 *   不假装有码。返回 configured=false，由前端改画「推荐码 + 微信搜索」区块 ——
 *   一个扫不出东西的二维码比没有二维码更糟：用户会以为是网络问题，反复试。
 *
 * 缓存：
 *   微信该接口有日调用上限（默认 100000 次/天），access_token 也有频次限制。
 *   同一个 scene + page 的码永远一样，按 1 小时缓存足够，且不该每次打开海报都打一次。
 */

const https = require('https');

const WX_APPID = process.env.WX_APPID || '';
const WX_SECRET = process.env.WX_SECRET || '';

/** 码的边长（px）：海报里码位约 180px，430 足够清晰且体积小 */
const CODE_WIDTH = 430;
/** access_token 有效期 7200s，提前 5 分钟换掉，避免临界过期 */
const TOKEN_SAFE_MS = 5 * 60 * 1000;
const CACHE_MS = 60 * 60 * 1000;

let tokenCache = { value: '', expireAt: 0 };
const codeCache = {}; // key = page|scene → { buf, expireAt }

function configured() {
  return !!(WX_APPID && WX_SECRET);
}

/** POST JSON，返回 { buffer } 或 { json }（微信成功时返回图片二进制，失败时返回 JSON） */
function postJson(url, body) {
  const payload = Buffer.from(JSON.stringify(body || {}));
  return new Promise(function (resolve, reject) {
    const req = https.request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload.length,
        },
      },
      function (res) {
        const chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          const buf = Buffer.concat(chunks);
          const type = String(res.headers['content-type'] || '');
          // 成功是 image/*，失败固定是 application/json（微信这个接口的行为）
          if (type.indexOf('application/json') > -1) {
            let json = {};
            try {
              json = JSON.parse(buf.toString('utf8'));
            } catch (e) {
              json = { errmsg: '响应解析失败' };
            }
            return resolve({ json: json });
          }
          resolve({ buffer: buf });
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function getJson(url) {
  return new Promise(function (resolve, reject) {
    https
      .get(url, function (res) {
        let raw = '';
        res.on('data', function (c) { raw += c; });
        res.on('end', function () {
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            reject(new Error('微信响应解析失败'));
          }
        });
      })
      .on('error', reject);
  });
}

/** access_token（带缓存；并发时多个请求可能同时换，属可接受的浪费） */
function accessToken() {
  const now = Date.now();
  if (tokenCache.value && tokenCache.expireAt > now) return Promise.resolve(tokenCache.value);

  const url =
    'https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=' +
    WX_APPID + '&secret=' + WX_SECRET;

  return getJson(url).then(function (data) {
    if (!data.access_token) throw new Error(data.errmsg || '获取 access_token 失败');
    tokenCache = {
      value: data.access_token,
      expireAt: now + Math.max(60, Number(data.expires_in || 7200) * 1000 - TOKEN_SAFE_MS),
    };
    return tokenCache.value;
  });
}

/**
 * 取小程序码
 *
 * @param {string} scene 场景值，上限 32 可见字符（这里放 6 位推荐码）
 * @param {string} page  落地页，不带前导斜杠，如 pages/home/index
 * @returns {Promise<{configured:boolean, buffer?:Buffer, reason?:string}>}
 */
function getUnlimitedCode(scene, page) {
  if (!configured()) {
    return Promise.resolve({
      configured: false,
      reason: '平台未配置微信 AppSecret，海报改用推荐码',
    });
  }

  const sc = String(scene || '').slice(0, 32);
  const pg = String(page || 'pages/home/index').replace(/^\//, '');
  const key = pg + '|' + sc;
  const hit = codeCache[key];
  if (hit && hit.expireAt > Date.now()) {
    return Promise.resolve({ configured: true, buffer: hit.buf, cached: true });
  }

  return accessToken()
    .then(function (token) {
      const url = 'https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token=' + token;
      return postJson(url, {
        scene: sc,
        page: pg,
        // check_path=false：允许未发布版本也能出码，省得发版前测不了
        check_path: false,
        env_version: process.env.WX_ENV_VERSION || 'release',
        width: CODE_WIDTH,
        auto_color: false,
        line_color: { r: 46, g: 107, b: 74 },
        is_hyaline: false,
      });
    })
    .then(function (r) {
      if (r.buffer && r.buffer.length) {
        codeCache[key] = { buf: r.buffer, expireAt: Date.now() + CACHE_MS };
        return { configured: true, buffer: r.buffer };
      }
      const errmsg = (r.json && r.json.errmsg) || '生成小程序码失败';
      const err = new Error(errmsg);
      err.wxErrCode = r.json && r.json.errcode;
      throw err;
    });
}

module.exports = {
  configured: configured,
  getUnlimitedCode: getUnlimitedCode,
  CODE_WIDTH: CODE_WIDTH,
};
