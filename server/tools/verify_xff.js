#!/usr/bin/env node
/**
 * P2-34 XFF 信任策略回归。
 *
 * 公网直连：忽略 X-Forwarded-For / X-Real-IP，只取 socket 地址。
 * 可信代理（本机/内网或显式 XZ_TRUST_PROXY）：XFF 从右往左取第一个公网地址。
 */
const assert = require('assert');
const { clientIp } = require('../src/requestMeta');

const publicDirect = {
  socket: { remoteAddress: '203.0.113.9' },
  headers: { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' },
};
assert.strictEqual(clientIp(publicDirect), '203.0.113.9', '公网直连必须忽略伪造代理头');

const privateProxy = {
  socket: { remoteAddress: '127.0.0.1' },
  headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' },
};
assert.strictEqual(clientIp(privateProxy), '5.6.7.8', '可信代理应取最右公网地址');

const realIpOnly = {
  socket: { remoteAddress: '10.0.0.5' },
  headers: { 'x-real-ip': '198.51.100.7' },
};
assert.strictEqual(clientIp(realIpOnly), '198.51.100.7', '可信代理下 X-Real-IP 可用');

const oldTrust = process.env.XZ_TRUST_PROXY;
process.env.XZ_TRUST_PROXY = '1';
try {
  assert.strictEqual(clientIp(publicDirect), '1.2.3.4', '显式 XZ_TRUST_PROXY 应信任 XFF');
} finally {
  if (oldTrust === undefined) delete process.env.XZ_TRUST_PROXY;
  else process.env.XZ_TRUST_PROXY = oldTrust;
}

console.log('PASS XFF：公网直连忽略伪造头；可信代理取最右公网；X-Real-IP/显式信任开关生效');
