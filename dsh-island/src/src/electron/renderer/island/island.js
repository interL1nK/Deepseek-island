/**
 * Deepseek Island 灵动岛主窗口前端核心编排器。
 * 负责 `edge-peek` / `always-pill` 双交互状态机、锁相弹簧形变调度、模型/模式热切换、附属视窗状态同步；
 * 对话流/识屏、底栏规划进度条、Toast、拖拽双区、HARNESS 中控台与品牌形变均拆分为 `./modules/*`。
 */
const shellEl = document.getElementById('island-shell');
const islandEl = document.getElementById('island');
const sparkleCanvas = document.getElementById('sparkle-canvas');
const compactLogoEl = document.getElementById('compact-logo');
const heroLogoEl = document.getElementById('hero-logo');
const compactLabelEl = document.getElementById('compact-label');
const compactClockEl = document.getElementById('compact-clock');
const expGreetingEl = document.getElementById('exp-greeting');
const shelfCardLabelEl = document.getElementById('shelf-card-label');
const statusPillTextEl = document.getElementById('status-pill-text');
const btnOpenShelfEl = document.getElementById('btn-open-shelf');
const btnOpenPlannerEl = document.getElementById('btn-open-planner');
const btnScreenRescanEl = document.getElementById('btn-screen-rescan');
const btnBackToIslandEl = document.getElementById('btn-back-to-island');
const btnPinEl = document.getElementById('btn-pin');
const plannerSplitSlotEl = document.getElementById('planner-split-slot');
const plannerSplitHalvesEl = document.getElementById('planner-split-halves');
const plannerMiniModuleEl = document.getElementById('planner-mini-module');
const plannerMiniPctEl = document.getElementById('planner-mini-pct');
const plannerMiniFillEl = document.getElementById('planner-mini-fill');
const plannerMiniNextEl = document.getElementById('planner-mini-next');
const plannerMiniDeltaEl = document.getElementById('planner-mini-delta');
const chatFeedEl = document.getElementById('chat-feed');
const viewToastEl = document.getElementById('view-toast');
const dropzoneSplitEl = document.getElementById('dropzone-split');
const dropZoneShelfEl = document.getElementById('drop-zone-shelf');
const dropZoneDeepseekEl = document.getElementById('drop-zone-deepseek');
const toastTitleEl = document.getElementById('toast-title');
const toastTypeTagEl = document.getElementById('toast-type-tag');
const toastMsgEl = document.getElementById('toast-msg');
const toastRingFgEl = document.getElementById('toast-ring-fg');
const toastCloseBtnEl = document.getElementById('toast-close-btn');

const modeSwitchEl = document.getElementById('mode-switch');
const modeThumbEl = document.getElementById('mode-switch-thumb');
const composerFormEl = document.getElementById('composer-form');
const composerInputEl = document.getElementById('composer-input');
const composerInputMeasureEl = document.getElementById('composer-input-measure');
const composerAttachmentListEl = document.getElementById('composer-attachment-list');
const composerPlusEl = document.getElementById('composer-plus');
const composerCommandPickerEl = document.getElementById('composer-command-picker');
const composerCommandMenuEl = document.getElementById('composer-command-menu');
const composerCommandOptions = [...composerCommandMenuEl.querySelectorAll('.composer-command-option')];
const composerSendEl = document.getElementById('composer-send');
const modelPickerEl = document.getElementById('model-picker');
const modelTriggerEl = document.getElementById('model-trigger');
const modelMenuEl = document.getElementById('model-menu');
const modelOptionsListEl = document.getElementById('model-options-list');
const modelActivePillEl = document.getElementById('model-active-pill');
const modelCapsuleLabelEl = document.getElementById('model-capsule-label');
const harnessWinPopoverEl = document.getElementById('harness-win-popover');
const brandRippleEl = document.getElementById('island-brand-ripple');

const { escapeHtml, renderMarkdown } = window.DeepseekMarkdown;
const { pickFocusItem } = window.DeepseekPlannerUtils;

const MODES = {
  hidden: { width: 136, height: 30, radius: 15 },
  compact: { width: 150, height: 36, radius: 18 },
  activity: { width: 256, height: 38, radius: 19 },
  toast: { width: 408, height: 88, radius: 28 },
  dropzone: { width: 416, height: 118, radius: 32 },
  expanded: { width: 432, height: 378, radius: 34 },
  conversation: { width: 480, height: 468, radius: 34 },
};

const HARNESS_EXPANDED_EXTRA_HEIGHT = 58;
const COMPOSER_MAX_LINES = 3;
const COMPOSER_DRAFT_KEY = 'dsh-island:composer-draft:v1';
const COMPOSER_DRAFT_WINDOW_PREFIX = '__GI_COMPOSER_DRAFT__:';
const COMPOSER_VIEWPORT_INSET = 34;
const MIN_CONVERSATION_HEIGHT_WITH_ATTACHMENTS = 320;
const SPRING_CFG = { stiffness: 232, damping: 24.1, mass: 0.96 };

const STATUS_META = {
  idle: { badge: 'Harness 就绪', greeting: 'Harness, 随时待命' },
  thinking: { badge: '思考中…', compact: 'Deepseek 思考中…', greeting: '正在深度思考与规划…' },
  tool: { badge: '执行工具', compact: '正在执行工具…', greeting: '正在调用工具处理任务' },
  success: { badge: '已完成', compact: '任务已完成', greeting: '任务已顺利完成' },
  error: { badge: '异常', compact: '执行遇到错误', greeting: '执行遇到问题，请查看' },
};

let interactionMode = 'edge-peek';
let currentMode = 'hidden';
let activeChatMode = 'chat';
let activeModel = { id: 'deepseek-hydrogen', short: 'Hydrogen', name: 'Deepseek 4 Hydrogen' };
let isMenuOpen = false;
let isComposerCommandMenuOpen = false;
let isModelMenuOpen = false;
let isHarnessWinMenuOpen = false;
let isHovered = false;
let isPinned = false;
let isInputFocused = false;
let lastReportedKey = '';
let harnessTakeoverState = { active: false, scheme: 'uia', targets: [] };
let composerExtraHeight = 0;
let composerAttachmentIds = [];
let composerAttachmentLimit = 0;
let hasLiveComposerAttachments = false;
let shelfItemsById = new Map();
let isSubmittingPrompt = false;
let preparePlannerOnSettle = false;

let lastStatus = {
  status: 'idle',
  label: '',
  detail: 'Harness, 随时待命',
  toolName: '',
};

function getIslandModule(mode = activeChatMode) {
  return mode === 'task' ? 'harness' : 'deepseek';
}

function getBrandForMode(mode = activeChatMode) {
  return mode === 'task' ? 'harness' : 'deepseek';
}

function showsComposer(mode) {
  return mode === 'expanded' || mode === 'conversation';
}

function getModeRect(mode, brand = getBrandForMode(), composerGeometry) {
  const base = MODES[mode] || MODES.compact;
  if (!showsComposer(mode)) return base;
  const brandHeight = mode === 'expanded' && brand === 'harness' ? HARNESS_EXPANDED_EXTRA_HEIGHT : 0;
  const attachmentHeight = composerGeometry?.attachmentHeight ??
    (composerAttachmentIds.length ? composerAttachmentListEl.offsetHeight : 0);
  const extra = composerGeometry?.composerExtraHeight ?? composerExtraHeight + attachmentHeight;
  const desiredHeight = base.height + brandHeight + extra;
  const height = mode === 'conversation' && attachmentHeight > 0
    ? Math.min(desiredHeight, Math.max(MIN_CONVERSATION_HEIGHT_WITH_ATTACHMENTS + extra, window.innerHeight - COMPOSER_VIEWPORT_INSET))
    : desiredHeight;
  return { ...base, height, composerExtraHeight: extra, attachmentHeight };
}

