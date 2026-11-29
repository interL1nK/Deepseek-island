import {
  DEFAULT_CHAT_MODE,
  IDLE_STATUS,
  SKILL_PATHS,
  resolveModelMeta,
} from '../shared/constants.mjs';
import {
  getUnifiedSessionForModel,
  loadSessionStore,
  markSkillLoaded,
  resetSessionStore,
  saveSessionStore,
} from '../shared/session-store.mjs';
import {
  clearTranscriptCache,
  getLatestStepIndex,
  readTranscriptSteps,
  runAgentApi,
  trimTranscriptCache,
} from './agentapi-core.mjs';

const POLL_MS = 90;
const FIRST_POLL_MS = 40;
const TURN_TIMEOUT_MS = 180_000;

/**
 * @layer Host 会话调度核心层（双车道会话枢纽）
 * @porting 会话路由与串行 FIFO 队列逻辑平台无关；仅底部调用 `runAgentApi` / `readTranscriptSteps` 处绑定目标 Agent 运行时。
 *
 * 灵动岛双车道会话枢纽（Session Hub）：
 * 1. **持久统一主车道**：Chat、识屏助手（Screen Sense）、chat 模式文件分析与时间规划（Planner）按模型复用持久化的 `conversationsByModel[modelId]`；
 * 2. **隔离临时车道**：`isolated: true` 的 Task 模式与电脑接管走内存态 `taskSession`，不写入 `session.json`，重置会话（`resetSession`）仅清理该临时车道；
 * 3. **串行 FIFO + 增量轮询**：全请求串行排队，通过 `POLL_MS=90ms`（首轮 `FIRST_POLL_MS=40ms`）与 `baselineStepIndex` 防止并发竞态；
 * 4. **Skill 首加载去重**：各业务 `SKILL.md` 在当前会话仅首次携带 `read_file` 指引，完成后记录 `loadedSkills`。
 */
