/**
 * 文件托盘（File Shelf / Relay）独立视窗前端控制器（466×[296..560] 左停靠对称翼）。
 * 支持 5 列图文网格、点选批量拖出与单文件原生拖出 (`startDragOut`)、顶部全选/清空/图钉圆钮、
 * 双击打开与定位，仅用户主动滚动时短暂显影滚动条，全程零后台轮询定时器。
 */
const shelfFrameEl = document.getElementById('shelf-frame');
const shelfWindowEl = document.getElementById('shelf-window');
const shelfBodyEl = document.getElementById('shelf-body');
const shelfHeaderEl = document.querySelector('.shelf-header');
const btnSelectAllEl = document.getElementById('btn-select-all');
const btnClearAllEl = document.getElementById('btn-clear-all');
const btnAlwaysShowEl = document.getElementById('btn-always-show');
const btnCloseEl = document.getElementById('btn-close');
const shelfEmptyEl = document.getElementById('shelf-empty');
const btnEmptyPickEl = document.getElementById('btn-empty-pick');
const shelfListEl = document.getElementById('shelf-list');
const shelfDropLabelEl = document.getElementById('shelf-drop-label');
const shelfMotionLayerEl = document.getElementById('shelf-motion-layer');
const shelfMotion = window.createShelfMotion({
  body: shelfBodyEl,
  list: shelfListEl,
  emptyButton: btnEmptyPickEl,
  layer: shelfMotionLayerEl,
});

const FRAME_PAD_X = 36;
const FRAME_PAD_TOP = 14;
const CARD_WIDTH = 466;
const MIN_CARD_HEIGHT = 296;
const MAX_CARD_HEIGHT = 560;

const CATEGORY_BADGES = {
  folder: 'DIR',
  image: 'IMG',
  video: 'VID',
  audio: 'AUD',
  pdf: 'PDF',
  doc: 'DOC',
  sheet: 'XLS',
  slide: 'PPT',
  code: 'CODE',
  archive: 'ZIP',
  file: 'FILE',
};

let shelfState = {
  items: [],
  alwaysShowWindow: false,
};

let isPanelActive = false;
let pendingStateRender = false;
let isDraggingOut = false;
let shelfDragDepth = 0;
let activeDropImports = 0;
let lastRenderSignature = '';
let scrollRevealTimer = null;
let clearingAnimation = null;
const selectedIds = new Set();

function clearScrollbarReveal() {
  if (scrollRevealTimer) {
    clearTimeout(scrollRevealTimer);
    scrollRevealTimer = null;
  }
  shelfBodyEl?.classList.remove('is-scrolling');
}

function revealScrollbarBriefly() {
  if (!shelfBodyEl || shelfBodyEl.scrollHeight <= shelfBodyEl.clientHeight + 2) {
    clearScrollbarReveal();
    return;
  }
  shelfBodyEl.classList.add('is-scrolling');
  if (scrollRevealTimer) clearTimeout(scrollRevealTimer);
  scrollRevealTimer = setTimeout(() => {
    scrollRevealTimer = null;
    shelfBodyEl.classList.remove('is-scrolling');
  }, 900);
}

shelfBodyEl?.addEventListener('scroll', () => {
  if (!isPanelActive) return;
  revealScrollbarBriefly();
}, { passive: true });

function computeShelfSignature(items) {
  if (!Array.isArray(items) || items.length === 0) return 'empty';
  return items
    .map((it) => `${it?.id || ''}:${it?.exists !== false ? 1 : 0}:${Number(it?.size || 0)}`)
    .join('|');
}

function getSelectedValidItems() {
  const items = Array.isArray(shelfState?.items) ? shelfState.items : [];
  return items.filter((it) => it?.exists !== false && selectedIds.has(it.id));
}

