/**
 * 运营端（B 端）规则与视图组装
 *
 * 契约来源：admin/src/api/*.ts + admin/src/mock/index.ts（字段名逐一对齐，
 * 前端页面零改动即可切到本服务端）。
 */

const store = require('./store');
const util = require('./util');
const rules = require('./rules');
const productCatalog = require('./productCatalog');
const platformConfig = require('./platformConfig');

/** 业务常量（与 admin/src/config/constants.ts BIZ 对齐） */
const BIZ = {
  /** 待接单超时：按支付时间起算 24 小时（社区履约口径） */
  ACCEPT_TIMEOUT_MS: 24 * 60 * 60 * 1000,
  URGE_MAX_TIMES: 2,
  PAGE_SIZE: 20,
  SUPER_ADMIN_LIMIT: 2,
};

/** 销售口径：只认已付款及之后、退款完成前的订单。待付款、已取消、已退款都不算。 */
const SALES_STATUS = [1, 2, 3, 5];

function isSalesOrder(order) {
  return !!order && SALES_STATUS.indexOf(Number(order.status)) > -1;
}

const CATEGORY_NAMES = productCatalog.CATEGORIES.reduce(function (out, row) {
  out[row.categoryKey] = row.name;
  return out;
}, {});

/* ---------------- 权限 ---------------- */

/** 角色权限并集（SUPER_ADMIN 视为全量） */
function permissionsOf(d, admin) {
  if (!admin) return [];
  const codes = admin.roleCodes || [];
  if (codes.indexOf('SUPER_ADMIN') > -1) return ['*'];
  const set = [];
  codes.forEach(function (code) {
    const role = (d.roles || []).filter(function (r) { return r.roleCode === code && r.status === 1; })[0];
    if (!role) return;
    (role.permissions || []).forEach(function (p) {
      if (set.indexOf(p) === -1) set.push(p);
    });
  });
  return set;
}

/** 权限匹配：支持 * 、模块级 mod:* */
function hasPermission(d, admin, code) {
  if (!admin || !code) return false;
  const owned = permissionsOf(d, admin);
  if (owned.indexOf('*') > -1) return true;
  if (owned.indexOf(code) > -1) return true;
  return owned.indexOf(String(code).split(':')[0] + ':*') > -1;
}

