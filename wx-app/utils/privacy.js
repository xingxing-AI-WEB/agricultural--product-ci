/**
 * 微信隐私合规统一入口（2026-12-10 QA 补建）
 *
 * 背景：全仓库有 5 处 wx.chooseMedia + 1 处 open-type="chooseAvatar"，
 * 但没有任何 wx.requirePrivacyAuthorize / wx.openPrivacyContract 调用，
 * app.json 也没开 __usePrivacyCheck__ —— 微信「用户隐私保护指引」未确认时
 * 这些接口会被静默拦截（fail: privacy permission not authorized），
 * 且小程序审核会因「未提供隐私协议入口」被拒。
 *
 * 设计原则：
 *  1. 只在真正调用隐私接口前问一次，不阻断普通浏览；
 *  2. 用户拒绝时给出可解释的提示 + 去协议页的入口，不反复弹；
 *  3. 低版本基础库没有这些 API 时直接放行（不能因兼容性让功能不可用）。
 *
 * 用法：
 *   const privacy = require('../../utils/privacy');
 *   privacy.ensure().then(function () { wx.chooseMedia({...}); });
 */

/** 是否支持隐私接口（基础库 2.32.3+） */
function supported() {
  return typeof wx !== 'undefined' && typeof wx.requirePrivacyAuthorize === 'function';
}

/**
 * 确保已获得隐私授权。
 * @returns {Promise<boolean>} true=可以继续调用隐私接口；false=用户拒绝或不支持
 */
function ensure() {
  return new Promise(function (resolve) {
    // 老基础库 / 未开启隐私检查：直接放行，避免把功能挡死
    if (!supported()) {
      resolve(true);
      return;
    }
    let settled = false;
    const done = function (v) {
      if (settled) return; // success/fail 双触发时只认第一次
      settled = true;
      resolve(v);
    };
    try {
      wx.requirePrivacyAuthorize({
        success: function () {
          done(true);
        },
        fail: function (err) {
          // 用户点了「拒绝」或授权弹窗被关掉
          const msg = String((err && err.errMsg) || '');
          if (msg.indexOf('cancel') > -1 || msg.indexOf('deny') > -1) {
            wx.showModal({
              title: '需要你的同意',
              content: '上传图片需要使用相册/相机，相关说明见《用户隐私保护指引》。同意后才能继续。',
              confirmText: '看指引',
              cancelText: '暂不',
              success: function (r) {
                if (r.confirm) openContract();
              },
            });
          } else {
            wx.showToast({ title: '暂时无法获取授权，请稍后重试', icon: 'none' });
          }
          done(false);
        },
      });
    } catch (e) {
      // API 存在但调用即抛（旧机型/被策略拦截）：放行，不把功能挡死
      done(true);
    }
  });
}

/** 打开微信官方隐私协议页（用户在协议页可撤回授权） */
function openContract() {
  if (typeof wx !== 'undefined' && typeof wx.openPrivacyContract === 'function') {
    wx.openPrivacyContract({
      fail: function () {
        // 极少数机型打不开官方页，退回自建协议页
        wx.navigateTo({
          url: '/pages/agreement/index',
          fail: function () {
            wx.showToast({ title: '请在小程序设置中查看隐私指引', icon: 'none' });
          },
        });
      },
    });
    return;
  }
  wx.navigateTo({
    url: '/pages/agreement/index',
    fail: function () {
      wx.showToast({ title: '请在小程序设置中查看隐私指引', icon: 'none' });
    },
  });
}

module.exports = { ensure: ensure, openContract: openContract, supported: supported };
