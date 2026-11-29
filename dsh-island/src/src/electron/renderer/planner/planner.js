/**
 * 时间规划备忘录独立视窗前端核心控制器。
 * 负责状态同步、近临界阻尼自适应高度弹簧、折叠抽屉控制与生命周期定时器；
 * 24h 便签进度条/光影浮卡与单日/多日列表视图分别拆分于 `./modules/*`。
 */
const plannerFrameEl = document.getElementById('planner-frame');
const plannerWindowEl = document.getElementById('planner-window');
const plannerHeaderEl = document.querySelector('.planner-header');
const dayHeroEl = document.querySelector('.day-hero');
const scheduleNavEl = document.querySelector('.schedule-nav');
const btnToggleDetailsEl = document.getElementById('btn-toggle-details');
const ingestSectionEl = document.querySelector('.ingest-section');
const headerStarEl = document.getElementById('header-star');
const headerDateEl = document.getElementById('header-date');
const btnAlwaysShowEl = document.getElementById('btn-always-show');
const btnCloseEl = document.getElementById('btn-close');

const clockTimeEl = document.getElementById('clock-time');
const clockPctEl = document.getElementById('clock-pct');
const btnBackTodayEl = document.getElementById('btn-back-today');

const dayProgressBlockEl = document.getElementById('day-progress-block');
const dayBarNotesEl = document.getElementById('day-bar-notes');
const dayBarTrackEl = document.getElementById('day-bar-track');
const dayBarFillEl = document.getElementById('day-bar-fill');
const dayBarSegmentsEl = document.getElementById('day-bar-segments');
const dayBarNowEl = document.getElementById('day-bar-now');

const notePopoverEl = document.getElementById('note-popover');
const popPhaseEl = document.getElementById('pop-phase');
const popTimeEl = document.getElementById('pop-time');
const popDeltaEl = document.getElementById('pop-delta');
const popTitleEl = document.getElementById('pop-title');
const popNoteEl = document.getElementById('pop-note');
const popPriorityEl = document.getElementById('pop-priority');

const viewTabsThumbEl = document.getElementById('view-tabs-thumb');
const tabDayViewEl = document.getElementById('tab-day-view');
const tabDayLabelEl = document.getElementById('tab-day-label');
const badgeDayCountEl = document.getElementById('badge-day-count');
const tabMultiViewEl = document.getElementById('tab-multi-view');
const badgeFutureCountEl = document.getElementById('badge-future-count');
const dateStripEl = document.getElementById('date-strip');

const ingestFormEl = document.getElementById('ingest-form');
const ingestInputEl = document.getElementById('ingest-input');
const btnIngestScreenEl = document.getElementById('btn-ingest-screen');
const btnIngestSendEl = document.getElementById('btn-ingest-send');
const syncStatusEl = document.getElementById('sync-status');
const syncDotEl = document.getElementById('sync-dot');
const syncTextEl = document.getElementById('sync-text');
const btnClearDoneEl = document.getElementById('btn-clear-done');

const timelineScrollEl = document.getElementById('timeline-scroll');
const emptyStateEl = document.getElementById('empty-state');
const emptyTitleEl = document.getElementById('empty-title');
const emptyDescEl = document.getElementById('empty-desc');
const timelineContentEl = document.getElementById('timeline-content');

const utils = window.DeepseekPlannerUtils;
const { getLocalDateStr, formatDayHeading } = utils;

const PRIORITY_TEXT = { high: '高优先级', medium: '中优先级', low: '低优先级' };

const FRAME_PAD_X = 36;
const FRAME_PAD_TOP = 14;
const CARD_WIDTH = 466;
const MIN_CARD_HEIGHT = 296;
const MAX_CARD_HEIGHT = 656;

let plannerState = {
  conversationId: null,
  alwaysShowWindow: false,
  summary: '',
  items: [],
  busy: false,
  busyMessage: '',
  lastError: '',
};

let viewMode = 'day';
let selectedDate = getLocalDateStr();
let lastTodayStr = getLocalDateStr();
let lastRenderedMinute = -1;
const collapsedDays = new Set();
let isPanelActive = false;
let pendingStateRender = false;
let isDetailsExpanded = false;
let clockInterval = null;
let timelineRefreshInterval = null;
let heightSyncRaf = null;

