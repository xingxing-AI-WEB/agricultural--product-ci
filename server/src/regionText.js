/**
 * 地区文本统一拼接 / 去重
 *
 * 背景（2026-11-27 客户反馈）：关联农户下拉里地址显示成「天津市 天津市 武清区」——
 * 直辖市的省名与市名同名，拼接时原样把两段都拼上去就成了「省 省 市 区」。
 *
 * 口径（运营端 admin/src/utils/region.ts、小程序 wx-app/utils/region.js 三端同语义，改动必须同步）：
 *   - 比较「是否重复」时先剥掉行政区划后缀（天津市 / 天津 → 天津），避免只做字符串全等漏掉直辖市；
 *   - 判为重复就丢掉后一段，前一段保留原样（不改写名称，只去重）；
 *   - 拼接时村 / 社区一级用「·」连接，其余行政层级直接相连，
 *     与既有数据口径一致（`湖南湘西·十八洞村`、`湖南长沙`）。
 *
 * 为什么不做「省市区 + 分隔符」的结构化拼接：库里 region_full 是自由文本，
 * 有的写「湖南湘西·十八洞村」，有的写「湖南长沙」，结构化重排会把历史文案改面目全非。
 * 只做「去重」这一个动作，是唯一不会误伤存量数据的做法。
 */

/** 行政区划后缀：仅用于「是否重复」的比较，不参与展示 */
const ADMIN_SUFFIX = /(特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|自治州|自治县|自治旗|地区|省|市|县|区|旗|盟)$/;

/**
 * 比较用的归一：**只**剥掉结尾一个「市」。
 *
 * 这里刻意不能用 ADMIN_SUFFIX 全剥 —— 全剥会把「南昌市」和「南昌县」都归一成「南昌」，
 * 于是「江西省 南昌市 南昌县」被误删一段变成「江西省南昌市」；「吉林省 吉林市」同理。
 * 需求要合并的只有**直辖市那种「省名 == 市名」**（天津市/天津市、北京市/北京市），
 * 只剥「市」正好只命中这种：天津市↔天津、北京↔北京市 判同，南昌市↔南昌县、吉林省↔吉林市 判不同。
 */
const CITY_SUFFIX_ONLY = /市$/;

/** 村 / 社区一级后缀：拼接时用「·」连接 */
const VILLAGE_SUFFIX = /(村|社区|街道|居委会|大队|自然村|组)$/;

/** 常见分隔符：空白、中点、逗号、顿号、斜杠、竖线、冒号等 */
const SEP_RE = /[\s·•・,，、\-—_/\\|：:]+/;

function normKey(t) {
  const s = String(t == null ? '' : t).trim();
  return s.replace(CITY_SUFFIX_ONLY, '') || s;
}

/**
 * 去掉地区文本里重复的省 / 市段（直辖市省名市名同名的场景）。
 *
 * 例：
 *   '天津市 天津市 武清区'        → '天津市武清区'
 *   '天津市·天津市·武清区'        → '天津市武清区'
 *   '湖南省 湘西州 · 十八洞村'    → '湖南省湘西州·十八洞村'
 *   '湖南长沙'                   → '湖南长沙'（不重复时原样保留）
 *
 * @param {string} text 自由文本地区
 * @returns {string} 去重后的地区文本；空值返回 ''
 */
function dedupeRegionText(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return '';
  const toks = s.split(SEP_RE).filter(Boolean);
  const kept = [];
  toks.forEach(function (t) {
    // 相邻两段去后缀后相同（天津市 / 天津）→ 判为重复，丢掉后一段
    if (kept.length && normKey(kept[kept.length - 1]) === normKey(t)) return;
    kept.push(t);
  });
  let out = '';
  kept.forEach(function (t) {
    if (!out) {
      out = t;
      return;
    }
    out += (VILLAGE_SUFFIX.test(t) ? '·' : '') + t;
  });
  return out;
}

/**
 * 结构化省 / 市 / 区 / 村 → 地区文本。
 *
 * 例：formatRegion('天津市', '天津市', '武清区', '') === '天津市武清区'
 *     formatRegion('湖南省', '湘西土家族苗族自治州', '', '十八洞村') === '湖南省湘西土家族苗族自治州·十八洞村'
 *
 * @param {string} province 省
 * @param {string} city 市
 * @param {string} district 区 / 县
 * @param {string} village 村 / 社区
 * @returns {string} 地区文本
 */
function formatRegion(province, city, district, village) {
  return dedupeRegionText([province, city, district, village].filter(Boolean).join(' '));
}

module.exports = {
  ADMIN_SUFFIX: ADMIN_SUFFIX,
  VILLAGE_SUFFIX: VILLAGE_SUFFIX,
  normKey: normKey,
  dedupeRegionText: dedupeRegionText,
  formatRegion: formatRegion,
};
