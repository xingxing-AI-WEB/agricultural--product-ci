/**
 * 上传临时文件清理（P3 修复，2026-11-26）
 *
 * streamUpload / streamMultipart 的失败路径会清理临时文件，但有边界情况：
 *   - 进程崩溃/OOM：文件留在 .incoming 目录
 *   - Windows 句柄未关时 unlink 失败
 *   - 网络断开但流处理器异常退出
 *
 * 本模块提供两个能力：
 *   1) cleanupOrphans() — 启动时清理超龄的 .incoming 文件
 *   2) startPeriodic()  — 定期清理（默认每 30 分钟）
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const MAX_AGE_MS = 30 * 60 * 1000; // 30 分钟：正常请求内的临时文件不会活这么久

function incomingDir(uploadRoot) {
  return path.join(uploadRoot, '.incoming');
}

/**
 * 清理超龄的临时文件。
 * @param {string} uploadRoot 上传根目录
 * @param {number} [maxAgeMs] 超龄阈值
 * @returns {Promise<number>} 清理的文件数
 */
async function cleanupOrphans(uploadRoot, maxAgeMs) {
  const dir = incomingDir(uploadRoot);
  const cutoff = Date.now() - (maxAgeMs || MAX_AGE_MS);
  let cleaned = 0;
  try {
    const entries = await fsp.readdir(dir);
    for (const name of entries) {
      const full = path.join(dir, name);
      try {
        const stat = await fsp.stat(full);
        if (stat.isFile() && stat.mtimeMs < cutoff) {
          await fsp.unlink(full);
          cleaned++;
        }
      } catch (e) {
        // 文件可能刚被其他请求删了，忽略
      }
    }
  } catch (e) {
    // 目录不存在：还没上传过，正常
  }
  return cleaned;
}

/**
 * 启动定期清理。返回停止函数。
 * @param {string} uploadRoot
 * @param {number} [intervalMs]
 */
function startPeriodic(uploadRoot, intervalMs) {
  const iv = setInterval(function () {
    cleanupOrphans(uploadRoot).then(function (n) {
      if (n > 0) console.log('[upload-cleanup] 清理 .incoming 孤儿文件 ' + n + ' 个');
    }).catch(function () {});
  }, intervalMs || 30 * 60 * 1000);
  iv.unref && iv.unref();
  return function () { clearInterval(iv); };
}

module.exports = { cleanupOrphans, startPeriodic, incomingDir };
