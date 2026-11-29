/**
 * 外部文件拖入灵动岛双区感应与分流控制器：
 * - 左侧分区：「文件托盘」暂存与跨窗原生拖出接力；
 * - 右侧分区：「读取思考」经 drop-stage 复制入预授权目录并交由 Harness 解读。
 */
(function initDropzoneModule(global) {
  function attachDropzoneController({
    islandEl,
    dropzoneSplitEl,
    dropZoneShelfEl,
    dropZoneDeepseekEl,
    getState,
    setMode,
    computeRestMode,
    computeOpenMode,
    getModeRect,
    setMenuOpen,
    setModelMenuOpen,
    setPlannerSplitOpen,
    setPlannerDraftMode,
    setHasConversation,
    clearToastState,
    reportTargetPill,
    appendUserMessage,
    createAssistantTurn,
    setStreamingState,
    scrollFeedToBottom,
    renderMarkdown,
  }) {
    let isExternalDragOver = false;
    let dragDepth = 0;
    let dragWatchdogTimer = null;
    let modeBeforeDrag = null;
    let activeDropAction = null;

    function hasDraggedFiles(e) {
      const types = e?.dataTransfer?.types;
      return Boolean(types && Array.from(types).includes('Files'));
    }

    function setActiveDropAction(action) {
      const normalized = action === 'shelf' || action === 'deepseek' ? action : null;
      if (normalized === activeDropAction) return;
      activeDropAction = normalized;
      dropzoneSplitEl?.classList.toggle('has-active', Boolean(normalized));
      dropZoneShelfEl?.classList.toggle('is-over', normalized === 'shelf');
      dropZoneDeepseekEl?.classList.toggle('is-over', normalized === 'deepseek');
    }

    function resolveDropAction(e) {
      const card = e?.target?.closest?.('[data-drop-action]');
      if (card?.dataset?.dropAction === 'shelf' || card?.dataset?.dropAction === 'deepseek') {
        return card.dataset.dropAction;
      }
      const rect = islandEl.getBoundingClientRect();
      if (rect.width > 0 && Number.isFinite(e?.clientX)) {
        return e.clientX < rect.left + rect.width / 2 ? 'shelf' : 'deepseek';
      }
      return activeDropAction || 'shelf';
    }

    function clearExternalDragUi(restore = true) {
      if (dragWatchdogTimer) {
        clearTimeout(dragWatchdogTimer);
        dragWatchdogTimer = null;
      }
      isExternalDragOver = false;
      dragDepth = 0;
      setActiveDropAction(null);
      global.dshIsland?.setDragActive(false);
      if (restore && getState().currentMode === 'dropzone') {
        const fallback = modeBeforeDrag && modeBeforeDrag !== 'dropzone' ? modeBeforeDrag : computeRestMode();
        setMode(fallback, { glow: 0.25 });
      }
      modeBeforeDrag = null;
    }

    function bumpDragWatchdog() {
      if (dragWatchdogTimer) clearTimeout(dragWatchdogTimer);
      dragWatchdogTimer = setTimeout(() => {
        dragWatchdogTimer = null;
        clearExternalDragUi(true);
      }, 900);
    }

    document.addEventListener('dragenter', (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      bumpDragWatchdog();
      if (!isExternalDragOver) {
        isExternalDragOver = true;
        modeBeforeDrag = getState().currentMode;
        clearToastState();
        global.dshIsland?.setDragActive(true);
        setMode('dropzone', { glow: 0.65, pulseLogo: true });
      }
      setActiveDropAction(resolveDropAction(e));
    });

    document.addEventListener('dragover', (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      bumpDragWatchdog();
      setActiveDropAction(resolveDropAction(e));
    });

    document.addEventListener('dragleave', () => {
      if (!isExternalDragOver) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        clearExternalDragUi(true);
      }
    });

    document.addEventListener('drop', async (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      const action = resolveDropAction(e);
      const droppedPaths = Array.from(e.dataTransfer?.files || [])
        .map((file) => global.dshIsland?.getPathForFile(file))
        .filter(Boolean);

      clearExternalDragUi(false);

      if (droppedPaths.length === 0) {
        const fallback = modeBeforeDrag && modeBeforeDrag !== 'dropzone' ? modeBeforeDrag : computeRestMode();
        setMode(fallback, { glow: 0.22 });
        return;
      }

      const ui = getState();

      if (action === 'deepseek') {
        setModelMenuOpen(false);
        setPlannerSplitOpen(false);
        setPlannerDraftMode(false);
        setHasConversation(true);
        setMenuOpen(true);

        reportTargetPill(getModeRect('conversation'));
        setMode('conversation', { glow: 0.56, pulseLogo: true });

        const firstBase = droppedPaths[0].split(/[\\/]/).filter(Boolean).pop() || droppedPaths[0];
        const userLabel =
          droppedPaths.length === 1
            ? `📎 读取思考：${firstBase}`
            : `📎 读取思考：${firstBase} 等 ${droppedPaths.length} 项`;
        const turnId = `files-${Date.now()}`;

        appendUserMessage(userLabel);
        const turn = createAssistantTurn(turnId, ui.activeModel.name, ui.activeChatMode);
        setStreamingState(true);

        const res = await global.dshIsland?.analyzeDroppedFiles({
          id: turnId,
          paths: droppedPaths,
          model: ui.activeModel.id,
          mode: ui.activeChatMode,
        });

        if (!res?.ok) {
          turn.body.classList.add('error');
          turn.body.innerHTML = renderMarkdown(res?.error || '文件读取启动失败，请重试', false);
          setStreamingState(false);
          scrollFeedToBottom();
        }
        return;
      }

      setMenuOpen(true);
      const openMode = computeOpenMode();
      reportTargetPill(getModeRect(openMode));
      setMode(openMode, { glow: 0.5, pulseLogo: true });
      const { width, height } = getModeRect(openMode);
      await global.dshIsland?.shelfAddFiles({
        paths: droppedPaths,
        openPanel: true,
        dockTarget: { width, height },
      });
    });
  }

  global.attachDropzoneController = attachDropzoneController;
})(window);