// 持久化日期条高亮胶囊，不随 chips 重绘销毁
const dateStripPillEl = document.createElement('div');
dateStripPillEl.className = 'date-strip-pill';
dateStripPillEl.setAttribute('aria-hidden', 'true');
dateStripEl.appendChild(dateStripPillEl);

let scheduleViews = null;

const subPanelMotion = window.createSubPanelMotion({
  frameEl: plannerFrameEl,
  surfaceEl: plannerWindowEl,
  energyEl: plannerWindowEl.querySelector('.planner-rim-glow'),
  fullWidth: CARD_WIDTH,
  minHeight: MIN_CARD_HEIGHT,
  maxHeight: MAX_CARD_HEIGHT,
  padX: FRAME_PAD_X,
  padTop: FRAME_PAD_TOP,
  onReportBounds: (rect) => window.deepseekPlanner?.reportCardBounds(rect),
  onOpenSettled: () => {
    requestAnimationFrame(() => {
      scheduleViews?.positionViewTabsThumb();
      scheduleViews?.positionDateStripPill();
    });
  },
  onRetractDone: (seq) => window.deepseekPlanner?.notifyRetractDone(seq),
});

function measureDesiredCardHeight() {
  const headerH = plannerHeaderEl?.offsetHeight || 50;
  const heroActualH = dayHeroEl?.offsetHeight || 110;
  const currentStageH = dayBarNotesEl?.offsetHeight || 0;
  const targetStageH = dayProgressBlockEl.classList.contains('no-pins') ? 8 : 46;
  const heroTargetH = Math.max(76, heroActualH + (targetStageH - currentStageH));
  const navH = scheduleNavEl?.offsetHeight || 84;
  const toggleH = btnToggleDetailsEl?.offsetHeight || 37;

  if (!isDetailsExpanded) {
    const collapsedH = Math.ceil(headerH + heroTargetH + navH + toggleH);
    return Math.max(MIN_CARD_HEIGHT, Math.min(MAX_CARD_HEIGHT, collapsedH));
  }

  const ingestH = ingestSectionEl?.offsetHeight || 74;
  const scrollPadV = 24;
  const emptyH = emptyStateEl.style.display !== 'none' ? emptyStateEl.scrollHeight || 104 : 0;
  let contentH = 0;
  if (timelineContentEl.childElementCount > 0) {
    let collapseDelta = 0;
    timelineContentEl.querySelectorAll('.day-plan-card').forEach((card) => {
      const collapse = card.querySelector('.day-card-collapse');
      const inner = card.querySelector('.day-card-collapse-inner');
      if (!collapse || !inner) return;
      const targetInnerH = card.classList.contains('is-collapsed') ? 0 : inner.scrollHeight;
      collapseDelta += targetInnerH - collapse.offsetHeight;
    });
    contentH = Math.max(0, timelineContentEl.scrollHeight + collapseDelta);
  }

  const desired = Math.ceil(
    headerH + heroTargetH + navH + toggleH + ingestH + scrollPadV + emptyH + contentH
  );
  return Math.max(MIN_CARD_HEIGHT, Math.min(MAX_CARD_HEIGHT, desired));
}

function syncAdaptiveHeight({ immediate = false, glow = 0.28 } = {}) {
  subPanelMotion.morphHeight(measureDesiredCardHeight(), { immediate, glow });
}

function scheduleHeightSync({ immediate = false, glow = 0.28 } = {}) {
  if (immediate) {
    syncAdaptiveHeight({ immediate: true, glow: 0 });
    return;
  }
  if (heightSyncRaf) cancelAnimationFrame(heightSyncRaf);
  heightSyncRaf = requestAnimationFrame(() => {
    heightSyncRaf = null;
    syncAdaptiveHeight({ immediate: false, glow });
  });
}

function applyDetailsCollapsedClass() {
  plannerWindowEl?.classList.toggle('is-collapsed-details', !isDetailsExpanded);
  btnToggleDetailsEl?.setAttribute('aria-expanded', String(isDetailsExpanded));
}

function setDetailsExpanded(expanded, { immediate = false, glow = 0.34, syncHeight = true } = {}) {
  const next = Boolean(expanded);
  const changed = next !== isDetailsExpanded;
  isDetailsExpanded = next;
  applyDetailsCollapsedClass();
  if (syncHeight && changed) {
    scheduleHeightSync({ immediate, glow });
  }
}

