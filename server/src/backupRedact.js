/**
 * 数据库备份脱敏（S0-3）—— 按列脱敏，不做全文正则替换。
 *
 * 背景
 * ----
 * `backup_db.js` 导出的整库 SQL 里含大量个人敏感信息：
 *   农户身份证号 / 残疾证号 / 手机号、订单收件人姓名电话地址、
 *   爱心值换零钱的收款人姓名与银行卡号、用户 openid、管理员口令哈希与 MFA 密钥……
 * 备份文件会落盘在 server/backups（可能被同步到异地/外发运维），
 * 文档里该做的是「备份同步脱敏」。
 *
 * 为什么按列而不是全文件正则
 * --------------------------
 * 1. 会误伤：订单号/流水号里也会出现 11 位数字，手机号正则会把它截断；
 * 2. 会漏：JSON 列里的姓名/地址转义后会变成 `\uXXXX`，正则匹配不到；
 * 3. 无法区分「该脱敏的 phone」与「该保留的 platform_settings.service_phone（客服电话）」。
 * 按「表 + 列」精确指定，才能既脱敏又不破坏业务语义。
 *
 * 重要语义
 * --------
 * 脱敏后的备份**不是完整的恢复源**：证件号/手机号/地址被掩码，恢复后这些字段不可用。
 * 因此：
 *   - 完整备份（默认）用于灾难恢复；
 *   - 脱敏备份（--redact）用于审计、外包、异地留存等「有人可能看到文件」的场景。
 * 调用方必须知道自己在拿哪一种。
 */

/** 掩码类别 → 脱敏函数。
 *  已含 `*` 的值视为已脱敏，原样返回 —— 保证「重复脱敏幂等」：
 *  否则第二次会按「长度 12 的号码」走 else 分支，把 `193****5663` 再截成 `193****63`。 */
function alreadyMasked(s) {
  return s.indexOf('*') > -1;
}

function maskPhone(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || alreadyMasked(s)) return s;
  if (/^\d{11}$/.test(s)) return s.slice(0, 3) + '****' + s.slice(-4);
  if (s.length <= 4) return '*'.repeat(s.length);
  return s.slice(0, 3) + '****' + s.slice(-2);
}

function maskIdCard(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || alreadyMasked(s)) return s;
  if (s.length <= 4) return '*'.repeat(s.length);
  return s.slice(0, 3) + '*'.repeat(Math.max(0, s.length - 7)) + s.slice(-4);
}

function maskName(v) {
  const s = String(v == null ? '' : v);
  if (!s || alreadyMasked(s)) return s;
  if (s.length === 1) return s;
  if (s.length === 2) return s[0] + '*';
  return s[0] + '*'.repeat(Math.min(s.length - 2, 2)) + s[s.length - 1];
}

function maskAddress(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || alreadyMasked(s)) return s;
  if (s.length <= 6) return '***';
  return s.slice(0, 6) + '***';
}

function maskOpenid(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || alreadyMasked(s)) return s;
  if (s.length <= 10) return '***';
  return s.slice(0, 6) + '****' + s.slice(-4);
}

/** 收款账号：纯数字（手机/银行卡）保留头尾，其它（微信号）保留头 2 尾 2 */
function maskAccount(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || alreadyMasked(s)) return s;
  if (/^\d{8,}$/.test(s)) return s.slice(0, 4) + '****' + s.slice(-4);
  if (s.length <= 4) return '***';
  return s.slice(0, 2) + '****' + s.slice(-2);
}

/** 口令哈希 / MFA 密钥 / 激活码：直接打码，不留任何片段（哈希也不该出现在可分享的备份里） */
function maskSecret(v) {
  const s = String(v == null ? '' : v);
  if (!s) return s;
  return '[REDACTED]';
}

const MASKERS = {
  phone: maskPhone,
  idcard: maskIdCard,
  name: maskName,
  address: maskAddress,
  openid: maskOpenid,
  account: maskAccount,
  secret: maskSecret,
};

