/**
 * Video upload safety limits.
 *
 * The server stages raw uploads in memory before writing them to disk. Keep
 * one request comfortably below the process memory budget and expose the limit
 * as configuration for hosts with more available RAM.
 */

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

const MAX_VIDEO_MB = clamp(
  positiveInt(process.env.XZ_MAX_VIDEO_UPLOAD_MB, 96),
  16,
  256
);

const MAX_VIDEO_BYTES = MAX_VIDEO_MB * 1024 * 1024;

const REQUEST_TIMEOUT_MS = clamp(
  positiveInt(process.env.XZ_VIDEO_REQUEST_TIMEOUT_MS, 10 * 60 * 1000),
  60 * 1000,
  30 * 60 * 1000
);

const QUEUE_TIMEOUT_MS = clamp(
  positiveInt(process.env.XZ_VIDEO_UPLOAD_QUEUE_TIMEOUT_MS, 10 * 60 * 1000),
  30 * 1000,
  30 * 60 * 1000
);

/**
 * 转码排队超时（2026-11-26 拆池时引入）。
 * 转码池独立于上传池，排队上限不必和上传一样长：转码积压通常意味着
 * 需要扩容 worker，而不是让运营在页面上干等 10 分钟。
 */
const TRANSCODE_QUEUE_TIMEOUT_MS = clamp(
  positiveInt(process.env.XZ_VIDEO_TRANSCODE_QUEUE_TIMEOUT_MS, 5 * 60 * 1000),
  30 * 1000,
  30 * 60 * 1000
);

/**
 * 租约时长（2026-11-26 修正）。
 * 原值 15 分钟小于最坏链路耗时（两次 probe + 主转码 10min + 封面 60s +
 * OSS 下载 10min + 两次 PUT 各 10min），租约会在任务还没跑完时过期，
 * recover() 于是把同一行重新排队 —— 造成重复转码与互相覆盖。
 */
const LEASE_MS = clamp(
  positiveInt(process.env.XZ_VIDEO_LEASE_MS, 45 * 60 * 1000),
  5 * 60 * 1000,
  120 * 60 * 1000
);

module.exports = {
  MAX_VIDEO_MB,
  MAX_VIDEO_BYTES,
  REQUEST_TIMEOUT_MS,
  QUEUE_TIMEOUT_MS,
  TRANSCODE_QUEUE_TIMEOUT_MS,
  LEASE_MS,
};
