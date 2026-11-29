/**
 * 外部控制指令（HTTP `/control`、托盘菜单、全局热键）分发器，
 * 含 `reload-ui` 毫秒级双窗无缓存热刷新与状态自动恢复。
 */
export function createControlActionHandler(ctx) {
  return function handleControlAction(action) {
    if (!action) return;
    const s = ctx.getState();
    if (
      s.isHarnessForeground &&
      ['show', 'pin', 'expand', 'pulse', 'summon', 'screen-sense'].includes(action)
    ) {
      return;
    }

    if (action === 'show') {
      ctx.toggleVisibility(true);
    } else if (action === 'hide') {
      ctx.toggleVisibility(false);
    } else if (action === 'toggle') {
      if (!s.isVisible && s.isHarnessForeground) {
        ctx.setState({ isVisible: true });
        ctx.updateTrayMenu();
        ctx.reportUiStateToHost();
        return;
      }
      ctx.toggleVisibility(!s.isVisible);
    } else if (action === 'pin') {
      ctx.setState({ isPinned: true });
      if (!ctx.getState().isVisible) ctx.toggleVisibility(true);
      ctx.getMainWindow()?.webContents.send('island:control', { action: 'pin' });
      ctx.updateTrayMenu();
      ctx.reportUiStateToHost();
    } else if (action === 'unpin') {
      ctx.setState({ isPinned: false });
      ctx.getMainWindow()?.webContents.send('island:control', { action: 'unpin' });
      ctx.updateTrayMenu();
      ctx.reportUiStateToHost();
    } else if (action === 'open-planner') {
      ctx.plannerWindowManager.open({ focus: true });
    } else if (action === 'open-shelf') {
      ctx.shelfWindowManager.open({ focus: true });
    } else if (action === 'reload-ui') {
      const restorePinned = s.isPinned;
      const restoreHovered = s.isHovered;
      ctx.setState({
        isPinned: false,
        isHovered: false,
        isInputFocused: false,
        isToastVisible: false,
        isExternalDragActive: false,
      });
      ctx.setMouseIgnore(true);
      ctx.reportUiStateToHost();

      const mainWindow = ctx.getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.once('did-finish-load', () => {
          const win = ctx.getMainWindow();
          if (!win || win.isDestroyed()) return;
          ctx.sendHostReadyToRenderer();
          win.webContents.send('island:state', ctx.getCurrentState());
          win.webContents.send('planner:state', ctx.getPlannerState());
          ctx.broadcastShelfState();
          if (restorePinned) {
            ctx.setState({ isPinned: true });
            ctx.setMouseIgnore(false);
            win.webContents.send('island:control', { action: 'pin' });
          } else if (restoreHovered) {
            ctx.setState({ isHovered: true });
            ctx.setMouseIgnore(false);
            win.webContents.send('island:hover', true);
          }
          ctx.updateTrayMenu();
          ctx.reportUiStateToHost();
          ctx.resumeCursorTracking();
        });
        mainWindow.webContents.reloadIgnoringCache();
      }

      for (const panel of ctx.subPanels) {
        const w = panel.getWindow?.();
        if (w && !w.isDestroyed()) {
          const wasOpen = panel.isVisible();
          w.webContents.once('did-finish-load', () => {
            if (w.isDestroyed()) return;
            if (wasOpen) {
              panel.open({ focus: false, immediate: true });
            } else {
              panel.syncState?.(
                panel.id === 'planner' ? ctx.getPlannerState() : ctx.buildDecoratedShelfState()
              );
            }
          });
          w.webContents.reloadIgnoringCache();
        }
      }
    } else if (['expand', 'collapse', 'pulse', 'summon', 'screen-sense'].includes(action)) {
      if (action === 'collapse') ctx.retractDockedSubPanels();
      if (!ctx.getState().isVisible) ctx.toggleVisibility(true);
      ctx.getMainWindow()?.webContents.send('island:control', { action });
    }
  };
}
