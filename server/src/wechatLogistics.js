/**
 * 微信小程序「发货信息管理」：发货后把物流单号同步给微信。
 *
 * 作用（2026-11-16 方案 A）：
 *   - 微信支付订单发货后，用户在微信订单里能看到物流状态/轨迹入口；
 *   - 满足微信支付对「发货信息录入」的合规要求；
 *   - 不替代快递100：真实轨迹仍由 logistics.js 查询/订阅。
 *
 * 设计原则：
 *   1. **绝不阻断发货**：微信接口失败只记录到 order.express.wechatUpload，
 *      发货状态已经落库，运营可在后台看到失败原因后重试/补录；
 *   2. 只处理真实微信支付订单：模拟支付（MOCKTX）、体验支付、无 openid 的订单一律跳过；
 *   3. 普通商户（direct）用 WX_PAY_MCHID；服务商（partner）用支付流水上的 sub_mchid；
 *   4. access_token 进程内缓存，提前 5 分钟过期，避免每次发货都打微信 token 接口。
 */

const config = require('./config');
const util = require('./util');
const payment = require('./payment');

/** 微信物流公司编码（发货信息管理的 express_company / logistics.getPath 的 delivery_id） */
const COURIER_CODES = {
  zto: 'ZTO',
  yto: 'YTO',
  yunda: 'YUNDA',
  sto: 'STO',
  jtexpress: 'JTSD',
  sf: 'SF',
  jd: 'JD',
  ems: 'EMS',
};

const TOKEN_URL = 'https://api.weixin.qq.com/cgi-bin/token';
const UPLOAD_URL = 'https://api.weixin.qq.com/wxa/sec/order/upload_shipping_info';

let tokenCache = { token: '', expiresAt: 0 };
const uploadInflight = new Map();

function appid() {
  return String(process.env.WX_APPID || '').trim();
}

function secret() {
  return String(process.env.WX_SECRET || '').trim();
}

/** 带超时的 fetch；微信接口不可用不能把发货请求拖死 */
async function fetchJson(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, timeoutMs || 5000);
  try {
    const res = await fetch(url, Object.assign({}, options || {}, { signal: controller.signal }));
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('微信接口返回格式异常'); }
    if (!res.ok) throw new Error('微信接口 HTTP ' + res.status);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function accessToken() {
  if (!appid() || !secret()) throw new Error('微信小程序 AppID/Secret 未配置');
  if (tokenCache.token && Date.now() < tokenCache.expiresAt) return tokenCache.token;
  const url = TOKEN_URL + '?grant_type=client_credential&appid=' +
    encodeURIComponent(appid()) + '&secret=' + encodeURIComponent(secret());
  const data = await fetchJson(url, { method: 'GET' }, 5000);
  if (!data.access_token) {
    throw new Error('获取微信 access_token 失败：' + (data.errmsg || ('errcode ' + data.errcode)));
  }
  const ttl = Math.max(60, Number(data.expires_in || 7200) - 300);
  tokenCache = { token: data.access_token, expiresAt: Date.now() + ttl * 1000 };
  return tokenCache.token;
}

/** 北京时间 ISO 字符串：yyyy-MM-ddTHH:mm:ss+08:00（微信要求带时区） */
function uploadTimeText(ts) {
  const t = Number(ts || Date.now());
  return new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 19) + '+08:00';
}

function itemDescOf(order) {
  const names = (order && order.items || [])
    .map(function (x) { return String(x.goodsName || x.name || '').trim(); })
    .filter(Boolean);
  const text = names.length ? names.slice(0, 3).join('、') : '订单商品';
  return text.slice(0, 120);
}

function shopOf(d, order) {
  return ((d && d.shops) || []).filter(function (s) {
    return Number(s.shopId) === Number(order && order.shopId);
  })[0] || null;
}

/**
 * 构造发货信息请求体（纯函数，便于单测）。
 * @returns {{skip:string}|{payload:object}}
 */
