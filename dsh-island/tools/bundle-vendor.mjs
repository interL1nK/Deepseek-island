/**
 * 把识图插件（dsh-vision-router）与电脑接管（agent-desktop）内嵌进插件的 `vendor/`。
 *
 * 目标：产出 `最终版-vision` 那种「用户什么都不用装」的包。
 *
 * ## 内嵌什么
 *
 *   1. `dsh-vision-router` 本体 + 它的**完整依赖闭包**
 *      （103 个 npm 包，约 49.78 MB；puppeteer-core / zod / undici / jimp 全家桶）
 *   2. `agent-desktop` 的 **Windows x64 二进制**（3.85 MB）
 *      —— 包里还有 mac/linux 的全套二进制共 30.47 MB，本包只面向 Windows，裁掉
 *
 * ## 为什么不直接复用 profile 里的
 *
 * 用户机器上可能根本没装这两个插件。内嵌之后包自包含，
 * 安装脚本把 `vendor/` 里的东西摆进 DSH 的 profile 即可。
 *
 * ## 用法
 *
 *   node tools/bundle-vendor.mjs           # 内嵌
 *   node tools/bundle-vendor.mjs --clean   # 移除已内嵌的 vendor
 *   node tools/bundle-vendor.mjs --report  # 只报告，不复制
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const VENDOR = path.join(ROOT, 'vendor');

/** 用户 DSH 的 profile node_modules（插件装在那里）。 */
function profileModules() {
  const home = process.env.DSH_HOME?.trim() || path.join(process.env.USERPROFILE, '.dsh');
  return path.join(home, 'profiles', 'desktop', 'node_modules');
}

const VISION_PKG = 'dsh-vision-router';
const AGENT_EXE = 'agent-desktop-win32-x64.exe';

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

function copyDir(src, dest, skip = () => false) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip(e.name)) continue;
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d, skip);
    else fs.copyFileSync(s, d);
  }
}

/**
 * 计算 dsh-vision-router 的运行时依赖闭包。
 *
 * 只跟 dependencies；peerDependencies 是宿主提供的（DSH 已带），
 * optionalDependencies 缺失时插件会降级，都不复制。
 */
