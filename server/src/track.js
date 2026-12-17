/**
 * 变更追踪：给「请求级数据快照」装上脏标记
 *
 * 目的：去掉进程内长期驻留的内存镜像后，仍不必改写上百个路由处理函数。
 *   - 每个集合包一层代理数组：push/splice/排序/赋值都会把受影响的实体标脏
 *   - 每个实体包一层深层代理：改任何字段（含嵌套的 items / materials / region）都会标脏
 *   - 提交时只写「脏实体」，并删除被移出集合的实体 —— 不再整表同步
 *
 * 注意：值为 JSON 列的嵌套结构（订单明细、认证材料、物流轨迹…）整体随父实体写回，
 * 因此只需把父实体标脏即可，无需为嵌套数组单独建表映射。
 */

const COLLECTION_PK = {
  categories: 'categoryKey',
  auditLogRedactions: 'id',
  farmers: 'farmerId',
  farmerQualifications: 'qualificationId',
  farmerStores: 'storeId',
  pickupPoints: 'pickupPointId',
  goods: 'goodsId',
  skus: 'skuId',
  // 商品评价（2026-11-16）：详情页评价数与好评率双库同源
  reviews: 'id',
  // 违禁词库（2026-11-16）：运营可增删启停
  bannedWords: 'id',
  addresses: 'addressId',
  carts: 'cartId',
  orders: 'orderNo',
  messages: 'msgId',
  adminMessages: 'id',
  banners: 'id',
  contents: 'id',
  // 助残公益项目：MySQL 下漏登记会导致新建项目、设推荐、停用全部静默不落库
  // （2026-11-13 客户反馈「新建不显示、推荐/停用点了没效果」）
  charityProjects: 'projectId',
  farmerIncome: 'incomeId',
  farmerMaterials: 'farmerId',
  settlements: 'settlementNo',
  debts: 'id',
  roles: 'id',
  adminUsers: 'adminId',
  /*
   * 商家代管人（plans/009）。这里漏登记 = 绑定关系静默不落库：
   * trackCollection 拿不到 pk，push 进集合不会标插入，commitScope 只写脏实体，
   * 于是「邀请码兑换成功」但库里一行都没有，工作台永远进不去，且没有任何报错。
   */
  merchantMembers: 'memberId',
  merchantInvites: 'inviteId',
  // ---- v0.4 社区电商转型 ----
  shops: 'shopId',
  freightTemplates: 'id',
  agents: 'agentId',
  distributors: 'userId',
  commissionRecords: 'id',
  merchantSettlements: 'settlementNo',
  platformLedger: 'id',
  // pickupRecords 已随自提下线删除（批次 4，2026-10-27）
  // ---- 分账配置（只增不删的版本记录） ----
  settlementConfigs: 'id',
  settlementSnapshots: 'orderNo',
  // ---- 爱心值账户与流水 ----
  loveAccounts: 'userId',
  careLogs: 'id',
  follows: 'id',
  loveTransactions: 'id',
  loveExchanges: 'exchangeNo',
  // ---- 多用户改造（A3，2026-10-28）：mp_users 从单实体变真集合 ----
  users: 'userId',
  // ---- 内容与荣誉（E 批次，2026-10-28）----
  exposures: 'id',
  leads: 'id',
  // ---- 内容与荣誉（F 批次，2026-10-28）：拍摄任务流 ----
  shootTasks: 'id',
  donations: 'id',
  /*
   * 风控事件（P0 2026-11-30）：商家自捐拦截台账。这里漏登记 = 拦截消息发出去了、
   * 库里却没有那行事件 —— 运营端复核页永远空表且不报错（与 merchantMembers 同款静默故障）。
   */
  riskEvents: 'id',
  /*
   * 协议同意记录（2026-12-10）。漏登记 = 同意动作静默不落库，
   * 表现为「用户点了同意，但运营端查不到、下次进小程序又被要求同意」。
   */
  agreementConsents: 'consentId',
  // 爱心捐赠协议签署留档（L4）：漏登记 = 签署动作静默不落库（同意页永远「未签署」）
  donationAgreementConsents: 'id',
  durationOrders: 'id',
  certificates: 'id',
  // ---- 勋章（批次 G，2026-10-30）----
  medals: 'id',
  // ---- 跨端一致性（2026-11-03）：状态流水与库存回滚流水 ----
  orderStatusLogs: 'id',
  stockRollbackLogs: 'id',
  // 支付/退款流水（第二批）
  paymentTransactions: 'id',
  paymentNotifyEvents: 'eventId',
  refundTransactions: 'id',
  storyVideos: 'storyVideoId',
  storyVideoGoods: 'id',
  goodsQualificationBindings: 'id',
  // ---- 商品多媒体（第二阶段，2026-11-11）：图片/视频统一轮播 ----
  goodsMedia: 'id',
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 已经包装过的代理集合。
 *
 * 为什么需要：实体被包成深层代理后，子对象/数组（如 goods.skus / goods.tags）
 * 也各有一个代理，并且会被写回父对象的字段上。读取时若再包一次，
 * `wrapChildren()` 会通过**外层代理**写回子元素，从而触发 `set` → `touch()` →
 * 把父实体标成脏 —— 于是一个纯读请求（商品详情 / 购物车列表）也会带着
 * 快照值回写实体，把「数据库原子扣库存」的结果覆盖回去（超卖风险）。
 * 这里记住「已经是代理」的对象，重复读取直接返回同一个代理。
 */
const TRACKED_PROXIES = typeof WeakSet === 'function' ? new WeakSet() : null;

/**
 * 创建一个追踪器
 * @returns {{ mark:Function, markDeleted:Function, markInserted:Function,
 *             dirty:Function, deleted:Function, inserted:Function, reset:Function }}
 */
function createTracker() {
  const dirtyMap = new Map();    // collection -> Set(pk)
  const deletedMap = new Map();  // collection -> Set(pk)
  const insertedMap = new Map(); // collection -> Set(pk)

  function bucket(map, collection) {
    if (!map.has(collection)) map.set(collection, new Set());
    return map.get(collection);
  }

  return {
    mark: function (collection, pk) {
      if (pk === undefined || pk === null) return;
      bucket(dirtyMap, collection).add(String(pk));
      // 重新插入同一个主键时，撤销删除标记
      const del = deletedMap.get(collection);
      if (del) del.delete(String(pk));
    },
    markDeleted: function (collection, pk) {
      if (pk === undefined || pk === null) return;
      bucket(deletedMap, collection).add(String(pk));
      const d = dirtyMap.get(collection);
      if (d) d.delete(String(pk));
      const i = insertedMap.get(collection);
      if (i) i.delete(String(pk));
    },
    markInserted: function (collection, pk) {
      if (pk === undefined || pk === null) return;
      bucket(insertedMap, collection).add(String(pk));
      bucket(dirtyMap, collection).add(String(pk));
      const del = deletedMap.get(collection);
      if (del) del.delete(String(pk));
    },
    dirty: function (collection) {
      return Array.from(dirtyMap.get(collection) || []);
    },
    deleted: function (collection) {
      return Array.from(deletedMap.get(collection) || []);
    },
    inserted: function (collection) {
      return Array.from(insertedMap.get(collection) || []);
    },
    /** 集合是否被整体替换过（如 ctx.d.carts = [...]） */
    markAll: function (collection, pks) {
      pks.forEach(function (pk) { this.mark(collection, pk); }, this);
    },
    reset: function () {
      dirtyMap.clear();
      deletedMap.clear();
      insertedMap.clear();
    },
  };
}

/** 把实体（含嵌套结构）包成会向上标脏的深层代理 */
function trackEntity(collection, pk, value, tracker, seen) {
  if (value === null || typeof value !== 'object') return value;
  if (TRACKED_PROXIES && TRACKED_PROXIES.has(value)) return value;
  seen = seen || new WeakMap();
  if (seen.has(value)) return seen.get(value);

  const touch = function () {
    tracker.mark(collection, typeof pk === 'function' ? pk() : pk);
  };

  if (Array.isArray(value)) {
    const proxy = new Proxy(value, {
      get: function (target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (typeof v === 'function' && typeof prop === 'string') {
          // 数组变更方法：调用后统一标脏
          const mutators = ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin'];
          if (mutators.indexOf(prop) > -1) {
            return function () {
              const r = Array.prototype[prop].apply(target, arguments);
              touch();
              wrapChildren();
              return r;
            };
          }
        }
        return v;
      },
      set: function (target, prop, v) {
        target[prop] = trackEntity(collection, pk, v, tracker, seen);
        touch();
        return true;
      },
      deleteProperty: function (target, prop) {
        delete target[prop];
        touch();
        return true;
      },
    });
    seen.set(value, proxy);
    if (TRACKED_PROXIES) TRACKED_PROXIES.add(proxy);
    const wrapChildren = function () {
      for (let i = 0; i < value.length; i++) {
        value[i] = trackEntity(collection, pk, value[i], tracker, seen);
      }
    };
    wrapChildren();
    return proxy;
  }

  const proxy = new Proxy(value, {
    get: function (target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (isPlainObject(v) || Array.isArray(v)) {
        return trackEntity(collection, pk, v, tracker, seen);
      }
      return v;
    },
    set: function (target, prop, v) {
      target[prop] = (isPlainObject(v) || Array.isArray(v))
        ? trackEntity(collection, pk, v, tracker, seen)
        : v;
      touch();
      return true;
    },
    deleteProperty: function (target, prop) {
      delete target[prop];
      touch();
      return true;
    },
  });
  seen.set(value, proxy);
  if (TRACKED_PROXIES) TRACKED_PROXIES.add(proxy);
  // 先包装已有子对象，保证后续深层修改也能冒泡
  Object.keys(value).forEach(function (k) {
    const v = value[k];
    if (isPlainObject(v) || Array.isArray(v)) {
      value[k] = trackEntity(collection, pk, v, tracker, seen);
    }
  });
  return proxy;
}

/**
 * 把一个集合（数组或对象映射）包成追踪集合
 * @param {string} collection 集合名（对应内存对象里的字段名）
 * @param {Array} list 实体数组
 * @param {Function} tracker
 */
function trackCollection(collection, list, tracker) {
  const pkField = COLLECTION_PK[collection];
  const pkOf = function (item) { return item && item[pkField]; };
  const seen = new WeakMap();

  const wrap = function (item) {
    return trackEntity(collection, function () { return pkOf(item); }, item, tracker, seen);
  };

  const arr = list.map(wrap);
  const proxy = new Proxy(arr, {
    get: function (target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (prop === 'push' || prop === 'unshift') {
        return function () {
          const wrapped = Array.prototype.map.call(arguments, wrap);
          const r = Array.prototype[prop].apply(target, wrapped);
          wrapped.forEach(function (item) { tracker.markInserted(collection, pkOf(item)); });
          return r;
        };
      }
      if (prop === 'splice') {
        return function (start, deleteCount) {
          const removed = Array.prototype.slice.call(target, start, start + (deleteCount || 0));
          removed.forEach(function (item) { tracker.markDeleted(collection, pkOf(item)); });
          const inserts = Array.prototype.slice.call(arguments, 2).map(wrap);
          const r = Array.prototype.splice.apply(target, [start, deleteCount].concat(inserts));
          inserts.forEach(function (item) { tracker.markInserted(collection, pkOf(item)); });
          return r;
        };
      }
      if (prop === 'pop' || prop === 'shift') {
        return function () {
          const item = target.length ? target[prop === 'pop' ? target.length - 1 : 0] : null;
          const r = Array.prototype[prop].apply(target);
          if (item) tracker.markDeleted(collection, pkOf(item));
          return r;
        };
      }
      if (typeof v === 'function') return v.bind(target);
      return v;
    },
    set: function (target, prop, v) {
      // 整体替换集合（如 ctx.d.carts = filtered）时，把被移除的实体标记删除
      if (prop === 'length') {
        const next = Number(v);
        if (Number.isFinite(next) && next < target.length) {
          target.slice(next).forEach(function (item) { tracker.markDeleted(collection, pkOf(item)); });
        }
        target.length = next;
        return true;
      }
      target[prop] = wrap(v);
      tracker.mark(collection, pkOf(target[prop]));
      return true;
    },
    deleteProperty: function (target, prop) {
      const item = target[prop];
      if (item) tracker.markDeleted(collection, pkOf(item));
      delete target[prop];
      return true;
    },
  });
  return proxy;
}

/** 追踪纯对象映射（如 d.idempotents / d.seq） */
function trackMap(collection, obj, tracker) {
  return new Proxy(obj, {
    get: function (target, prop, recv) {
      return Reflect.get(target, prop, recv);
    },
    set: function (target, prop, v) {
      target[prop] = v;
      tracker.mark(collection, prop);
      return true;
    },
    deleteProperty: function (target, prop) {
      delete target[prop];
      tracker.markDeleted(collection, prop);
      return true;
    },
  });
}

/**
 * 给整个快照装上追踪：集合数组 + 单实体 + 映射
 * @param {object} data 内存快照
 * @returns {object} tracker
 */
function trackSnapshot(data) {
  const tracker = createTracker();
  Object.keys(COLLECTION_PK).forEach(function (collection) {
    if (Array.isArray(data[collection])) {
      data[collection] = trackCollection(collection, data[collection], tracker);
    }
  });
  if (data.user) {
    data.user = trackEntity('user', function () { return data.user.userId; }, data.user, tracker);
  }
  if (data.farmerSelf) {
    data.farmerSelf = trackEntity('farmerSelf', function () { return data.farmerSelf.farmerId; }, data.farmerSelf, tracker);
  }
  if (data.farmerMaterials) {
    data.farmerMaterials = trackCollection('farmerMaterials', data.farmerMaterials, tracker);
  }
  if (data.idempotents) {
    data.idempotents = trackMap('idempotents', data.idempotents, tracker);
  }
  if (data.seq) {
    data.seq = trackMap('seq', data.seq, tracker);
  }
  return tracker;
}

/**
 * 把快照根对象包一层代理：拦截「整份替换集合」的写法
 * （`d.addresses = d.addresses.filter(...)` / `d.carts = d.carts.filter(...)`）。
 *
 * 为什么需要：路由层大量使用这种写法来删除条目（删地址、删购物车、清理消息）。
 * 直接给 `d.xxx` 赋值不会经过集合代理，脏标记收不到通知，MySQL 驱动「只写脏实体」
 * 就会漏掉删除 —— 表现为「删了地址刷新又回来」「清掉的消息还在」。这里在赋值时
 * 比对主键集合，把移除的标记为删除、新增的标记为插入，再把新数组重新装成受管代理。
 *
 * @param {object} data 已由 trackSnapshot 处理过的快照
 * @param {object} tracker 追踪器
 * @returns {object} 根代理（当 data 用）
 */
function wrapSnapshot(data, tracker, absent) {
  /*
   * tier=none 的集合（不含在快照里）一旦被读取就直接抛错。
   *
   * 为什么必须抛错而不是返回空数组：业务代码（payment.js rowsOf）用
   * `if (!d[key]) d[key] = []` 兜底，返回空数组会让「判重」永远判不出重复 ——
   * 不报错、只重复入账。这是 spec v1.3 事实 14 的正面处置。
   *
   * 为什么写在代理上而不是启动时扫源码：d[spec.collection] 这类泛化访问
   * 必然误报（writeEntity / importSnapshot / 各类报表都这么写），
   * 运行时陷阱只对真实访问路径生效，约 10 行替代一整套反误报清单。
   */
  const absentSet = absent instanceof Set ? absent : new Set(absent || []);
  const pkFields = {};
  const keysOf = function (list, pkField) {
    const set = {};
    (list || []).forEach(function (it) {
      const k = it && it[pkField];
      if (k !== undefined && k !== null) set[String(k)] = true;
    });
    return set;
  };

  return new Proxy(data, {
    get: function (target, prop, recv) {
      if (typeof prop === 'string' && absentSet.has(prop)) {
        const err = new Error('内部数据访问错误：集合 ' + prop + ' 未载入快照（tier=none）');
        err.code = 50011;
        err.biz = true;
        throw err;
      }
      return Reflect.get(target, prop, recv);
    },
    set: function (target, prop, value) {
      const key = typeof prop === 'string' ? prop : '';
      const pkField = COLLECTION_PK[key];
      if (!pkField || !Array.isArray(value)) {
        target[prop] = value;
        return true;
      }
      if (!pkFields[key]) pkFields[key] = pkField;
      const prev = target[key];
      const prevKeys = keysOf(prev, pkField);
      const nextKeys = keysOf(value, pkField);
      (prev || []).forEach(function (it) {
        const k = it && it[pkField];
        if (k === undefined || k === null) return;
        if (!nextKeys[String(k)]) tracker.markDeleted(key, k);
      });
      value.forEach(function (it) {
        const k = it && it[pkField];
        if (k === undefined || k === null) return;
        if (!prevKeys[String(k)]) tracker.markInserted(key, k);
        else tracker.mark(key, k);
      });
      // 新数组继续受管，保证后续 push/splice 也能标脏
      target[key] = trackCollection(key, value, tracker);
      return true;
    },
  });
}

module.exports = {
  createTracker, trackEntity, trackCollection, trackSnapshot, wrapSnapshot, COLLECTION_PK,
};
