/**
 * 「谁关爱了 Ta」展示口径 —— 故事流首页与农户主页共用
 *
 * 为什么单独抽出来：同一个关爱者在两个页面上必须长得一样（同样的脱敏昵称、
 * 同样的兜底底色、同样的时间文案）。各写一份的结果是「故事页是灰头像、
 * 主页是绿头像」，用户会以为是两个不同的人。
 */

const config = require('../config/index');

/** 头像兜底底色：按 userId 取模，同一个人在任何列表里颜色都固定 */
const AVATAR_BG = ['#2F5C46', '#8A7A4F', '#B4653C', '#5A6E86', '#7A5C7E'];

/**
 * 后端只下发脱敏昵称（云**），首字仍是真的，够做无头像时的兜底首字。
 * 头像路径是相对地址，真机 image 解析不了，必须补 baseUrl（与 feed 同规则）。
 */
function decorate(c) {
  const nick = String((c && c.nickname) || '');
  const avatar = (c && c.avatar) || '';
  const medal = (c && c.medal) || null;
  return {
    userId: Number(c && c.userId) || 0,
    nickname: nick || '爱心用户',
    avatar: avatar && !/^https?:\/\//.test(avatar) ? config.baseUrl + avatar : avatar,
    initial: nick ? Array.from(nick)[0] : '爱',
    bg: AVATAR_BG[(Number(c && c.userId) || 0) % AVATAR_BG.length],
    timeText: (c && c.timeText) || '',
    mine: !!(c && c.mine),
    // 头像勋章角标：0 枚不渲染，避免给每个人头像都挂一个空点
    medal: medal,
    hasMedal: !!(medal && Number(medal.count) > 0),
  };
}

/** 关爱区文案：已关爱时给「共 N 人 · 你是第 M 位」，否则「等 N 人关爱了 Ta」
 *  位次 = 关爱先后正序（最早关爱的第 1 位，刚关爱的第 N 位），
 *  与列表展示顺序（最新在前）是两回事，别混。 */
function note(care) {
  const total = Number(care && care.careTotal) || 0;
  if (!total) return '';
  if (care.caredToday && Number(care.myTotal) > 0) {
    const rank = Number(care.myRank) || 0;
    return '共 ' + total + ' 人关爱' + (rank ? ' · 你是第 ' + rank + ' 位' : '');
  }
  return '等 ' + total + ' 人关爱了 Ta';
}

module.exports = {
  decorate: decorate,
  note: note,
  AVATAR_BG: AVATAR_BG,
};
