/**
 * @layer 工程校验脚本
 * 遍历 `src/`、`scripts/` 与 `sidecars/` 全量 `.js` / `.mjs` / `.cjs` 文件执行 `node --check` 静态语法检查。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// 移植说明：原工程还有 `sidecars/`（独立 Sidecar 进程入口），移植成 DSH 插件后
// 整个 sidecar 架构由插件 Host 取代，该目录不再存在。这里保留名字但跳过缺失目录，
// 免得校验脚本因为一个「本来就没了」的目录而整体失败。
const TARGET_DIRS = ['src', 'scripts', 'sidecars'];
const EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);

function collectFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, out);
    } else if (EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

const files = TARGET_DIRS.flatMap((d) => collectFiles(path.join(ROOT, d))).sort();
for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

console.log(`[dsh-island] Syntax check passed (${files.length} files).`);
