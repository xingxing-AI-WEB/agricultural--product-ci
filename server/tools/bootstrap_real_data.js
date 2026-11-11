#!/usr/bin/env node
/**
 * 真实商家数据导入器。
 *
 * 默认 dry-run，只读取并校验 manifest，不初始化数据库、不写上传目录。
 * 正式导入必须同时给出 --manifest 和 --apply，并先通过 :8080 空闲检查。
 *
 *   node tools/bootstrap_real_data.js --manifest data/inbox/bootstrap/real-data.json --dry-run
 *   DB_NAME=xiangzhu_youxuan_smoke node tools/bootstrap_real_data.js --manifest ... --apply
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const SERVER_ROOT = path.join(__dirname, '..');
const REPO_ROOT = path.join(SERVER_ROOT, '..');
const DEFAULT_MANIFEST = path.join(SERVER_ROOT, 'data', 'inbox', 'bootstrap', 'real-data.json');
const UPLOAD_DIR = path.join(SERVER_ROOT, 'data', 'uploads');
const BACKUP_ROOT = path.join(SERVER_ROOT, 'backups', 'bootstrap');

const PRESERVE_COLLECTIONS = [
  'categories',
  'roles',
  'adminUsers',
  'freightTemplates',
  'settlementConfigs',
  'auditLogs',
  'materialLogs',
];

function arg(name, fallback) {
  const inline = process.argv.filter(function (value) {
    return value.indexOf(name + '=') === 0;
  })[0];
  if (inline) return inline.slice(name.length + 1);
  const index = process.argv.indexOf(name);
  return index > -1 ? process.argv[index + 1] : fallback;
}

function hasFlag(name) {
  return process.argv.indexOf(name) > -1;
}

function text(value) {
  return String(value === undefined || value === null ? '' : value).trim();
}

function timestamp() {
  const date = new Date();
  const pad = function (value) { return String(value).padStart(2, '0'); };
  return date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' +
    pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
}

function readManifest(file) {
  if (!file) throw new Error('必须提供 --manifest');
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) throw new Error('manifest 不存在：' + resolved);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (error) {
    throw new Error('manifest 不是有效 JSON：' + error.message);
  }
  return { file: resolved, data: parsed };
}

function assertUnique(rows, field, label, errors) {
  const seen = {};
  rows.forEach(function (row, index) {
    const value = text(row && row[field]);
    if (!value) return;
    if (seen[value] !== undefined) {
      errors.push(label + ' ' + field + ' 重复：' + value + '（第 ' + (seen[value] + 1) + '、' + (index + 1) + ' 项）');
    } else {
      seen[value] = index;
    }
  });
}

function localAssetExists(url) {
  const value = text(url);
  if (!value) return false;
  if (/^https?:\/\//i.test(value) || /^data:image\//i.test(value)) return true;
  if (value.indexOf('/uploads/') === 0) {
    return fs.existsSync(path.join(UPLOAD_DIR, value.slice('/uploads/'.length)));
  }
  if (value.indexOf('/assets/') === 0) {
    return fs.existsSync(path.join(REPO_ROOT, 'wx-app', value.slice(1)));
  }
  return false;
}

function normalizeManifest(input) {
  const raw = input || {};
  return {
    merchants: Array.isArray(raw.merchants) ? raw.merchants : [],
    shops: Array.isArray(raw.shops) ? raw.shops : [],
    goods: Array.isArray(raw.goods) ? raw.goods : [],
  };
}

function validateManifest(input, options) {
  const opts = options || {};
  const manifest = normalizeManifest(input);
  const errors = [];
  const warnings = [];
  const { merchants, shops, goods } = manifest;

  if (merchants.length !== 3) errors.push('首批必须恰好包含 3 个商家，当前 ' + merchants.length + ' 个');
  if (shops.length !== 3) errors.push('必须恰好包含 3 家门店，当前 ' + shops.length + ' 家');
  assertUnique(merchants, 'farmerId', '商家', errors);
  assertUnique(merchants, 'merchantKey', '商家', errors);
  assertUnique(merchants, 'phone', '商家', errors);
  assertUnique(shops, 'shopId', '门店', errors);
  assertUnique(goods, 'goodsId', '商品', errors);

  const farmerIds = {};
  merchants.forEach(function (merchant, index) {
    const prefix = '商家第 ' + (index + 1) + ' 项';
    const farmerId = Number(merchant.farmerId);
    if (!(Number.isInteger(farmerId) && farmerId > 0)) errors.push(prefix + ' farmerId 必须是正整数');
    if (!text(merchant.merchantKey)) errors.push(prefix + ' 缺少 merchantKey');
    if (!text(merchant.name)) errors.push(prefix + ' 缺少 name');
    if (!text(merchant.contactName)) errors.push(prefix + ' 缺少 contactName');
    if (!/^1\d{10}$/.test(text(merchant.phone))) errors.push(prefix + ' 手机号格式无效');
    if (!text(merchant.province) || !text(merchant.city) || !text(merchant.district) || !text(merchant.village)) {
      errors.push(prefix + ' 省、市、区、村必须填写完整');
    }
    if (!text(merchant.disabilityType)) errors.push(prefix + ' 缺少残疾类别');
    const level = Number(merchant.disabilityLevel);
    if (![1, 2, 3, 4].includes(level)) errors.push(prefix + ' 残疾等级必须是 1-4');
    if (!text(merchant.story)) errors.push(prefix + ' 缺少商家故事');
    if (Number(merchant.certStatus) !== 1) errors.push(prefix + ' certStatus 必须为 1（已认证）');
    farmerIds[farmerId] = true;
  });

  const shopByFarmer = {};
  shops.forEach(function (shop, index) {
    const prefix = '门店第 ' + (index + 1) + ' 项';
    const shopId = Number(shop.shopId);
    const farmerId = Number(shop.farmerId);
    if (!(Number.isInteger(shopId) && shopId > 0)) errors.push(prefix + ' shopId 必须是正整数');
    if (!farmerIds[farmerId]) errors.push(prefix + ' 引用了不存在的 farmerId：' + farmerId);
    if (shopByFarmer[farmerId]) errors.push('每个农户必须且只能有一家门店，farmerId ' + farmerId + ' 重复绑定');
    shopByFarmer[farmerId] = shop;
    if (!text(shop.name)) errors.push(prefix + ' 缺少店名');
    if (!text(shop.address)) errors.push(prefix + ' 缺少地址');
    if (!text(shop.businessHours)) errors.push(prefix + ' 缺少营业时间');
    if (![0, 1, true, false].includes(shop.deliveryEnabled)) errors.push(prefix + ' deliveryEnabled 必须是 0/1');
  });
  Object.keys(farmerIds).forEach(function (farmerId) {
    if (!shopByFarmer[farmerId]) errors.push('farmerId ' + farmerId + ' 没有对应门店');
  });

  const categoryKeys = {};
  if (opts.categories) {
    opts.categories.forEach(function (category) { categoryKeys[category.categoryKey] = true; });
  }
  const goodsByFarmer = {};
  goods.forEach(function (item, index) {
    const prefix = '商品第 ' + (index + 1) + ' 项';
    const farmerId = Number(item.farmerId);
    if (!farmerIds[farmerId]) errors.push(prefix + ' 引用了不存在的 farmerId：' + farmerId);
    goodsByFarmer[farmerId] = goodsByFarmer[farmerId] || [];
    goodsByFarmer[farmerId].push(item);
    if (!(Number(item.goodsId) > 0)) errors.push(prefix + ' goodsId 必须是正整数');
    if (!text(item.name)) errors.push(prefix + ' 缺少名称');
    if (!text(item.categoryKey)) errors.push(prefix + ' 缺少 categoryKey');
    if (Object.keys(categoryKeys).length && !categoryKeys[text(item.categoryKey)]) {
      errors.push(prefix + ' 分类不存在：' + text(item.categoryKey));
    }
    const priceFen = Number(item.priceFen);
    if (!(Number.isInteger(priceFen) && priceFen > 0)) errors.push(prefix + ' priceFen 必须是正整数');
    const stock = Number(item.stock);
    if (!(Number.isInteger(stock) && stock >= 0)) errors.push(prefix + ' stock 必须是非负整数');
    const goodsType = Number(item.goodsType);
    if (![1, 2, 3].includes(goodsType)) errors.push(prefix + ' goodsType 必须是 1/2/3');
    if (!Array.isArray(item.specs) || !item.specs.some(function (spec) { return text(spec); })) {
      errors.push(prefix + ' 至少需要一个规格');
    }
    if (goodsType === 2) {
      if (!text(item.licenseType)) errors.push(prefix + ' 加工食品缺少 licenseType');
      if (!text(item.licenseUrl)) errors.push(prefix + ' 加工食品缺少 licenseUrl');
      if (!text(item.licenseIssuer)) errors.push(prefix + ' 加工食品缺少 licenseIssuer');
    }
    const images = Array.isArray(item.images) ? item.images.filter(function (url) { return text(url); }) : [];
    if (images.some(function (url) { return !localAssetExists(url); })) {
      errors.push(prefix + ' 图片路径不存在或不受支持');
    }
    if (!images.length) warnings.push(prefix + ' 缺少图片，将保留为草稿');
    if (!text(item.description)) warnings.push(prefix + ' 缺少简介，将保留为草稿');
    if (!(stock > 0)) warnings.push(prefix + ' 库存为 0，将保留为草稿');
  });
  Object.keys(farmerIds).forEach(function (farmerId) {
    const count = (goodsByFarmer[farmerId] || []).length;
    if (count < 2 || count > 3) {
      errors.push('farmerId ' + farmerId + ' 必须包含 2-3 个商品，当前 ' + count + ' 个');
    }
  });

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    manifest,
    counts: {
      merchants: merchants.length,
      shops: shops.length,
      goods: goods.length,
      publishable: goods.filter(function (item) {
        const images = Array.isArray(item.images) ? item.images : [];
        return images.length > 0 && text(item.description) && Number(item.stock) > 0;
      }).length,
    },
  };
}

function generateCodes(merchants, existingFarmers) {
  const used = {};
  const existingByKey = {};
  (existingFarmers || []).forEach(function (farmer) {
    if (farmer.merchantKey) existingByKey[String(farmer.merchantKey)] = farmer;
  });
  return merchants.map(function (merchant) {
    const key = text(merchant.merchantKey);
    const existing = existingByKey[key];
    if (existing && Number(existing.userId || 0) > 0) {
      return {
        merchantKey: key,
        farmerId: Number(merchant.farmerId),
        name: text(merchant.name),
        code: '',
        claimedUserId: Number(existing.userId),
      };
    }
    if (existing && text(existing.enrollCode) && /^\d{6}$/.test(text(existing.enrollCode))) {
      return {
        merchantKey: key,
        farmerId: Number(merchant.farmerId),
        name: text(merchant.name),
        code: text(existing.enrollCode),
        claimedUserId: 0,
      };
    }
    let code = '';
    while (!code || used[code]) {
      code = String(crypto.randomInt(100000, 1000000));
    }
    used[code] = true;
    return {
      merchantKey: key,
      farmerId: Number(merchant.farmerId),
      name: text(merchant.name),
      code,
      claimedUserId: 0,
    };
  });
}

function buildRecords(manifest, codes) {
  const now = Date.now();
  const nowText = require('../src/util').formatTime(now, 'YYYY-MM-DD HH:mm:ss');
  const codeByFarmer = {};
  codes.forEach(function (row) { codeByFarmer[row.farmerId] = row.code; });
  const claimedByFarmer = {};
  codes.forEach(function (row) { claimedByFarmer[row.farmerId] = Number(row.claimedUserId || 0); });

  const farmers = manifest.merchants.map(function (merchant) {
    const regionFull = [merchant.province, merchant.city, merchant.district, merchant.village]
      .map(text).filter(Boolean).join(' ');
    return {
      farmerId: Number(merchant.farmerId),
      userId: claimedByFarmer[Number(merchant.farmerId)] || 0,
      merchantKey: text(merchant.merchantKey),
      name: text(merchant.name),
      contactName: text(merchant.contactName),
      phone: text(merchant.phone),
      region: [merchant.province, merchant.city, merchant.district].map(text).filter(Boolean).join(' '),
      regionJson: [text(merchant.province), text(merchant.city), text(merchant.district)],
      village: text(merchant.village),
      regionFull,
      disabilityType: text(merchant.disabilityType),
      disabilityLevel: Number(merchant.disabilityLevel),
      businessType: '',
      certStatus: 1,
      submitTime: now,
      certTime: now,
      rejectReason: '',
      materialDeleted: true,
      incomeTotal: 0,
      idCardNo: '',
      disabilityCardNo: '',
      story: text(merchant.story),
      enrollCode: codeByFarmer[Number(merchant.farmerId)] || '',
      claimStatus: claimedByFarmer[Number(merchant.farmerId)] ? 'claimed' : 'unclaimed',
      createdBy: 0,
    };
  });

  const shops = manifest.shops.map(function (input) {
    const merchant = manifest.merchants.filter(function (row) {
      return Number(row.farmerId) === Number(input.farmerId);
    })[0];
    const region = [merchant.province, merchant.city, merchant.district].map(text);
    return {
      shopId: Number(input.shopId),
      farmerId: Number(input.farmerId),
      name: text(input.name),
      ownerUserId: (
        farmers.filter(function (row) { return Number(row.farmerId) === Number(input.farmerId); })[0] || {}
      ).userId || 0,
      ownerAdminId: 0,
      shopType: 3,
      logo: text(input.logo),
      cover: Array.isArray(input.cover) ? input.cover : [],
      intro: text(input.intro || merchant.story),
      phone: text(input.phone || merchant.phone),
      province: text(region[0]),
      city: text(region[1]),
      district: text(region[2]),
      address: text(input.address),
      lng: Number(input.lng || 0),
      lat: Number(input.lat || 0),
      geoHash: '',
      deliveryEnabled: input.deliveryEnabled === true || Number(input.deliveryEnabled) === 1 ? 1 : 0,
      deliveryFeeFen: Number(input.deliveryFeeFen || 300),
      freeDeliveryFen: Number(input.freeDeliveryFen || 4900),
      minOrderFen: Number(input.minOrderFen || 0),
      freightTemplateId: Number(input.freightTemplateId || 0),
      businessHours: text(input.businessHours),
      avgPrepareMin: Number(input.avgPrepareMin || 30),
      agentId: 0,
      platformRate: 0,
      settleCycle: 'T+1',
      status: 1,
      score: 5,
      soldCount: 0,
      createTime: nowText,
      updateTime: nowText,
    };
  });

  const goods = [];
  const skus = [];
  manifest.goods.forEach(function (input) {
    const merchant = manifest.merchants.filter(function (row) {
      return Number(row.farmerId) === Number(input.farmerId);
    })[0];
    const shop = shops.filter(function (row) {
      return Number(row.farmerId) === Number(input.farmerId);
    })[0];
    const specs = (input.specs || []).map(text).filter(Boolean).slice(0, 20);
    const list = specs.length ? specs : ['默认'];
    const images = (Array.isArray(input.images) ? input.images : []).map(text).filter(Boolean);
    const complete = images.length > 0 && text(input.description) && Number(input.stock) > 0;
    const goodsId = Number(input.goodsId);
    const row = {
      goodsId,
      name: text(input.name),
      categoryId: text(input.categoryKey),
      categoryKey: text(input.categoryKey),
      farmerId: Number(input.farmerId),
      farmerName: merchant.name,
      farmerRegion: merchant.regionFull,
      shopId: shop.shopId,
      price: Number(input.priceFen),
      originPrice: Number(input.originPriceFen || input.priceFen),
      mainImage: images[0] || '',
      images,
      tags: Number(input.isHandmade) === 1 || Number(input.goodsType) === 3
        ? ['助残手作', '产地直发']
        : ['助残直供', '产地直发'],
      services: ['快递配送', '坏损包赔'],
      specs: list,
      skus: [],
      isCharity: Number(input.goodsType) === 3 ? 0 : 1,
      isHandmade: Number(input.goodsType) === 3 ? 1 : 0,
      goodsType: Number(input.goodsType),
      licenseType: Number(input.goodsType) === 2 ? text(input.licenseType) : '',
      licenseUrl: Number(input.goodsType) === 2 ? text(input.licenseUrl) : '',
      licenseIssuer: Number(input.goodsType) === 2 ? text(input.licenseIssuer) : '',
      soldCount: 0,
      soldText: '月销0',
      stock: Number(input.stock),
      weightG: Number(input.weightG || 0),
      status: complete ? 1 : 0,
      sort: 100 - goodsId,
      desc: text(input.description),
      fulfillTypes: ['delivery'],
      createTime: nowText,
      updateTime: nowText,
    };
    goods.push(row);
    const per = Math.floor(Number(input.stock) / list.length);
    list.forEach(function (spec, index) {
      skus.push({
        skuId: goodsId * 100 + index + 1,
        goodsId,
        specName: spec,
        price: Number(input.priceFen),
        stock: index === list.length - 1
          ? Number(input.stock) - per * (list.length - 1)
          : per,
        soldCount: 0,
      });
    });
  });

  return { farmers, shops, goods, skus, nowText };
}

function clearBusinessData(source, preserved, records) {
  const data = Object.assign({}, source);
  const base = require('../src/seed').buildSeed();
  Object.keys(base).forEach(function (key) {
    if (Array.isArray(base[key])) data[key] = [];
  });
  data.idempotents = {};
  data.seq = Object.assign({}, base.seq);
  data.meta = Object.assign({}, base.meta, { realDataBootstrappedAt: Date.now() });
  PRESERVE_COLLECTIONS.forEach(function (key) {
    if (preserved[key] !== undefined) data[key] = preserved[key];
  });
  data.adminUsers = (data.adminUsers || []).filter(function (admin) {
    const isMerchantAccount = (admin.roleCodes || []).indexOf('AU') > -1 ||
      Number(admin.shopId || 0) > 0 || Number(admin.farmerId || 0) > 0;
    return !isMerchantAccount;
  });
  data.farmers = records.farmers;
  data.shops = records.shops;
  data.goods = records.goods;
  data.skus = records.skus;
  data.farmerMaterials = records.farmers.map(function (farmer) {
    return {
      farmerId: farmer.farmerId,
      certStatus: 1,
      submitTime: farmer.submitTime,
      auditTime: farmer.certTime,
      auditReason: '',
      materialDeleted: true,
      materials: [],
    };
  });
  const claimedUserIds = {};
  records.farmers.forEach(function (farmer) {
    if (Number(farmer.userId || 0) > 0) claimedUserIds[String(farmer.userId)] = true;
  });
  data.users = (source.users || []).filter(function (user) {
    return !!claimedUserIds[String(user.userId)];
  });
  data.farmerSelf = Object.assign({}, base.farmerSelf, {
    farmerId: 0,
    userId: 0,
    name: '',
    certStatus: -1,
    materials: [],
  });
  data.exposures = [];
  data.storyVideos = [];
  data.banners = [];
  data.charityZone = {};
  data.platformLedger = [];
  data.merchantSettlements = [];
  data.paymentTransactions = [];
  data.paymentNotifyEvents = [];
  data.refundTransactions = [];
  data.seq.farmer = Math.max.apply(null, records.farmers.map(function (row) { return row.farmerId; }));
  data.seq.shop = Math.max.apply(null, records.shops.map(function (row) { return row.shopId; }));
  data.seq.goods = Math.max.apply(null, records.goods.map(function (row) { return row.goodsId; }));
  return data;
}

function assertPortFree(port) {
  return new Promise(function (resolve, reject) {
    const server = net.createServer();
    server.once('error', function (error) {
      if (error.code === 'EADDRINUSE') reject(new Error('端口 ' + port + ' 正在使用，请先停止服务再执行 --apply'));
      else reject(error);
    });
    server.once('listening', function () {
      server.close(function () { resolve(); });
    });
    server.listen(port, '127.0.0.1');
  });
}

function copyUploads(target) {
  if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(target, { recursive: true });
    return;
  }
  fs.cpSync(UPLOAD_DIR, target, { recursive: true });
}

function restoreUploads(backup) {
  const resolvedUpload = path.resolve(UPLOAD_DIR);
  const resolvedData = path.resolve(path.join(SERVER_ROOT, 'data'));
  if (resolvedUpload.indexOf(resolvedData + path.sep) !== 0) {
    throw new Error('拒绝恢复：上传目录不在 server/data 内');
  }
  fs.rmSync(resolvedUpload, { recursive: true, force: true });
  if (fs.existsSync(backup)) {
    fs.cpSync(backup, resolvedUpload, { recursive: true });
  } else {
    fs.mkdirSync(resolvedUpload, { recursive: true });
  }
}

function backupDatabase(dir, config) {
  if (config.driver !== 'mysql') return;
  execFileSync(process.execPath, [
    path.join(__dirname, 'backup_db.js'),
    '--out', dir,
    '--keep', '1000',
  ], {
    cwd: SERVER_ROOT,
    env: Object.assign({}, process.env),
    stdio: 'inherit',
    timeout: 15 * 60 * 1000,
  });
  const sqlFiles = fs.readdirSync(dir).filter(function (file) { return /\.sql$/i.test(file); });
  if (!sqlFiles.length) throw new Error('数据库备份没有生成 SQL 文件，已中止导入');
}

function prepareSchemaBackup(config) {
  const dir = path.join(BACKUP_ROOT, timestamp());
  fs.mkdirSync(dir, { recursive: true });
  copyUploads(path.join(dir, 'uploads'));
  backupDatabase(dir, config);
  return dir;
}

async function runBackup(snapshot, config, existingDir) {
  const dir = existingDir || path.join(BACKUP_ROOT, timestamp());
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify(snapshot, null, 2), 'utf8');
  if (!existingDir) {
    copyUploads(path.join(dir, 'uploads'));
    backupDatabase(dir, config);
  }
  return dir;
}

function ensureMysqlSchema(config) {
  if (config.driver !== 'mysql') return;
  execFileSync(process.execPath, [
    path.join(__dirname, 'setup_mysql.js'),
    '--schema-only',
  ], {
    cwd: SERVER_ROOT,
    env: Object.assign({}, process.env),
    stdio: 'inherit',
    timeout: 10 * 60 * 1000,
  });
}

async function importSnapshotForDriver(snapshot, config) {
  if (config.driver === 'mysql') {
    const mysqlStore = require('../src/drivers/mysqlStore');
    await mysqlStore.init();
    await mysqlStore.importSnapshot(snapshot);
    await mysqlStore.close();
    return;
  }
  const store = require('../src/store');
  await store.init();
  await store.runInScope(function (data) {
    Object.keys(data).forEach(function (key) { delete data[key]; });
    Object.keys(snapshot).forEach(function (key) { data[key] = snapshot[key]; });
  });
  await store.close();
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

async function main() {
  const apply = hasFlag('--apply');
  const dryRun = hasFlag('--dry-run') || !apply;
  if (!dryRun && !hasFlag('--manifest')) throw new Error('--apply 必须显式提供 --manifest');
  if (apply && hasFlag('--dry-run')) throw new Error('--apply 与 --dry-run 不能同时使用');
  const manifestFile = arg('--manifest', DEFAULT_MANIFEST);
  const loaded = readManifest(manifestFile);

  const config = require('../src/config');
  const store = require('../src/store');
  if (apply) {
    const confirmed = arg('--confirm-database', '');
    if (!confirmed) throw new Error('--apply 必须提供 --confirm-database=<当前目标库名>');
    if (confirmed !== config.mysql.database) {
      throw new Error('--confirm-database 与当前目标库不一致：' + confirmed + ' != ' + config.mysql.database);
    }
  }
  let current = null;
  let schemaBackupDir = null;
  if (dryRun) {
    // 只读取结构用于分类与保留项校验；不初始化数据库、不写任何文件。
    const seed = require('../src/seed').buildSeed();
    current = seed;
  } else {
    if (!/_smoke/i.test(config.mysql.database)) await assertPortFree(8080);
    if (config.driver === 'mysql') {
      schemaBackupDir = prepareSchemaBackup(config);
      try {
        ensureMysqlSchema(config);
      } catch (error) {
        throw new Error('数据库结构迁移失败，原库与 uploads 已备份到 ' + schemaBackupDir + '：' + error.message);
      }
    }
    await store.init();
    current = await store.readScope().then(function (scope) { return scope.data; });
  }

  const validation = validateManifest(loaded.data, { categories: current.categories || [] });
  if (!validation.ok) {
    throw new Error('manifest 校验失败：\n- ' + validation.errors.join('\n- '));
  }
  const codes = generateCodes(validation.manifest.merchants, current.farmers || []);
  const records = buildRecords(validation.manifest, codes);
  const preserved = {};
  PRESERVE_COLLECTIONS.forEach(function (key) { preserved[key] = current[key]; });
  const next = clearBusinessData(current, preserved, records);
  const report = {
    mode: dryRun ? 'dry-run' : 'apply',
    manifest: loaded.file,
    target: store.describe(),
    counts: validation.counts,
    goods: records.goods.map(function (item) {
      return {
        goodsId: item.goodsId,
        name: item.name,
        status: item.status === 1 ? '已上架' : '草稿',
        reasons: item.status === 1 ? [] : [
          !item.mainImage ? '缺少图片' : '',
          !item.desc ? '缺少简介' : '',
          !(item.stock > 0) ? '库存为 0' : '',
        ].filter(Boolean),
      };
    }),
    warnings: validation.warnings,
  };

  if (dryRun) {
    console.log(JSON.stringify(report, null, 2));
    if (config.driver === 'mysql' && store.driverName) await store.close().catch(function () {});
    return;
  }

  const backupDir = await runBackup(current, config, schemaBackupDir);
  const claimFile = path.join(backupDir, 'claim-codes.json');
  writeJson(claimFile, {
    createdAt: new Date().toISOString(),
    warning: '一次性商家认领码。导入成功后请通过安全渠道分别发送，禁止提交到 Git。',
    codes,
  });
  report.backupDir = backupDir;
  report.claimCodesFile = claimFile;

  let importStarted = false;
  try {
    importStarted = true;
    await importSnapshotForDriver(next, config);
    writeJson(path.join(backupDir, 'import-report.json'), report);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    if (importStarted) {
      await importSnapshotForDriver(current, config);
      restoreUploads(path.join(backupDir, 'uploads'));
    }
    throw new Error('导入失败，已尝试恢复数据库与 uploads：' + error.message);
  }
}

if (require.main === module) {
  main().catch(function (error) {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}

module.exports = {
  normalizeManifest,
  validateManifest,
  buildRecords,
  clearBusinessData,
  generateCodes,
  localAssetExists,
};
