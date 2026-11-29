/**
 * 时间规划视窗「24 小时便签进度条 + 7 段昼夜光影氛围 + 悬停详情浮卡」独立控制器。
 */
window.createProgressStageController = function createProgressStageController({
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
  priorityText,
  getState,
  onClearHoverAndTick,
  onLocateItem,
}) {
  const { escapeHtml, getLocalDateStr, parseMinutes, getTimeAtmosphere, evaluateItemTiming } = utils;
  let hoveredNote = null;
  let hoverLeaveTimer = null;

  function triggerStarFlourish() {
    if (!headerStarEl) return;
    headerStarEl.classList.remove('is-flourish');
    void headerStarEl.offsetWidth;
    headerStarEl.classList.add('is-flourish');
  }

  function triggerBarSweep() {
    if (!dayBarTrackEl) return;
    dayBarTrackEl.classList.remove('is-bar-sweeping');
    void dayBarTrackEl.offsetWidth;
    dayBarTrackEl.classList.add('is-bar-sweeping');
  }

  function setClockPctText(nextText, animate = false) {
    if (clockPctEl.textContent === nextText) return;
    if (animate) {
      clockPctEl.classList.add('is-swapping');
      setTimeout(() => {
        clockPctEl.textContent = nextText;
        clockPctEl.classList.remove('is-swapping');
      }, 95);
    } else {
      clockPctEl.textContent = nextText;
    }
  }

  function applyAtmosphere(minutesOfDay, previewMeta = null) {
    const atm = getTimeAtmosphere(minutesOfDay);
    plannerWindowEl.dataset.timePhase = atm.phase;
    plannerWindowEl.style.setProperty('--orb-x', `${atm.orbX.toFixed(1)}%`);
    plannerWindowEl.style.setProperty('--orb-y', `${atm.orbY.toFixed(1)}%`);

    const isPreview = Boolean(previewMeta);
    plannerWindowEl.classList.toggle('is-previewing-time', isPreview);
    if (isPreview) {
      clockPctEl.classList.remove('is-swapping');
      clockPctEl.textContent = `预览 ${atm.name} · ${previewMeta.timeLabel}`;
    }
  }

  function showNotePopover(item, pinEl, timing) {
    const startMins = parseMinutes(item.startTime);
    const atm = getTimeAtmosphere(startMins ?? 720);
    const timeRange = item.endTime ? `${item.startTime}–${item.endTime}` : item.startTime;

    popPhaseEl.textContent = `${atm.icon} ${atm.name} · ${atm.tagline}`;
    popTimeEl.textContent = timeRange;
    popDeltaEl.textContent = timing.label;
    popTitleEl.textContent = item.title;

    if (item.note) {
      popNoteEl.textContent = item.note;
      popNoteEl.style.display = 'block';
    } else {
      popNoteEl.style.display = 'none';
    }
    popPriorityEl.textContent = priorityText[item.priority] || '中优先级';

    const containerW = dayProgressBlockEl.clientWidth || 440;
    const popW = notePopoverEl.offsetWidth || 256;
    const pinCenterX = pinEl.offsetLeft;
    const clampedLeft = Math.max(6, Math.min(containerW - popW - 6, pinCenterX - popW / 2));
    const originX = Math.max(16, Math.min(popW - 16, pinCenterX - clampedLeft));

    notePopoverEl.style.left = `${Math.round(clampedLeft)}px`;
    notePopoverEl.style.setProperty('--pop-origin-x', `${Math.round(originX)}px`);
    notePopoverEl.classList.add('visible');
    notePopoverEl.setAttribute('aria-hidden', 'false');
  }

  function hideNotePopover() {
    notePopoverEl.classList.remove('visible');
    notePopoverEl.setAttribute('aria-hidden', 'true');
  }

  function setLinkedListItem(itemId) {
    timelineContentEl.querySelectorAll('.plan-item.is-linked').forEach((el) => {
      el.classList.remove('is-linked');
    });
    if (!itemId) return;
    const target = timelineContentEl.querySelector(`.plan-item[data-item-id="${CSS.escape(itemId)}"]`);
    target?.classList.add('is-linked');
  }

  function handlePinEnter(item, pinEl, timing, startMins) {
    if (hoverLeaveTimer) {
      clearTimeout(hoverLeaveTimer);
      hoverLeaveTimer = null;
    }

    hoveredNote = { itemId: item.id, minutesOfDay: startMins, timeLabel: item.startTime };

    dayBarNotesEl.querySelectorAll('.bar-note-pin.is-active').forEach((el) => {
      el.classList.remove('is-active');
    });
    pinEl.classList.add('is-active');

    applyAtmosphere(startMins, { timeLabel: item.startTime });
    showNotePopover(item, pinEl, timing);
    setLinkedListItem(item.id);
  }

  function handlePinLeave() {
    if (hoverLeaveTimer) clearTimeout(hoverLeaveTimer);
    hoverLeaveTimer = setTimeout(() => {
      hoverLeaveTimer = null;
      hoveredNote = null;
      dayBarNotesEl.querySelectorAll('.bar-note-pin.is-active').forEach((el) => {
        el.classList.remove('is-active');
      });
      hideNotePopover();
      setLinkedListItem(null);
      onClearHoverAndTick();
    }, 60);
  }

  function renderProgressNotes(now = new Date(), { animateNotes = false, direction = 0 } = {}) {
    const { plannerState, selectedDate } = getState();
    const today = getLocalDateStr(now);
    const isToday = selectedDate === today;
    const dayItems = (plannerState.items || []).filter((it) => it.date === selectedDate);
    const timedItems = dayItems
      .map((item) => ({ item, startMins: parseMinutes(item.startTime) }))
      .filter((entry) => entry.startMins !== null)
      .sort((a, b) => a.startMins - b.startMins);

    dayBarNotesEl.innerHTML = '';
    dayBarSegmentsEl.innerHTML = '';
    dayProgressBlockEl.classList.toggle('no-pins', timedItems.length === 0);

    if (animateNotes) triggerBarSweep();

    const lastTierPct = { low: -999, high: -999 };

    timedItems.forEach(({ item, startMins }, idx) => {
      const timing = evaluateItemTiming(item, now);
      const startPct = Math.max(3, Math.min(97, (startMins / 1440) * 100));
      const staggerOrder = direction < 0 ? Math.max(0, timedItems.length - 1 - idx) : idx;
      const delayMs = Math.min(220, staggerOrder * 28);

      let tier = 'low';
      if (startPct - lastTierPct.low < 11.5) {
        tier = startPct - lastTierPct.high >= 11.5 || lastTierPct.low >= lastTierPct.high ? 'high' : 'low';
      }
      lastTierPct[tier] = startPct;

      const endMins = parseMinutes(item.endTime);
      if (endMins !== null && endMins > startMins) {
        const seg = document.createElement('div');
        seg.className = `bar-segment ${timing.kind}${animateNotes ? ' is-entering' : ''}`;
        if (animateNotes) seg.style.setProperty('--seg-delay', `${delayMs}ms`);
        const rawStartPct = (startMins / 1440) * 100;
        const widthPct = Math.max(1.2, ((endMins - startMins) / 1440) * 100);
        seg.style.left = `${rawStartPct.toFixed(2)}%`;
        seg.style.width = `${widthPct.toFixed(2)}%`;
        dayBarSegmentsEl.appendChild(seg);
      }

      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = `bar-note-pin tier-${tier} ${timing.kind}${animateNotes ? ' is-entering' : ''}`;
      pin.style.left = `${startPct.toFixed(2)}%`;
      if (animateNotes) pin.style.setProperty('--pin-delay', `${delayMs}ms`);
      pin.setAttribute('aria-label', `${item.startTime} ${item.title}`);
      pin.innerHTML = `
        <span class="pin-card">
          <span class="pin-dot"></span>
          <span class="pin-time">${escapeHtml(item.startTime)}</span>
        </span>
        <span class="pin-stem"></span>
        <span class="pin-anchor"></span>
      `;

      pin.addEventListener('mouseenter', () => handlePinEnter(item, pin, timing, startMins));
      pin.addEventListener('mouseleave', handlePinLeave);
      pin.addEventListener('focus', () => handlePinEnter(item, pin, timing, startMins));
      pin.addEventListener('blur', handlePinLeave);
      pin.addEventListener('click', () => onLocateItem(item));

      dayBarNotesEl.appendChild(pin);
    });

    dayBarNowEl.classList.toggle('is-hidden', !isToday);
    dayBarFillEl.style.opacity = isToday ? '0.8' : '0.18';
  }

  return {
    getHoveredNote: () => hoveredNote,
    clearHoveredNote: () => {
      hoveredNote = null;
      hideNotePopover();
    },
    triggerStarFlourish,
    setClockPctText,
    applyAtmosphere,
    renderProgressNotes,
  };
};
