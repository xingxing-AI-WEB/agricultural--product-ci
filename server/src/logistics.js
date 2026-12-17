/**
 * 物流公司归一与运单号基础校验。
 *
 * 这里只负责“格式和承运商一致性”，不能证明单号已在快递公司揽收。
 * 真正的在途真实性由可配置的物流查询供应商完成，供应商不可用时不得把
 * format_valid 冒充成 verified。
 */

const crypto = require('crypto');
const { bizError } = require('./http');

const CARRIERS = [
  { code: 'zto', name: '中通快递', providerCode: 'zhongtong', aliases: ['中通', '中通快递'], pattern: /^(ZT)?\d{12,15}$/ },
  { code: 'yto', name: '圆通速递', providerCode: 'yuantong', aliases: ['圆通', '圆通速递', '圆通快递'], pattern: /^(YT)?\d{10,18}$/ },
  { code: 'yunda', name: '韵达快递', providerCode: 'yunda', aliases: ['韵达', '韵达快递', '韵达速递'], pattern: /^(YD)?\d{10,18}$/ },
  { code: 'sto', name: '申通快递', providerCode: 'shentong', aliases: ['申通', '申通快递', '申通速递'], pattern: /^(STO)?\d{10,18}$/ },
  { code: 'jtexpress', name: '极兔速递', providerCode: 'jtexpress', aliases: ['极兔', '极兔速递', '极兔快递'], pattern: /^(JT)?\d{10,18}$/ },
  { code: 'sf', name: '顺丰速运', providerCode: 'shunfeng', aliases: ['顺丰', '顺丰速运', '顺丰快递'], pattern: /^(SF)?\d{10,18}$/ },
  { code: 'jd', name: '京东物流', providerCode: 'jd', aliases: ['京东', '京东物流'], pattern: /^(JD)?[A-Z0-9]{10,24}$/ },
  { code: 'ems', name: '邮政快递包裹', providerCode: 'ems', aliases: ['邮政', '中国邮政', 'EMS', '邮政快递包裹'], pattern: /^[A-Z]{0,2}\d{9,16}[A-Z]{0,2}$/ },
];

function canonicalCarrier(company) {
  const raw = String(company || '').trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  return CARRIERS.filter(function (c) {
    return c.aliases.some(function (a) { return String(a).toUpperCase() === upper; });
  })[0] || null;
}

function normalizeWaybillNo(no) {
  return String(no || '').trim().replace(/\s+/g, '').replace(/-/g, '').toUpperCase();
}

function validateFormat(company, no) {
  const carrier = canonicalCarrier(company);
  const normalizedNo = normalizeWaybillNo(no);
  if (!normalizedNo) throw bizError(40002, '请填写快递运单号');
  if (normalizedNo.length < 6 || normalizedNo.length > 64) {
    throw bizError(40002, '运单号长度不正确，请核对后重新填写');
  }
  if (!/^[A-Z0-9]+$/.test(normalizedNo)) {
    throw bizError(40002, '运单号只能包含字母和数字，请核对后重新填写');
  }
  if (/^(\d)\1+$/.test(normalizedNo)) {
    throw bizError(40002, '运单号明显无效，请核对后重新填写');
  }
  if (carrier && !carrier.pattern.test(normalizedNo)) {
    throw bizError(40002, '运单号与所选的' + carrier.name + '不匹配，请核对后重新填写');
  }
  return {
    carrierCode: carrier ? carrier.code : 'other',
    providerCode: carrier ? carrier.providerCode : '',
    carrierName: carrier ? carrier.name : String(company || '').trim(),
    waybillNo: normalizedNo,
    formatValid: true,
  };
}

function md5(text) {
  return crypto.createHash('md5').update(String(text)).digest('hex').toUpperCase();
}

async function queryKuaidi100(checked, phone) {
  const customer = String(process.env.KD100_CUSTOMER || '').trim();
  const key = String(process.env.KD100_KEY || '').trim();
  if (!customer || !key || !checked.providerCode) {
    throw new Error('快递100凭证或承运商编码未配置');
  }
  const param = JSON.stringify({
    com: checked.providerCode,
    num: checked.waybillNo,
    phone: String(phone || '').trim().slice(-4),
    resultv2: '4',
  });
  const body = new URLSearchParams({
    customer: customer,
    sign: md5(param + key + customer),
    param: param,
  });
  const controller = new AbortController();
  const timer = setTimeout(function () {
    controller.abort();
  }, Math.max(1000, Number(process.env.XZ_LOGISTICS_TIMEOUT_MS || 5000)));
  try {
    const res = await fetch(process.env.XZ_LOGISTICS_ENDPOINT || 'https://poll.kuaidi100.com/poll/query.do', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: controller.signal,
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error('物流查询返回格式异常');
    }
    if (!res.ok) throw new Error(data.message || ('物流查询 HTTP ' + res.status));
    let rawEvents = data.data;
    if (typeof rawEvents === 'string') {
      try { rawEvents = JSON.parse(rawEvents); } catch (e) { rawEvents = []; }
    }
    const events = Array.isArray(rawEvents) ? rawEvents : [];
    if (events.length) {
      return {
        verifyStatus: 'verified',
        verificationNote: '物流供应商已返回轨迹',
        events: events.map(function (x) {
          return { time: String(x.ftime || x.time || ''), text: String(x.context || '') };
        }),
      };
    }
    if (String(data.status) === '201' || /暂无|无结果|查询不到/.test(String(data.message || ''))) {
      return {
        verifyStatus: 'pending_pickup',
        verificationNote: '单号格式有效，承运商暂未返回揽收轨迹',
        events: [],
      };
    }
    const status = String(data.status || data.returnCode || '');
    const message = String(data.message || '物流供应商未返回有效查询结果');
    throw new Error(status ? '物流供应商查询失败（' + status + '）：' + message : message);
  } finally {
    clearTimeout(timer);
  }
}

