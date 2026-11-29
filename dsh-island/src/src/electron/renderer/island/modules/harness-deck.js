/**
 * Harness (HARNESS) 电脑接管中控台与动态桌面窗口缩略图选择器（纯 UI 交互控制器）。
 * 负责三分区中控台（开始接管、鼠标/无障碍方案滑块、接管窗口触发器）以及
 * 根据进程数量动态调整宽高与底边位置的原生暗玻璃二级菜单。
 */
(function initHarnessDeckModule(global) {
  const DEFAULT_WINDOWS = [
    {
      id: '图库',
      title: '图库 - 文件资源管理器',
      icon: `<svg width="13" height="13" viewBox="0 0 24 24" fill="#38bdf8" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5" fill="#0f172a"/><path d="m6 17 4.5-4.5 3.5 3.5 2.5-2.5L20 17" stroke="#0f172a" stroke-width="1.6" fill="none"/></svg>`,
      variant: 'gallery',
    },
    {
      id: '下载',
      title: '下载 - 文件资源管理器',
      icon: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2.3" stroke-linecap="round" aria-hidden="true"><path d="M12 4v12M7 11l5 5 5-5M5 20h14"/></svg>`,
      variant: 'downloads',
    },
    {
      id: 'Chrome',
      title: 'Chrome - 财务数据看板',
      icon: `<svg width="13" height="13" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="#FBBC05"/><path d="M50 4 A46 46 0 0 1 89.8 27 L50 27 A23 23 0 0 0 30.1 38.5 L10.2 27 A46 46 0 0 1 50 4 Z" fill="#EA4335"/><path d="M10.2 27 L30.1 38.5 A23 23 0 0 0 50 73 L30.1 91.5 A46 46 0 0 1 10.2 27 Z" fill="#34A853"/><circle cx="50" cy="50" r="20" fill="#FFF"/><circle cx="50" cy="50" r="15" fill="#4285F4"/></svg>`,
      variant: 'chrome',
    },
    {
      id: 'Excel',
      title: 'Excel - Q4明细表.xlsx',
      icon: `<svg width="13" height="13" viewBox="0 0 24 24" fill="#22c55e" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m9 8 6 8M15 8l-6 8" stroke="#0b1120" stroke-width="2.2"/></svg>`,
      variant: 'excel',
    },
    {
      id: '微信',
      title: '微信 - 项目协作群',
      icon: `<svg width="13" height="13" viewBox="0 0 24 24" fill="#34d399" aria-hidden="true"><circle cx="10" cy="11" r="6.5"/><circle cx="16" cy="14" r="5" fill="#10b981"/></svg>`,
      variant: 'wechat',
    },
    {
      id: 'VSCode',
      title: 'VS Code - Deepseek island',
      icon: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><path d="m17 3 4 2v14l-4 2-9-8 9-10Z"/><path d="m8 13-4 3-1-1 3-3-3-3 1-1 4 3"/></svg>`,
      variant: 'vscode',
    },
    {
      id: 'Notion',
      title: 'Notion - 产品需求文档',
      icon: `<svg width="13" height="13" viewBox="0 0 24 24" fill="#e2e8f0" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 16V8l6 8V8" stroke="#0f172a" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      variant: 'notion',
    },
    {
      id: '终端',
      title: 'PowerShell - 系统终端',
      icon: `<svg width="13" height="13" viewBox="0 0 24 24" fill="#2563eb" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m8 9 3 3-3 3M13 15h4" stroke="#f8fafc" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
      variant: 'terminal',
    },
  ];

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function createPreviewMarkup(win) {
    if (win?.thumbnailDataUrl) {
      return `<img class="harness-thumb-img" src="${escapeHtml(win.thumbnailDataUrl)}" alt="${escapeHtml(win.title || win.shortName || '')}" draggable="false" />${win.minimized ? '<span class="harness-preview-last">已最小化 · 最后画面</span>' : ''} `;
    }
    // 原版示意图用于离线预览。实时窗口没有捕获帧时显示实际状态。
    if (!win?.variant) {
      return `<span class="harness-preview-status">${win?.minimized ? '已最小化' : '暂无预览'}</span>`;
    }
    const variant = win.variant;
    return `<div class="harness-mock harness-mock-${escapeHtml(variant)}" aria-hidden="true">
      <div class="harness-mock-bar"><span></span><span></span></div>
      <div class="harness-mock-body"><i></i><b></b><s></s></div>
    </div>`;
  }

  function createIconMarkup(win) {
    if (win?.iconDataUrl) {
      return `<img class="harness-thumb-app-icon" src="${escapeHtml(win.iconDataUrl)}" alt="" draggable="false" />`;
    }
    if (win?.icon) return win.icon;
    return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="rgba(186,214,255,0.85)" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9h18"/></svg>`;
  }

  function createHarnessDeckController({
    islandEl,
    onMenuToggle,
    onBoundsNeedUpdate,
    onTakeoverChange,
    canCommitWindows,
  } = {}) {
    const btnTakeover = document.getElementById('btn-harness-takeover');
    const ctaDot = document.getElementById('harness-cta-dot');
    const ctaTitle = document.getElementById('harness-cta-title');
    const schemeTrack = document.getElementById('harness-scheme-track');
    const winDeckWrap = document.getElementById('harness-win-deck-wrap');
    const winTrigger = document.getElementById('harness-win-trigger');
    const winPrefix = document.getElementById('harness-win-prefix');
    const winSummary = document.getElementById('harness-win-summary');
    const winCount = document.getElementById('harness-win-count');

    const popover = document.getElementById('harness-win-popover');
    const popTitle = document.getElementById('harness-pop-title');
    const popHint = document.getElementById('harness-pop-hint');
    const popSizeTag = document.getElementById('harness-pop-size');
    const btnSelectAll = document.getElementById('btn-harness-select-all');
    const btnDoneWin = document.getElementById('btn-harness-done-win');
    const winGrid = document.getElementById('harness-win-grid');

    if (!btnTakeover || !schemeTrack || !winTrigger || !popover || !winGrid) {
      return {
        isOpen: () => false,
        open: () => {},
        close: () => {},
        setWindows: () => {},
        containsTarget: () => false,
      };
    }

    const canReadDesktop = typeof global.dshIsland?.listDesktopWindows === 'function';
    let windows = canReadDesktop ? [] : DEFAULT_WINDOWS.slice();
    let windowListMessage = '正在读取窗口…';
    let hasLiveWindows = false;
    let refreshSeq = 0;
    let inFlightRefresh = null;
    let previewInFlight = false;
    let previewStartedAt = 0;
    let previewKey = '';
    let fallbackInFlight = false;
    let fallbackStartedAt = 0;
    let fallbackKey = '';
    let windowPoll = null;
    let lastListReadOk = false;
    let scheme = 'uia';
    let isRunning = false;
    let menuOpen = false;
    let pendingOpen = null;
    let openingTimer = null;
    let pendingLayout = null;
    let multiSelected = canReadDesktop ? [] : ['图库', '下载', 'VSCode'];
    let singleSelected = canReadDesktop ? '' : 'Chrome';
    let waveTimers = [];
    let sheenTimer = null;
    let boundsSyncTimer = null;

    function getLabelById(id) {
      const win = windows.find((w) => w.id === id);
      return win?.shortName || win?.title || id;
    }

    function getTakeoverConfig() {
      const targetIds = scheme === 'mouse' ? (singleSelected ? [singleSelected] : []) : multiSelected;
      const targets = targetIds
        .map((id) => windows.find((w) => w.id === id))
        .filter(Boolean)
        .map((w) => ({
          id: w.id,
          hwnd: w.hwnd || '',
          title: w.title,
          shortName: w.shortName || w.id,
        }));
      return { active: isRunning, scheme, targets };
    }

    function emitTakeoverChange() {
      onTakeoverChange?.(getTakeoverConfig());
    }

    function clearWaveTimers() {
      waveTimers.forEach((id) => clearTimeout(id));
      waveTimers = [];
    }

    /**
     * 根据当前窗口数量动态计算二级菜单列数、宽度、底边距与最大高度。
     * - 严格约束 `bottomPx + maxHeightPx <= 424px < 436px`，保证菜单不越出 HARNESS 主岛上下边界；
     * - 1–3 行（<=9 窗）固定 `overflowY: 'hidden'`，避免卡片入场位移动画临时撑出滚动条引起缩放抽搐。
     */
    function applyDynamicPopoverGeometry(count) {
      let cols = 3;
      let widthPx = 568;
      if (count <= 1) {
        cols = 1;
        widthPx = 216;
      } else if (count === 2 || count === 4) {
        cols = 2;
        widthPx = 392;
      }

      const rows = Math.max(1, Math.ceil(count / cols));
      let bottomPx = 170;
      let maxHeightPx = 252;
      if (rows === 2) {
        bottomPx = 74;
        maxHeightPx = 348;
      } else if (rows >= 3) {
        bottomPx = 12;
        maxHeightPx = 412;
      }

      popover.classList.toggle('is-dense', rows >= 3);
      popover.style.width = `${widthPx}px`;
      popover.style.bottom = `${bottomPx}px`;
      popover.style.maxHeight = `${maxHeightPx}px`;
      winGrid.style.overflowY = rows <= 3 ? 'hidden' : 'auto';
      winGrid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
      if (popSizeTag) {
        popSizeTag.textContent = count ? `${count} 窗 · ${cols}×${rows}` : '0 窗';
      }
    }

    function syncSummaryAndButtons() {
      const visibleIds = windows.map((w) => w.id);
      const isMouse = scheme === 'mouse';

      winDeckWrap?.classList.toggle('is-single', isMouse);
      if (winPrefix) winPrefix.textContent = isMouse ? '锁定窗口' : '后台窗口';

      if (isMouse) {
        if (winSummary) winSummary.textContent = singleSelected ? getLabelById(singleSelected) : '未选择';
        winCount?.classList.add('is-hidden');
      } else {
        if (winSummary) {
          winSummary.textContent = multiSelected.length
            ? multiSelected.map((id) => getLabelById(id)).join(' · ')
            : '未选择';
        }
        if (winCount) {
          winCount.classList.remove('is-hidden');
          winCount.textContent = String(multiSelected.length);
        }
        if (btnSelectAll) {
          const allChecked = visibleIds.length > 0 && visibleIds.every((id) => multiSelected.includes(id));
          btnSelectAll.textContent = allChecked ? '取消全选' : '全选';
          btnSelectAll.disabled = visibleIds.length === 0;
        }
      }

      btnTakeover.classList.toggle('is-running', isRunning);
      ctaDot?.classList.toggle('is-hidden', !isRunning);
      if (ctaTitle) ctaTitle.textContent = isRunning ? '停止接管' : '开始接管';
    }

    function playOneShotPress(card) {
      if (typeof card.animate !== 'function') return;
      card.animate(
        [
          { transform: 'translate3d(0, 0, 0)' },
          { transform: 'translate3d(0, 2px, 0)' },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: 190, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    }

    /** 仅原地更新卡片选中态与统计摘要，使用一次性 WAAPI 按压反馈，避免重建 DOM 导致重播入场动画 */
    function syncSelectionInPlace({ wave = false, toggledId = null } = {}) {
      clearWaveTimers();
      const isMouse = scheme === 'mouse';
      const cards = Array.from(winGrid.querySelectorAll('.harness-thumb-card'));
      cards.forEach((card, idx) => {
        const id = card.dataset.win;
        const selected = isMouse ? singleSelected === id : multiSelected.includes(id);
        const applyOne = () => {
          card.classList.toggle('is-selected', selected);
          if (wave || id === toggledId) {
            playOneShotPress(card);
          }
        };
        if (wave) {
          waveTimers.push(setTimeout(applyOne, idx * 24));
        } else {
          applyOne();
        }
      });
      syncSummaryAndButtons();
    }

    /** 重建窗口缩略图网格（支持开启时一次性交错入场） */
    function rebuildWindowGrid(stagger = false) {
      clearWaveTimers();
      const isMouse = scheme === 'mouse';
      popover.dataset.scheme = scheme;
      applyDynamicPopoverGeometry(windows.length);

      if (popTitle) popTitle.textContent = isMouse ? '指定前台窗口' : '后台接管窗口';
      if (popHint) popHint.textContent = isMouse ? '单选 · 独占鼠标' : '可多选';
      btnSelectAll?.classList.toggle('is-hidden', isMouse);
      if (btnDoneWin) btnDoneWin.textContent = isMouse ? '关闭' : '完成';

      winGrid.innerHTML = windows
        .map((w) => {
          const selected = isMouse ? singleSelected === w.id : multiSelected.includes(w.id);
          const badge = isMouse
            ? '<span class="harness-win-radio"></span>'
            : '<span class="harness-win-check"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M20 6 9 17l-5-5"/></svg></span>';
          return `
            <button type="button" class="harness-thumb-card ${selected ? 'is-selected' : ''}" data-win="${escapeHtml(w.id)}">
              <span class="harness-thumb-head">
                <span class="harness-thumb-icon">${createIconMarkup(w)}</span>
                <span class="harness-thumb-title" title="${escapeHtml(w.title)}">${escapeHtml(w.title)}</span>
                ${badge}
              </span>
              <span class="harness-thumb-preview">${createPreviewMarkup(w)}</span>
            </button>
          `;
        })
        .join('') ||
        `<span class="harness-window-list-status" role="status">${escapeHtml(windowListMessage)}</span>`;

      winGrid.querySelectorAll('.harness-thumb-card').forEach((card, idx) => {
        if (stagger && typeof card.animate === 'function') {
          card.animate(
            [
              { opacity: 0, transform: 'translate3d(0, 6px, 0)' },
              { opacity: 1, transform: 'translate3d(0, 0, 0)' },
            ],
            {
              duration: 240,
              delay: idx * 22,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              fill: 'backwards',
            }
          );
        }
        card.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = card.dataset.win;
          if (scheme === 'mouse') {
            singleSelected = id;
            syncSelectionInPlace({ toggledId: id });
            emitTakeoverChange();
            setTimeout(() => setMenuOpen(false), 140);
          } else {
            multiSelected = multiSelected.includes(id)
              ? multiSelected.filter((x) => x !== id)
              : [...multiSelected, id];
            syncSelectionInPlace({ toggledId: id });
            emitTakeoverChange();
          }
        });
      });

      syncSummaryAndButtons();
    }

    function applyWindowsList(nextList, { stagger = false, inventory = false } = {}) {
      if (!Array.isArray(nextList)) return;
      const sameCards = nextList.length === windows.length && nextList.every((w, i) => w.id === windows[i].id);
      // 原版在展开时固定卡片和菜单尺寸。后台刷新只推迟涉及网格布局的更新。
      if (inventory && openingTimer) {
        pendingLayout = sameCards ? null : nextList;
        if (!sameCards) return;
      }
      const wasDefault = !hasLiveWindows;
      hasLiveWindows ||= nextList.length > 0;
      windowListMessage = '未找到可选窗口';
      const previous = new Map(windows.map((w) => [w.id, w]));
      const next = nextList.map((w) => {
        const prior = previous.get(w.id);
        if (prior?.title !== w.title) return w;
        return {
          ...w,
          thumbnailDataUrl: w.thumbnailDataUrl || prior.thumbnailDataUrl,
          iconDataUrl: w.iconDataUrl || prior.iconDataUrl,
        };
      });
      windows = next;
      if (sameCards && next.length > 0) {
        const cards = winGrid.querySelectorAll('.harness-thumb-card');
        for (const [i, w] of next.entries()) {
          const prior = previous.get(w.id);
          const card = cards[i];
          if (w.title !== prior.title) {
            const label = card.querySelector('.harness-thumb-title');
            label.textContent = w.title;
            label.title = w.title;
          }
          if (w.thumbnailDataUrl !== prior.thumbnailDataUrl || w.minimized !== prior.minimized || w.title !== prior.title) {
            card.querySelector('.harness-thumb-preview').innerHTML = createPreviewMarkup(w);
          }
          if (w.iconDataUrl !== prior.iconDataUrl) {
            card.querySelector('.harness-thumb-icon').innerHTML = createIconMarkup(w);
          }
        }
        if (next.some((w) => w.title !== previous.get(w.id).title || w.shortName !== previous.get(w.id).shortName)) {
          syncSummaryAndButtons();
          emitTakeoverChange();
        }
        return;
      }
      const visibleIds = windows.map((w) => w.id);
      multiSelected = multiSelected.filter((id) => visibleIds.includes(id));
      if (wasDefault && multiSelected.length === 0 && visibleIds.length > 0) {
        multiSelected = [visibleIds[0]];
      }
      if (!visibleIds.includes(singleSelected)) {
        singleSelected = visibleIds[0] || '';
      }
      rebuildWindowGrid(stagger);
      if (menuOpen) scheduleBoundsRefresh();
      emitTakeoverChange();
    }

    async function refreshWindows({ transitionId = null } = {}) {
      if (!canReadDesktop) {
        return null;
      }
      if (inFlightRefresh) {
        return inFlightRefresh;
      }
      if (windows.length === 0) {
        windowListMessage = '正在读取窗口…';
        rebuildWindowGrid();
      }
      const reqId = ++refreshSeq;
      inFlightRefresh = (async () => {
        try {
          const res = await global.dshIsland.listDesktopWindows({ previews: false }).catch(() => null);
          if (reqId !== refreshSeq) return null;
          if (canCommitWindows && !canCommitWindows({ reqId, transitionId, menuOpen })) {
            return null;
          }
          lastListReadOk = Boolean(res?.ok && Array.isArray(res.windows));
          if (lastListReadOk) {
            applyWindowsList(res.windows, { inventory: true });
          } else if (windows.length === 0) {
            windowListMessage = '窗口读取失败';
            rebuildWindowGrid();
            if (menuOpen) scheduleBoundsRefresh();
          }
          return res;
        } catch {
          // 离线预览或枚举失败时保留现有窗口列表
          return null;
        } finally {
          inFlightRefresh = null;
        }
      })();
      return inFlightRefresh;
    }

    function applyPreviews(res, fallback = false) {
      if (!menuOpen || !res?.ok || !Array.isArray(res.windows)) return;
      if (canCommitWindows && !canCommitWindows({ menuOpen })) return;
      if (!lastListReadOk) {
        if (fallback) applyWindowsList(res.windows, { inventory: true });
        return;
      }
      const previews = new Map(res.windows.map((w) => [w.id, w]));
      applyWindowsList(windows.map((w) => {
        const captured = previews.get(w.id);
        return captured?.title === w.title ? {
          ...w,
          thumbnailDataUrl: (fallback && w.thumbnailDataUrl) || captured.thumbnailDataUrl || w.thumbnailDataUrl,
          iconDataUrl: captured.iconDataUrl || w.iconDataUrl,
        } : w;
      }));
    }

    async function fillMissingPreviews() {
      if (fallbackInFlight) return;
      const missing = windows.filter((w) => !w.minimized && (!w.thumbnailDataUrl || !w.iconDataUrl));
      if (lastListReadOk && missing.length === 0) return;
      const key = lastListReadOk ? JSON.stringify(missing.map((w) => w.id).sort()) : null;
      if (key === fallbackKey && Date.now() - fallbackStartedAt < 12000) return;
      fallbackKey = key;
      fallbackInFlight = true;
      fallbackStartedAt = Date.now();
      try {
        applyPreviews(await global.dshIsland.listDesktopWindows(), true);
      } catch {
        // 保留快路径已返回的预览。
      } finally {
        fallbackInFlight = false;
      }
    }

    // 窗口增减时立即补拍。迟到的缩略图只补给仍在清单里的同一窗口。
    async function pollWindows() {
      await refreshWindows();
      if (!menuOpen || previewInFlight) return;
      const key = JSON.stringify(windows.filter((w) => !w.minimized).map((w) => [w.id, w.title]).sort());
      if (key === previewKey && Date.now() - previewStartedAt < 4000) return;
      previewKey = key;
      previewInFlight = true;
      previewStartedAt = Date.now();
      try {
        applyPreviews(await global.dshIsland.listDesktopWindows({ previews: 'quick' }));
      } catch {
        // 单窗采集没有画面时继续使用 Electron。
      } finally {
        previewInFlight = false;
        if (menuOpen) void fillMissingPreviews();
      }
    }

    function scheduleBoundsRefresh() {
      onBoundsNeedUpdate?.();
      clearTimeout(boundsSyncTimer);
      boundsSyncTimer = setTimeout(() => onBoundsNeedUpdate?.(), 260);
    }

    function setMenuOpen(force, showLoading = false) {
      const next = typeof force === 'boolean' ? force : !(menuOpen || pendingOpen);
      if (!next && pendingOpen) {
        clearTimeout(pendingOpen);
        pendingOpen = null;
      }
      if (next === menuOpen) return;
      if (next && canReadDesktop && !showLoading && !lastListReadOk && windows.length === 0) {
        if (pendingOpen) return;
        // 首次打开先拿到窗口数，避免从窄加载态直接跳到宽菜单。
        const openWhenReady = () => {
          if (pendingOpen !== timeout) return;
          clearTimeout(timeout);
          pendingOpen = null;
          if (canCommitWindows && !canCommitWindows({ menuOpen })) return;
          setMenuOpen(true, true);
        };
        const timeout = setTimeout(openWhenReady, 400);
        pendingOpen = timeout;
        void refreshWindows().then(openWhenReady);
        return;
      }
      const opening = next && !menuOpen;
      menuOpen = next;
      if (opening) {
        rebuildWindowGrid(true);
        const entryMs = Math.max(260, 240 + Math.max(0, windows.length - 1) * 22);
        openingTimer = setTimeout(() => {
          openingTimer = null;
          const nextLayout = pendingLayout;
          pendingLayout = null;
          if (nextLayout) applyWindowsList(nextLayout);
        }, entryMs);
        if (canReadDesktop) {
          previewStartedAt = 0;
          void pollWindows();
          windowPoll = setInterval(pollWindows, 650);
        }
      } else {
        clearInterval(windowPoll);
        windowPoll = null;
        clearTimeout(openingTimer);
        openingTimer = null;
        pendingLayout = null;
      }
      popover.classList.toggle('is-open', menuOpen);
      islandEl?.classList.toggle('has-harness-popover-open', menuOpen);
      winTrigger.classList.toggle('is-open', menuOpen);
      winTrigger.setAttribute('aria-expanded', String(menuOpen));

      if (opening) {
        popover.classList.remove('is-sheening');
        void popover.offsetWidth;
        popover.classList.add('is-sheening');
        clearTimeout(sheenTimer);
        sheenTimer = setTimeout(() => popover.classList.remove('is-sheening'), 640);
      }

      onMenuToggle?.(menuOpen);
      scheduleBoundsRefresh();
    }

    btnTakeover.addEventListener('click', (e) => {
      e.stopPropagation();
      isRunning = !isRunning;
      if (isRunning && menuOpen) setMenuOpen(false);
      syncSummaryAndButtons();
      emitTakeoverChange();
    });

    schemeTrack.querySelectorAll('.harness-scheme-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextScheme = btn.dataset.scheme === 'mouse' ? 'mouse' : 'uia';
        if (nextScheme === scheme) return;
        scheme = nextScheme;
        schemeTrack.dataset.scheme = scheme;
        schemeTrack.querySelectorAll('.harness-scheme-btn').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        rebuildWindowGrid(menuOpen);
        if (menuOpen) scheduleBoundsRefresh();
        emitTakeoverChange();
      });
    });

    winTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      setMenuOpen();
    });

    btnDoneWin?.addEventListener('click', (e) => {
      e.stopPropagation();
      setMenuOpen(false);
    });

    btnSelectAll?.addEventListener('click', (e) => {
      e.stopPropagation();
      const visibleIds = windows.map((w) => w.id);
      const allChecked = visibleIds.length > 0 && visibleIds.every((id) => multiSelected.includes(id));
      multiSelected = allChecked ? [] : visibleIds;
      syncSelectionInPlace({ wave: true });
      emitTakeoverChange();
    });

    rebuildWindowGrid(false);

    return {
      isOpen: () => Boolean(menuOpen || pendingOpen),
      open: () => setMenuOpen(true),
      close: () => setMenuOpen(false),
      setWindows: (nextList) => applyWindowsList(nextList, { stagger: menuOpen }),
      refreshWindows,
      getTakeoverConfig,
      setRunning: (next) => {
        const val = Boolean(next);
        if (val === isRunning) return;
        isRunning = val;
        syncSummaryAndButtons();
        emitTakeoverChange();
      },
      containsTarget: (target) => Boolean(popover.contains(target) || winTrigger.contains(target)),
    };
  }

  global.createHarnessDeckController = createHarnessDeckController;
})(window);
