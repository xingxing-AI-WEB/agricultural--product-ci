/**
 * 地址展示 / 录入清洗
 *
 * 2026-11-16 实测脏数据：
 *   - 「河南省周口市承包地（详细发货地址待人工核验）」：内部占位文案外露
 *   - 「河北省保定市竞秀区河北省 保定市 竞秀区」：省市区重复拼接
 *   - 「cs测试cscs」：无意义测试串
 *
 * 这里只做「展示层清洗 + 录入规范化」，不修改已有字段结构。
 */

const PLACEHOLDER_RE = /[（(][^）)]*(待人工核验|待人工确认|待核验|待补充|待完善)[^）)]*[）)]/g;

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 去掉内部占位标记与重复省市区前缀。
 * @param {string} address 详细地址（可能已经包含省市）
 * @param {string[]} parts 省 / 市 / 区县
 */
function cleanAddress(address, parts) {
  let text = String(address == null ? '' : address).replace(PLACEHOLDER_RE, '');
  const regions = (parts || [])
    .map(function (x) { return String(x == null ? '' : x).trim(); })
    .filter(Boolean);

  // 相邻重复的省/市/区：河北省保定市竞秀区河北省 保定市 竞秀区 → 河北省保定市竞秀区
  regions.forEach(function (part) {
    const re = new RegExp(escapeRegExp(part) + '\\s*' + escapeRegExp(part), 'g');
    text = text.replace(re, part);
  });

  // 详细地址里又以省市区开头：去掉前缀，避免模板拼接时再次重复
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < regions.length; i++) {
      const part = regions[i];
      const re = new RegExp('^\\s*' + escapeRegExp(part) + '\\s*');
      if (re.test(text)) {
        text = text.replace(re, '');
        changed = true;
      }
    }
  }

  return text.replace(/^[，,、;；\s]+|[，,、;；\s]+$/g, '').trim();
}

/** 无效地址：空、纯数字/字母测试串、含「测试/test」、长度不足 */
function isInvalidAddress(text, minLen) {
  const value = String(text == null ? '' : text).trim();
  const min = Number(minLen) || 5;
  if (Array.from(value).length < min) return true;
  if (/^(?:[a-z0-9\s]+)$/i.test(value)) return true;
  if (/测试|test/i.test(value)) return true;
  if (/^[1]+$/.test(value)) return true;
  return false;
}

module.exports = { cleanAddress, isInvalidAddress, PLACEHOLDER_RE };
