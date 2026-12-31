/**
 * 小程序发布前配置检查（纯本地，不依赖微信开发者工具）。
 * 用法：node tools/check_release_config.js
 */
const fs = require('fs');
const path = require('path');

const configPath = path.join(__dirname, '..', 'config', 'index.js');
const text = fs.readFileSync(configPath, 'utf8');
const cfg = require(configPath);
const failures = [];

if (cfg.env !== 'prod') failures.push('ENV 必须为 prod（当前 ' + cfg.env + '）');
if (cfg.experienceLogin) failures.push('EXPERIENCE_MODE 必须为 false');
if (cfg.mock && cfg.mock.pay) failures.push('mock.pay 必须为 false');
if (cfg.mock && cfg.mock.enable) failures.push('mock.enable 必须为 false');
if (!/^https:\/\//.test(String(cfg.baseUrl || ''))) failures.push('baseUrl 必须是 HTTPS');
if (cfg.request && Number(cfg.request.maxPageSize) > 100) {
  failures.push('maxPageSize 不得超过服务端上限 100');
}
if (!/const\s+EXPERIENCE_MODE\s*=\s*false/.test(text)) {
  failures.push('配置文件中找不到 EXPERIENCE_MODE=false 常量');
}

if (failures.length) {
  console.error('发布配置检查失败：');
  failures.forEach((x) => console.error(' - ' + x));
  process.exit(1);
}
console.log('发布配置检查通过：env=prod，experience=false，mock.pay=false，HTTPS baseUrl');
