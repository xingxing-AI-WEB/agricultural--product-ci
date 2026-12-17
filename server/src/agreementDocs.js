/**
 * 协议文档与版本清单（单一来源）
 *
 * 为什么要有这个文件：
 *  1) 协议版本号此前散落在小程序 `pages/agreement/index.js` 的 DOCS 里 ——
 *     服务端完全不知道「当前生效的是哪一版」，因此无法判断用户同意的是不是最新版，
 *     也就无法在条款更新后要求重新同意（合规硬要求）。
 *  2) 同意记录要把「当时各文档的版本」快照下来，靠前端上报版本号等于让客户端自证，
 *     不可信。版本必须由服务端定义（这里），前端只做展示。
 *
 * 版本号规则：语义化 v<主>.<次>。**主版本+次版本任一变化都视为需要重新同意**，
 * 只有措辞微调（不改义务/权利）才允许不动版本号。
 * 改这个文件时必须同步把小程序 `pages/agreement/index.js` 的 DOCS 版本号改掉，
 * 否则前端显示的版本与同意记录里的快照会对不上 —— smoke_agreement_consent 会断言这一点。
 */

/** 5 份文档（顺序即小程序协议页的渲染顺序） */
const DOCS = [
  { key: 'service', title: '用户服务协议', desc: '下单、退款与责任边界', version: 'v1.2' },
  { key: 'privacy', title: '隐私政策', desc: '头像、地址与认证材料', version: 'v1.3' },
  { key: 'love', title: '爱心值规则', desc: '获得、抵扣、捐赠与兑换', version: 'v1.1' },
  { key: 'farmer', title: '农户认证与授权说明', desc: '材料留存 24 小时与删除', version: 'v1.0' },
  { key: 'trade', title: '平台交易与售后标准', desc: '坏果包赔与发货时效', version: 'v1.0' },
];

/**
 * 版本组合指纹：把 5 份文档的 key@version 拼起来。
 * 只要任一份升版，指纹就变 —— 用它判断「用户同意的是不是当前这一整套」。
 * 顺序固定（按 DOCS 顺序），保证同样的版本一定得到同样的指纹。
 */
function bundleVersion(docs) {
  const list = docs || DOCS;
  return list.map(function (d) { return d.key + '@' + d.version; }).join('|');
}

/** 当前生效的版本指纹 */
function currentBundleVersion() {
  return bundleVersion(DOCS);
}

/** 版本快照（存进同意记录，便于日后精确复原） */
function currentSnapshot() {
  return DOCS.map(function (d) {
    return { key: d.key, title: d.title, version: d.version };
  });
}

/**
 * 两份快照是否等价（用于判断某条历史记录是否还代表当前版本）。
 * 只比 key→version，不比 title（改标题不算重新同意）。
 */
function sameBundle(a, b) {
  return String(a || '') === String(b || '');
}

/**
 * 是否需要重新同意。
 * @param {string} consentedBundle 用户最近一次同意时的版本指纹（空串 = 从未同意）
 * @returns {boolean}
 */
function needsReconsent(consentedBundle) {
  if (!consentedBundle) return true;              // 从未同意过
  return !sameBundle(consentedBundle, currentBundleVersion());
}

module.exports = {
  DOCS: DOCS,
  bundleVersion: bundleVersion,
  currentBundleVersion: currentBundleVersion,
  currentSnapshot: currentSnapshot,
  needsReconsent: needsReconsent,
};
