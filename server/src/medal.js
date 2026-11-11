/**
 * 勋章体系（批次 G，2026-10-30 评审拍板 docs：爱心值与勋章体系 · 可行性评审方案）
 *
 * 口径：
 *  - 勋章是「荣誉记录」，不发爱心值、不发优惠券 —— 奖励由各业务事件自己发
 *    （首单奖励在 loveValue/orderGift；买货赠送已下线），medal 只负责「点亮 + 统计」，
 *    职责分开才不会被当成刷分引擎。
 *  - holder 分两类：user（userId）/ farmer（farmerId，无账号农户也有荣誉）。
 *  - 幂等：同一 holder 同一枚勋章只点亮一次（medals 集合唯一键 code+holder）。
 *  - 稀缺度 = 点亮数 / 全体分母（用户组：users 总数；残友组：farmers + farmerSelf）。
 *    演示环境分母用全量注册数，生产应换「有行为用户」口径（评审待确认项已留）。
 *  - 三组勋章对应三方角色（用户 / 推销员 / 残友），第一期点亮 3 枚破冰勋章，
 *    其余 12 枚先给出完整定义与条件文案（勋章墙展示为「即将上线」），判定后续批次接。
 */

const util = require('./util');

const GROUP = { USER: 'user', SHARER: 'sharer', FARMER: 'farmer' };
const GROUP_TEXT = { user: '爱心用户', sharer: '爱心推销员', farmer: '残友创业者' };

/** 第一期数值口径：评审拍板 ×10（原方案 1 元 = 1 爱心值 → 现行 1 元 = 10 爱心值） */
const FIRST_ORDER_LOVE = 100;      // 首单破冰奖励（原方案 +10）
const FIRST_INVITE_LOVE = 150;     // 邀请首单双方奖励（第二期启用，先留定义）
// 1105 会议：按 10 爱心=1 元，签到 2 毛/天（2 爱心）；连签 7 天额外 1 元（10 爱心）。
// 真实取值读 settlementConfig.dailyStayLove / stayStreak7Love，这里只做未配置时的兜底。
const DAILY_STAY_LOVE = 2;         // 每日打开故事
const STAY_STREAK7_LOVE = 10;      // 连续 7 天额外

/**
 * 勋章定义。active=false 时展示但判定不生效（勋章墙「即将上线」）。
 * icon 用 utils/icons.wxss 里已存在的图标类（verify.py 会校验）。
 */
const MEDALS = [
  /* ---- 爱心用户（购买与分享方） ---- */
  { code: 'first-sun', group: 'user', name: '初遇暖阳', icon: 'sun', active: true,
    condition: '完成第一笔助残订单', desc: '你的第一笔订单，已让一位残友多了一份收入。' },
  { code: 'regular-warm', group: 'user', name: '常客暖心', icon: 'heart', active: true,
    condition: '累计下单 5 笔', desc: '陪伴是最长情的告白。' },
  { code: 'month-keeper', group: 'user', name: '月度之约', icon: 'calendar', active: true,
    condition: '连续 2 个月都有下单', desc: '每个月，都记得回来看看。' },
  { code: 'share-star', group: 'user', name: '传声筒', icon: 'share', active: true,
    condition: '累计分享 20 次', desc: '让更多人听见残友的故事。' },
  { code: 'invite-heart', group: 'user', name: '引路人', icon: 'users', active: false,
    condition: '邀请新用户首单 3 人', desc: '你把朋友带进了这片善意。' },
  { code: 'lamp-keeper', group: 'user', name: '点灯人', icon: 'sun', active: true,
    condition: '累计捐赠 1000 爱心值', desc: '你点亮的不只是勋章。' },

  /* ---- 爱心推销员（中间传递方） ---- */
  { code: 'first-voice', group: 'sharer', name: '举手之劳', icon: 'share', active: true,
    condition: '第一次把残友故事分享出去', desc: '转发也是助力，你的分享正在被听见。' },
  { code: 'stall-open', group: 'sharer', name: '小摊开张', icon: 'gift', active: false,
    condition: '开通我的小摊并完成首笔分享订单', desc: '善意开始流动。' },
  { code: 'warm-messenger', group: 'sharer', name: '暖心使者', icon: 'shield', active: false,
    condition: '累计带单 10 笔', desc: '你是残友与用户之间的桥。' },
  { code: 'love-envoy', group: 'sharer', name: '爱心大使', icon: 'star', active: false,
    condition: '累计带单 50 笔', desc: '一个人影响一群人。' },

  /* ---- 残友创业者（供货方） ---- */
  { code: 'open-door', group: 'farmer', name: '开门迎客', icon: 'leaf', active: true,
    condition: '收到第一笔来自平台的订单', desc: '第一位顾客推开了你的店门。' },
  { code: 'steadily', group: 'farmer', name: '稳步前行', icon: 'trending-up', active: true,
    condition: '累计成交 20 单', desc: '每一单都是踏实的脚印。' },
  { code: 'strong-star', group: 'farmer', name: '自强之星', icon: 'award', active: true,
    condition: '累计成交 100 单', desc: '把日子过成别人眼里的光。' },
  { code: 'brand-keeper', group: 'farmer', name: '品牌店主', icon: 'award', active: true,
    condition: '连续 3 个月稳定出货', desc: '值得被推荐给更多人。' },
];

function medalOf(code) {
  return MEDALS.filter(function (m) { return m.code === code; })[0] || null;
}

function medalsOf(d) {
  if (!d.medals) d.medals = [];
  return d.medals;
}

function holderKey(kind, id) {
  return String(kind) + ':' + String(id);
}

