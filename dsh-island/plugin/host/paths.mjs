/**
 * @layer 路径与运行时发现（Host 层基础设施）
 * @porting 原工程的路径常量来自 `src/shared/constants.mjs`；移植后根目录换成 `~/.dsh`，
 *          这里只放 Host 自己需要的那部分，避免和 vendored 常量互相覆盖。
 *
 * 另外负责找到能承载灵动岛窗口的 Electron 可执行文件。Helper 用的是
 * vendored 原版入口（`src/src/electron/main.mjs`），未做任何改写，
 * 所以直接从 vendored 目录拉起，不另做副本。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 插件包根目录（也就是 package.json 所在目录）。 */
export const BUNDLE_ROOT = path.resolve(HERE, '..', '..');

/** vendored 原工程根目录。 */
export const VENDOR_ROOT = path.join(BUNDLE_ROOT, 'src');

/** 原版 Electron 入口，逐字节未改。 */
export const HELPER_MAIN = path.join(VENDOR_ROOT, 'src', 'electron', 'main.mjs');

/**
 * DSH 主目录：优先取 `DSH_HOME`，否则 `~/.dsh`。
 * @returns {string}
 */
export function dshHome() {
  const fromEnv = process.env.DSH_HOME;
  if (fromEnv && fromEnv.trim()) return fromEnv;
  return path.join(os.homedir(), '.dsh');
}

/**
 * 灵动岛自身的数据目录。
 *
 * 注意 vendored 的 `constants.mjs` 会自己从 `~/.dsh` 推导一套路径
 * （落在 `plugin_data/dsh-island/`），这里只放 Host 自己用的东西。
 * @returns {string}
 */
export function dataDir() {
  const dir = path.join(dshHome(), 'island');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** @param {string} file */
function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * 插件自带的 Electron 运行时目录。
 *
 * 移植到 DSH 后，插件**自带**一份 Electron（`<插件根>/runtime/electron/`），
 * 不再依赖 `dsh-orb` 下载的运行时——少一个外部前提，装完即可用。
 *
 * 代价是发布包从 0.33 MB 涨到 ~150 MB。这是有意的取舍：
 * 一个「装上就能跑」的包，比一个「装上还要求你另外装个东西」的包更省心。
 *
 * @returns {string}
 */
export const BUNDLED_RUNTIME_DIR = path.join(BUNDLE_ROOT, 'runtime', 'electron');

/**
 * 找一个能承载灵动岛窗口的 Electron 可执行文件。
 *
 * 不能用 DSH 自己的可执行文件：它带着 app 载荷，还有单实例锁。
 *
 * 查找顺序（前者优先，后者全是兜底）：
 *   1. 配置里显式指定的 `electronPath`
 *   2. 环境变量 `DSH_ISLAND_ELECTRON`
 *   3. **插件自带**的 `runtime/electron/electron.exe`
 *   4. `dsh-orb` 下载的运行时（老用户兼容）
 *   5. `~/.dsh/island/electron-runtime`（更老的安装方式）
 *
 * @param {string} [explicit] - `config.electronPath`
 * @returns {string | undefined}
 */
export function findElectron(explicit) {
  const exeName = process.platform === 'win32' ? 'electron.exe' : 'electron';
  const candidates = [];

  if (explicit && explicit.trim()) candidates.push(explicit.trim());
  if (process.env.DSH_ISLAND_ELECTRON) candidates.push(process.env.DSH_ISLAND_ELECTRON.trim());

  // 插件自带运行时：装完即用，不依赖任何外部插件
  candidates.push(path.join(BUNDLED_RUNTIME_DIR, exeName));

  // 以下为兼容老安装的兜底
  const home = dshHome();
  candidates.push(path.join(home, 'dsh-orb', 'electron-runtime', exeName));
  candidates.push(path.join(home, 'island', 'electron-runtime', exeName));

  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

/**
 * 读 JSON，失败时返回兜底值（不抛错）。
 * @template T
 * @param {string} file
 * @param {T} fallback
 * @returns {T}
 */
export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * 原子写 JSON：先写 `.tmp` 并 fsync，再改名。
 *
 * 只做 rename 不够：Windows 上 rename 的元数据落盘晚于数据，
 * 断电/蓝屏可能得到 0 字节的正式文件。这里显式 fsync 后再改名，
 * 保证「要么旧内容，要么新内容」，永远不会是半截。
 * @param {string} file
 * @param {unknown} value
 */
export function writeJson(file, value) {
  const tmp = `${file}.tmp`;
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}
