#!/usr/bin/env node
/**
 * 原工程 ↔ 移植版 文件对比工具。
 *
 * 用途：执行 AGENTS.md「铁律一 · 第三步：对比」，把「有没有自己发挥」变成
 * 可机器验证的结论，而不是靠记忆。
 *
 * 判定分三档：
 *   一致            移植版与原版逐字节相同
 *   仅品牌词         把原版做品牌替换后与移植版相同（这是唯一允许的批量差异）
 *   实质改动         替换品牌词后仍有差异 —— 需要人工确认，并应有注释说明原因
 *
 * 用法：
 *   node tools/compare-original.mjs                     # 全量体检
 *   node tools/compare-original.mjs src/host/planner-bridge.mjs
 *   node tools/compare-original.mjs --changed           # 只看有实质改动的
 *   node tools/compare-original.mjs --diff <相对路径>    # 显示具体差异行
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rewriteBrand } from './rebrand.lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUNDLE_ROOT = path.resolve(HERE, '..');
const PORT_ROOT = path.join(BUNDLE_ROOT, 'src');
const ORIGIN_ROOT = process.env.ORIGIN_PROJECT || 'C:\\Gemini island';

/** 原版路径 → 移植版路径。 */
function mapToPort(rel) {
  const normalized = rel.replace(/\\/g, '/');
  // 文件名本身也可能被品牌替换过（agy-deck.js -> harness-deck.js），
  // 所以逐段应用同样的规则再拼回去。
  const mapped = normalized
    .split('/')
    .map((seg) => rewriteBrand(seg))
    .join('/');
  if (normalized.startsWith('skills/')) return path.join(PORT_ROOT, mapped);
  if (normalized.startsWith('src/')) return path.join(PORT_ROOT, mapped);
  return path.join(PORT_ROOT, mapped);
}

/** @param {string} file */
function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * 对比单个文件。
 * @param {string} rel
 * @returns {{ rel: string, verdict: string, note?: string, originMissing?: boolean, portMissing?: boolean }}
 */
export function compareOne(rel) {
  const origin = readOrNull(path.join(ORIGIN_ROOT, rel));
  const port = readOrNull(mapToPort(rel));

  if (origin === null && port === null) return { rel, verdict: '两边都没有' };
  if (origin === null) return { rel, verdict: '原工程没有', originMissing: true };
  if (port === null) return { rel, verdict: '移植版缺失', portMissing: true };

  if (origin === port) return { rel, verdict: '一致' };
  if (rewriteBrand(origin) === port) return { rel, verdict: '仅品牌词' };
  return { rel, verdict: '实质改动' };
}

/** 收集原工程里所有可对比的源文件。 */
function collectOriginFiles() {
  const out = [];
  const walk = (dir, prefix) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'captures' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      const rel = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (!/\.(mjs|cjs|js|html|css|json|md|svg|yml|yaml)$/i.test(entry.name)) continue;
      out.push(rel);
    }
  };
  walk(path.join(ORIGIN_ROOT, 'src'), 'src');
  walk(path.join(ORIGIN_ROOT, 'skills'), 'skills');
  return out.sort();
}

/**
 * 行级差异（LCS）。
 *
 * 不能用「逐行同下标比较」：一行插入会让后面全部错位，
 * 输出成一堆无意义的噪音。这里求最长公共子序列，只报告真正的增删块。
 *
 * @param {string[]} a - 期望（原版做品牌替换后）
 * @param {string[]} b - 实际（移植版）
 * @returns {Array<{ type: 'add' | 'del', line: number, text: string }>}
 */
