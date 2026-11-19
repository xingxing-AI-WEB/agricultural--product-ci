export const MAX_VIDEO_UPLOAD_MB = Math.max(
  16,
  Math.min(256, Number(import.meta.env.VITE_MAX_VIDEO_UPLOAD_MB || 96)),
)

export const MAX_VIDEO_UPLOAD_BYTES = MAX_VIDEO_UPLOAD_MB * 1024 * 1024
