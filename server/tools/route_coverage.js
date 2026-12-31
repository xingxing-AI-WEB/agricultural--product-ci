/**
 * P2-30 路由覆盖基线：已注册路由 vs smoke/verify 脚本中出现的 API 路径。
 * 输出 JSON 报告，用于 CI artifact / 发布台账。
 * 用法：node tools/route_coverage.js --out ../logs/route-coverage.json
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : fallback;
}

function routeFiles(dir) {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(routeFiles(p));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function main() {
  const root = path.join(__dirname, '..', '..');
  const routes = {};
  for (const f of routeFiles(path.join(root, 'server', 'src', 'routes'))) {
    try { Object.assign(routes, require(f)); } catch (e) {}
  }
  const registered = Object.keys(routes)
    .map(function (k) { const m = /^(GET|POST|PUT|DELETE|PATCH) (\/api\/\S+)$/.exec(k); return m ? m[2] : ''; })
    .filter(Boolean)
    .sort();

  const toolDir = path.join(root, 'server', 'tools');
  const toolFiles = fs.readdirSync(toolDir).filter(function (f) {
    return /^(smoke_|verify_).*\.js$/.test(f);
  });
  const called = new Set();
  toolFiles.forEach(function (f) {
    const text = fs.readFileSync(path.join(toolDir, f), 'utf8');
    const re = /['"`](\/api\/[A-Za-z0-9_\-./:]+)/g;
    let m;
    while ((m = re.exec(text)) !== null) called.add(m[1]);
  });
  const covered = registered.filter(function (p) { return called.has(p); });
  const uncovered = registered.filter(function (p) { return !called.has(p); });
  const report = {
    generatedAt: new Date().toISOString(),
    basis: 'method-agnostic path coverage; scripts under server/tools/smoke_*.js and verify_*.js',
    total: registered.length,
    covered: covered.length,
    coveragePct: registered.length ? Number((covered.length / registered.length * 100).toFixed(1)) : 0,
    uncovered: uncovered,
  };
  const out = arg('--out', '');
  const json = JSON.stringify(report, null, 2);
  if (out) {
    const file = path.resolve(root, out);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, json + '\n');
    console.log('路由覆盖报告：' + file + '（' + report.covered + '/' + report.total + '，' + report.coveragePct + '%）');
  } else {
    console.log(json);
  }
}

main();
