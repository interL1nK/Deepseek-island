/**
 * Deepseek Island 拖拽文件临时暂存桥（Staged Drop Buffer）。
 * 由于 Sidecar 默认仅对项目 `captures/` 目录预授权 `read_file` 权限，
 * 将桌面等任意来源拖入的本地文件安全复制进 `captures/drop-*` 后再交由 Harness 读取分析，
 * 并自动修剪历史临时副本，防止缓存目录膨胀。
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CAPTURES_DIR } from './constants.mjs';
import { classifyFileCategory } from './shelf-store.mjs';

export const MAX_DROP_READ_BYTES = 25 * 1024 * 1024;
export const MAX_DROP_FILES = 6;
export const MAX_RETAINED_DROPS = 12;
const stagingByDirectory = new Map();

/**
 * 将文件名主干清洗为 ASCII 安全标识，避免编码或特殊字符影响工具参数解析。
 * @param {string} name
 */
function sanitizeStem(name) {
  const stem = String(name || '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return stem || 'file';
}

function parseDropTimestamp(filename) {
  const m = /^drop-(\d+)-/i.exec(String(filename || ''));
  return m ? Number(m[1]) : 0;
}

/**
 * 清理过旧的 `drop-*` 临时文件，绝不触碰 `screen-*.jpg` 识屏缓存。
 * 优先按 `drop-<ts>-` 文件名时间戳倒序保留最新副本，避免复制历史文件保留原 mtime 被误删。
 * @param {string} [capturesDir]
 * @param {number} [maxKeep]
 */
export async function pruneOldStagedDrops(capturesDir = CAPTURES_DIR, maxKeep = MAX_RETAINED_DROPS) {
  try {
    const names = (await fs.readdir(capturesDir)).filter((name) => /^drop-\d+-/i.test(name));
    if (names.length <= Math.max(0, maxKeep)) return;
    const entries = await Promise.all(names.map(async (name) => {
      try {
        const full = path.join(capturesDir, name);
        return {
          full,
          dropTs: parseDropTimestamp(name),
          mtime: (await fs.stat(full)).mtimeMs,
        };
      } catch {
        return null;
      }
    }));
    const staleEntries = entries.filter(Boolean)
      .sort((a, b) => b.dropTs - a.dropTs || b.mtime - a.mtime);

    await Promise.allSettled(staleEntries.slice(Math.max(0, maxKeep)).map(({ full }) => fs.unlink(full)));
  } catch {
    // 目录尚未创建或瞬时竞争时静默忽略
  }
}

/**
 * 将用户拖拽的一组本地路径暂存到可被 Harness `read_file` 读取的安全目录。
 * 文件夹与超大文件（> 25 MB）不复制实体内容，改为提取目录清单与元信息供模型直接推理。
 *
 * @param {string[]} rawPaths
 * @param {{ capturesDir?: string, maxBytes?: number, maxFiles?: number, maxRetained?: number }} [opts]
 */
export function stageFilesForAnalysis(rawPaths, opts = {}) {
  const capturesDir = path.resolve(opts.capturesDir || CAPTURES_DIR);
  const queueKey = process.platform === 'win32' ? capturesDir.toLowerCase() : capturesDir;
  const previous = stagingByDirectory.get(queueKey);
  const run = () => stageBatch(rawPaths, opts, capturesDir);
  // 同一目录的批次按请求顺序执行，清理时不会碰到另一批尚未写完的副本。
  const batch = previous ? previous.then(run, run) : run();
  stagingByDirectory.set(queueKey, batch);
  const release = () => {
    if (stagingByDirectory.get(queueKey) === batch) stagingByDirectory.delete(queueKey);
  };
  batch.then(release, release);
  return batch;
}

async function stageBatch(rawPaths, opts, capturesDir) {
  const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : MAX_DROP_READ_BYTES;
  const maxFiles = Number.isFinite(opts.maxFiles) ? opts.maxFiles : MAX_DROP_FILES;
  const maxRetained = Number.isFinite(opts.maxRetained) ? opts.maxRetained : MAX_RETAINED_DROPS;

  if (!Array.isArray(rawPaths) || rawPaths.length === 0) return [];

  const uniquePaths = [];
  const seen = new Set();
  for (const raw of rawPaths) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const resolved = path.resolve(clean);
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniquePaths.push(resolved);
    if (uniquePaths.length >= maxFiles) break;
  }

  if (uniquePaths.length === 0) return [];
  await fs.mkdir(capturesDir, { recursive: true });

  const batchId = `${Date.now()}-${randomUUID()}`;
  const staged = [];

  for (let idx = 0; idx < uniquePaths.length; idx++) {
    const originalPath = uniquePaths[idx];
    let stat;
    try {
      stat = await fs.stat(originalPath);
    } catch {
      continue;
    }

    const name = path.basename(originalPath) || originalPath;

    if (stat.isDirectory()) {
      let entries = [];
      let entryCount = 0;
      try {
        const dirents = await fs.readdir(originalPath, { withFileTypes: true });
        entryCount = dirents.length;
        entries = dirents
          .slice(0, 40)
          .map((d) => (d.isDirectory() ? `${d.name}/` : d.name));
      } catch {
        entries = [];
        entryCount = 0;
      }

      staged.push({
        originalPath,
        stagedPath: '',
        name,
        ext: '',
        size: 0,
        category: 'folder',
        isDirectory: true,
        oversized: false,
        entryCount,
        entries,
      });
      continue;
    }

    const rawExt = path.extname(originalPath);
    const ext = rawExt.toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 12);
    const category = classifyFileCategory(rawExt, false);

    if (stat.size > maxBytes) {
      staged.push({
        originalPath,
        stagedPath: '',
        name,
        ext,
        size: stat.size,
        category,
        isDirectory: false,
        oversized: true,
      });
      continue;
    }

    const stem = sanitizeStem(path.basename(originalPath, rawExt));
    const stagedName = `drop-${batchId}-${idx + 1}-${stem}${ext}`;
    const stagedPath = path.join(capturesDir, stagedName);

    try {
      await fs.copyFile(originalPath, stagedPath);
      const now = new Date();
      try {
        await fs.utimes(stagedPath, now, now);
      } catch {
        // 忽略时间戳更新失败
      }
      staged.push({
        originalPath,
        stagedPath,
        name,
        ext,
        size: stat.size,
        category,
        isDirectory: false,
        oversized: false,
      });
    } catch {
      // 跳过无权限或锁定的文件
    }
  }

  await pruneOldStagedDrops(capturesDir, maxRetained);
  return staged;
}
