/**
 * @layer Electron 主进程桌面集成层（平台无关）
 * @porting 管理全局唤起热键（`Alt+Space` -> `Ctrl+Alt+Space` -> `Alt+G` 顺延注册）与系统托盘菜单。
 */
import { globalShortcut, Menu, shell, Tray } from 'electron';
import { createTrayIcon, focusHarnessWindow } from '../platform/win32-bridge.mjs';

/**
 * 全局快捷键（`Alt+Space` / `Ctrl+Alt+Space` / `Alt+G`）与系统托盘菜单管理器。
 */
export function createTrayAndShortcuts({
  getState,
  onSummon,
  onControlAction,
  onToggleVisibility,
  onNewChat,
  onOpenShelf,
  onOpenPlanner,
  onCheckUpdate,
  version,
  onQuit,
  workspaceRoot,
}) {
  let tray = null;
  let registeredShortcut = null;

  function registerBestGlobalShortcut() {
    for (const acc of ['Alt+Space', 'Ctrl+Alt+Space', 'Alt+G']) {
      try {
        if (globalShortcut.register(acc, onSummon)) {
          registeredShortcut = acc;
          break;
        }
      } catch {
        // 已被系统或其他应用占用时顺延尝试下一个热键
      }
    }
    return registeredShortcut;
  }

  function updateTrayMenu() {
    if (!tray) return;
    const { isVisible, isPinned } = getState();
    const shortcutLabel = registeredShortcut ? `唤起对话框 (${registeredShortcut})` : '唤起对话框';
    const headerLabel = version ? `Deepseek Island v${version} · Harness` : 'Deepseek Island · Harness';
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: headerLabel, enabled: false },
        { type: 'separator' },
        { label: shortcutLabel, click: onSummon },
        {
          label: '识屏助手（截屏识意）',
          click: () => onControlAction('screen-sense'),
        },
        {
          label: '打开文件托盘',
          click: onOpenShelf,
        },
        {
          label: '打开时间规划备忘录',
          click: onOpenPlanner,
        },
        {
          label: '置顶 Harness 主窗口',
          click: () => focusHarnessWindow(),
        },
        { type: 'separator' },
        {
          label: isVisible ? '隐藏灵动岛' : '显示灵动岛',
          click: () => onToggleVisibility(!isVisible),
        },
        {
          label: isPinned ? '取消固定展开' : '固定展开菜单',
          click: () => onControlAction(isPinned ? 'unpin' : 'pin'),
        },
        {
          label: '新建灵动岛对话',
          click: onNewChat,
        },
        { type: 'separator' },
        {
          label: '检查更新',
          click: () => onCheckUpdate?.(),
        },
        { label: '打开插件目录', click: () => shell.openPath(workspaceRoot) },
        { label: '退出灵动岛', click: onQuit },
      ])
    );
  }

  function createTray() {
    tray = new Tray(createTrayIcon());
    tray.setToolTip(
      registeredShortcut
        ? `Deepseek Island — 按 ${registeredShortcut} 随时唤起 Harness`
        : 'Deepseek Island — Harness Windows 灵动岛'
    );
    tray.on('click', () => onToggleVisibility(!getState().isVisible));
    updateTrayMenu();
    return tray;
  }

  function unregisterAll() {
    globalShortcut.unregisterAll();
  }

  return {
    registerBestGlobalShortcut,
    createTray,
    updateTrayMenu,
    unregisterAll,
    getRegisteredShortcut: () => registeredShortcut,
  };
}