const PERMISSION_TREE = [
  { label: '总览', children: [{ label: '工作台', children: [{ label: '查看', code: 'dashboard:view' }] }] },
  {
    // 商家端（AU 角色）：与运营端共用一套权限体系，但数据域被 merchantScope 收窄到本店
    label: '商家端',
    children: [
      {
        label: '经营工作台',
        children: [{ label: '查看', code: 'merchant:merchant:view' }],
      },
      {
        label: '店铺设置',
        children: [{ label: '保存', code: 'merchant:shop:save' }],
      },
    ],
  },
  {
    label: '业务管理',
    children: [
      {
        label: '商品管理',
        children: [
          { label: '查看', code: 'goods:goods:view' },
          { label: '新增/编辑', code: 'goods:goods:save' },
          { label: '上架/下架', code: 'goods:goods:status' },
          { label: '代改农户商品', code: 'goods:goods:onbehalf' },
        ],
      },
      {
        label: '订单管理',
        children: [
          { label: '查看', code: 'order:order:view' },
          { label: '催付', code: 'order:order:urge' },
          { label: '售后处理', code: 'order:order:aftersale' },
          { label: '查看完整收件信息', code: 'order:contact:view' },
          { label: '快递发货', code: 'order:fulfill:accept' },
          { label: '佣金台账', code: 'fund:commission:view' },
        ],
      },
      {
        label: '店铺管理',
        children: [
          { label: '查看', code: 'shop:shop:view' },
          { label: '新增/编辑', code: 'shop:shop:save' },
          { label: '入驻审核', code: 'shop:shop:audit' },
          { label: '启停店铺', code: 'shop:shop:status' },
        ],
      },
      {
        label: '资金台账',
        children: [
          { label: '查看', code: 'finance:ledger:view' },
          { label: '导出', code: 'finance:ledger:export' },
          { label: '人工冲正', code: 'finance:ledger:adjust' },
        ],
      },
      {
        label: '农户管理',
        children: [
          { label: '查看（脱敏）', code: 'farmer:farmer:view' },
          { label: '认证审核', code: 'farmer:farmer:audit' },
          { label: '代建/重置入驻', code: 'farmer:farmer:save' },
          { label: '导出名单', code: 'farmer:farmer:export' },
          { label: '查看认证材料（敏感）', code: 'farmer:material:view' },
        ],
      },
      {
        // 用户聚合（只读）：跨台账按 userId 把人摊开，不含任何写操作，
        // 因此与「发放爱心值」「处理换零钱」等权限点严格分离
        label: '用户查询',
        children: [
          { label: '查看用户聚合', code: 'user:user:view' },
        ],
      },
    ],
  },
  {
    label: '内容与数据',
    children: [
      {
        label: '助残专区',
        children: [
          { label: 'Banner 查看', code: 'charity:banner:view' },
          { label: 'Banner 编辑', code: 'charity:banner:save' },
          { label: 'Banner 上下架', code: 'charity:banner:status' },
          { label: '内容查看', code: 'charity:content:view' },
          { label: '内容编辑', code: 'charity:content:save' },
          { label: '内容发布/撤回', code: 'charity:content:publish' },
          /*
           * 以下内容与荣誉 / 线索 / 证书 / 视频组的权限码，原先**整组缺失**：
           * 前端 constants.ts 已登记、页面用 v-perm 控制，但服务端权限树没有对应节点
           * → 角色编辑器勾不上，运营只能靠超管，且非超管调接口一律 40302。
           * 这里补齐，使前后端两棵权限树同源（审计 2026-11-27 发现）。
           */
          { label: '曝光位查看', code: 'content:exposure:view' },
          { label: '曝光位编辑', code: 'content:exposure:edit' },
          { label: '线索池查看', code: 'lead:view' },
          { label: '线索跟进', code: 'lead:follow' },
          { label: '拍摄任务查看', code: 'content:shoot:view' },
          { label: '拍摄任务派单/采用/作废', code: 'content:shoot:edit' },
          { label: '短视频查看', code: 'content:video:view' },
          { label: '短视频绑定/发布/重转/停用', code: 'content:video:edit' },
          { label: '捐赠证书查看', code: 'content:cert:view' },
          { label: '捐赠证书发放/作废', code: 'content:cert:edit' },
          { label: '代编辑故事文案（代发布）', code: 'farmer:story:edit' },
          { label: '爱心捐赠台账查看', code: 'fund:donation:view' },
          { label: '公益时长审核查看', code: 'fund:duration:view' },
          { label: '公益时长审核处理', code: 'fund:duration:edit' },
          /*
           * 公益项目审核（P1 T3.4）：项目内容改动后先审后上 C 端。
           * 与内容审核（charity:content:publish）分开授权——项目涉及资金出口
           * （捐赠入口），审核权按计划授予超管+运营；view/save 原有权码不动。
           */
          { label: '公益项目审核', code: 'charity:project:audit' },
          /*
           * 内容审核（设计稿 A40，2026-12-04 新增专属码）。
           * 原先复用 goods:goods:view，而 AU（商家）角色持有该码 →
           * 商家能进平台内容审核页看到全平台违规明细。专属码只授予平台角色。
           */
          { label: '内容审核查看', code: 'content:audit:view' },
          { label: '内容审核处置', code: 'content:audit:edit' },
        ],
      },
      {
        label: '数据统计',
        children: [
          { label: '查看', code: 'stats:stats:view' },
          { label: '数字下钻', code: 'stats:stats:drill' },
        ],
      },
      /*
       * 下面三组是 E/F 批次（曝光位 / 线索池 / 拍摄任务 / 荣誉证书）与
       * 「代编辑农户故事」「捐赠台账」的权限点。
       *
       * 它们早就被路由的 perm 引用、也被种子角色硬编码授予，但一直没进这棵树：
       * 结果是非超管角色在「角色管理」里根本勾不到这些项，新建一个运营角色时
       * 这些功能一律 40302；种子里的 OPERATOR 能点开纯属写死了权限数组。
       * 权限树是运营端唯一可授予权限的来源，路由用到的码必须全在这里出现。
       */
      {
        label: '内容与荣誉',
        children: [
          {
            label: '曝光位管理',
            children: [
              { label: '查看', code: 'content:exposure:view' },
              { label: '编辑/启停', code: 'content:exposure:edit' },
            ],
          },
          {
            label: '招商线索池',
            children: [
              { label: '查看', code: 'lead:view' },
              { label: '跟进', code: 'lead:follow' },
            ],
          },
          {
            label: '拍摄任务',
            children: [
              { label: '查看', code: 'content:shoot:view' },
              { label: '派单/流转', code: 'content:shoot:edit' },
            ],
          },
          {
            label: '荣誉证书',
            children: [
              { label: '查看', code: 'content:cert:view' },
              { label: '颁发/作废', code: 'content:cert:edit' },
            ],
          },
          { label: '代编辑农户故事', code: 'farmer:story:edit' },
        ],
      },
    ],
  },
  {
    label: '财务',
    children: [
      {
        label: '结算管理',
        children: [
          { label: '查看结算单', code: 'settlement:settlement:view' },
          { label: '导出结算单', code: 'settlement:settlement:export' },
          { label: '标记已结算', code: 'settlement:settlement:confirm' },
          { label: '查看欠款挂账', code: 'settlement:debt:view' },
        ],
      },
      {
        label: '分账参数配置',
        children: [
          { label: '查看配置', code: 'fund:settlement:view' },
          { label: '修改配置 / 回滚', code: 'fund:settlement:edit' },
        ],
      },
      {
        label: '爱心值台账',
        children: [
          { label: '查看账户与流水', code: 'fund:love:view' },
          { label: '处理换零钱（打款/拒绝）', code: 'fund:love:exchange' },
          { label: '发放爱心值（仅超管）', code: 'fund:love:grant' },
          { label: '查看公益时长台账', code: 'fund:duration:view' },
          { label: '审核历史兑换单（发放/拒绝）', code: 'fund:duration:edit' },
          { label: '发放公益时长', code: 'fund:duration:grant' },
          // 捐赠台账（F 批次）：路由用 fund:donation:view，之前树里没有 → 勾不到
          { label: '查看捐赠台账', code: 'fund:donation:view' },
          /*
           * 风控复核（P1 T3.2/T3.5）：view 看「自捐拦截事件 + 退款回滚流水 + 透支户」，
           * dispose 才能动复核结论 / 登记追偿。为什么分开：
           * 复核是给风控事件定性的写动作、追偿是对用户资产的处置动作，
           * 与「看一眼台账」不是一个级别 —— 沿用本文件 view/exchange/grant 的分离惯例。
           */
          { label: '查看风控事件与退款回滚', code: 'fund:risk:view' },
          { label: '复核/处置风控事件（仅超管）', code: 'fund:risk:dispose' },
        ],
      },
    ],
  },
  {
    label: '系统',
    children: [
      { label: '消息中心', children: [{ label: '查看', code: 'message:message:view' }] },
      {
        label: '角色管理',
        children: [
          { label: '查看', code: 'system:role:view' },
          { label: '新建/编辑', code: 'system:role:save' },
          { label: '分配角色', code: 'system:role:assign' },
        ],
      },
      {
        label: '账号管理',
        children: [
          { label: '查看', code: 'system:admin:view' },
          { label: '新建/编辑', code: 'system:admin:save' },
        ],
      },
      {
        label: '审计',
        children: [
          { label: '操作日志', code: 'system:audit:view' },
          { label: '材料访问记录', code: 'system:material-log:view' },
          /*
           * 协议同意记录（2026-12-10）：合规自证材料 —— 监管问询/用户投诉时
           * 要能回答「这个用户在哪一版协议上点过同意」。只读，不给写权限。
           */
          { label: '协议同意记录', code: 'agreement:view' },
        ],
      },
    ],
  },
];

