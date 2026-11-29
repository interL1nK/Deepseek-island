/**
 * @layer Electron 主进程服务层（平台无关）
 * @porting 自适应全局光标热区追踪器（支持 `edge-peek` 与 `always-pill`），可直接随 Electron 层整套移植。
 */
import { screen } from 'electron';
import { INTERACTION_MODES } from '../../shared/constants.mjs';

/**
 * 自适应全局光标热区追踪器（兼容 `edge-peek` 与 `always-pill`）：
 * - 隐藏态或 Harness 前台时彻底停止调度（0 次唤醒/秒）；
 * - 光标靠近屏幕顶部 120px 或悬停展开中按 28ms 响应，远离顶部热区时自动降频至 110ms；
 * - 主岛与附属二级视窗共享 230ms 离开防抖，移入附属视窗或外拖时免收起。
 */
export function createCursorTracker({
  getMainWindow,
  getWinBounds,
  getPillBounds,
  getState,
  isAnySubPanelInteractive,
  hasDockedSubPanels,
  onHoverEnter,
  onHoverLeave,
  setMouseIgnore,
  constants,
}) {
  const {
    HOVER_CUSHION_PX,
    LEAVE_GRACE_MS,
    EDGE_TRIGGER_HEIGHT,
    EDGE_ZONE_LEFT,
    EDGE_ZONE_RIGHT,
  } = constants;

  let pollTimer = null;
  let leaveTimer = null;

  function clearLeaveTimer() {
    if (leaveTimer) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
    }
  }

  function stop() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function start() {
    stop();
    const pollOnce = () => {
      pollTimer = null;
      const win = getMainWindow();
      const s = getState();
      if (!win || win.isDestroyed() || !s.isVisible || s.isHarnessForeground) {
        // 被提前 return 时仍要重排，否则追踪器会永久停摆。
        pollTimer = setTimeout(pollOnce, 250);
        return;
      }

      const cursor = screen.getCursorScreenPoint();
      const winBounds = getWinBounds();
      const pill = getPillBounds();
      const localX = cursor.x - winBounds.x;
      const localY = cursor.y - winBounds.y;

      const pad =
        s.isHovered || s.isPinned || s.isInputFocused || s.isToastVisible || s.isExternalDragActive
          ? HOVER_CUSHION_PX
          : 4;
      const insidePill =
        localX >= pill.x - pad &&
        localX <= pill.x + pill.width + pad &&
        localY >= pill.y - pad &&
        localY <= pill.y + pill.height + pad;

      const insideProximity =
        localX >= EDGE_ZONE_LEFT &&
        localX <= EDGE_ZONE_RIGHT &&
        localY >= 0 &&
        localY <= EDGE_TRIGGER_HEIGHT;

      const inside =
        s.interactionMode === INTERACTION_MODES.EDGE_PEEK
          ? s.isHovered || s.isPinned || s.isInputFocused || s.isToastVisible || s.isExternalDragActive
            ? insideProximity || insidePill
            : insideProximity
          : insidePill;

      const subPanelActive = isAnySubPanelInteractive(cursor);
      const hasDockedOpen = hasDockedSubPanels();

      if (inside || subPanelActive) {
        clearLeaveTimer();
        setMouseIgnore(!(inside || s.isExternalDragActive));
        if (inside && !s.isHovered) {
          onHoverEnter();
        }
      } else {
        setMouseIgnore(!s.isExternalDragActive);
        if (
          (s.isHovered || hasDockedOpen) &&
          !s.isPinned &&
          !s.isInputFocused &&
          !s.isExternalDragActive &&
          !s.isShelfDraggingOut &&
          !leaveTimer
        ) {
          leaveTimer = setTimeout(() => {
            leaveTimer = null;
            const latest = getState();
            if (latest.isInputFocused || latest.isPinned) return;
            if (isAnySubPanelInteractive(screen.getCursorScreenPoint())) return;
            onHoverLeave();
          }, LEAVE_GRACE_MS);
        }
      }

      // 三档轮询频率，按「离交互有多近」分级：
      //   28ms（~36/s）：正在交互，或光标已压在热区窄带里——必须跟手；
      //  110ms（~9/s） ：光标在屏幕顶部附近但不在窄带里——只需及时发现进入；
      //  160ms（~6/s） ：岛完全收起且光标远离顶部——纯粹的「守着」，最省电。
      // 第三档不能设得更低：从「光标进入顶部感应区」到「下一次采样」的最坏延迟
      // 就是这个间隔，超过 ~180ms 人就能感觉到岛「迟一下才出来」。
      // `screen.getCursorScreenPoint()` 是跨进程调用，降频直接减少主进程唤醒次数。
      const nearTop = localY <= 120;
      const inNarrowBand =
        localY <= EDGE_TRIGGER_HEIGHT + 40 &&
        localX >= EDGE_ZONE_LEFT - 60 &&
        localX <= EDGE_ZONE_RIGHT + 60;
      const nextInterval =
        s.isHovered ||
        s.isPinned ||
        s.isInputFocused ||
        s.isToastVisible ||
        s.isExternalDragActive ||
        s.isShelfDraggingOut ||
        hasDockedOpen ||
        insideProximity ||
        inNarrowBand
          ? 28
          : nearTop
            ? 110
            : 160;
      pollTimer = setTimeout(pollOnce, nextInterval);
    };

    pollTimer = setTimeout(pollOnce, 28);
  }

  function resume() {
    if (pollTimer) return;
    const win = getMainWindow();
    const s = getState();
    if (!win || win.isDestroyed() || !s.isVisible || s.isHarnessForeground) return;
    start();
  }

  return {
    start,
    stop,
    resume,
    clearLeaveTimer,
  };
}
