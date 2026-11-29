import { CAPTURES_DIR, resolveModelMeta } from '../shared/constants.mjs';
import {
  SCHEDULE_HINT_REGEX,
  buildFileAnalysisPrompt,
  buildFileContext,
  extractPlannerPatchFromChat,
  parseScreenAnalysisResponse,
  stripStreamingPlannerPatch,
} from './prompts/chat-parsers.mjs';
import { buildTakeoverPrompt, formatTakeoverToolLabel } from './prompts/takeover-prompt.mjs';

export {
  buildFileAnalysisPrompt,
  parseScreenAnalysisResponse,
  stripStreamingPlannerPatch,
  extractPlannerPatchFromChat,
  buildTakeoverPrompt,
};

/**
 * @layer Host 业务桥接层
 * @porting 通过 `emitAgentEvent` 向 Electron 渲染层发射标准 `agent_event` 流：
 *          `turn_start` | `session_bound` | `thought` | `tool_call` | `content_update` | `screen_options` | `turn_done` | `turn_cancelled` | `error`。
 *          移植到其他 Agent 只需让目标运行时适配上述事件结构与 `isolated`（Chat/识屏走 `false`，Task/接管走 `true`）开关。
 *
 * 创建对话、识屏、文件分析与电脑接管桥接器（托管于 `sessionHub`）。
 * 支持跨模块上下文沿用、对话内 `planner-patch` 抽取同步，以及实时电脑接管标签映射。
 */