function syncSelectionUi({ wave = false } = {}) {
  if (clearingAnimation) return;
  const items = Array.isArray(shelfState?.items) ? shelfState.items : [];
  const validItems = items.filter((it) => it?.exists !== false);
  const validSet = new Set(validItems.map((it) => it.id));
  for (const id of selectedIds) {
    if (!validSet.has(id)) selectedIds.delete(id);
  }

  const changedRows = [];
  for (const row of shelfListEl.children) {
    const id = row.dataset.itemId;
    const selected = Boolean(id && selectedIds.has(id));
    if (wave && selected !== row.classList.contains('is-selected')) changedRows.push(row);
    row.classList.toggle('is-selected', selected);
  }

  const selectedCount = validItems.filter((it) => selectedIds.has(it.id)).length;
  shelfListEl.classList.toggle('has-selection', selectedCount > 0);

  const allSelected = validItems.length > 0 && validItems.every((it) => selectedIds.has(it.id));
  if (changedRows.length) shelfMotion.selection(changedRows, allSelected);
  if (btnSelectAllEl) {
    btnSelectAllEl.disabled = validItems.length === 0;
    btnSelectAllEl.classList.toggle('is-active', allSelected);
    btnSelectAllEl.setAttribute('aria-pressed', String(allSelected));
    btnSelectAllEl.title = allSelected ? '取消全选' : '全选（选中后拖动任意卡片即可批量拖出）';
  }
  if (btnClearAllEl) {
    btnClearAllEl.disabled = items.length === 0;
  }
}

