/**
 * P2-07 路由使用清单：对比前端 api 调用，列出候选「无前端调用」路由。
 * 只做证据采集；默认不删除任何路由。生产访问日志/外部确认由人工补充。
 * 用法：node tools/route_usage_inventory.js --out docs/p2/P2-07-route-inventory.json
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : fallback;
}

function read(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return ''; } }

function collect(dir, ext, out) {
  const acc = out || [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) collect(p, ext, acc);
    else if (new RegExp(ext + '$').test(e.name)) acc.push(p);
  }
  return acc;
}

function normalize(p) {
  return p.replace(/\?.*$/, '').replace(/\/:[A-Za-z_]\w*/g, '/:p').replace(/\/\$\{[^}]*\}/g, '/:p');
}

const routes = [];
const seen = new Set();
for (const f of collect(path.join(ROOT, 'server', 'src'), '\\.js')) {
  const code = read(f);
  for (const re of [/'((?:GET|POST|PUT|DELETE|PATCH))\s+(\/[^']*)'/g, /"((?:GET|POST|PUT|DELETE|PATCH))\s+(\/[^"]*)"/g]) {
    let m;
    while ((m = re.exec(code)) !== null) {
      const key = m[1] + ' ' + m[2];
      if (!seen.has(key)) {
        seen.add(key);
        routes.push({ method: m[1], path: m[2], file: path.relative(ROOT, f) });
      }
    }
  }
}

const calls = new Set();
function scan(dir, res) {
  for (const f of collect(dir, '\\.(ts|js)')) {
    const code = read(f);
    for (const re of res) {
      let m;
      while ((m = re.exec(code)) !== null) {
        const method = String(m[1] || 'GET').toUpperCase();
        const raw = m[2];
        if (!raw || raw[0] !== '/') continue;
        const full = raw.indexOf('/api/') === 0 ? raw : '/api' + raw;
        calls.add(method + ' ' + normalize(full));
      }
    }
  }
}
scan(path.join(ROOT, 'admin', 'src', 'api'), [
  /\b(get|post|put|del|delete)(?:<[\s\S]*?>)?\(\s*'([^']+)'/gi,
  /method:\s*'(GET|POST|PUT|DELETE)'[^}]*url:\s*'([^']+)'/gi,
]);
scan(path.join(ROOT, 'wx-app', 'api'), [/http\.(get|post|put|del|delete)\(\s*'([^']+)'/gi]);

const candidates = routes.filter(function (r) {
  return !calls.has(r.method + ' ' + normalize(r.path));
});
const report = {
  generatedAt: new Date().toISOString(),
  disclaimer: '仅路径级静态比对；生产访问日志、网关日志、外部合作方确认与生产 404 记录未接入，候选路由不得直接删除。',
  totalRoutes: routes.length,
  frontendCalls: calls.size,
  candidates: candidates.map(function (r) {
    return {
      method: r.method, path: r.path, file: r.file,
      status: 'pending-log-and-external-confirmation',
      classification: 'unclassified',
    };
  }),
};
const out = arg('--out', '');
if (out) {
  const file = path.resolve(ROOT, out);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
  console.log('候选清单已写入 ' + file + '（' + candidates.length + ' 条）');
} else {
  console.log(JSON.stringify(report, null, 2));
}