export function createAgentBridge({
  sessionHub,
  plannerBridge,
  pushStatus,
  pushNotification,
  emitAgentEvent,
  getUiState,
}) {
  /**
   * 发起一轮识屏意图分析（Skill: `island-screen-sense`）。
   */
  function analyzeScreen(msg) {
    const turnId = String(msg.id || `screen-${Date.now()}`);
    const imagePath = String(msg.imagePath || '').trim();
    const mode = msg.mode === 'task' ? 'task' : 'chat';
    if (!imagePath) return;

    const normalizedPath = imagePath.replace(/\\/g, '/');

    sessionHub.enqueueTurn({
      kind: 'screen_analyze',
      isolated: false,
      turnId,
      model: msg.model || sessionHub.getSnapshot().activeModel,
      mode,
      skillName: 'island-screen-sense',
      buildPrompt: ({ isFirstSkillLoad }) => {
        const header = sessionHub.buildSkillHeader(
          'island-screen-sense',
          ` 并同时用 read_file 读取屏幕截图 ${normalizedPath}`,
          { forceFirstLoad: isFirstSkillLoad }
        );
        return [
          header,
          `截图路径：${normalizedPath}`,
          '请立即 read_file 读图并严格按 island-screen-sense 规范输出唯一 ```json 块。',
        ].join('\n');
      },
      onQueued: (qLen) => {
        emitAgentEvent({
          type: 'thought',
          id: turnId,
          text: `排队等待前序任务（第 ${qLen} 位）…`,
        });
      },
      onStart: ({ modelMeta, mode: activeMode }) => {
        emitAgentEvent({
          type: 'turn_start',
          kind: 'screen_analyze',
          id: turnId,
          modelId: modelMeta.id,
          sdkModel: modelMeta.sdkFlag,
          mode: activeMode,
        });
        pushStatus({
          status: 'thinking',
          label: '识屏分析中…',
          detail: `${modelMeta.short} 正在极速识别当前屏幕…`,
        });
      },
      onSessionBound: ({ conversationId, modelMeta, mode: activeMode }) => {
        emitAgentEvent({
          type: 'session_bound',
          kind: 'screen_analyze',
          id: turnId,
          conversationId,
          modelId: modelMeta.id,
          sdkModel: modelMeta.sdkFlag,
          mode: activeMode,
        });
      },
      onThought: (text, model) => {
        emitAgentEvent({ type: 'thought', id: turnId, text, model });
      },
      onToolCall: (name) => {
        emitAgentEvent({ type: 'tool_call', id: turnId, name });
        pushStatus({
          status: 'tool',
          label: name === 'read_file' ? '正在读取截图…' : `执行 ${name}`,
          toolName: name,
          detail: name === 'read_file' ? 'Harness 正在解析屏幕画面' : `正在调用 ${name}`,
        });
      },
      onComplete: ({ content, model, modelId, conversationId, usage, readFilePermissionError }) => {
        if (readFilePermissionError) {
          const rulePath = CAPTURES_DIR.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/');
          pushStatus({ status: 'error', label: '需放行读图权限', detail: '请在Harness权限 Allow 列表放行临时截图目录' });
          emitAgentEvent({
            type: 'error',
            id: turnId,
            message: `Harness 拒绝了读取截图的权限。请在 Harness 的 Settings → General → Global Permissions → Allow 列表中添加：read_file(${rulePath})（或确认权限预设为 Default / Auto）后重试。`,
          });
          return;
        }

        const result = parseScreenAnalysisResponse(content);
        emitAgentEvent({
          type: 'screen_options',
          id: turnId,
          conversationId,
          model,
          modelId,
          category: result.category,
          summary: result.summary,
          options: result.options,
          parsedOk: result.parsedOk,
          rawText: content,
          usage,
        });

        const uiState = getUiState();
        if (!uiState.hovered && !uiState.pinned && !uiState.inputFocused) {
          pushNotification({
            title: `识屏完成 · ${result.category}`,
            message: `${result.summary}（点击查看 ${result.options.length} 个建议）`,
            type: 'success',
            durationMs: 4200,
            action: 'expand',
          });
        }
      },
      onError: (message) => {
        emitAgentEvent({ type: 'error', id: turnId, message });
      },
      onCancel: () => {
        emitAgentEvent({ type: 'turn_cancelled', id: turnId });
      },
    });
  }

  /**
   * 发起常规对话 / 执行识屏建议 / 执行电脑接管任务，共享统一主会话并支持跨模块同步。
   */
  function submitChat(msg) {
    const turnId = String(msg.id || `turn-${Date.now()}`);
    const text = String(msg.text || '').trim();
    const takeover = msg.takeover && msg.takeover.active ? msg.takeover : null;
    const mode = takeover ? 'task' : msg.mode === 'task' ? 'task' : 'chat';
    const reuseConversation = Boolean(msg.reuseConversation);
    const files = Array.isArray(msg.files) ? msg.files : [];
    const attachmentContext = files.length > 0 ? ['本条消息附带的文件：', buildFileContext(files)] : [];
    if (!text) return;

    const skillName = takeover ? null : 'island-chat';
    const isolated = Boolean(takeover || (mode === 'task' && !reuseConversation));

    sessionHub.enqueueTurn({
      kind: takeover ? 'takeover' : 'chat',
      isolated,
      turnId,
      model: msg.model || sessionHub.getSnapshot().activeModel,
      mode,
      skillName,
      buildPrompt: ({ isFirstSkillLoad }) => {
        if (takeover) {
          return [buildTakeoverPrompt({ text, takeover }), ...attachmentContext].join('\n');
        }
        const header = sessionHub.buildSkillHeader('island-chat', '', {
          forceFirstLoad: isFirstSkillLoad,
        });
        const modeTag =
          mode === 'task'
            ? '模式：Task（可执行工作区工程任务）'
            : '模式：Chat（极简直接作答，严禁修改工作区文件）';
        const lines = [header, modeTag];
        if (reuseConversation) {
          lines.push('上下文：直接结合同会话前文刚刚识别的屏幕内容作答，无需重新读图。');
        }
        if (SCHEDULE_HINT_REGEX.test(text) && plannerBridge) {
          const compactIdx = plannerBridge.getCompactIndex();
          if (compactIdx && compactIdx !== '（空）') {
            lines.push('当前已有日程索引（若用户顺手调整日程可按此 id 输出 planner-patch）：', compactIdx);
          }
        }
        lines.push(...attachmentContext, `用户需求：${text}`);
        return lines.join('\n');
      },
      onQueued: (qLen) => {
        emitAgentEvent({
          type: 'thought',
          id: turnId,
          text: `排队等待前序任务（第 ${qLen} 位）…`,
        });
      },
      onStart: ({ modelMeta, mode: activeMode }) => {
        emitAgentEvent({
          type: 'turn_start',
          kind: takeover ? 'takeover' : 'chat',
          id: turnId,
          modelId: modelMeta.id,
          sdkModel: modelMeta.sdkFlag,
          mode: activeMode,
        });
        if (takeover) {
          const schemeText = takeover.scheme === 'mouse' ? '鼠标接管执行中…' : '无障碍接管执行中…';
          pushStatus({
            status: 'tool',
            label: schemeText,
            detail: `${modelMeta.short} 正在通过 ${takeover.scheme === 'mouse' ? '物理键鼠' : 'agent-desktop UIA'} 操控窗口…`,
          });
        } else {
          pushStatus({
            status: 'thinking',
            label: `${modelMeta.short} 思考中…`,
            detail: `${modelMeta.name} (${activeMode === 'task' ? 'Task' : 'Chat'}) 正在处理…`,
          });
        }
      },
      onSessionBound: ({ conversationId, modelMeta, mode: activeMode }) => {
        emitAgentEvent({
          type: 'session_bound',
          kind: 'chat',
          id: turnId,
          conversationId,
          modelId: modelMeta.id,
          sdkModel: modelMeta.sdkFlag,
          mode: activeMode,
        });
      },
      onThought: (thoughtText, model) => {
        emitAgentEvent({ type: 'thought', id: turnId, text: thoughtText, model });
      },
      onToolCall: (name) => {
        const label = takeover ? formatTakeoverToolLabel(name) : `执行 ${name}`;
        emitAgentEvent({ type: 'tool_call', id: turnId, name, label });
        pushStatus({
          status: 'tool',
          label,
          toolName: name,
          detail: takeover ? `电脑接管 · ${label}` : `Harness 正在调用 ${name}`,
        });
      },
      onContentUpdate: (content, model, usage) => {
        const display = stripStreamingPlannerPatch(content);
        if (!display) return;
        emitAgentEvent({
          type: 'content_update',
          id: turnId,
          text: display,
          model,
          usage,
        });
      },
      onComplete: ({ content, model, modelId, mode: activeMode, conversationId, usage }) => {
        let finalText = content;
        const extracted = extractPlannerPatchFromChat(content);
        if (extracted.patch && plannerBridge) {
          const applied = plannerBridge.applyExternalPatch(extracted.patch, 'chat', {
            conversationId,
            modelId,
          });
          finalText = extracted.cleanText
            ? `${extracted.cleanText}\n\n> 📅 **已同步至时间规划**：${applied.summary}`
            : `> 📅 **已同步至时间规划**：${applied.summary}`;
        }

        emitAgentEvent({
          type: 'turn_done',
          id: turnId,
          text: finalText,
          model,
          modelId,
          mode: activeMode,
          conversationId,
          usage,
        });

        const uiState = getUiState();
        if (!uiState.hovered && !uiState.pinned && !uiState.inputFocused) {
          const preview = String(finalText || '').replace(/\s+/g, ' ').trim().slice(0, 48);
          const modelMeta = resolveModelMeta(modelId);
          pushNotification({
            title: `${modelMeta.name} 已回复`,
            message: preview || '悬停或点击灵动岛查看完整内容',
            type: 'success',
            durationMs: 4000,
            action: 'expand',
          });
        }
      },
      onError: (message) => {
        emitAgentEvent({ type: 'error', id: turnId, message });
      },
      onCancel: () => {
        emitAgentEvent({ type: 'turn_cancelled', id: turnId });
      },
    });
  }

  /**
   * 发起拖入文件「读取思考」分析（Skill: `island-chat`），统一托管于单一主会话并自动调用 `read_file`。
   */
  function analyzeFiles(msg) {
    const turnId = String(msg.id || `files-${Date.now()}`);
    const files = Array.isArray(msg.files) ? msg.files.filter(Boolean) : [];
    const mode = msg.mode === 'task' ? 'task' : 'chat';
    if (files.length === 0) return;

    sessionHub.enqueueTurn({
      kind: 'chat',
      isolated: mode === 'task',
      turnId,
      model: msg.model || sessionHub.getSnapshot().activeModel,
      mode,
      skillName: 'island-chat',
      buildPrompt: ({ isFirstSkillLoad }) => {
        const header = sessionHub.buildSkillHeader('island-chat', '', {
          forceFirstLoad: isFirstSkillLoad,
        });
        return buildFileAnalysisPrompt({ files, mode, skillHeader: header });
      },
      onQueued: (qLen) => {
        emitAgentEvent({
          type: 'thought',
          id: turnId,
          text: `排队等待前序任务（第 ${qLen} 位）…`,
        });
      },
      onStart: ({ modelMeta, mode: activeMode }) => {
        emitAgentEvent({
          type: 'turn_start',
          kind: 'chat',
          id: turnId,
          modelId: modelMeta.id,
          sdkModel: modelMeta.sdkFlag,
          mode: activeMode,
        });
        pushStatus({
          status: 'thinking',
          label: `${modelMeta.short} 读取中…`,
          detail: `${modelMeta.name} 正在读取并思考拖入的 ${files.length} 项文件`,
        });
      },
      onSessionBound: ({ conversationId, modelMeta, mode: activeMode }) => {
        emitAgentEvent({
          type: 'session_bound',
          kind: 'chat',
          id: turnId,
          conversationId,
          modelId: modelMeta.id,
          sdkModel: modelMeta.sdkFlag,
          mode: activeMode,
        });
      },
      onThought: (thoughtText, model) => {
        emitAgentEvent({ type: 'thought', id: turnId, text: thoughtText, model });
      },
      onToolCall: (name) => {
        emitAgentEvent({ type: 'tool_call', id: turnId, name });
        pushStatus({
          status: 'tool',
          label: name === 'read_file' ? '正在读取文件…' : `执行 ${name}`,
          toolName: name,
          detail: name === 'read_file' ? 'Harness 正在解析拖入文件' : `正在调用 ${name}`,
        });
      },
      onContentUpdate: (content, model, usage) => {
        const display = stripStreamingPlannerPatch(content);
        if (!display) return;
        emitAgentEvent({
          type: 'content_update',
          id: turnId,
          text: display,
          model,
          usage,
        });
      },
      onComplete: ({ content, model, modelId, mode: activeMode, conversationId, usage, readFilePermissionError }) => {
        if (readFilePermissionError) {
          const rulePath = CAPTURES_DIR.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/');
          pushStatus({ status: 'error', label: '需放行读文件权限', detail: '请在Harness权限 Allow 列表放行 captures 缓存目录' });
          emitAgentEvent({
            type: 'error',
            id: turnId,
            message: `Harness 拒绝读取暂存文件。请在 Settings → General → Global Permissions → Allow 添加 \`read_file(${rulePath})\` 后重试。`,
          });
          return;
        }

        let finalText = content;
        const extracted = extractPlannerPatchFromChat(content);
        if (extracted.patch && plannerBridge) {
          const applied = plannerBridge.applyExternalPatch(extracted.patch, 'chat', {
            conversationId,
            modelId,
          });
          finalText = extracted.cleanText
            ? `${extracted.cleanText}\n\n> 📅 **已同步至时间规划**：${applied.summary}`
            : `> 📅 **已同步至时间规划**：${applied.summary}`;
        }

        emitAgentEvent({
          type: 'turn_done',
          id: turnId,
          text: finalText,
          model,
          modelId,
          mode: activeMode,
          conversationId,
          usage,
        });

        const uiState = getUiState();
        if (!uiState.hovered && !uiState.pinned && !uiState.inputFocused) {
          const preview = String(finalText || '').replace(/\s+/g, ' ').trim().slice(0, 48);
          const modelMeta = resolveModelMeta(modelId);
          pushNotification({
            title: `${modelMeta.name} 文件解读完成`,
            message: preview || '悬停或点击灵动岛查看完整解读结果',
            type: 'success',
            durationMs: 4000,
            action: 'expand',
          });
        }
      },
      onError: (message) => {
        emitAgentEvent({ type: 'error', id: turnId, message });
      },
      onCancel: () => {
        emitAgentEvent({ type: 'turn_cancelled', id: turnId });
      },
    });
  }

  return {
    analyzeScreen,
    analyzeFiles,
    submitChat,
    setConfig: (cfg) => sessionHub.setConfig(cfg),
    resetChat: () => sessionHub.resetSession(),
    cancelTurn: () => sessionHub.cancelActiveTurn(),
    stopPolling: () => sessionHub.stopPolling(),
    getSnapshot: () => sessionHub.getSnapshot(),
  };
}
