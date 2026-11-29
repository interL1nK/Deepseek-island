/**
 * @layer 发布打包（Inno Setup）
 *
 * 把 `dsh-island` 打包成 Windows 安装程序 `DSH-Island-Setup-v<version>.exe`。
 *
 * 安装程序会做的事：
 *   1. 检测 DeepSeek Harness 是否已安装（读注册表卸载项）——没装就明确提示并中止安装；
 *   2. 检测两个**必要插件**是否已装（`agent-desktop` / `dsh-vision-router`）——
 *      缺哪个就在向导里列出来，让用户自己装去（本插件不代装、也不捆绑）；
 *   3. 把插件本体释放到 `%LOCALAPPDATA%\Programs\DeepSeek Harness Island\app`；
 *   4. 在 DSH 的 `desktop` profile 里登记为 bundle 依赖（`link:` 到上面那个目录）；
 *   5. 写入卸载信息，`uninstall` 时把登记与文件一并撤掉（默认保留用户数据）。
 *
 * 用法：node tools/package-installer.mjs [--skip-build]
 *
 * 说明：本脚本只负责「准备文件 + 调 ISCC 编译」。真正的安装逻辑写在
 * `installer/dsh-island.iss` 里（Inno Pascal 脚本），因为依赖检测、向导页、
 * 注册表/`package.json` 改写都必须在安装期、以用户权限执行。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
/** 插件包根目录（`dsh-island/`）。 */
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const STAGE = path.join(DIST, 'stage');
const INSTALLER_DIR = path.join(ROOT, 'installer');

/**
 * 参与打包的条目。
 *
 * 注意：`skills` 不在包根，而在 `src/skills`（`plugin/host/paths.mjs` 的
 * `SKILLS_DIR = BUNDLE_ROOT/src/skills`）——原 `package.json` 的 `files` 里
 * 单列了一个 `skills`，那是个失效条目（包根根本没有这个目录），这里以实际结构为准。
 *
 * `runtime/` 是内置的 Electron（~267 MB），由 `tools/bundle-electron.mjs` 生成。
 * 带上它之后发布包不再依赖 `dsh-orb`，装完即用。
 */
const PACKAGE_ENTRIES = [
  'plugin',
  'src',
  'docs',
  'locale',
  'icon.svg',
  'cordis.patch.yml',
  'runtime',
  'package.json',
];

/** ISCC 的常见安装位置。 */
const ISCC_CANDIDATES = [
  path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
  path.join(process.env['ProgramFiles(x86)'] ?? '', 'Inno Setup 6', 'ISCC.exe'),
  path.join(process.env.ProgramFiles ?? '', 'Inno Setup 6', 'ISCC.exe'),
];

function findIscc() {
  for (const candidate of ISCC_CANDIDATES) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

function copyRecursive(src, dest, shouldSkip = () => false) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (shouldSkip(entry.name, path.join(src, entry.name))) continue;
      copyRecursive(path.join(src, entry.name), path.join(dest, entry.name), shouldSkip);
    }
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

/**
 * 准备待打包的目录树。
 *
 * 有意排除：`dist`、`node_modules`、`backups`、`tools`、`installer`（源码里这些
 * 要么是产物，要么是开发工具，不该进安装包）。
 */
function prepareStage(version) {
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.mkdirSync(STAGE, { recursive: true });

  for (const entry of PACKAGE_ENTRIES) {
    const src = path.join(ROOT, entry);
    if (!fs.existsSync(src)) {
      throw new Error(`缺少打包条目：${entry}`);
    }
    copyRecursive(src, path.join(STAGE, entry), (name) => name === '.DS_Store' || name === 'Thumbs.db');
  }

  // `files` 里的 `locale/*.json` 只需要 json，目录里若混进别的就剔掉
  const localeDir = path.join(STAGE, 'locale');
  if (fs.existsSync(localeDir)) {
    for (const name of fs.readdirSync(localeDir)) {
      if (!name.endsWith('.json')) fs.rmSync(path.join(localeDir, name), { recursive: true, force: true });
    }
  }

  return STAGE;
}

/**
 * 统计产物规模，写进构建日志，便于发现「不小心把 node_modules 打进去了」。
 */
function summarizeStage(stage) {
  let files = 0;
  let bytes = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        files += 1;
        bytes += fs.statSync(full).size;
      }
    }
  };
  walk(stage);
  return { files, bytes };
}

/**
 * 生成 `stage/release-info.json`，供安装程序读取版本号与依赖清单，
 * 避免把版本号在多处硬编码（改 package.json 就够了）。
 */
