/**
 * Deepseek Island Sidecar Host 主入口。
 * 由 Harness 原生 Sidecar 托管启动与生命周期联动，负责装配统一会话枢纽 (`sessionHub`)、
 * 对话/识屏与时间规划桥接器、回环令牌化私有控制 Socket、本地 HTTP 桥及 Electron UI 看门狗。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createAgentBridge } from './host/agent-bridge.mjs';
import { createControlSocketServer } from './host/control-socket.mjs';
import { createHelperWatchdog } from './host/helper-watchdog.mjs';
import {
  checkExistingHost,
  createHttpBridge,
  sendHostControl,
} from './host/http-bridge.mjs';
import { createPlannerBridge } from './host/planner-bridge.mjs';
import { createSessionHub } from './host/session-hub.mjs';
import { createUpdateService } from './host/update-service.mjs';
import {
  APP_VERSION,
  IDLE_STATUS,
  IPC_HOST,
  IPC_PORT,
  hasAgentApiEnv,
} from './shared/constants.mjs';
import { loadPreferences, savePreferences } from './shared/preferences.mjs';

let shuttingDown = false;
let interactionMode = loadPreferences().interactionMode;

let uiState = {
  visible: true,
  pinned: false,
  hovered: false,
  inputFocused: false,
  harnessForeground: false,
  pillBounds: { x: 225, y: 10, width: 170, height: 36 },
  takeover: { active: false, scheme: 'uia', targets: [] },
};

let currentStatus = {
  ...IDLE_STATUS,
  updatedAt: Date.now(),
};

let controlSocketServer = null;
let httpBridge = null;
let helperWatchdog = null;
let sessionHub = null;
let agentBridge = null;
let plannerBridge = null;
let updateService = null;

function pushStatus(payload) {
  currentStatus = {
    status: payload.status || 'idle',
    label: payload.label || 'Deepseek',
    detail: payload.detail || '',
    toolName: payload.toolName || '',
    updatedAt: Date.now(),
  };
  controlSocketServer?.sendToHelper({ type: 'status', payload: currentStatus });
  return currentStatus;
}

function pushNotification(payload) {
  controlSocketServer?.sendToHelper({
    type: 'notify',
    payload: {
      title: payload.title || 'Harness',
      message: payload.message || '',
      type: payload.type || 'info',
      durationMs: Number(payload.durationMs) || 4000,
      action: typeof payload.action === 'string' ? payload.action : '',
    },
  });
}

function emitAgentEvent(event) {
  controlSocketServer?.sendToHelper({ type: 'agent_event', event });
}

function broadcastPlannerState(planner) {
  controlSocketServer?.sendToHelper({ type: 'planner_state', planner });
}

function handleHelperMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'ui_state') {
    uiState = { ...uiState, ...msg.state };
  } else if (msg.type === 'chat') {
    agentBridge?.submitChat(msg);
  } else if (msg.type === 'screen_analyze') {
    agentBridge?.analyzeScreen(msg);
  } else if (msg.type === 'files_analyze') {
    agentBridge?.analyzeFiles(msg);
  } else if (msg.type === 'planner_ingest') {
    plannerBridge?.ingest(msg);
  } else if (msg.type === 'planner_toggle_done') {
    plannerBridge?.toggleItemDone(msg.id);
  } else if (msg.type === 'planner_delete_item') {
    plannerBridge?.deleteItem(msg.id);
  } else if (msg.type === 'planner_clear_completed') {
    plannerBridge?.clearCompleted();
  } else if (msg.type === 'planner_set_always_show') {
    plannerBridge?.setAlwaysShow(msg.enabled);
  } else if (msg.type === 'planner_set_bounds') {
    plannerBridge?.setWindowBounds(msg.bounds);
  } else if (msg.type === 'set_config') {
    agentBridge?.setConfig({ model: msg.model, mode: msg.mode });
  } else if (msg.type === 'takeover_state' && msg.takeover) {
    uiState = { ...uiState, takeover: msg.takeover };
  } else if (msg.type === 'set_interaction_mode') {
    interactionMode = savePreferences({ interactionMode: msg.interactionMode }).interactionMode;
    controlSocketServer?.sendToHelper({ type: 'interaction_mode', interactionMode });
  } else if (msg.type === 'new_chat') {
    agentBridge?.resetChat();
  } else if (msg.type === 'cancel') {
    agentBridge?.cancelTurn();
  } else if (msg.type === 'check_update') {
    updateService?.checkForUpdates({ notify: true });
  }
}

function shutdownAll() {
  if (shuttingDown) return;
  shuttingDown = true;

  sessionHub?.stopPolling();
  controlSocketServer?.close();
  httpBridge?.close();

  if (helperWatchdog?.hasActiveProcess()) {
    setTimeout(() => {
      helperWatchdog.forceKillIfAlive();
      process.exit(0);
    }, 350);
  } else {
    process.exit(0);
  }
}

async function boot() {
  const existing = await checkExistingHost();
  const isNativeSidecar = Boolean(process.env.HARNESS_EXECUTABLE_DATA_DIR);

  // 若已有宿主持有端口：当当前进程来自原生 Sidecar 或拥有可用的 agentapi 环境而旧宿主没有时，优雅替换旧宿主
  if (existing && existing.ok) {
    if (isNativeSidecar || (hasAgentApiEnv() && !existing.agentApiReady)) {
      await sendHostControl('quit', 800);
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150));
        if (!(await checkExistingHost())) break;
      }
    } else {
      await sendHostControl('pulse', 400);
      process.exit(0);
    }
  }

  sessionHub = createSessionHub({
    pushStatus,
  });

  plannerBridge = createPlannerBridge({
    sessionHub,
    pushStatus,
    pushNotification,
    broadcastPlannerState,
  });

  agentBridge = createAgentBridge({
    sessionHub,
    plannerBridge,
    pushStatus,
    pushNotification,
    emitAgentEvent,
    getUiState: () => uiState,
  });

  controlSocketServer = createControlSocketServer({
    getAuthSnapshot: () => ({
      agentApiReady: hasAgentApiEnv(),
      interactionMode,
      ...sessionHub.getSnapshot(),
      planner: plannerBridge.getSnapshot(),
      state: currentStatus,
    }),
    onHelperMessage: handleHelperMessage,
  });

  const { port: controlPort } = await controlSocketServer.start();

  updateService = createUpdateService({
    getPreferences: loadPreferences,
    savePreferences,
    pushNotification,
  });

  httpBridge = createHttpBridge({
    getHealthPayload: () => ({
      ok: true,
      version: APP_VERSION,
      updateChannel: updateService.getState().channel,
      hostPid: process.pid,
      helperConnected: controlSocketServer.isHelperConnected(),
      agentApiReady: hasAgentApiEnv(),
      projectId: process.env.HARNESS_PROJECT_ID || null,
      interactionMode,
      ...sessionHub.getSnapshot(),
      plannerCount: plannerBridge.getSnapshot().items.length,
      plannerConversationId: plannerBridge.getSnapshot().conversationId,
      plannerAlwaysShow: plannerBridge.getSnapshot().alwaysShowWindow,
      visible: uiState.visible,
      pinned: uiState.pinned,
      harnessForeground: Boolean(uiState.harnessForeground),
      pillBounds: uiState.pillBounds,
      takeover: uiState.takeover,
      state: currentStatus,
    }),
    onStatus: (body) => {
      if (!sessionHub.getSnapshot().agentBusy) {
        return pushStatus(body);
      }
      return currentStatus;
    },
    onNotify: pushNotification,
    onControl: (action) => {
      if (action === 'restart-helper') {
        helperWatchdog?.restart();
        return;
      }
      controlSocketServer.sendToHelper({ type: 'control', payload: { action } });
    },
    onGetUpdate: () => updateService.getState(),
    onConfigureUpdate: (body) => updateService.configure(body),
    onCheckUpdate: (body) => updateService.checkForUpdates(body),
    onApplyUpdate: (body) => updateService.prepareApply(body),
    onQuit: shutdownAll,
  });

  await httpBridge.start();

  helperWatchdog = createHelperWatchdog({
    getControlEndpoint: () => ({
      port: controlSocketServer.getPort(),
      token: controlSocketServer.getToken(),
    }),
    isShuttingDown: () => shuttingDown,
    onCleanHelperExit: shutdownAll,
  });

  helperWatchdog.launch();

  const harnessEnvKeys = Object.keys(process.env).filter((k) => /HARNESS|AGENTAPI/i.test(k));
  const msg = `[${new Date().toISOString()}] Online pid=${process.pid} http=${IPC_HOST}:${IPC_PORT} control=${IPC_HOST}:${controlPort} isNativeSidecar=${isNativeSidecar} agentApiReady=${hasAgentApiEnv()} envKeys=${harnessEnvKeys.join(',')}`;
  console.log('[Deepseek Island Host]', msg);

  if (process.env.HARNESS_EXECUTABLE_DATA_DIR) {
    try {
      fs.mkdirSync(process.env.HARNESS_EXECUTABLE_DATA_DIR, { recursive: true });
      fs.appendFileSync(path.join(process.env.HARNESS_EXECUTABLE_DATA_DIR, 'host.log'), msg + '\n');
    } catch {}
  }
}

process.on('SIGINT', shutdownAll);
process.on('SIGTERM', shutdownAll);
process.on('SIGHUP', shutdownAll);

boot().catch((err) => {
  console.error('[Deepseek Island Host] Fatal boot error:', err);
  process.exit(1);
});
