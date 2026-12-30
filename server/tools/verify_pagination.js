#!/usr/bin/env node
/** P2-06 分页契约：pageSize 硬上限 100、pageNum/pageSize 下限、越界页与 total 语义。 */
const assert = require('assert');
const { paginate } = require('../src/rules');

const list = Array.from({ length: 250 }, function (_, i) { return i + 1; });

const capped = paginate(list, 1, 999);
assert.strictEqual(capped.pageSize, 100, 'pageSize 必须被限制到 100');
assert.strictEqual(capped.list.length, 100, '单页最多返回 100 条');
assert.strictEqual(capped.total, 250, 'total 不受分页影响');
assert.strictEqual(capped.hasMore, true, '还有下一页');

const defaults = paginate(list, 0, 0);
assert.strictEqual(defaults.pageNum, 1, 'pageNum 下限为 1');
assert.strictEqual(defaults.pageSize, 10, '缺省 pageSize 为 10');

const last = paginate(list, 3, 100);
assert.strictEqual(last.list.length, 50, '第 3 页返回剩余 50 条');
assert.strictEqual(last.hasMore, false, '最后一页 hasMore=false');

const overflow = paginate(list, 999, 20);
assert.strictEqual(overflow.list.length, 0, '越界页返回空列表');
assert.strictEqual(overflow.total, 250, '越界页仍返回 total');

console.log('PASS 分页契约：pageSize<=100 / pageNum>=1 / 默认 pageSize=10 / 越界页 / total 不受分页影响');
