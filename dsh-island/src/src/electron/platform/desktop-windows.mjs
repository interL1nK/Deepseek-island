/**
 * 桌面实时窗口枚举与缩略图采集器（基于 Electron 原生 `desktopCapturer`）。
 * 为 HARNESS 接管中控台的动态窗口选择器提供真实窗口列表、HWND、应用图标与 JPEG 缩略图。
 *
 * ## 为什么需要 Win32 预过滤（移植修正）
 *
 * 原版只靠 `desktopCapturer.getSources({ types: ['window'] })`，靠「缩略图非空 + 尺寸 ≥24」
 * 来滤掉无效窗口。实测有两侧偏差：
 *
 *   - **多**：已最小化的窗口 `desktopCapturer` 照样返回（缩略图是缓存的最后一帧），
 *     于是列表里出现「点进去发现窗口根本不在桌面」的幽灵条目。
 *   - **少**：部分 UWP / 打包应用、以及带硬件保护的窗口拿不到缩略图，
 *     明明开着却不出现。
 *
 * Win32 枚举用于验证 HWND 和标记最小化。Electron 捕获器仍负责缩略图与图标。
 * Win32 枚举到的真实窗口也可以在缺少预览时选中。
 */
import { desktopCapturer } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const thumbnailScript = fileURLToPath(new URL('./desktop-thumbnails.ps1', import.meta.url));

const IGNORED_TITLES = new Set([
  'Program Manager',
  'Windows Input Experience',
  'Microsoft Text Input Application',
  'MSCTFIME UI',
  'Default IME',
  'Deepseek Island',
  'Deepseek Island · 文件托盘',
  'Deepseek Island · 时间规划备忘录',
]);

function parseHwndFromSourceId(sourceId) {
  const match = String(sourceId || '').match(/^window:(\d+):/);
  return match ? match[1] : '';
}

function buildShortName(title) {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '窗口';
  const parts = clean.split(/\s+[-—|]\s+/).filter(Boolean);
  const candidate = parts.length > 1 ? parts[parts.length - 1] : clean;
  if (candidate.length <= 14) return candidate;
  const first = parts[0] || clean;
  if (first.length <= 14) return first;
  return `${clean.slice(0, 12)}…`;
}

/** 落盘后的 PowerShell 脚本路径（首次枚举时写入，之后复用）。 */
let winFilterScriptPath = null;

/**
 * 生成枚举脚本文件。
 *
 * 不能把带 here-string 的脚本用 `-Command` 传给 powershell.exe：
 * here-string 会被命令行解析破坏（实测报 "Unrecognized token in source text"）。
 * 写进 .ps1 再用 `-File` 执行是唯一可靠的方式。
 *
 * @returns {string}
 */
function ensureWinFilterScript() {
  if (winFilterScriptPath && fs.existsSync(winFilterScriptPath)) return winFilterScriptPath;
  const dir = path.join(os.tmpdir(), 'dsh-island');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'list-visible-windows.ps1');
  // Windows PowerShell 的 stdout 代码页可能与 Node 不一致。标题先转成 UTF-8 Base64，
  // 管道只传 ASCII，标题内的分隔符和换行也不会切断记录。
  const csharp = [
    'Add-Type @"',
    'using System;',
    'using System.Text;',
    'using System.Collections.Generic;',
    'using System.Runtime.InteropServices;',
    'public class IslandWin {',
    '  public delegate bool EnumProc(IntPtr h, IntPtr l);',
    '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);',
    '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);',
    '  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);',
    '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr h);',
    '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);',
    '  public static List<string> List() {',
    '    var outp = new List<string>();',
    '    EnumWindows((h, l) => {',
    '      if (GetWindowTextLength(h) <= 0) return true;',
    '      if (!IsWindowVisible(h)) return true;',
    '      long ex = GetWindowLong(h, -20);',
    '      if ((ex & 0x80L) != 0) return true;',
    '      if (GetWindow(h, 4) != IntPtr.Zero) return true;',
    '      var sb = new StringBuilder(512);',
    '      GetWindowText(h, sb, sb.Capacity);',
    '      string mini = IsIconic(h) ? "1" : "0";',
    '      var title = Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString()));',
    '      outp.Add(h.ToInt64().ToString() + "|" + mini + "|" + title);',
    '      return true;',
    '    }, IntPtr.Zero);',
    '    return outp;',
    '  }',
    '}',
    '"@',
    '[IslandWin]::List()',
  ].join('\r\n');
  fs.writeFileSync(file, `$ErrorActionPreference = 'Stop'\r\n${csharp}\r\n`, 'utf8');
  winFilterScriptPath = file;
  return file;
}

/**
 * 用 Win32 API 列出「当前真实存在的顶层窗口」，含最小化状态。
 *
 * 返回 `Map<hwnd, { title, minimized }>`；`null` 表示探测失败
 * （调用方退回原版纯 capturer 逻辑，宁可多列也不要因为探测出错把窗口全滤掉）。
 *
 * 注意与「可见」的区别：这里**保留最小化窗口**（`minimized: true`），
 * 只在列表里打标——它们是真实存在的窗口，接管里的 `desktop_restore` 能把它们拉回来。
 * 滤掉的是：无标题、不可见（已销毁/隐藏）、工具窗口、owned 子窗。
 *
 * @returns {Promise<Map<string, { title: string, minimized: boolean }> | null>}
 */
