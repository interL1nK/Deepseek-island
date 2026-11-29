/**
 * Deepseek Island Electron UI Helper 主进程编排入口。
 * 职责聚焦于主窗口创建、Zero-VRAM 启动开关、双翼附属视窗协同与可见性切换；
 * 光标热区追踪、托盘/快捷键、控制动作与全量 IPC 分别拆分于 `./main/*`。
 */
import { app, BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  APP_VERSION,
  DEFAULT_CHAT_MODE,
  DEFAULT_INTERACTION_MODE,
  DEFAULT_MODEL_ID,
  IDLE_STATUS,
  WORKSPACE_ROOT,
  normalizeInteractionMode,
} from '../shared/constants.mjs';
import { loadShelfStore, refreshShelfItems } from '../shared/shelf-store.mjs';
import { createHostClient } from './host-client.mjs';
import { createPlannerWindowManager } from './windows/planner-window.mjs';
import { createShelfWindowManager } from './windows/shelf-window.mjs';
import { createHarnessForegroundWatcher } from './platform/win32-bridge.mjs';
import { createCursorTracker } from './main/cursor-tracker.mjs';
import { createTrayAndShortcuts } from './main/tray-shortcuts.mjs';
import { createControlActionHandler } from './main/control-actions.mjs';
import { registerIpcHandlers } from './main/ipc-handlers.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONTROL_PORT = Number(process.env.DSH_ISLAND_CONTROL_PORT || 0);
const CONTROL_TOKEN = String(process.env.DSH_ISLAND_CONTROL_TOKEN || '');

// 防止 TCP 断连瞬间的 ECONNRESET / EPIPE 触发原生错误弹窗阻塞进程或锁死单实例句柄
const TRANSIENT_NET_ERRORS = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED', 'ECONNREFUSED']);
process.on('uncaughtException', (err) => {
  if (TRANSIENT_NET_ERRORS.has(err?.code)) return;
  console.error('[Deepseek Island Electron] Uncaught exception:', err);
});

// 独立启动时自动移交 Sidecar Host 托管，保留父进程环境变量
if ((!CONTROL_PORT || !CONTROL_TOKEN) && process.env.DSH_ISLAND_ALLOW_STANDALONE !== '1') {
  const hostScript = path.join(WORKSPACE_ROOT, 'src', 'sidecar-host.mjs');
  const child = spawn('node', [hostScript], {
    cwd: WORKSPACE_ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: process.env,
  });
  child.unref();
  app.exit(0);
}

// 显存/内存/后台网络瘦身：默认禁用 GPU 硬件加速（Zero-VRAM 常驻）
if (process.env.DSH_ISLAND_HW_ACCEL !== '1') {
  app.disableHardwareAcceleration();
  // 补充：`disableHardwareAcceleration()` 只关掉真显卡路径，Chromium 仍会拉起一个
  // `--type=gpu-process --use-angle=d3d11-warp-webgl` 的软件光栅化进程（实测 ~73 MB）。
  // 这里关掉它的着色器程序缓存与看门狗线程，减少常驻开销与空转发线程。
  // （注意：不要用 `in-process-gpu` 把 GPU 进程并进主进程——透明窗口的合成路径
  //   会失效，岛会变黑/闪烁。也不要关 vsync，那会让渲染无上限刷新、反而吃 CPU。）
  app.commandLine.appendSwitch('disable-gpu-program-cache');
  app.commandLine.appendSwitch('disable-gpu-watchdog');
}
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disk-cache-size', '1');
app.commandLine.appendSwitch('media-cache-size', '1');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-webgl');
app.commandLine.appendSwitch('disable-3d-apis');
app.commandLine.appendSwitch('disable-speech-api');
app.commandLine.appendSwitch('renderer-process-limit', '2');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=96');
// 这个窗口从不播放媒体、不做 WebRTC、不显示画中画：把相关子系统关掉，
// 免得它们在被调用时临时拉起渲染路径。
// 注意：常驻的 `--type=utility` 是 network service（NetworkServiceSandbox），
// 砍不掉——它由 Chromium 的 mojo 架构决定，不是这里的开关能省掉的。
app.commandLine.appendSwitch(
  'disable-features',
  'AutofillServerCommunication,MediaRouter,OptimizationHints,Translate,HardwareMediaKeyHandling,Vulkan,UseSkiaGraphite,'
    + 'PictureInPicture'
);

