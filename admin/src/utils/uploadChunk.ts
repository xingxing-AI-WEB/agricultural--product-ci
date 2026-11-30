import { post, postRaw } from './request'

/**
 * 视频分片上传客户端（断点续传）
 *
 * 对应服务端 `server/src/uploadChunked.js`：会话 + 分片 + 按偏移写入。
 *
 * 为什么不用整块 `postRaw` 传视频（`farmerVideoApi.upload`）：
 *   ① 120MB 整块进内存，浏览器和服务端都是整份；
 *   ② 网关 60s/120s 超时一掐就得从 0 重来；
 *   ③ 失败无从续传，运营要重选 120MB 文件。
 *
 * 分片后：每片 4MB，失败只重传那片；`init` 返回已收到的分片下标，
 * 页面重试（甚至同一会话内换网络）都能从断点继续。
 *
 * 约定：**取消上传不算失败** —— abort 后清会话、不落 failed 资产、不上报错误。
 */

/** 单片大小：与服务端 `uploadChunked.CHUNK_SIZE` 保持一致 */
export const CHUNK_SIZE = 4 * 1024 * 1024

export interface ChunkUploadOptions {
  /** 原始文件名（服务端按它取扩展名与成品名主体） */
  name: string
  /** 文件本体 */
  file: Blob
  /** 总进度：pct 0~100；不确定态给 -1 */
  onProgress?: (pct: number, loaded: number, total: number) => void
  /** 取消：中断后调用方按「取消」收口，不是失败 */
  signal?: AbortSignal
  /** 覆盖单片大小（一般不用） */
  chunkSize?: number
  /** 已有会话续传：传入上一次的 uploadId（优先级高于指纹匹配） */
  uploadId?: string
  /**
   * 跨刷新续传：按文件指纹把会话号存进 localStorage，
   * 刷新页面后重选同一文件仍能续传。默认开启；不想留痕就传 false。
   */
  persistent?: boolean
}

export interface ChunkUploadResult {
  url: string
  bytes: number
  /** 本次实际用到的会话 id（续传时与入参相同） */
  uploadId: string
}

interface InitResp {
  uploadId: string
  chunkSize: number
  chunkCount: number
  received: number[]
  resumed: boolean
}

interface PartResp {
  received: number[]
  done: boolean
}

/** 已取消：调用方按「取消」收口，不要当失败弹错 */
export class UploadAborted extends Error {
  constructor() {
    super('已取消上传')
    this.name = 'UploadAborted'
  }
}

/* ---------------- 跨刷新续传：文件指纹 + localStorage 会话持久化 ----------------
 *
 * 纯逻辑（指纹 / localStorage 读写 / 过期清扫）抽在 `uploadSession.ts`，
 * 那个模块零依赖，能被 Node 直接跑起来做单元测试。
 */
import {
  clearStoredUpload,
  fileFingerprint,
  readStoredUploadId,
  storeUpload,
} from './uploadSession'

export { fileFingerprint }

function isAborted(signal?: AbortSignal): boolean {
  return !!signal && signal.aborted
}

function assertNotAborted(signal?: AbortSignal): void {
  if (isAborted(signal)) throw new UploadAborted()
}

/** 单片失败重试一次（指数退避），不丢已传分片 */
async function putPartWithRetry(
  uploadId: string,
  index: number,
  chunk: Blob,
  signal?: AbortSignal,
): Promise<PartResp> {
  let lastErr: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assertNotAborted(signal)
    try {
      return await postRaw<PartResp>(
        '/admin/upload/video/part',
        { uploadId, index },
        chunk,
        { silent: true, signal },
      )
    } catch (e) {
      if (e instanceof UploadAborted || isAborted(signal)) throw new UploadAborted()
      lastErr = e
      // 只重试一次，退避 1.5s：足够扛过网关瞬时抖动，又不让运营久等
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1500))
    }
  }
  throw lastErr
}

/**
 * 分片上传一段视频，返回落盘 URL。
 *
 * @throws {UploadAborted} 用户取消 —— 调用方按「取消」收口，不落失败态
 */
export async function uploadVideoChunked(opts: ChunkUploadOptions): Promise<ChunkUploadResult> {
  const { name, file, signal } = opts
  const total = file.size
  const chunkSize = opts.chunkSize || CHUNK_SIZE

  // 跨刷新续传的钥匙：同名同大小同修改时间的文件认作同一个
  const fp = opts.persistent === false ? '' : fileFingerprint(name, file)
  // 显式传入的 uploadId 优先；否则查 localStorage 里上次没传完的会话
  const resumeId = opts.uploadId || readStoredUploadId(fp)

  assertNotAborted(signal)

  // 1) 开会话（带 uploadId 则尝试续传）
  const init = await post<InitResp>('/admin/upload/video/init', {
    name,
    totalBytes: total,
    uploadId: resumeId,
  })
  assertNotAborted(signal)

  // 立刻把会话号落盘：中途刷新/断电，下次还能认回来
  // （服务端会话已过期时 init 会新建，这里存的是**新**号，旧号自然作废）
  if (fp) {
    storeUpload(fp, { uploadId: init.uploadId, updatedAt: Date.now(), name, totalBytes: total })
  }

  const received = new Set<number>((init.received || []).map(Number))
  const totalChunks = init.chunkCount

  // 2) 逐片补传：跳过已收到的
  for (let i = 0; i < totalChunks; i += 1) {
    assertNotAborted(signal)
    if (received.has(i)) {
      // 已传过的片也要把进度算进去，别让进度条从中间跳
      const loaded = Math.min((i + 1) * init.chunkSize, total)
      opts.onProgress?.(Math.round((loaded / total) * 100), loaded, total)
      continue
    }
    const start = i * init.chunkSize
    const end = Math.min(start + init.chunkSize, total)
    const chunk = file.slice(start, end)

    const resp = await putPartWithRetry(init.uploadId, i, chunk, signal)
    received.clear()
    ;(resp.received || []).forEach((n) => received.add(Number(n)))

    // 每片成功都刷活跃时间：长上传中途不会被 24h 清扫逻辑误删
    if (fp) {
      storeUpload(fp, { uploadId: init.uploadId, updatedAt: Date.now(), name, totalBytes: total })
    }

    const loaded = Math.min(end, total)
    opts.onProgress?.(Math.round((loaded / total) * 100), loaded, total)
  }

  assertNotAborted(signal)

  // 3) 合并成品
  const done = await post<{ url: string; bytes: number }>('/admin/upload/video/complete', {
    uploadId: init.uploadId,
    name,
  })
  // 成功：清掉指纹记录，别让下次选文件误续到一个已完成的会话
  if (fp) clearStoredUpload(fp)

  return { url: done.url, bytes: done.bytes, uploadId: init.uploadId }
}

/**
 * 主动作废会话（取消上传时调用）。
 * 尽力而为：网络失败就算了，服务端 sweepExpired 会兜底清垃圾。
 * 会同时清掉 localStorage 里的指纹记录 —— 否则下次重选会去续一个已经放弃的会话。
 */
export async function abortChunkUpload(uploadId: string, fingerprint?: string): Promise<void> {
  if (fingerprint) clearStoredUpload(fingerprint)
  if (!uploadId) return
  try {
    await post('/admin/upload/video/abort', { uploadId }, true)
  } catch {
    /* 忽略：取消是尽力而为，服务端还有过期清扫 */
  }
}