/* ---------------- 日志 ---------------- */

/**
 * 操作日志（合规：不可篡改，只 INSERT）
 * 同时写入 C 端兼容字段（time / target / detail），两端共用一条记录。
 */
function writeOperationLog(d, admin, module, action, targetId, targetDesc, before, after) {
  if (!d.seq.auditLog) d.seq.auditLog = 100;
  d.seq.auditLog += 1;
  const now = Date.now();
  const safeDesc = maskSensitiveText(targetDesc);
  d.auditLogs.unshift({
    id: d.seq.auditLog,
    logId: d.seq.auditLog,
    adminId: admin ? admin.adminId : 0,
    adminName: admin ? admin.name : '匿名',
    module: module,
    action: action,
    targetId: String(targetId === undefined || targetId === null ? '' : targetId),
    targetDesc: safeDesc,
    // 审计日志可能落手机号 / 身份证 / 银行卡：写库前统一脱敏，不能靠各路由自觉
    beforeJson: JSON.stringify(sanitizeSensitive(before === undefined ? {} : before)),
    afterJson: JSON.stringify(sanitizeSensitive(after === undefined ? {} : after)),
    // 真实 IP / 地点由 app.js 在请求结束时回填；这里留空，绝不写死假地址。
    ip: '',
    location: '',
    createTime: util.formatTime(now, 'YYYY-MM-DD HH:mm:ss'),
    // C 端兼容字段
    target: safeDesc,
    detail: action,
    time: now,
    timeText: util.formatTime(now, 'YYYY-MM-DD HH:mm:ss'),
  });
  if (d.auditLogs.length > 2000) d.auditLogs.length = 2000;
  return d.auditLogs[0];
}