function measureComposerExtraHeight(mode) {
  if (!showsComposer(mode) || !composerInputEl.value) return 0;
  // 按目标岛宽测量，避免开合过程中因宽度逐帧变化而反复改变换行目标。
  const shellWidth = parseFloat(getComputedStyle(islandEl).width);
  composerInputMeasureEl.style.width = `calc(100% + ${MODES[mode].width - shellWidth}px)`;
  composerInputMeasureEl.value = composerInputEl.value;
  const lineHeight = parseFloat(getComputedStyle(composerInputMeasureEl).lineHeight);
  return Math.max(0, Math.min(
    lineHeight * (COMPOSER_MAX_LINES - 1),
    composerInputMeasureEl.scrollHeight - lineHeight
  ));
}

function updateComposerExtraHeight(mode) {
  const nextExtraHeight = measureComposerExtraHeight(mode);
  if (nextExtraHeight === composerExtraHeight) return false;
  composerExtraHeight = nextExtraHeight;
  // 让文本先容纳即将显示的行，外层视口继续按弹簧逐帧展开。
  composerInputEl.style.setProperty('--composer-target-extra-height', `${nextExtraHeight}px`);
  return true;
}

// 声明前向引用，供核心与子模块共享
let morphEngine = null;
let plannerMini = null;
let chatFeed = null;
let brandMorph = null;

const sparkleController = window.createSparkleController({
  canvas: sparkleCanvas,
  getState: () => {
    const metrics = morphEngine
      ? morphEngine.getMetrics()
      : { width: MODES.hidden.width, height: MODES.hidden.height, morphEnergy: 0, isAnimating: false };
    return { currentMode, ...metrics };
  },
});

function reportBoundsNow() {
  const rect = islandEl.getBoundingClientRect();
  let { left, top, right, bottom } = rect;
  if (isHarnessWinMenuOpen && harnessWinPopoverEl) {
    const popRect = harnessWinPopoverEl.getBoundingClientRect();
    if (popRect.width > 0 && popRect.height > 0) {
      left = Math.min(left, popRect.left);
      top = Math.min(top, popRect.top);
      right = Math.max(right, popRect.right);
      bottom = Math.max(bottom, popRect.bottom);
    }
  }
  const rounded = {
    x: Math.round(left),
    y: currentMode === 'hidden' ? Math.round(top) : Math.max(8, Math.round(top)),
    width: Math.round(right - left),
    height: Math.round(bottom - top),
  };
  const key = `${rounded.x},${rounded.y},${rounded.width},${rounded.height}`;
  if (key !== lastReportedKey) {
    lastReportedKey = key;
    window.dshIsland?.reportBounds(rounded);
  }
}

function reportTargetPillRect(rect) {
  const pill = {
    x: Math.round((620 - rect.width) / 2),
    y: 10,
    width: rect.width,
    height: rect.height,
  };
  lastReportedKey = `${pill.x},${pill.y},${pill.width},${pill.height}`;
  window.dshIsland?.reportBounds(pill);
}

function updateComposerPlaceholder() {
  if (!composerInputEl) return;
  if (plannerMini?.isDraftMode()) {
    composerInputEl.placeholder = '输入时间安排（如 14:30 开会，今晚健身），Enter 追加规划';
    return;
  }
  if (activeChatMode === 'task' && harnessTakeoverState.active) {
    if (harnessTakeoverState.scheme === 'mouse') {
      const targetName = harnessTakeoverState.targets[0]?.shortName || '当前窗口';
      composerInputEl.placeholder = `鼠标接管已锁定「${targetName}」· 输入要执行的点击/操作…`;
    } else {
      const cnt = harnessTakeoverState.targets.length;
      composerInputEl.placeholder =
        cnt > 0 ? `无障碍接管已就绪（${cnt} 窗）· 输入要执行的操作…` : '无障碍接管已就绪 · 输入要执行的操作…';
    }
    return;
  }
  composerInputEl.placeholder =
    activeChatMode === 'task' ? '向 Harness 下达工作区任务' : '问问 Deepseek';
}

const harnessDeck = window.createHarnessDeckController?.({
  islandEl,
  onMenuToggle: (open) => {
    isHarnessWinMenuOpen = Boolean(open);
    if (isHarnessWinMenuOpen) {
      setComposerCommandMenuOpen(false);
      setModelMenuOpen(false);
    }
    syncFocusLock();
  },
  onBoundsNeedUpdate: reportBoundsNow,
  canCommitWindows: () => activeChatMode === 'task' && !brandMorph?.isTransitioning(),
  onTakeoverChange: (cfg) => {
    const wasActive = harnessTakeoverState.active;
    harnessTakeoverState = cfg || { active: false, scheme: 'uia', targets: [] };
    window.dshIsland?.setTakeoverState(harnessTakeoverState);
    updateComposerPlaceholder();
    if (!wasActive && harnessTakeoverState.active && composerInputEl) {
      setTimeout(() => composerInputEl.focus(), 40);
    } else if (wasActive && !harnessTakeoverState.active && chatFeed?.isStreaming()) {
      window.dshIsland?.cancelTurn();
      chatFeed.setStreamingState(false);
    }
  },
});

morphEngine = window.createMorphEngine({
  shellEl,
  islandEl,
  initialMode: MODES.hidden,
  springCfg: SPRING_CFG,
  onBoundsChange: reportBoundsNow,
  onSettle: () => {
    sparkleController.scheduleIdleSleep();
    if (!preparePlannerOnSettle || !showsComposer(currentMode)) return;
    preparePlannerOnSettle = false;
    requestIdleCallback(() => {
      if (showsComposer(currentMode)) window.dshIsland?.preparePlannerWindow();
    }, { timeout: 350 });
  },
});

const logoTransfer = window.createIslandLogoTransfer({
  island: islandEl,
  compact: compactLogoEl,
  hero: heroLogoEl,
  layer: document.getElementById('island-logo-transfer'),
  getShellGeometry: morphEngine.getMetrics,
});

function triggerLogoPulse() {
  if (logoTransfer.isRunning()) return;
  [compactLogoEl, heroLogoEl].forEach((el) => {
    if (!el) return;
    el.classList.remove('deepseek-flourish');
    void el.offsetWidth;
    el.classList.add('deepseek-flourish');
  });
}

function gentlePulse(scaleKick = 0.06, glow = 0.4) {
  morphEngine.pulse(scaleKick, glow);
  if (currentMode !== 'hidden' && currentMode !== 'compact' && currentMode !== 'activity') {
    sparkleController.wake();
  }
}

function computeLevel1Mode() {
  return lastStatus.status && lastStatus.status !== 'idle' ? 'activity' : 'compact';
}

function computeRestMode() {
  return interactionMode === 'edge-peek' ? 'hidden' : computeLevel1Mode();
}

function computeOpenMode() {
  return chatFeed?.hasConversation() ? 'conversation' : 'expanded';
}

function applyInteractionMode(nextMode) {
  interactionMode = nextMode === 'always-pill' ? 'always-pill' : 'edge-peek';
  shellEl.dataset.interaction = interactionMode;
  islandEl.dataset.interaction = interactionMode;
  if (
    !isHovered &&
    !isPinned &&
    !isInputFocused &&
    !isModelMenuOpen &&
    !isHarnessWinMenuOpen &&
    !isMenuOpen &&
    currentMode !== 'toast' &&
    currentMode !== 'dropzone'
  ) {
    setMode(computeRestMode(), { glow: 0.25 });
  }
}