async function subscribeKuaidi100(checked, callbackUrl) {
  const key = String(process.env.KD100_KEY || '').trim();
  const url = String(callbackUrl || process.env.KD100_CALLBACK_URL || '').trim();
  if (!key || !url || !checked.providerCode) return { ok: false, reason: '物流订阅参数未配置' };
  const param = JSON.stringify({
    company: checked.providerCode,
    number: checked.waybillNo,
    key: key,
    parameters: { callbackurl: url, resultv2: '4', phone: String(checked.phone || '').slice(-4) },
  });
  const res = await fetch('https://poll.kuaidi100.com/poll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ schema: 'json', param: param }).toString(),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { data = { message: text }; }
  return { ok: res.ok && String(data.result) === 'true', reason: data.message || '' };
}

function parseKuaidi100Callback(rawBody, headers) {
  const raw = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  const type = String(headers && (headers['content-type'] || headers['Content-Type']) || '');
  let paramText = '';
  let sign = '';
  if (type.indexOf('application/x-www-form-urlencoded') > -1) {
    const form = new URLSearchParams(raw);
    paramText = form.get('param') || '';
    sign = form.get('sign') || '';
  } else {
    let json;
    try { json = JSON.parse(raw); } catch (e) { json = {}; }
    paramText = typeof json.param === 'string' ? json.param : JSON.stringify(json.param || json);
    sign = json.sign || '';
  }
  const key = String(process.env.KD100_KEY || '').trim();
  /*
   * 安全修复（2026-11-23）：原实现是 `if (key && (...)) throw`，即 KD100_KEY
   * 未配置时整段验签被短路跳过（fail-open）——任何人都能 POST 一条不带签名的
   * 回调，给任意运单追加「已签收」等轨迹，售后争议的关键证据可被伪造。
   *
   * 改为 fail-closed：未配置密钥时直接拒绝回调。本地联调若确需无签名回调，
   * 必须显式设置 XZ_LOGISTICS_CALLBACK_ALLOW_UNSIGNED=true（默认关闭，
   * 生产环境不要打开）。
   */
  if (!key) {
    const allowUnsigned = String(process.env.XZ_LOGISTICS_CALLBACK_ALLOW_UNSIGNED || '')
      .trim().toLowerCase() === 'true';
    if (!allowUnsigned) {
      throw bizError(40110, '物流回调未启用（缺少 KD100_KEY），已拒绝该回调');
    }
  } else if (!sign || sign.toUpperCase() !== md5(paramText + key).toUpperCase()) {
    throw bizError(40110, '物流回调签名错误');
  }
  let payload;
  try { payload = JSON.parse(paramText); } catch (e) {
    throw bizError(40007, '物流回调参数格式错误');
  }
  return payload;
}

function applyTrackingPayload(d, payload) {
  const p = payload || {};
  const result = p.lastResult || p;
  const no = String(result.nu || result.number || p.nu || p.number || '').trim();
  const company = String(result.com || result.company || p.com || p.company || '').trim();
  if (!no) return { updated: false, reason: 'missing_waybill' };
  const order = (d.orders || []).filter(function (o) {
    return o.express && String(o.express.no) === no &&
      (!company || !o.express.providerCode || String(o.express.providerCode) === company);
  })[0];
  if (!order) return { updated: false, reason: 'order_not_found' };
  const rows = Array.isArray(result.data) ? result.data : [];
  const existing = {};
  (order.express.traces || []).forEach(function (x) {
    existing[String(x.time) + '|' + String(x.text)] = true;
  });
  let changed = false;
  rows.forEach(function (x) {
    const event = {
      time: String(x.ftime || x.time || ''),
      text: String(x.context || x.status || ''),
    };
    const key = event.time + '|' + event.text;
    if (event.text && !existing[key]) {
      order.express.traces.push(event);
      existing[key] = true;
      changed = true;
    }
  });
  order.express.traces.sort(function (a, b) { return String(b.time).localeCompare(String(a.time)); });
  order.express.lastTrackedAt = Date.now();
  if (rows.length) {
    order.express.verifyStatus = 'verified';
    order.express.verificationNote = '物流供应商已返回轨迹';
  }
  if (result.state === '3') order.express.providerState = 'signed';
  else if (result.state !== undefined) order.express.providerState = String(result.state);
  /*
   * 签收即完成（F4）：此前这里只写 providerState='signed'，订单仍停在「待收货」，
   * 要么等买家手动确认，要么等 sweep 15 天后兜底自动确认——轨迹已经证明签收，
   * 却让结算 T+N 的起点白等半个月。
   *
   * 但状态迁移必须走 orderState.transition（乐观锁 + 状态流水 + 佣金/公益时长联动），
   * 而本模块是纯函数、只拿到 d，没有 ctx；直接改 status 会绕过状态机。
   * 因此这里只做判定并把结果回传，由调用方（mp.logistics 路由）带 ctx 执行迁移。
   * 判定条件刻意保守：只有明确 state==='3' 且订单当前确实处于待收货才提示可完成，
   * 已售后/已退款/已完成的单绝不因为一条轨迹被改写。
   */
  const signed = result.state === '3' &&
    Number(order.status) === 2 && !order.refund;
  return {
    updated: changed,
    orderNo: order.orderNo,
    traceCount: order.express.traces.length,
    signed: signed,
  };
}

/**
 * 对一条已判定「已签收」的轨迹执行订单完成迁移。
 * 单独导出，便于路由层在 ctx.save() 前调用；失败不影响轨迹入库。
 */
function confirmSigned(d, orderNo) {
  const o = (d.orders || []).filter(function (x) { return String(x.orderNo) === String(orderNo); })[0];
  if (!o) return { done: false, reason: 'order_not_found' };
  if (Number(o.status) !== 2) return { done: false, reason: 'not_wait_receive' };
  const orderState = require('./orderState');
  try {
    o.receiveTime = Date.now();
    o.finishTime = Date.now();
    o.deliverTime = o.deliverTime || o.receiveTime;
    orderState.transition({ d: d }, o, orderState.STATUS.DONE, {
      triggerEnd: 'SYSTEM', operatorId: 0, bizSeq: o.express && o.express.no || '',
      remark: '物流签收，系统自动确认收货',
    });
    require('./distribute').createCommissionOnDone({ d: d }, o);
  } catch (e) {
    // 状态机拒绝（并发下已被人工确认等）不视为错误：轨迹已入库，订单状态保持现状
    return { done: false, reason: e && e.message || 'transition_rejected' };
  }
  return { done: true, orderNo: o.orderNo };
}

/**
 * 发货前校验。默认只做格式校验；配置 query 后调用真实物流供应商。
 * pending_pickup 表示“尚未揽收/暂无轨迹”，不能假装成 verified。
 */
async function verifyShipment(company, no, options) {
  const checked = validateFormat(company, no);
  /*
   * 快递100 暂不接入（2026-11-16 客户确认先保证发货通畅）：
   * 默认只做格式校验，不发任何外部请求；以后接入时显式设置
   * XZ_LOGISTICS_VERIFY_MODE=query 并配好 KD100_CUSTOMER/KD100_KEY 即可。
   */
  const mode = String(process.env.XZ_LOGISTICS_VERIFY_MODE || 'format').toLowerCase();
  const provider = String(process.env.XZ_LOGISTICS_PROVIDER || 'kuaidi100').toLowerCase();
  const required = process.env.XZ_LOGISTICS_PROVIDER_REQUIRED === 'true';
  const now = Date.now();
  if (mode !== 'query') {
    return Object.assign(checked, {
      verifyStatus: 'format_valid',
      verifyProvider: '',
      verificationNote: '仅完成承运商与运单号格式校验',
      verifiedAt: now,
      events: [],
    });
  }
  try {
    let result;
    if (provider === 'kuaidi100') result = await queryKuaidi100(checked, options && options.phone);
    else throw new Error('不支持的物流供应商：' + provider);
    if (result.verifyStatus === 'pending_pickup' && process.env.XZ_LOGISTICS_BLOCK_PENDING === 'true') {
      throw new Error('承运商暂未查到该运单，请揽收后再发货');
    }
    return Object.assign(checked, result, {
      verifyProvider: provider,
      verifiedAt: now,
    });
  } catch (e) {
    if (required) throw bizError(40002, '物流真实性校验失败：' + e.message);
    return Object.assign(checked, {
      verifyStatus: 'provider_unavailable',
      verifyProvider: provider,
      verificationNote: '格式有效，物流供应商暂时不可用：' + e.message,
      verifiedAt: now,
      events: [],
    });
  }
}

module.exports = {
  CARRIERS,
  canonicalCarrier,
  normalizeWaybillNo,
  validateFormat,
  verifyShipment,
  subscribeKuaidi100,
  parseKuaidi100Callback,
  applyTrackingPayload,
  confirmSigned,
};