/**
 * 材料访问记录（敏感：每次访问必留痕）
 *
 * 材料键历史上出现过 `id-card-back`（短横线）和 `id_card`（旧身份证键），
 * 统一归一成下划线键再落库，避免运营端把原始英文键当材料名展示。
 */
function normalizeMaterialType(type) {
  const raw = String(type || '').trim().replace(/-/g, '_');
  // 旧数据只有一个 id_card，按业务含义视为身份证正面
  return raw === 'id_card' ? 'id_card_front' : raw;
}

function writeMaterialLog(d, admin, farmerId, farmerName, materialType, purpose) {
  if (!d.seq.materialLog) d.seq.materialLog = 100;
  d.seq.materialLog += 1;
  const now = Date.now();
  const type = normalizeMaterialType(materialType);
  d.materialLogs.unshift({
    id: d.seq.materialLog,
    logId: d.seq.materialLog,
    farmerId: farmerId,
    farmerName: farmerName,
    adminId: admin ? admin.adminId : 0,
    adminName: admin ? admin.name : '匿名',
    materialType: type,
    materialName: rules.materialTypeMeta(type).name + '.jpg',
    action: 'view',
    purpose: purpose || '农户认证审核',
    // 真实 IP / 地点由 app.js 在请求结束时回填。
    ip: '',
    location: '',
    createTime: util.formatTime(now, 'YYYY-MM-DD HH:mm:ss'),
    // C 端兼容字段
    time: now,
    timeText: util.formatTime(now, 'YYYY-MM-DD HH:mm'),
  });
  return d.materialLogs[0];
}

/** 运营端站内信（认证 / 订单 / 资金 / 商品 / 线索 / 内容） */
function pushAdminMessage(d, type, title, content, link, noticeKey, opts) {
  if (!d.adminMessages) d.adminMessages = [];
  const key = String(noticeKey || '');
  /*
   * 业务幂等键：同一运营事件重复触发时只保留一条消息。
   * 例：退款回冲、商品强制下架、店铺审核被重复请求时，消息不能叠加。
   */
  if (key && d.adminMessages.some(function (m) {
    return String(m.noticeKey || '') === key;
  })) {
    return null;
  }
  // targetRole：定向角色可见（资金告警只给 SUPER_ADMIN）；空 = 所有运营可见
  const targetRole = opts && opts.targetRole ? String(opts.targetRole) : '';
  d.seq.adminMessage = (d.seq.adminMessage || 100) + 1;
  d.adminMessages.unshift({
    id: d.seq.adminMessage,
    type: type,
    title: title,
    content: content,
    link: link,
    readFlag: false,
    createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
    ...(key ? { noticeKey: key } : {}),
    ...(targetRole ? { targetRole: targetRole } : {}),
  });
  return d.adminMessages[0];
}

/* ---------------- 工具 ---------------- */

function dayKey(v) {
  return util.formatTime(v, 'YYYY-MM-DD');
}

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

/** 审计日志文本脱敏：手机号 / 身份证 / 银行卡，保留可追溯的首尾位 */
function maskSensitiveText(text) {
  return String(text == null ? '' : text)
    // 手机号：前后都不能还是数字，避免把 14 位订单号截出 11 位
    .replace(/(?<!\d)(1[3-9]\d{9})(?!\d)/g, function (m) {
      return m.slice(0, 3) + '****' + m.slice(-4);
    })
    // 身份证：18 位（末位可为 X）
    .replace(/(?<!\d)(\d{17}[\dXx])(?!\d)/g, function (m) {
      return m.slice(0, 3) + '********' + m.slice(-4);
    })
    // 银行卡：16–19 位连续数字
    .replace(/(?<!\d)(\d{4})\d{8,11}(\d{4})(?!\d)/g, '$1****$2');
}