function formatModeStatusBadge() {
  return `${activeModel.name} · ${activeChatMode === 'task' ? 'Task' : 'Chat'}`;
}

function updateModeThumb() {
  const activeBtn = modeSwitchEl?.querySelector('.mode-btn.active');
  if (!activeBtn || !modeThumbEl) return;
  modeThumbEl.style.width = `${activeBtn.offsetWidth}px`;
  modeThumbEl.style.transform = `translateX(${activeBtn.offsetLeft - 2.5}px)`;
}

function setMode(mode, { glow = 0.4, pulseLogo = false } = {}) {
  const prevMode = currentMode;
  const logoMove = logoTransfer.prepare(prevMode, mode);
  currentMode = mode;
  if (showsComposer(mode) !== showsComposer(prevMode)) preparePlannerOnSettle = showsComposer(mode);
  islandEl.dataset.mode = mode;
  shellEl.dataset.mode = mode;

  if (mode !== prevMode) setComposerCommandMenuOpen(false);
  if (mode !== 'expanded') {
    brandMorph?.interrupt(`mode:${mode}`);
    if (harnessDeck?.isOpen()) harnessDeck.close();
  }
  if (prevMode === 'toast' && mode !== 'toast') window.dshIsland?.setToastState(false);

  if (prevMode !== mode && showsComposer(mode) && composerAttachmentIds.length > 0) {
    renderComposerAttachments({ opening: !showsComposer(prevMode) });
  }
  updateComposerExtraHeight(mode);
  const target = getModeRect(mode);
  if (prevMode !== mode && pulseLogo && !logoMove) triggerLogoPulse();
  morphEngine.transitionTo(target, prevMode !== mode ? glow : 0);
  if (logoMove) logoTransfer.start(logoMove, target);

  if (mode === 'hidden') stopClockTimer();
  else startClockTimer();

  if (mode === 'expanded' || mode === 'conversation') {
    sparkleController.wake();
    requestAnimationFrame(updateModeThumb);
  } else {
    sparkleController.scheduleIdleSleep();
  }
}

function hasInputFocusLock() {
  return isInputFocused || isComposerCommandMenuOpen || isModelMenuOpen || isHarnessWinMenuOpen;
}

function syncFocusLock() {
  window.dshIsland?.setInputFocus(hasInputFocusLock());
}

function syncCompactLabel() {
  if (lastStatus.status === 'idle') {
    compactLabelEl.textContent = islandEl.dataset.islandModule === 'harness' ? 'Harness' : 'Deepseek';
    return;
  }
  compactLabelEl.textContent = lastStatus.toolName ? `执行 ${lastStatus.toolName}` : lastStatus.label;
}

function applyStatus(state) {
  const status = STATUS_META[state.status] ? state.status : 'idle';
  const meta = STATUS_META[status];
  lastStatus = {
    status,
    label: state.label || meta.compact || '',
    detail: state.detail || meta.greeting,
    toolName: state.toolName || '',
  };

  islandEl.dataset.status = status;
  shellEl.dataset.status = status;
  syncCompactLabel();
  statusPillTextEl.textContent =
    status === 'idle' ? formatModeStatusBadge() : lastStatus.detail || meta.badge;

  if (!chatFeed?.hasConversation() && status !== 'idle') {
    expGreetingEl.textContent = lastStatus.detail || meta.greeting;
  }

  if (
    !isHovered &&
    !isPinned &&
    !isInputFocused &&
    !isModelMenuOpen &&
    !isHarnessWinMenuOpen &&
    !isMenuOpen &&
    currentMode !== 'toast' &&
    currentMode !== 'dropzone'
  ) {
    const restMode = computeRestMode();
    if (restMode !== currentMode) {
      setMode(restMode, { glow: 0.35, pulseLogo: restMode !== 'hidden' });
    }
  }
}

const toastController = window.createToastController({
  shellEl,
  islandEl,
  viewToastEl,
  toastTitleEl,
  toastTypeTagEl,
  toastMsgEl,
  toastRingFgEl,
  toastCloseBtnEl,
  getUiState: () => ({
    currentMode,
    isHovered,
    isPinned,
    isInputFocused,
    isMenuOpen,
    isModelMenuOpen,
    isHarnessWinMenuOpen,
    lastStatus,
  }),
  setMode,
  gentlePulse,
  computeRestMode,
});

function positionModelHighlight(targetBtn) {
  const btn = targetBtn || modelOptionsListEl?.querySelector('.model-option.active');
  if (!btn || !modelActivePillEl) return;
  modelActivePillEl.style.height = `${btn.offsetHeight}px`;
  modelActivePillEl.style.transform = `translateY(${btn.offsetTop}px)`;
}

function setModelMenuOpen(open) {
  isModelMenuOpen = Boolean(open);
  modelPickerEl.classList.toggle('open', isModelMenuOpen);
  islandEl.classList.toggle('model-menu-open', isModelMenuOpen);
  modelTriggerEl.setAttribute('aria-expanded', String(isModelMenuOpen));
  if (isModelMenuOpen) {
    setComposerCommandMenuOpen(false);
    harnessDeck?.close();
    requestAnimationFrame(() => positionModelHighlight());
  }
  syncFocusLock();
}

function setComposerCommandMenuOpen(open) {
  if (isComposerCommandMenuOpen === open) return;
  isComposerCommandMenuOpen = open;
  composerPlusEl.setAttribute('aria-expanded', String(open));
  composerCommandMenuEl.inert = !open;
  composerCommandMenuEl.classList.toggle('is-open', open);
  if (open) {
    setModelMenuOpen(false);
    harnessDeck?.close();
    plannerMini.setSplitOpen(false);
  }
  syncFocusLock();
}

function selectChatMode(nextMode) {
  if (!nextMode || nextMode === activeChatMode) return;
  setComposerCommandMenuOpen(false);
  if (plannerMini?.isDraftMode()) plannerMini.setDraftMode(false);

  activeChatMode = nextMode === 'task' ? 'task' : 'chat';
  modeSwitchEl?.querySelectorAll('.mode-btn').forEach((el) => {
    const active = el.dataset.chatMode === activeChatMode;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', String(active));
  });
  updateModeThumb();
  updateComposerPlaceholder();
  if (!chatFeed.isStreaming() && statusPillTextEl) statusPillTextEl.textContent = formatModeStatusBadge();

  const targetBrand = getBrandForMode(activeChatMode);
  if (currentMode === 'expanded' && brandMorph) {
    logoTransfer.finish();
    brandMorph.start(targetBrand);
    syncComposerGeometry();
  } else {
    if (activeChatMode !== 'task') harnessDeck?.close();
    if (brandMorph) brandMorph.snapTo(targetBrand);
    else applyHeroLogoVisual(activeChatMode);
    if (activeChatMode === 'task') harnessDeck?.refreshWindows();
  }

  window.dshIsland?.setAgentConfig({ model: activeModel.id, mode: activeChatMode });
}

