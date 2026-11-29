/**
 * Deepseek Island 文件托盘（File Shelf / Relay）持久化存储模块。
 * 统一管理跨窗口拖入暂存的文件/文件夹引用、去重排序、存在性探测与窗口偏好持久化。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './constants.mjs';

const SHELF_PATH = path.join(DATA_DIR, 'shelf.json');
const MAX_SHELF_ITEMS = 60;

const EXT_GROUPS = {
  image: new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.avif']),
  video: new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.flv', '.wmv']),
  audio: new Set(['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a']),
  pdf: new Set(['.pdf']),
  doc: new Set(['.doc', '.docx', '.txt', '.md', '.rtf', '.odt']),
  sheet: new Set(['.xls', '.xlsx', '.csv', '.tsv']),
  slide: new Set(['.ppt', '.pptx', '.key']),
  code: new Set([
    '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.java', '.go', '.rs',
    '.cpp', '.c', '.h', '.cs', '.json', '.yaml', '.yml', '.html', '.css', '.scss',
    '.sql', '.sh', '.ps1',
  ]),
  archive: new Set(['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz']),
};

/**
 * 按扩展名与目录属性归类文件类型。
 * @param {string} ext
 * @param {boolean} isDirectory
 */
export function classifyFileCategory(ext, isDirectory = false) {
  if (isDirectory) return 'folder';
  const clean = String(ext || '').trim().toLowerCase();
  for (const [cat, set] of Object.entries(EXT_GROUPS)) {
    if (set.has(clean)) return cat;
  }
  return 'file';
}

/**
 * 生成 Windows 下大小写与斜杠无关的规范化路径比较键。
 * @param {string} filePath
 */
export function normalizePathKey(filePath) {
  const raw = String(filePath || '').trim();
  if (!raw) return '';
  return path.resolve(raw).replace(/\//g, '\\').toLowerCase();
}

function createDefaultShelfStore() {
  return {
    items: [],
    alwaysShowWindow: false,
    windowBounds: null,
    updatedAt: Date.now(),
  };
}

function sanitizeStoredItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const rawPath = String(item.path || '').trim();
    if (!rawPath) continue;
    const key = normalizePathKey(rawPath);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const name = String(item.name || path.basename(rawPath) || rawPath).trim();
    const isDirectory = Boolean(item.isDirectory);
    const ext = isDirectory ? '' : String(item.ext ?? path.extname(rawPath)).toLowerCase();

    out.push({
      id: String(item.id || `shelf-${Date.now()}-${out.length}`),
      path: path.resolve(rawPath),
      name,
      ext,
      category: classifyFileCategory(ext, isDirectory),
      isDirectory,
      size: Math.max(0, Number(item.size) || 0),
      addedAt: Number(item.addedAt) || Date.now(),
      exists: item.exists !== false,
    });
    if (out.length >= MAX_SHELF_ITEMS) break;
  }
  return out;
}

/**
 * 从磁盘读取文件托盘状态，并刷新条目实际存在性与大小。
 */
export function loadShelfStore() {
  const defaults = createDefaultShelfStore();
  try {
    if (!fs.existsSync(SHELF_PATH)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(SHELF_PATH, 'utf8'));
    return {
      items: refreshShelfItems(sanitizeStoredItems(parsed?.items)),
      alwaysShowWindow: Boolean(parsed?.alwaysShowWindow),
      windowBounds:
        parsed?.windowBounds &&
        typeof parsed.windowBounds.x === 'number' &&
        typeof parsed.windowBounds.y === 'number'
          ? { x: Math.round(parsed.windowBounds.x), y: Math.round(parsed.windowBounds.y) }
          : null,
      updatedAt: Number(parsed?.updatedAt) || Date.now(),
    };
  } catch {
    return defaults;
  }
}

/**
 * 持久化文件托盘状态到 `plugin_data/dsh-island/shelf.json`。
 */
export function saveShelfStore(store) {
  const next = {
    items: sanitizeStoredItems(store?.items),
    alwaysShowWindow: Boolean(store?.alwaysShowWindow),
    windowBounds:
      store?.windowBounds &&
      typeof store.windowBounds.x === 'number' &&
      typeof store.windowBounds.y === 'number'
        ? { x: Math.round(store.windowBounds.x), y: Math.round(store.windowBounds.y) }
        : null,
    updatedAt: Date.now(),
  };

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(SHELF_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch {
    // 写入异常时保留内存态
  }
  return next;
}

/**
 * 轻量探测托盘内各文件路径当前是否仍存在于磁盘，并同步尺寸与目录状态。
 * @param {Array<object>} items
 */
export function refreshShelfItems(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  return items.map((item) => {
    try {
      const stat = fs.statSync(item.path);
      const isDir = stat.isDirectory();
      const ext = isDir ? '' : path.extname(item.path).toLowerCase();
      return {
        ...item,
        exists: true,
        isDirectory: isDir,
        ext,
        category: classifyFileCategory(ext, isDir),
        size: isDir ? 0 : Math.max(0, stat.size),
      };
    } catch {
      return {
        ...item,
        exists: false,
      };
    }
  });
}

/**
 * 批量追加/置顶外部拖入的文件或文件夹路径，自动按规范路径去重并限制最多 60 项。
 * @param {object} store
 * @param {string[]} rawPaths
 */
export function addShelfPaths(store, rawPaths) {
  const current = store || createDefaultShelfStore();
  const list = Array.isArray(rawPaths) ? rawPaths : [];
  if (list.length === 0) {
    return { store: current, addedCount: 0 };
  }

  let nextItems = Array.isArray(current.items) ? [...current.items] : [];
  const incomingBatch = [];
  const batchKeys = new Set();

  for (let i = 0; i < list.length; i++) {
    const raw = String(list[i] || '').trim();
    if (!raw) continue;
    const resolved = path.resolve(raw);
    const key = normalizePathKey(resolved);
    if (!key || batchKeys.has(key)) continue;

    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      continue;
    }

    batchKeys.add(key);
    const isDir = stat.isDirectory();
    const ext = isDir ? '' : path.extname(resolved).toLowerCase();
    const existing = nextItems.find((it) => normalizePathKey(it.path) === key);

    incomingBatch.push({
      id: existing?.id || `shelf-${Date.now().toString(36)}-${i}`,
      path: resolved,
      name: path.basename(resolved) || resolved,
      ext,
      category: classifyFileCategory(ext, isDir),
      isDirectory: isDir,
      size: isDir ? 0 : Math.max(0, stat.size),
      addedAt: Date.now(),
      exists: true,
    });
  }

  if (incomingBatch.length === 0) {
    return { store: current, addedCount: 0 };
  }

  // 重复拖入的条目移至托盘顶部便于紧接拖出
  nextItems = nextItems.filter((it) => !batchKeys.has(normalizePathKey(it.path)));
  const merged = [...incomingBatch, ...nextItems].slice(0, MAX_SHELF_ITEMS);
  const saved = saveShelfStore({ ...current, items: merged });
  return { store: saved, addedCount: incomingBatch.length };
}

/**
 * 从托盘移除指定 ID 条目。
 */
export function removeShelfItem(store, id) {
  const target = String(id || '').trim();
  const current = store || createDefaultShelfStore();
  const filtered = (current.items || []).filter((it) => String(it.id) !== target);
  return saveShelfStore({ ...current, items: filtered });
}

/**
 * 清空托盘内所有暂存文件引用（不删除磁盘源文件）。
 */
export function clearShelfItems(store) {
  const current = store || createDefaultShelfStore();
  return saveShelfStore({ ...current, items: [] });
}
