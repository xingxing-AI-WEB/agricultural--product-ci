/**
 * 本机复现 CI 的 hermetic 冒烟环境：先关闭 .env 可能带来的 OSS/真实登录配置。
 * 只在本机值；CI 环境本身没有 .env。
 */
process.env.NODE_ENV = 'test';
process.env.ALIYUN_OSS_BUCKET = ' ';
process.env.ALIYUN_OSS_ENDPOINT = ' ';
process.env.ALIYUN_OSS_ACCESS_KEY_ID = ' ';
process.env.ALIYUN_OSS_ACCESS_KEY_SECRET = ' ';
process.env.XZ_PUBLIC_BASE_URL = ' ';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.XZ_ALLOW_OPENID_CLAIM = 'true';
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_JWT_SECRET = process.env.XZ_JWT_SECRET || 'hermetic-smoke-secret-0123456789abcdef0123';

require('./smoke_api.js');