function animateViewEntrance(direction = 0) {
  const px = direction > 0 ? '14px' : direction < 0 ? '-14px' : '0px';
  [timelineContentEl, emptyStateEl].forEach((el) => {
    if (!el) return;
    el.style.setProperty('--slide-x', px);
    el.classList.remove('anim-enter');
    void el.offsetWidth;
    el.classList.add('anim-enter');
  });
}

const progressStage = window.createProgressStageController({
  plannerWindowEl,
  headerStarEl,
  clockPctEl,
  dayProgressBlockEl,
  dayBarNotesEl,
  dayBarTrackEl,
  dayBarFillEl,
  dayBarSegmentsEl,
  dayBarNowEl,
  notePopoverEl,
  popPhaseEl,
  popTimeEl,
  popDeltaEl,
  popTitleEl,
  popNoteEl,
  popPriorityEl,
  timelineContentEl,
  utils,
  priorityText: PRIORITY_TEXT,
  getState: () => ({ plannerState, selectedDate }),
  onClearHoverAndTick: () => updateClockTick(),
  onLocateItem: (item) => scheduleViews.locateItemInSchedule(item),
});

scheduleViews = window.createScheduleViewsController({
  plannerWindowEl,
  viewTabsThumbEl,
  tabDayViewEl,
  tabDayLabelEl,
  badgeDayCountEl,
  tabMultiViewEl,
  badgeFutureCountEl,
  dateStripEl,
  dateStripPillEl,
  ingestInputEl,
  dayBarNotesEl,
  timelineScrollEl,
  emptyStateEl,
  emptyTitleEl,
  emptyDescEl,
  timelineContentEl,
  utils,
  getState: () => ({ plannerState, selectedDate, viewMode, isDetailsExpanded, collapsedDays }),
  getHoveredNote: () => progressStage.getHoveredNote(),
  onSwitchDate: switchSelectedDate,
  onSwitchViewMode: (nextView, nextDate) => {
    viewMode = nextView;
    if (nextDate) selectedDate = nextDate;
  },
  onExpandDetails: ({ syncHeight }) => setDetailsExpanded(true, { syncHeight }),
  scheduleHeightSync,
  measureDesiredCardHeight,
  renderAll,
});

function switchSelectedDate(nextDate, { forceDayView = true } = {}) {
  const prevDate = selectedDate;
  const dir = nextDate > prevDate ? 1 : nextDate < prevDate ? -1 : 0;
  selectedDate = nextDate;
  if (forceDayView) viewMode = 'day';
  progressStage.clearHoveredNote();
  renderAll({
    animateView: true,
    animateNotes: true,
    direction: dir,
    pulseStar: true,
    scrollDateIntoView: true,
    glow: 0.36,
  });
}

function updateClockTick({ animateSubLabel = false } = {}) {
  const now = new Date();
  const today = getLocalDateStr(now);

  if (today !== lastTodayStr) {
    const wasOnOldToday = selectedDate === lastTodayStr;
    lastTodayStr = today;
    if (wasOnOldToday) selectedDate = today;
    renderAll({ animateNotes: true, pulseStar: true });
    return;
  }

  const heading = formatDayHeading(today, now);
  headerDateEl.textContent = `${heading.dateLabel} · ${heading.weekday}`;

  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  clockTimeEl.textContent = `${hh}:${mm}:${ss}`;

  const elapsedSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  const pct = (elapsedSec / 86400) * 100;

  const isViewingToday = selectedDate === today;
  btnBackTodayEl.classList.toggle('is-visible', !isViewingToday);
  dayBarNowEl.classList.toggle('is-hidden', !isViewingToday);
  dayBarFillEl.style.opacity = isViewingToday ? '0.8' : '0.18';

  const hovered = progressStage.getHoveredNote();
  if (isViewingToday) {
    if (!hovered) progressStage.setClockPctText(`今日已过 ${pct.toFixed(1)}%`, animateSubLabel);
    dayBarFillEl.style.width = `${pct.toFixed(2)}%`;
    dayBarNowEl.style.left = `${pct.toFixed(2)}%`;
  } else {
    if (!hovered) {
      const selHeading = formatDayHeading(selectedDate, now);
      progressStage.setClockPctText(`正在查看 ${selHeading.fullLabel}`, animateSubLabel);
    }
    dayBarFillEl.style.width = '100%';
  }

  const nowMins = now.getHours() * 60 + now.getMinutes();
  if (!hovered) progressStage.applyAtmosphere(nowMins);

  if (nowMins !== lastRenderedMinute) {
    lastRenderedMinute = nowMins;
    if (!hovered) progressStage.renderProgressNotes(now);
  }
}