// 内部开关：是否启用「Harness 前台时自动隐藏灵动岛」（默认关闭）
const AUTO_HIDE_ON_HARNESS_FOREGROUND = process.env.DSH_ISLAND_AUTO_HIDE_ON_HARNESS === '1';

const WINDOW_WIDTH = 620;
const WINDOW_HEIGHT = 800;
const TOP_MARGIN = 0;
const CURSOR_CONSTANTS = {
  HOVER_CUSHION_PX: 10,
  LEAVE_GRACE_MS: 230,
  EDGE_TRIGGER_HEIGHT: 14,
  EDGE_ZONE_LEFT: WINDOW_WIDTH / 2 - 110,
  EDGE_ZONE_RIGHT: WINDOW_WIDTH / 2 + 110,
};

let mainWindow = null;
let boundsReportTimer = null;
let hideDelayTimer = null;
let foregroundWatcher = null;
let initialShowFallbackTimer = null;
let foregroundStateKnown = !AUTO_HIDE_ON_HARNESS_FOREGROUND;
let isIgnoringMouse = true;
let cleanupIpcTimers = null;

const state = {
  isHovered: false,
  isPinned: false,
  isInputFocused: false,
  isToastVisible: false,
  isExternalDragActive: false,
  isShelfDraggingOut: false,
  isVisible: true,
  isHarnessForeground: false,
  agentApiReady: false,
  activeModelId: DEFAULT_MODEL_ID,
  activeChatMode: DEFAULT_CHAT_MODE,
  interactionMode: DEFAULT_INTERACTION_MODE,
  takeoverState: { active: false, scheme: 'uia', targets: [] },
  /** 移植新增：Host 下发的真实模型清单（原工程由 index.html 写死）。 */
  models: [],
};

let cachedWinBounds = { x: 0, y: TOP_MARGIN, width: WINDOW_WIDTH, height: WINDOW_HEIGHT };
let pillBounds = { x: (WINDOW_WIDTH - 170) / 2, y: 10, width: 170, height: 36 };
let currentState = { ...IDLE_STATUS, updatedAt: Date.now() };
let shelfState = loadShelfStore();
let plannerState = {
  conversationId: null,
  modelId: DEFAULT_MODEL_ID,
  alwaysShowWindow: false,
  windowBounds: null,
  summary: '暂无日程安排，点击「屏幕识别」或「手动输入」开始规划今日时间线',
  items: [],
  updatedAt: Date.now(),
  busy: false,
  busyMessage: '',
  lastError: '',
};

function getIslandAnchorScreenRect(dockTarget) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    const { x, y, width } = screen.getPrimaryDisplay().bounds;
    return { x: Math.round(x + width / 2 - 85), y: y + 10, width: 170, height: 36 };
  }
  const winBounds = cachedWinBounds.width > 0 ? cachedWinBounds : mainWindow.getBounds();
  // 拖入打开托盘时，停靠目标与光标追踪所用的实时外壳边界独立。
  const anchor = dockTarget && Number.isFinite(dockTarget.width) && Number.isFinite(dockTarget.height) &&
    dockTarget.width >= 120 && dockTarget.width <= winBounds.width &&
    dockTarget.height >= 26 && dockTarget.height <= winBounds.height
    ? { x: (winBounds.width - dockTarget.width) / 2, y: 10, width: dockTarget.width, height: dockTarget.height }
    : pillBounds;
  return {
    x: Math.round(winBounds.x + anchor.x),
    y: Math.max(winBounds.y + 8, Math.round(winBounds.y + anchor.y)),
    width: Math.max(120, Math.round(anchor.width)),
    height: Math.max(26, Math.round(anchor.height)),
  };
}

const plannerWindowManager = createPlannerWindowManager({
  getPlannerState: () => plannerState,
  getAnchorScreenRect: getIslandAnchorScreenRect,
  onBoundsMoved: (bounds) => {
    plannerState = { ...plannerState, windowBounds: bounds };
    hostClient.send({ type: 'planner_set_bounds', bounds });
  },
  onVisibilityChange: (open, phase) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('island:subpanel-state', { id: 'planner', open, phase });
    }
  },
});

const shelfWindowManager = createShelfWindowManager({
  getShelfState: () => buildDecoratedShelfState(),
  getAnchorScreenRect: getIslandAnchorScreenRect,
  onBoundsMoved: (bounds) => {
    shelfState = { ...shelfState, windowBounds: bounds };
  },
  onVisibilityChange: (open, phase) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('island:subpanel-state', { id: 'shelf', open, phase });
    }
  },
});