/** 递归脱敏对象/数组里的字符串；beforeJson / afterJson 不再落明文手机号 */
function sanitizeSensitive(value) {
  if (typeof value === 'string') return maskSensitiveText(value);
  if (Array.isArray(value)) return value.map(sanitizeSensitive);
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach(function (key) {
      const v = value[key];
      if (/phone|mobile|tel|idcard|id_card|contactphone/i.test(key)) {
        out[key] = maskPhone(v);
        return;
      }
      if (/^(receiverName|buyerName|contactName|holderName)$/i.test(key)) {
        out[key] = maskName(v);
        return;
      }
      out[key] = sanitizeSensitive(v);
    });
    return out;
  }
  return value;
}

/*
 * 用户选择「可关」：sensitiveMask=0 时这两个函数直接返回明文。
 *
 * 传 d（请求快照）才会按配置判断；不传时按「开」处理 ——
 * 让漏传 d 的老调用点保持原有脱敏行为，不会因为改造反而泄露明文。
 */
function maskName(name, d) {
  const s = String(name || '');
  if (!s) return '-';
  if (d && !require('./platformConfig').shouldMask(d)) return s;
  if (s.length === 1) return s;
  if (s.length === 2) return s[0] + '*';
  return s[0] + '*'.repeat(Math.min(s.length - 2, 2)) + s[s.length - 1];
}

function maskPhone(phone, d) {
  const s = String(phone || '');
  if (d && !require('./platformConfig').shouldMask(d)) return s;
  return s.length >= 11 ? s.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2') : util.maskPhone(s);
}

/** 内联 SVG 占位图（离线可用，避免演示环境加载外链失败） */
function placeholder(text, color, w, h) {
  const width = w || 400;
  const height = h || 400;
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' +
    '<rect width="100%" height="100%" fill="' + (color || '#3E8E5F') + '"/>' +
    '<text x="50%" y="50%" fill="#ffffff" font-size="' + Math.round(Math.min(width, height) / 8) +
    '" text-anchor="middle" dominant-baseline="middle">' + String(text || '').slice(0, 12) + '</text></svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64');
}

function withinRange(v, range) {
  const t = new Date(v).getTime();
  const now = Date.now();
  if (!range || range === 'all') return true;
  if (range === 'today') return dayKey(v) === dayKey(now);
  if (range === '7d') return now - t <= 7 * 86400000;
  if (range === '30d') return now - t <= 30 * 86400000;
  if (range === 'month') {
    const d = new Date(v);
    const n = new Date();
    return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth();
  }
  return true;
}

/**
 * 待发货超时判定（F1/F6）：口径来自平台设置「发货时效」，不再是硬编码 24h。
 *
 * 改造前这里取 BIZ.ACCEPT_TIMEOUT_MS（24 小时常量），运营在平台设置里把
 * 「发货时效」调成 48h 对判定毫无影响，页面也写着「尚未接入判定」。
 * 现在统一走 platformConfig.shipSla：它与商品详情页承诺、商家工作台预警同源。
 * 传了 d 才读配置；不传 d 时按默认 48h 兜底（与 FALLBACK 一致），
 * 保证老的「不传 d」调用点不会因为读不到配置而把所有单判成超时。
 */
function isAcceptOverdue(o, d) {
  const sla = platformConfig.shipSla(o, d || {}, Date.now());
  return !!(sla && sla.overdue);
}

function orderFarmerIncome(o) {
  return (o.items || []).reduce(function (s, i) { return s + (i.farmerIncome || 0); }, 0);
}

/* ---------------- 订单视图 ---------------- */

function adminOrderRow(o, d) {
  const first = (o.items || [])[0] || {};
  const totalQty = (o.items || []).reduce(function (s, i) { return s + i.qty; }, 0);
  const goodsText = (o.items || []).length > 1
    ? first.goodsName + ' ×' + first.qty + ' 等 ' + totalQty + ' 件'
    : first.goodsName + ' ×' + first.qty;
  const fv = d ? rules.fulfillView(o, d) : null;
  return {
    orderNo: o.orderNo,
    buyerName: maskName(o.receiverName),
    /*
     * 下单用户 ID：买家姓名是脱敏的（张*山），昵称与手机号也不下发，
     * 运营看到一行订单后无法确认「这是同一个小程序用户在别的模块里的记录」。
     * userId 是内部主键、非个人信息，下发它才能和爱心值台账 / 佣金台账对上人。
     */
    userId: Number(o.userId || 0),
    goodsText: goodsText,
    payAmountFen: o.payAmount,
    status: o.status,
    // v0.4 履约：老路径为 fulfillType=0 / fulfill=null，前端表格零改动
    fulfillType: Number(o.fulfillType || 0),
    fulfillTypeName: fv ? fv.typeName : '',
    shopName: fv ? fv.shopName : '',
    statusText: rules.fulfillStatusText(o),
    createTime: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm:ss'),
    payTime: o.payTime ? util.formatTime(o.payTime, 'YYYY-MM-DD HH:mm:ss') : '',
    urgeCount: o.urgeCount || 0,
  };
}

