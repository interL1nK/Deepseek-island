/**
 * 时间规划备忘录独立视窗 Preload 桥。
 * 向规划器渲染层安全暴露 `window.deepseekPlanner` 状态操作与卡片边界上报接口。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('deepseekPlanner', {
  getState() {
    return ipcRenderer.invoke('planner:get-state');
  },
  addManual(text, targetDate = '') {
    return ipcRenderer.invoke('planner:add-manual', { text, targetDate });
  },
  addScreen(targetDate = '') {
    return ipcRenderer.invoke('planner:add-screen', { targetDate });
  },
  toggleDone(id) {
    return ipcRenderer.invoke('planner:toggle-done', id);
  },
  deleteItem(id) {
    return ipcRenderer.invoke('planner:delete-item', id);
  },
  clearCompleted() {
    return ipcRenderer.invoke('planner:clear-completed');
  },
  setAlwaysShow(enabled) {
    return ipcRenderer.invoke('planner:set-always-show', Boolean(enabled));
  },
  reportCardBounds(rect) {
    ipcRenderer.send('planner:card-bounds', rect);
  },
  notifyRetractDone(seq) {
    ipcRenderer.send('planner:retract-done', seq);
  },
  closeWindow() {
    ipcRenderer.send('planner:close');
  },
  onLifecycle(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('subpanel:lifecycle', handler);
    return () => ipcRenderer.removeListener('subpanel:lifecycle', handler);
  },
  onStateUpdate(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('planner:state', handler);
    return () => ipcRenderer.removeListener('planner:state', handler);
  },
});