function patchShelfThumbnails(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  for (const item of items) {
    if (!item?.id || !item.thumbDataUrl) continue;
    const row = Array.from(shelfListEl.children).find((el) => el.dataset.itemId === item.id);
    const thumb = row?.querySelector('.item-thumb');
    if (!thumb || thumb.querySelector('img')) continue;
    const img = document.createElement('img');
    img.src = item.thumbDataUrl;
    img.alt = '';
    img.draggable = false;
    thumb.classList.add('has-thumb');
    thumb.textContent = '';
    thumb.appendChild(img);
  }
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getParentFolderLabel(filePath) {
  const clean = String(filePath || '').replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
  if (idx <= 0) return '';
  const parent = clean.slice(0, idx);
  const segIdx = Math.max(parent.lastIndexOf('\\'), parent.lastIndexOf('/'));
  return segIdx >= 0 ? parent.slice(segIdx + 1) || parent : parent;
}

const subPanelMotion = window.createSubPanelMotion({
  frameEl: shelfFrameEl,
  surfaceEl: shelfWindowEl,
  fullWidth: CARD_WIDTH,
  minHeight: MIN_CARD_HEIGHT,
  maxHeight: MAX_CARD_HEIGHT,
  padX: FRAME_PAD_X,
  padTop: FRAME_PAD_TOP,
  onReportBounds: (rect) => {
    window.deepseekShelf?.reportCardBounds(rect);
  },
  onRetractDone: (seq) => {
    window.deepseekShelf?.notifyRetractDone(seq);
  },
});

function measureDesiredCardHeight() {
  if (shelfListEl.childElementCount === 0) return MIN_CARD_HEIGHT;
  const headerH = shelfHeaderEl?.offsetHeight || 38;
  const desired = Math.ceil(headerH + shelfListEl.scrollHeight + 18);
  return Math.max(MIN_CARD_HEIGHT, Math.min(MAX_CARD_HEIGHT, desired));
}

let heightRaf = null;
function scheduleHeightSync({ immediate = false, glow = 0.24 } = {}) {
  if (immediate) {
    subPanelMotion.morphHeight(measureDesiredCardHeight(), { immediate: true, glow: 0 });
    return;
  }
  if (heightRaf) cancelAnimationFrame(heightRaf);
  heightRaf = requestAnimationFrame(() => {
    heightRaf = null;
    subPanelMotion.morphHeight(measureDesiredCardHeight(), { immediate: false, glow });
  });
}

function buildThumbElement(item) {
  const wrap = document.createElement('div');
  wrap.className = `item-thumb cat-${item.category || 'file'}`;

  if (item.thumbDataUrl) {
    wrap.classList.add('has-thumb');
    const img = document.createElement('img');
    img.src = item.thumbDataUrl;
    img.alt = '';
    img.draggable = false;
    wrap.appendChild(img);
    return wrap;
  }

  if (item.category === 'folder') {
    wrap.innerHTML =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg><span class="item-thumb-ext">DIR</span>';
    return wrap;
  }

  const extClean = item.ext ? item.ext.slice(1, 5).toUpperCase() : '';
  const badge = extClean || CATEGORY_BADGES[item.category] || 'FILE';
  wrap.innerHTML =
    `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg><span class="item-thumb-ext">${badge}</span>`;
  return wrap;
}

function stopClearingAnimation() {
  clearingAnimation?.cancel();
  clearingAnimation = null;
  shelfListEl.inert = false;
}

function renderShelf({ immediateHeight = false, glow = 0.24, animate = false, revealEmpty = false } = {}) {
  const items = Array.isArray(shelfState?.items) ? shelfState.items : [];
  const alwaysShow = Boolean(shelfState?.alwaysShowWindow);
  lastRenderSignature = computeShelfSignature(items);

  btnAlwaysShowEl.classList.toggle('pinned', alwaysShow);
  btnAlwaysShowEl.setAttribute('aria-checked', String(alwaysShow));

  if (clearingAnimation) {
    if (animate && items.length === 0) return;
    stopClearingAnimation();
    shelfListEl.replaceChildren();
  }
  if (animate && items.length === 0 && shelfListEl.childElementCount > 0) {
    const animation = shelfMotion.clearGrid();
    if (animation) {
      // 保留网格和滚动位置至退场结束，再切换布局并收高。
      clearingAnimation = animation;
      shelfListEl.inert = true;
      btnSelectAllEl.disabled = true;
      btnClearAllEl.disabled = true;
      animation.onfinish = () => {
        if (animation !== clearingAnimation) return;
        stopClearingAnimation();
        renderShelf({ glow, revealEmpty: true });
      };
      return;
    }
  }

  const previous = animate ? shelfMotion.capture() : null;
  shelfListEl.replaceChildren();

  if (items.length === 0) {
    selectedIds.clear();
    shelfEmptyEl.style.display = 'flex';
  } else {
    shelfEmptyEl.style.display = 'none';

    for (const item of items) {
      const missing = item.exists === false;
      const row = document.createElement('div');
      row.className = `shelf-item${missing ? ' is-missing' : ''}`;
      row.dataset.itemId = item.id || '';
      row.draggable = !missing;

      const sizeLabel = item.isDirectory ? '文件夹' : formatBytes(item.size);
      const dirLabel = getParentFolderLabel(item.path);
      row.title = missing
        ? `原文件已移动或删除：${item.path}`
        : `${item.name}\n${sizeLabel}${dirLabel ? ` · ${dirLabel}` : ''}\n单击勾选批量接力 · 拖出传输 · 双击打开`;

      const thumb = buildThumbElement(item);

      const nameEl = document.createElement('div');
      nameEl.className = 'item-name';
      nameEl.textContent = item.name || item.path;

      const actions = document.createElement('div');
      actions.className = 'item-actions';

      if (!missing) {
        const revealBtn = document.createElement('button');
        revealBtn.type = 'button';
        revealBtn.className = 'item-act-btn';
        revealBtn.title = '在资源管理器中显示';
        revealBtn.innerHTML =
          '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
        revealBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          window.deepseekShelf?.revealItem(item.path);
        });
        actions.appendChild(revealBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'item-act-btn danger';
      delBtn.title = '从托盘移除（不删源文件）';
      delBtn.innerHTML =
        '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedIds.delete(item.id);
        window.deepseekShelf?.removeItem(item.id);
      });
      actions.appendChild(delBtn);

      row.appendChild(actions);
      row.appendChild(thumb);
      row.appendChild(nameEl);

      if (!missing) {
        row.addEventListener('click', (e) => {
          if (e.target.closest('.item-actions')) return;
          if (selectedIds.has(item.id)) {
            selectedIds.delete(item.id);
            window.deepseekShelf?.updateComposerSelection({ remove: [item.id] });
          } else {
            selectedIds.add(item.id);
            window.deepseekShelf?.updateComposerSelection({ add: [item.id] });
          }
          syncSelectionUi();
        });
        row.addEventListener('dragstart', (e) => {
          e.preventDefault();
          isDraggingOut = true;
          const batchPaths = selectedIds.has(item.id)
            ? getSelectedValidItems().map((it) => it.path).filter(Boolean)
            : [item.path];
          const dragPaths = batchPaths.length > 0 ? batchPaths : [item.path];
          if (selectedIds.has(item.id)) {
            for (const el of shelfListEl.children) {
              if (selectedIds.has(el.dataset.itemId)) el.classList.add('is-dragging');
            }
          } else {
            row.classList.add('is-dragging');
          }
          window.deepseekShelf?.startDragOut(dragPaths);
          setTimeout(() => {
            isDraggingOut = false;
            for (const el of shelfListEl.children) {
              el.classList.remove('is-dragging');
            }
          }, 260);
        });
        row.addEventListener('dblclick', () => {
          window.deepseekShelf?.openItem(item.path);
        });
      }

      shelfListEl.appendChild(row);
    }
  }

  syncSelectionUi();
  if (previous) shelfMotion.play(previous);
  if (revealEmpty) shelfMotion.revealEmpty();
  scheduleHeightSync({ immediate: immediateHeight, glow });
}

