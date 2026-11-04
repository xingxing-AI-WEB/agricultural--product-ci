/**
 * 公益项目透明化（2026-11-03 客户反馈：「不知道这钱去哪了，帮到了什么东西」）
 *
 * 学习抖音公益的公示口径：捐赠页不只给一句「用于助残帮扶」，而是让用户看到
 *   1) 项目目标与实时进度（已筹金额来自**真实捐赠台账**，不是编的）；
 *   2) 帮扶成果 —— 每一笔落实的帮扶动作，买成了什么、花了多少；
 *   3) 项目动态 —— 时间线形式的项目进展反馈。
 *
 * 内容与账目分离：
 *   - 成果 / 动态是**编辑内容**（运营维护，本模块内维护；后续可迁 db 加运营端编辑）；
 *   - 已筹金额 / 支持人数从 donations 实时汇总 —— 数字必须与台账对得上，
 *     「透明化」最忌讳的就是公示数字和账本对不上。
 *
 * 文案约定：不承诺「收益全部直达」之类无法核验的话；成果只写已落实的动作。
 */

const rules = require('./rules');

/** 项目内容（编辑内容区，金额一律用分） */
const PROJECT = {
  projectId: 1,
  title: '助残帮扶计划',
  subTitle: '你捐的每一笔，都变成看得见的帮扶动作',
  cover: '/assets/images/charity-1.jpg',
  intro: '残疾人农户最缺的不是订单，而是生产工具和安全防护。本计划把爱心捐赠折算成一项项具体帮扶：采摘手套、滴灌设备、工坊防割垫……每落实一项都在这里公示。',
  /** 目标金额（分）：本轮计划落实的帮扶清单总预算 */
  goalFen: 30000,
  /** 帮扶成果：已落实的动作（时间正序展示，越近越靠下） */
  outcomes: [
    {
      id: 1,
      text: '为赵大叔果园添置防滑采摘手套 50 副、腰挂果剪袋 10 个',
      costFen: 6000,
      time: '2026-10-28',
    },
    {
      id: 2,
      text: '为王阿姨蔬菜基地更换老化滴灌软管 120 米',
      costFen: 9000,
      time: '2026-11-01',
    },
    {
      id: 3,
      text: '为张大姐竹编工坊采购防割垫 6 张与分拣台 1 张',
      costFen: 12000,
      time: '2026-11-02',
    },
  ],
  /** 项目动态：时间线（新的在前），进展反馈每落实一项发一条 */
  updates: [
    {
      date: '2026-11-02',
      title: '竹编工坊防割垫已到位',
      text: '张大姐工坊的 6 张防割垫与分拣台已安装使用，师傅们反馈分拣效率明显提升。',
    },
    {
      date: '2026-11-01',
      title: '蔬菜基地滴灌改造完成',
      text: '王阿姨基地 120 米老化滴灌软管更换完毕，浇水时间省了一半。',
    },
    {
      date: '2026-10-28',
      title: '首批防护装备发放',
      text: '赵大叔果园的防滑手套与果剪袋已全部发放，本季采摘零打滑。',
    },
  ],
};

/** 金额分 → 「xx.x」元文本（进度条/成果金额展示用，保留 1 位小数足够） */
function yuanText(fen) {
  const n = Number(fen) || 0;
  return (n / 100).toFixed(1).replace(/\.0$/, '');
}

/**
 * 项目汇总：编辑内容 + 实时台账。
 * raisedFen = 全部捐赠折算金额之和（公共池 + 定向，一分不差来自 donations）；
 * supporters = 去重捐赠人数。
 */
function projectOf(d) {
  const dons = d.donations || [];
  let raisedFen = 0;
  const userIds = {};
  dons.forEach(function (x) {
    raisedFen += Number(x.amountFen) || 0;
    userIds[Number(x.userId) || 0] = 1;
  });
  const supporters = Object.keys(userIds).filter(function (k) { return Number(k) > 0; }).length;
  const goalFen = Number(PROJECT.goalFen) || 0;
  return Object.assign({}, PROJECT, {
    raisedFen: raisedFen,
    raisedText: yuanText(raisedFen),
    goalText: yuanText(goalFen),
    // 进度封顶 100：超募不显示 120%，超募部分在动态里说明用途
    progress: goalFen > 0 ? Math.min(100, Math.round((raisedFen / goalFen) * 100)) : 0,
    supporters: supporters,
    // 成果带金额文本；动态原样
    outcomes: (PROJECT.outcomes || []).map(function (x) {
      return Object.assign({}, x, { costText: yuanText(x.costFen) });
    }),
  });
}

/** 最新支持者（脱敏昵称，最多 3 个）：「刚有人捐了」的氛围感，不暴露完整昵称 */
function recentSupportersOf(d, limit) {
  const lim = Math.max(1, Math.min(10, Number(limit) || 3));
  const usersById = {};
  (d.users || []).forEach(function (u) { usersById[Number(u.userId)] = u; });
  const seen = {};
  const out = [];
  // donations 新的在前（unshift 写入），直接顺序扫
  (d.donations || []).some(function (x) {
    const uid = Number(x.userId) || 0;
    if (!uid || seen[uid]) return false;
    seen[uid] = 1;
    const u = usersById[uid] || {};
    out.push({
      nickname: rules.maskNickname(u.nickname || ''),
      amountText: yuanText(x.amountFen),
      timeText: String(x.createTime || '').slice(5, 16),
    });
    return out.length >= lim;
  });
  return out;
}

module.exports = {
  projectOf: projectOf,
  recentSupportersOf: recentSupportersOf,
  PROJECT: PROJECT,
};
