/** 我的捐赠证书（C 端）：列表展示，编号体系见 server/src/certificate.js */

const certificate = require('../certificate');

module.exports = {
  'GET /api/mp/cert/list': {
    auth: 'mp',
    handle: function (ctx) {
      return certificate.myCertificates(ctx.d, ctx.user.userId, ctx.q);
    },
  },
};
