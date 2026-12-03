/**
 * C 端「内容运营」配置下发（设计稿 M29 启动页 / M47 证书 / M52 开屏活动位）
 *
 * 为什么单独开一个 C 端接口：
 *   - 运营素材（slogan / 副标 / 入口文案 / 证书寄语模板 / 开屏活动位）原本硬编码在
 *     WXML 与 certificate.js 里，改一句文案要发版；
 *   - 现在统一存 platform_settings（单行表），运营在 A45「平台设置 → 内容运营」改，
 *     小程序冷启动拉一次即可生效；
 *   - 接口无鉴权（纯展示文案），但只暴露白名单字段，不会泄露费率等经营参数。
 *
 * 客户端约定：请求失败 / 字段缺失时用本地 DEFAULT_CONTENT 兜底，绝不因为拉不到配置白屏。
 */

const platformSettings = require('./admin/platformSettings');

/**
 * 与 platformSettings.DEFAULTS 中的内容字段保持一致。
 * 这里再放一份是为了「服务端任何异常时仍能返回完整结构」——
 * 客户端拿到的永远是全字段，不用到处判空。
 */
const DEFAULT_CONTENT = {
  launchSloganTop: '小小善意\n也能长出大大的希望',
  launchHeroTitle: '一起做公益',
  launchHeroSide: '一个人的善意，一群人的善意能改一块田',
  launchNote1: '看|一个真实故事',
  launchNote2: '买|一份农户好物',
  launchNote3: '享|一次顺手转发',
  launchGoText: '推开集市门',
  launchFootTip: '汇聚乡村善意 · 轻点屏幕即可进入',
  appSubtitle: '助残增收 · 产地直供 · 乡村振兴',
  certSlogan: '助残公益 · 乡村振兴',
  certHeroSlogan: '善意让生活更有力',
  certCopyTpl: '感谢你与乡善集携手，为「{name}」{action}',
  stayTipSuffix: '（仅可捐赠，不可换零钱）',
  splashCampaignUrl: '',
  splashCampaignEnabled: 0,
  // 客服与主体公示（about 页 / 帮助页展示）
  servicePhone: '',
  serviceWechat: '',
  serviceQrUrl: '',
  platformName: '乡善集',
  operatorSubject: '',
  icpNo: '',
};

module.exports = {
  'GET /api/mp/content/config': {
    handle: function (ctx) {
      const out = Object.assign({}, DEFAULT_CONTENT);
      try {
        const saved = platformSettings.contentOf(ctx.d);
        for (const k in saved) {
          if (saved[k] !== undefined && saved[k] !== null && saved[k] !== '') out[k] = saved[k];
        }
      } catch (e) {
        // 读配置失败就用默认值，启动页/证书不该被配置读取拖垮
      }
      return out;
    },
  },
};
