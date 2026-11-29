/**
 * @layer 性能基准测试脚本
 * 测试单文件与 6 文件（共 144 MiB）经 `stageFilesForAnalysis` 异步暂存时的耗时中位数与事件循环最大阻塞间隔。
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { stageFilesForAnalysis } from '../src/shared/drop-stage.mjs';

const runs = 9;
const fileSize = 24 * 1024 * 1024;
const tempRoot = path.resolve(tmpdir());
const workspace = await mkdtemp(path.join(tempRoot, 'dsh-island-perf-'));

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(2));
}

async function measure(files, capturesDir) {
  let lastTick = performance.now();
  let maxEventLoopGapMs = 0;
  const heartbeat = setInterval(() => {
    const now = performance.now();
    maxEventLoopGapMs = Math.max(maxEventLoopGapMs, now - lastTick);
    lastTick = now;
  }, 1);
  try {
    await delay(20);
    maxEventLoopGapMs = 0;
    const start = performance.now();
    lastTick = start;
    const staged = await stageFilesForAnalysis(files, { capturesDir });
    const elapsedMs = performance.now() - start;
    await delay(20);
    clearInterval(heartbeat);
    assert.deepEqual(staged.map(file => file.originalPath), files);
    for (const file of staged) {
      assert.equal((await stat(file.stagedPath)).size, fileSize);
    }
    return { elapsedMs, maxEventLoopGapMs };
  } finally {
    clearInterval(heartbeat);
  }
}

try {
  const files = [];
  for (let index = 0; index < 6; index++) {
    const filename = path.join(workspace, `attachment-${index}.bin`);
    await writeFile(filename, randomBytes(fileSize));
    files.push(filename);
  }
  const cases = [files.slice(0, 1), files];
  const capturesDir = path.join(workspace, 'captures');
  for (const group of cases) {
    await measure(group, capturesDir);
    const samples = [];
    for (let index = 0; index < runs; index++) {
      samples.push(await measure(group, capturesDir));
    }
    console.log(JSON.stringify({
      files: group.length,
      totalMiB: fileSize * group.length / (1024 * 1024),
      samples: runs,
      medianElapsedMs: median(samples.map(sample => sample.elapsedMs)),
      medianMaxEventLoopGapMs: median(samples.map(sample => sample.maxEventLoopGapMs)),
    }));
  }
} finally {
  if (path.dirname(workspace) === tempRoot && path.basename(workspace).startsWith('dsh-island-perf-')) {
    await rm(workspace, { recursive: true, force: true });
  }
}