shelfBodyEl?.addEventListener('click', (e) => {
  if (!e.target.closest('.shelf-item') && selectedIds.size > 0) {
    window.deepseekShelf?.updateComposerSelection({ remove: [...selectedIds] });
    selectedIds.clear();
    syncSelectionUi();
  }
});

btnSelectAllEl?.addEventListener('click', () => {
  const validItems = (shelfState?.items || []).filter((it) => it?.exists !== false && it.id);
  if (validItems.length === 0) return;
  shelfMotion.feedback(btnSelectAllEl);
  const allSelected = validItems.every((it) => selectedIds.has(it.id));
  if (allSelected) {
    window.deepseekShelf?.updateComposerSelection({ remove: [...selectedIds] });
    selectedIds.clear();
  } else {
    for (const it of validItems) selectedIds.add(it.id);
    window.deepseekShelf?.updateComposerSelection({ add: validItems.map(item => item.id) });
  }
  syncSelectionUi({ wave: true });
});

async function pickFiles() {
  if (btnEmptyPickEl.hasAttribute('aria-busy')) return;
  btnEmptyPickEl.setAttribute('aria-busy', 'true');
  shelfMotion.feedback(btnEmptyPickEl.querySelector('.empty-pick-icon'));
  try {
    await window.deepseekShelf?.pickFiles();
  } finally {
    btnEmptyPickEl.removeAttribute('aria-busy');
  }
}

btnEmptyPickEl.addEventListener('click', pickFiles);
window.deepseekShelf?.onComposerDetached((ids) => {
  for (const id of ids) selectedIds.delete(id);
  syncSelectionUi();
});

btnClearAllEl?.addEventListener('click', async () => {
  if (btnClearAllEl.hasAttribute('aria-busy')) return;
  btnClearAllEl.setAttribute('aria-busy', 'true');
  shelfMotion.feedback(btnClearAllEl);
  try {
    await window.deepseekShelf?.clearAll();
  } finally {
    btnClearAllEl.removeAttribute('aria-busy');
  }
});

btnAlwaysShowEl.addEventListener('click', () => {
  const next = !shelfState.alwaysShowWindow;
  shelfState = { ...shelfState, alwaysShowWindow: next };
  renderShelf({ glow: 0.14 });
  window.deepseekShelf?.setAlwaysShow(next);
});

btnCloseEl.addEventListener('click', () => {
  window.deepseekShelf?.closeWindow();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    window.deepseekShelf?.closeWindow();
  }
});

