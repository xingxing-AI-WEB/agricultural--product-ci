/** OSS request construction test. Uses a fake transport, never calls Aliyun. */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.ALIYUN_OSS_BUCKET = 'xiangshanji-test';
process.env.ALIYUN_OSS_ENDPOINT = 'oss-cn-beijing.aliyuncs.com';
process.env.ALIYUN_OSS_ACCESS_KEY_ID = 'test-access-key-id';
process.env.ALIYUN_OSS_ACCESS_KEY_SECRET = 'test-access-key-secret';
process.env.ALIYUN_OSS_OBJECT_ACL = 'public-read';

const calls = [];
global.fetch = async function (url, options) {
  calls.push({ url: String(url), options: options || {} });
  return new Response('', { status: 200 });
};

const oss = require('../src/oss');
const upload = require('../src/upload');

function ok(message) {
  console.log('  [PASS] ' + message);
}

(async function run() {
  assert.strictEqual(oss.enabled(), true);
  const key = 'story-videos/7/video.mp4';
  const objectUrl = oss.objectUrl(key);
  assert.strictEqual(
    objectUrl,
    'https://xiangshanji-test.oss-cn-beijing.aliyuncs.com/story-videos/7/video.mp4'
  );
  assert.strictEqual(oss.keyOfUrl(objectUrl), key);
  ok('OSS URL 与对象 Key 可互转');

  const bufferUrl = await oss.putBuffer('images/demo.jpg', Buffer.from('image'), 'image/jpeg');
  assert.strictEqual(bufferUrl, oss.urlFor('images/demo.jpg'));
  const put = calls[calls.length - 1];
  assert.strictEqual(put.options.method, 'PUT');
  assert.strictEqual(put.options.headers['Content-Type'], 'image/jpeg');
  assert.strictEqual(put.options.headers['x-oss-object-acl'], 'public-read');
  assert.ok(/^OSS test-access-key-id:/.test(put.options.headers.Authorization));
  ok('Buffer 上传包含 ACL、Content-Type 与 OSS 签名');

  const temp = path.join(os.tmpdir(), 'xz-oss-smoke-' + Date.now() + '.jpg');
  fs.writeFileSync(temp, Buffer.from('file'));
  try {
    const fileUrl = await upload.publishFile(temp, 'images/file.jpg', 'image/jpeg');
    assert.strictEqual(fileUrl, oss.urlFor('images/file.jpg'));
    const filePut = calls[calls.length - 1];
    assert.strictEqual(filePut.options.headers['Content-Length'], '4');
    ok('本地文件以流式方式上传 OSS');
  } finally {
    try { fs.unlinkSync(temp); } catch (e) {}
  }

  await oss.remove(key);
  assert.strictEqual(calls[calls.length - 1].options.method, 'DELETE');
  ok('OSS 对象删除请求可生成');

  const signed = oss.signedGetUrl(key, 3600);
  assert.ok(signed.indexOf('OSSAccessKeyId=') > -1);
  assert.ok(signed.indexOf('Signature=') > -1);
  ok('私有 Bucket 可生成短期签名访问地址');

  console.log('\nOSS 存储自测通过：5 项');
})().catch(function (error) {
  console.error('[FAIL] ' + error.message);
  process.exit(1);
});