chatFeed = window.createChatFeedController({
  chatFeedEl,
  composerFormEl,
  composerSendEl,
  expGreetingEl,
  statusPillTextEl,
  escapeHtml,
  renderMarkdown,
  getActiveModel: () => activeModel,
  getActiveChatMode: () => activeChatMode,
  selectChatMode,
  getUiFlags: () => ({ isHovered, isPinned, isInputFocused }),
  setMenuOpen: (v) => {
    isMenuOpen = Boolean(v);
  },
  setModelMenuOpen,
  setMode,
  gentlePulse,
  formatModeStatusBadge,
  onResetConversation: () => {
    composerInputEl.value = '';
    clearComposerDraft();
    syncComposerInput();
  },
});

plannerMini = window.createPlannerMiniController({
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
  triggerScreenSense: () => chatFeed.triggerScreenSense(),
});

let clockTimer = null;
function stopClockTimer() {
  if (clockTimer) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
}
function startClockTimer() {
  if (clockTimer || currentMode === 'hidden') return;
  updateClock();
  clockTimer = setInterval(updateClock, 10000);
}
function updateClock() {
  const now = new Date();
  compactClockEl.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  plannerMini?.updateMiniBar();
}
updateClock();

function applyHeroLogoVisual(mode) {
  const isTask = mode === 'task';
  const brand = isTask ? 'harness' : 'deepseek';
  const title = isTask
    ? '当前：Harness 工程任务模式（点击切换为 Deepseek 对话模式）'
    : '当前：Deepseek 对话模式（点击切换为 Harness 任务模式）';
  const islandModule = getIslandModule(mode);
  if (islandEl) islandEl.dataset.islandModule = islandModule;
  if (shellEl) shellEl.dataset.islandModule = islandModule;
  syncCompactLabel();
  if (heroLogoEl) {
    heroLogoEl.dataset.brand = brand;
    heroLogoEl.title = title;
  }
  const welcomeBodyEl = document.getElementById('welcome-body');
  if (welcomeBodyEl) welcomeBodyEl.dataset.brand = brand;
}

brandMorph = window.createBrandMorphController?.({
  heroLogoEl,
  heroBrandMarkEl: document.getElementById('hero-brand-mark'),
  viewExpandedEl: document.getElementById('view-expanded'),
  welcomeBodyEl: document.getElementById('welcome-body'),
  plannerMiniEl: plannerMiniModuleEl,
  harnessDeckEl: document.getElementById('harness-command-deck'),
  deckMorphStageEl: document.getElementById('deck-morph-stage'),
  composerMorphWrapEl: document.getElementById('composer-morph-wrap'),
  brandRippleEl,
  morphEngine,
  sparkleController,
  getTargetShellRect: (brand) => getModeRect('expanded', brand, morphEngine.getMetrics()),
  onBeforePrepare: () => {
    if (isHarnessWinMenuOpen) harnessDeck?.close();
    if (isModelMenuOpen) setModelMenuOpen(false);
  },
  applyVisual: (brand) => applyHeroLogoVisual(brand === 'harness' ? 'task' : 'chat'),
  onComplete: ({ brand, transitionId }) => {
    syncComposerGeometry();
    if (brand === 'harness' && activeChatMode === 'task' && currentMode === 'expanded') {
      harnessDeck?.refreshWindows({ transitionId });
    }
  },
});

function syncChatModeImmediate(mode) {
  if (mode !== activeChatMode) setComposerCommandMenuOpen(false);
  activeChatMode = mode === 'task' ? 'task' : 'chat';
  modeSwitchEl?.querySelectorAll('.mode-btn').forEach((el) => {
    const active = el.dataset.chatMode === activeChatMode;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', String(active));
  });
  updateModeThumb();
  if (activeChatMode !== 'task') harnessDeck?.close();
  if (brandMorph) brandMorph.snapTo(getBrandForMode(activeChatMode));
  else applyHeroLogoVisual(activeChatMode);
  if (currentMode === 'expanded') {
    const target = getModeRect('expanded');
    if (morphEngine.getMetrics().isAnimating) morphEngine.transitionTo(target, 0);
    else morphEngine.snapGeometry(target);
  }
  if (activeChatMode === 'task') harnessDeck?.refreshWindows();
  updateComposerPlaceholder();
  if (!chatFeed.isStreaming() && statusPillTextEl) statusPillTextEl.textContent = formatModeStatusBadge();
}

/**
 * 用 Host 下发的真实模型清单重建选择器。
 *
 * 原工程把三个模型选项写死在 index.html 里（deepseek-hydrogen / -neon / -carbon），
 * 那些 id 在 DSH 中并不存在，用户点选必然触发
 * 「Select an available model before sending a message」。
 * 这里改为完全按 Host 数据渲染，保证列出来的每一项都能真正选中。
 *
 * @param {Array<{ id: string, short?: string, name?: string, provider?: string }>} models
 * @param {string} [activeId] 当前生效的模型 id
 */
function rebuildModelOptions(models, activeId) {
  const list = Array.isArray(models) ? models.filter((m) => m && m.id) : [];
  if (list.length === 0 || !modelOptionsListEl) return;

  // 视觉上用三套徽章轮换，保持与原版一致的观感
  const badges = ['badge-hydrogen', 'badge-neon', 'badge-carbon'];
  modelOptionsListEl.querySelectorAll('.model-option').forEach((el) => el.remove());

  list.forEach((m, index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'model-option';
    btn.dataset.model = m.id;
    btn.dataset.short = m.short || m.id;
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', 'false');
    const badgeCls = badges[index % badges.length];
    btn.innerHTML = `
      <span class="model-opt-badge ${badgeCls}" aria-hidden="true">✦</span>
      <span class="model-opt-main">
        <span class="model-opt-name">${escapeHtml(m.name || m.id)}</span>
        <span class="model-opt-desc">${escapeHtml(m.provider ? `Harness · ${m.provider}` : 'Harness 模型')}</span>
      </span>
      <span class="model-opt-indicator" aria-hidden="true">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"/>
        </svg>
      </span>
    `;
    modelOptionsListEl.appendChild(btn);
  });

  // 标记选中项：优先用 Host 告知的 activeId，否则取第一项
  const targetId = activeId || activeModel?.id;
  let chosen = null;
  modelOptionsListEl.querySelectorAll('.model-option').forEach((el) => {
    const selected = el.dataset.model === targetId;
    el.classList.toggle('active', selected);
    el.setAttribute('aria-selected', String(selected));
    if (selected) chosen = el;
  });
  if (!chosen) {
    chosen = modelOptionsListEl.querySelector('.model-option');
    if (chosen) {
      chosen.classList.add('active');
      chosen.setAttribute('aria-selected', 'true');
    }
  }
  if (chosen) {
    const id = chosen.dataset.model;
    const short = chosen.dataset.short;
    const name = chosen.querySelector('.model-opt-name')?.textContent || short;
    activeModel = { id, short, name };
    if (modelPickerEl) modelPickerEl.dataset.selected = id;
    if (modelCapsuleLabelEl) modelCapsuleLabelEl.textContent = short;
    if (statusPillTextEl) statusPillTextEl.textContent = formatModeStatusBadge();
  }
}

function applyHostInfo(info) {
  if (!info) return;
  if (info.interactionMode) applyInteractionMode(info.interactionMode);
  // 移植新增：改用 Host 下发的真实模型清单，替换写死的原工程模型名
  if (Array.isArray(info.models) && info.models.length > 0) {
    rebuildModelOptions(info.models, info.activeModel);
  }
  if (info.activeMode === 'task' || info.activeMode === 'chat') {
    if (info.activeMode === activeChatMode && brandMorph?.isTransitioning()) {
      updateComposerPlaceholder();
      if (!chatFeed.isStreaming() && statusPillTextEl) statusPillTextEl.textContent = formatModeStatusBadge();
    } else {
      syncChatModeImmediate(info.activeMode);
    }
  } else if (!chatFeed.isStreaming()) {
    statusPillTextEl.textContent = formatModeStatusBadge();
  }
}

