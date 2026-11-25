/**
 * 代管人授权层（plans/009，D1「只能发货」的服务端执行点）
 *
 * 为什么不在 20 多个 handler 里逐个加：
 *   mp.merchant.js 里一个 `perm:` 都没声明（`grep -c "perm:"` = 0），全靠每个 handler
 *   自己调 currentMerchant() 验「你是不是商家」。只要身份过了，改价 / 批退款 / 看结算
 *   全都能调 —— 少标一个接口就是一个越权口子，而这类漏标**上线后没人会发现**。
 *   所以改成路由分发层统一拦截，且方向必须是**默认拒绝**：
 *     漏标一条的后果 = 代管人少个功能（可发现、可修）
 *     反向（默认放行 + 黑名单）漏标一条 = 代管人能提现（不可发现、已造成损失）
 *
 * 三个容易写错的地方（都是真实踩过或极易踩的）：
 *   ① **只对商家端路由生效**。若对全部 `auth:'mp'` 路由生效，代管人连 `GET /api/mp/home/index`
 *      都会 403 —— 绑了代管等于 App 打不开。而自购拦截的设计是「买自家商品 40036」，不是 403。
 *   ② **白名单必须含 `delegate/revoke`**。D4 已确认「代管人能自己退出」，走的就是这个接口；
 *      漏了它，「退出代管」按钮直接 40305，代管人只能求店主踢人。
 *   ③ **每次请求实时查库**，不要把 member 缓存进 token。店主踢人后必须立刻生效，
 *      缓存会让解绑延迟到 token 过期（用例 17 专验这条）。
 */

const merchantIdentity = require('./merchantIdentity');

/** 商家端路由前缀：只有这个前缀下的接口才归本守卫管 */
const MERCHANT_PREFIX = '/api/mp/merchant/';

/**
 * 商家侧但不在上述前缀下的接口（显式登记，避免「路径换了个前缀就漏出守卫」）。
 * `POST /api/mp/upload/goods-video` 是商家上传商品视频，属改商品能力，代管人不应有。
 */
const EXTRA_SCOPE = [
  'POST /api/mp/upload/goods-video',
];

/** 放行清单：代管人「只能发货」所需的全部接口 */
const DELIVER_ALLOW = new Set([
  'GET /api/mp/merchant/context',        // 进工作台的前提，也是前端感知 delegated/role 的唯一来源
  'GET /api/mp/merchant/order/list',     // 不看列表不知道有哪些待发货
  'GET /api/mp/merchant/order/detail',   // 不看详情不知道发什么、发给谁
  'POST /api/mp/merchant/order/accept',  // 核心：发货（内部调 shipping.ship()）
  /*
   * 2026-11-25（P3-1 遗留）：之前漏了这一条，于是「代管人查我代管哪家店」永远 40305，
   * 服务端的 asDelegate 分支和前端「误入就跳发货台」全成了死代码。
   * 只读、只返回自己的代管关系（店铺名/店主名/权限说明），不含金额与 openid。
   */
  'GET /api/mp/merchant/delegate/list',
  // D4：代管人自己退出。handler 侧约束为「只解绑自己，忽略传入的 memberId」。
  'POST /api/mp/merchant/delegate/revoke',
]);

/** 是否属于守卫作用域 */
function inScope(routeKey) {
  const key = String(routeKey || '');
  if (key.indexOf(' ' + MERCHANT_PREFIX) > -1) return true;
  return EXTRA_SCOPE.indexOf(key) > -1;
}

/**
 * @returns {object|null} 非空 = 拒绝（返回命中的 member，便于审计写清是谁），null = 放行
 */
function check(d, userId, routeKey) {
  const uid = Number(userId || 0);
  if (!uid) return null;
  /*
   * 【2026-11-25 P1-3】必须用 resolve() 判身份，不能只看 activeMembership()。
   *
   * 两者口径不同：resolve 是「店主优先」（farmers.user_id 命中就是店主），
   * activeMembership 只看 merchant_members.status=1。一个用户如果既是店铺 A 的店主、
   * 又兑换了店铺 B 的邀请码（兑换处只拦「自己店的码」），就会同时命中两边；
   * 只看成员行会把他当 role=deliver 的代管人，于是他在**自己店**里点什么都 40305 ——
   * 「能进工作台、一操作就提示只能发货」，正好违反下面注释里写的不变量。
   * 触发不需要恶意：家人互帮就会发生。
   */
  const who = merchantIdentity.resolve(d, uid);
  const member = who.delegatedFrom;
  // 店主本人 / 无商家身份 → 不拦。店主走自己的权限体系，绝不能被这层误伤：
  // 把「是代管人」和「有权限」混为一谈，会变成上线当天「店主改不了价」的刺眼 bug。
  if (!member) return null;
  if (!inScope(routeKey)) return null;
  // 未知角色一律全拒（失败安全）：以后加新档位忘了改白名单，后果是「新角色什么都不能做」，
  // 而不是「新角色什么都能做」。
  if (String(member.role || '') !== 'deliver') return member;
  if (DELIVER_ALLOW.has(String(routeKey || ''))) return null;
  return member;
}

module.exports = {
  check: check,
  inScope: inScope,
  MERCHANT_PREFIX: MERCHANT_PREFIX,
  DELIVER_ALLOW: DELIVER_ALLOW,
  EXTRA_SCOPE: EXTRA_SCOPE,
  DENY_CODE: 40305,
  DENY_TEXT: '代管人只能处理发货，其他操作请联系店主',
};
