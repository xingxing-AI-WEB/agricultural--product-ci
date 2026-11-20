#!/usr/bin/env node
/**
 * 存量证件文件清理（审计 005）
 *
 * 背景：2026-11-20 之前，审核通过只删 materials 记录、不删文件本身。
 * 所以历史库里会有一批「记录已删、文件还在」的证件照（身份证/残疾证），
 * 而 /uploads/* 在鉴权之前直出 —— 等于证件照可以被人直接访问。
 *
 * 本脚本以「当前库里仍被引用的 url」为白名单，扫 uploads 目录下所有
 * farmer-cert-* 文件，不在白名单的视为孤儿。
 *
 * 用法：
 *   node tools/purge_cert_files.js            # 默认 DRY-RUN，只打印 WOULD DELETE
 *   node tools/purge_cert_files.js --apply    # 真删
 *
 * 输出结尾固定打印 scanned=/orphan=/deleted=，便于上线检查单留痕。
 */
const fs = require('fs');
const path = require('path');

const APPLY = process.argv.indexOf('--apply') > -1;
const PREFIX = 'farmer-cert-';

async function main() {
  const store = require('../src/store');
  const upload = require('../src/upload');
  const ROOT = upload.ROOT;

  await store.init();

  /* 收集所有仍被引用的上传 url（白名单） */
  const alive = new Set();
  const collect = function (list) {
    (list || []).forEach(function (m) {
      if (m && m.url) alive.add(String(m.url));
    });
  };
  /*
   * 只读收集：绝不能让这次扫描提交任何东西。
   * runInScope 成功后会自动 commit，而本脚本只需要读 —— 一旦它把快照写回，
   * 就会覆盖掉本地/目标库（2026-11-20 已踩过一次：默认库被写成空库）。
   * 抛哨兵让作用域走异常回滚，是最直接的"只读"保证。
   */
  const STOP = { readOnly: true };
  try {
    await store.runInScope(function (d) {
      (d.farmerMaterials || []).forEach(function (row) { collect(row.materials); });
      (d.farmers || []).forEach(function (f) { collect(f.materials); });
      if (d.farmerSelf) collect(d.farmerSelf.materials);
      throw STOP;
    });
  } catch (e) {
    if (e !== STOP) throw e;
  }

  let names;
  try {
    names = fs.readdirSync(ROOT);
  } catch (e) {
    console.log('上传目录不存在，无需清理：' + ROOT);
    console.log('scanned=0 orphan=0 deleted=0');
    return;
  }

  const certFiles = names.filter(function (n) {
    return n.indexOf(PREFIX) === 0 && fs.statSync(path.join(ROOT, n)).isFile();
  });

  let orphan = 0;
  let deleted = 0;
  certFiles.forEach(function (name) {
    const url = '/uploads/' + name;
    if (alive.has(url)) return;
    orphan += 1;
    if (!APPLY) {
      console.log('WOULD DELETE ' + name);
      return;
    }
    try {
      fs.unlinkSync(path.join(ROOT, name));
      deleted += 1;
      console.log('DELETED ' + name);
    } catch (e) {
      console.log('FAILED ' + name + ' :: ' + e.message);
    }
  });

  console.log('');
  console.log('scanned=' + certFiles.length + ' orphan=' + orphan + ' deleted=' + deleted +
    (APPLY ? '' : '（DRY-RUN，加 --apply 才会真删）'));
  if (store.close) await store.close();
}

main().then(function () {
  process.exit(0);
}).catch(function (e) {
  console.error('清理失败：' + (e && e.message ? e.message : e));
  process.exit(1);
});
