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

module.exports = {
  MAX_VIDEO_MB,
  MAX_VIDEO_BYTES,
  REQUEST_TIMEOUT_MS,
  QUEUE_TIMEOUT_MS,
};