async function visibleWindows() {
  try {
    const script = ensureWinFilterScript();
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { encoding: 'utf8', timeout: 8000, windowsHide: true },
    );
    const map = new Map();
    for (const line of stdout.split(/\r?\n/)) {
      const p1 = line.indexOf('|');
      if (p1 <= 0) continue;
      const p2 = line.indexOf('|', p1 + 1);
      if (p2 < 0) continue;
      const hwnd = line.slice(0, p1).trim();
      const mini = line.slice(p1 + 1, p2).trim();
      if (!/^\d+$/.test(hwnd)) continue;
      const title = Buffer.from(line.slice(p2 + 1), 'base64').toString('utf8').replace(/\s+/g, ' ').trim();
      if (title) map.set(hwnd, { title, minimized: mini === '1' });
    }
    return map;
  } catch {
    return null;
  }
}

// 原版 Electron 批量抓图会等不可捕获窗口。先用参考接管模块同款的 PrintWindow 读取可用窗口。
async function captureQuickThumbnails(visible, maxCount) {
  const handles = [...visible].filter(([, meta]) =>
    !meta.minimized && !IGNORED_TITLES.has(meta.title) && !/^Deepseek Island/i.test(meta.title)
  ).slice(0, maxCount).map(([hwnd]) => hwnd);
  if (!handles.length) return new Map();

  // PrintWindow 会等待目标窗口。限定子进程时间，超时仍保留此前写出的图片。
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', thumbnailScript, '-Handles', handles.join(',')],
    { encoding: 'utf8', timeout: 1200, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
  ).catch((error) => ({ stdout: error.stdout || '' }));
  const thumbnails = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const [hwnd, image] = line.split('|');
    if (handles.includes(hwnd) && image && /^[A-Za-z0-9+/]+={0,2}$/.test(image)) {
      thumbnails.set(hwnd, 'data:image/jpeg;base64,' + image);
    }
  }
  return thumbnails;
}

/**
 * 枚举当前桌面可见窗口并采集 320×184 Q72 缩略图与应用图标。
 *
 * @param {{ maxCount?: number, previews?: boolean | 'quick' }} [opts]
 * @returns {Promise<Array<{ id: string, hwnd: string, title: string, shortName: string, thumbnailDataUrl: string, iconDataUrl: string, minimized: boolean }>>}
 */
export async function listDesktopWindows({ maxCount = 12, previews = true } = {}) {
  const [visible, sources] = await Promise.all([
    visibleWindows(),
    previews === true ? desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 320, height: 184 },
      fetchWindowIcons: true,
    }) : [],
  ]);
  // 原版等缩略图后返回。选择器先显示真实窗口清单，缩略图随后补上。
  if (previews === false && !visible) throw new Error('窗口枚举失败');
  const quickThumbs = previews === 'quick' && visible
    ? await captureQuickThumbnails(visible, maxCount) : new Map();

  const result = [];
  const seenIds = new Set();

  for (const src of sources) {
    const hwnd = parseHwndFromSourceId(src.id);
    const id = hwnd ? `w-${hwnd}` : src.id;

    // 白名单过滤：不是当前真实存在的窗口就不列（原版会混进已销毁的残留）
    if (visible && hwnd && !visible.has(hwnd)) continue;

    const meta = hwnd ? visible?.get(hwnd) : undefined;
    const title = String(src?.name || '').trim() || meta?.title || '';
    if (!title || IGNORED_TITLES.has(title) || /^Deepseek Island/i.test(title)) continue;

    const hasThumb = Boolean(src.thumbnail) && !src.thumbnail.isEmpty();
    const size = hasThumb ? src.thumbnail.getSize() : null;
    const thumbOk = Boolean(size) && size.width >= 24 && size.height >= 24;

    // 有白名单时，「开着但没缩略图」的窗口照样保留（缩略图留空）；
    // 没有白名单（探测失败）时退回原版行为：没缩略图就丢掉。
    if (!thumbOk && !visible) continue;

    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const jpegBuf = thumbOk ? src.thumbnail.toJPEG(72) : null;
    const thumbnailDataUrl =
      jpegBuf?.length ? `data:image/jpeg;base64,${jpegBuf.toString('base64')}` : '';
    const iconDataUrl =
      src.appIcon && !src.appIcon.isEmpty() ? src.appIcon.toDataURL() : '';

    result.push({
      id,
      hwnd,
      title,
      shortName: buildShortName(title),
      thumbnailDataUrl,
      iconDataUrl,
      // 最小化标记：窗口真实存在但不在桌面上，选中时前端可以提示/自动 restore
      minimized: Boolean(meta?.minimized),
    });
  }

  // 白名单里有、但 capturer 完全没返回的窗口（UWP / 硬件保护窗口 / 最小化窗口常见），
  // 补成无缩略图条目，保证「开着的窗口能读到」。标题与最小化状态从白名单里取。
  if (visible) {
    for (const [hwnd, meta] of visible) {
      const id = `w-${hwnd}`;
      if (seenIds.has(id)) continue;
      if (IGNORED_TITLES.has(meta.title) || /^Deepseek Island/i.test(meta.title)) continue;
      seenIds.add(id);
      result.push({
        id,
        hwnd,
        title: meta.title,
        shortName: buildShortName(meta.title),
        thumbnailDataUrl: quickThumbs.get(hwnd) || '',
        iconDataUrl: '',
        minimized: Boolean(meta.minimized),
      });
    }
  }

  // 先合并再限量，避免无预览或最小化窗口挤掉可预览窗口。
  result.sort((a, b) =>
    Number(a.minimized) - Number(b.minimized) ||
    Number(Boolean(b.thumbnailDataUrl)) - Number(Boolean(a.thumbnailDataUrl))
  );
  return result.slice(0, maxCount);
}
