/**
 * 文件托盘（File Shelf / Relay）独立视窗管理器与原生图标/缩略图缓存器。
 *
 * 基于通用 `createSubPanelManager` 构建，默认对称停靠在灵动岛左侧 (`preferredSide: 'left'`)，
 * 继承锁相分裂/回吸动画、45s 闲置进程回收与透明空域点击穿透，并提供同步拖拽图标解析（`startDrag`）。
 */
import path from 'node:path';
import { app, nativeImage } from 'electron';
import { createSubPanelManager } from './subpanel-window.mjs';

const CARD_WIDTH = 466;
const MAX_CARD_HEIGHT = 560;
const MAX_ICON_CACHE = 32;
const MAX_THUMB_CACHE = 30;
const MAX_THUMB_DIMENSION = 256;

let fallbackDragIcon = null;
const iconCache = new Map();
const thumbCache = new Map();

function createFallbackDragIcon() {
  if (fallbackDragIcon && !fallbackDragIcon.isEmpty()) return fallbackDragIcon;
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const inCard = x >= 5 && x <= 26 && y >= 3 && y <= 28;
      if (inCard) {
        const isFold = x >= 20 && y <= 9 && (x - 20) + (9 - y) >= 6;
        const isBorder = x === 5 || x === 26 || y === 3 || y === 28;
        if (isFold) {
          buf[idx + 3] = 0;
        } else if (isBorder) {
          buf[idx] = 143;
          buf[idx + 1] = 211;
          buf[idx + 2] = 244;
          buf[idx + 3] = 230;
        } else {
          buf[idx] = 36;
          buf[idx + 1] = 44;
          buf[idx + 2] = 66;
          buf[idx + 3] = 236;
        }
      } else {
        buf[idx + 3] = 0;
      }
    }
  }
  fallbackDragIcon = nativeImage.createFromBuffer(buf, { width: size, height: size });
  return fallbackDragIcon;
}

function getIconCacheKey(filePath, isDirectory = false) {
  if (isDirectory) return '__folder__';
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (!ext || ext === '.exe' || ext === '.lnk' || ext === '.ico') {
    return `path:${String(filePath).toLowerCase()}`;
  }
  return `ext:${ext}`;
}

function setBounded(map, key, value, maxSize) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
}

/**
 * 异步预热文件托盘中条目的系统图标与图片 Q68 48px 微缩略图（纯内存有界缓存，不写入磁盘）。
 * @param {Array<object>} items
 * @returns {Promise<boolean>} 是否有新缩略图生成（需要再次向渲染层刷新）
 */
export async function warmShelfAssets(items) {
  if (!Array.isArray(items) || items.length === 0) return false;
  let updatedThumb = false;

  for (const item of items) {
    if (!item || !item.exists || !item.path) continue;
    const iconKey = getIconCacheKey(item.path, item.isDirectory);
    if (!iconCache.has(iconKey)) {
      try {
        const iconImg = await app.getFileIcon(item.path, { size: 'normal' });
        if (iconImg && !iconImg.isEmpty()) {
          setBounded(iconCache, iconKey, iconImg, MAX_ICON_CACHE);
        }
      } catch {
        // 忽略偶发系统图标读取失败，拖拽时自动退回兜底图标
      }
    }

    if (item.category === 'image' && item.size > 0 && item.size <= 25 * 1024 * 1024) {
      const thumbKey = `${item.path}:${item.size}`;
      if (!thumbCache.has(thumbKey)) {
        try {
          const img = nativeImage.createFromPath(item.path);
          if (img && !img.isEmpty()) {
            const { width, height } = img.getSize();
            const longestSide = width >= height ? 'width' : 'height';
            const resized = Math.max(width, height) > MAX_THUMB_DIMENSION
              ? img.resize({ [longestSide]: MAX_THUMB_DIMENSION, quality: 'good' })
              : img;
            const thumbDataUrl = `data:image/jpeg;base64,${resized.toJPEG(76).toString('base64')}`;
            setBounded(thumbCache, thumbKey, { thumbDataUrl, thumbAspectRatio: width / height }, MAX_THUMB_CACHE);
            updatedThumb = true;
          }
        } catch {
          setBounded(thumbCache, thumbKey, null, MAX_THUMB_CACHE);
        }
      }
    }
  }

  return updatedThumb;
}

/**
 * 同步获取可用于 `webContents.startDrag()` 的原生图标（确保 Windows OLE 拖放链路零异步中断）。
 * @param {string} filePath
 */
export function getDragIconSync(filePath) {
  const iconKey = getIconCacheKey(filePath, false);
  const folderKey = '__folder__';
  const cached = iconCache.get(iconKey) || iconCache.get(folderKey);
  if (cached && !cached.isEmpty()) return cached;
  return createFallbackDragIcon();
}

/**
 * 为发送给渲染层的托盘条目挂载内存态微缩略图（不污染持久化存储）。
 * @param {Array<object>} items
 */
export function decorateItemsWithThumbs(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    if (item?.category === 'image' && item.exists && item.size > 0) {
      const thumbKey = `${item.path}:${item.size}`;
      const thumbnail = thumbCache.get(thumbKey);
      if (thumbnail) {
        return { ...item, ...thumbnail };
      }
    }
    return item;
  });
}

export function createShelfWindowManager({
  getShelfState,
  getAnchorScreenRect,
  onBoundsMoved,
  onVisibilityChange,
}) {
  const manager = createSubPanelManager({
    id: 'shelf',
    htmlFile: 'shelf/shelf.html',
    preloadFile: 'shelf.cjs',
    cardWidth: CARD_WIDTH,
    maxCardHeight: MAX_CARD_HEIGHT,
    padX: 36,
    padTop: 14,
    padBottom: 32,
    dockGap: 10,
    preferredSide: 'left',
    stateChannel: 'shelf:state',
    getAnchorScreenRect,
    getPanelState: getShelfState,
    isPinnedToDesktop: () => Boolean(getShelfState()?.alwaysShowWindow),
    onBoundsMoved,
    onVisibilityChange,
  });

  return {
    ...manager,
    warmAssets: warmShelfAssets,
    getDragIconSync,
    decorateItemsWithThumbs,
  };
}