const subPanels = [plannerWindowManager, shelfWindowManager];

function buildDecoratedShelfState() {
  const refreshed = refreshShelfItems(shelfState.items || []);
  shelfState = { ...shelfState, items: refreshed };
  return {
    ...shelfState,
    items: shelfWindowManager.decorateItemsWithThumbs(refreshed),
  };
}

function broadcastShelfState() {
  const decorated = buildDecoratedShelfState();
  shelfWindowManager.syncState(decorated);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('shelf:state', decorated);
  }
  shelfWindowManager
    .warmAssets(shelfState.items)
    .then((hasNewThumbs) => {
      if (!hasNewThumbs) return;
      const updated = buildDecoratedShelfState();
      shelfWindowManager.syncState(updated);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('shelf:state', updated);
      }
    })
    .catch(() => {});
  return decorated;
}

function isAnySubPanelInteractive(cursor) {
  if (state.isShelfDraggingOut) return true;
  return subPanels.some(
    (panel) => panel.isFocused() || panel.isInTravelGrace(450) || panel.containsScreenPoint(cursor, 20)
  );
}

function retractDockedSubPanels({ immediate = false } = {}) {
  let count = 0;
  for (const panel of subPanels) {
    if (panel.isVisible() && !panel.isPinnedToDesktop() && panel.retract({ immediate })) {
      count += 1;
    }
  }
  return count;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.exit(2);
} else {
  app.on('second-instance', () => {
    if (state.isHarnessForeground) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      state.isVisible = true;
      mainWindow.showInactive();
      mainWindow.webContents.send('island:control', { action: 'pulse' });
    }
  });
}

function getUiSnapshot() {
  return {
    visible: state.isVisible,
    pinned: state.isPinned,
    hovered: state.isHovered,
    inputFocused: state.isInputFocused,
    harnessForeground: state.isHarnessForeground,
    pillBounds,
  };
}

function reportUiStateToHost() {
  hostClient.send({ type: 'ui_state', state: getUiSnapshot() });
}

function scheduleBoundsReportToHost() {
  if (boundsReportTimer) return;
  boundsReportTimer = setTimeout(() => {
    boundsReportTimer = null;
    reportUiStateToHost();
  }, 250);
}

/**
 * 识屏能力探测：向 Host 发 `probe_vision`，等 `vision_probe` 回复。
 * 超时按「可用」处理——让真正的调用去报错，比在这里武断判无能力更有用。
 */
const pendingVisionProbes = new Map();

function resolveVisionProbe(id, ok) {
  const entry = pendingVisionProbes.get(id);
  if (!entry) return;
  pendingVisionProbes.delete(id);
  clearTimeout(entry.timer);
  entry.resolve(ok);
}

function requestVisionProbe(id) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingVisionProbes.delete(id);
      resolve(true);
    }, 2500);
    pendingVisionProbes.set(id, { resolve, timer });
    hostClient.send({ type: 'probe_vision', id });
  });
}

function sendHostReadyToRenderer() {
  mainWindow?.webContents.send('island:host-ready', {
    agentApiReady: state.agentApiReady,
    activeModel: state.activeModelId,
    activeMode: state.activeChatMode,
    interactionMode: state.interactionMode,
    shortcut: trayShortcuts.getRegisteredShortcut(),
    // 移植新增：Host 下发的真实模型清单。
    // 原工程的模型选择器写死在 index.html 里（Hydrogen / Neon / Carbon），
    // 那些 id 在 DSH 中并不存在，点选必然报「模型不可用」。
    models: state.models,
  });
}

function setMouseIgnore(ignore) {
  if (!mainWindow || mainWindow.isDestroyed() || isIgnoringMouse === ignore) return;
  isIgnoringMouse = ignore;
  if (ignore) mainWindow.setIgnoreMouseEvents(true, { forward: true });
  else mainWindow.setIgnoreMouseEvents(false);
}

function positionWindowTopCenter() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { bounds: { x, y, width }, workArea } = screen.getPrimaryDisplay();
  const availableHeight = workArea.y + workArea.height - y - TOP_MARGIN;
  cachedWinBounds = {
    x: Math.round(x + (width - WINDOW_WIDTH) / 2),
    y: Math.round(y + TOP_MARGIN),
    width: WINDOW_WIDTH,
    height: Math.min(WINDOW_HEIGHT, availableHeight),
  };
  mainWindow.setBounds(cachedWinBounds);
}

