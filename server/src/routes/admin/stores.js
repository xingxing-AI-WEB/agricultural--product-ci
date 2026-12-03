/** 农户专属店铺与线下履约点管理。 */

const merchantScope = require('../../merchantScope');
const merchantAccount = require('../../merchantAccount');
const farmerStore = require('../../farmerStore');
const adminRules = require('../../adminRules');
const util = require('../../util');
const inputValidation = require('../../inputValidation');
const addressText = require('../../addressText');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

function nowText() {
  return util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
}

function farmerOf(d, farmerId) {
  return (d.farmers || []).filter(function (row) {
    return Number(row.farmerId) === Number(farmerId);
  })[0] || null;
}

function storeRows(d, merchant) {
  farmerStore.syncLegacyStores(d);
  let rows = farmerStore.storesOf(d).slice();
  if (merchant && merchant.kind !== 'platform') {
    rows = rows.filter(function (row) {
      return Number(row.farmerId) === Number(merchant.farmerId || 0);
    });
  }
  return rows.map(function (store) {
    const farmer = farmerOf(d, store.farmerId) || {};
    const goods = (d.goods || []).filter(function (row) {
      return Number(row.shopId) === Number(store.storeId) ||
        Number(row.farmerId) === Number(store.farmerId);
    });
    const orders = (d.orders || []).filter(function (row) {
      return Number(row.shopId) === Number(store.storeId);
    });
    const dispatchParts = String(store.dispatchRegion || '').split(/\s+/).filter(Boolean);
    const dispatchAddress = addressText.cleanAddress(store.dispatchAddress || '', dispatchParts);
    return {
      storeId: Number(store.storeId),
      farmerId: Number(store.farmerId),
      storeName: store.storeName || farmerStore.defaultStoreName(farmer, store.farmerId),
      farmerName: farmer.name || '',
      contactName: farmer.contactName || '',
      phoneMasked: adminRules.maskPhone(farmer.phone || '', d),
      intro: store.intro || '',
      logo: store.logo || '',
      dispatchContactName: store.dispatchContactName || '',
      dispatchPhoneMasked: adminRules.maskPhone(store.dispatchPhone || '', d),
      dispatchAddress: dispatchAddress,
      dispatchRegion: store.dispatchRegion || '',
      dispatchConfigured: !!(store.dispatchContactName && store.dispatchPhone &&
        store.dispatchRegion && !addressText.isInvalidAddress(dispatchAddress, 3)),
      status: store.status || 'active',
      goodsCount: goods.length,
      onSaleCount: goods.filter(function (row) { return Number(row.status) === 1; }).length,
      pendingShipCount: orders.filter(function (row) { return Number(row.status) === 1; }).length,
      createTime: store.createTime || '',
      updateTime: store.updateTime || '',
    };
  });
}

function pointRows(d, merchant) {
  farmerStore.syncLegacyStores(d);
  let rows = farmerStore.pointsOf(d).slice();
  if (merchant && merchant.kind !== 'platform') {
    rows = rows.filter(function (row) {
      return Number(row.farmerId) === Number(merchant.farmerId || 0);
    });
  }
  return rows.map(function (point) {
    const farmer = farmerOf(d, point.farmerId) || {};
    const address = addressText.cleanAddress(point.address || '', [point.province, point.city, point.district]);
    return Object.assign({}, point, {
      address: address,
      farmerName: farmer.name || '',
      pointTypeText: point.pointType === 'ship_from' ? '发货点'
        : point.pointType === 'both' ? '发货/自提点' : '自提点',
      phoneMasked: adminRules.maskPhone(point.contactPhone || farmer.phone || '', d),
    });
  });
}