/**
 * 表 → 列 → 掩码类别。
 *
 * 只列「真正敏感且非脱敏不可」的列；像 platform_settings.service_phone（客服电话）、
 * admin_users.account（登录账号，恢复后还要用）刻意不列，保持原值。
 */
const COLUMN_RULES = {
  farmers: { phone: 'phone', contact_name: 'name', id_card_no: 'idcard', disability_card_no: 'idcard' },
  farmer_profiles: { phone: 'phone', contact_name: 'name' },
  farmer_stores: { dispatch_contact_name: 'name', dispatch_phone: 'phone', dispatch_address: 'address' },
  pickup_points: { contact_name: 'name', contact_phone: 'phone', address: 'address' },
  addresses: { name: 'name', phone: 'phone', detail: 'address' },
  orders: { receiver_name: 'name', receiver_phone: 'phone', receiver_address: 'address' },
  love_exchanges: { payee_name: 'name', payee_account: 'account', payee_phone: 'phone' },
  leads: { name: 'name', phone: 'phone' },
  shops: {
    phone: 'phone', address: 'address',
    license_no: 'account', license_name: 'name', license_img: 'secret',
  },
  farmer_qualifications: { certificate_no: 'account', file_url: 'secret' },
  messages: { title: 'secret', content: 'secret' },
  admin_messages: { title: 'secret', content: 'secret' },
  mp_users: { openid: 'openid' },
  payment_transactions: { payer_openid: 'openid' },
  admin_users: { password: 'secret', mfa_secret: 'secret', activate_code: 'secret' },
  certificates: { holder_name: 'name' },
};

/** 某张表是否含需要脱敏的列 */
function hasRules(table) {
  return !!(COLUMN_RULES[table] && Object.keys(COLUMN_RULES[table]).length);
}

/**
 * 脱敏一行（返回新对象，不改入参）。
 * 未登记的列原样保留；表不在规则里时原样返回浅拷贝。
 */
function redactRow(table, row) {
  const rules = COLUMN_RULES[table];
  if (!rules || !row) return row;
  const out = Object.assign({}, row);
  Object.keys(rules).forEach(function (col) {
    if (!Object.prototype.hasOwnProperty.call(out, col)) return;
    const raw = out[col];
    if (raw === null || raw === undefined || raw === '') return;
    const mask = MASKERS[rules[col]];
    if (mask) out[col] = mask(raw);
  });
  return out;
}

/** 批量脱敏：返回新数组 */
function redactRows(table, rows) {
  if (!hasRules(table) || !Array.isArray(rows)) return rows || [];
  return rows.map(function (r) { return redactRow(table, r); });
}

/** 统计一次脱敏覆盖：用于备份日志与测试断言 */
function planSummary() {
  const tables = Object.keys(COLUMN_RULES);
  let columns = 0;
  tables.forEach(function (t) { columns += Object.keys(COLUMN_RULES[t]).length; });
  return { tables: tables.length, columns: columns };
}

/** 脱敏备份文件头（追加到 SQL 顶部，运维打开文件第一眼就知道这不是完整恢复源） */
function banner() {
  return [
    '-- ============================================================',
    '-- ⚠️ 本备份已脱敏（S0-3）：身份证/残疾证号、手机号、姓名、地址、',
    '--    收款账号、openid、证照编号、管理员口令与 MFA 密钥、站内信正文均已掩码。',
    '--    可用于审计 / 外包 / 异地留存；**不能**作为整库恢复的唯一来源',
    '--    （恢复后上述字段不可用）。完整备份请用不带 --redact 的导出。',
    '-- ============================================================',
  ].join('\n');
}

module.exports = {
  COLUMN_RULES: COLUMN_RULES,
  hasRules: hasRules,
  redactRow: redactRow,
  redactRows: redactRows,
  planSummary: planSummary,
  banner: banner,
  // 掩码函数单独导出：测试钉死口径
  maskPhone: maskPhone,
  maskIdCard: maskIdCard,
  maskName: maskName,
  maskAddress: maskAddress,
  maskOpenid: maskOpenid,
  maskAccount: maskAccount,
};
