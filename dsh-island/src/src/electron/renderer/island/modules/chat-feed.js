/**
 * 灵动岛主窗口「对话流与识屏意图卡片」独立控制器。
 * 负责维护 `turnMap`、Markdown 流式渲染、识屏选项联动及 `onAgentEvent` 全事件调度。
 */
window.createChatFeedController = function createChatFeedController({
  chatFeedEl,
  composerFormEl,
  composerSendEl,
  expGreetingEl,
  statusPillTextEl,
  escapeHtml,
  renderMarkdown,
  getActiveModel,
  getActiveChatMode,
  selectChatMode,
  getUiFlags,
  setMenuOpen,
  setModelMenuOpen,
  setMode,
  gentlePulse,
  formatModeStatusBadge,
  onResetConversation,
}) {
  const MAX_CHAT_ROWS = 40;
  const turnMap = new Map();
  let isStreaming = false;
  let hasConversation = false;

  function formatModelLabel(modelName) {
    const name = String(modelName || '').trim();
    const match = /^(?:deepseek(?:[-\s]+\d+)?[-\s]+)?(hydrogen|neon|carbon)(?:[-\s]+(low|medium|high))?$/i.exec(name);
    if (!match) return name;

    const family = match[1].toLowerCase();
    const defaultTier = { hydrogen: 'low', neon: 'medium', carbon: 'high' };
    const tier = match[2]?.toLowerCase() || defaultTier[family];
    return `${family[0].toUpperCase() + family.slice(1)} ${tier[0].toUpperCase() + tier.slice(1)}`;
  }

  function trimChatFeed() {
    while (chatFeedEl.childElementCount > MAX_CHAT_ROWS) {
      const oldest = chatFeedEl.firstElementChild;
      if (!oldest) break;
      if (oldest.dataset.turnId) {
        // 被裁掉的那一轮如果还在打字，必须停掉它的 rAF，否则会一直空转。
        turnMap.get(oldest.dataset.turnId)?.typewriter?.destroy();
        turnMap.delete(oldest.dataset.turnId);
      }
      oldest.remove();
    }
  }

  function scrollFeedToBottom() {
    chatFeedEl.scrollTop = chatFeedEl.scrollHeight;
  }

  function appendUserMessage(text) {
    const row = document.createElement('div');
    row.className = 'msg-row user';
    const bubble = document.createElement('div');
    bubble.className = 'msg-user-bubble';
    bubble.textContent = text;
    row.appendChild(bubble);
    chatFeedEl.appendChild(row);
    trimChatFeed();
    scrollFeedToBottom();
  }

  function createAssistantTurn(turnId, modelName, chatMode) {
    const row = document.createElement('div');
    row.className = 'msg-row assistant';
    row.dataset.turnId = turnId;

    const head = document.createElement('div');
    head.className = 'msg-assistant-head';
    const logo = chatMode === 'task' ? 'harness-logo' : 'deepseek-sparkle';
    head.innerHTML = `
      <svg class="deepseek-svg msg-avatar" viewBox="0 0 100 100" aria-hidden="true">
        <use href="#${logo}" />
      </svg>
      <span class="msg-meta">${escapeHtml(formatModelLabel(modelName))}</span>
    `;

    const metaEl = head.querySelector('.msg-meta');

    const body = document.createElement('div');
    body.className = 'msg-assistant-body';
    body.innerHTML = '<span class="stream-cursor"></span>';

    row.appendChild(head);
    row.appendChild(body);
    chatFeedEl.appendChild(row);
    trimChatFeed();
    scrollFeedToBottom();

    // 打字机：让整块到达的回复也有逐字浮现的节奏。
    // 每帧渲染已揭示的子串，因此 Markdown 格式在中途也是正确的。
    const typewriter =
      typeof window.createIslandTypewriter === 'function'
        ? window.createIslandTypewriter(body, {
            render: (text, streaming) => renderMarkdown(text, streaming),
            onFrame: () => scrollFeedToBottom(),
          })
        : null;

    const record = { kind: 'chat', row, metaEl, body, text: '', typewriter };
    turnMap.set(turnId, record);
    return record;
  }

  function createScreenSenseCard(turnId, modelName) {
    const row = document.createElement('div');
    row.className = 'msg-row assistant';
    row.dataset.turnId = turnId;

    const card = document.createElement('div');
    card.className = 'screen-sense-card';
    card.innerHTML = `
      <div class="screen-sense-header">
        <div class="screen-thumb-wrap">
          <img class="screen-thumb" alt="当前屏幕缩略图" style="display:none" />
        </div>
        <div class="screen-sense-info">
          <div class="screen-sense-meta-row">
            <span class="screen-category-tag">识屏助手</span>
            <span class="msg-meta">${escapeHtml(formatModelLabel(modelName))}</span>
            <span class="msg-activity-chip active">正在截屏…</span>
          </div>
          <div class="screen-sense-summary">正在捕获当前屏幕画面并交由 Harness 识别…</div>
        </div>
      </div>
      <div class="screen-options-list">
        <div class="screen-skeleton-item"></div>
        <div class="screen-skeleton-item"></div>
        <div class="screen-skeleton-item"></div>
      </div>
    `;

    row.appendChild(card);
    chatFeedEl.appendChild(row);
    trimChatFeed();
    scrollFeedToBottom();

    const record = {
      kind: 'screen_analyze',
      row,
      card,
      thumbEl: card.querySelector('.screen-thumb'),
      categoryEl: card.querySelector('.screen-category-tag'),
      metaEl: card.querySelector('.msg-meta'),
      chip: card.querySelector('.msg-activity-chip'),
      summaryEl: card.querySelector('.screen-sense-summary'),
      optionsEl: card.querySelector('.screen-options-list'),
    };
    turnMap.set(turnId, record);
    return record;
  }

  async function executeScreenOption(opt, btnEl, listEl) {
    if (!opt || isStreaming) return;
    listEl.classList.add('has-selection');
    listEl.querySelectorAll('.screen-option-btn').forEach((el) => {
      el.classList.toggle('selected', el === btnEl);
    });

    const activeModel = getActiveModel();
    if (opt.mode === 'planner') {
      appendUserMessage(opt.title);
      const turnId = `planner-link-${Date.now()}`;
      const turn = createAssistantTurn(turnId, activeModel.name, 'planner');
      turn.body.innerHTML = renderMarkdown('已复用当前统一会话的屏幕画面，正在提取日程并同步至时间规划视窗…', false);
      scrollFeedToBottom();
      await window.dshIsland?.plannerAddManual({ text: opt.prompt, source: 'screen-reuse' });
      return;
    }

    const nextMode = opt.mode === 'task' ? 'task' : 'chat';
    if (nextMode !== getActiveChatMode()) selectChatMode(nextMode);

    const followTurnId = `turn-${Date.now()}`;
    appendUserMessage(opt.title);
    createAssistantTurn(followTurnId, activeModel.name, nextMode);
    setStreamingState(true);

    await window.dshIsland?.submitPrompt({
      id: followTurnId,
      mode: nextMode,
      model: activeModel.id,
      text: opt.prompt,
      reuseConversation: true,
    });
  }

  function renderScreenOptions(record, ev) {
    record.categoryEl.textContent = ev.category || '识屏';
    record.summaryEl.classList.remove('error');
    record.summaryEl.textContent = ev.summary || '已识别屏幕内容，请选择下一步操作';
    record.chip.classList.remove('active');
    record.chip.textContent = `已生成 ${(ev.options || []).length} 个建议`;

    record.optionsEl.innerHTML = '';
    record.optionsEl.classList.remove('has-selection');

    for (const opt of ev.options || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'screen-option-btn';
      const modeLabel = opt.mode === 'task' ? 'Task' : opt.mode === 'planner' ? '日程' : 'Chat';
      btn.innerHTML = `
        <span class="screen-opt-text">
          <span class="screen-opt-title">${escapeHtml(opt.title)}</span>
          ${opt.desc ? `<span class="screen-opt-desc">${escapeHtml(opt.desc)}</span>` : ''}
        </span>
        <span class="screen-opt-right">
          <span class="screen-opt-mode">${modeLabel}</span>
          <svg class="screen-opt-arrow" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 12h14"/>
            <path d="M13 6l6 6-6 6"/>
          </svg>
        </span>
      `;
      btn.addEventListener('click', () => executeScreenOption(opt, btn, record.optionsEl));
      record.optionsEl.appendChild(btn);
    }

    scrollFeedToBottom();
  }

  async function triggerScreenSense() {
    if (isStreaming) {
      gentlePulse(0.04, 0.25);
      return;
    }
    setModelMenuOpen(false);

    // 先问 Host 有没有视觉能力。没有就直接弹引导卡，不建轮次、不切视图，
    // 免得界面上留下一个永远不会完成的空识屏卡片。
    const hasVision = await window.dshIsland?.probeVision?.();
    if (hasVision === false) {
      gentlePulse(0.04, 0.25);
      window.islandVisionGuard?.show();
      // 引导卡住在对话流里；show() 会把它插入并让容器可见。
      // 这里不要再调 setMode，否则会把刚切过去的 conversation 覆盖回 expanded。
      return;
    }

    setMenuOpen(true);
    ensureConversationVisible();

    const activeModel = getActiveModel();
    const turnId = `screen-${Date.now()}`;
    const record = createScreenSenseCard(turnId, activeModel.name);
    setStreamingState(true);

    const res = await window.dshIsland?.captureAndAnalyzeScreen({
      id: turnId,
      model: activeModel.id,
      mode: getActiveChatMode(),
    });

    if (!res || !res.ok) {
      setStreamingState(false);
      // 探测通过但截图前又发现没能力：整张轮次卡片撤掉，改弹引导卡。
      if (res?.code === 'missing-vision') {
        turnMap.delete(turnId);
        record.row?.remove();
        if (turnMap.size === 0) hasConversation = false;
        window.islandVisionGuard?.show();
        return;
      }
      record.chip.classList.remove('active');
      record.chip.textContent = '截屏失败';
      record.summaryEl.classList.add('error');
      record.summaryEl.textContent = res?.error || '无法捕获当前屏幕画面，请重试。';
      record.optionsEl.innerHTML = '';
      return;
    }

    if (res.previewDataUrl && record.thumbEl) {
      record.thumbEl.src = res.previewDataUrl;
      record.thumbEl.style.display = 'block';
    }
    record.chip.textContent = 'Harness 正在识别屏幕…';
    record.summaryEl.textContent = '已发送当前屏幕至 Harness，正在分析意图并整理选项…';
  }

  /**
   * 保证对话流可见。引导卡这类不走 agent 事件的内容需要它，
   * 否则会被插进一个 0×0 的隐藏容器。
   *
   * 判据看实际视图而不是 hasConversation：标志位可能已经为 true，
   * 但用户被「返回主岛」切回了 expanded，此时对话流仍然隐藏。
   */
  function ensureConversationVisible() {
    hasConversation = true;
    setMode('conversation', { glow: 0.3 });
    scrollFeedToBottom();
  }

  function setStreamingState(streaming) {
    isStreaming = Boolean(streaming);
    composerFormEl.classList.toggle('is-streaming', isStreaming);
    composerSendEl.title = isStreaming ? '停止监听' : '发送 (Enter)';
  }

  function resetConversation() {
    hasConversation = false;
    // 清空对话前停掉所有还在打字的轮次，避免 rAF 指向已移除的节点。
    for (const record of turnMap.values()) record?.typewriter?.destroy();
    turnMap.clear();
    chatFeedEl.innerHTML = '';
    setStreamingState(false);
    window.dshIsland?.newChat();
    expGreetingEl.textContent = 'Harness, 随时待命';
    statusPillTextEl.textContent = formatModeStatusBadge();
    const { isHovered, isPinned, isInputFocused } = getUiFlags();
    if (isHovered || isPinned || isInputFocused) {
      setMode('expanded', { glow: 0.35, pulseLogo: true });
    }
    onResetConversation?.();
  }

  function handleAgentEvent(ev) {
    if (!ev || !ev.type) return;
    const turn = ev.id ? turnMap.get(ev.id) : null;
    if (ev.model && turn?.metaEl) turn.metaEl.textContent = formatModelLabel(ev.model);

    if (ev.type === 'turn_start') {
      setStreamingState(true);
      if (turn?.kind === 'screen_analyze') {
        turn.chip.textContent = '正在读取截图…';
        turn.chip.classList.add('active');
      }
    } else if (ev.type === 'vision_guard') {
      // 识屏前置条件不满足：渲染引导卡，不要伪造一个空的识屏轮。
      setStreamingState(false);
      if (turn) {
        turn.chip.classList.remove('active');
        turn.chip.textContent = '需要视觉插件';
        turn.summaryEl.textContent = '尚未安装识图插件。';
        turn.optionsEl.innerHTML = '';
      }
      window.islandVisionGuard?.show();
      ensureConversationVisible();
    } else if (ev.type === 'session_bound' && turn?.kind === 'screen_analyze') {
      turn.chip.textContent = 'Harness 正在识屏…';
    } else if (ev.type === 'thought' && turn?.kind === 'screen_analyze') {
      const snippet = String(ev.text || '').replace(/\s+/g, ' ').trim().slice(-24);
      turn.chip.textContent = snippet ? `思考: ${snippet}` : '思考中…';
    } else if (ev.type === 'tool_call' && turn?.kind === 'screen_analyze') {
      turn.chip.textContent = ev.name === 'read_file' ? '已读取屏幕截图' : ev.label || `调用 ${ev.name}`;
      turn.chip.classList.add('active');
    } else if (ev.type === 'screen_options') {
      setStreamingState(false);
      if (turn && turn.kind === 'screen_analyze') renderScreenOptions(turn, ev);
    } else if (ev.type === 'content_update' && turn && turn.kind !== 'screen_analyze') {
      turn.text = ev.text || '';
      // 交给打字机：文本变长就继续往下打，变短/被替换则从头再来。
      if (turn.typewriter) turn.typewriter.setTarget(turn.text);
      else turn.body.innerHTML = renderMarkdown(turn.text, true);
    } else if (ev.type === 'turn_done') {
      setStreamingState(false);
      if (turn && turn.kind !== 'screen_analyze') {
        const finalText = ev.text || turn.text || '（无输出内容）';
        turn.text = finalText;
        // 关键：不直接整段替换，而是把最终文本交给打字机把剩下的打完，
        // 否则前面辛苦打出来的节奏会在收尾这一瞬间被"啪"地覆盖掉。
        if (turn.typewriter) turn.typewriter.complete(finalText);
        else turn.body.innerHTML = renderMarkdown(finalText, false);
        scrollFeedToBottom();
      }
    } else if (ev.type === 'turn_cancelled') {
      setStreamingState(false);
      if (turn) {
        if (turn.kind === 'screen_analyze') {
          turn.summaryEl.textContent = '已停止本次识屏分析。';
          turn.optionsEl.innerHTML = '';
          turn.chip.classList.remove('active');
          turn.chip.textContent = '已停止';
        } else {
          if (turn.typewriter) {
            turn.typewriter.setTarget(turn.text || '已停止监听本次回复。');
            turn.typewriter.flush();
          } else {
            turn.body.innerHTML = renderMarkdown(turn.text || '已停止监听本次回复。', false);
          }
        }
      }
    } else if (ev.type === 'error') {
      setStreamingState(false);
      if (turn) {
        if (turn.kind === 'screen_analyze') {
          turn.summaryEl.classList.add('error');
          turn.summaryEl.textContent = ev.message || '识屏分析失败，请重试';
          turn.optionsEl.innerHTML = '';
          turn.chip.classList.remove('active');
          turn.chip.textContent = '出错';
        } else {
          turn.body.classList.add('error');
          // 出错要立刻看到原因，不走打字机。
          if (turn.typewriter) turn.typewriter.destroy();
          turn.body.innerHTML = renderMarkdown(ev.message || '调用 Harness 出错', false);
        }
        scrollFeedToBottom();
      }
    }
  }

  return {
    isStreaming: () => isStreaming,
    hasConversation: () => hasConversation,
    setHasConversation: (v) => {
      hasConversation = Boolean(v);
    },
    setStreamingState,
    appendUserMessage,
    ensureConversationVisible,
    createAssistantTurn,
    scrollFeedToBottom,
    triggerScreenSense,
    resetConversation,
    handleAgentEvent,
  };
};
