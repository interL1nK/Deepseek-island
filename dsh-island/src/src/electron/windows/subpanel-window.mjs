/**
 * 通用「灵动岛分裂附属二级视窗」主进程管理器。
 *
 * 为所有二级菜单视窗（时间规划备忘录及后续扩展面板）提供统一能力：
 * 1. 基于灵动岛主胶囊实时屏幕坐标，像素级停靠在灵动岛旁（优先右侧对齐，空间不足切左侧/正下方），
 *    并预留充裕透明阴影画布边距 (`padX/padTop/padBottom`) 杜绝任何圆角与阴影被直角裁切；
 * 2. 开启桌面「常态化展示」时支持自由拖动记忆位置 (`floating` 层级)，停靠态与灵动岛保持同级置顶 (`screen-saver`)；
 * 3. 基于渲染层上报的 `cardBounds` 执行 28ms 透明空域点击穿透与 250ms 拖拽保护；
 * 4. 与灵动岛主窗的联合悬停保活、跨越间隙覆盖与随岛同步回吸收起协议。
 */
import path from 'node:path';
import { BrowserWindow, screen } from 'electron';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createSubPanelManager({
  id,
  htmlFile,
  preloadFile,
  cardWidth,
  maxCardHeight,
  padX = 24,
  padTop = 10,
  padBottom = 32,
  dockGap = 10,
  preferredSide = 'right',
  idleDestroyMs = 45_000,
  stateChannel = `${id}:state`,
  getAnchorScreenRect,
  getPanelState,
  isPinnedToDesktop = () => false,
  onBoundsMoved,
  onVisibilityChange,
}) {
  const winWidth = cardWidth + padX * 2;
  const winHeight = maxCardHeight + padTop + padBottom;

  let win = null;
  let moveSaveTimer = null;
  let cursorTimer = null;
  let retractTimer = null;
  let idleDestroyTimer = null;
  let isIgnoringMouse = false;
  let isRetracting = false;
  let currentDockSide = 'right';
  let lastMoveAt = 0;
  let lastOpenedAt = 0;
  let lifecycleSeq = 0;
  let pendingInitialOpen = null;
  let windowReady = false;
  let cachedWinBounds = { x: 0, y: 0, width: winWidth, height: winHeight };
  let lastCursorX = Number.NaN;
  let lastCursorY = Number.NaN;
  let boundsDirtyForCursor = true;

  let cardBounds = {
    x: padX,
    y: padTop,
    width: cardWidth,
    height: maxCardHeight,
  };

  function setPanelMouseIgnore(ignore) {
    if (!win || win.isDestroyed() || isIgnoringMouse === ignore) return;
    isIgnoringMouse = ignore;
    if (ignore) {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(false);
    }
  }

  function cancelIdleDestroy() {
    if (idleDestroyTimer) {
      clearTimeout(idleDestroyTimer);
      idleDestroyTimer = null;
    }
  }

  function scheduleIdleDestroy() {
    cancelIdleDestroy();
    if (!idleDestroyMs || idleDestroyMs <= 0 || isPinnedToDesktop()) return;
    idleDestroyTimer = setTimeout(() => {
      idleDestroyTimer = null;
      if (win && !win.isDestroyed() && !win.isVisible() && !isPinnedToDesktop()) {
        stopCursorTracking();
        win.destroy();
        win = null;
      }
    }, idleDestroyMs);
  }

  function stopCursorTracking() {
    if (cursorTimer) {
      clearInterval(cursorTimer);
      cursorTimer = null;
    }
    setPanelMouseIgnore(false);
  }

  function startCursorTracking() {
    if (cursorTimer) return;
    lastCursorX = Number.NaN;
    lastCursorY = Number.NaN;
    boundsDirtyForCursor = true;
    cursorTimer = setInterval(() => {
      if (!win || win.isDestroyed() || !win.isVisible()) return;
      const inDragGuard = Date.now() - lastMoveAt < 250;
      if (inDragGuard) {
        setPanelMouseIgnore(false);
        return;
      }

      const cursor = screen.getCursorScreenPoint();
      if (!boundsDirtyForCursor && cursor.x === lastCursorX && cursor.y === lastCursorY) {
        return;
      }
      lastCursorX = cursor.x;
      lastCursorY = cursor.y;
      boundsDirtyForCursor = false;

      const winBounds = cachedWinBounds;
      const localX = cursor.x - winBounds.x;
      const localY = cursor.y - winBounds.y;

      const pad = 8;
      const insideCard =
        localX >= cardBounds.x - pad &&
        localX <= cardBounds.x + cardBounds.width + pad &&
        localY >= cardBounds.y - pad &&
        localY <= cardBounds.y + cardBounds.height + pad;

      setPanelMouseIgnore(!insideCard);
    }, 40);
  }

  function setCardBounds(rect) {
    if (
      rect &&
      typeof rect.x === 'number' &&
      typeof rect.y === 'number' &&
      typeof rect.width === 'number' &&
      typeof rect.height === 'number'
    ) {
      cardBounds = {
        x: Math.max(0, Math.round(rect.x)),
        y: Math.max(0, Math.round(rect.y)),
        width: Math.max(56, Math.min(cardWidth, Math.round(rect.width))),
        height: Math.max(56, Math.min(maxCardHeight, Math.round(rect.height))),
      };
      boundsDirtyForCursor = true;
    }
  }

  function getSafeAnchorRect() {
    const workArea = screen.getPrimaryDisplay().workArea;
    const raw = getAnchorScreenRect?.();
    if (raw && typeof raw.x === 'number' && typeof raw.y === 'number') {
      return raw;
    }
    return {
      x: Math.round(workArea.x + (workArea.width - 432) / 2),
      y: workArea.y + 10,
      width: 432,
      height: 36,
    };
  }

  /**
   * 计算二级视窗的精确停靠或常驻坐标及分裂朝向 (`right` | `left` | `bottom`)：
   * - 未固定桌面（停靠模式）时：紧邻灵动岛右侧（或左/下方）像素级对齐，间隙仅 `dockGap` (10px)；
   * - 开启常态化展示后：优先沿用用户拖动保存的位置。
   */
  function computePlacement(savedBounds, anchor = getSafeAnchorRect()) {
    const workArea = screen.getPrimaryDisplay().workArea;
    const pinned = Boolean(isPinnedToDesktop());

    if (pinned && savedBounds && typeof savedBounds.x === 'number' && typeof savedBounds.y === 'number') {
      const clampedX = Math.max(
        workArea.x - padX,
        Math.min(workArea.x + workArea.width - winWidth + padX, savedBounds.x)
      );
      const clampedY = Math.max(
        workArea.y - padTop,
        Math.min(workArea.y + workArea.height - 180, savedBounds.y)
      );
      const panelCenterX = clampedX + winWidth / 2;
      const anchorCenterX = anchor.x + anchor.width / 2;
      return {
        x: Math.round(clampedX),
        y: Math.round(clampedY),
        dockSide: panelCenterX >= anchorCenterX ? 'right' : 'left',
      };
    }

    const alignedTopY = Math.max(
      workArea.y - padTop,
      Math.min(workArea.y + workArea.height - 240, Math.round(anchor.y - padTop))
    );

    const tryRight = () => {
      const rightCardX = anchor.x + anchor.width + dockGap;
      if (rightCardX + cardWidth <= workArea.x + workArea.width - 8) {
        return {
          x: Math.round(rightCardX - padX),
          y: alignedTopY,
          dockSide: 'right',
        };
      }
      return null;
    };

    const tryLeft = () => {
      const leftCardX = anchor.x - dockGap - cardWidth;
      if (leftCardX >= workArea.x + 8) {
        return {
          x: Math.round(leftCardX - padX),
          y: alignedTopY,
          dockSide: 'left',
        };
      }
      return null;
    };

    if (preferredSide === 'left') {
      const placed = tryLeft() || tryRight();
      if (placed) return placed;
    } else {
      const placed = tryRight() || tryLeft();
      if (placed) return placed;
    }

    // 窄屏降级：紧贴灵动岛正下方居中展开
    const centerCardX = Math.max(
      workArea.x + 8,
      Math.min(workArea.x + workArea.width - cardWidth - 8, Math.round(anchor.x + (anchor.width - cardWidth) / 2))
    );
    const belowY = Math.max(
      workArea.y,
      Math.min(workArea.y + workArea.height - 260, Math.round(anchor.y + anchor.height + dockGap - padTop))
    );
    return {
      x: Math.round(centerCardX - padX),
      y: belowY,
      dockSide: 'bottom',
    };
  }

  function applyAlwaysShowPolicy(alwaysShow) {
    if (alwaysShow) {
      cancelIdleDestroy();
    }
    if (!win || win.isDestroyed()) return;
    if (alwaysShow) {
      win.setAlwaysOnTop(true, 'floating', 1);
      win.setVisibleOnAllWorkspaces(true);
    } else {
      win.setAlwaysOnTop(true, 'screen-saver', 1);
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
  }

  function finishHide(seq) {
    if (seq !== lifecycleSeq || !isRetracting) return;
    if (retractTimer) {
      clearTimeout(retractTimer);
      retractTimer = null;
    }
    isRetracting = false;
    stopCursorTracking();
    if (win && !win.isDestroyed()) {
      win.hide();
    }
    scheduleIdleDestroy();
  }

  function dispatchOpenLifecycle(immediate = false) {
    if (!win || win.isDestroyed()) return;
    const seq = lifecycleSeq;
    const phase = immediate ? 'open-immediate' : 'open';
    lastOpenedAt = Date.now();
    win.webContents.send('subpanel:lifecycle', {
      id,
      phase,
      dockSide: currentDockSide,
      seq,
    });
    onVisibilityChange?.(true, phase);
  }

  function open({ focus = true, immediate = false, anchorRect } = {}) {
    cancelIdleDestroy();
    if (retractTimer) {
      clearTimeout(retractTimer);
      retractTimer = null;
    }
    isRetracting = false;
    lifecycleSeq += 1;

    const state = getPanelState();
    const pinned = Boolean(isPinnedToDesktop());
    const placement = computePlacement(state.windowBounds, anchorRect);
    currentDockSide = placement.dockSide;

    if (win && !win.isDestroyed()) {
      applyAlwaysShowPolicy(pinned);
      if (!pinned) {
        // 只在停靠坐标真的变化时才移动窗口。
        // 每次提交输入框都会走一遍 open()，若无条件 setPosition，
        // 锚点（灵动岛）稍有变化就会让窗口可看见地跳一下。
        const cur = win.getBounds();
        if (cur.x !== placement.x || cur.y !== placement.y) {
          win.setPosition(placement.x, placement.y);
        }
        cachedWinBounds = { x: placement.x, y: placement.y, width: winWidth, height: winHeight };
        boundsDirtyForCursor = true;
      }
      if (windowReady) showWindow({ focus, immediate });
      else pendingInitialOpen = { focus, immediate };
      return win;
    }

    pendingInitialOpen = { focus, immediate };
    return createWindow(placement);
  }

  function prepare() {
    if (win && !win.isDestroyed()) return;
    createWindow(computePlacement(getPanelState().windowBounds));
  }

  function showWindow({ focus, immediate }) {
    setPanelMouseIgnore(false);
    startCursorTracking();
    if (!win.isVisible()) {
      if (focus) win.show();
      else win.showInactive();
    }
    if (focus) win.focus();
    win.webContents.send(stateChannel, getPanelState());
    dispatchOpenLifecycle(immediate);
  }

  function createWindow(placement) {
    windowReady = false;
    cachedWinBounds = { x: placement.x, y: placement.y, width: winWidth, height: winHeight };
    win = new BrowserWindow({
      x: placement.x,
      y: placement.y,
      width: winWidth,
      height: winHeight,
      title: '',
      transparent: true,
      frame: false,
      thickFrame: false,
      roundedCorners: false,
      autoHideMenuBar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      hasShadow: false,
      focusable: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', preloadFile),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
        webgl: false,
        v8CacheOptions: 'none',
        backgroundThrottling: true,
      },
    });

    win.setMenu(null);
    applyAlwaysShowPolicy(Boolean(isPinnedToDesktop()));
    win.loadFile(path.join(__dirname, '..', 'renderer', htmlFile));

    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;
      windowReady = true;
      const openOpts = pendingInitialOpen;
      pendingInitialOpen = null;
      cachedWinBounds = win.getBounds();
      boundsDirtyForCursor = true;
      if (openOpts) showWindow(openOpts);
      else scheduleIdleDestroy();
    });

    win.on('page-title-updated', (e) => e.preventDefault());

    win.on('blur', () => {
      if (win && !win.isDestroyed()) {
        cachedWinBounds = win.getBounds();
        // 原实现用 setBounds({height: b.height + 1}) 再 setBounds(b) 强制重绘，
        // 代价是每次失焦窗口都会可见地抖一下——提交输入框时尤其明显。
        // 改为只让渲染层重绘，窗口几何完全不动。
        try {
          win.webContents.invalidate?.();
        } catch {
          /* 老版本 Electron 没有 invalidate，跳过重绘，不影响功能 */
        }
      }
    });

    win.on('move', () => {
      if (!win || win.isDestroyed()) return;
      lastMoveAt = Date.now();
      cachedWinBounds = win.getBounds();
      boundsDirtyForCursor = true;
      setPanelMouseIgnore(false);
      if (moveSaveTimer) clearTimeout(moveSaveTimer);
      moveSaveTimer = setTimeout(() => {
        if (!win || win.isDestroyed()) return;
        const b = win.getBounds();
        cachedWinBounds = b;
        onBoundsMoved?.({ x: b.x, y: b.y });
      }, 320);
    });

    win.on('closed', () => {
      cancelIdleDestroy();
      if (retractTimer) {
        clearTimeout(retractTimer);
        retractTimer = null;
      }
      isRetracting = false;
      stopCursorTracking();
      pendingInitialOpen = null;
      windowReady = false;
      win = null;
      onVisibilityChange?.(false, 'closed');
    });

    return win;
  }

  /**
   * 播放锁相回吸动画并隐藏二级视窗。
   */
  function retract({ immediate = false } = {}) {
    if (pendingInitialOpen) {
      pendingInitialOpen = null;
      return true;
    }
    if (!win || win.isDestroyed() || !win.isVisible()) return false;
    if (immediate) {
      if (retractTimer) {
        clearTimeout(retractTimer);
        retractTimer = null;
      }
      isRetracting = false;
      lifecycleSeq += 1;
      stopCursorTracking();
      win.hide();
      scheduleIdleDestroy();
      onVisibilityChange?.(false, 'retract-immediate');
      return true;
    }

    if (isRetracting) return true;
    isRetracting = true;
    const seq = ++lifecycleSeq;
    const b = cachedWinBounds;
    const anchor = getSafeAnchorRect();
    const dockSide =
      isPinnedToDesktop()
        ? b.x + winWidth / 2 >= anchor.x + anchor.width / 2
          ? 'right'
          : 'left'
        : currentDockSide;

    win.webContents.send('subpanel:lifecycle', { id, phase: 'retract', dockSide, seq });
    onVisibilityChange?.(false, 'retract');

    retractTimer = setTimeout(() => finishHide(seq), 460);
    return true;
  }

  function notifyRetractDone(seq) {
    finishHide(seq);
  }

  function toggle(opts = {}) {
    if (pendingInitialOpen || isVisible()) {
      retract({ immediate: false });
      return false;
    }
    open(opts);
    return true;
  }

  function syncState(state) {
    if (win && !win.isDestroyed()) {
      applyAlwaysShowPolicy(Boolean(isPinnedToDesktop()));
      win.webContents.send(stateChannel, state);
    }
  }

  function isVisible() {
    return Boolean(win && !win.isDestroyed() && win.isVisible() && !isRetracting);
  }

  function isFocused() {
    return Boolean(win && !win.isDestroyed() && win.isVisible() && !isRetracting && win.isFocused());
  }

  function isInTravelGrace(ms = 450) {
    return isVisible() && Date.now() - lastOpenedAt < ms;
  }

  function containsScreenPoint(cursor, pad = 20) {
    if (!cursor || !isVisible()) return false;
    const b = cachedWinBounds;
    const x1 = b.x + cardBounds.x - pad;
    const y1 = b.y + cardBounds.y - pad;
    const x2 = b.x + cardBounds.x + cardBounds.width + pad;
    const y2 = b.y + cardBounds.y + cardBounds.height + pad;
    return cursor.x >= x1 && cursor.x <= x2 && cursor.y >= y1 && cursor.y <= y2;
  }

  function destroy() {
    cancelIdleDestroy();
    stopCursorTracking();
    if (retractTimer) clearTimeout(retractTimer);
    if (moveSaveTimer) clearTimeout(moveSaveTimer);
    if (win && !win.isDestroyed()) {
      win.destroy();
      win = null;
    }
  }

  return {
    id,
    open,
    prepare,
    retract,
    toggle,
    notifyRetractDone,
    syncState,
    setCardBounds,
    applyAlwaysShowPolicy,
    isPinnedToDesktop: () => Boolean(isPinnedToDesktop()),
    isVisible,
    isFocused,
    isInTravelGrace,
    containsScreenPoint,
    getWindow: () => win,
    destroy,
  };
}