function collectVisionClosure(nm) {
  const rootPkgPath = path.join(nm, VISION_PKG, 'package.json');
  if (!fs.existsSync(rootPkgPath)) {
    throw new Error(`找不到 ${VISION_PKG}：${rootPkgPath}\n请先在 DSH 里安装它，或指定正确的 DSH_HOME。`);
  }

  const seen = new Set();
  const missing = [];
  const list = [];

  const resolve = (name) => {
    const p = path.join(nm, name);
    return fs.existsSync(path.join(p, 'package.json')) ? p : null;
  };

  const walk = (name, requiredBy) => {
    if (seen.has(name)) return;
    seen.add(name);
    const dir = resolve(name);
    if (!dir) {
      missing.push({ name, requiredBy });
      return;
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    list.push({ name, dir, version: pkg.version });
    for (const dep of Object.keys(pkg.dependencies ?? {})) walk(dep, name);
  };

  for (const dep of Object.keys(JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')).dependencies ?? {})) {
    walk(dep, VISION_PKG);
  }

  return { rootDir: path.dirname(rootPkgPath), deps: list, missing };
}

function clean() {
  if (fs.existsSync(VENDOR)) {
    const s = dirSize(VENDOR);
    fs.rmSync(VENDOR, { recursive: true, force: true });
    console.log(`[vendor] 已移除 vendor/（回收 ${(s.total / 1024 / 1024).toFixed(2)} MB）`);
  } else {
    console.log('[vendor] 没有已内嵌的 vendor，无需清理。');
  }
}

function main() {
  if (process.argv.includes('--clean')) {
    clean();
    return;
  }

  const reportOnly = process.argv.includes('--report');
  const nm = profileModules();

  console.log(`[vendor] profile node_modules：${nm}`);
  console.log('');

  // ---- 1. 识图插件的依赖闭包 ----
  const vision = collectVisionClosure(nm);
  if (vision.missing.length) {
    console.error('[vendor] 识图插件有依赖缺失，无法完整内嵌：');
    for (const m of vision.missing) console.error(`  ✘ ${m.name}  (被 ${m.requiredBy} 需要)`);
    process.exit(1);
  }

  const visionRoot = dirSize(vision.rootDir);
  let depsBytes = 0;
  let depsFiles = 0;
  for (const d of vision.deps) {
    const s = dirSize(d.dir);
    depsBytes += s.total;
    depsFiles += s.count;
  }

  console.log('===== 识图插件 =====');
  console.log(`  ${VISION_PKG}              ${(visionRoot.total / 1024 / 1024).toFixed(2).padStart(7)} MB  ${visionRoot.count} 文件`);
  console.log(`  依赖 ${String(vision.deps.length).padEnd(3)} 个           ${(depsBytes / 1024 / 1024).toFixed(2).padStart(7)} MB  ${depsFiles} 文件`);
  console.log(`  小计              ${((visionRoot.total + depsBytes) / 1024 / 1024).toFixed(2).padStart(7)} MB`);

  // ---- 2. agent-desktop 的 Windows 二进制 ----
  const agentRoot = path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', 'agent-desktop');
  const agentExe = path.join(agentRoot, 'bin', AGENT_EXE);
  if (!fs.existsSync(agentExe)) {
    console.error(`\n[vendor] 找不到 agent-desktop 的 Windows 二进制：${agentExe}`);
    console.error('请先执行：npm i -g agent-desktop');
    process.exit(1);
  }
  const agentSize = fs.statSync(agentExe).size;
  const agentPkg = JSON.parse(fs.readFileSync(path.join(agentRoot, 'package.json'), 'utf8'));

  console.log('');
  console.log('===== 电脑接管 =====');
  console.log(`  agent-desktop@${agentPkg.version}   ${(agentSize / 1024 / 1024).toFixed(2).padStart(7)} MB（仅 win32-x64）`);
  console.log(`  （包内另有 mac/linux 共 30.47 MB 的二进制，本包只面向 Windows，已裁掉）`);

  const totalBytes = visionRoot.total + depsBytes + agentSize + 1024 * 1024; // +1MB 余量给说明文件
  console.log('');
  console.log(`===== 合计约 ${(totalBytes / 1024 / 1024).toFixed(1)} MB =====`);

  if (reportOnly) {
    console.log('\n[vendor] --report 模式，未复制任何文件。');
    return;
  }

  if (fs.existsSync(VENDOR)) {
    fs.rmSync(VENDOR, { recursive: true, force: true });
    console.log('\n[vendor] 已清除旧的 vendor/');
  }

  // ---- 3. 复制 ----
  console.log('[vendor] 复制识图插件…');
  const vDest = path.join(VENDOR, 'node_modules', VISION_PKG);
  copyDir(vision.rootDir, vDest, (name) => name === 'node_modules');

  console.log(`[vendor] 复制 ${vision.deps.length} 个依赖…`);
  for (const d of vision.deps) {
    copyDir(d.dir, path.join(VENDOR, 'node_modules', d.name), (name) => name === 'node_modules');
  }

  console.log('[vendor] 复制 agent-desktop…');
  const aDest = path.join(VENDOR, 'agent-desktop');
  fs.mkdirSync(path.join(aDest, 'bin'), { recursive: true });
  fs.copyFileSync(agentExe, path.join(aDest, 'bin', AGENT_EXE));
  // 许可声明
  const licSrc = path.join(agentRoot, 'LICENSE');
  if (fs.existsSync(licSrc)) fs.copyFileSync(licSrc, path.join(aDest, 'LICENSE'));
  fs.writeFileSync(
    path.join(aDest, 'NOTICE.txt'),
    [
      'agent-desktop',
      '=============',
      '',
      `版本：${agentPkg.version}`,
      `许可证：${agentPkg.license}`,
      `项目主页：${agentPkg.homepage}`,
      '',
      '本目录包含 agent-desktop 的 Windows x64 原生二进制，',
      '由 DeepSeek Island 随包分发，用于「电脑接管」功能。',
      '',
      '完整源码与许可证见：https://github.com/vercel-labs/agent-desktop',
      '',
    ].join('\r\n'),
    'utf8',
  );

  // ---- 4. 写清单，供安装脚本读取 ----
  fs.writeFileSync(
    path.join(VENDOR, 'vendor-manifest.json'),
    JSON.stringify(
      {
        builtAt: new Date().toISOString(),
        vision: {
          name: VISION_PKG,
          version: JSON.parse(fs.readFileSync(path.join(vision.rootDir, 'package.json'), 'utf8')).version,
          dependencies: vision.deps.map((d) => ({ name: d.name, version: d.version })),
        },
        agentDesktop: {
          name: 'agent-desktop',
          version: agentPkg.version,
          license: agentPkg.license,
          binary: `agent-desktop/bin/${AGENT_EXE}`,
        },
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const s = dirSize(VENDOR);
  console.log('');
  console.log(`[vendor] 完成：${(s.total / 1024 / 1024).toFixed(2)} MB，${s.count} 文件`);
  console.log(`[vendor] 位置：${VENDOR}`);

  // 自检
  const checks = [
    ['node_modules/dsh-vision-router/package.json', '识图插件本体'],
    ['node_modules/zod/package.json', 'zod'],
    ['node_modules/puppeteer-core/package.json', 'puppeteer-core'],
    ['node_modules/undici/package.json', 'undici'],
    [`agent-desktop/bin/${AGENT_EXE}`, '电脑接管二进制'],
    ['vendor-manifest.json', '清单'],
  ];
  console.log('');
  let bad = 0;
  for (const [rel, desc] of checks) {
    const ok = fs.existsSync(path.join(VENDOR, rel));
    if (!ok) bad += 1;
    console.log(`  ${ok ? 'OK  ' : 'MISS'}  ${desc.padEnd(20)} ${rel}`);
  }
  console.log(`\n${bad === 0 ? '自检通过' : `${bad} 项缺失`}`);
  if (bad) process.exit(1);
}

main();
