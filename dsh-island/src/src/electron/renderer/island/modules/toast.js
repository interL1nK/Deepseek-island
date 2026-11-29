/**
 * 灵动岛 2.8 秒自适应通知胶囊控制器。
 * 仅保留左侧 Logo 外圈环形倒计时，移除悬停暂停与底部直线进度条。
 */
(function initToastModule(global) {
  const TOAST_CIRCUMFERENCE = 106.8;
  const TOAST_DURATION_MS = 2800;
  const TOAST_TYPE_META = {
    info: { status: 'thinking', tag: '通知' },
    success: { status: 'success', tag: '完成' },
    warning: { status: 'tool', tag: '提醒' },
    error: { status: 'error', tag: '异常' },
  };

  function createToastController({
    shellEl,
    islandEl,
    viewToastEl,
    toastTitleEl,
    toastTypeTagEl,
    toastMsgEl,
    toastRingFgEl,
    toastCloseBtnEl,
    getUiState,
    setMode,
    gentlePulse,
    computeRestMode,
  }) {
    let toastTimer = null;
    const state = {
      active: false,
      totalMs: TOAST_DURATION_MS,
      action: 'expand',
      type: 'info',
    };

    function clear() {
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      state.active = false;
      global.dshIsland?.setToastState(false);
    }

    function dismiss() {
      const ui = getUiState();
      clear();
      islandEl.dataset.status = ui.lastStatus.status;
      shellEl.dataset.status = ui.lastStatus.status;
      if (!ui.isMenuOpen && !ui.isPinned && !ui.isInputFocused && !ui.isModelMenuOpen && !ui.isHarnessWinMenuOpen) {
        setMode(computeRestMode(), { glow: 0.22 });
      }
    }

    function startCountdown(ms) {
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      const safeMs = Math.max(1000, Math.round(ms));

      toastRingFgEl.style.transition = 'none';
      toastRingFgEl.style.strokeDashoffset = '0';
      void toastRingFgEl.getBoundingClientRect();

      toastRingFgEl.style.transition = `stroke-dashoffset ${safeMs}ms linear`;
      toastRingFgEl.style.strokeDashoffset = String(TOAST_CIRCUMFERENCE);

      toastTimer = setTimeout(() => {
        toastTimer = null;
        dismiss();
      }, safeMs);
    }

    function show({ title, message, type = 'info', action = 'expand' }) {
      const ui = getUiState();
      const safeType = TOAST_TYPE_META[type] ? type : 'info';
      const typeMeta = TOAST_TYPE_META[safeType];

      if (viewToastEl) viewToastEl.dataset.toastType = safeType;
      if (toastTypeTagEl) toastTypeTagEl.textContent = typeMeta.tag;
      toastTitleEl.textContent = title || 'Deepseek Island';
      toastMsgEl.textContent = message || '收到一条灵动岛通知';

      if (ui.isMenuOpen || ui.isPinned || ui.isInputFocused || ui.isModelMenuOpen || ui.isHarnessWinMenuOpen) {
        return;
      }

      islandEl.dataset.status = typeMeta.status;
      shellEl.dataset.status = typeMeta.status;

      state.active = true;
      state.totalMs = TOAST_DURATION_MS;
      state.action = typeof action === 'string' && action ? action : 'expand';
      state.type = safeType;
      global.dshIsland?.setToastState(true);

      if (ui.currentMode === 'toast') {
        gentlePulse(0.04, 0.35);
      } else {
        setMode('toast', { glow: 0.55, pulseLogo: true });
      }

      startCountdown(TOAST_DURATION_MS);
    }

    toastCloseBtnEl?.addEventListener('click', (e) => {
      e.stopPropagation();
      dismiss();
    });

    return {
      show,
      clear,
      dismiss,
      getAction: () => state.action,
    };
  }

  global.createToastController = createToastController;
})(window);