function lcsDiff(a, b) {
  const n = a.length;
  const m = b.length;
  // 先剪掉公共前缀/后缀，缩小矩阵
  let start = 0;
  while (start < n && start < m && a[start] === b[start]) start++;
  let endA = n;
  let endB = m;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const A = a.slice(start, endA);
  const B = b.slice(start, endB);
  const len = A.length;
  const lenB = B.length;

  // dp[i][j] = A[i..] 与 B[j..] 的 LCS 长度
  const dp = Array.from({ length: len + 1 }, () => new Uint32Array(lenB + 1));
  for (let i = len - 1; i >= 0; i--) {
    for (let j = lenB - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out = [];
  let i = 0;
  let j = 0;
  while (i < len && j < lenB) {
    if (A[i] === B[j]) {
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'del', line: start + i + 1, text: A[i] });
      i++;
    } else {
      out.push({ type: 'add', line: start + j + 1, text: B[j] });
      j++;
    }
  }
  while (i < len) {
    out.push({ type: 'del', line: start + i + 1, text: A[i] });
    i++;
  }
  while (j < lenB) {
    out.push({ type: 'add', line: start + j + 1, text: B[j] });
    j++;
  }
  return out;
}

/** 输出差异，合并相邻增删并限制条数。 */
function printDiff(rel) {
  const origin = readOrNull(path.join(ORIGIN_ROOT, rel));
  const port = readOrNull(mapToPort(rel));
  if (origin === null || port === null) {
    console.log('无法对比：', rel);
    return;
  }
  const expected = rewriteBrand(origin).split('\n');
  const actual = port.split('\n');
  const diff = lcsDiff(expected, actual);

  console.log(`\n=== ${rel} ===`);
  if (diff.length === 0) {
    console.log('  （品牌替换后无差异）');
    return;
  }

  const LIMIT = 40;
  let added = 0;
  let removed = 0;
  for (const d of diff) {
    if (d.type === 'add') added++;
    else removed++;
  }
  console.log(`  净变化: +${added} 行 / -${removed} 行`);

  const shown = diff.slice(0, LIMIT);
  for (const d of shown) {
    const sign = d.type === 'add' ? '+' : '-';
    const text = String(d.text).trim();
    if (!text) continue;
    console.log(`  ${sign} L${d.line}  ${text.slice(0, 150)}`);
  }
  if (diff.length > LIMIT) console.log(`  …（还有 ${diff.length - LIMIT} 处）`);
}

const args = process.argv.slice(2);
const showDiff = args.includes('--diff');
const onlyChanged = args.includes('--changed');
const target = args.find((a) => !a.startsWith('--'));

if (!fs.existsSync(ORIGIN_ROOT)) {
  console.error(`找不到原工程：${ORIGIN_ROOT}`);
  console.error('可用环境变量 ORIGIN_PROJECT 指定。');
  process.exit(2);
}

if (target) {
  const rel = target.replace(/\\/g, '/').replace(/^\.\//, '');
  const result = compareOne(rel);
  console.log(`${result.verdict.padEnd(8)} ${rel}`);
  if (showDiff && result.verdict === '实质改动') printDiff(rel);
  process.exit(result.verdict === '实质改动' || result.portMissing ? 1 : 0);
}

const files = collectOriginFiles();
const rows = files.map(compareOne);
const groups = { 一致: [], 仅品牌词: [], 实质改动: [], 移植版缺失: [], 原工程没有: [] };
for (const row of rows) (groups[row.verdict] ??= []).push(row.rel);

console.log(`原工程：${ORIGIN_ROOT}`);
console.log(`移植版：${PORT_ROOT}`);
console.log(`共 ${rows.length} 个可对比文件\n`);
for (const key of ['一致', '仅品牌词', '实质改动', '移植版缺失']) {
  console.log(`${key.padEnd(6)} ${String(groups[key]?.length ?? 0).padStart(4)}`);
}

if (groups['实质改动'].length > 0) {
  console.log('\n--- 实质改动（每一处都该有注释说明为什么必须偏离原版）---');
  for (const rel of groups['实质改动']) console.log(`  ${rel}`);
}

if (groups['移植版缺失'].length > 0) {
  console.log('\n--- 移植版缺失 ---');
  for (const rel of groups['移植版缺失']) console.log(`  ${rel}`);
}

if (onlyChanged) process.exit(0);
process.exit(groups['实质改动'].length > 0 ? 1 : 0);
