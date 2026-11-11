/**
 * 商品性质、分类与资质策略的唯一业务字典。
 *
 * 历史商品分类继续保留原 key（veg/fruit/grain/egg/dry/honey/hand），
 * 新分类使用稳定英文 key。页面选项、服务端校验和统计文案都从这里读取。
 */

const NATURES = [
  { key: 1, code: 'primary', name: '生鲜 / 初级农产品' },
  { key: 2, code: 'processed_food', name: '加工食品' },
  { key: 3, code: 'craft', name: '工艺品 / 手工作品' },
];

const CATEGORIES = [
  { categoryKey: 'veg', name: '时令蔬菜', parentKey: 'primary', natureCode: 'primary', level: 2, selectable: true, sort: 101 },
  { categoryKey: 'fruit', name: '新鲜水果', parentKey: 'primary', natureCode: 'primary', level: 2, selectable: true, sort: 102 },
  { categoryKey: 'grain', name: '粮油作物', parentKey: 'primary', natureCode: 'primary', level: 2, selectable: true, sort: 103 },
  { categoryKey: 'egg', name: '散养禽蛋', parentKey: 'primary', natureCode: 'primary', level: 2, selectable: true, sort: 104 },
  { categoryKey: 'wild_fresh', name: '山野鲜货', parentKey: 'primary', natureCode: 'primary', level: 2, selectable: true, sort: 105 },

  { categoryKey: 'grain_processed', name: '米面粮油制品', parentKey: 'processed_food', natureCode: 'processed_food', level: 2, selectable: true, sort: 201 },
  { categoryKey: 'dry', name: '腌制与干货', parentKey: 'processed_food', natureCode: 'processed_food', level: 2, selectable: true, sort: 202 },
  { categoryKey: 'honey', name: '蜂蜜及蜂产品', parentKey: 'processed_food', natureCode: 'processed_food', level: 2, selectable: true, sort: 203 },
  { categoryKey: 'cooked', name: '熟食与烘焙', parentKey: 'processed_food', natureCode: 'processed_food', level: 2, selectable: true, sort: 204 },
  { categoryKey: 'sauce', name: '调味酱料', parentKey: 'processed_food', natureCode: 'processed_food', level: 2, selectable: true, sort: 205 },
  { categoryKey: 'beverage', name: '饮品', parentKey: 'processed_food', natureCode: 'processed_food', level: 2, selectable: true, sort: 206 },

  { categoryKey: 'hand', name: '手工编织', parentKey: 'craft', natureCode: 'craft', level: 2, selectable: true, sort: 301 },
  { categoryKey: 'textile_craft', name: '布艺', parentKey: 'craft', natureCode: 'craft', level: 2, selectable: true, sort: 302 },
  { categoryKey: 'wood_craft', name: '木作', parentKey: 'craft', natureCode: 'craft', level: 2, selectable: true, sort: 303 },
  { categoryKey: 'craft_accessory', name: '饰品', parentKey: 'craft', natureCode: 'craft', level: 2, selectable: true, sort: 304 },
  { categoryKey: 'other_craft', name: '其他手作', parentKey: 'craft', natureCode: 'craft', level: 2, selectable: true, sort: 305 },
];

const NATURE_BY_KEY = NATURES.reduce(function (out, row) {
  out[row.key] = row;
  return out;
}, {});
const CATEGORY_BY_KEY = CATEGORIES.reduce(function (out, row) {
  out[row.categoryKey] = row;
  return out;
}, {});

/**
 * 当前加工食品暂统一使用这些资质。营业执照不能单独替代食品生产/经营资质。
 * 法务调整时只改这里，商品编辑页与保存校验会同步生效。
 */
const PROCESSED_FOOD_QUALIFICATIONS = [
  { key: 'food_production', name: '食品生产许可证', accepted: true },
  { key: 'food_workshop', name: '食品小作坊登记证', accepted: true },
  { key: 'food_business', name: '食品经营许可证', accepted: true },
  { key: 'legacy_food_license', name: '历史食品资质', accepted: true },
];

const QUALIFICATION_TYPE_BY_KEY = PROCESSED_FOOD_QUALIFICATIONS.reduce(function (out, row) {
  out[row.key] = row;
  return out;
}, {});

const LEGACY_CATEGORY_MAP = {
  grain_processed_food: 'grain_processed',
  preserved_food: 'dry',
  honey_product: 'honey',
  cooked_bakery: 'cooked',
  sauce_seasoning: 'sauce',
  hand_woven: 'hand',
  textile: 'textile_craft',
  wood: 'wood_craft',
  accessory: 'craft_accessory',
  other_craft: 'other_craft',
};

function normalizeCategoryKey(value) {
  const key = String(value || '').trim();
  if (!key) return '';
  return LEGACY_CATEGORY_MAP[key] || key;
}

function natureByKey(value) {
  return NATURE_BY_KEY[Number(value)] || null;
}

function natureByCode(code) {
  return NATURES.filter(function (row) { return row.code === code; })[0] || null;
}

function categoryOf(key) {
  return CATEGORY_BY_KEY[normalizeCategoryKey(key)] || null;
}

function categoriesFor(natureCode) {
  return CATEGORIES.filter(function (row) {
    return row.selectable && (!natureCode || row.natureCode === natureCode);
  }).map(function (row) {
    return Object.assign({}, row);
  });
}

function natureOfGoodsType(goodsType) {
  return natureByKey(goodsType);
}

function assertCategoryForNature(categoryKey, goodsType) {
  const category = categoryOf(categoryKey);
  const nature = natureOfGoodsType(goodsType);
  if (!category || !category.selectable) {
    return { ok: false, message: '请选择有效的商品分类' };
  }
  if (!nature || category.natureCode !== nature.code) {
    return { ok: false, message: '商品分类与商品性质不匹配，请重新选择' };
  }
  return { ok: true, category: category, nature: nature };
}

function qualificationPolicy(categoryKey) {
  const category = categoryOf(categoryKey);
  if (!category || category.natureCode !== 'processed_food') {
    return { required: false, acceptedTypes: [] };
  }
  return {
    required: true,
    acceptedTypes: PROCESSED_FOOD_QUALIFICATIONS
      .filter(function (row) { return row.accepted; })
      .map(function (row) { return row.key; }),
  };
}

function licenseTypes() {
  return PROCESSED_FOOD_QUALIFICATIONS.map(function (row) {
    return { key: row.key, name: row.name };
  });
}

function isAcceptedQualificationType(typeCode) {
  const row = QUALIFICATION_TYPE_BY_KEY[String(typeCode || '')];
  return !!(row && row.accepted);
}

function categoryName(key) {
  const row = categoryOf(key);
  return row ? row.name : '';
}

module.exports = {
  NATURES,
  CATEGORIES,
  PROCESSED_FOOD_QUALIFICATIONS,
  LEGACY_CATEGORY_MAP,
  normalizeCategoryKey,
  natureByKey,
  natureByCode,
  categoryOf,
  categoriesFor,
  assertCategoryForNature,
  qualificationPolicy,
  licenseTypes,
  isAcceptedQualificationType,
  categoryName,
};
