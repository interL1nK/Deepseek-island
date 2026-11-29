/**
 * @layer 插件同步发布脚本
 *
 * 把插件的清单、MCP 配置、Hooks、全部 Skills 与核心交接文档同步到
 * `~/.dsh/config/plugins/dsh-island`。
 *
 * 移植说明（与原工程的差异，均已在下文逐条对应）：
 *   1. 原工程同步 `sidecars/island/{sidecar,entry}` 与 `plugin.json`——这三样在
 *      移植成 DSH 插件后**已不存在**（常驻宿主由 DSH 自己承担，sidecar 架构整个去掉）。
 *      `plugin.json` 在 `src/` 下也从未存在过，属于原工程清单里的历史残留。
 *      硬拷它们会让脚本必然抛 ENOENT，所以从清单里去掉。
 *   2. 原工程目标目录是 `~/.deepseek/config/plugins/dsh-island`，但 DSH 实际读
 *      `~/.dsh`。这里改用 `DSH_HOME || ~/.dsh`，与 `plugin/host/paths.mjs` 的
 *      `dshHome()` 保持一致。
 *   3. 缺失的源文件现在给出明确警告并继续，而不是整个脚本崩掉——
 *      同步脚本是运维工具，个别文件缺失不该阻断其余文件。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..');

/** 与 Host 的 `dshHome()` 同源：优先 `DSH_HOME`，否则 `~/.dsh`。 */
function dshHome() {
  const fromEnv = process.env.DSH_HOME;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  return path.join(os.homedir(), '.dsh');
}

const DEST_ROOT = path.join(dshHome(), 'config', 'plugins', 'dsh-island');

const FILES_TO_COPY = [
  'mcp_config.json',
  'hooks.json',
  'README.md',
  path.join('docs', 'ARCHITECTURE.md'),
  path.join('docs', 'FEATURE-MAP.md'),
  path.join('docs', '跨Agent移植与深度交接报告.md'),
  path.join('assets', 'logo.svg'),
  path.join('skills', 'dsh-island', 'SKILL.md'),
  path.join('skills', 'island-chat', 'SKILL.md'),
  path.join('skills', 'island-screen-sense', 'SKILL.md'),
  path.join('skills', 'island-planner', 'SKILL.md'),
  path.join('skills', 'island-takeover', 'SKILL.md'),
];

fs.mkdirSync(DEST_ROOT, { recursive: true });

const missing = [];
let copied = 0;

for (const rel of FILES_TO_COPY) {
  const src = path.join(SRC_ROOT, rel);
  if (!fs.existsSync(src)) {
    missing.push(rel);
    continue;
  }
  const dest = path.join(DEST_ROOT, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  copied += 1;
}

console.log(`Synced ${copied}/${FILES_TO_COPY.length} files to: ${DEST_ROOT}`);
if (missing.length > 0) {
  // 缺失只警告不中断：这些是文档/资产，缺了不影响插件本体加载。
  console.warn(`警告：以下源文件不存在，已跳过：\n${missing.map((m) => `  - ${m}`).join('\n')}`);
  process.exitCode = 0;
}
