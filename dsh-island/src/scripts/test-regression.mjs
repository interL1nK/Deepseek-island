/**
 * 本地可复跑的隔离 Electron 关键交互回归测试入口 (`npm.cmd run test:regression`)。
 * 创建临时 USERPROFILE / userData 隔离目录运行真实渲染窗与 IPC，验证完成后自动清理。
 *
 * ⚠️ 当前状态：**未实现**。
 *
 * 这个脚本（以及 `scripts/` 整个目录）是移植期新增的，原工程 `src/scripts/` 并不存在，
 * 所以它要驱动的 `regression/electron-runner.mjs` 从来没有被写出来。
 * 早期版本会直接 `spawn(electron, [不存在的路径])`，必然以非零码失败——
 * 那会让人误以为「回归测试跑了但没过」，属于有害的假信号。
 *
 * 现在改为诚实报错：明确告诉你这个入口还没实现，并指向真正可用的测试。
 * 想要这个回归套件时，先写 `scripts/regression/electron-runner.mjs`，再删掉这个早退。
 *
 * 目前可用的测试：
 *   - `node C:\DeepSeek island\scratch\test-final-audit.mjs`（22 个测试套件）
 *   - `node scripts/check-all.mjs`（全量语法检查）
 *   - `node scripts/bench-performance.mjs`（性能基准）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const runnerPath = path.join(__dirname, 'regression', 'electron-runner.mjs');

if (!fs.existsSync(runnerPath)) {
  console.error('[dsh-island] test:regression 尚未实现：缺少 ' + runnerPath);
  console.error('  请先编写该 runner，或改用上面注释里列出的可用测试。');
  process.exit(1);
}

// ---- 以下为 runner 存在时的正常执行路径 ----
const { spawn } = await import('node:child_process');
const { mkdir, mkdtemp, rm } = await import('node:fs/promises');
const os = await import('node:os');
const { createRequire } = await import('node:module');

const require = createRequire(import.meta.url);
const electronBinary = require('electron');

const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'dsh-island-regression-'));
const tempHome = path.join(tempRoot, 'home');
const userDataDir = path.join(tempRoot, 'userData');
const fixturesDir = path.join(tempRoot, 'fixtures');

await Promise.all([
  mkdir(tempHome, { recursive: true }),
  mkdir(userDataDir, { recursive: true }),
  mkdir(fixturesDir, { recursive: true }),
]);

let exitCode = 1;
try {
  exitCode = await new Promise((resolve, reject) => {
    const child = spawn(electronBinary, [runnerPath], {
      cwd: path.resolve(__dirname, '..'),
      stdio: 'inherit',
      env: {
        ...process.env,
        USERPROFILE: tempHome,
        HOME: tempHome,
        DSH_ISLAND_REGRESSION_DIR: tempRoot,
        DSH_ISLAND_ALLOW_STANDALONE: '1',
      },
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (signal) resolve(1);
      else resolve(code ?? 1);
    });
  });
} finally {
  await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}

process.exit(exitCode);