function updateShelfBadge(state) {
  const count = Array.isArray(state?.items) ? state.items.length : 0;
  btnOpenShelfEl?.classList.toggle('has-items', count > 0);
  if (btnOpenShelfEl) {
    btnOpenShelfEl.title =
      count > 0 ? `打开文件托盘（当前已暂存 ${count} 项文件）` : '打开文件托盘（拖入暂存与接力）';
  }
  if (shelfCardLabelEl) {
    shelfCardLabelEl.textContent =
      count > 0 ? `打开文件托盘，查看已暂存的 ${count} 项文件` : '打开文件托盘暂存并接力文件';
  }
  shelfItemsById = new Map((state?.items || []).map(item => [item.id, item]));
  if (composerAttachmentIds.length > 0) {
    renderComposerAttachments();
    syncComposerGeometry();
  }
}

function createComposerAttachmentCard(item, isImage) {
  const card = document.createElement('div');
  card.className = 'composer-attachment';
  card.dataset.attachmentId = item.id;
  card.title = item.name;
  if (isImage) card.classList.add('is-image');
  if (isImage && item.thumbDataUrl) {
    const image = document.createElement('img');
    image.src = item.thumbDataUrl;
    image.alt = item.name;
    card.append(image);
  } else {
    const type = document.createElement('span');
    type.className = 'composer-attachment-type';
    type.textContent = item.isDirectory ? 'DIR' : (item.ext?.slice(1, 6).toUpperCase() || 'FILE');
    card.append(type);
    if (!isImage) {
      const name = document.createElement('span');
      name.className = 'composer-attachment-name';
      name.textContent = item.name;
      card.append(name);
    }
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'composer-attachment-remove';
  remove.setAttribute('aria-label', `移除附件 ${item.name}`);
  remove.innerHTML = '<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
  remove.addEventListener('click', () => {
    window.dshIsland?.detachComposerFile(item.id);
    composerInputEl.focus();
  });
  card.append(remove);
  return card;
}

const attachmentTextMeasure = document.createElement('canvas').getContext('2d');
const attachmentMotion = window.createComposerAttachmentMotion(composerAttachmentListEl);
let renderedAttachments = { mode: '', viewportHeight: 0, limit: 0, items: [] };

function renderComposerAttachments({ opening = false } = {}) {
  const items = composerAttachmentIds.map(id => shelfItemsById.get(id)).filter(Boolean);
  const mode = currentMode === 'conversation' ? 'conversation' : 'expanded';
  const viewportHeight = window.innerHeight;
  const last = renderedAttachments;
  if (!opening && mode === last.mode && viewportHeight === last.viewportHeight &&
      composerAttachmentLimit === last.limit && items.length === last.items.length &&
      items.every((item, index) => {
        const old = last.items[index];
        return item.id === old.id && item.name === old.name && item.category === old.category &&
          item.ext === old.ext && item.thumbAspectRatio === old.thumbAspectRatio && item.thumbDataUrl === old.thumbDataUrl;
      })) return;

  renderedAttachments = { mode, viewportHeight, limit: composerAttachmentLimit, items };
  const previous = attachmentMotion.capture();
  composerAttachmentListEl.replaceChildren();
  if (composerAttachmentLimit) {
    const notice = document.createElement('span');
    notice.className = 'composer-attachment-limit';
    notice.setAttribute('role', 'status');
    notice.textContent = `最多 ${composerAttachmentLimit} 个附件`;
    composerAttachmentListEl.append(notice);
  }

  if (items.length === 0) {
    attachmentMotion.play(previous, { opening });
    return;
  }

  const styles = getComputedStyle(composerAttachmentListEl);
  const gap = parseFloat(styles.rowGap);
  const shellWidth = parseFloat(getComputedStyle(islandEl).width);
  const availableWidth = parseFloat(styles.width) + MODES[mode].width - shellWidth
    - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
  attachmentTextMeasure.font = `11px ${styles.fontFamily}`;
  const rows = window.layoutComposerAttachments(items, availableWidth, gap, (name) =>
    attachmentTextMeasure.measureText(name).width
  );

  const minimumRowHeight = 34;
  const baseHeight = mode === 'conversation'
    ? MIN_CONVERSATION_HEIGHT_WITH_ATTACHMENTS
    : MODES.expanded.height + HARNESS_EXPANDED_EXTRA_HEIGHT;
  const lineHeight = parseFloat(getComputedStyle(composerInputEl).lineHeight);
  const verticalSpacing = parseFloat(styles.paddingTop) + parseFloat(styles.paddingBottom)
    + parseFloat(styles.borderBottomWidth) + gap * Math.max(0, rows.length - 1);
  const rowBudget = viewportHeight - COMPOSER_VIEWPORT_INSET - baseHeight
    - (COMPOSER_MAX_LINES - 1) * lineHeight - verticalSpacing;
  const minimumTotal = minimumRowHeight * rows.length;
  const extraHeight = rows.reduce((sum, row) => sum + row.height - minimumRowHeight, 0);
  const heightScale = Math.min(1, Math.max(0, rowBudget - minimumTotal) / Math.max(1, extraHeight));

  for (const layout of rows) {
    const row = document.createElement('div');
    row.className = 'composer-attachment-row';
    const tilesWidth = layout.tiles.reduce((sum, tile) => sum + tile.width, 0);
    const gapWidth = (layout.tiles.length - 1) * gap;
    row.style.width = `${Math.min(100, (tilesWidth + gapWidth) / availableWidth * 100)}%`;
    row.style.height = `${Math.floor(minimumRowHeight + (layout.height - minimumRowHeight) * heightScale)}px`;
    for (const tile of layout.tiles) {
      const slot = document.createElement('div');
      slot.className = tile.image ? 'composer-attachment-slot is-image' : 'composer-attachment-slot';
      const share = tile.width / tilesWidth;
      slot.style.flexBasis = `calc(${100 * share}% - ${gapWidth * share}px)`;
      slot.append(createComposerAttachmentCard(tile.item, tile.image));
      row.append(slot);
    }
    composerAttachmentListEl.append(row);
  }
  attachmentMotion.play(previous, { opening });
}

function applyComposerAttachments({ ids, reveal = false, limit = 0 }) {
  composerAttachmentIds = ids;
  composerAttachmentLimit = limit;
  if (reveal && ids.length) {
    plannerMini.setDraftMode(false);
    if (!showsComposer(currentMode)) {
      toastController.clear();
      isMenuOpen = true;
      setMode(computeOpenMode(), { glow: 0.35 });
      return;
    }
  }
  renderComposerAttachments();
  syncComposerGeometry();
}

// Host IPC 事件订阅
window.dshIsland?.onAgentEvent((ev) => chatFeed.handleAgentEvent(ev));
// 引导卡等非 agent 事件内容需要让对话流可见，提供给 vision-guard.js 调用。
window.__islandEnsureConversationVisible = () => chatFeed.ensureConversationVisible();
window.dshIsland?.onHostReady(applyHostInfo);
window.dshIsland?.onInteractionModeChange(applyInteractionMode);
window.dshIsland?.onPlannerUpdate((state) => plannerMini.setState(state));
window.dshIsland?.onShelfUpdate(updateShelfBadge);
window.dshIsland?.onComposerAttachments?.((draft) => {
  hasLiveComposerAttachments = true;
  applyComposerAttachments(draft);
});
window.dshIsland?.onSubPanelState(({ id, open, phase }) => {
  const isOpen = Boolean(open);
  if (id === 'planner') {
    btnOpenPlannerEl?.classList.toggle('subpanel-active', isOpen);
    plannerMiniModuleEl?.classList.toggle('subpanel-active', isOpen);
  } else if (id === 'shelf') {
    btnOpenShelfEl?.classList.toggle('subpanel-active', isOpen);
  } else {
    return;
  }
  if (phase === 'open') {
    gentlePulse(0.055, 0.45);
    triggerLogoPulse();
  } else if (phase === 'retract') {
    gentlePulse(-0.035, 0.35);
  }
});

window.dshIsland?.onHoverChange((hovered) => {
  isHovered = hovered;
  if (currentMode === 'dropzone') return;
  if (currentMode === 'toast') return;
  if (hovered) {
    if (interactionMode === 'edge-peek') {
      if (isMenuOpen || isPinned || isInputFocused) {
        toastController.clear();
        setMode(computeOpenMode(), { glow: 0.45 });
      } else {
        setMode(computeLevel1Mode(), { glow: 0.38, pulseLogo: true });
      }
      return;
    }
    toastController.clear();
    isMenuOpen = true;
    setMode(computeOpenMode(), { glow: 0.48, pulseLogo: true });
  } else if (!isPinned && !hasInputFocusLock()) {
    isMenuOpen = false;
    harnessDeck?.close();
    plannerMini.setSplitOpen(false);
    plannerMini.setDraftMode(false);
    setMode(computeRestMode(), { glow: 0.28 });
  }
});

window.dshIsland?.onWindowBlur(() => {
  isInputFocused = false;
  setComposerCommandMenuOpen(false);
  setModelMenuOpen(false);
  harnessDeck?.close();
  plannerMini.setSplitOpen(false);
  plannerMini.setDraftMode(false);
  composerInputEl.blur();
  if (!isPinned && !isHovered && currentMode !== 'toast') {
    isMenuOpen = false;
    setMode(computeRestMode(), { glow: 0.25 });
  }
});

window.dshIsland?.onStateUpdate(applyStatus);
window.dshIsland?.onNotification(toastController.show);

window.dshIsland?.onControl(({ action }) => {
  if (action === 'summon') {
    toastController.clear();
    isInputFocused = true;
    isMenuOpen = true;
    setMode(computeOpenMode(), { glow: 0.5, pulseLogo: true });
    setTimeout(() => composerInputEl.focus(), 60);
  } else if (action === 'pin') {
    toastController.clear();
    isPinned = true;
    isMenuOpen = true;
    btnPinEl.classList.add('pinned');
    setMode(computeOpenMode(), { glow: 0.45, pulseLogo: true });
  } else if (action === 'unpin') {
    isPinned = false;
    btnPinEl.classList.remove('pinned');
    if (!isHovered && !hasInputFocusLock()) {
      isMenuOpen = false;
      setMode(computeRestMode(), { glow: 0.25 });
    }
  } else if (action === 'expand') {
    toastController.clear();
    isMenuOpen = true;
    setMode(computeOpenMode(), { glow: 0.5, pulseLogo: true });
  } else if (action === 'collapse') {
    toastController.clear();
    islandEl.dataset.status = lastStatus.status;
    shellEl.dataset.status = lastStatus.status;
    isPinned = false;
    isInputFocused = false;
    isMenuOpen = false;
    setModelMenuOpen(false);
    harnessDeck?.close();
    plannerMini.setSplitOpen(false);
    plannerMini.setDraftMode(false);
    composerInputEl.blur();
    btnPinEl.classList.remove('pinned');
    setMode(computeRestMode(), { glow: 0.25 });
  } else if (action === 'screen-sense') {
    toastController.clear();
    chatFeed.triggerScreenSense();
  } else if (action === 'new-chat') {
    toastController.clear();
    chatFeed.resetConversation();
  } else if (action === 'pulse') {
    gentlePulse(0.08, 0.55);
    triggerLogoPulse();
  }
});

// UI 事件绑定
islandEl.addEventListener('click', (e) => {
  if (e.target.closest('#toast-close-btn')) return;

  if (currentMode === 'toast') {
    const action = toastController.getAction();
    if (action === 'focus-harness') {
      toastController.dismiss();
      window.dshIsland?.focusHarness();
    } else if (action === 'open-planner') {
      toastController.dismiss();
      isMenuOpen = true;
      setMode(computeOpenMode(), { glow: 0.45 });
      window.dshIsland?.openPlannerWindow({ focus: true });
    } else {
      toastController.clear();
      isMenuOpen = true;
      setMode(computeOpenMode(), { glow: 0.48, pulseLogo: true });
    }
    return;
  }

  if (interactionMode !== 'edge-peek') return;
  if (currentMode === 'compact' || currentMode === 'activity') {
    toastController.clear();
    isMenuOpen = true;
    setMode(computeOpenMode(), { glow: 0.48, pulseLogo: true });
  }
});

modeSwitchEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.mode-btn');
  if (btn) selectChatMode(btn.dataset.chatMode);
});

