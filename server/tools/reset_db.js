/**
 * 重置为初始种子数据（按当前 DB_DRIVER 写回）
 * 用法：node tools/reset_db.js
 */

const store = require('../src/store');

(async function main() {
  try {
    await store.init();
    await store.reset();
    const target = store.describe();
    const c = await store.counts();
    console.log('已重置（' + target.driver + '）：' + target.target);
    console.log('  商品 ' + c.goods + ' / 农户 ' + c.farmers + ' / 订单 ' + c.orders);
    console.log('  农户认证状态：未入驻（可完整演示提交链路）');
    if (store.driverName === 'mysql') {
      const mysqlStore = require('../src/drivers/mysqlStore');
      await mysqlStore.close();
    }
    process.exit(0);
  } catch (e) {
    console.error('重置失败：' + e.message);
    process.exit(1);
  }
})();
