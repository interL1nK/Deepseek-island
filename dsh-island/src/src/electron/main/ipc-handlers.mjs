/**
 * @layer Electron 主进程 IPC 路由层（平台无关）
 * @porting 统一注册主岛/电脑接管、时间规划与文件托盘全部 `ipcMain` 通道；
 *          含 `stagingGeneration` + `Symbol` 附件并发校验防线与零静默失败离线拦截，移植时可直接复用。
 */
import { dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import { DEFAULT_MODEL_ID, WORKSPACE_ROOT, normalizeInteractionMode } from '../../shared/constants.mjs';
import {
  addShelfPaths,
  clearShelfItems,
  normalizePathKey,
  removeShelfItem,
  saveShelfStore,
} from '../../shared/shelf-store.mjs';
import { MAX_DROP_FILES, stageFilesForAnalysis } from '../../shared/drop-stage.mjs';
import { captureCurrentScreen, focusHarnessWindow } from '../platform/win32-bridge.mjs';
import { listDesktopWindows } from '../platform/desktop-windows.mjs';

/**
 * 统一注册 Electron 主进程全部 `ipcMain` 通道：
 * 1. 主岛核心状态、对话/识屏/拖入文件解读、电脑接管窗口枚举与状态同步；
 * 2. 右翼「时间规划备忘录」专属 IPC；
 * 3. 左翼「文件托盘」专属 IPC（含同步原生拖出接力）。
 */
export function registerIpcHandlers(ctx) {
  let dragOutGraceTimer = null;
  let stagingGeneration = 0;
  // 同一个文件重新勾选后会有新的选择标记，供异步暂存完成时校验。
  const composerAttachments = new Map();

  function publishComposerAttachments(reveal = false, limit = 0) {
    if (reveal && !ctx.getState().isVisible) ctx.toggleVisibility(true);
    ctx.getMainWindow()?.webContents.send('island:composer-attachments', {
      ids: [...composerAttachments.keys()],
      reveal,
      limit,
    });
  }

  function changeComposerAttachments({ add = [], remove = [] }, { notifyShelf = false } = {}) {
    const removed = [];
    for (const id of remove) {
      if (composerAttachments.delete(id)) removed.push(id);
    }
    const validIds = add.length > 0
      ? new Set(ctx.getShelfState().items.filter(item => item.exists !== false).map(item => item.id))
      : null;
    let added = false;
    let limit = 0;
    for (const id of add) {
      if (!validIds.has(id) || composerAttachments.has(id)) continue;
      if (composerAttachments.size >= MAX_DROP_FILES) {
        limit = MAX_DROP_FILES;
        break;
      }
      composerAttachments.set(id, Symbol());
      added = true;
    }
    const reveal = added || limit > 0 || add.some(id => composerAttachments.has(id));
    if (reveal || removed.length) publishComposerAttachments(reveal, limit);
    if (notifyShelf && removed.length) {
      ctx.shelfWindowManager.getWindow()?.webContents.send('shelf:composer-detached', removed);
    }
  }

  // ===========================
  // 1. 主岛核心与电脑接管 IPC
  // ===========================
  ipcMain.on('island:bounds', (_event, rect) => {
    if (
      rect &&
      typeof rect.x === 'number' &&
      typeof rect.y === 'number' &&
      typeof rect.width === 'number' &&
      typeof rect.height === 'number'
    ) {
      ctx.setPillBounds(rect);
      ctx.scheduleBoundsReportToHost();
    }
  });

  ipcMain.on('island:set-pinned', (_event, pinned) => {
    ctx.setState({ isPinned: Boolean(pinned) });
    ctx.updateTrayMenu();
    ctx.reportUiStateToHost();
  });

  ipcMain.on('island:input-focus', (_event, focused) => {
    ctx.setState({ isInputFocused: Boolean(focused) });
    ctx.reportUiStateToHost();
    const s = ctx.getState();
    const win = ctx.getMainWindow();
    if (!s.isInputFocused && !s.isPinned && !s.isHovered && win && !win.isDestroyed()) {
      win.webContents.send('island:hover', false);
    }
  });

  ipcMain.on('island:toast-state', (_event, active) => {
    ctx.setState({ isToastVisible: Boolean(active) });
  });

  ipcMain.on('island:drag-state', (_event, active) => {
    const isActive = Boolean(active);
    ctx.setState({ isExternalDragActive: isActive });
    if (isActive) ctx.setMouseIgnore(false);
  });

  ipcMain.handle('island:get-host-info', async () => ctx.getHostInfo());

  ipcMain.handle('island:set-agent-config', async (_event, payload) => {
    const prev = ctx.getState();
    const model = payload?.model ? String(payload.model) : prev.activeModelId;
    const mode = payload?.mode ? (payload.mode === 'task' ? 'task' : 'chat') : prev.activeChatMode;
    ctx.setState({ activeModelId: model, activeChatMode: mode });
    ctx.hostClient.send({ type: 'set_config', model, mode });
    return { ok: true, model, mode };
  });

  ipcMain.handle('island:list-desktop-windows', async (_event, options) => {
    try {
      const previews = options?.previews === 'quick' ? 'quick' : options?.previews !== false;
      const windows = await listDesktopWindows({ maxCount: 12, previews });
      return { ok: true, windows };
    } catch (err) {
      return { ok: false, windows: [], error: err?.message || '枚举窗口失败' };
    }
  });

  ipcMain.handle('island:takeover-set-state', async (_event, payload) => {
    const scheme = payload?.scheme === 'mouse' ? 'mouse' : 'uia';
    const rawTargets = Array.isArray(payload?.targets) ? payload.targets : [];
    const nextTakeover = {
      active: Boolean(payload?.active),
      scheme,
      targets: rawTargets.slice(0, 12).map((t) => ({
        id: String(t?.id || ''),
        hwnd: String(t?.hwnd || ''),
        title: String(t?.title || '').slice(0, 160),
        shortName: String(t?.shortName || '').slice(0, 32),
      })),
    };
    ctx.setState({ takeoverState: nextTakeover });
    ctx.hostClient.send({ type: 'takeover_state', takeover: nextTakeover });
    return { ok: true, takeover: nextTakeover };
  });

  ipcMain.handle('island:set-interaction-mode', async (_event, mode) => {
    const interactionMode = normalizeInteractionMode(mode);
    ctx.setState({ interactionMode });
    ctx.hostClient.send({ type: 'set_interaction_mode', interactionMode });
    ctx.getMainWindow()?.webContents.send('island:interaction-mode', interactionMode);
    return { ok: true, interactionMode };
  });

  ipcMain.handle('island:get-composer-attachments', (event) =>
    event.sender === ctx.getMainWindow()?.webContents ? [...composerAttachments.keys()] : []
  );

  ipcMain.on('island:detach-composer-file', (event, id) => {
    if (event.sender !== ctx.getMainWindow()?.webContents) return;
    changeComposerAttachments({ remove: [id] }, { notifyShelf: true });
  });

  ipcMain.handle('island:submit-prompt', async (_event, payload) => {
    const takeover = payload?.takeover && payload.takeover.active ? payload.takeover : null;
    const mode = takeover ? 'task' : payload?.mode === 'task' ? 'task' : 'chat';
    const { activeModelId, activeChatMode } = ctx.getState();
    const model = String(payload?.model || activeModelId || DEFAULT_MODEL_ID);
    const text = String(payload?.text || '').trim();
    const id = String(payload?.id || `turn-${Date.now()}`);
    const reuseConversation = Boolean(payload?.reuseConversation);
    const attachmentIds = Array.isArray(payload?.attachmentIds) ? [...new Set(payload.attachmentIds)] : [];
    let files;
    if (attachmentIds.length > 0) {
      const generation = stagingGeneration;
      const selection = attachmentIds.map(id => composerAttachments.get(id));
      const byId = new Map(ctx.getShelfState().items.map(item => [item.id, item]));
      const selected = attachmentIds.map((id, index) => selection[index] ? byId.get(id) : null);
      if (selected.some(item => !item || item.exists === false)) {
        return { ok: false, id, error: '附件已从托盘移除，请重新选择后发送。' };
      }
      try {
        files = await stageFilesForAnalysis(selected.map(item => item.path));
        if (files.length !== selected.length) {
          return { ok: false, id, error: '有附件无法读取，请检查文件是否已移动或被占用。' };
        }
      } catch {
        return { ok: false, id, error: '附件暂存失败，请重试。' };
      }
      if (generation !== stagingGeneration) {
        return { ok: false, id, error: '附件处理已取消。' };
      }
      if (attachmentIds.some((id, index) => composerAttachments.get(id) !== selection[index])) {
        return { ok: false, id, error: '附件选择已变化，请确认后重新发送。' };
      }
    }
    const state = ctx.getState();
    if (state.activeModelId === activeModelId && state.activeChatMode === activeChatMode) {
      ctx.setState({ activeModelId: model, activeChatMode: mode });
    }

    const sent = ctx.hostClient.send({ type: 'chat', id, text, model, mode, reuseConversation, takeover, files });
    if (!sent) return { ok: false, id, error: '尚未连接 Harness，请重试。' };
    if (attachmentIds.length > 0) changeComposerAttachments({ remove: attachmentIds }, { notifyShelf: true });
    return { ok: true, id };
  });

  ipcMain.handle('island:probe-vision', async () => ctx.requestVisionProbe(`probe-${Date.now()}`));

  ipcMain.handle('island:screen-sense', async (_event, payload) => {
    const mode = payload?.mode === 'task' ? 'task' : 'chat';
    const model = String(payload?.model || ctx.getState().activeModelId || DEFAULT_MODEL_ID);
    const id = String(payload?.id || `screen-${Date.now()}`);
    ctx.setState({ activeModelId: model, activeChatMode: mode });

    // 前端已在下发请求前探测过能力；这里不再重复探测，
    // 否则一次识屏会向 Host 发两次 probe_vision。
    try {
      const capture = await captureCurrentScreen([
        ctx.getMainWindow(),
        ctx.plannerWindowManager.getWindow(),
      ]);
      ctx.hostClient.send({
        type: 'screen_analyze',
        id,
        imagePath: capture.imagePath,
        model,
        mode,
      });
      return {
        ok: true,
        id,
        imagePath: capture.imagePath,
        previewDataUrl: capture.previewDataUrl,
        width: capture.width,
        height: capture.height,
      };
    } catch (err) {
      return {
        ok: false,
        id,
        error: err?.message || '截屏失败',
      };
    }
  });

  // 拖入灵动岛右侧「读取思考」区域：安全暂存至 captures/drop-* 后交由 Harness 读取解读
  ipcMain.handle('island:analyze-files', async (_event, payload) => {
    const mode = payload?.mode === 'task' ? 'task' : 'chat';
    const model = String(payload?.model || ctx.getState().activeModelId || DEFAULT_MODEL_ID);
    const id = String(payload?.id || `files-${Date.now()}`);
    const rawPaths = Array.isArray(payload?.paths) ? payload.paths : [];
    const generation = stagingGeneration;
    ctx.setState({ activeModelId: model, activeChatMode: mode });

    try {
      const files = await stageFilesForAnalysis(rawPaths);
      if (generation !== stagingGeneration) {
        return { ok: false, id, error: '文件读取已取消。' };
      }
      if (files.length === 0) {
        return {
          ok: false,
          id,
          error: '未检测到可读取的有效本地文件',
        };
      }

      ctx.setState({ isHovered: true });
      ctx.reportUiStateToHost();

      const sent = ctx.hostClient.send({
        type: 'files_analyze',
        id,
        files,
        model,
        mode,
      });

      if (!sent) return { ok: false, id, error: '尚未连接 Harness，请重试。' };
      return { ok: true, id, files };
    } catch (err) {
      return {
        ok: false,
        id,
        error: err?.message || '文件读取暂存失败',
      };
    }
  });

  ipcMain.handle('island:cancel-turn', async () => {
    stagingGeneration++;
    ctx.hostClient.send({ type: 'cancel' });
    return { ok: true };
  });

  ipcMain.handle('island:new-chat', async () => {
    stagingGeneration++;
    ctx.hostClient.send({ type: 'new_chat' });
    return { ok: true };
  });

  ipcMain.handle('island:focus-harness', async () => focusHarnessWindow());

  ipcMain.handle('island:open-workspace', async () => {
    const err = await shell.openPath(WORKSPACE_ROOT);
    return { ok: !err, error: err || null };
  });

  ipcMain.on('island:hide', () => ctx.toggleVisibility(false));

  // ===========================
  // 2. 时间规划备忘录专属 IPC
  // ===========================
  ipcMain.on('planner:prepare', (event) => {
    if (event.sender !== ctx.getMainWindow()?.webContents) return;
    ctx.plannerWindowManager.prepare();
  });

  ipcMain.handle('planner:open', async (_event, opts) => {
    if (opts && typeof opts === 'object' && opts.toggle && ctx.plannerWindowManager.isVisible()) {
      ctx.plannerWindowManager.retract();
      return { ok: true, open: false };
    }
    if (!ctx.plannerWindowManager.isPinnedToDesktop()) {
      ctx.setState({ isHovered: true });
      ctx.reportUiStateToHost();
    }
    ctx.plannerWindowManager.open({ focus: true });
    return { ok: true, open: true };
  });

  ipcMain.handle('planner:get-state', async () => ctx.getPlannerState());

  ipcMain.handle('planner:add-manual', async (_event, payload) => {
    const isObj = payload && typeof payload === 'object';
    const clean = String(isObj ? payload.text : payload || '').trim();
    const targetDate = isObj && typeof payload.targetDate === 'string' ? payload.targetDate.trim() : '';
    const source = isObj && payload.source === 'screen-reuse' ? 'screen-reuse' : 'manual';
    if (!clean) return { ok: false, error: '请输入日程安排内容' };
    // 窗口已经开着就不要再 open 一次：那会重算停靠坐标并 setPosition，
    // 用户在输入框按 Enter 时会看到整个窗口跳一下。
    if (!ctx.plannerWindowManager.isVisible()) {
      ctx.plannerWindowManager.open({ focus: false });
    }
    ctx.hostClient.send({
      type: 'planner_ingest',
      source,
      text: clean,
      targetDate,
      model: ctx.getState().activeModelId,
    });
    return { ok: true };
  });

  ipcMain.handle('planner:add-screen', async (_event, payload) => {
    const targetDate =
      payload && typeof payload === 'object' && typeof payload.targetDate === 'string'
        ? payload.targetDate.trim()
        : '';
    try {
      const capture = await captureCurrentScreen([
        ctx.getMainWindow(),
        ctx.plannerWindowManager.getWindow(),
      ]);
      // 同上：已可见就不再重设停靠坐标。
      if (!ctx.plannerWindowManager.isVisible()) {
        ctx.plannerWindowManager.open({ focus: false });
      }
      ctx.hostClient.send({
        type: 'planner_ingest',
        source: 'screen',
        imagePath: capture.imagePath,
        targetDate,
        model: ctx.getState().activeModelId,
      });
      return { ok: true, imagePath: capture.imagePath };
    } catch (err) {
      return { ok: false, error: err?.message || '截屏失败' };
    }
  });

  ipcMain.handle('planner:toggle-done', async (_event, id) => {
    ctx.hostClient.send({ type: 'planner_toggle_done', id });
    return { ok: true };
  });

  ipcMain.handle('planner:delete-item', async (_event, id) => {
    ctx.hostClient.send({ type: 'planner_delete_item', id });
    return { ok: true };
  });

  ipcMain.handle('planner:clear-completed', async () => {
    ctx.hostClient.send({ type: 'planner_clear_completed' });
    return { ok: true };
  });

  ipcMain.handle('planner:set-always-show', async (_event, enabled) => {
    const next = Boolean(enabled);
    ctx.setPlannerState({ ...ctx.getPlannerState(), alwaysShowWindow: next });
    ctx.plannerWindowManager.applyAlwaysShowPolicy(next);
    ctx.hostClient.send({ type: 'planner_set_always_show', enabled: next });
    return { ok: true, alwaysShowWindow: next };
  });

  ipcMain.on('planner:card-bounds', (_event, rect) => {
    ctx.plannerWindowManager.setCardBounds(rect);
  });

  ipcMain.on('planner:retract-done', (_event, seq) => {
    ctx.plannerWindowManager.notifyRetractDone(seq);
  });

  ipcMain.on('planner:close', () => {
    ctx.plannerWindowManager.retract();
  });

  // ===========================
  // 3. 文件托盘专属 IPC
  // ===========================
  ipcMain.handle('shelf:open', async (_event, opts) => {
    if (opts && typeof opts === 'object' && opts.toggle && ctx.shelfWindowManager.isVisible()) {
      ctx.shelfWindowManager.retract();
      return { ok: true, open: false };
    }
    if (!ctx.shelfWindowManager.isPinnedToDesktop()) {
      ctx.setState({ isHovered: true });
      ctx.reportUiStateToHost();
    }
    ctx.shelfWindowManager.open({ focus: true });
    return { ok: true, open: true };
  });

  ipcMain.handle('shelf:get-state', async () => {
    const decorated = ctx.buildDecoratedShelfState();
    ctx.shelfWindowManager
      .warmAssets(ctx.getShelfState().items)
      .then((hasNewThumbs) => {
        if (hasNewThumbs) {
          ctx.shelfWindowManager.syncState(ctx.buildDecoratedShelfState());
        }
      })
      .catch(() => {});
    return { ...decorated, composerAttachmentIds: [...composerAttachments.keys()] };
  });

  ipcMain.handle('shelf:add-files', async (event, payload) => {
    const paths = Array.isArray(payload) ? payload : payload?.paths;
    const openPanel =
      payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload.openPanel !== false
        : true;

    const { store, addedCount } = addShelfPaths(ctx.getShelfState(), paths);
    ctx.setShelfState(store);
    const decorated = ctx.broadcastShelfState();

    if (addedCount > 0 && openPanel) {
      if (!ctx.shelfWindowManager.isPinnedToDesktop()) {
        ctx.setState({ isHovered: true });
        ctx.reportUiStateToHost();
      }
      const anchorRect = event.sender === ctx.getMainWindow()?.webContents && payload?.dockTarget
        ? ctx.getIslandAnchorScreenRect(payload.dockTarget)
        : undefined;
      ctx.shelfWindowManager.open({ focus: false, anchorRect });
    }
    return { ok: true, addedCount, state: decorated };
  });

  ipcMain.handle('shelf:pick-files', async () => {
    const targetWin = ctx.shelfWindowManager.getWindow() || ctx.getMainWindow();
    const res = await dialog.showOpenDialog(targetWin, {
      title: '选择要暂存到灵动岛文件托盘的文件',
      properties: ['openFile', 'multiSelections'],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { ok: true, canceled: true, addedCount: 0 };
    }
    const { store, addedCount } = addShelfPaths(ctx.getShelfState(), res.filePaths);
    ctx.setShelfState(store);
    const decorated = ctx.broadcastShelfState();
    return { ok: true, addedCount, state: decorated };
  });

  ipcMain.on('shelf:composer-selection', (event, selection) => {
    if (event.sender !== ctx.shelfWindowManager.getWindow()?.webContents) return;
    changeComposerAttachments({
      add: Array.isArray(selection?.add) ? selection.add : [],
      remove: Array.isArray(selection?.remove) ? selection.remove : [],
    });
  });

  ipcMain.handle('shelf:remove-item', async (_event, id) => {
    ctx.setShelfState(removeShelfItem(ctx.getShelfState(), id));
    changeComposerAttachments({ remove: [id] });
    return { ok: true, state: ctx.broadcastShelfState() };
  });

  ipcMain.handle('shelf:clear-all', async () => {
    ctx.setShelfState(clearShelfItems(ctx.getShelfState()));
    changeComposerAttachments({ remove: composerAttachments.keys() });
    return { ok: true, state: ctx.broadcastShelfState() };
  });

  ipcMain.handle('shelf:open-item', async (_event, filePath) => {
    const clean = String(filePath || '').trim();
    if (!clean || !fs.existsSync(clean)) return { ok: false, error: '文件不存在或已移动' };
    const err = await shell.openPath(clean);
    return { ok: !err, error: err || null };
  });

  ipcMain.handle('shelf:reveal-item', async (_event, filePath) => {
    const clean = String(filePath || '').trim();
    if (!clean) return { ok: false };
    shell.showItemInFolder(clean);
    return { ok: true };
  });

  ipcMain.handle('shelf:set-always-show', async (_event, enabled) => {
    const next = Boolean(enabled);
    ctx.setShelfState(saveShelfStore({ ...ctx.getShelfState(), alwaysShowWindow: next }));
    ctx.shelfWindowManager.applyAlwaysShowPolicy(next);
    return { ok: true, alwaysShowWindow: next, state: ctx.broadcastShelfState() };
  });

  ipcMain.on('shelf:card-bounds', (_event, rect) => {
    ctx.shelfWindowManager.setCardBounds(rect);
  });

  ipcMain.on('shelf:retract-done', (_event, seq) => {
    ctx.shelfWindowManager.notifyRetractDone(seq);
  });

  ipcMain.on('shelf:close', () => {
    ctx.shelfWindowManager.retract();
  });

  ipcMain.on('shelf:start-drag', (event, rawPaths) => {
    const list = Array.isArray(rawPaths) ? rawPaths : [rawPaths];
    const valid = list
      .map((p) => String(p || '').trim())
      .filter((p) => p && fs.existsSync(p));
    if (valid.length === 0) return;

    if (dragOutGraceTimer) {
      clearTimeout(dragOutGraceTimer);
      dragOutGraceTimer = null;
    }
    ctx.setState({ isShelfDraggingOut: true });
    try {
      const icon = ctx.shelfWindowManager.getDragIconSync(valid[0]);
      if (valid.length === 1) {
        event.sender.startDrag({ file: valid[0], icon });
      } else {
        event.sender.startDrag({ files: valid, icon });
      }
    } catch {
      // 忽略异常中断的原生拖放会话
    } finally {
      dragOutGraceTimer = setTimeout(() => {
        dragOutGraceTimer = null;
        ctx.setState({ isShelfDraggingOut: false });
      }, 180);
    }
  });

  return () => {
    if (dragOutGraceTimer) {
      clearTimeout(dragOutGraceTimer);
      dragOutGraceTimer = null;
    }
  };
}