function syncComposerGeometry() {
  if (!showsComposer(currentMode) || morphEngine.isExternallyDriven()) return;
  const target = getModeRect(currentMode);
  const current = morphEngine.getMetrics();
  if (Math.abs(current.height - target.height) > 0.01 ||
      Math.abs(current.composerExtraHeight - target.composerExtraHeight) > 0.01 ||
      Math.abs(current.attachmentHeight - target.attachmentHeight) > 0.01) {
    morphEngine.transitionTo(target, 0);
    sparkleController.wake();
  }
}

function readComposerDraft() {
  let raw = '';
  try {
    raw = window.sessionStorage?.getItem(COMPOSER_DRAFT_KEY) || '';
  } catch {
    raw = '';
  }
  if (!raw && typeof window.name === 'string' && window.name.startsWith(COMPOSER_DRAFT_WINDOW_PREFIX)) {
    raw = window.name.slice(COMPOSER_DRAFT_WINDOW_PREFIX.length);
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.value !== 'string' || parsed.value.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function clearComposerDraft() {
  try {
    window.sessionStorage?.removeItem(COMPOSER_DRAFT_KEY);
  } catch {
    // 忽略不可用的 sessionStorage
  }
  if (typeof window.name === 'string' && window.name.startsWith(COMPOSER_DRAFT_WINDOW_PREFIX)) {
    window.name = '';
  }
}

function saveComposerDraft() {
  if (!composerInputEl) return;
  const value = composerInputEl.value;
  if (value.length === 0) {
    clearComposerDraft();
    return;
  }
  const payload = JSON.stringify({
    value,
    selectionStart: composerInputEl.selectionStart ?? value.length,
    selectionEnd: composerInputEl.selectionEnd ?? value.length,
    selectionDirection: composerInputEl.selectionDirection || 'none',
  });
  let saved = false;
  try {
    if (window.sessionStorage) {
      window.sessionStorage.setItem(COMPOSER_DRAFT_KEY, payload);
      saved = true;
    }
  } catch {
    saved = false;
  }
  if (!saved) {
    window.name = `${COMPOSER_DRAFT_WINDOW_PREFIX}${payload}`;
  } else if (typeof window.name === 'string' && window.name.startsWith(COMPOSER_DRAFT_WINDOW_PREFIX)) {
    window.name = '';
  }
}

function restoreComposerDraft() {
  if (!composerInputEl) return false;
  const draft = readComposerDraft();
  if (!draft) return false;
  composerInputEl.value = draft.value;
  const maxLen = draft.value.length;
  const start = Math.max(0, Math.min(maxLen, Number(draft.selectionStart) || 0));
  const end = Math.max(0, Math.min(maxLen, Number(draft.selectionEnd) || 0));
  const dir =
    draft.selectionDirection === 'backward' || draft.selectionDirection === 'forward'
      ? draft.selectionDirection
      : 'none';
  try {
    composerInputEl.setSelectionRange(start, end, dir);
  } catch {
    // 忽略不可设选区状态
  }
  composerFormEl.classList.toggle('has-text', draft.value.trim().length > 0);
  if (showsComposer(currentMode)) {
    updateComposerExtraHeight(currentMode);
    syncComposerGeometry();
  }
  return true;
}

function syncComposerInput(opts) {
  composerFormEl.classList.toggle('has-text', composerInputEl.value.trim().length > 0);
  if (!opts?.preserveDraft) saveComposerDraft();
  if (updateComposerExtraHeight(currentMode)) syncComposerGeometry();
}

composerInputEl.addEventListener('input', () => syncComposerInput());
composerInputEl.addEventListener('select', saveComposerDraft);
composerInputEl.addEventListener('keyup', saveComposerDraft);
composerInputEl.addEventListener('mouseup', saveComposerDraft);
document.addEventListener('selectionchange', () => {
  if (document.activeElement === composerInputEl) saveComposerDraft();
});
composerInputEl.addEventListener('focus', () => {
  isInputFocused = true;
  setModelMenuOpen(false);
  syncFocusLock();
});
composerInputEl.addEventListener('blur', () => {
  isInputFocused = false;
  syncFocusLock();
  if (!composerInputEl.value.trim()) plannerMini.setDraftMode(false);
  // 提交消息时输入框会被清空并失焦，但那是流程内部动作，不是「用户想收起」。
  // 若这时照常 setMode(computeRestMode())，刚设好的 conversation 会被改回 hidden，
  // 窗口在两种尺寸间来回形变，表现为按 Enter 后整个界面抽搐一下。
  if (isSubmittingPrompt) return;
  if (!isHovered && !isPinned && !hasInputFocusLock()) {
    isMenuOpen = false;
    plannerMini.setSplitOpen(false);
    setMode(computeRestMode(), { glow: 0.25 });
  }
});
composerInputEl.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    composerFormEl.requestSubmit();
    return;
  }
  if (e.key === 'Escape') {
    if (isComposerCommandMenuOpen) return;
    if (plannerMini.isDraftMode()) {
      plannerMini.setDraftMode(false);
      return;
    }
    setModelMenuOpen(false);
    plannerMini.setSplitOpen(false);
    composerInputEl.blur();
    isInputFocused = false;
    syncFocusLock();
    if (!isPinned && !isHovered) {
      isMenuOpen = false;
      setMode(computeRestMode(), { glow: 0.25 });
    }
  }
});

composerFormEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  setComposerCommandMenuOpen(false);
  if (isSubmittingPrompt) return;
  if (chatFeed.isStreaming() && !plannerMini.isDraftMode()) {
    await window.dshIsland?.cancelTurn();
    chatFeed.setStreamingState(false);
    return;
  }

  const text = composerInputEl.value.trim();
  if (!text) {
    composerInputEl.focus();
    gentlePulse(0.04, 0.28);
    return;
  }

  // 从这里开始到本轮提交结束都算「正在提交」。
  // 必须早于清空输入框与 setMode('conversation')，否则中间触发的
  // blur 处理器会把模式改回 resting，导致窗口抽搐。
  isSubmittingPrompt = true;

  const attachmentIds = [...composerAttachmentIds];
  if (plannerMini.isDraftMode() && attachmentIds.length === 0) {
    composerInputEl.value = '';
    syncComposerInput({ preserveDraft: true });
    plannerMini.setDraftMode(false);
    expGreetingEl.textContent = '已追加至时间规划，正在梳理时间线…';
    gentlePulse(0.05, 0.35);
    try {
      await window.dshIsland?.plannerAddManual(text);
    } finally {
      clearComposerDraft();
      isSubmittingPrompt = false;
    }
    return;
  }

  setModelMenuOpen(false);
  plannerMini.setSplitOpen(false);
  plannerMini.setDraftMode(false);
  composerInputEl.value = '';
  syncComposerInput({ preserveDraft: true });

  const takeover = activeChatMode === 'task' ? harnessDeck?.getTakeoverConfig() : null;
  const activeTakeover = takeover?.active ? takeover : null;

  chatFeed.setHasConversation(true);
  setMode('conversation', { glow: 0.45 });

  const turnId = `turn-${Date.now()}`;
  const displayLabel = activeTakeover
    ? `[${activeTakeover.scheme === 'mouse' ? '鼠标接管' : '无障碍接管'}] ${text}`
    : text;
  const attachmentNames = attachmentIds.map(id => shelfItemsById.get(id)?.name).filter(Boolean);
  chatFeed.appendUserMessage(attachmentNames.length ? `${displayLabel}\n附件：${attachmentNames.join('、')}` : displayLabel);
  chatFeed.createAssistantTurn(turnId, activeModel.name, activeChatMode);
  chatFeed.setStreamingState(true);

  try {
    const result = await window.dshIsland?.submitPrompt({
      id: turnId,
      mode: activeChatMode,
      model: activeModel.id,
      text,
      takeover: activeTakeover,
      attachmentIds,
    });
    if (!result?.ok) throw new Error(result?.error || '消息发送失败，请重试。');
    clearComposerDraft();
  } catch (err) {
    if (!composerInputEl.value) {
      composerInputEl.value = text;
      syncComposerInput();
    }
    chatFeed.handleAgentEvent({ type: 'error', id: turnId, message: err.message });
  } finally {
    isSubmittingPrompt = false;
  }
});

composerPlusEl.addEventListener('click', () => {
  setComposerCommandMenuOpen(!isComposerCommandMenuOpen);
  if (isComposerCommandMenuOpen) composerCommandOptions[0].focus();
});

composerPlusEl.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  setComposerCommandMenuOpen(true);
  const item = e.key === 'ArrowDown' ? composerCommandOptions[0] : composerCommandOptions.at(-1);
  item.focus();
});

composerCommandMenuEl.addEventListener('keydown', (e) => {
  const index = composerCommandOptions.indexOf(document.activeElement);
  const count = composerCommandOptions.length;
  let nextIndex;
  switch (e.key) {
    case 'ArrowDown': nextIndex = (index + 1) % count; break;
    case 'ArrowUp': nextIndex = (index + count - 1) % count; break;
    case 'Home': nextIndex = 0; break;
    case 'End': nextIndex = count - 1; break;
    case 'Tab':
      if (e.shiftKey) {
        composerPlusEl.focus();
        setComposerCommandMenuOpen(false);
      }
      return;
    default: return;
  }
  e.preventDefault();
  composerCommandOptions[nextIndex].focus();
});

composerCommandMenuEl.addEventListener('click', (e) => {
  const option = e.target.closest('.composer-command-option');
  if (!isComposerCommandMenuOpen || !option) return;
  plannerMini.setDraftMode(false);
  // 原工程只插入一个 `/`，别名（compact/permission/model/export）仅作展示。
  // 用户要求点选后把指令自然补全，故直接补全界面已列出的别名。
  const alias = option.querySelector('.composer-command-alias')?.textContent?.trim() || '';
  const insert = alias ? `/${alias} ` : '/';
  const { selectionStart, selectionEnd } = composerInputEl;
  composerInputEl.setRangeText(insert, selectionStart, selectionEnd, 'end');
  syncComposerInput();
  composerInputEl.focus();
  setComposerCommandMenuOpen(false);
});