/** 是否已点亮（幂等判定） */
function grantedOf(d, kind, id, code) {
  return medalsOf(d).some(function (x) {
    return x.code === code && x.holderKey === holderKey(kind, id);
  });
}

/**
 * 点亮（幂等）。refNo 记录触发事实（订单号等），同 holder 同勋章重复触发直接忽略。
 * @returns {object|null} 新点亮的记录；已点亮返回 null
 */
function grant(d, kind, id, code, refNo) {
  const def = medalOf(code);
  if (!def) return null;
  const hid = Number(id || 0);
  if (!hid) return null;
  if (grantedOf(d, kind, hid, code)) return null;
  const rec = {
    id: medalsOf(d).reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0) + 1,
    code: code,
    holderKind: kind,
    holderId: hid,
    holderKey: holderKey(kind, hid),
    refNo: String(refNo || ''),
    grantedAt: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  medalsOf(d).push(rec);
  return rec;
}

/** 分母：用户组 = 注册用户数；残友组 = 入驻农户数（含自展示农户） */
function denominatorOf(d, group) {
  if (group === GROUP.FARMER) {
    return (d.farmers || []).length + (d.farmerSelf ? 1 : 0);
  }
  return (d.users || []).length;
}

/** 一枚勋章的全量视图（勋章墙用） */
function medalView(d, code, holderKind, holderId) {
  const def = medalOf(code);
  if (!def) return null;
  const wins = medalsOf(d).filter(function (x) { return x.code === code; });
  // 持有人身份：farmer 组按农户（holderKind='farmer'），user/sharer 组都挂在用户身上
  // （holderKind='user'）。勋章组别 ≠ 持有人身份，sharer 组若按 def.group 匹配将永远查不到点亮。
  const wantKind = def.group === GROUP.FARMER ? GROUP.FARMER : GROUP.USER;
  const mine = holderId && holderKind === wantKind
    ? wins.filter(function (x) { return Number(x.holderId) === Number(holderId); })[0] || null
    : null;
  const denom = denominatorOf(d, def.group);
  const percent = denom > 0 ? Math.round((wins.length / denom) * 10000) / 100 : 0;
  return {
    code: def.code,
    group: def.group,
    name: def.name,
    icon: def.icon,
    desc: def.desc,
    condition: def.condition,
    active: !!def.active,
    granted: !!mine,
    grantedAt: mine ? mine.grantedAt : '',
    holderCount: wins.length,
    percentText: wins.length ? ('仅 ' + percent.toFixed(2) + '% 拥有') : '',
  };
}

/**
 * 勋章墙（C 端）：三组全量勋章 + 我的点亮状态。
 * 农户本人查 farmer 组时传 farmerId（farmerCenter 同源）。
 */
function listOf(d, userId, farmerId) {
  const groups = [GROUP.USER, GROUP.SHARER, GROUP.FARMER].map(function (g) {
    return {
      group: g,
      groupText: GROUP_TEXT[g],
      medals: MEDALS.filter(function (m) { return m.group === g; }).map(function (m) {
        const kind = g === GROUP.FARMER ? GROUP.FARMER : GROUP.USER;
        const hid = g === GROUP.FARMER ? Number(farmerId || 0) : Number(userId || 0);
        return medalView(d, m.code, kind, hid);
      }).filter(Boolean),
    };
  });
  let granted = 0;
  groups.forEach(function (g) {
    g.medals.forEach(function (m) { if (m.granted) granted++; });
  });
  return { groups: groups, grantedCount: granted, totalCount: MEDALS.length };
}

/** 指定持有者已点亮的勋章（我的页 / 农户中心摘要用） */
function grantedListOf(d, kind, id) {
  const defs = {};
  MEDALS.forEach(function (m) { defs[m.code] = m; });
  return medalsOf(d)
    .filter(function (x) { return x.holderKey === holderKey(kind, id) && defs[x.code]; })
    .map(function (x) {
      const def = defs[x.code];
      return {
        id: Number(x.id) || 0,
        code: x.code,
        name: def.name,
        icon: def.icon,
        group: def.group,
        desc: def.desc,
        grantedAt: x.grantedAt,
      };
    });
}

/**
 * 勋章摘要（头像角标用）：
 *   count = 已点亮数量；top = 最近点亮的一枚（头像上只展示一个，避免糊成一片）。
 * 返回的 top 只含 id/code/name/icon/group/desc/grantedAt，不含持有人信息。
 */
function summaryOf(d, kind, id) {
  const list = grantedListOf(d, kind, id);
  if (!list.length) return { count: 0, top: null };
  const top = list.slice().sort(function (a, b) {
    const ta = String(a.grantedAt || '');
    const tb = String(b.grantedAt || '');
    if (ta !== tb) return tb.localeCompare(ta);
    // 同一秒内点亮多枚时按自增 id 取更晚的那枚（grantedAt 只有秒级精度）
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  })[0];
  return { count: list.length, top: top };
}

module.exports = {
  GROUP: GROUP,
  GROUP_TEXT: GROUP_TEXT,
  MEDALS: MEDALS,
  FIRST_ORDER_LOVE: FIRST_ORDER_LOVE,
  FIRST_INVITE_LOVE: FIRST_INVITE_LOVE,
  DAILY_STAY_LOVE: DAILY_STAY_LOVE,
  STAY_STREAK7_LOVE: STAY_STREAK7_LOVE,
  medalOf: medalOf,
  medalsOf: medalsOf,
  grantedOf: grantedOf,
  grant: grant,
  medalView: medalView,
  listOf: listOf,
  grantedListOf: grantedListOf,
  summaryOf: summaryOf,
};
