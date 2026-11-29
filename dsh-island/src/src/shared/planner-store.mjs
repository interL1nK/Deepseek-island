/**
 * @layer 共享持久化层（平台无关）
 * @porting 持久化路径位于 `DATA_DIR/planner.json`，负责日程待办规范化、按日期+时间排序、增量补丁合并（`applyPlannerPatch`）与紧凑索引序列化。
 */
import fs from 'node:fs';
import path from 'node:path';
import { HARNESS_DIR, DEFAULT_MODEL_ID } from './constants.mjs';

const DATA_DIR = path.join(HARNESS_DIR, 'plugin_data', 'dsh-island');
const PLANNER_PATH = path.join(DATA_DIR, 'planner.json');

/**
 * 格式化本地日期 `YYYY-MM-DD`。
 */
export function formatLocalDate(d = new Date()) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function normalizeTimeStr(val) {
  if (!val || typeof val !== 'string') return '';
  const m = val.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '';
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function normalizeDateStr(val, fallbackDate) {
  if (!val || typeof val !== 'string') return fallbackDate;
  const trimmed = val.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  return fallbackDate;
}

/**
 * 规范化并按日期 + 开始时间排序日程待办列表。
 */
export function normalizePlannerItems(rawItems) {
  const today = formatLocalDate();
  if (!Array.isArray(rawItems)) return [];

  const seenIds = new Set();
  const list = rawItems
    .map((item, idx) => {
      if (!item || typeof item !== 'object') return null;
      const title = String(item.title || '').trim().slice(0, 60);
      if (!title) return null;

      let id = String(item.id || `plan-${Date.now()}-${idx}`).trim();
      if (seenIds.has(id)) id = `${id}-${idx}`;
      seenIds.add(id);

      const startTime = normalizeTimeStr(item.startTime);
      const endTime = normalizeTimeStr(item.endTime);
      const priority = ['high', 'medium', 'low'].includes(item.priority)
        ? item.priority
        : 'medium';

      return {
        id,
        title,
        date: normalizeDateStr(item.date, today),
        startTime,
        endTime,
        note: String(item.note || '').trim().slice(0, 120),
        priority,
        done: Boolean(item.done),
        source: item.source === 'screen' ? 'screen' : 'manual',
      };
    })
    .filter(Boolean);

  list.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    const ta = a.startTime || '99:99';
    const tb = b.startTime || '99:99';
    if (ta !== tb) return ta.localeCompare(tb);
    return a.title.localeCompare(b.title);
  });

  return list;
}

/**
 * 将增量时间规划补丁（upsert / removeIds / toggleIds / replaceAll）合并到现有日程列表，
 * 并自动按日期+时间去重与排序；同时兼容旧式全量 `items` 返回。
 *
 * @param {Array<object>} existingItems
 * @param {object} patch
 * @param {string} [defaultSource]
 */
