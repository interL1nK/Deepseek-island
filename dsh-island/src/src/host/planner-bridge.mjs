/**
 * @layer Host 时间规划业务桥接层
 * @porting 解析模型输出的结构化时间规划补丁（支持增量 `upsert` / `removeIds` / `toggleIds` 与 `replaceAll`），
 *          将紧凑索引注入提示词以减少输入 Token，并实时广播 `planner_state` 至主岛底栏与右翼时间规划窗口。
 */
import { CAPTURES_DIR, IDLE_STATUS } from '../shared/constants.mjs';
import {
  applyPlannerPatch,
  formatCompactPlannerIndex,
  formatLocalDate,
  loadPlannerStore,
  savePlannerStore,
} from '../shared/planner-store.mjs';

function formatCurrentClock() {
  const now = new Date();
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return {
    date: formatLocalDate(now),
    time: `${hh}:${mm}`,
    weekday: weekdays[now.getDay()],
  };
}

/**
 * 解析时间规划模型返回的结构化 JSON（同时兼容增量补丁 upsert/removeIds 与全量 items）。
 * @param {string} rawText
 * @param {string} source
 */
export function parsePlannerResponse(rawText, source = 'manual') {
  const text = String(rawText || '').trim();
  const fenced = text.match(/```(?:json|planner-patch)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fenced?.[1]) candidates.push(fenced[1].trim());

  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) {
    candidates.push(text.slice(first, last + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (
        parsed &&
        typeof parsed === 'object' &&
        (Array.isArray(parsed.upsert) ||
          Array.isArray(parsed.removeIds) ||
          Array.isArray(parsed.toggleIds) ||
          Array.isArray(parsed.items))
      ) {
        return {
          ok: true,
          summary: String(parsed.summary || '').trim().slice(0, 80),
          patch: parsed,
          source,
        };
      }
    } catch {
      // 继续尝试下一个候选 JSON
    }
  }

  return { ok: false, summary: '', patch: null, source };
}

/**
 * 构建极简 Skill 驱动的时间规划增量提示词（结合紧凑待办索引大幅降低 Token 与响应延迟）。
 */
function buildPlannerPrompt({
  sessionHub,
  source,
  text,
  imagePath,
  targetDate,
  existingItems,
  isFirstSkillLoad,
}) {
  const clock = formatCurrentClock();
  const normalizedPath = imagePath ? String(imagePath).replace(/\\/g, '/') : '';
  const extraHint =
    source === 'screen' && normalizedPath
      ? ` 并立即用 read_file 读取屏幕截图 ${normalizedPath}`
      : '';

  const lines = [
    sessionHub.buildSkillHeader('island-planner', extraHint, { forceFirstLoad: isFirstSkillLoad }),
    `当前时间：${clock.date} ${clock.time}（${clock.weekday}）`,
  ];

  if (targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) && targetDate !== clock.date) {
    lines.push(`当前视图日期：${targetDate}（若未指定日期，优先归入该日）`);
  }

  if (source === 'screen' && normalizedPath) {
    lines.push(`截图路径（请读取并提取日程/提醒/课表）：${normalizedPath}`);
  } else if (source === 'screen-reuse') {
    lines.push(
      `来源说明：请直接复用当前统一会话前文刚读取的屏幕画面提取日程（勿重复调用 read_file 读图）。补充指令：${text}`
    );
  } else {
    lines.push(`用户输入：${text}`);
  }

  lines.push(
    '已有日程紧凑索引（id|日期|时间|标题|状态）：',
    formatCompactPlannerIndex(existingItems),
    '请严格按 island-planner 规范仅输出一个 ```json 增量补丁块（禁止修改任何文件，未变动项勿重写）。'
  );

  return lines.join('\n');
}

/**
 * 创建时间规划备忘录桥接器（接入统一主会话 `sessionHub`，并与对话模块双向联动）。
 */
