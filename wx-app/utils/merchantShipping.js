/** 商家发货的共享交互：微信 showActionSheet 最多只接受 6 个选项。 */

const COURIERS = ['中通快递', '圆通速递', '韵达快递', '申通快递', '极兔速递', '顺丰速运'];

function chooseShipment(onConfirm) {
  wx.showActionSheet({
    itemList: COURIERS,
    success: function (result) {
      const expressCompany = COURIERS[result.tapIndex];
      wx.showModal({
        title: '填写运单号',
        editable: true,
        placeholderText: expressCompany + ' 运单号',
        success: function (modal) {
          if (!modal.confirm) return;
          const expressNo = String(modal.content || '').trim();
          if (!expressNo) {
            wx.showToast({ title: '请填写运单号', icon: 'none' });
            return;
          }
          if (!/^[A-Za-z0-9 ]{6,64}$/.test(expressNo)) {
            wx.showToast({ title: '运单号至少 6 位，只能包含字母和数字', icon: 'none' });
            return;
          }
          onConfirm({ expressCompany: expressCompany, expressNo: expressNo });
        },
      });
    },
    fail: function () {
      wx.showToast({ title: '打开快递公司选择失败，请重试', icon: 'none' });
    },
  });
}

module.exports = { COURIERS, chooseShipment };