function writeReleaseInfo(stage, version) {
  const info = {
    name: 'dsh-island',
    displayName: 'DeepSeek Island',
    version,
    builtAt: new Date().toISOString(),
    // 安装期要检测的必要插件。id 用于在 DSH profile 里查找，label 用于向导显示。
    requiredPlugins: [
      {
        id: 'dsh-vision-router',
        label: 'dsh-vision-router（识屏 / 看图能力）',
        hint: 'DSH 里搜 dsh-vision-router 安装即可',
      },
      {
        id: 'agent-desktop',
        label: 'agent-desktop（电脑接管 / 桌面工具）',
        hint: 'npm i -g agent-desktop，或在 DSH 插件市场里装',
      },
    ],
  };
  fs.writeFileSync(path.join(stage, 'release-info.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');
  return info;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toLowerCase();
}

// 打包完整性自检。
//
// 踩过的坑（历史记录，都实际发生过）：
//   1. cordis.patch.yml 漏打 -> DSH 报 cannot resolve profile bundle，目录列表看不出来
//   2. src/skills/*/SKILL.md 被排除规则误删 -> 装成功但技能全失效
//   3. 内置 Electron 缺文件 -> 岛起不来，报错发生在很深层
//
// 所以这些文件必须显式断言存在，缺一个就不出包。
const REQUIRED_STAGE_FILES = [
  'package.json',
  'cordis.patch.yml',
  'icon.svg',
  'plugin/index.js',
  'plugin/host/island-host.mjs',
  'plugin/host/paths.mjs',
  'plugin/host/helper.mjs',
  'src/src/electron/main.mjs',
  'src/src/electron/preload/island.cjs',
  'src/src/electron/renderer/island/index.html',
  'src/skills/island-chat/SKILL.md',
  'src/skills/dsh-island/SKILL.md',
  // 内置 Electron：缺任何一个都会导致岛起不来
  'runtime/electron/electron.exe',
  'runtime/electron/resources.pak',
  'runtime/electron/icudtl.dat',
  'runtime/electron/v8_context_snapshot.bin',
  'runtime/electron/LICENSE',
];

function assertStageComplete(stage) {
  const missing = REQUIRED_STAGE_FILES.filter(function (rel) {
    return !fs.existsSync(path.join(stage, rel));
  });
  if (missing.length === 0) return;

  const lines = [];
  for (const m of missing) lines.push('  - ' + m);
  const detail = lines.join(String.fromCharCode(10));
  console.error('打包不完整，缺少 ' + missing.length + ' 个必需文件：');
  console.error(detail);
  console.error('（内置 Electron 请先运行 node tools/bundle-electron.mjs）');
  process.exit(1);
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = String(pkg.version ?? '0.0.0').trim();

  const iscc = findIscc();
  if (!iscc) {
    console.error('找不到 Inno Setup 的 ISCC.exe。');
    console.error('请先安装：winget install --id JRSoftware.InnoSetup');
    process.exit(1);
  }

  fs.mkdirSync(DIST, { recursive: true });
  console.log(`[dsh-island] 准备打包目录… (version=${version})`);
  const stage = prepareStage(version);
  assertStageComplete(stage);
  const info = writeReleaseInfo(stage, version);
  const { files, bytes } = summarizeStage(stage);
  console.log(`[dsh-island] 打包目录就绪：${files} 个文件，${(bytes / 1024 / 1024).toFixed(2)} MB`);

  const issPath = path.join(INSTALLER_DIR, 'dsh-island.iss');
  if (!fs.existsSync(issPath)) {
    console.error(`找不到 Inno Setup 脚本：${issPath}`);
    process.exit(1);
  }

  const outBase = `DSH-Island-Setup-v${version}`;
  console.log(`[dsh-island] 编译安装程序…`);
  execFileSync(
    iscc,
    [
      `/DMyAppVersion=${version}`,
      `/DMyStageDir=${stage}`,
      `/DMyOutDir=${DIST}`,
      `/DMyOutBaseName=${outBase}`,
      issPath,
    ],
    { stdio: 'inherit' },
  );

  const compiledExe = path.join(DIST, `${outBase}.exe`);
  if (!fs.existsSync(compiledExe)) {
    console.error(`编译完成但没找到产物：${compiledExe}`);
    process.exit(1);
  }

  // ---------------------------------------------------------------------
  // 组装发布目录
  //
  // 用户拿到的是一个 zip，解压后**直接就是一个文件夹**，点进去第一眼就是
  // 安装程序。而不是一个孤零零的 .exe 混在一堆杂项里。
  //
  //   DeepSeekIsland-v0.2.0/
  //   ├─ 安装 DeepSeek Island.exe   ← 双击这个
  //   ├─ 使用说明.txt
  //   └─ (SHA256)
  // ---------------------------------------------------------------------
  const releaseDir = path.join(DIST, `DeepSeekIsland-v${version}`);
  fs.rmSync(releaseDir, { recursive: true, force: true });
  fs.mkdirSync(releaseDir, { recursive: true });

  // 安装程序改名成中文，用户一眼就知道该点哪个
  const friendlyExeName = '安装 DeepSeek Island.exe';
  const exePath = path.join(releaseDir, friendlyExeName);
  fs.copyFileSync(compiledExe, exePath);
  fs.rmSync(compiledExe, { force: true });

  const size = fs.statSync(exePath).size;
  const sha = sha256File(exePath);
  fs.writeFileSync(path.join(releaseDir, `${friendlyExeName}.sha256`), `${sha} *${friendlyExeName}\n`, 'utf8');

  fs.writeFileSync(
    path.join(releaseDir, '使用说明.txt'),
    [
      'DeepSeek Island 安装说明',
      '========================',
      '',
      '一、安装',
      '  1. 双击「安装 DeepSeek Island.exe」。',
      '  2. 按向导提示点「下一步」即可。安装位置用默认的就行。',
      '  3. 向导里会检查两个必要插件：',
      '       - dsh-vision-router（识屏 / 看图）',
      '       - agent-desktop（电脑接管 / 桌面工具）',
      '     缺了不影响安装，但对应功能不可用，需要你自己去装：',
      '       dsh-vision-router → 在 DSH 的插件设置里搜索安装',
      '       agent-desktop    → 命令行执行  npm i -g agent-desktop',
      '  4. 装完请【完全退出 DeepSeek Harness 再重新打开】，',
      '     插件只在启动时加载，托盘里点退出可能退不干净。',
      '',
      '二、使用',
      '  重新打开 Harness 后，屏幕顶部会出现一条细胶囊。',
      '  鼠标移到屏幕最上边缘会唤出它，点一下就能展开。',
      '  全局唤起热键：Alt+Space（被占用时自动顺延 Ctrl+Alt+Space / Alt+G）',
      '',
      '三、卸载',
      '  方式一：Windows 设置 → 应用 → 找到 DeepSeek Island → 卸载',
      '  方式二：开始菜单里搜 DeepSeek Island → 卸载',
      '  卸载默认保留你的日程和偏好数据。',
      '',
      '四、系统要求',
      '  Windows 10 / 11（64 位）',
      '  已安装 DeepSeek Harness（这是 Harness 的插件，不能单独运行）',
      '',
      `版本：v${version}`,
      `SHA-256：${sha}`,
      '',
    ].join('\r\n'),
    'utf8',
  );

  // ---------------------------------------------------------------------
  // 打 zip：解压后直接是文件夹
  // ---------------------------------------------------------------------
  const zipPath = path.join(DIST, `DeepSeekIsland-v${version}.zip`);
  fs.rmSync(zipPath, { force: true });
  console.log('[dsh-island] 打压缩包…');
  const ps = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `[System.IO.Compression.ZipFile]::CreateFromDirectory('${releaseDir.replace(/'/g, "''")}', '${zipPath.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Optimal, $true)`,
  ].join('; ');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'inherit' });

  const zipSize = fs.statSync(zipPath).size;
  const zipSha = sha256File(zipPath);
  fs.writeFileSync(`${zipPath}.sha256`, `${zipSha} *${path.basename(zipPath)}\n`, 'utf8');

  console.log('');
  console.log('[dsh-island] ================ 完成 ================');
  console.log(`[dsh-island] 分发文件：${zipPath}`);
  console.log(`[dsh-island]   体积：  ${(zipSize / 1024 / 1024).toFixed(2)} MB`);
  console.log(`[dsh-island]   SHA256：${zipSha}`);
  console.log('');
  console.log('[dsh-island] 解压后目录（用户看到的）：');
  console.log(`[dsh-island]   DeepSeekIsland-v${version}/`);
  console.log('[dsh-island]   ├─ 安装 DeepSeek Island.exe   ← 双击安装');
  console.log('[dsh-island]   ├─ 使用说明.txt');
  console.log(`[dsh-island]   └─ 安装 DeepSeek Island.exe.sha256`);
  console.log('');
  console.log(`[dsh-island] 安装程序体积：${(size / 1024 / 1024).toFixed(2)} MB`);
  console.log(`[dsh-island] 必要插件：${info.requiredPlugins.map((p) => p.label).join(' / ')}`);
}

main();
