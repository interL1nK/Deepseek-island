/**
 * @layer 共享持久化层（平台无关）
 * @porting 持久化路径位于 `DATA_DIR/preferences.json`，存储窗口交互模式（`edge-peek` / `always-pill`）
 *          与更新通道配置（`updateFeedUrl` / `updateChannel` / `autoCheckUpdate`）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  HARNESS_DIR,
  DEFAULT_INTERACTION_MODE,
  DEFAULT_UPDATE_CHANNEL,
  DEFAULT_UPDATE_FEED_URL,
  normalizeInteractionMode,
  normalizeUpdateChannel,
} from './constants.mjs';

const PREFS_DIR = path.join(HARNESS_DIR, 'plugin_data', 'dsh-island');
const PREFS_PATH = path.join(PREFS_DIR, 'preferences.json');

/**
 * 读取持久化用户偏好（交互模式及更新接口配置），为设置界面与更新服务提供稳定存储。
 */
export function loadPreferences() {
  const defaults = {
    interactionMode: DEFAULT_INTERACTION_MODE,
    updateFeedUrl: DEFAULT_UPDATE_FEED_URL,
    updateChannel: DEFAULT_UPDATE_CHANNEL,
    autoCheckUpdate: false,
  };

  try {
    if (!fs.existsSync(PREFS_PATH)) return defaults;
    const raw = fs.readFileSync(PREFS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...defaults,
      interactionMode: normalizeInteractionMode(parsed?.interactionMode),
      updateFeedUrl:
        typeof parsed?.updateFeedUrl === 'string' ? parsed.updateFeedUrl.trim() : defaults.updateFeedUrl,
      updateChannel: normalizeUpdateChannel(parsed?.updateChannel),
      autoCheckUpdate: Boolean(parsed?.autoCheckUpdate),
    };
  } catch {
    return defaults;
  }
}

/**
 * 局部合并并持久化用户偏好到 `plugin_data/dsh-island/preferences.json`。
 * @param {Partial<{ interactionMode: string, updateFeedUrl: string, updateChannel: string, autoCheckUpdate: boolean }>} patch
 */
export function savePreferences(patch = {}) {
  const current = loadPreferences();
  const next = {
    ...current,
    ...(patch.interactionMode !== undefined
      ? { interactionMode: normalizeInteractionMode(patch.interactionMode) }
      : {}),
    ...(patch.updateFeedUrl !== undefined
      ? { updateFeedUrl: typeof patch.updateFeedUrl === 'string' ? patch.updateFeedUrl.trim() : '' }
      : {}),
    ...(patch.updateChannel !== undefined
      ? { updateChannel: normalizeUpdateChannel(patch.updateChannel) }
      : {}),
    ...(patch.autoCheckUpdate !== undefined
      ? { autoCheckUpdate: Boolean(patch.autoCheckUpdate) }
      : {}),
  };

  try {
    fs.mkdirSync(PREFS_DIR, { recursive: true });
    fs.writeFileSync(PREFS_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch {
    // 写入失败时保留内存状态，不阻塞主流程
  }

  return next;
}