modelTriggerEl.addEventListener('click', (e) => {
  e.stopPropagation();
  setModelMenuOpen(!isModelMenuOpen);
  gentlePulse(0.03, 0.25);
});
modelOptionsListEl.addEventListener('mouseover', (e) => {
  const opt = e.target.closest('.model-option');
  if (opt) positionModelHighlight(opt);
});
modelOptionsListEl.addEventListener('mouseleave', () => positionModelHighlight());
modelMenuEl.addEventListener('click', async (e) => {
  const opt = e.target.closest('.model-option');
  if (!opt) return;
  const id = opt.dataset.model;
  const short = opt.dataset.short;
  const name = opt.querySelector('.model-opt-name')?.textContent || short;

  activeModel = { id, short, name };
  modelPickerEl.dataset.selected = id;
  modelCapsuleLabelEl.classList.add('switching');
  setTimeout(() => {
    modelCapsuleLabelEl.textContent = short;
    modelCapsuleLabelEl.classList.remove('switching');
  }, 110);

  modelMenuEl.querySelectorAll('.model-option').forEach((el) => {
    const selected = el === opt;
    el.classList.toggle('active', selected);
    el.setAttribute('aria-selected', String(selected));
  });
  positionModelHighlight(opt);
  setModelMenuOpen(false);
  statusPillTextEl.textContent = formatModeStatusBadge();
  if (!chatFeed.hasConversation()) expGreetingEl.textContent = `已切换至 ${name}（下次发送启用新会话）`;
  await window.dshIsland?.setAgentConfig({ model: id, mode: activeChatMode });
  gentlePulse(0.04, 0.35);
});

document.addEventListener('click', (e) => {
  if (isComposerCommandMenuOpen && !composerCommandPickerEl.contains(e.target)) setComposerCommandMenuOpen(false);
  if (isModelMenuOpen && !modelPickerEl.contains(e.target)) setModelMenuOpen(false);
  if (isHarnessWinMenuOpen && !harnessDeck?.containsTarget(e.target)) harnessDeck?.close();
  if (plannerMini.isSplitOpen() && plannerSplitSlotEl && !plannerSplitSlotEl.contains(e.target)) {
    plannerMini.setSplitOpen(false);
  }
});

document.addEventListener('focusin', (e) => {
  if (isComposerCommandMenuOpen && !composerCommandPickerEl.contains(e.target)) setComposerCommandMenuOpen(false);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (isComposerCommandMenuOpen) {
      e.preventDefault();
      composerPlusEl.focus();
      setComposerCommandMenuOpen(false);
      return;
    }
    if (isModelMenuOpen) setModelMenuOpen(false);
    if (isHarnessWinMenuOpen) harnessDeck?.close();
    if (plannerMini.isSplitOpen()) plannerMini.setSplitOpen(false);
  }
});

btnOpenShelfEl?.addEventListener('click', () => {
  gentlePulse(0.04, 0.3);
  window.dshIsland?.openShelfWindow({ toggle: true });
});
btnOpenPlannerEl.addEventListener('click', () => {
  gentlePulse(0.04, 0.3);
  window.dshIsland?.openPlannerWindow({ toggle: true });
});

// 主岛中央的动作卡（识屏 / 规划 / 手动输入 / 文件托盘）由 planner-mini.js 统一绑定，
// 这里不再重复绑定——重复会让一次点击发出两轮请求。

btnScreenRescanEl.addEventListener('click', () => chatFeed.triggerScreenSense());
btnBackToIslandEl.addEventListener('click', () => {
  chatFeed.resetConversation();
  if (currentMode !== 'expanded') {
    isMenuOpen = true;
    setMode('expanded', { glow: 0.35, pulseLogo: true });
  }
  composerInputEl.focus();
});
btnPinEl.addEventListener('click', () => {
  isPinned = !isPinned;
  btnPinEl.classList.toggle('pinned', isPinned);
  window.dshIsland?.setPinned(isPinned);
  gentlePulse(0.05, 0.3);
});

if (heroLogoEl) {
  brandMorph?.snapTo(getBrandForMode(activeChatMode));
  heroLogoEl.addEventListener('click', (e) => {
    e.stopPropagation();
    selectChatMode(activeChatMode === 'task' ? 'chat' : 'task');
  });
  heroLogoEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      selectChatMode(activeChatMode === 'task' ? 'chat' : 'task');
    }
  });
}

document.getElementById('menu-grid-harness')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.menu-card[data-harness-prompt]');
  if (!btn || !composerInputEl) return;
  const prompt = btn.dataset.harnessPrompt || '';
  if (!prompt) return;
  composerInputEl.value = prompt;
  composerInputEl.dispatchEvent(new Event('input', { bubbles: true }));
  composerInputEl.focus();
});

window.attachDropzoneController?.({
  islandEl,
  dropzoneSplitEl,
  dropZoneShelfEl,
  dropZoneDeepseekEl,
  getState: () => ({ currentMode, activeModel, activeChatMode }),
  setMode,
  computeRestMode,
  computeOpenMode,
  getModeRect,
  setMenuOpen: (v) => {
    isMenuOpen = Boolean(v);
  },
  setModelMenuOpen,
  setPlannerSplitOpen: (v) => plannerMini.setSplitOpen(v),
  setPlannerDraftMode: (v) => plannerMini.setDraftMode(v),
  setHasConversation: (v) => chatFeed.setHasConversation(v),
  clearToastState: toastController.clear,
  reportTargetPill: reportTargetPillRect,
  appendUserMessage: (t) => chatFeed.appendUserMessage(t),
  createAssistantTurn: (id, m, c) => chatFeed.createAssistantTurn(id, m, c),
  setStreamingState: (v) => chatFeed.setStreamingState(v),
  scrollFeedToBottom: () => chatFeed.scrollFeedToBottom(),
  renderMarkdown,
});

async function init() {
  try {
    const [info, pState, sState, attachmentIds] = await Promise.all([
      window.dshIsland?.getHostInfo(),
      window.dshIsland?.getPlannerState(),
      window.dshIsland?.getShelfState(),
      window.dshIsland?.getComposerAttachments?.(),
    ]);
    applyHostInfo(info);
    if (pState) plannerMini.setState(pState);
    if (sState) updateShelfBadge(sState);
    if (attachmentIds && !hasLiveComposerAttachments) applyComposerAttachments({ ids: attachmentIds });
  } catch {
    // 离线预览模式允许忽略
  }
  reportBoundsNow();
  updateModeThumb();
  sparkleController.reclaimVram();
}

window.addEventListener('beforeunload', () => {
  if (!isSubmittingPrompt) saveComposerDraft();
  brandMorph?.interrupt('unload');
});
window.addEventListener('resize', () => {
  if (composerAttachmentIds.length === 0 || !showsComposer(currentMode)) return;
  renderComposerAttachments();
  syncComposerGeometry();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    logoTransfer.finish();
    brandMorph?.interrupt('hidden');
  } else {
    brandMorph?.snapTo(getBrandForMode(activeChatMode));
    if (showsComposer(currentMode)) morphEngine.snapGeometry(getModeRect(currentMode));
  }
});

restoreComposerDraft();
requestAnimationFrame(init);