const cursorTracker = createCursorTracker({
  getMainWindow: () => mainWindow,
  getWinBounds: () => (cachedWinBounds.width > 0 ? cachedWinBounds : mainWindow.getBounds()),
  getPillBounds: () => pillBounds,
  getState: () => state,
  isAnySubPanelInteractive,
  hasDockedSubPanels: () => subPanels.some((p) => p.isVisible() && !p.isPinnedToDesktop()),
  setMouseIgnore,
  constants: CURSOR_CONSTANTS,
  onHoverEnter: () => {
    state.isHovered = true;
    reportUiStateToHost();
    mainWindow?.webContents.send('island:hover', true);
  },
  onHoverLeave: () => {
    retractDockedSubPanels();
    state.isHovered = false;
    reportUiStateToHost();
    if (mainWindow && !mainWindow.isDestroyed() && !state.isHovered && !state.isPinned && !state.isInputFocused) {
      mainWindow.webContents.send('island:hover', false);
    }
  },
});

function summonViaShortcut() {
  if (!mainWindow || mainWindow.isDestroyed() || state.isHarnessForeground) return;
  if (!state.isVisible) toggleVisibility(true);

  if (state.isInputFocused && mainWindow.isFocused()) {
    retractDockedSubPanels();
    state.isInputFocused = false;
    state.isHovered = false;
    setMouseIgnore(true);
    mainWindow.blur();
    mainWindow.webContents.send('island:control', { action: 'collapse' });
    reportUiStateToHost();
    return;
  }

  setMouseIgnore(false);
  state.isInputFocused = true;
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('island:control', { action: 'summon' });
  reportUiStateToHost();
}

