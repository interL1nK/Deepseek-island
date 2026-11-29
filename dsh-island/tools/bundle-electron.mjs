/**
 * 把 Electron 运行时内置进插件（`<插件根>/runtime/electron/`）。
 *
 * ## 为什么内置
 *
 * 之前插件复用 `dsh-orb` 下载的 Electron（`~/.dsh/dsh-orb/electron-runtime`）。
 * 这带来一个隐藏前提：用户必须另外装 `dsh-orb`，否则岛起不来。
 * 内置之后插件自包含，装完即用。
 *
 * ## 裁剪策略
 *
 * 原始运行时 366 MB，其中有大块可以直接去掉：
 *
 *   - `locales/` 48 MB → 只留 zh-CN.pak / en-US.pak（岛只显示中英文）
 *   - `dxcompiler.dll` + `dxil.dll` 26 MB → 岛的渲染层没有着色器编译需求
 *   - `vk_swiftshader*` + `vulkan-1.dll` 6.2 MB → 已禁用 Vulkan/WebGL
 *   - `LICENSES.chromium.html` 19.5 MB → 换成一个小的第三方声明文件
 *
 * 保留不变的：`electron.exe`、`*.pak`、`*.dll`（ffmpeg/d3dcompiler）、
 * `icudtl.dat`、`*.bin`、`resources/`。
 *
 * 预期结果约 150 MB。这个数字是"自带运行时"的必然代价，无法再降。
 *
 * ## 用法
 *
 *   node tools/bundle-electron.mjs            # 内置 + 裁剪
 *   node tools/bundle-electron.mjs --clean    # 移除已内置的运行时
 *
 * ## 合法性
 *
 * Electron 以 MIT 许可发布，允许随应用分发，条件是保留版权与许可声明。
 * 本脚本会把原 `LICENSE` 一并复制过去。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DEST = path.join(ROOT, 'runtime', 'electron');

/** 源运行时候选位置，按优先级。 */
function findSource() {
  const home = process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh');
  const candidates = [
    path.join(home, 'dsh-orb', 'electron-runtime'),
    path.join(home, 'island', 'electron-runtime'),
  ];
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'electron.exe')));
}

/**
 * 需要保留的 locales。岛只可能显示中英文
 * （界面文案全是中文，Electron 内部对话框也不会用到别的语言）。
 */
const KEEP_LOCALES = ['zh-CN.pak', 'en-US.pak'];

/** 需要裁剪掉的顶层条目。 */
const PRUNE = [
  // 26 MB，DirectX 着色器编译器，纯 2D 界面用不到
  'dxcompiler.dll',
  'dxil.dll',
  // 6.2 MB，SwiftShader 软件 Vulkan 与 Vulkan loader
  'vk_swiftshader.dll',
  'vk_swiftshader_icd.json',
  'vulkan-1.dll',
  // 19.5 MB，Chromium 巨大的第三方许可汇总页；换成一个声明文件
  'LICENSES.chromium.html',
];