function buildPayload(d, order, tx, now) {
  if (!order || !order.express) return { skip: '订单没有物流信息' };
  if (!appid() || !secret()) return { skip: '微信小程序 AppID/Secret 未配置' };
  if (!tx || tx.status !== payment.PAYMENT_STATUS.PAID) return { skip: '没有已支付的微信支付流水' };
  if (tx.provider !== 'wechat') return { skip: '非微信支付订单（模拟/体验支付）' };
  const transactionId = String(tx.transactionId || order.transactionId || '');
  if (!transactionId || /^MOCKTX/i.test(transactionId)) return { skip: '缺少真实微信支付交易号' };

  const buyer = ((d && d.users) || []).filter(function (u) {
    return Number(u.userId) === Number(order.userId);
  })[0];
  const openid = String((buyer && buyer.openid) || '');
  if (!openid) return { skip: '缺少买家 openid' };

  const carrierCode = String(order.express.carrierCode || '').toLowerCase();
  const expressCompany = COURIER_CODES[carrierCode] || '';
  if (!expressCompany) {
    return { skip: '快递公司未映射到微信编码：' + (order.express.company || carrierCode || '未知') };
  }

  const mode = String(config.payment.wechat.mode || 'partner').toLowerCase();
  const mchid = mode === 'partner'
    ? String(tx.subMchid || '')
    : String(config.payment.wechat.mchid || '');
  if (!mchid) {
    return { skip: mode === 'partner' ? '店铺未配置微信支付二级商户号' : '未配置 WX_PAY_MCHID' };
  }

  const shop = shopOf(d, order);
  const contact = {};
  if (shop && shop.phone) contact.consignor_contact = String(shop.phone).slice(0, 32);
  if (order.receiverPhone) contact.receiver_contact = String(order.receiverPhone).slice(0, 32);

  return {
    payload: {
      order_key: {
        order_number_type: 2, // 2 = 微信支付订单号
        transaction_id: transactionId,
        mchid: mchid,
      },
      logistics_type: 1, // 1 = 实体物流配送
      delivery_mode: 1,  // 1 = 统一发货（一单一个运单号）
      shipping_list: [{
        tracking_no: String(order.express.no),
        express_company: expressCompany,
        item_desc: itemDescOf(order),
        contact: contact,
      }],
      upload_time: uploadTimeText(now || order.shipTime || Date.now()),
      payer_openid: openid,
    },
  };
}

/**
 * 上传发货信息（不抛错：失败写进 order.express.wechatUpload）
 * @returns {{status:'uploaded'|'skipped'|'failed', reason?:string}}
 */
async function uploadShippingInfo(ctx, order) {
  const d = ctx && ctx.d;
  let built;
  try {
    const tx = payment.findPaidPayment(d, order);
    built = buildPayload(d, order, tx, order && order.shipTime);
  } catch (e) {
    return { status: 'skipped', reason: e.message || '发货信息构造失败' };
  }
  if (built.skip) return { status: 'skipped', reason: built.skip };

  try {
    const token = await accessToken();
    const data = await fetchJson(
      UPLOAD_URL + '?access_token=' + encodeURIComponent(token),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(built.payload),
      },
      5000
    );
    if (Number(data.errcode || 0) !== 0) {
      throw new Error((data.errmsg || '上传发货信息失败') + '（errcode ' + data.errcode + '）');
    }
    return { status: 'uploaded' };
  } catch (e) {
    return { status: 'failed', reason: e.message || '上传发货信息失败' };
  }
}

/**
 * Coalesce concurrent work for the same order. All callers receive the same
 * in-flight promise; the key is released after success or failure so a later
 * retry can run again.
 */
async function runOnce(key, fn) {
  const taskKey = String(key);
  const pending = uploadInflight.get(taskKey);
  if (pending) return pending;
  const task = Promise.resolve().then(fn);
  uploadInflight.set(taskKey, task);
  try {
    return await task;
  } finally {
    if (uploadInflight.get(taskKey) === task) uploadInflight.delete(taskKey);
  }
}

module.exports = {
  COURIER_CODES,
  buildPayload,
  uploadShippingInfo,
  runOnce,
  uploadTimeText,
  accessToken,
};