// 支持直接向文件托盘视窗继续拖入文件追加
function hasFiles(e) {
  const types = e?.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes('Files'));
}

shelfWindowEl.addEventListener('dragenter', (e) => {
  if (isDraggingOut || !hasFiles(e)) return;
  e.preventDefault();
  shelfDragDepth += 1;
  shelfWindowEl.classList.add('is-drag-over');
});

shelfWindowEl.addEventListener('dragover', (e) => {
  if (isDraggingOut || !hasFiles(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});

shelfWindowEl.addEventListener('dragleave', () => {
  if (!shelfWindowEl.classList.contains('is-drag-over')) return;
  shelfDragDepth = Math.max(0, shelfDragDepth - 1);
  if (shelfDragDepth === 0) {
    shelfWindowEl.classList.remove('is-drag-over');
  }
});

shelfWindowEl.addEventListener('drop', async (e) => {
  if (isDraggingOut || !hasFiles(e)) return;
  e.preventDefault();
  shelfDragDepth = 0;
  shelfWindowEl.classList.remove('is-drag-over');

  const paths = Array.from(e.dataTransfer?.files || [])
    .map((f) => window.deepseekShelf?.getPathForFile(f))
    .filter(Boolean);
  if (paths.length === 0) return;

  activeDropImports++;
  shelfDropLabelEl.textContent = '正在导入…';
  shelfWindowEl.classList.add('is-importing-drop');
  try {
    await window.deepseekShelf?.addFiles(paths);
  } finally {
    activeDropImports--;
    if (activeDropImports === 0) {
      shelfWindowEl.classList.remove('is-importing-drop');
      shelfDropLabelEl.textContent = '松手导入文件';
    }
  }
});

window.deepseekShelf?.onLifecycle((ev) => {
  if (ev?.phase === 'open' || ev?.phase === 'open-immediate') {
    isPanelActive = true;
    clearScrollbarReveal();
    if (pendingStateRender) {
      pendingStateRender = false;
      renderShelf({ immediateHeight: true });
    }
    subPanelMotion.morphHeight(measureDesiredCardHeight(), { immediate: false, glow: 0 });
  } else if (ev?.phase === 'retract') {
    isPanelActive = false;
    if (clearingAnimation) {
      stopClearingAnimation();
      pendingStateRender = true;
    }
    shelfDragDepth = 0;
    clearScrollbarReveal();
    shelfWindowEl.classList.remove('is-drag-over');
    shelfWindowEl.classList.remove('is-importing-drop');
    shelfMotionLayerEl.replaceChildren();
  }
  subPanelMotion.applyLifecycle(ev);
});

window.deepseekShelf?.onStateUpdate((next) => {
  if (!next) return;
  shelfState = next;
  if (!isPanelActive) {
    pendingStateRender = true;
    return;
  }
  const nextSig = computeShelfSignature(next.items);
  if (nextSig === lastRenderSignature) {
    const alwaysShow = Boolean(next.alwaysShowWindow);
    btnAlwaysShowEl.classList.toggle('pinned', alwaysShow);
    btnAlwaysShowEl.setAttribute('aria-checked', String(alwaysShow));
    patchShelfThumbnails(next.items);
    return;
  }
  renderShelf({ glow: 0.22, animate: true });
});

async function init() {
  try {
    const initial = await window.deepseekShelf?.getState();
    if (initial) {
      shelfState = initial;
      for (const id of initial.composerAttachmentIds || []) selectedIds.add(id);
    }
  } catch {
    // 离线预览允许忽略
  }
  renderShelf({ immediateHeight: !isPanelActive });
  if (!isPanelActive) {
    requestAnimationFrame(() => {
      if (!isPanelActive) {
        scheduleHeightSync({ immediate: true });
      }
    });
  }

  if (!window.deepseekShelf) {
    isPanelActive = true;
    subPanelMotion.applyLifecycle({ phase: 'open-immediate', dockSide: 'left' });
  }
}

init();
