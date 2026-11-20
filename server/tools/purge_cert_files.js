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
  /*
   * 单独统计「白名单里的证件文件数」。
   *
   * 为什么必须打出来：`scanned=0` 有三种完全不同的含义 ——
   *   ① 上传目录配错（最危险：清理等于没做，证件照仍在 /uploads 下裸奔）
   *   ② 目录是空的
   *   ③ 确实没有 farmer-cert-* 文件
   * 只看 scanned 无法区分。把库里的引用数一起打出来，① 就会立刻暴露：
   * alive>0 而 scanned=0 = 目录不对，不是「干净」。
   * （2026-11-20 本地实测：种子库 18 条资质记录里只有 name 没有 url，alive=0，
   *   所以 scanned=0 是正常结果 —— 这个组合才叫干净。）
   */
  let aliveCert = 0;
  const collect = function (list) {
    (list || []).forEach(function (m) {
      if (!m || !m.url) return;
      const u = String(m.url);
      alive.add(u);
      if (u.indexOf('/uploads/' + PREFIX) === 0) aliveCert += 1;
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
    console.log('scanned=0 orphan=0 deleted=0 alive=' + aliveCert);
    if (aliveCert > 0) {
      console.log('⚠️ 但库里有 ' + aliveCert + ' 个证件文件被引用 —— 目录路径大概不对（当前 ' + ROOT +
        '），本次清理实际没做，证件照可能仍可被直接访问。');
    }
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
    ' alive=' + aliveCert + (APPLY ? '' : '（DRY-RUN，加 --apply 才会真删）'));
  /*
   * 空转告警：库里有引用、磁盘一张都没扫到 —— 说明 ROOT 指错了地址。
   * 这种情况下「scanned=0」看起来像「很干净」，实际是「根本没检查」。
   */
  if (!certFiles.length && aliveCert > 0) {
    console.log('⚠️ 库里有 ' + aliveCert + ' 个证件文件被引用，但 ' + ROOT + ' 下没扫到任何 farmer-cert-* 文件。' +
      '请确认 XZ_UPLOAD_DIR 是否指向真实上传目录 —— 本次清理等于没做。');
  }
  if (store.close) await store.close();
}

main().then(function () {
  process.exit(0);
}).catch(function (e) {
  console.error('清理失败：' + (e && e.message ? e.message : e));
  process.exit(1);
});