export function applyPlannerPatch(existingItems, patch, defaultSource = 'manual') {
  const base = Array.isArray(existingItems) ? existingItems.map((it) => ({ ...it })) : [];
  if (!patch || typeof patch !== 'object') return normalizePlannerItems(base);

  if (patch.replaceAll === true && Array.isArray(patch.items)) {
    return normalizePlannerItems(
      patch.items.map((it) => ({ ...it, source: it?.source || defaultSource }))
    );
  }

  const hasDeltaFields =
    Array.isArray(patch.upsert) ||
    Array.isArray(patch.removeIds) ||
    Array.isArray(patch.toggleIds);

  if (!hasDeltaFields && Array.isArray(patch.items)) {
    return normalizePlannerItems(
      patch.items.map((it) => ({ ...it, source: it?.source || defaultSource }))
    );
  }

  const removeSet = new Set(
    (Array.isArray(patch.removeIds) ? patch.removeIds : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean)
  );
  let next = base.filter((it) => !removeSet.has(String(it.id)));

  if (Array.isArray(patch.toggleIds) && patch.toggleIds.length > 0) {
    const toggleSet = new Set(patch.toggleIds.map((id) => String(id || '').trim()).filter(Boolean));
    next = next.map((it) => (toggleSet.has(String(it.id)) ? { ...it, done: !it.done } : it));
  }

  const today = formatLocalDate();
  const usedIds = new Set(next.map((it) => String(it.id)));
  let seq = 1;
  const allocateId = () => {
    let candidate = `plan-${Date.now().toString(36)}-${seq++}`;
    while (usedIds.has(candidate)) {
      candidate = `plan-${Date.now().toString(36)}-${seq++}`;
    }
    usedIds.add(candidate);
    return candidate;
  };

  for (const raw of Array.isArray(patch.upsert) ? patch.upsert : []) {
    if (!raw || typeof raw !== 'object') continue;
    const rawId = String(raw.id || '').trim();
    const rawTitle = String(raw.title || '').trim();
    const normDate = raw.date ? normalizeDateStr(raw.date, today) : '';
    const normStart = raw.startTime !== undefined ? normalizeTimeStr(raw.startTime) : undefined;
    const normEnd = raw.endTime !== undefined ? normalizeTimeStr(raw.endTime) : undefined;

    let matchIdx = -1;
    if (rawId) {
      matchIdx = next.findIndex((it) => String(it.id) === rawId);
    }
    if (matchIdx === -1 && rawTitle) {
      const targetDate = normDate || today;
      const targetStart = normStart || '';
      const lowerTitle = rawTitle.toLowerCase();
      matchIdx = next.findIndex(
        (it) =>
          it.date === targetDate &&
          (it.startTime || '') === targetStart &&
          String(it.title || '').trim().toLowerCase() === lowerTitle
      );
    }

    if (matchIdx >= 0) {
      const prev = next[matchIdx];
      next[matchIdx] = {
        ...prev,
        ...(rawTitle ? { title: rawTitle } : {}),
        ...(normDate ? { date: normDate } : {}),
        ...(normStart !== undefined ? { startTime: normStart } : {}),
        ...(normEnd !== undefined ? { endTime: normEnd } : {}),
        ...(raw.note !== undefined ? { note: String(raw.note || '').trim() } : {}),
        ...(raw.priority !== undefined ? { priority: raw.priority } : {}),
        ...(raw.done !== undefined ? { done: Boolean(raw.done) } : {}),
        source: raw.source || prev.source || defaultSource,
      };
    } else if (rawTitle) {
      const assignedId = rawId && !usedIds.has(rawId) ? rawId : allocateId();
      usedIds.add(assignedId);
      next.push({
        id: assignedId,
        title: rawTitle,
        date: normDate || today,
        startTime: normStart || '',
        endTime: normEnd || '',
        note: String(raw.note || '').trim(),
        priority: raw.priority || 'medium',
        done: Boolean(raw.done),
        source: raw.source || defaultSource,
      });
    }
  }

  return normalizePlannerItems(next);
}

/**
 * 将已有待办序列化为紧凑单行索引（降低 80%+ 提示词输入 Token，显著提升模型推理速度）。
 * @param {Array<object>} items
 */
export function formatCompactPlannerIndex(items) {
  if (!Array.isArray(items) || items.length === 0) return '（空）';
  return items
    .map((it) => {
      const range =
        it.startTime && it.endTime
          ? `${it.startTime}-${it.endTime}`
          : it.startTime || '全天';
      const state = it.done ? '已完成' : '待办';
      return `${it.id}|${it.date}|${range}|${it.title}|${state}`;
    })
    .join('\n');
}

function createDefaultStore() {
  return {
    conversationId: null,
    modelId: DEFAULT_MODEL_ID,
    alwaysShowWindow: false,
    windowBounds: null,
    summary: '暂无日程安排，点击「屏幕识别」或「手动输入」开始规划今日时间线',
    items: [],
    updatedAt: Date.now(),
  };
}

/**
 * 读取持久化的时间规划数据（含专属累积会话 `conversationId`、常态化窗口开关与全部待办）。
 */
export function loadPlannerStore() {
  const defaults = createDefaultStore();
  try {
    if (!fs.existsSync(PLANNER_PATH)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(PLANNER_PATH, 'utf8'));
    return {
      conversationId: typeof parsed?.conversationId === 'string' ? parsed.conversationId : null,
      modelId: typeof parsed?.modelId === 'string' ? parsed.modelId : DEFAULT_MODEL_ID,
      alwaysShowWindow: Boolean(parsed?.alwaysShowWindow),
      windowBounds:
        parsed?.windowBounds &&
        typeof parsed.windowBounds.x === 'number' &&
        typeof parsed.windowBounds.y === 'number'
          ? { x: Math.round(parsed.windowBounds.x), y: Math.round(parsed.windowBounds.y) }
          : null,
      summary: typeof parsed?.summary === 'string' ? parsed.summary : defaults.summary,
      items: normalizePlannerItems(parsed?.items),
      updatedAt: Number(parsed?.updatedAt) || Date.now(),
    };
  } catch {
    return defaults;
  }
}

/**
 * 保存时间规划数据到 `plugin_data/dsh-island/planner.json`。
 */
export function savePlannerStore(store) {
  const next = {
    ...store,
    items: normalizePlannerItems(store.items),
    updatedAt: Date.now(),
  };
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(PLANNER_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch {
    // 写入异常时保留内存态
  }
  return next;
}