function renderAll({
  animateView = false,
  animateNotes = false,
  direction = 0,
  pulseStar = false,
  scrollDateIntoView = false,
  immediateHeight = false,
  glow = 0.28,
} = {}) {
  const now = new Date();
  const items = plannerState.items || [];

  btnAlwaysShowEl.classList.toggle('pinned', Boolean(plannerState.alwaysShowWindow));
  btnAlwaysShowEl.setAttribute('aria-checked', String(Boolean(plannerState.alwaysShowWindow)));

  const busy = Boolean(plannerState.busy);
  btnIngestScreenEl.disabled = busy;
  btnIngestSendEl.disabled = busy;
  btnClearDoneEl.classList.toggle('is-visible', items.some((it) => it.done));

  syncStatusEl.classList.toggle('error', Boolean(plannerState.lastError) && !busy);
  syncDotEl.className = `sync-dot${busy ? ' busy' : plannerState.lastError ? ' error' : ''}`;

  if (busy) syncTextEl.textContent = plannerState.busyMessage || 'Harness 正在整理时间线…';
  else if (plannerState.lastError) syncTextEl.textContent = plannerState.lastError;
  else if (plannerState.summary) syncTextEl.textContent = plannerState.summary;
  else syncTextEl.textContent = 'Harness统一主会话就绪 · 跨模块持续累积';

  if (pulseStar) progressStage.triggerStarFlourish();

  lastRenderedMinute = now.getHours() * 60 + now.getMinutes();
  scheduleViews.renderNavSummaryAndTabs(now);
  scheduleViews.renderDateStrip(now, { scrollDateIntoView });
  progressStage.renderProgressNotes(now, { animateNotes, direction });
  updateClockTick({ animateSubLabel: animateNotes || animateView });

  if (viewMode === 'day') scheduleViews.renderDayTimeline(now, { stagger: animateView });
  else scheduleViews.renderMultiDayBoard(now, { stagger: animateView });

  if (animateView) animateViewEntrance(direction);

  applyDetailsCollapsedClass();
  scheduleHeightSync({ immediate: immediateHeight, glow });
}

function stopBackgroundTimers() {
  if (clockInterval) {
    clearInterval(clockInterval);
    clockInterval = null;
  }
  if (timelineRefreshInterval) {
    clearInterval(timelineRefreshInterval);
    timelineRefreshInterval = null;
  }
}

function startBackgroundTimers() {
  if (!isPanelActive || document.hidden) return;
  if (!clockInterval) clockInterval = setInterval(() => updateClockTick(), 1000);
  if (!timelineRefreshInterval) {
    timelineRefreshInterval = setInterval(() => {
      if (!progressStage.getHoveredNote()) {
        if (viewMode === 'day') scheduleViews.renderDayTimeline(new Date());
        else scheduleViews.renderMultiDayBoard(new Date());
      }
    }, 30000);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopBackgroundTimers();
  else if (isPanelActive) {
    updateClockTick();
    startBackgroundTimers();
  }
});

window.deepseekPlanner?.onLifecycle((ev) => {
  if (ev?.phase === 'open' || ev?.phase === 'open-immediate') {
    isPanelActive = true;
    setDetailsExpanded(false, { immediate: true, glow: 0, syncHeight: false });
    if (pendingStateRender) {
      pendingStateRender = false;
      renderAll({ immediateHeight: true });
    } else {
      updateClockTick();
    }
    startBackgroundTimers();
    subPanelMotion.morphHeight(measureDesiredCardHeight(), { immediate: false, glow: 0 });
  } else if (ev?.phase === 'retract') {
    isPanelActive = false;
    stopBackgroundTimers();
    progressStage.clearHoveredNote();
  }
  subPanelMotion.applyLifecycle(ev);
});

btnToggleDetailsEl?.addEventListener('click', () => {
  setDetailsExpanded(!isDetailsExpanded, { glow: 0.34 });
});

btnAlwaysShowEl.addEventListener('click', () => {
  const next = !plannerState.alwaysShowWindow;
  plannerState.alwaysShowWindow = next;
  renderAll({ glow: 0.16 });
  window.deepseekPlanner?.setAlwaysShow(next);
});