function adminOrderDetail(o, d) {
  const fv = d ? rules.fulfillView(o, d) : null;
  // 只有商家配送单才有配送轨迹：老路径历史单里的快递公司 / 运单号不再下发
  const isDelivery = Number(o.fulfillType || 0) === 2;
  /*
   * 结算快照：status=0 是「未配置挂起」——三科目比例没配齐，农户收益还没有口径。
   * 这种情况不能显示成 ¥0.00（会被当成「农户一分钱没赚」），前端按 pending 显示「待配置」。
   * 没有快照的历史单（种子数据）仍回落到 order_items.farmer_income，保持原展示。
   */
  const snap = d ? (d.settlementSnapshots || []).filter(function (s) {
    return String(s.orderNo) === String(o.orderNo);
  })[0] : null;
  const pending = !!snap && Number(snap.status) === 0;
  const lineIncome = {};
  if (snap && !pending && Array.isArray(snap.lines)) {
    snap.lines.forEach(function (l) {
      lineIncome[String(l.goodsId) + ':' + String(l.skuId)] = Number(l.supplierFen || 0);
    });
  }
  return {
    orderNo: o.orderNo,
    status: o.status,
    statusText: rules.fulfillStatusText(o),
    fulfillType: Number(o.fulfillType || 0),
    fulfill: fv,
    buyerName: maskName(o.receiverName),
    buyerPhone: maskPhone(o.receiverPhone),
    address: String(o.receiverAddress || '').slice(0, 6) + '***',
    // 批次 4 履约信息（快递公司 / 运单号轨迹；自提字段已删）
    fulfillTypeName: fv ? fv.typeName : '',
    shopName: fv ? fv.shopName : '',
    shopAddress: fv ? fv.shopAddress : '',
    expressTraces: isDelivery ? ((o.express && o.express.traces) || []) : [],
    items: (o.items || []).map(function (it) {
      const key = String(it.goodsId) + ':' + String(it.skuId);
      // 已配置：优先按快照行金额（补算后也不会停留在建单时的 0）
      const income = pending ? null
        : (lineIncome[key] !== undefined ? lineIncome[key] : Number(it.farmerIncome || 0));
      return Object.assign({}, it, {
        // 前端契约用 *Fen（mock 同口径）；缺这两列时订单详情会把单价/农户收益显示成 ¥0.00
        priceFen: Number(it.price || 0),
        farmerIncomeFen: income,
        priceYuan: round2(it.price / 100),
        farmerIncomeYuan: income === null ? null : round2(income / 100),
      });
    }),
    goodsAmountFen: o.totalAmount,
    freightFen: o.freightAmount,
    payAmountFen: o.payAmount,
    farmerIncomeFen: pending ? null
      : (snap ? Number(snap.supplierFen || 0) : orderFarmerIncome(o)),
    settlement: {
      pending: pending,
      status: snap ? Number(snap.status) : null,
      statusText: snap ? (['未配置挂起', '已配置', '已分账', '已回冲'][Number(snap.status)] || '') : '',
    },
    createTime: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm:ss'),
    payTime: o.payTime ? util.formatTime(o.payTime, 'YYYY-MM-DD HH:mm:ss') : '',
    paymentMode: o.paymentMode || '',
    paymentStatus: o.paymentStatus || 'unpaid',
    paymentStatusText: ({
      unpaid: '未支付',
      pending: '支付处理中',
      paid: '已支付',
      refunding: '退款处理中',
      refunded: '已退款',
      closed: '已关闭',
    })[o.paymentStatus || 'unpaid'] || o.paymentStatus || '未支付',
    outTradeNo: o.outTradeNo || '',
    transactionId: o.transactionId || '',
    shipTime: o.shipTime ? util.formatTime(o.shipTime, 'YYYY-MM-DD HH:mm:ss') : '',
    expressCompany: isDelivery ? ((o.express && o.express.company) || '') : '',
    expressNo: isDelivery ? ((o.express && o.express.no) || '') : '',
    // 微信「发货信息管理」同步结果：运营可据此判断是否需要重试
    wechatShippingUpload: isDelivery && o.express ? (o.express.wechatUpload || null) : null,
    urgeCount: o.urgeCount || 0,
    urgeTimes: o.urgeTimes || [],
    refundReason: (o.refund && o.refund.reason) || '',
    /*
     * 售后原因分类（F2）：运营端据此分流处理（质量/破损优先、物流类看轨迹）。
     * 历史单没有 reasonCode → resolve 用文案兜底推断，推不出则 category=other。
     */
    refundReasonCode: (o.refund && o.refund.reasonCode) || '',
    refundCategory: (o.refund && o.refund.category) ||
      ((require('./afterSale').resolve(o.refund || {}) || {}).category || ''),
    refundCategoryText: (function () {
      const info = require('./afterSale').resolve(o.refund || {});
      return info ? info.categoryText : '';
    })(),
    refundImages: (o.refund && Array.isArray(o.refund.images)) ? o.refund.images.slice() : [],
    refundRemark: (o.refund && o.refund.desc) || '',
    refundScenario: (o.refund && o.refund.scenario) || '',
    refundScenarioText: o.refund
      ? (o.refund.scenario === 'unreceived'
        ? '未收到货，仅退款'
        : o.refund.scenario === 'received'
          ? '已收到货，仅退款'
          : o.refund.scenario === 'cancelled'
            ? '未发货取消，自动退款'
            : '')
      : '',
    // 退款可追溯：单号 / 金额 / 申请与完成时间（仅退款单才有值）
    refundNo: (o.refund && o.refund.refundNo) || '',
    refundAmountFen: (o.refund && o.refund.amount) || 0,
    refundApplyTime: (o.refund && o.refund.applyTime) || '',
    refundFinishTime: (o.refund && o.refund.finishTime) || '',
    refundStatus: (o.refund && o.refund.status) || 0,
    refundStatusText: o.refund
      ? (({ 0: '待审核', 1: '审核通过', 2: '已驳回', 3: '已退款', 4: '退款中', 5: '退款失败' })[
        Number(o.refund.status)
      ] || '处理中')
      : '',
    refundVoucher: (o.refund && o.refund.images && o.refund.images[0]) || '',
    afterSaleResult: o.afterSaleResult || '',
    acceptOverdue: isAcceptOverdue(o, d),
    /*
     * 发货时限明细（F6）：让运营端直接展示「还剩 X 小时」而不是只有一个布尔红点。
     * 只对待发货订单有值，其它状态为 null，前端不必再自己算一遍。
     */
    shipSla: (function () {
      const sla = platformConfig.shipSla(o, d || {}, Date.now());
      if (!sla) return null;
      return {
        deliverHours: sla.deliverHours,
        dueAt: sla.dueAt,
        dueAtText: util.formatTime(sla.dueAt, 'YYYY-MM-DD HH:mm'),
        remainHours: Math.floor(sla.remainMs / 3600000),
        overdue: sla.overdue,
        warn: sla.warn,
      };
    })(),
  };
}