module.exports = {
  'GET /api/admin/store/list': {
    auth: 'admin',
    perm: 'shop:shop:view',
    handle: function (ctx) {
      const merchant = merchantScope.merchantOf(ctx.d, ctx.admin);
      let rows = storeRows(ctx.d, merchant);
      const keyword = str(ctx.q.keyword).trim();
      if (keyword) {
        rows = rows.filter(function (row) {
          return row.storeName.indexOf(keyword) > -1 || row.farmerName.indexOf(keyword) > -1;
        });
      }
      return require('../../rules').paginate(rows, ctx.q.pageNum, num(ctx.q.pageSize, 20));
    },
  },

  'POST /api/admin/store/save': {
    auth: 'admin',
    perm: 'shop:shop:save',
    handle: function (ctx) {
      const merchant = merchantScope.merchantOf(ctx.d, ctx.admin);
      farmerStore.syncLegacyStores(ctx.d);
      const storeId = num(ctx.q.storeId, 0);
      let store = farmerStore.storesOf(ctx.d).filter(function (row) {
        return Number(row.storeId) === storeId;
      })[0];
      if (merchant.kind !== 'platform' && (!store || Number(store.farmerId) !== Number(merchant.farmerId || 0))) {
        throw bizError(40400, '店铺不存在');
      }
      if (!store && storeId) throw bizError(40400, '店铺不存在');
      if (store) {
        const prevStoreName = str(store.storeName).trim();
        const name = str(ctx.q.storeName).trim();
        if (name) {
          store.storeName = name.slice(0, 64);
          // 买家端读 shops.name，运营改名要同步过去（两边本来一致才跟随）
          farmerStore.syncShopNameOfStore(ctx.d, store, store.storeName, prevStoreName);
          // 商家账号显示名同样跟随（只在还挂着旧名时改，人工改过的不动）
          merchantAccount.syncSubjectName(ctx.d, {
            shopId: store.storeId,
            oldName: prevStoreName,
            newName: store.storeName,
          });
        }
        if (ctx.q.intro !== undefined) store.intro = str(ctx.q.intro).slice(0, 500);
        if (ctx.q.logo !== undefined) store.logo = str(ctx.q.logo).slice(0, 512);
        const dispatchTouched = [
          'dispatchContactName', 'dispatchPhone', 'dispatchRegion', 'dispatchAddress',
        ].some(function (key) { return ctx.q[key] !== undefined; });
        const dispatchContactName = str(
          ctx.q.dispatchContactName !== undefined ? ctx.q.dispatchContactName : store.dispatchContactName
        ).trim();
        const dispatchPhone = inputValidation.assertPhone(
          ctx.q.dispatchPhone !== undefined ? ctx.q.dispatchPhone : store.dispatchPhone,
          '发货电话'
        );
        const dispatchRegion = str(
          ctx.q.dispatchRegion !== undefined ? ctx.q.dispatchRegion : store.dispatchRegion
        ).trim();
        const dispatchAddressRaw = str(
          ctx.q.dispatchAddress !== undefined ? ctx.q.dispatchAddress : store.dispatchAddress
        ).trim();
        const dispatchAddress = addressText.cleanAddress(
          dispatchAddressRaw,
          dispatchRegion.split(/\s+/).filter(Boolean)
        );
        if (dispatchTouched &&
            (!dispatchContactName || !dispatchPhone || !dispatchRegion || !dispatchAddress)) {
          throw bizError(40030, '请完整填写发货联系人、发货电话、发货地区和详细地址');
        }
        if (dispatchTouched && addressText.isInvalidAddress(dispatchAddress)) {
          throw bizError(40030, '请填写真实的发货详细地址（至少 5 个字，不能是测试串或占位文案）');
        }
        if (ctx.q.dispatchContactName !== undefined) store.dispatchContactName = dispatchContactName.slice(0, 64);
        if (ctx.q.dispatchPhone !== undefined) store.dispatchPhone = dispatchPhone.slice(0, 20);
        if (ctx.q.dispatchRegion !== undefined) store.dispatchRegion = dispatchRegion.slice(0, 128);
        if (ctx.q.dispatchAddress !== undefined) store.dispatchAddress = dispatchAddress.slice(0, 255);
        store.updateTime = nowText();
        adminRules.writeOperationLog(ctx.d, ctx.admin, '店铺管理', '保存店铺', String(store.storeId), store.storeName, {}, {});
        ctx.save();
        return storeRows(ctx.d, merchant).filter(function (row) { return row.storeId === store.storeId; })[0];
      }
      throw bizError(40030, '当前系统只允许认证通过后自动创建店铺');
    },
  },

  'GET /api/admin/pickup-point/list': {
    auth: 'admin',
    perm: 'shop:shop:view',
    handle: function (ctx) {
      const merchant = merchantScope.merchantOf(ctx.d, ctx.admin);
      return require('../../rules').paginate(pointRows(ctx.d, merchant), ctx.q.pageNum, num(ctx.q.pageSize, 20));
    },
  },

  'POST /api/admin/pickup-point/save': {
    auth: 'admin',
    perm: 'shop:shop:save',
    handle: function (ctx) {
      const merchant = merchantScope.merchantOf(ctx.d, ctx.admin);
      farmerStore.syncLegacyStores(ctx.d);
      const storeId = num(ctx.q.storeId);
      const store = farmerStore.storesOf(ctx.d).filter(function (row) {
        return Number(row.storeId) === storeId;
      })[0];
      if (!store) throw bizError(40400, '店铺不存在');
      if (merchant.kind !== 'platform' && Number(store.farmerId) !== Number(merchant.farmerId || 0)) {
        throw bizError(40400, '店铺不存在');
      }
      const id = num(ctx.q.pickupPointId, 0);
      let point = id ? farmerStore.pointsOf(ctx.d).filter(function (row) {
        return Number(row.pickupPointId) === id;
      })[0] : null;
      if (id && !point) throw bizError(40400, '履约点不存在');
      // 归属校验：pickupPointId 可枚举，仅校验「存在」会让商家 A 用自己的
      // 合法 storeId + 别家的 pickupPointId 改写他人履约点（水平越权）。
      // 越权一律按「不存在」返回，避免探测。
      if (point && Number(point.storeId) !== storeId) {
        throw bizError(40400, '履约点不存在');
      }
      const name = str(ctx.q.name).trim();
      const rawAddress = str(ctx.q.address).trim();
      if (!name || !rawAddress) throw bizError(40030, '履约点名称和详细地址必填');
      /*
       * 省市区必须完整：履约点用于配送范围与运费区域匹配，只有一段「详细地址」
       * 既没法按省分组计费，也没法在小程序按地区展示（2026-11-13 客户反馈可跳过）。
       */
      const province = str(ctx.q.province).trim();
      const city = str(ctx.q.city).trim();
      const district = str(ctx.q.district).trim();
      if (!province || !city || !district) {
        throw bizError(40030, '请完整填写省、市、区县');
      }
      // 详细地址去掉重复省市区与内部占位文案；过短/测试串直接拒绝
      const address = addressText.cleanAddress(rawAddress, [province, city, district]);
      if (addressText.isInvalidAddress(address)) {
        throw bizError(40030, '请填写真实的详细地址（至少 5 个字，不能是测试串或占位文案）');
      }
      const contactName = str(ctx.q.contactName).trim();
      if (!contactName) throw bizError(40030, '请填写履约点联系人');
      const contactPhone = inputValidation.assertPhone(
        ctx.q.contactPhone !== undefined ? ctx.q.contactPhone : point && point.contactPhone,
        '履约点联系电话'
      );
      if (!point && !contactPhone) {
        throw bizError(40030, '新建履约点必须填写联系电话');
      }
      const businessHours = inputValidation.assertBusinessHours(
        ctx.q.businessHours !== undefined ? ctx.q.businessHours : point && point.businessHours,
        '履约点营业时间'
      );
      if (!businessHours) throw bizError(40030, '请填写履约点营业时间，例如 08:00-19:00');
      const pointStatus = str(ctx.q.status, 'active');
      if (['active', 'suspended'].indexOf(pointStatus) === -1) {
        throw bizError(40030, '履约点状态只能是启用或停用');
      }
      if (!point) {
        point = {
          pickupPointId: farmerStore.nextPointId(ctx.d),
          storeId: storeId,
          farmerId: store.farmerId,
          legacyShopId: 0,
          createTime: nowText(),
        };
        farmerStore.pointsOf(ctx.d).push(point);
      }
      Object.assign(point, {
        name: name.slice(0, 64),
        pointType: ['pickup', 'ship_from', 'both'].indexOf(str(ctx.q.pointType)) > -1
          ? str(ctx.q.pointType) : 'pickup',
        contactName: contactName.slice(0, 64),
        contactPhone: contactPhone.slice(0, 20),
        province: str(ctx.q.province).slice(0, 32),
        city: str(ctx.q.city).slice(0, 32),
        district: str(ctx.q.district).slice(0, 32),
        address: address.slice(0, 255),
        lng: Number(ctx.q.lng || 0),
        lat: Number(ctx.q.lat || 0),
        businessHours: businessHours.slice(0, 128),
        pickupEnabled: point.pointType === 'pickup' || point.pointType === 'both' ? 1 : 0,
        status: pointStatus,
        updateTime: nowText(),
      });
      adminRules.writeOperationLog(ctx.d, ctx.admin, '履约点管理', point.pickupPointId ? '保存履约点' : '新建履约点',
        String(point.pickupPointId), point.name, {}, {});
      ctx.save();
      return point;
    },
  },
};