btnCloseEl.addEventListener('click', () => window.deepseekPlanner?.closeWindow());

btnBackTodayEl.addEventListener('click', () => {
  const today = getLocalDateStr();
  if (selectedDate === today && viewMode === 'day') return;
  switchSelectedDate(today, { forceDayView: true });
});

tabDayViewEl.addEventListener('click', () => {
  if (viewMode === 'day') return;
  viewMode = 'day';
  renderAll({ animateView: true, direction: -1, pulseStar: true, glow: 0.32 });
});

tabMultiViewEl.addEventListener('click', () => {
  if (viewMode === 'multi') return;
  viewMode = 'multi';
  renderAll({ animateView: true, direction: 1, pulseStar: true, glow: 0.32 });
});

dateStripEl.addEventListener(
  'wheel',
  (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      dateStripEl.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  },
  { passive: false }
);

btnIngestScreenEl.addEventListener('click', async () => {
  if (plannerState.busy) return;
  await window.deepseekPlanner?.addScreen(selectedDate);
});

ingestFormEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (plannerState.busy) return;
  const text = ingestInputEl.value.trim();
  if (!text) {
    ingestInputEl.focus();
    return;
  }
  ingestInputEl.value = '';
  await window.deepseekPlanner?.addManual(text, selectedDate);
});

btnClearDoneEl.addEventListener('click', () => window.deepseekPlanner?.clearCompleted());

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.activeElement !== ingestInputEl) {
    window.deepseekPlanner?.closeWindow();
  }
});

window.deepseekPlanner?.onStateUpdate((next) => {
  if (!next) return;
  const wasBusy = Boolean(plannerState.busy);
  const prevCount = (plannerState.items || []).length;
  const nextCount = (next.items || []).length;
  plannerState = next;
  if (next.busy && !wasBusy && !isDetailsExpanded) {
    isDetailsExpanded = true;
    applyDetailsCollapsedClass();
  }
  progressStage.clearHoveredNote();
  if (!isPanelActive) {
    pendingStateRender = true;
    return;
  }
  const countChanged = prevCount !== nextCount;
  renderAll({
    animateView: countChanged,
    animateNotes: countChanged,
    pulseStar: countChanged,
    glow: countChanged ? 0.34 : 0.14,
  });
});

/**
 * 选择打开时必须展示的日期。
 *
 * 原实现固定停在「今天」，于是只要用户的安排都在明天或以后，
 * 重启后就只能看到「今日暂无时间规划」，误以为数据丢了。
 *
 * 这里按优先级挑一个「有内容」的日期：
 *   1. 今天有未完成项 → 今天
 *   2. 否则取今天之后最近的一天
 *   3. 否则取今天之前最近的一天
 *   4. 都没有 → 今天
 *
 * @param {Array<{ date?: string, done?: boolean }>} items
 * @returns {string} YYYY-MM-DD
 */
function pickInitialDate(items) {
  const today = getLocalDateStr();
  const list = Array.isArray(items) ? items : [];
  const dates = [...new Set(
    list
      .filter((it) => it && !it.done && /^\d{4}-\d{2}-\d{2}$/.test(String(it.date || '')))
      .map((it) => String(it.date)),
  )].sort();

  if (dates.length === 0) return today;
  if (dates.includes(today)) return today;

  const future = dates.find((d) => d > today);
  if (future) return future;

  return dates[dates.length - 1];
}

async function init() {
  applyDetailsCollapsedClass();
  try {
    const initial = await window.deepseekPlanner?.getState();
    if (initial) {
      plannerState = initial;
      // 只在首次加载时定位；后续 onStateUpdate 不再改日期，避免打断用户浏览。
      const pick = pickInitialDate(plannerState.items);
      if (pick !== selectedDate) {
        selectedDate = pick;
        viewMode = 'day';
      }
    }
  } catch {
    // 离线预览允许忽略
  }
  renderAll({ immediateHeight: !isPanelActive });
  if (!isPanelActive) {
    requestAnimationFrame(() => {
      scheduleViews.positionViewTabsThumb();
      scheduleViews.positionDateStripPill();
      if (!isPanelActive) scheduleHeightSync({ immediate: true });
    });
  }

  if (!window.deepseekPlanner) {
    isPanelActive = true;
    startBackgroundTimers();
    subPanelMotion.applyLifecycle({ phase: 'open-immediate', dockSide: 'right' });
  }
}

init();
