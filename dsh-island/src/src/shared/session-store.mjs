/**
 * @layer 共享持久化层（平台无关）
 * @porting 持久化路径位于 `DATA_DIR/session.json`，按模型 ID 维护 `conversationsByModel` 统一主会话与 `loadedSkills` 缓存；
 *          移植到其他 Agent 时，保留该存储契约即可复用多模型各自独立持久上下文与技能去重能力。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  HARNESS_DIR,
  DEFAULT_MODEL_ID,
  resolveModelMeta,
} from './constants.mjs';

const DATA_DIR = path.join(HARNESS_DIR, 'plugin_data', 'dsh-island');
const SESSION_PATH = path.join(DATA_DIR, 'session.json');

function createDefaultSession(modelId = DEFAULT_MODEL_ID) {
  const meta = resolveModelMeta(modelId);
  return {
    conversationId: null,
    modelId: meta.id,
    sdkModel: meta.sdkFlag,
    loadedSkills: [],
    conversationsByModel: {},
    updatedAt: Date.now(),
  };
}

function sanitizeSkills(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const s of raw) {
    const clean = String(s || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function sanitizeConversationsByModel(raw, fallbackTop = null) {
  const out = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, entry] of Object.entries(raw)) {
      if (!entry || typeof entry !== 'object') continue;
      const meta = resolveModelMeta(key);
      const convId = typeof entry.conversationId === 'string' ? entry.conversationId.trim() : '';
      const sdkModel = typeof entry.sdkModel === 'string' && entry.sdkModel.trim()
        ? entry.sdkModel.trim()
        : meta.sdkFlag;
      if (!convId || sdkModel !== meta.sdkFlag) continue;
      out[meta.id] = {
        conversationId: convId,
        sdkModel,
        loadedSkills: sanitizeSkills(entry.loadedSkills),
      };
    }
  }
  if (fallbackTop?.conversationId && !out[fallbackTop.modelId]) {
    const meta = resolveModelMeta(fallbackTop.modelId);
    if (fallbackTop.sdkModel === meta.sdkFlag) {
      out[meta.id] = {
        conversationId: fallbackTop.conversationId,
        sdkModel: fallbackTop.sdkModel,
        loadedSkills: sanitizeSkills(fallbackTop.loadedSkills),
      };
    }
  }
  return out;
}

/**
 * 读取灵动岛统一主会话持久化状态（`plugin_data/dsh-island/session.json`）。
 * 常规对话、识屏与时间规划按模型共用各自持久化的单一 `conversationId` 与 `loadedSkills` 记录。
 */
export function loadSessionStore() {
  const defaults = createDefaultSession();
  try {
    if (!fs.existsSync(SESSION_PATH)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8'));
    const meta = resolveModelMeta(parsed?.modelId || DEFAULT_MODEL_ID);
    const conversationId =
      typeof parsed?.conversationId === 'string' && parsed.conversationId.trim()
        ? parsed.conversationId.trim()
        : null;
    const sdkModel =
      typeof parsed?.sdkModel === 'string' && parsed.sdkModel.trim()
        ? parsed.sdkModel.trim()
        : meta.sdkFlag;
    const loadedSkills = sanitizeSkills(parsed?.loadedSkills);
    const conversationsByModel = sanitizeConversationsByModel(parsed?.conversationsByModel, {
      conversationId,
      modelId: meta.id,
      sdkModel,
      loadedSkills,
    });
    return {
      conversationId,
      modelId: meta.id,
      sdkModel,
      loadedSkills,
      conversationsByModel,
      updatedAt: Number(parsed?.updatedAt) || Date.now(),
    };
  } catch {
    return defaults;
  }
}

/**
 * 获取指定模型已持久化的统一主会话（用于常规对话、识屏与时间规划复用，互不覆盖）。
 * @param {string} [modelId]
 */
export function getUnifiedSessionForModel(modelId) {
  const current = loadSessionStore();
  const meta = resolveModelMeta(modelId || current.modelId);
  const byModel = current.conversationsByModel?.[meta.id];
  if (byModel?.conversationId && byModel.sdkModel === meta.sdkFlag) {
    return {
      conversationId: byModel.conversationId,
      modelId: meta.id,
      sdkModel: byModel.sdkModel,
      loadedSkills: sanitizeSkills(byModel.loadedSkills),
    };
  }
  if (current.conversationId && current.modelId === meta.id && current.sdkModel === meta.sdkFlag) {
    return {
      conversationId: current.conversationId,
      modelId: meta.id,
      sdkModel: current.sdkModel,
      loadedSkills: sanitizeSkills(current.loadedSkills),
    };
  }
  return null;
}

/**
 * 局部更新并持久化统一主会话状态。
 * @param {Partial<{ conversationId: string|null, modelId: string, sdkModel: string, loadedSkills: string[], conversationsByModel: object }>} patch
 */
export function saveSessionStore(patch = {}) {
  const current = loadSessionStore();
  const meta = resolveModelMeta(patch.modelId ?? current.modelId);
  const nextConvId =
    patch.conversationId !== undefined ? patch.conversationId : current.conversationId;
  const nextSdkModel = patch.sdkModel !== undefined ? patch.sdkModel : current.sdkModel;
  const nextSkills =
    patch.loadedSkills !== undefined
      ? sanitizeSkills(patch.loadedSkills)
      : current.loadedSkills;
  const nextMap = sanitizeConversationsByModel(
    patch.conversationsByModel ?? current.conversationsByModel
  );
  if (patch.conversationId === null) {
    delete nextMap[meta.id];
  } else if (nextConvId && nextSdkModel === meta.sdkFlag) {
    nextMap[meta.id] = {
      conversationId: nextConvId,
      sdkModel: nextSdkModel,
      loadedSkills: nextSkills,
    };
  }

  const next = {
    conversationId: nextConvId,
    modelId: meta.id,
    sdkModel: nextSdkModel,
    loadedSkills: nextSkills,
    conversationsByModel: nextMap,
    updatedAt: Date.now(),
  };

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(SESSION_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch {
    // 写入异常时保留内存态
  }
  return next;
}

/**
 * 重置统一主会话（仅在远端主会话失效/需重建时调用；不会影响已保存的时间规划条目）。
 * @param {string} [modelId]
 */
export function resetSessionStore(modelId) {
  const current = loadSessionStore();
  const meta = resolveModelMeta(modelId || current.modelId);
  return saveSessionStore({
    conversationId: null,
    modelId: meta.id,
    sdkModel: meta.sdkFlag,
    loadedSkills: [],
  });
}

/**
 * 记录某项 Skill 已在当前会话加载过一次，后续同一会话可直接复用零冗余指令。
 * @param {string} skillName
 * @param {string} [modelId]
 */
export function markSkillLoaded(skillName, modelId) {
  const clean = String(skillName || '').trim();
  if (!clean) return loadSessionStore();
  const current = loadSessionStore();
  const meta = resolveModelMeta(modelId || current.modelId);
  const nextMap = sanitizeConversationsByModel(current.conversationsByModel);
  if (nextMap[meta.id]) {
    nextMap[meta.id] = {
      ...nextMap[meta.id],
      loadedSkills: sanitizeSkills([...(nextMap[meta.id].loadedSkills || []), clean]),
    };
  }
  const nextTopSkills =
    current.modelId === meta.id
      ? sanitizeSkills([...(current.loadedSkills || []), clean])
      : current.loadedSkills;
  return saveSessionStore({
    loadedSkills: nextTopSkills,
    conversationsByModel: nextMap,
  });
}
