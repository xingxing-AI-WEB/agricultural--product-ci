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
  farmers: 'farmerId',
  goods: 'goodsId',
  skus: 'skuId',
  addresses: 'addressId',
  carts: 'cartId',
  orders: 'orderNo',
  messages: 'msgId',
  adminMessages: 'id',
  banners: 'id',
  contents: 'id',
  farmerIncome: 'incomeId',
  farmerMaterials: 'farmerId',
  settlements: 'settlementNo',
  debts: 'id',
  roles: 'id',
  adminUsers: 'adminId',
  // ---- v0.4 社区电商转型 ----
  shops: 'shopId',
  agents: 'agentId',
  distributors: 'userId',
  commissionRecords: 'id',
  merchantSettlements: 'settlementNo',
  platformLedger: 'id',
  pickupRecords: 'id',
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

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

module.exports = { createTracker, trackEntity, trackCollection, trackSnapshot, COLLECTION_PK };
