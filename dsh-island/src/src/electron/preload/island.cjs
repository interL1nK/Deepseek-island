/**
 * 灵动岛主窗口安全 Preload 桥。
 * 通过 `contextBridge` 向渲染层暴露受控的 `window.dshIsland` IPC 接口与事件订阅。
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('dshIsland', {
  reportBounds(rect) {
    ipcRenderer.send('island:bounds', rect);
  },
  setPinned(pinned) {
    ipcRenderer.send('island:set-pinned', Boolean(pinned));
  },
  setInputFocus(focused) {
    ipcRenderer.send('island:input-focus', Boolean(focused));
  },
  setToastState(active) {
    ipcRenderer.send('island:toast-state', Boolean(active));
  },
  setDragActive(active) {
    ipcRenderer.send('island:drag-state', Boolean(active));
  },
  getPathForFile(file) {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  getHostInfo() {
    return ipcRenderer.invoke('island:get-host-info');
  },
  setAgentConfig(payload) {
    return ipcRenderer.invoke('island:set-agent-config', payload);
  },
  listDesktopWindows(options) {
    return ipcRenderer.invoke('island:list-desktop-windows', options);
  },
  setTakeoverState(payload) {
    return ipcRenderer.invoke('island:takeover-set-state', payload);
  },
  setInteractionMode(mode) {
    return ipcRenderer.invoke('island:set-interaction-mode', mode);
  },
  submitPrompt(payload) {
    return ipcRenderer.invoke('island:submit-prompt', payload);
  },
  captureAndAnalyzeScreen(payload) {
    return ipcRenderer.invoke('island:screen-sense', payload);
  },
  analyzeDroppedFiles(payload) {
    return ipcRenderer.invoke('island:analyze-files', payload);
  },
  openPlannerWindow(opts) {
    return ipcRenderer.invoke('planner:open', opts);
  },
  preparePlannerWindow() {
    ipcRenderer.send('planner:prepare');
  },
  getPlannerState() {
    return ipcRenderer.invoke('planner:get-state');
  },
  plannerAddManual(text) {
    return ipcRenderer.invoke('planner:add-manual', text);
  },
  plannerAddScreen() {
    return ipcRenderer.invoke('planner:add-screen');
  },
  plannerToggleDone(id) {
    return ipcRenderer.invoke('planner:toggle-done', id);
  },
  plannerSetAlwaysShow(enabled) {
    return ipcRenderer.invoke('planner:set-always-show', Boolean(enabled));
  },
  openShelfWindow(opts) {
    return ipcRenderer.invoke('shelf:open', opts);
  },
  getShelfState() {
    return ipcRenderer.invoke('shelf:get-state');
  },
  getComposerAttachments() {
    return ipcRenderer.invoke('island:get-composer-attachments');
  },
  detachComposerFile(id) {
    ipcRenderer.send('island:detach-composer-file', id);
  },
  onComposerAttachments(callback) {
    const handler = (_event, draft) => callback(draft);
    ipcRenderer.on('island:composer-attachments', handler);
    return () => ipcRenderer.removeListener('island:composer-attachments', handler);
  },
  shelfAddFiles(payload) {
    return ipcRenderer.invoke('shelf:add-files', payload);
  },
  cancelTurn() {
    return ipcRenderer.invoke('island:cancel-turn');
  },
  newChat() {
    return ipcRenderer.invoke('island:new-chat');
  },
  hideIsland() {
    ipcRenderer.send('island:hide');
  },
  focusHarness() {
    return ipcRenderer.invoke('island:focus-harness');
  },
  openWorkspace() {
    return ipcRenderer.invoke('island:open-workspace');
  },
  onHostReady(callback) {
    const handler = (_event, info) => callback(info);
    ipcRenderer.on('island:host-ready', handler);
    return () => ipcRenderer.removeListener('island:host-ready', handler);
  },
  onInteractionModeChange(callback) {
    const handler = (_event, mode) => callback(mode);
    ipcRenderer.on('island:interaction-mode', handler);
    return () => ipcRenderer.removeListener('island:interaction-mode', handler);
  },
  onAgentEvent(callback) {
    const handler = (_event, ev) => callback(ev);
    ipcRenderer.on('island:agent-event', handler);
    return () => ipcRenderer.removeListener('island:agent-event', handler);
  },
  /**
   * 截屏前先问主进程有没有视觉能力。返回 false 时调用方应直接弹引导卡，
   * 不要建识屏轮次、不要切视图。
   */
  probeVision() {
    return ipcRenderer.invoke('island:probe-vision');
  },
  onHoverChange(callback) {
    const handler = (_event, hovered) => callback(hovered);
    ipcRenderer.on('island:hover', handler);
    return () => ipcRenderer.removeListener('island:hover', handler);
  },
  onWindowBlur(callback) {
    const handler = () => callback();
    ipcRenderer.on('island:window-blur', handler);
    return () => ipcRenderer.removeListener('island:window-blur', handler);
  },
  onStateUpdate(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('island:state', handler);
    return () => ipcRenderer.removeListener('island:state', handler);
  },
  onNotification(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('island:notify', handler);
    return () => ipcRenderer.removeListener('island:notify', handler);
  },
  onControl(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('island:control', handler);
    return () => ipcRenderer.removeListener('island:control', handler);
  },
  onPlannerUpdate(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('planner:state', handler);
    return () => ipcRenderer.removeListener('planner:state', handler);
  },
  onShelfUpdate(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('shelf:state', handler);
    return () => ipcRenderer.removeListener('shelf:state', handler);
  },
  onSubPanelState(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('island:subpanel-state', handler);
    return () => ipcRenderer.removeListener('island:subpanel-state', handler);
  },
});
