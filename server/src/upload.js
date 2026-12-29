/**
 * 上传物落盘（小程序头像等）
 *
 * 为什么自己落盘：本项目不引入 OSS/对象存储，演示与自测环境也不应依赖外网。
 * 规则：
 * - 只接受白名单图片扩展名，避免任意文件写入
 * - 体积上限 2MB（小程序侧会先用 wx.compressImage 压过再传）
 * - 落到 server/data/uploads（server/.gitignore 已忽略 data/）
 * - 返回**相对路径** `/uploads/xxx.jpg`，由各端按自己的域名拼接（与 /assets 一致）
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const { bizError } = require('./http');
const oss = require('./oss');
const ossMultipart = require('./ossMultipart');
const uploadLimits = require('./uploadLimits');
const mediaSign = require('./mediaSign');

const ROOT = process.env.XZ_UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads');
const MAX_BYTES = 2 * 1024 * 1024;

const EXT_WHITELIST = { jpg: 'jpg', jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' };

/**
 * 按文件头（magic bytes）判型 —— QA 严重项：
 * 小程序临时文件路径没有扩展名，客户端猜的 ext 恒回落 jpg，
 * PNG 字节会被存成 .jpg 并以 image/jpeg 提供（浏览器还能显示，运营核对时 mime 与扩展名打架）。
 * 能识别的文件头一律以真实类型落盘；识别不出再回退调用方给的 ext（保持旧行为）。
 */
function sniffImageExt(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'gif';
  // WEBP：RIFF....WEBP
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'webp';
  return null;
}

function ensureDir() {
  fs.mkdirSync(ROOT, { recursive: true });
}

/**
 * base64（可带 data URI 前缀）落盘
 * @param {string} name 文件名主体（不含扩展名），调用方负责保证只含安全字符
 * @param {string} base64 图片内容
 * @param {string} ext 扩展名（jpg/jpeg/png/webp/gif）
 * @returns {Promise<string>} 相对访问路径，如 /uploads/avatar-1.jpg
 */
async function saveImage(name, base64, ext, maxBytes) {
  const raw = String(base64 || '').replace(/^data:image\/[a-z+]+;base64,/i, '');
  if (!raw) throw bizError(40008, '缺少图片内容');

  let buf;
  try {
    buf = Buffer.from(raw, 'base64');
  } catch (e) {
    throw bizError(40008, '图片内容不是合法的 base64');
  }
  if (!buf.length) throw bizError(40008, '图片内容为空');

  // 真实类型优先（magic bytes），识别不出才信调用方给的 ext
  const sniffed = sniffImageExt(buf);
  const safeExt = EXT_WHITELIST[sniffed || String(ext || '').toLowerCase().replace(/^\./, '')];
  if (!safeExt) throw bizError(40008, '不支持的图片格式（仅支持 jpg/png/webp/gif）');

  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : MAX_BYTES;
  if (buf.length > limit) {
    throw bizError(40008, '图片不能超过 ' + Math.round(limit / 1024) + 'KB');
  }

  const file = String(name).replace(/[^a-zA-Z0-9_-]/g, '') + '.' + safeExt;
  const key = 'images/' + file;
  if (oss.enabled()) {
    return oss.putBuffer(key, buf, safeExt === 'jpg' ? 'image/jpeg' : 'image/' + safeExt);
  }
  ensureDir();
  // 异步写：图片虽小，但同步写仍会占用事件循环；统一改 fsp 便于全文一致
  await fsp.writeFile(path.join(ROOT, file), buf);
  return '/uploads/' + file;
}

/**
 * 视频落盘（运营端故事视频，raw 二进制直传）
 * - 只接受 mp4/mov（微信 video 组件最稳的容器），上限见 uploadLimits
 * - 文件名加时间戳与随机段，避免同名覆盖（旧文件由调用方按需 removeByUrl 清理）
 * - 2026-11-26：writeFileSync → fsp.writeFile。96MB 同步写会阻塞事件循环数秒，
 *   是「上传一个就卡死」的直接原因之一。
 * @returns {Promise<string>} 相对访问路径
 */
