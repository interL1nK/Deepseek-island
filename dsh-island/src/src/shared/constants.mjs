/**
 * Deepseek Island 跨进程共享常量与注册表。
 * 统一定义目录路径、本地 HTTP/IPC 端口、可用模型配置及窗口交互模式枚举。
 *
 * 移植说明：以下内容与原插件逐字一致，只有品牌词与运行时路径按移植要求替换：
 *   Deepseek        -> DeepSeek
 *   Harness / HARNESS -> Harness
 * 目录常量只改了根（`~/.deepseek/harness` -> `~/.dsh`），其余结构不变。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** 插件根目录（Harness bundle 内的 `src/` 副本） */
export const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

/**
 * 当前插件语义化版本号（读取自插件根目录的 package.json）。
 *
 * 原工程从 `package.json` 读版本号供 OTA 比较。移植后插件根目录仍是
 * `package.json` 所在处，读法不变，只是路径基准随 bundle 结构变成 `WORKSPACE_ROOT`。
 */
function readPackageVersion() {
  try {
    const pkgPath = path.join(WORKSPACE_ROOT, 'package.json');
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (typeof parsed?.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim();
    }
  } catch {
    // 忽略读取异常并回退默认版本号
  }
  return '0.0.0';
}

/** 当前插件语义化版本号（读取自 package.json） */
export const APP_VERSION = readPackageVersion();

/** 模块化技能目录与规范文件路径（统一使用正斜杠供 agentapi / read_file 引用） */
export const SKILLS_DIR = path.join(WORKSPACE_ROOT, 'skills');
export const SKILL_PATHS = Object.freeze({
  'island-chat': path.join(SKILLS_DIR, 'island-chat', 'SKILL.md').replace(/\\/g, '/'),
  'island-screen-sense': path.join(SKILLS_DIR, 'island-screen-sense', 'SKILL.md').replace(/\\/g, '/'),
  'island-planner': path.join(SKILLS_DIR, 'island-planner', 'SKILL.md').replace(/\\/g, '/'),
  'island-takeover': path.join(SKILLS_DIR, 'island-takeover', 'SKILL.md').replace(/\\/g, '/'),
});

/**
 * 识屏截图缓存目录（采用工作区内非隐藏目录 `captures/`，
 * 最多自动保留最近 5 张）
 */
export const CAPTURES_DIR = path.join(WORKSPACE_ROOT, 'captures');
export const MAX_CAPTURE_FILES = 5;

/** 本地 HTTP 桥端口（供启动器与热重载脚本使用） */
export const IPC_PORT = Number(process.env.DSH_ISLAND_PORT || 47891);
export const IPC_HOST = '127.0.0.1';
export const IPC_BASE = `http://${IPC_HOST}:${IPC_PORT}`;

/** Harness 关键数据目录 */
export const HARNESS_DIR = path.join(os.homedir(), '.dsh');
export const DATA_DIR = path.join(HARNESS_DIR, 'island');
export const UPDATES_DIR = path.join(DATA_DIR, 'updates');
export const BRAIN_ROOT = path.join(HARNESS_DIR, 'sessions');
export const HELPER_USER_DATA = path.join(DATA_DIR, 'electron-profile');

/** 更新频道与默认 Manifest Feed URL（OTA 更新接口） */
export const UPDATE_CHANNELS = Object.freeze({
  STABLE: 'stable',
  BETA: 'beta',
});

export const DEFAULT_UPDATE_CHANNEL = UPDATE_CHANNELS.STABLE;
export const DEFAULT_UPDATE_FEED_URL = String(process.env.DSH_ISLAND_UPDATE_URL || '').trim();

export function normalizeUpdateChannel(channel) {
  return channel === UPDATE_CHANNELS.BETA ? UPDATE_CHANNELS.BETA : UPDATE_CHANNELS.STABLE;
}

/** 灵动岛可选模型注册表（UI 标识 -> 运行时完整 ID -> 显示名称） */
export const MODEL_REGISTRY = {
  'deepseek-flash': {
    id: 'deepseek-flash',
    short: 'Flash',
    name: 'DeepSeek Flash',
    sdkFlag: 'deepseek-flash',
  },
  'deepseek-pro': {
    id: 'deepseek-pro',
    short: 'Pro',
    name: 'DeepSeek Pro',
    sdkFlag: 'deepseek-pro',
  },
};

export const DEFAULT_MODEL_ID = 'deepseek-flash';
export const DEFAULT_CHAT_MODE = 'chat';

/**
 * 灵动岛窗口交互模式：
 * - `edge-peek`（默认）：平时完全隐藏在屏幕顶端，光标靠近顶部热区时浮现一级胶囊，点击后展开功能菜单。
 * - `always-pill`（经典保留）：平时以一级胶囊常驻屏幕顶端，光标悬停即直接展开功能菜单（供后续集成到设置页切换）。
 */
export const INTERACTION_MODES = Object.freeze({
  EDGE_PEEK: 'edge-peek',
  ALWAYS_PILL: 'always-pill',
});

export const DEFAULT_INTERACTION_MODE = INTERACTION_MODES.EDGE_PEEK;

export function normalizeInteractionMode(mode) {
  return mode === INTERACTION_MODES.ALWAYS_PILL
    ? INTERACTION_MODES.ALWAYS_PILL
    : INTERACTION_MODES.EDGE_PEEK;
}

/** 默认空闲状态 */
export const IDLE_STATUS = Object.freeze({
  status: 'idle',
  label: 'DeepSeek',
  detail: 'Harness, 随时待命',
  toolName: '',
});

/**
 * 解析模型元数据，未知 ID 时回退到默认模型。
 * @param {string} modelId
 */
export function resolveModelMeta(modelId) {
  return MODEL_REGISTRY[modelId] || MODEL_REGISTRY[DEFAULT_MODEL_ID];
}

/**
 * 检测当前进程是否已接上 Harness 运行时。
 * 原插件据此判断能否免 Key 调用 agentapi；移植后由 DSH Host 注入该标记。
 */
export function hasAgentApiEnv() {
  return Boolean(
    process.env.HARNESS_ISLAND_RUNTIME ||
      (process.env.HARNESS_SESSION_ID && process.env.HARNESS_SESSION_TOKEN)
  );
}