/* ---------------- 商品视图 ---------------- */

function goodsSpecs(g) {
  if (Array.isArray(g.specs) && g.specs.length) return g.specs.slice();
  return (g.skus || []).map(function (s) { return s.specName; });
}

function adminGoodsRow(g, d) {
  return {
    id: g.goodsId,
    name: g.name,
    categoryKey: g.categoryKey,
    categoryName: CATEGORY_NAMES[g.categoryKey] || (d && d.categories.filter(function (c) {
      return c.categoryKey === g.categoryKey;
    })[0] || {}).name || '',
    farmerId: g.farmerId,
    farmerName: g.farmerName,
    priceFen: g.price,
    stock: g.stock,
    status: g.status,
    offlineReason: g.offlineReason || '',
    offlineSuggestion: g.offlineSuggestion || '',
    offlineByAdminId: Number(g.offlineByAdminId || 0),
    offlineByName: g.offlineByName || '',
    offlineTime: g.offlineTime || '',
    reviewStatus: g.reviewStatus || '',
    reviewSubmitTime: g.reviewSubmitTime || '',
    image: g.mainImage,
    images: g.images || [g.mainImage],
    isCharity: !!g.isCharity,
    isHandmade: !!g.isHandmade,
    goodsType: Number(g.goodsType || 1),
    licenseType: g.licenseType || '',
    licenseUrl: g.licenseUrl || '',
    licenseIssuer: g.licenseIssuer || '',
    videoUrl: g.videoUrl || '',
    videoPoster: g.videoPoster || '',
    primaryVideoId: Number(g.primaryVideoId || 0),
    sales: g.soldCount || 0,
  };
}