function toggleVisibility(show) {
  state.isVisible = show;
  if (hideDelayTimer) {
    clearTimeout(hideDelayTimer);
    hideDelayTimer = null;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (show) {
    if (!state.isHarnessForeground) {
      positionWindowTopCenter();
      mainWindow.showInactive();
      cursorTracker.resume();
    }
  } else {
    cursorTracker.stop();
    const retracted = retractDockedSubPanels();
    state.isHovered = false;
    state.isPinned = false;
    state.isInputFocused = false;
    state.isToastVisible = false;
    state.isExternalDragActive = false;
    setMouseIgnore(true);
    if (retracted > 0) {
      mainWindow.webContents.send('island:control', { action: 'collapse' });
      hideDelayTimer = setTimeout(() => {
        hideDelayTimer = null;
        if (!state.isVisible && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.hide();
        }
      }, 280);
    } else {
      mainWindow.hide();
    }
  }
  trayShortcuts.updateTrayMenu();
  reportUiStateToHost();
}

const trayShortcuts = createTrayAndShortcuts({
  version: APP_VERSION,
  getState: () => state,
  onSummon: summonViaShortcut,
  onControlAction: (action) => handleControlAction(action),
  onToggleVisibility: toggleVisibility,
  onNewChat: () => {
    hostClient.send({ type: 'new_chat' });
    mainWindow?.webContents.send('island:control', { action: 'new-chat' });
  },
  onOpenShelf: () => shelfWindowManager.open({ focus: true }),
  onOpenPlanner: () => plannerWindowManager.open({ focus: true }),
  onCheckUpdate: () => hostClient.send({ type: 'check_update' }),
  onQuit: () => app.quit(),
  workspaceRoot: WORKSPACE_ROOT,
});

const handleControlAction = createControlActionHandler({
  getState: () => state,
  setState: (patch) => Object.assign(state, patch),
  getMainWindow: () => mainWindow,
  getCurrentState: () => currentState,
  getPlannerState: () => plannerState,
  toggleVisibility,
  setMouseIgnore,
  updateTrayMenu: () => trayShortcuts.updateTrayMenu(),
  reportUiStateToHost,
  sendHostReadyToRenderer,
  broadcastShelfState,
  buildDecoratedShelfState,
  retractDockedSubPanels,
  resumeCursorTracking: () => cursorTracker.resume(),
  plannerWindowManager,
  shelfWindowManager,
  subPanels,
});

const hostClient = createHostClient({
  port: CONTROL_PORT,
  token: CONTROL_TOKEN,
  getInitialUiState: getUiSnapshot,
  handlers: {
    onMessage(msg) {
      if (msg.type === 'auth_ok') {
        state.agentApiReady = Boolean(msg.agentApiReady);
        if (msg.activeModel) state.activeModelId = msg.activeModel;
        if (msg.activeMode) state.activeChatMode = msg.activeMode;
        if (msg.interactionMode) state.interactionMode = normalizeInteractionMode(msg.interactionMode);
        // 移植新增：保存 Host 下发的真实模型清单，随 host-ready 交给渲染层。
        if (Array.isArray(msg.models) && msg.models.length > 0) state.models = msg.models;
        if (msg.state) currentState = msg.state;
        if (msg.planner) {
          plannerState = msg.planner;
          plannerWindowManager.syncState(plannerState);
          if (plannerState.alwaysShowWindow) {
            plannerWindowManager.open({ focus: false, immediate: true });
          }
        }
        sendHostReadyToRenderer();
        mainWindow?.webContents.send('island:state', currentState);
        mainWindow?.webContents.send('planner:state', plannerState);
      } else if (msg.type === 'planner_state' && msg.planner) {
        plannerState = msg.planner;
        plannerWindowManager.syncState(plannerState);
        mainWindow?.webContents.send('planner:state', plannerState);
      } else if (msg.type === 'interaction_mode' && msg.interactionMode) {
        state.interactionMode = normalizeInteractionMode(msg.interactionMode);
        mainWindow?.webContents.send('island:interaction-mode', state.interactionMode);
      } else if (msg.type === 'status' && msg.payload) {
        currentState = msg.payload;
        mainWindow?.webContents.send('island:state', currentState);
      } else if (msg.type === 'notify' && msg.payload) {
        if (state.isHarnessForeground) return;
        if (!state.isVisible) toggleVisibility(true);
        state.isToastVisible = true;
        mainWindow?.webContents.send('island:notify', msg.payload);
      } else if (msg.type === 'agent_event' && msg.event) {
        mainWindow?.webContents.send('island:agent-event', msg.event);
      } else if (msg.type === 'vision_probe') {
        resolveVisionProbe(msg.id, Boolean(msg.ok));
      } else if (msg.type === 'control' && msg.payload) {
        handleControlAction(msg.payload.action);
      }
    },
    onDisconnect() {
      app.exit(0);
    },
  },
});

function createWindow() {
  // Windows 透明无边框约束：始终 focusable: true（严禁运行时 setFocusable() 触发白边标题栏）
  mainWindow = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    title: '',
    transparent: true,
    frame: false,
    thickFrame: false,
    roundedCorners: false,
    autoHideMenuBar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload', 'island.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      // `none` 会关掉 V8 代码缓存，每次冷启动都要把 16 个 script 重新编译一遍。
      // 这里换回默认的 code 缓存：首次启动照常编译，之后的启动直接吃缓存。
      // （原版写 `none` 是为了省几 MB 磁盘缓存，但本插件已在上面禁用了所有磁盘缓存，
      //   V8 代码缓存走内存，不产生磁盘占用。）
      webgl: false,
      v8CacheOptions: 'code',
      backgroundThrottling: true,
    },
  });

  mainWindow.setMenu(null);
  mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.setIgnoreMouseEvents(true, { forward: true });
  isIgnoringMouse = true;

  positionWindowTopCenter();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'island', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (state.isVisible && foregroundStateKnown && !state.isHarnessForeground) {
      mainWindow.showInactive();
      cursorTracker.resume();
    } else if (state.isVisible && !foregroundStateKnown) {
      initialShowFallbackTimer = setTimeout(() => {
        initialShowFallbackTimer = null;
        if (
          !foregroundStateKnown &&
          state.isVisible &&
          !state.isHarnessForeground &&
          mainWindow &&
          !mainWindow.isDestroyed() &&
          !mainWindow.isVisible()
        ) {
          mainWindow.showInactive();
          cursorTracker.resume();
        }
      }, 1500);
    }
    sendHostReadyToRenderer();
    mainWindow.webContents.send('island:state', currentState);
    const initialShelf = broadcastShelfState();
    if (initialShelf.alwaysShowWindow) {
      shelfWindowManager.open({ focus: false, immediate: true });
    }
  });

  mainWindow.on('page-title-updated', (e) => e.preventDefault());

  mainWindow.on('blur', () => {
    const subPanelActive = isAnySubPanelInteractive(screen.getCursorScreenPoint());
    if (state.isInputFocused) {
      state.isInputFocused = false;
      reportUiStateToHost();
      if (!subPanelActive) mainWindow?.webContents.send('island:window-blur');
    }
    if (!subPanelActive && !state.isPinned && !state.isHovered) {
      retractDockedSubPanels();
      mainWindow?.webContents.send('island:hover', false);
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      // 原实现用 setBounds(+1) 再还原强制重绘，代价是每次失焦都可见地抖一下。
      // 改为只触发渲染层重绘，窗口几何保持不变。
      try {
        mainWindow.webContents.invalidate?.();
      } catch {
        /* 老版本 Electron 没有 invalidate，跳过重绘，不影响功能 */
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  screen.on('display-metrics-changed', positionWindowTopCenter);
  screen.on('display-added', positionWindowTopCenter);
  screen.on('display-removed', positionWindowTopCenter);

  cursorTracker.start();
}

function handleHarnessForegroundChange(nextForeground) {
  if (!AUTO_HIDE_ON_HARNESS_FOREGROUND) return;
  foregroundStateKnown = true;
  if (initialShowFallbackTimer) {
    clearTimeout(initialShowFallbackTimer);
    initialShowFallbackTimer = null;
  }

  const next = Boolean(nextForeground);
  const changed = state.isHarnessForeground !== next;
  state.isHarnessForeground = next;

  if (next) {
    cursorTracker.clearLeaveTimer();
    cursorTracker.stop();
    retractDockedSubPanels({ immediate: true });
    state.isHovered = false;
    state.isPinned = false;
    state.isInputFocused = false;
    state.isToastVisible = false;
    state.isExternalDragActive = false;
    setMouseIgnore(true);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('island:control', { action: 'collapse' });
      if (mainWindow.isVisible()) mainWindow.hide();
    }
    trayShortcuts.updateTrayMenu();
    reportUiStateToHost();
  } else {
    if (state.isVisible && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      positionWindowTopCenter();
      mainWindow.showInactive();
    }
    cursorTracker.resume();
    if (changed) reportUiStateToHost();
  }
}

cleanupIpcTimers = registerIpcHandlers({
  getState: () => state,
  setState: (patch) => Object.assign(state, patch),
  getMainWindow: () => mainWindow,
  getPlannerState: () => plannerState,
  setPlannerState: (next) => {
    plannerState = next;
  },
  getShelfState: () => shelfState,
  setShelfState: (next) => {
    shelfState = next;
  },
  setPillBounds: (rect) => {
    pillBounds = rect;
  },
  getIslandAnchorScreenRect,
  requestVisionProbe,
  getHostInfo: () => ({
    agentApiReady: state.agentApiReady,
    activeModel: state.activeModelId,
    activeMode: state.activeChatMode,
    interactionMode: state.interactionMode,
    shortcut: trayShortcuts.getRegisteredShortcut(),
  }),
  setMouseIgnore,
  updateTrayMenu: () => trayShortcuts.updateTrayMenu(),
  reportUiStateToHost,
  scheduleBoundsReportToHost,
  toggleVisibility,
  broadcastShelfState,
  buildDecoratedShelfState,
  plannerWindowManager,
  shelfWindowManager,
  hostClient,
});

app.whenReady().then(() => {
  if (AUTO_HIDE_ON_HARNESS_FOREGROUND) {
    foregroundWatcher = createHarnessForegroundWatcher({
      onState: handleHarnessForegroundChange,
    });
  }
  trayShortcuts.registerBestGlobalShortcut();
  createWindow();
  trayShortcuts.createTray();
  hostClient.connect();
  foregroundWatcher?.start();
});

app.on('will-quit', () => {
  trayShortcuts.unregisterAll();
  cursorTracker.stop();
  cursorTracker.clearLeaveTimer();
  cleanupIpcTimers?.();
  if (boundsReportTimer) clearTimeout(boundsReportTimer);
  if (hideDelayTimer) clearTimeout(hideDelayTimer);
  if (initialShowFallbackTimer) clearTimeout(initialShowFallbackTimer);
  foregroundWatcher?.stop();
  plannerWindowManager.destroy();
  shelfWindowManager.destroy();
  hostClient.close();
});

app.on('window-all-closed', (e) => {
  e.preventDefault();
});