const VIDEO_WHITELIST = { mp4: 'mp4', mov: 'mov' };
const MAX_VIDEO_BYTES = uploadLimits.MAX_VIDEO_BYTES;
const MAX_STORY_VIDEO_BYTES = uploadLimits.MAX_VIDEO_BYTES;
const STORY_ROOT = path.join(ROOT, 'story-videos');

async function saveVideo(name, buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw bizError(40008, '缺少视频内容');
  if (buf.length > MAX_VIDEO_BYTES) {
    throw bizError(40008, '视频不能超过 ' + uploadLimits.MAX_VIDEO_MB + 'MB');
  }
  const ext = VIDEO_WHITELIST[String(name || '').toLowerCase().split('.').pop().replace(/^\./, '')];
  if (!ext) throw bizError(40008, '不支持的视频格式（仅支持 MP4/MOV）');

  const base = String(name).replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'video';
  const file = base + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + '.' + ext;
  ensureDir();
  await fsp.writeFile(path.join(ROOT, file), buf);
  return '/uploads/' + file;
}

/**
 * 把本地文件发布到「持久存储」，返回可对外访问的 URL。
 *
 * 2026-11-26（P2）：
 *   - OSS 下改用**分片上传**（ossMultipart.putFileMultipart），单片 5MB、独立重试。
 *     原来 putFile 是单请求整文件 PUT，弱网下一旦超时就整包白传，且长期占上传池槽位。
 *   - 本地模式下仍是 /uploads 相对路径，行为不变。
 *
 * @param {string} file 本地文件绝对路径
 * @param {string} key OSS 对象 key
 * @param {string} [contentType]
 * @param {object} [opts] { onProgress(percent) }
 */
async function publishFile(file, key, contentType, opts) {
  if (!file || !fs.existsSync(file)) throw new Error('待发布文件不存在');
  if (oss.enabled()) {
    return ossMultipart.putFileMultipart(key, file, contentType || 'application/octet-stream', opts);
  }
  return toUploadUrl(file);
}

/** Upload a file that is no longer needed locally after successful publication. */
async function publishAndCleanup(file, key, contentType, opts) {
  const url = await publishFile(file, key, contentType, opts);
  if (oss.enabled()) {
    try { await fsp.unlink(file); } catch (e) {}
  }
  return url;
}

/** Restore an OSS source to the local temp path when a worker restarts. */
async function ensureSource(url, target) {
  if (target) {
    try {
      const st = await fsp.stat(target);
      if (st.isFile()) return target;
    } catch (e) { /* 不存在则继续走 OSS 回灌 */ }
  }
  if (oss.enabled() && oss.keyOfUrl(url)) return oss.downloadToFile(url, target);
  throw new Error('原始视频文件不存在');
}

function storyDir(id) {
  return path.join(STORY_ROOT, String(Number(id) || 0));
}

function storySourcePath(id, name) {
  const ext = String(name || '').toLowerCase().split('.').pop().replace(/^\./, '');
  const safeExt = ['mp4', 'mov'].indexOf(ext) > -1 ? ext : 'mp4';
  return path.join(storyDir(id), 'source.' + safeExt);
}

/**
 * 故事视频原始素材落盘（2026-11-26 改异步）。
 * @returns {Promise<string>} 本地绝对路径
 */
async function saveStorySource(id, name, buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw bizError(40008, '缺少视频内容');
  if (buf.length > MAX_STORY_VIDEO_BYTES) {
    throw bizError(40008, '视频不能超过 ' + uploadLimits.MAX_VIDEO_MB + 'MB');
  }
  const ext = String(name || '').toLowerCase().split('.').pop().replace(/^\./, '');
  if (['mp4', 'mov'].indexOf(ext) === -1) {
    throw bizError(40008, '仅支持 MP4 / MOV 视频');
  }
  ensureDir();
  await fsp.mkdir(storyDir(id), { recursive: true });
  const target = storySourcePath(id, name);
  await fsp.writeFile(target, buf);
  return target;
}

/** 删除整个故事视频目录（2026-11-26 改异步，返回 Promise） */
async function removeStoryDir(id) {
  const target = path.resolve(storyDir(id));
  const root = path.resolve(STORY_ROOT);
  if (target.indexOf(root + path.sep) !== 0) return;
  try { await fsp.rm(target, { recursive: true, force: true }); } catch (e) {}
  if (oss.enabled()) {
    ['source.mp4', 'source.mov', 'video.mp4', 'poster.jpg'].forEach(function (name) {
      oss.remove('story-videos/' + Number(id) + '/' + name).catch(function () {});
    });
  }
}

