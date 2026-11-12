/** 领域数据幂等补全：店铺/履约点、农户资质、视频商品关联。 */

const farmerStore = require('./farmerStore');
const farmerQualifications = require('./farmerQualifications');
const productCatalog = require('./productCatalog');
const util = require('./util');

function nextLinkId(rows) {
  return rows.reduce(function (max, row) {
    return Math.max(max, Number(row.id) || 0);
  }, 0) + 1;
}

function ensure(d) {
  let changed = false;
  if (!d.categories) d.categories = [];
  const existingCategories = {};
  d.categories.forEach(function (row) { existingCategories[row.categoryKey] = true; });
  productCatalog.CATEGORIES.forEach(function (category) {
    const current = d.categories.filter(function (row) {
      return row.categoryKey === category.categoryKey;
    })[0];
    if (current) {
      if (current.name !== category.name || current.natureCode !== category.natureCode ||
          current.parentKey !== category.parentKey) {
        Object.assign(current, category, { heroImage: current.heroImage || '' });
        changed = true;
      }
      return;
    }
    d.categories.push(Object.assign({}, category, {
      heroImage: '',
      qualificationPolicyCode: category.natureCode === 'processed_food' ? 'processed_food' : '',
    }));
    changed = true;
  });

  const beforeStores = (d.farmerStores || []).length;
  const beforePoints = (d.pickupPoints || []).length;
  farmerStore.syncLegacyStores(d);
  if ((d.farmerStores || []).length !== beforeStores || (d.pickupPoints || []).length !== beforePoints) {
    changed = true;
  }

  (d.farmers || []).forEach(function (farmer) {
    const before = (d.farmerQualifications || []).length;
    farmerQualifications.syncFromFarmerMaterials(d, farmer);
    if ((d.farmerQualifications || []).length !== before) changed = true;
  });
  // 历史单例农户不在 farmers 表里：启动时也要转档，否则只读详情不再 sync 后就永远缺资质存档
  if (d.farmerSelf && Number(d.farmerSelf.farmerId)) {
    const selfId = Number(d.farmerSelf.farmerId);
    const inFarmers = (d.farmers || []).some(function (f) { return Number(f.farmerId) === selfId; });
    if (!inFarmers) {
      const before = (d.farmerQualifications || []).length;
      farmerQualifications.syncFromFarmerMaterials(d, d.farmerSelf);
      if ((d.farmerQualifications || []).length !== before) changed = true;
    }
  }

  if (!d.storyVideoGoods) d.storyVideoGoods = [];
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  (d.storyVideos || []).forEach(function (video) {
    if (!video.goodsId) return;
    const exists = d.storyVideoGoods.some(function (link) {
      return Number(link.storyVideoId) === Number(video.storyVideoId) &&
        Number(link.goodsId) === Number(video.goodsId);
    });
    if (exists) return;
    d.storyVideoGoods.push({
      id: nextLinkId(d.storyVideoGoods),
      storyVideoId: Number(video.storyVideoId),
      goodsId: Number(video.goodsId),
      relationType: 'related',
      sort: 0,
      createTime: now,
    });
    changed = true;
  });

  (d.goods || []).forEach(function (goods) {
    const key = productCatalog.normalizeCategoryKey(goods.categoryKey);
    if (key && key !== goods.categoryKey) {
      goods.categoryKey = key;
      goods.categoryId = key;
      changed = true;
    }
    const category = productCatalog.categoryOf(key);
    const expectedType = category
      ? (category.natureCode === 'processed_food' ? 2 : category.natureCode === 'craft' ? 3 : 1)
      : 1;
    if (Number(goods.goodsType || 1) !== expectedType) {
      goods.goodsType = expectedType;
      changed = true;
    }
    const tags = (goods.tags || []).filter(function (tag) {
      return ['助残直供', '助残手作', '农户'].indexOf(String(tag)) === -1;
    });
    if (tags.length !== (goods.tags || []).length) {
      goods.tags = tags.length ? tags : ['产地直发'];
      changed = true;
    }
    const handmade = expectedType === 3 ? 1 : 0;
    if (Number(goods.isHandmade || 0) !== handmade) {
      goods.isHandmade = handmade;
      changed = true;
    }
    if (Number(goods.isCharity || 0) !== 0) {
      goods.isCharity = 0;
      changed = true;
    }
  });

  return { changed: changed };
}

async function ensureStore(store) {
  return store.runInScope(function (d) {
    return ensure(d);
  });
}

module.exports = { ensure, ensureStore };