export function createPlannerBridge({
  sessionHub,
  pushStatus,
  pushNotification,
  broadcastPlannerState,
}) {
  let store = loadPlannerStore();
  let busy = false;
  let busyMessage = '';
  let lastError = '';

  function getSnapshot() {
    const hubConvId = sessionHub?.getSnapshot().unifiedConversationId || null;
    return {
      conversationId: hubConvId || store.conversationId,
      modelId: store.modelId,
      alwaysShowWindow: store.alwaysShowWindow,
      windowBounds: store.windowBounds,
      summary: store.summary,
      items: store.items,
      updatedAt: store.updatedAt,
      busy,
      busyMessage,
      lastError,
    };
  }

  function emitState() {
    broadcastPlannerState(getSnapshot());
  }

  /**
   * 获取紧凑日程索引，供常规对话在涉及日程操作时引用准确 ID。
   */
  function getCompactIndex() {
    return formatCompactPlannerIndex(store.items);
  }

  /**
   * 接收外部模块（如 `island-chat` 回复内嵌的 `planner-patch`）传来的日程补丁并实时同步。
   */
  function applyExternalPatch(patch, source = 'chat', meta = {}) {
    if (!patch || typeof patch !== 'object') {
      return { ok: false, summary: '' };
    }
    const nextItems = applyPlannerPatch(store.items, patch, source);
    const nextSummary =
      String(patch.summary || '').trim().slice(0, 80) || `已同步 ${nextItems.length} 条时间规划`;

    lastError = '';
    store = savePlannerStore({
      ...store,
      conversationId: meta.conversationId || sessionHub?.getSnapshot().unifiedConversationId || store.conversationId,
      modelId: meta.modelId || store.modelId,
      summary: nextSummary,
      items: nextItems,
    });
    emitState();

    pushNotification({
      title: '时间规划已同步',
      message: store.summary,
      type: 'success',
      durationMs: 4000,
      action: 'open-planner',
    });

    return { ok: true, summary: store.summary, itemCount: store.items.length };
  }

  /**
   * 通过统一主会话追加/识别日程（支持 `manual`、`screen`、`screen-reuse`）。
   */
  async function ingest({ source = 'manual', text = '', imagePath = '', targetDate = '', model }) {
    const cleanText = String(text || '').trim();
    const cleanImage = String(imagePath || '').trim();
    if ((source === 'manual' || source === 'screen-reuse') && !cleanText) return;
    if (source === 'screen' && !cleanImage) return;

    const turnId = `planner-${Date.now()}`;
    const effectiveSource = source === 'screen-reuse' ? 'screen' : source;

    busy = true;
    lastError = '';
    busyMessage =
      source === 'screen'
        ? '正在通过统一会话识屏提取日程…'
        : source === 'screen-reuse'
        ? '正在从刚识别的画面提取日程…'
        : '正在梳理并增量同步时间线…';
    emitState();

    sessionHub.enqueueTurn({
      kind: 'planner',
      isolated: false,
      turnId,
      model: model || sessionHub.getSnapshot().activeModel,
      mode: 'chat',
      skillName: 'island-planner',
      buildPrompt: ({ isFirstSkillLoad }) =>
        buildPlannerPrompt({
          sessionHub,
          source,
          text: cleanText,
          imagePath: cleanImage,
          targetDate,
          existingItems: store.items,
          isFirstSkillLoad,
        }),
      onQueued: (qLen) => {
        busyMessage = `排队中（前方还有 ${qLen} 项任务）…`;
        emitState();
      },
      onStart: ({ modelMeta }) => {
        busyMessage =
          source === 'screen'
            ? `${modelMeta.short} 正在识别屏幕中的日程…`
            : source === 'screen-reuse'
            ? `${modelMeta.short} 正在提取前文截图中的日程…`
            : `${modelMeta.short} 正在增量整理时间线…`;
        emitState();
        pushStatus({
          status: 'thinking',
          label: source === 'screen' ? '识屏规划中…' : '整理日程中…',
          detail: busyMessage,
        });
      },
      onToolCall: (toolName) => {
        if (toolName === 'read_file') {
          busyMessage = 'Harness 正在读取并提取日程…';
          emitState();
        }
      },
      onComplete: ({ content, conversationId, modelId, readFilePermissionError }) => {
        busy = false;
        busyMessage = '';
        pushStatus(IDLE_STATUS);

        if (readFilePermissionError) {
          const rulePath = CAPTURES_DIR.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/');
          lastError = `读取截图被拒绝，请在权限 Allow 列表放行 read_file(${rulePath})`;
          emitState();
          return;
        }

        const parsed = parsePlannerResponse(content, effectiveSource);
        if (parsed.ok && parsed.patch) {
          const nextItems = applyPlannerPatch(store.items, parsed.patch, effectiveSource);
          lastError = '';
          store = savePlannerStore({
            ...store,
            conversationId: conversationId || store.conversationId,
            modelId: modelId || store.modelId,
            summary: parsed.summary || `已更新 ${nextItems.length} 条时间规划`,
            items: nextItems,
          });
          emitState();
          pushNotification({
            title: '时间规划已更新',
            message: store.summary,
            type: 'success',
            durationMs: 4000,
            action: 'open-planner',
          });
        } else if (source === 'manual' && cleanText) {
          const fallbackItem = {
            id: `plan-${Date.now()}`,
            title: cleanText.slice(0, 36),
            date: targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) ? targetDate : formatLocalDate(),
            startTime: '',
            endTime: '',
            note: '待补充具体时间',
            priority: 'medium',
            done: false,
            source: 'manual',
          };
          store = savePlannerStore({
            ...store,
            conversationId: conversationId || store.conversationId,
            items: [...store.items, fallbackItem],
            summary: `已记录「${fallbackItem.title}」`,
          });
          lastError = '';
          emitState();
        } else {
          lastError = '模型未返回标准日程补丁格式，请重试或改用手动输入';
          emitState();
        }
      },
      onError: (errMsg) => {
        busy = false;
        busyMessage = '';
        lastError = String(errMsg || '时间规划调用失败').slice(0, 120);
        emitState();
      },
      onCancel: () => {
        busy = false;
        busyMessage = '';
        emitState();
      },
    });
  }

  function toggleItemDone(id) {
    const nextItems = store.items.map((it) =>
      it.id === id ? { ...it, done: !it.done } : it
    );
    store = savePlannerStore({ ...store, items: nextItems });
    emitState();
  }

  function deleteItem(id) {
    const nextItems = store.items.filter((it) => it.id !== id);
    store = savePlannerStore({ ...store, items: nextItems });
    emitState();
  }

  function clearCompleted() {
    const nextItems = store.items.filter((it) => !it.done);
    store = savePlannerStore({ ...store, items: nextItems });
    emitState();
  }

  function setAlwaysShow(enabled) {
    store = savePlannerStore({ ...store, alwaysShowWindow: Boolean(enabled) });
    emitState();
    return store.alwaysShowWindow;
  }

  function setWindowBounds(bounds) {
    if (!bounds || typeof bounds.x !== 'number' || typeof bounds.y !== 'number') return;
    store = savePlannerStore({
      ...store,
      windowBounds: { x: Math.round(bounds.x), y: Math.round(bounds.y) },
    });
  }

  return {
    ingest,
    applyExternalPatch,
    getCompactIndex,
    toggleItemDone,
    deleteItem,
    clearCompleted,
    setAlwaysShow,
    setWindowBounds,
    getSnapshot,
  };
}
