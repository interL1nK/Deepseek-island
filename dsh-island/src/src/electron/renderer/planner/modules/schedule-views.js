/**
 * 时间规划视窗「单日时间轴 + 多日日程卡片看板 + 顶部日期选择条」视图渲染控制器。
 */
window.createScheduleViewsController = function createScheduleViewsController({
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
  getState,
  getHoveredNote,
  onSwitchDate,
  onSwitchViewMode,
  onExpandDetails,
  scheduleHeightSync,
  measureDesiredCardHeight,
  renderAll,
}) {
  const {
    escapeHtml,
    getLocalDateStr,
    formatDayHeading,
    parseMinutes,
    evaluateItemTiming,
    groupItemsByDate,
    buildDateStripDays,
  } = utils;

  function positionViewTabsThumb() {
    if (!viewTabsThumbEl) return;
    const { viewMode } = getState();
    const activeBtn = viewMode === 'multi' ? tabMultiViewEl : tabDayViewEl;
    if (!activeBtn) return;
    viewTabsThumbEl.style.width = `${activeBtn.offsetWidth}px`;
    viewTabsThumbEl.style.transform = `translateX(${Math.max(0, activeBtn.offsetLeft - 3)}px)`;
  }

  function positionDateStripPill({ scrollIntoView = false } = {}) {
    const activeChip = dateStripEl.querySelector('.date-chip.active');
    if (!activeChip) {
      dateStripPillEl.style.opacity = '0';
      return;
    }
    dateStripPillEl.style.opacity = '1';
    dateStripPillEl.style.width = `${activeChip.offsetWidth}px`;
    dateStripPillEl.style.transform = `translateX(${activeChip.offsetLeft}px)`;

    if (scrollIntoView) {
      const targetLeft = Math.max(
        0,
        activeChip.offsetLeft - (dateStripEl.clientWidth - activeChip.offsetWidth) / 2
      );
      dateStripEl.scrollTo({ left: targetLeft, behavior: 'smooth' });
    }
  }

  function renderDateStrip(now = new Date(), { scrollDateIntoView = false } = {}) {
    const { plannerState, selectedDate, viewMode } = getState();
    const today = getLocalDateStr(now);
    const items = plannerState.items || [];
    const days = buildDateStripDays(items, now, 7);

    const byDate = new Map();
    for (const item of items) {
      const key = item.date || today;
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key).push(item);
    }

    dateStripEl.querySelectorAll('.date-chip').forEach((el) => el.remove());

    for (const dateStr of days) {
      const h = formatDayHeading(dateStr, now);
      const list = byDate.get(dateStr) || [];
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `date-chip${dateStr === selectedDate ? ' active' : ''}${dateStr === today ? ' is-today' : ''}`;
      chip.setAttribute('role', 'option');
      chip.setAttribute('aria-selected', String(dateStr === selectedDate));
      chip.title = `${h.fullLabel} (${list.length} 项安排)`;

      const dotsHtml = list
        .slice(0, 3)
        .map((it) => {
          const cls = it.done ? 'done' : h.dayDiff < 0 ? 'overdue' : '';
          return `<span class="chip-dot ${cls}"></span>`;
        })
        .join('');

      chip.innerHTML = `
        <span class="chip-top">${escapeHtml(h.shortLabel)}</span>
        <span class="chip-day">${escapeHtml(h.dayNum)}</span>
        <span class="chip-dots">${dotsHtml}</span>
      `;

      chip.addEventListener('click', () => {
        if (dateStr === selectedDate && viewMode === 'day') return;
        onSwitchDate(dateStr, { forceDayView: true });
      });

      dateStripEl.appendChild(chip);
    }

    requestAnimationFrame(() => positionDateStripPill({ scrollIntoView: scrollDateIntoView }));
  }

  function buildPlanItemElement(item, now) {
    const { selectedDate } = getState();
    const today = getLocalDateStr(now);
    const timing = evaluateItemTiming(item, now);
    const row = document.createElement('div');
    row.className = `plan-item${item.done ? ' done' : ''}`;
    row.dataset.itemId = item.id;

    const timeRange = item.startTime
      ? item.endTime
        ? `${item.startTime}–${item.endTime}`
        : item.startTime
      : item.date === today
      ? '全天'
      : '当天待办';

    row.innerHTML = `
      <button type="button" class="plan-check" title="标记完成/未完成">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"/>
        </svg>
      </button>
      <div class="plan-body">
        <div class="plan-top-line">
          <span class="plan-title">${escapeHtml(item.title)}</span>
          <span class="plan-delta ${timing.kind}">${escapeHtml(timing.label)}</span>
        </div>
        <div class="plan-meta">
          <span class="priority-dot priority-${escapeHtml(item.priority || 'medium')}"></span>
          <span class="plan-time">${escapeHtml(timeRange)}</span>
          ${item.note ? `<span class="plan-note">${escapeHtml(item.note)}</span>` : ''}
        </div>
      </div>
      <button type="button" class="plan-delete" title="删除此项">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
          <path d="M18 6L6 18M6 6l12 12"/>
        </svg>
      </button>
    `;

    row.querySelector('.plan-check').addEventListener('click', () => {
      window.deepseekPlanner?.toggleDone(item.id);
    });
    row.querySelector('.plan-delete').addEventListener('click', () => {
      if (row.classList.contains('is-removing')) return;
      row.classList.add('is-removing');
      setTimeout(() => {
        window.deepseekPlanner?.deleteItem(item.id);
      }, 175);
    });

    row.addEventListener('mouseenter', () => {
      if (!item.startTime || item.date !== selectedDate) return;
      if (parseMinutes(item.startTime) === null) return;
      const pin = dayBarNotesEl.querySelector(`.bar-note-pin[aria-label^="${CSS.escape(item.startTime)}"]`);
      pin?.classList.add('is-active');
    });
    row.addEventListener('mouseleave', () => {
      if (!getHoveredNote()) {
        dayBarNotesEl.querySelectorAll('.bar-note-pin.is-active').forEach((el) => el.classList.remove('is-active'));
      }
    });

    return { row, timing };
  }

  function renderDayTimeline(now, { stagger = false } = {}) {
    const { plannerState, selectedDate } = getState();
    const today = getLocalDateStr(now);
    const items = plannerState.items || [];
    const dayItems = items.filter((it) => it.date === selectedDate);
    const futureCount = items.filter((it) => it.date !== today && !it.done).length;
    const heading = formatDayHeading(selectedDate, now);

    if (dayItems.length === 0) {
      emptyStateEl.style.display = 'flex';
      emptyTitleEl.textContent =
        selectedDate === today ? '今日暂无时间规划' : `${heading.fullLabel} 暂无安排`;
      emptyDescEl.textContent =
        selectedDate === today
          ? '点击上方「识屏」直接提取屏幕日程，或手动输入一条安排；如有后续日期安排可切换到「多日日程表」查看。'
          : `你可以在上方输入框直接为 ${heading.dateLabel} 补充安排，所有记录都在同一Harness会话中累积。`;
      timelineContentEl.innerHTML = '';

      if (selectedDate === today && futureCount > 0) {
        const futureDays = new Set(items.filter((i) => i.date > today).map((i) => i.date)).size;
        const bridge = document.createElement('button');
        bridge.type = 'button';
        bridge.className = 'future-bridge-btn';
        bridge.innerHTML = `
          <span>后续日期（${futureDays} 天）还有 ${futureCount} 项待办安排</span>
          <span>切换到多日日程表 →</span>
        `;
        bridge.addEventListener('click', () => {
          onSwitchViewMode('multi');
          renderAll({ animateView: true, direction: 1, pulseStar: true, glow: 0.34 });
        });
        timelineContentEl.appendChild(bridge);
      }
      return;
    }

    emptyStateEl.style.display = 'none';
    timelineContentEl.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'day-timeline-head';
    const pendingLen = dayItems.filter((i) => !i.done).length;
    head.innerHTML = `
      <span class="day-timeline-title">
        <span class="day-timeline-pill">${escapeHtml(heading.shortLabel)}</span>
        <span>${escapeHtml(heading.dateLabel)} ${escapeHtml(heading.weekday)}</span>
      </span>
      <span class="day-timeline-stats">待办 ${pendingLen} / 共 ${dayItems.length} 项</span>
    `;
    timelineContentEl.appendChild(head);

    const rail = document.createElement('div');
    rail.className = 'day-rail';

    dayItems.forEach((item, idx) => {
      const wrap = document.createElement('div');
      wrap.className = `rail-item-wrap${stagger ? ' stagger-in' : ''}`;
      if (stagger) wrap.style.setProperty('--stagger-i', String(Math.min(idx, 8)));
      const { row, timing } = buildPlanItemElement(item, now);
      const node = document.createElement('span');
      node.className = `rail-node ${timing.kind}`;
      wrap.appendChild(node);
      wrap.appendChild(row);
      rail.appendChild(wrap);
    });
    timelineContentEl.appendChild(rail);

    if (selectedDate === today && futureCount > 0) {
      const futureDays = new Set(items.filter((i) => i.date > today).map((i) => i.date)).size;
      const bridge = document.createElement('button');
      bridge.type = 'button';
      bridge.className = 'future-bridge-btn';
      bridge.innerHTML = `
        <span>另有后续 ${futureDays} 天的 ${futureCount} 项已排程安排</span>
        <span>查看多日日程表 →</span>
      `;
      bridge.addEventListener('click', () => {
        onSwitchViewMode('multi');
        renderAll({ animateView: true, direction: 1, pulseStar: true, glow: 0.34 });
      });
      timelineContentEl.appendChild(bridge);
    }
  }

  function attachCardAccordion(card, dayKey) {
    const { collapsedDays } = getState();
    const toggleBtn = card.querySelector('.day-card-toggle');
    if (!toggleBtn) return;
    toggleBtn.setAttribute('aria-expanded', String(!collapsedDays.has(dayKey)));
    toggleBtn.addEventListener('click', () => {
      const willCollapse = !card.classList.contains('is-collapsed');
      card.classList.toggle('is-collapsed', willCollapse);
      if (willCollapse) collapsedDays.add(dayKey);
      else collapsedDays.delete(dayKey);
      toggleBtn.setAttribute('aria-expanded', String(!willCollapse));
      scheduleHeightSync({ glow: 0.22 });
      setTimeout(() => {
        const desired = measureDesiredCardHeight();
        const actualH = parseFloat(plannerWindowEl.style.height || '656');
        if (Math.abs(desired - actualH) > 4) {
          scheduleHeightSync({ glow: 0 });
        }
      }, 300);
    });
  }

  function renderMultiDayBoard(now, { stagger = false } = {}) {
    const { plannerState, collapsedDays } = getState();
    const today = getLocalDateStr(now);
    const items = plannerState.items || [];
    const otherItems = items.filter((it) => it.date !== today);

    if (otherItems.length === 0) {
      emptyStateEl.style.display = 'flex';
      emptyTitleEl.textContent = '暂无今天以外的日程安排';
      emptyDescEl.textContent =
        '在顶部日期条选择明天或任意未来日期，或直接在输入框中描述「明天/下周三」的计划，系统会自动按每日卡片拆开整理。';
      timelineContentEl.innerHTML = '';
      return;
    }

    emptyStateEl.style.display = 'none';
    timelineContentEl.innerHTML = '';

    let cardIndex = 0;
    const pastUndone = otherItems.filter((it) => it.date < today && !it.done);
    const futureItems = otherItems.filter((it) => it.date > today);

    if (pastUndone.length > 0) {
      const key = '__overdue__';
      const isCollapsed = collapsedDays.has(key);
      const card = document.createElement('section');
      card.className = `day-plan-card is-overdue-box${isCollapsed ? ' is-collapsed' : ''}${
        stagger ? ' stagger-in' : ''
      }`;
      if (stagger) card.style.setProperty('--stagger-i', String(Math.min(cardIndex++, 8)));
      card.innerHTML = `
        <div class="day-card-head">
          <button type="button" class="day-card-toggle" title="展开/收起列表">
            <svg class="day-card-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6"/>
            </svg>
            <span class="day-card-title-wrap">
              <span class="day-card-title">往日未完成</span>
              <span class="day-card-count">${pastUndone.length} 项</span>
            </span>
          </button>
        </div>
        <div class="day-card-collapse">
          <div class="day-card-collapse-inner">
            <div class="day-card-items"></div>
          </div>
        </div>
      `;
      const listEl = card.querySelector('.day-card-items');
      for (const item of pastUndone) {
        const { row } = buildPlanItemElement(item, now);
        listEl.appendChild(row);
      }
      attachCardAccordion(card, key);
      timelineContentEl.appendChild(card);
    }

    const dayGroups = groupItemsByDate(futureItems);
    for (const group of dayGroups) {
      const h = formatDayHeading(group.date, now);
      const pendingCount = group.items.filter((i) => !i.done).length;
      const isCollapsed = collapsedDays.has(group.date);

      const card = document.createElement('section');
      card.className = `day-plan-card${isCollapsed ? ' is-collapsed' : ''}${
        stagger ? ' stagger-in' : ''
      }`;
      if (stagger) card.style.setProperty('--stagger-i', String(Math.min(cardIndex++, 8)));

      const miniDots = group.items
        .map((it) => {
          const mins = parseMinutes(it.startTime);
          if (mins === null) return '';
          const leftPct = Math.max(4, Math.min(96, (mins / 1440) * 100));
          return `<span class="day-mini-dot${it.done ? ' done' : ''}" style="left:${leftPct.toFixed(1)}%" title="${escapeHtml(it.startTime)} ${escapeHtml(it.title)}"></span>`;
        })
        .join('');

      card.innerHTML = `
        <div class="day-card-head">
          <button type="button" class="day-card-toggle" title="展开/收起当日安排">
            <svg class="day-card-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6"/>
            </svg>
            <span class="day-card-title-wrap">
              <span class="day-card-title">${escapeHtml(h.fullLabel)}</span>
              <span class="day-card-count">待办 ${pendingCount}/${group.items.length}</span>
            </span>
          </button>
          <button type="button" class="day-card-open">查看当日时间轴 →</button>
        </div>
        <div class="day-mini-track" aria-hidden="true">${miniDots}</div>
        <div class="day-card-collapse">
          <div class="day-card-collapse-inner">
            <div class="day-card-items"></div>
          </div>
        </div>
      `;

      card.querySelector('.day-card-open').addEventListener('click', () => {
        onSwitchDate(group.date, { forceDayView: true });
      });
      attachCardAccordion(card, group.date);

      const listEl = card.querySelector('.day-card-items');
      for (const item of group.items) {
        const { row } = buildPlanItemElement(item, now);
        listEl.appendChild(row);
      }

      timelineContentEl.appendChild(card);
    }
  }

  function renderNavSummaryAndTabs(now = new Date()) {
    const { plannerState, selectedDate, viewMode } = getState();
    const today = getLocalDateStr(now);
    const items = plannerState.items || [];
    const selectedHeading = formatDayHeading(selectedDate, now);

    const dayPending = items.filter((it) => it.date === selectedDate && !it.done).length;
    const futureOrOther = items.filter((it) => it.date !== today && !it.done).length;

    tabDayLabelEl.textContent = selectedDate === today ? '今日时间线' : `${selectedHeading.shortLabel}时间线`;
    badgeDayCountEl.textContent = String(dayPending);
    badgeFutureCountEl.textContent = String(futureOrOther);

    tabDayViewEl.classList.toggle('active', viewMode === 'day');
    tabDayViewEl.setAttribute('aria-selected', String(viewMode === 'day'));
    tabMultiViewEl.classList.toggle('active', viewMode === 'multi');
    tabMultiViewEl.setAttribute('aria-selected', String(viewMode === 'multi'));

    requestAnimationFrame(positionViewTabsThumb);

    ingestInputEl.placeholder =
      selectedDate === today
        ? '补充今日安排，如「14:30 开会，今晚 8 点复习」…'
        : `为 ${selectedHeading.fullLabel} 补充安排（自动归入该日）…`;
  }

  function locateItemInSchedule(item) {
    if (!item) return;
    const { selectedDate, viewMode, isDetailsExpanded } = getState();
    const dateChanged = Boolean(item.date && item.date !== selectedDate);
    const prevDate = selectedDate;
    const nextDate = item.date || selectedDate;
    const needsRender = dateChanged || viewMode !== 'day';
    const wasCollapsed = !isDetailsExpanded;

    onSwitchViewMode('day', nextDate);
    if (wasCollapsed) {
      onExpandDetails({ syncHeight: !needsRender });
    }

    if (needsRender) {
      const dir = nextDate > prevDate ? 1 : nextDate < prevDate ? -1 : -1;
      renderAll({
        animateView: true,
        animateNotes: dateChanged,
        direction: dir,
        pulseStar: true,
        scrollDateIntoView: true,
        glow: 0.34,
      });
    }

    const scrollAndFlashRow = () => {
      if (plannerWindowEl) plannerWindowEl.scrollTop = 0;
      const row = timelineContentEl.querySelector(`.plan-item[data-item-id="${CSS.escape(item.id)}"]`);
      if (!row || !timelineScrollEl) return;

      if (timelineScrollEl.scrollHeight > timelineScrollEl.clientHeight + 2) {
        const rowRect = row.getBoundingClientRect();
        const boxRect = timelineScrollEl.getBoundingClientRect();
        const targetTop =
          timelineScrollEl.scrollTop +
          (rowRect.top - boxRect.top) -
          Math.max(0, (timelineScrollEl.clientHeight - rowRect.height) / 2);
        timelineScrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }

      row.classList.remove('is-flash');
      void row.offsetWidth;
      row.classList.add('is-flash');
    };

    if (wasCollapsed) setTimeout(scrollAndFlashRow, 260);
    else requestAnimationFrame(scrollAndFlashRow);
  }

  return {
    positionViewTabsThumb,
    positionDateStripPill,
    renderDateStrip,
    renderDayTimeline,
    renderMultiDayBoard,
    renderNavSummaryAndTabs,
    locateItemInSchedule,
  };
};