function adminGoodsDetail(g, d) {
  const base = adminGoodsRow(g, d);
  const specs = goodsSpecs(g);
  return Object.assign(base, {
    specs: specs,
    skus: (g.skus || []).map(function (s) {
      return {
        skuId: s.skuId,
        spec: s.specName,
        priceFen: s.price,
        stock: s.stock,
        image: g.mainImage,
      };
    }),
    swiper: g.images || [g.mainImage],
    description: g.desc || '',
    // 统一媒体列表（含转码状态与草稿行）；没有媒体行时按旧字段推导，id=0
    media: d ? require('./goodsMedia').adminView(d, g) : [],
  });
}

/* ---------------- 统计 ---------------- */

function completedOrders(d) {
  return d.orders.filter(function (o) { return o.status === 3; });
}

function trendData(d, days) {
  const dates = [];
  const amounts = [];
  const orders = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(Date.now() - i * 86400000);
    const key = dayKey(date);
    const dayOrders = d.orders.filter(function (o) {
      return dayKey(o.createTime) === key && isSalesOrder(o);
    });
    dates.push((date.getMonth() + 1) + '-' + date.getDate());
    orders.push(dayOrders.length);
    amounts.push(round2(dayOrders.reduce(function (s, o) { return s + o.payAmount; }, 0) / 100));
  }
  return { dates: dates, amounts: amounts, orders: orders };
}

function categoryPie(d) {
  const map = {};
  const order = [];
  completedOrders(d).forEach(function (o) {
    (o.items || []).forEach(function (it) {
      const g = rules.findGoods(it.goodsId);
      const name = (g && CATEGORY_NAMES[g.categoryKey]) || '其他';
      if (!(name in map)) {
        map[name] = 0;
        order.push(name);
      }
      map[name] += it.price * it.qty;
    });
  });
  return order.map(function (name) {
    return { name: name, value: round2(map[name] / 100) };
  });
}

function farmerTop(d, limit) {
  /*
   * 口径（问题5）：累计带动增收 = `farmer_income` 台账全量求和，
   * 与 farmerFund.overview().incomeTotalFen 完全等价 —— 这里不直接调 farmerFund，
   * 是为了保留 C 的单次遍历索引：逐农户调 overview 会把每人都扫一遍台账，
   * 农户数 × 收益行数会把统计页拖垮。
   */
  const incomeByFarmer = {};
  (d.farmerIncome || []).forEach(function (row) {
    const id = Number(row.farmerId || 0);
    if (!id) return;
    incomeByFarmer[id] = (incomeByFarmer[id] || 0) + Number(row.incomeFen || 0);
  });
  return (d.farmers || [])
    .filter(function (f) { return Number(f.certStatus) === 1; })
    .map(function (f) {
      const incomeFen = incomeByFarmer[Number(f.farmerId)] || 0;
      return { name: f.name, value: round2(incomeFen / 100 / 10000), incomeFen: incomeFen };
    })
    // 排行与农户管理同口径：只排真实收益 > 0 的农户，避免旧演示收入混进榜单
    .filter(function (f) { return f.incomeFen > 0; })
    .sort(function (a, b) { return b.incomeFen - a.incomeFen; })
    .slice(0, limit)
    .reverse();
}

/** 平台数据（含历史基线，口径与 C 端一致） */
function platformStat(d) {
  const stat = rules.platformStat(d);
  return stat;
}

module.exports = {
  BIZ,
  SALES_STATUS,
  isSalesOrder,
  CATEGORY_NAMES,
  PERMISSION_TREE,
  permissionsOf,
  hasPermission,
  writeOperationLog,
  writeMaterialLog,
  pushAdminMessage,
  dayKey,
  round2,
  maskName,
  maskPhone,
  maskSensitiveText,
  sanitizeSensitive,
  placeholder,
  withinRange,
  isAcceptOverdue,
  orderFarmerIncome,
  adminOrderRow,
  adminOrderDetail,
  goodsSpecs,
  adminGoodsRow,
  adminGoodsDetail,
  completedOrders,
  trendData,
  categoryPie,
  farmerTop,
  platformStat,
  store: store,
};