/* ---------------- 商品视频（详情页混播，转码产物与故事视频分开存放） ---------------- */

const GOODS_VIDEO_ROOT = path.join(ROOT, 'goods-videos');

function goodsVideoDir(id) {
  return path.join(GOODS_VIDEO_ROOT, String(Number(id) || 0));
}

function goodsVideoSourcePath(id, name) {
  const ext = String(name || '').toLowerCase().split('.').pop().replace(/^\./, '');
  const safeExt = ['mp4', 'mov'].indexOf(ext) > -1 ? ext : 'mp4';
  return path.join(goodsVideoDir(id), 'source.' + safeExt);
}

/**
 * 商品视频原始素材落盘（转码成功后会删除，失败保留以便重新转码）
 * @returns {Promise<string>} 本地绝对路径
 */
async function saveGoodsVideoSource(id, name, buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw bizError(40008, '缺少视频内容');
  if (buf.length > MAX_VIDEO_BYTES) {
    throw bizError(40008, '商品视频不能超过 ' + uploadLimits.MAX_VIDEO_MB + 'MB');
  }
  const ext = String(name || '').toLowerCase().split('.').pop().replace(/^\./, '');
  if (['mp4', 'mov'].indexOf(ext) === -1) {
    throw bizError(40008, '商品视频仅支持 MP4 / MOV');
  }
  ensureDir();
  await fsp.mkdir(goodsVideoDir(id), { recursive: true });
  const target = goodsVideoSourcePath(id, name);
  await fsp.writeFile(target, buf);
  return target;
}

/** 删除整个商品视频目录（2026-11-26 改异步，返回 Promise） */
async function removeGoodsVideoDir(id) {
  const target = path.resolve(goodsVideoDir(id));
  const root = path.resolve(GOODS_VIDEO_ROOT);
  if (target.indexOf(root + path.sep) !== 0) return;
  try { await fsp.rm(target, { recursive: true, force: true }); } catch (e) {}
  if (oss.enabled()) {
    ['source.mp4', 'source.mov', 'video.mp4', 'poster.jpg'].forEach(function (name) {
      oss.remove('goods-videos/' + Number(id) + '/' + name).catch(function () {});
    });
  }
}

function toUploadUrl(file) {
  const rel = path.relative(ROOT, file);
  if (rel.indexOf('..') === 0 || path.isAbsolute(rel)) return '';
  return '/uploads/' + rel.split(path.sep).join('/');
}

/**
 * 删除此前落盘的上传物（换头像/换视频时清理旧文件，避免 data/uploads 无限增长）
 * 只处理本目录内的文件与 OSS 对象；无法处理的外部地址返回 false。
 *
 * 2026-11-26：改异步（原来是 unlinkSync）。调用方多为「清理」语义，
 * 不 await 也不会阻塞事件循环；需要确定性时再 await 返回值。
 * @returns {Promise<boolean>} 是否已删除/已不存在（本地文件或 OSS 对象）
 */
async function removeByUrl(url) {
  // 签名 URL 的 exp/sig 不应参与文件名解析或 OSS key 计算
  const s = mediaSign.stripSignature(String(url || ''));
  if (oss.enabled()) {
    const remoteKey = oss.keyOfUrl(s);
    if (remoteKey) {
      try {
        return await oss.remove(remoteKey);
      } catch (e) {
        return false;
      }
    }
  }
  if (s.indexOf('/uploads/') !== 0) return false;
  const name = s.slice('/uploads/'.length);
  if (!name || name.indexOf('/') > -1 || name.indexOf('..') > -1) return false;
  try {
    await fsp.unlink(path.join(ROOT, name));
    return true;
  } catch (e) {
    // 文件已不存在也算清理完成；其它失败返回 false，让调用方保留重试
    return !!(e && e.code === 'ENOENT');
  }
}

/**
 * 从「已落盘的临时文件」接管为商品视频原始素材（2026-11-26 流式上传）。
 *
 * 流式上传把请求体直接写到了 .incoming 下的临时文件；这里优先用 rename
 * （同一分区，零拷贝），跨分区时退化为 copy+unlink。全程不把视频读进内存。
 *
 * @returns {Promise<string>} 目标绝对路径
 */