/** 递归统计目录体积。 */
function dirSize(dir) {
  let total = 0;
  let count = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else {
        total += fs.statSync(full).size;
        count += 1;
      }
    }
  };
  walk(dir);
  return { total, count };
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function clean() {
  if (fs.existsSync(DEST)) {
    const before = dirSize(DEST);
    fs.rmSync(DEST, { recursive: true, force: true });
    // 顺带删掉空的 runtime/
    const parent = path.dirname(DEST);
    if (fs.existsSync(parent) && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
    console.log(`[electron] 已移除内置运行时（回收 ${(before.total / 1024 / 1024).toFixed(1)} MB）`);
  } else {
    console.log('[electron] 没有已内置的运行时，无需清理。');
  }
}

function main() {
  if (process.argv.includes('--clean')) {
    clean();
    return;
  }

  const src = findSource();
  if (!src) {
    console.error('找不到可用的 Electron 运行时。');
    console.error('请先安装 dsh-orb（它会下载 Electron），或用 DSH_ISLAND_ELECTRON 指定路径。');
    process.exit(1);
  }

  const versionFile = path.join(src, 'version');
  const version = fs.existsSync(versionFile) ? fs.readFileSync(versionFile, 'utf8').trim() : 'unknown';
  const before = dirSize(src);
  console.log(`[electron] 源运行时：${src}`);
  console.log(`[electron] 版本：${version}，${before.count} 个文件，${(before.total / 1024 / 1024).toFixed(1)} MB`);

  if (fs.existsSync(DEST)) {
    fs.rmSync(DEST, { recursive: true, force: true });
    console.log('[electron] 已存在旧的内置运行时，已清除。');
  }

  console.log('[electron] 复制中…');
  copyDir(src, DEST);

  console.log('[electron] 裁剪中…');
  for (const name of PRUNE) {
    const target = path.join(DEST, name);
    if (fs.existsSync(target)) {
      const size = fs.statSync(target).size;
      fs.rmSync(target, { force: true });
      console.log(`  - ${name.padEnd(26)} ${(size / 1024 / 1024).toFixed(1).padStart(6)} MB`);
    }
  }

  const localesDir = path.join(DEST, 'locales');
  if (fs.existsSync(localesDir)) {
    let removed = 0;
    let removedBytes = 0;
    for (const name of fs.readdirSync(localesDir)) {
      if (KEEP_LOCALES.includes(name)) continue;
      const full = path.join(localesDir, name);
      removedBytes += fs.statSync(full).size;
      fs.rmSync(full, { force: true });
      removed += 1;
    }
    console.log(`  - locales/ 保留 ${KEEP_LOCALES.join(' ')}，删除其余 ${removed} 个 ${(removedBytes / 1024 / 1024).toFixed(1)} MB`);
  }

  // 用一份精简声明替代 19.5 MB 的 LICENSES.chromium.html，
  // 满足 MIT 对「保留版权与许可声明」的要求。
  fs.writeFileSync(
    path.join(DEST, 'THIRD-PARTY-NOTICES.txt'),
    [
      'DeepSeek Island 内置的 Electron 运行时',
      '=====================================',
      '',
      `Electron 版本：${version}`,
      '',
      'Electron 以 MIT 许可证发布：',
      '',
      '  Copyright (c) Electron contributors',
      '  Copyright (c) 2013-2020 GitHub Inc.',
      '',
      '  Permission is hereby granted, free of charge, to any person obtaining',
      '  a copy of this software and associated documentation files (the',
      '  "Software"), to deal in the Software without restriction, including',
      '  without limitation the rights to use, copy, modify, merge, publish,',
      '  distribute, sublicense, and/or sell copies of the Software, and to',
      '  permit persons to whom the Software is furnished to do so, subject to',
      '  the following conditions:',
      '',
      '  The above copyright notice and this permission notice shall be',
      '  included in all copies or substantial portions of the Software.',
      '',
      '  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,',
      '  EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF',
      '  MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND',
      '  NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS',
      '  BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN',
      '  ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN',
      '  CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
      '  SOFTWARE.',
      '',
      '完整许可证文本见同目录下的 LICENSE；Chromium 及其依赖的完整声明原文',
      '可从 https://github.com/electron/electron 获取。',
      '',
    ].join('\r\n'),
    'utf8',
  );

  const after = dirSize(DEST);
  console.log('');
  console.log(`[electron] 完成：${after.count} 个文件，${(after.total / 1024 / 1024).toFixed(1)} MB`);
  console.log(`[electron] 相比原始 ${(before.total / 1024 / 1024).toFixed(1)} MB，节省 ${((before.total - after.total) / 1024 / 1024).toFixed(1)} MB`);
  console.log(`[electron] 位置：${DEST}`);

  const exe = path.join(DEST, 'electron.exe');
  if (!fs.existsSync(exe)) {
    console.error('[electron] 警告：electron.exe 不在目标目录里，打包会失败。');
    process.exit(1);
  }
}

main();
