/**
 * AI 辅助文案生成（问题4）
 *
 * 农户填不动「产地、工艺、助残故事说明」这类宣传语，运营端给一个「✨ AI智能生成 / 润色」按钮，
 * 传农户基础信息 + 商品信息，拿回一段有温度的助残故事初稿，再由人工改两句就成。
 *
 * 设计红线：
 *   1. **接口永远不 500**。没配 Key、网络错、超时、上游非 2xx —— 一律降级到内置中文模板，
 *      返回 200 + 可用文案 + `degraded: true`。运营端不能因为 AI 挂了就填不了表。
 *   2. **不编造事实**。生成文案只允许使用入参里给到的地区 / 残疾类型 / 经营品类 / 商品名，
 *      严禁生成具体金额、销量、荣誉、人名、承诺性数据。
 *   3. 权限与商品编辑一致（goods:goods:save），并记操作日志留痕。
 */

const adminRules = require('../../adminRules');
const { bizError } = require('../../http');
const { str } = require('./_shared');

/** 生成时长上限：文案很短，120 字左右，20s 足够；卡住就降级，不让运营干等 */
const LLM_TIMEOUT_MS = 20000;

/** 生成长度口径（字），用于提示词与兜底模板 */
const LEN_MIN = 120;
const LEN_MAX = 180;

function llmConfig() {
  return {
    apiKey: String(process.env.LLM_API_KEY || '').trim(),
    baseUrl: String(process.env.LLM_BASE_URL || 'https://api.deepseek.com').trim().replace(/\/+$/, ''),
    model: String(process.env.LLM_MODEL || 'deepseek-chat').trim(),
  };
}

/** 拼入参为「农户画像」一段中文，给大模型当素材，也给兜底模板当素材 */
function profileText(q) {
  const parts = [];
  if (str(q.farmerName)) parts.push('农户' + str(q.farmerName));
  if (str(q.farmerRegion)) parts.push('在' + str(q.farmerRegion));
  if (str(q.disabilityType)) parts.push(str(q.disabilityType) + '残疾');
  if (str(q.businessType)) parts.push('做' + str(q.businessType));
  return parts.join('，') || '一位乡村农户';
}

/**
 * 内置兜底模板：大模型不可用时用它拼一段同样结构的中文。
 * 只用入参里给到的信息，不添加任何具体数字 / 荣誉 / 人名。
 */
function localTemplate(q) {
  const region = str(q.farmerRegion) || '乡下';
  const biz = str(q.businessType) || '农活';
  const dis = str(q.disabilityType);
  const name = str(q.goodsName) || '这份农货';

  const openers = [
    '在' + region + '，有这样一位农户。',
    region + '的山坳里，藏着一份用心种出来的心意。',
    '这份' + name + '，来自' + region + '。',
  ];
  const middles = [
    dis
      ? '身体上的不便没有拦住他，他用双手把' + biz + '一点点做了起来。'
      : '他把心思都放在了' + biz + '上，一锄一锄，慢慢做了起来。',
    '从翻地到收获，每一步都自己盯着，' + (dis ? '比别人多花一份力气，也多攒一份踏实。' : '不图快，只图把东西做实在。'),
    (dis ? '行动不便，' : '') + '但他始终相信，把货做好，日子就会慢慢好起来。',
  ];
  const closers = [
    '买下这份' + name + '，就是对他这份坚持最实在的支持。',
    '每一单，都会变成他继续做下去的底气。谢谢你的每一次下单。',
    '你买到的不只是' + name + '，还有一个人不肯认输的劲儿。',
  ];

  // 固定取第一组，保证同一入参产出稳定（方便运营反复点、也方便回归测试）
  return (openers[0] + middles[0] + closers[0]).slice(0, LEN_MAX + 20);
}

/** 去掉模型可能带出来的 markdown 装饰 / 多余引号，只留纯文本 */
function sanitize(text) {
  return String(text == null ? '' : text)
    .replace(/^```[a-z]*\n?/i, '')
    .replace(/```$/i, '')
    .replace(/^[「『"'“”\s]+/, '')
    .replace(/[」』"'“”\s]+$/, '')
    .replace(/\*\*|__|~~|#+\s/g, '')
    .replace(/\s*\n\s*/g, '，')
    .trim();
}

/** 调大模型；失败一律抛错，由调用方降级 */
async function callLlm(cfg, prompt) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, LLM_TIMEOUT_MS);
  try {
    const res = await fetch(cfg.baseUrl + '/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + cfg.apiKey,
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.8,
        max_tokens: 400,
        messages: [
          {
            role: 'system',
            content:
              '你是一位写助残农产品宣传文案的编辑。' +
              '要求：写一段' + LEN_MIN + '~' + LEN_MAX + '字、有温度、口语化的中文宣传故事；' +
              '只能使用用户给出的地区、残疾类型、经营品类、商品名等信息；' +
              '严禁编造具体金额、销量、荣誉、获奖、人物姓名、承诺性数据；' +
              '不得使用「残废」等歧视性称呼，称呼用「农户」「伙伴」「手艺人」；' +
              '只输出正文，不要标题、不要 markdown、不要引号。',
          },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok) throw new Error('LLM HTTP ' + res.status);
    const data = await res.json();
    const text = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';
    if (!text) throw new Error('LLM 返回空内容');
    return sanitize(text);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  /**
   * POST /api/admin/ai/goods-story
   * req : { goodsName, categoryKey, categoryName, farmerName, farmerRegion, disabilityType, businessType, highlights }
   * resp: { text, degraded, reason? }
   */
  'POST /api/admin/ai/goods-story': {
    auth: 'admin',
    perm: 'goods:goods:save',
    handle: async function (ctx) {
      const q = ctx.q;
      const goodsName = str(q.goodsName).trim();
      if (!goodsName) throw bizError(40002, '请先填写商品名称，再生成故事');

      const cfg = llmConfig();
      const prompt =
        '请为下面这件助残农产品写一段宣传故事。\n' +
        '商品：' + goodsName + (str(q.categoryName) ? '（' + str(q.categoryName) + '）' : '') + '\n' +
        '农户画像：' + profileText(q) + '\n' +
        (str(q.highlights) ? '已有要点（可润色）：' + str(q.highlights) + '\n' : '') +
        '要求：' + LEN_MIN + '~' + LEN_MAX + '字，有温度、口语化，突出「自食其力」而非「博同情」。';

      let text = '';
      let degraded = false;
      let reason = '';

      if (!cfg.apiKey) {
        degraded = true;
        reason = '未配置 LLM_API_KEY，已使用本地模板';
      } else {
        try {
          text = await callLlm(cfg, prompt);
        } catch (e) {
          degraded = true;
          reason = 'AI 服务调用失败（' + (e && e.message) + '），已使用本地模板';
        }
      }

      if (!text) {
        text = localTemplate(q);
        if (!degraded) {
          degraded = true;
          reason = 'AI 返回内容为空，已使用本地模板';
        }
      }

      // 留痕：谁在什么时候为哪件商品生成过故事（运营可追溯，也方便统计 AI 使用率）
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', 'AI生成商品故事',
        goodsName, text.slice(0, 60), {}, { degraded: degraded });

      return { text: text, degraded: degraded, reason: reason };
    },
  },
};