async function adoptGoodsVideoSource(id, name, srcPath, sizeBytes) {
  if (!srcPath) throw bizError(40008, '缺少视频内容');
  const limit = MAX_VIDEO_BYTES;
  const bytes = Number(sizeBytes) || 0;
  if (bytes > limit) {
    throw bizError(40008, '商品视频不能超过 ' + uploadLimits.MAX_VIDEO_MB + 'MB');
  }
  const ext = String(name || '').toLowerCase().split('.').pop().replace(/^\./, '');
  if (['mp4', 'mov'].indexOf(ext) === -1) {
    throw bizError(40008, '商品视频仅支持 MP4 / MOV');
  }
  ensureDir();
  await fsp.mkdir(goodsVideoDir(id), { recursive: true });
  const target = goodsVideoSourcePath(id, name);
  try {
    await fsp.rename(srcPath, target);
  } catch (e) {
    // EXDEV：临时目录与上传目录不在同一分区
    await fsp.copyFile(srcPath, target);
    try { await fsp.unlink(srcPath); } catch (e2) {}
  }
  return target;
}

/**
 * 从已落盘临时文件接管为故事视频原始素材（2026-11-26 流式上传）。
 * @returns {Promise<string>} 目标绝对路径
 */
async function adoptStorySource(id, name, srcPath, sizeBytes) {
  if (!srcPath) throw bizError(40008, '缺少视频内容');
  const bytes = Number(sizeBytes) || 0;
  if (bytes > MAX_STORY_VIDEO_BYTES) {
    throw bizError(40008, '视频不能超过 ' + uploadLimits.MAX_VIDEO_MB + 'MB');
  }
  const ext = String(name || '').toLowerCase().split('.').pop().replace(/^\./, '');
  if (['mp4', 'mov'].indexOf(ext) === -1) {
    throw bizError(40008, '仅支持 MP4 / MOV 视频');
  }
  ensureDir();
  await fsp.mkdir(storyDir(id), { recursive: true });
  const target = storySourcePath(id, name);
  try {
    await fsp.rename(srcPath, target);
  } catch (e) {
    await fsp.copyFile(srcPath, target);
    try { await fsp.unlink(srcPath); } catch (e2) {}
  }
  return target;
}

/**
 * 老链路（/api/admin/upload/video）从临时文件接管，返回相对 URL。
 * 文件名规则与 saveVideo 保持一致，便于存量代码与日志兼容。
 * @returns {Promise<string>} /uploads/xxx.mp4
 */
async function adoptFarmerVideo(name, srcPath, sizeBytes) {
  if (!srcPath) throw bizError(40008, '缺少视频内容');
  const bytes = Number(sizeBytes) || 0;
  if (bytes > MAX_VIDEO_BYTES) {
    throw bizError(40008, '视频不能超过 ' + uploadLimits.MAX_VIDEO_MB + 'MB');
  }
  const ext = VIDEO_WHITELIST[String(name || '').toLowerCase().split('.').pop().replace(/^\./, '')];
  if (!ext) throw bizError(40008, '不支持的视频格式（仅支持 MP4/MOV）');
  const base = String(name).replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'video';
  const file = base + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + '.' + ext;
  ensureDir();
  const target = path.join(ROOT, file);
  try {
    await fsp.rename(srcPath, target);
  } catch (e) {
    await fsp.copyFile(srcPath, target);
    try { await fsp.unlink(srcPath); } catch (e2) {}
  }
  return '/uploads/' + file;
}

module.exports = {
  saveImage,
  saveVideo,
  saveStorySource,
  removeStoryDir,
  storyDir,
  storySourcePath,
  saveGoodsVideoSource,
  adoptGoodsVideoSource,
  adoptStorySource,
  adoptFarmerVideo,
  removeGoodsVideoDir,
  goodsVideoDir,
  goodsVideoSourcePath,
  toUploadUrl,
  publishFile,
  publishAndCleanup,
  ensureSource,
  ossEnabled: oss.enabled,
  removeByUrl,
  ROOT,
  MAX_BYTES,
  MAX_VIDEO_BYTES,
  MAX_STORY_VIDEO_BYTES,
};