export function createSessionHub({ pushStatus }) {
  let session = loadSessionStore();
  let activeModelId = session.modelId;
  let activeChatMode = DEFAULT_CHAT_MODE;

  // Task 与电脑接管走独立隔离的临时会话，不写入统一主会话持久化也不干扰 Chat/识屏/备忘录
  let taskSession = {
    conversationId: null,
    modelId: null,
    sdkModel: null,
    kind: null,
    loadedSkills: [],
  };

  let activeTurn = null;
  const queue = [];
  let isDispatching = false;
  let pollTimer = null;

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  /**
   * 构造技能触发头：同一会话内首次调用时附带 `read_file(SKILL.md)` 指令，已加载后仅输出一行短声明。
   * @param {'island-chat'|'island-screen-sense'|'island-planner'} skillName
   * @param {string} [extraFirstLoadHint]
   * @param {{ forceFirstLoad?: boolean|null }} [opts]
   */
  function buildSkillHeader(skillName, extraFirstLoadHint = '', { forceFirstLoad = null } = {}) {
    const skillPath = SKILL_PATHS[skillName];
    const alreadyLoaded =
      typeof forceFirstLoad === 'boolean'
        ? !forceFirstLoad
        : Boolean(session.conversationId && session.loadedSkills.includes(skillName));
    if (!alreadyLoaded && skillPath) {
      return `[Skill:${skillName}] 请先用 read_file 读取技能规范 ${skillPath}${extraFirstLoadHint}（本会话内后续自动沿用，无需重复读取）。`;
    }
    return `[Skill:${skillName}] 沿用已加载规范直接执行。`;
  }

  function finishTurnCleanup() {
    stopPolling();
    const convId = activeTurn?.conversationId;
    activeTurn = null;
    if (convId) {
      trimTranscriptCache(convId);
    }
  }

  function scheduleNextFromQueue() {
    if (!activeTurn && !isDispatching && queue.length > 0) {
      setImmediate(() => {
        dispatchNext().catch(() => {});
      });
    }
  }

  function pollActiveTurn() {
    if (!activeTurn) {
      stopPolling();
      return;
    }

    const turn = activeTurn;
    if (Date.now() - turn.startedAt > TURN_TIMEOUT_MS) {
      finishTurnCleanup();
      pushStatus({ status: 'error', label: '响应超时', detail: '可在 Harness 主窗口继续查看进度' });
      turn.onError?.('等待回复超时，你可以打开 Harness 主窗口继续查看该会话。', turn);
      scheduleNextFromQueue();
      return;
    }

    const steps = readTranscriptSteps(turn.conversationId);
    if (steps.length === 0) return;

    const relevant = steps.filter((s) => Number(s.step_index) > turn.baselineStepIndex);
    if (relevant.length === 0) return;

    let latestThinking = '';
    let latestContent = '';
    let latestModel = '';
    let latestUsage = null;
    let finishedPlanner = null;
    let terminalError = null;
    let readFilePermissionError = null;

    for (const step of relevant) {
      if (step.type === 'PLANNER_RESPONSE') {
        if (step.model) latestModel = step.model;
        if (typeof step.thinking === 'string' && step.thinking) {
          latestThinking = step.thinking;
        }
        if (Array.isArray(step.tool_calls) && step.tool_calls.length > 0) {
          for (const tc of step.tool_calls) {
            if (!tc?.name) continue;
            const toolKey = `${step.step_index}:${tc.name}`;
            if (!turn.seenTools.has(toolKey)) {
              turn.seenTools.add(toolKey);
              turn.onToolCall?.(tc.name, turn);
            }
          }
        }
        if (typeof step.content === 'string' && step.content.trim()) {
          latestContent = step.content;
        }
        if (step.input_tokens || step.output_tokens) {
          latestUsage = {
            inputTokens: step.input_tokens || 0,
            outputTokens: step.output_tokens || 0,
            cacheReadTokens: step.cache_read_tokens || 0,
          };
        }
        const hasTools = Array.isArray(step.tool_calls) && step.tool_calls.length > 0;
        if (step.status === 'DONE' && !hasTools && typeof step.content === 'string' && step.content.trim()) {
          finishedPlanner = step;
        }
      } else if (step.type === 'ERROR_MESSAGE' && step.error) {
        terminalError = step.error;
      } else if (
        step.type === 'GENERIC' &&
        step.status === 'ERROR' &&
        typeof step.error === 'string' &&
        /permission check failed for read_file/i.test(step.error)
      ) {
        readFilePermissionError = step.error;
      }
    }

    if (latestThinking && latestThinking !== turn.lastThinking) {
      turn.lastThinking = latestThinking;
      turn.onThought?.(latestThinking, latestModel, turn);
    }

    if (latestContent && latestContent !== turn.lastContent) {
      turn.lastContent = latestContent;
      turn.onContentUpdate?.(latestContent, latestModel, latestUsage, turn);
    }

    if (finishedPlanner) {
      finishTurnCleanup();
      pushStatus(IDLE_STATUS);

      if (!readFilePermissionError && turn.skillName) {
        if (turn.isolated) {
          if (
            taskSession.conversationId === turn.conversationId &&
            !taskSession.loadedSkills.includes(turn.skillName)
          ) {
            taskSession.loadedSkills.push(turn.skillName);
          }
        } else {
          session = markSkillLoaded(turn.skillName, turn.modelId);
        }
      }

      turn.onComplete?.(
        {
          content: finishedPlanner.content,
          model: latestModel || turn.sdkModel,
          modelId: turn.modelId,
          mode: turn.mode,
          conversationId: turn.conversationId,
          usage: latestUsage,
          readFilePermissionError,
        },
        turn
      );
      scheduleNextFromQueue();
      return;
    }

    if (terminalError && !latestContent) {
      finishTurnCleanup();
      pushStatus({ status: 'error', label: '执行出错', detail: String(terminalError).slice(0, 48) });
      turn.onError?.(String(terminalError), turn);
      scheduleNextFromQueue();
    }
  }

  async function startConversation(
    modelMeta,
    promptText,
    { isolated = false, kind = 'chat', titleSuffix = '' } = {}
  ) {
    const suffix =
      titleSuffix ||
      (isolated
        ? kind === 'takeover'
          ? `电脑接管（${modelMeta.short}）`
          : `Task 任务（${modelMeta.short}）`
        : `${modelMeta.short} 统一工作台`);
    const title = `Deepseek Island · ${suffix}`;
    const res = await runAgentApi([
      'new-conversation',
      `--model=${modelMeta.sdkFlag}`,
      `--title=${title}`,
      promptText,
    ]);
    const conversationId = res?.response?.newConversation?.conversationId || null;
    if (!conversationId) {
      throw new Error('Harness 未返回会话 ID，请确认 Sidecar 已启用并绑定项目。');
    }
    if (isolated) {
      taskSession = {
        conversationId,
        modelId: modelMeta.id,
        sdkModel: modelMeta.sdkFlag,
        kind,
        loadedSkills: [],
      };
    } else {
      session = saveSessionStore({
        conversationId,
        modelId: modelMeta.id,
        sdkModel: modelMeta.sdkFlag,
        loadedSkills: [],
      });
    }
    return conversationId;
  }

  async function dispatchNext() {
    if (activeTurn || isDispatching || queue.length === 0) return;
    isDispatching = true;
    const job = queue.shift();

    try {
      const modelMeta = resolveModelMeta(job.model || activeModelId);
      const mode = job.mode === 'task' ? 'task' : 'chat';
      const isolated = Boolean(job.isolated);
      activeModelId = modelMeta.id;
      activeChatMode = mode;

      job.onStart?.({ modelMeta, mode });

      let conversationId = null;
      let baselineStepIndex = 0;

      if (isolated) {
        const canReuseTask = Boolean(
          taskSession.conversationId &&
            taskSession.modelId === modelMeta.id &&
            taskSession.sdkModel === modelMeta.sdkFlag &&
            taskSession.kind === job.kind
        );
        if (canReuseTask) {
          const isFirstSkillLoad = Boolean(
            job.skillName && !taskSession.loadedSkills.includes(job.skillName)
          );
          const promptText = job.buildPrompt({ isFirstSkillLoad, isNewConv: false, modelMeta, mode });
          const latestIdx = getLatestStepIndex(taskSession.conversationId);
          baselineStepIndex = latestIdx >= 0 ? latestIdx + 1 : 0;
          try {
            await runAgentApi(['send-message', taskSession.conversationId, promptText]);
            conversationId = taskSession.conversationId;
          } catch {
            clearTranscriptCache(taskSession.conversationId);
            taskSession = { conversationId: null, modelId: null, sdkModel: null, kind: null, loadedSkills: [] };
          }
        }
        if (!conversationId) {
          const promptText = job.buildPrompt({
            isFirstSkillLoad: true,
            isNewConv: true,
            modelMeta,
            mode,
          });
          conversationId = await startConversation(modelMeta, promptText, {
            isolated: true,
            kind: job.kind,
          });
          baselineStepIndex = 0;
        }
      } else {
        const stored = getUnifiedSessionForModel(modelMeta.id);
        if (stored?.conversationId) {
          if (session.conversationId !== stored.conversationId || session.modelId !== modelMeta.id) {
            session = saveSessionStore({
              conversationId: stored.conversationId,
              modelId: modelMeta.id,
              sdkModel: modelMeta.sdkFlag,
              loadedSkills: stored.loadedSkills,
            });
          }
          const isFirstSkillLoad = Boolean(
            job.skillName && !stored.loadedSkills.includes(job.skillName)
          );
          const promptText = job.buildPrompt({ isFirstSkillLoad, isNewConv: false, modelMeta, mode });
          const latestIdx = getLatestStepIndex(stored.conversationId);
          baselineStepIndex = latestIdx >= 0 ? latestIdx + 1 : 0;
          try {
            await runAgentApi(['send-message', stored.conversationId, promptText]);
            conversationId = stored.conversationId;
          } catch {
            // 若原统一会话已在 Harness 侧被清理，无缝重建当前模型的统一主会话并重发
            clearTranscriptCache(stored.conversationId);
            session = resetSessionStore(modelMeta.id);
            conversationId = null;
          }
        }
        if (!conversationId) {
          const promptText = job.buildPrompt({
            isFirstSkillLoad: true,
            isNewConv: true,
            modelMeta,
            mode,
          });
          conversationId = await startConversation(modelMeta, promptText, {
            isolated: false,
            kind: job.kind,
          });
          baselineStepIndex = 0;
        }
      }

      activeTurn = {
        id: job.turnId,
        kind: job.kind,
        isolated,
        skillName: job.skillName || '',
        conversationId,
        modelId: modelMeta.id,
        sdkModel: modelMeta.sdkFlag,
        mode,
        baselineStepIndex,
        startedAt: Date.now(),
        lastThinking: '',
        lastContent: '',
        seenTools: new Set(),
        onThought: job.onThought,
        onToolCall: job.onToolCall,
        onContentUpdate: job.onContentUpdate,
        onComplete: job.onComplete,
        onError: job.onError,
        onCancel: job.onCancel,
      };

      job.onSessionBound?.({ conversationId, modelMeta, mode });

      pollTimer = setInterval(pollActiveTurn, POLL_MS);
      setTimeout(pollActiveTurn, FIRST_POLL_MS);
    } catch (err) {
      pushStatus({
        status: 'error',
        label: '发送失败',
        detail: String(err?.message || '').slice(0, 48),
      });
      job.onError?.(err?.message || '调用 Harness 失败');
      scheduleNextFromQueue();
    } finally {
      isDispatching = false;
    }
  }

  /**
   * 将一个任务回合推入统一主会话串行执行队列。
   */
  function enqueueTurn(job) {
    queue.push(job);
    if (!activeTurn && !isDispatching) {
      dispatchNext().catch(() => {});
    } else if (job.onQueued) {
      job.onQueued(queue.length);
    }
  }

  function setConfig({ model, mode }) {
    if (model) {
      const meta = resolveModelMeta(model);
      activeModelId = meta.id;
    }
    if (mode) {
      activeChatMode = mode === 'task' ? 'task' : 'chat';
    }
  }

  function resetSession() {
    stopPolling();
    const cancelled = activeTurn;
    activeTurn = null;
    while (queue.length > 0) {
      const dropped = queue.shift();
      dropped?.onCancel?.();
    }
    if (cancelled) cancelled.onCancel?.();

    // 仅重置前端隔离的 Task / 电脑接管临时会话；常规对话、识屏与备忘录始终保留统一主会话
    if (taskSession.conversationId) {
      clearTranscriptCache(taskSession.conversationId);
    }
    taskSession = { conversationId: null, modelId: null, sdkModel: null, kind: null, loadedSkills: [] };
    pushStatus(IDLE_STATUS);
  }

  function cancelActiveTurn() {
    if (!activeTurn) return;
    const turn = activeTurn;
    finishTurnCleanup();
    pushStatus({ status: 'idle', label: 'Deepseek', detail: '已停止监听回复' });
    turn.onCancel?.(turn);
    scheduleNextFromQueue();
  }

  function getSnapshot() {
    return {
      activeModel: activeModelId,
      activeMode: activeChatMode,
      activeConversationId: session.conversationId,
      unifiedConversationId: session.conversationId,
      taskConversationId: taskSession.conversationId,
      loadedSkills: session.loadedSkills,
      agentBusy: Boolean(activeTurn) || isDispatching,
      queueLength: queue.length,
    };
  }

  return {
    buildSkillHeader,
    enqueueTurn,
    setConfig,
    resetSession,
    cancelActiveTurn,
    stopPolling,
    getSnapshot,
  };
}
