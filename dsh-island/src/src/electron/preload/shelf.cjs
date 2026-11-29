/**
 * 文件托盘（File Shelf / Relay）独立视窗 Preload 桥。
 * 向托盘渲染层安全暴露 `window.deepseekShelf` 暂存增删、真实路径解析 (`webUtils.getPathForFile`) 与原生文件拖出接力 (`startDragOut`) 接口。
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('deepseekShelf', {
  getState() {
    return ipcRenderer.invoke('shelf:get-state');
  },
  addFiles(paths) {
    return ipcRenderer.invoke('shelf:add-files', { paths, openPanel: false });
  },
  pickFiles() {
    return ipcRenderer.invoke('shelf:pick-files');
  },
  updateComposerSelection(selection) {
    ipcRenderer.send('shelf:composer-selection', selection);
  },
  onComposerDetached(callback) {
    const handler = (_event, ids) => callback(ids);
    ipcRenderer.on('shelf:composer-detached', handler);
    return () => ipcRenderer.removeListener('shelf:composer-detached', handler);
  },
  removeItem(id) {
    return ipcRenderer.invoke('shelf:remove-item', id);
  },
  clearAll() {
    return ipcRenderer.invoke('shelf:clear-all');
  },
  openItem(filePath) {
    return ipcRenderer.invoke('shelf:open-item', filePath);
  },
  revealItem(filePath) {
    return ipcRenderer.invoke('shelf:reveal-item', filePath);
  },
  setAlwaysShow(enabled) {
    return ipcRenderer.invoke('shelf:set-always-show', Boolean(enabled));
  },
  startDragOut(filePaths) {
    ipcRenderer.send('shelf:start-drag', Array.isArray(filePaths) ? filePaths : [filePaths]);
  },
  getPathForFile(file) {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  reportCardBounds(rect) {
    ipcRenderer.send('shelf:card-bounds', rect);
  },
  notifyRetractDone(seq) {
    ipcRenderer.send('shelf:retract-done', seq);
  },
  closeWindow() {
    ipcRenderer.send('shelf:close');
  },
  onLifecycle(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('subpanel:lifecycle', handler);
    return () => ipcRenderer.removeListener('subpanel:lifecycle', handler);
  },
  onStateUpdate(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('shelf:state', handler);
    return () => ipcRenderer.removeListener('shelf:state', handler);
  },
});
