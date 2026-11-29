/**
 * 灵动岛主窗口底栏「时间规划进度条 + 分裂录入开关」轻量控制器。
 */
window.createPlannerMiniController = function createPlannerMiniController({
  plannerMiniModuleEl,
  plannerMiniPctEl,
  plannerMiniFillEl,
  plannerMiniNextEl,
  plannerMiniDeltaEl,
  btnOpenPlannerEl,
  plannerSplitSlotEl,
  plannerSplitHalvesEl,
  composerFormEl,
  composerInputEl,
  expGreetingEl,
  pickFocusItem,
  updateComposerPlaceholder,
  gentlePulse,
  triggerScreenSense,
}) {
  let plannerSnapshot = { items: [], summary: '', busy: false, alwaysShowWindow: false };
  let isPlannerSplitOpen = false;
  let isPlannerDraftMode = false;

  function updateMiniBar() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const pct = ((now.getHours() * 60 + now.getMinutes()) / 1440) * 100;

    if (plannerMiniPctEl) plannerMiniPctEl.textContent = `${hh}:${mm} · ${Math.round(pct)}%`;
    if (plannerMiniFillEl) plannerMiniFillEl.style.width = `${pct.toFixed(1)}%`;

    const items = plannerSnapshot?.items || [];
    btnOpenPlannerEl?.classList.toggle('has-pending', items.some((it) => !it.done));

    if (plannerSnapshot?.busy) {
      if (plannerMiniNextEl) plannerMiniNextEl.textContent = 'Harness 正在整理时间线…';
      if (plannerMiniDeltaEl) plannerMiniDeltaEl.textContent = '同步中';
      return;
    }

    const focus = pickFocusItem(items, now);
    if (!focus) {
      if (plannerMiniNextEl) {
        plannerMiniNextEl.textContent = items.length > 0 ? '今日规划已全部完成' : '打开时间规划备忘录视窗';
      }
      if (plannerMiniDeltaEl) plannerMiniDeltaEl.textContent = items.length > 0 ? '全部完成' : '展开视窗';
      return;
    }

    if (plannerMiniNextEl) {
      plannerMiniNextEl.textContent = focus.item.startTime
        ? `${focus.item.startTime} ${focus.item.title}`
        : focus.item.title;
    }
    if (plannerMiniDeltaEl) plannerMiniDeltaEl.textContent = focus.timing.label;
  }

  function setSplitOpen(open) {
    isPlannerSplitOpen = Boolean(open);
    plannerSplitSlotEl?.classList.toggle('is-split', isPlannerSplitOpen);
    plannerSplitHalvesEl?.setAttribute('aria-hidden', String(!isPlannerSplitOpen));
  }

  function setDraftMode(enabled) {
    isPlannerDraftMode = Boolean(enabled);
    composerFormEl.classList.toggle('planner-draft-mode', isPlannerDraftMode);
    updateComposerPlaceholder();
  }

  document.getElementById('action-screen-sense')?.addEventListener('click', () => {
    setSplitOpen(false);
    triggerScreenSense();
  });
  document.getElementById('action-planner-main')?.addEventListener('click', (e) => {
    e.stopPropagation();
    gentlePulse(0.04, 0.3);
    setSplitOpen(true);
  });
  document.getElementById('action-planner-screen')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    setSplitOpen(false);
    expGreetingEl.textContent = '正在截屏提取日程并同步至规划时间线…';
    gentlePulse(0.05, 0.35);
    await window.dshIsland?.plannerAddScreen();
  });
  document.getElementById('action-planner-manual')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setSplitOpen(false);
    setDraftMode(true);
    composerInputEl.focus();
    gentlePulse(0.04, 0.3);
  });
  plannerMiniModuleEl?.addEventListener('click', () => {
    setSplitOpen(false);
    gentlePulse(0.04, 0.3);
    window.dshIsland?.openPlannerWindow({ toggle: true });
  });
  document.getElementById('action-open-shelf')?.addEventListener('click', () => {
    setSplitOpen(false);
    gentlePulse(0.04, 0.3);
    window.dshIsland?.openShelfWindow({ toggle: true });
  });

  return {
    getState: () => plannerSnapshot,
    setState: (next) => {
      if (!next) return;
      plannerSnapshot = next;
      updateMiniBar();
    },
    isSplitOpen: () => isPlannerSplitOpen,
    isDraftMode: () => isPlannerDraftMode,
    updateMiniBar,
    setSplitOpen,
    setDraftMode,
  };
};
