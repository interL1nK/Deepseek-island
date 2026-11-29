/**
 * @layer Windows 平台原生能力桥
 * @porting 负责程序化生成 32×32 RGBA 四色星芒托盘图标（`pow(|nx|,0.62)+pow(|ny|,0.62)<=1`）、
 *          无痕全屏截图（1280px/JPEG Q72 存入 `CAPTURES_DIR/screen-*.jpg`）以及可选的 Harness 窗口置前/前台监听。
 *          若移植到非 Windows 平台或非 Harness 宿主，仅需替换窗口枚举/置前 PowerShell 命令即可。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { desktopCapturer, nativeImage, screen } from 'electron';
import { CAPTURES_DIR, DATA_DIR, MAX_CAPTURE_FILES } from '../../shared/constants.mjs';

/**
 * 程序化生成四色 Deepseek 星芒托盘图标（32×32 RGBA 像素缓冲），避免额外静态 PNG 依赖。
 */
export function createTrayIcon() {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = (x - 15.5) / 12.5;
      const ny = (y - 15.5) / 12.5;
      const star = Math.pow(Math.abs(nx), 0.62) + Math.pow(Math.abs(ny), 0.62);

      if (star <= 1.0) {
        const wTop = Math.max(0, -ny);
        const wBottom = Math.max(0, ny);
        const wLeft = Math.max(0, -nx);
        const wRight = Math.max(0, nx);
        const wCenter = Math.max(0.2, 1 - Math.hypot(nx, ny));
        const sum = wTop + wBottom + wLeft + wRight + wCenter;

        const r = (244 * wTop + 251 * wLeft + 52 * wBottom + 66 * wRight + 78 * wCenter) / sum;
        const g = (75 * wTop + 196 * wLeft + 195 * wBottom + 145 * wRight + 190 * wCenter) / sum;
        const b = (82 * wTop + 24 * wLeft + 96 * wBottom + 248 * wRight + 252 * wCenter) / sum;
        const edgeAlpha = star > 0.9 ? Math.max(0, (1 - star) / 0.1) : 1;

        buf[idx] = Math.min(255, Math.round(r));
        buf[idx + 1] = Math.min(255, Math.round(g));
        buf[idx + 2] = Math.min(255, Math.round(b));
        buf[idx + 3] = Math.round(255 * edgeAlpha);
      } else {
        buf[idx + 3] = 0;
      }
    }
  }

  return nativeImage.createFromBuffer(buf, { width: size, height: size });
}

/**
 * 清理旧截图，仅保留最近 `MAX_CAPTURE_FILES` 张，防止缓存目录膨胀。
 */
function pruneOldCaptures() {
  try {
    const entries = fs
      .readdirSync(CAPTURES_DIR)
      .filter((name) => /^screen-\d+\.(jpg|png)$/i.test(name))
      .map((name) => {
        const full = path.join(CAPTURES_DIR, name);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);

    for (const stale of entries.slice(MAX_CAPTURE_FILES)) {
      try {
        fs.unlinkSync(stale.full);
      } catch {
        // 忽略正在被读取的文件
      }
    }
  } catch {
    // 忽略目录尚不存在或瞬时错误
  }
}

/**
 * 兜底截屏方案（PowerShell .NET Graphics.CopyFromScreen），当 desktopCapturer 不可用时使用。
 */
function captureViaPowerShell(filePath) {
  return new Promise((resolve, reject) => {
    const escapedPath = filePath.replace(/'/g, "''");
    const psScript = `
      Add-Type -AssemblyName System.Windows.Forms
      Add-Type -AssemblyName System.Drawing
      $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
      $bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Jpeg)
      $g.Dispose()
      $bmp.Dispose()
    `;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
      { windowsHide: true, timeout: 6000 },
      (err) => {
        if (err) reject(err);
        else resolve();
      }
    );
  });
}

/**
 * 让一组窗口「对截屏隐身」，但保持它们在屏幕上正常可见。
 *
 * 两套手段，优先用内容保护：
 *   1) `setContentProtection(true)` —— Windows 10 2004+ 走 `WDA_EXCLUDEFROMCAPTURE`，
 *      被标记的窗口完全不出现在截图/录屏里，而屏幕上照常显示。
 *      相比把窗口设成全透明，用户看不到任何闪烁，也不依赖透明合成时序。
 *   2) 回退 `setOpacity(0)` —— 原版做法，用于系统或窗口不支持内容保护的情况。
 *
 * 只有所有窗口都成功应用内容保护时才走方案 1；只要有一个不支持就整体回退，
 * 避免出现「一半隐身一半不隐身」的截图。
 *
 * @param {Electron.BrowserWindow[]} winList
 * @returns {Promise<() => void>} 恢复函数，调用后窗口回到可被截屏的状态
 */
  async function concealFromCapture(winList) {
    const list = Array.isArray(winList) ? winList : [];
    if (list.length === 0) return () => {};

    const protectedList = [];
    for (const w of list) {
      try {
        w.setContentProtection(true);
        protectedList.push(w);
      } catch {
        /* 该窗口不支持内容保护，下面整体回退 */
      }
    }

    const releaseProtection = () => {
      for (const w of protectedList) {
        if (w.isDestroyed()) continue;
        try {
          w.setContentProtection(false);
        } catch {
          /* 窗口已销毁 */
        }
      }
    };

    if (protectedList.length === list.length) {
      // 全部走内容保护：窗口保持可见，只需等 DWM 应用新的显示亲和性
      await new Promise((r) => setTimeout(r, 40));
      return releaseProtection;
    }

    // 有窗口不支持 → 整体回退到透明度方案
    releaseProtection();
    const fadedList = [];
    for (const w of list) {
      if (w.isDestroyed()) continue;
      try {
        w.setOpacity(0);
        fadedList.push(w);
      } catch {
        /* 单个窗口失败不影响其余 */
      }
    }
    // 等 DWM 完成透明合成
    await new Promise((r) => setTimeout(r, 50));
    return () => {
      for (const w of fadedList) {
        if (w.isDestroyed()) continue;
        try {
          w.setOpacity(1);
        } catch {
          /* 窗口已销毁 */
        }
      }
    };
  }

/**
 * 无痕截取当前显示器画面（优先 Electron 原生 desktopCapturer，极低延迟）。
 *
 * 「无痕」由 `concealFromCapture()` 保证：窗口在屏幕上照常显示，
 * 但在截图中完全消失，因此截到的画面不会被灵动岛或备忘录遮挡。
 *
 * @param {import('electron').BrowserWindow | Array<import('electron').BrowserWindow | null> | null} windowsToHide
 * @returns {Promise<{ imagePath: string, previewDataUrl: string, width: number, height: number }>}
 */
export async function captureCurrentScreen(windowsToHide) {
  fs.mkdirSync(CAPTURES_DIR, { recursive: true });

  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor) || screen.getPrimaryDisplay();
  const scaleFactor = display.scaleFactor || 1;
  const rawW = Math.round(display.size.width * scaleFactor);
  const rawH = Math.round(display.size.height * scaleFactor);

  // 控制截图最大宽度为 1280px，兼顾文字清晰度与多模态模型极速识别
  const maxWidth = 1280;
  const ratio = rawW > maxWidth ? maxWidth / rawW : 1;
  const targetW = Math.max(640, Math.round(rawW * ratio));
  const targetH = Math.max(360, Math.round(rawH * ratio));

  const filePath = path.join(CAPTURES_DIR, `screen-${Date.now()}.jpg`);

  const winList = (Array.isArray(windowsToHide) ? windowsToHide : [windowsToHide]).filter(
    (w) => w && !w.isDestroyed() && w.isVisible()
  );

  // 关键：不隐藏窗口本身，只让它们从截屏里消失
  const restoreVisibility = await concealFromCapture(winList);

  let capturedImage = null;
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: targetW, height: targetH },
    });

    const matched =
      sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];

    if (matched && matched.thumbnail && !matched.thumbnail.isEmpty()) {
      capturedImage = matched.thumbnail;
      fs.writeFileSync(filePath, capturedImage.toJPEG(76));
    } else {
      await captureViaPowerShell(filePath);
      capturedImage = nativeImage.createFromPath(filePath);
    }
  } finally {
    // 无论成败都要恢复，否则窗口会长期无法被截图/录屏
    restoreVisibility();
  }

  pruneOldCaptures();

  const previewImg =
    capturedImage && !capturedImage.isEmpty()
      ? capturedImage.resize({ width: 320, quality: 'good' })
      : null;
  const size = capturedImage && !capturedImage.isEmpty() ? capturedImage.getSize() : { width: targetW, height: targetH };

  return {
    imagePath: filePath,
    previewDataUrl: previewImg ? `data:image/jpeg;base64,${previewImg.toJPEG(72).toString('base64')}` : '',
    width: size.width,
    height: size.height,
  };
}

/**
 * 通过 Win32 API (`ShowWindowAsync` + `SetForegroundWindow`) 将 Harness IDE 主窗口置顶前置。
 */
export function focusHarnessWindow() {
  return new Promise((resolve) => {
    const psScript = `
      Add-Type @"
        using System;
        using System.Runtime.InteropServices;
        public class WinFocus {
          [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
          [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
        }
"@
      $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -match 'Harness|harness' -or $_.MainWindowTitle -match 'Harness') } | Select-Object -First 1
      if ($p) {
        [WinFocus]::ShowWindowAsync($p.MainWindowHandle, 9) | Out-Null
        [WinFocus]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
        Write-Output "focused:$($p.ProcessName)"
      } else {
        Write-Output "not_found"
      }
    `;

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
      { windowsHide: true, timeout: 3000 },
      (err, stdout) => {
        if (err) resolve({ ok: false, error: err.message });
        else resolve({ ok: true, result: String(stdout).trim() });
      }
    );
  });
}

const CSC_COMPILER_PATH = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
const FG_WATCHER_EXE_PATH = path.join(DATA_DIR, 'bin', 'fg-watcher-v2.exe');

const NATIVE_FG_WATCHER_CS = `
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class NativeFgWatcher {
  private const uint WINEVENT_OUTOFCONTEXT = 0x0000;
  private const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
  private const uint EVENT_SYSTEM_MINIMIZESTART = 0x0016;
  private const uint EVENT_SYSTEM_MINIMIZEEND = 0x0017;
  private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  private const uint WM_QUIT = 0x0012;

  private delegate void WinEventDelegate(
    IntPtr hWinEventHook, uint eventType, IntPtr hwnd,
    int idObject, int idChild, uint dwEventThread, uint dwmsEventTime
  );

  [StructLayout(LayoutKind.Sequential)]
  private struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSG {
    public IntPtr hwnd;
    public uint message;
    public UIntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public POINT pt;
  }

  [DllImport("user32.dll")]
  private static extern IntPtr SetWinEventHook(
    uint eventMin, uint eventMax, IntPtr hmodWinEventProc,
    WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags
  );

  [DllImport("user32.dll")]
  private static extern bool UnhookWinEvent(IntPtr hWinEventHook);

  [DllImport("user32.dll")]
  private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

  [DllImport("user32.dll")]
  private static extern bool TranslateMessage(ref MSG lpMsg);

  [DllImport("user32.dll")]
  private static extern IntPtr DispatchMessage(ref MSG lpMsg);

  [DllImport("user32.dll")]
  private static extern bool PostThreadMessage(uint idThread, uint Msg, UIntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  private static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("kernel32.dll")]
  private static extern uint GetCurrentThreadId();

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern bool QueryFullProcessImageName(IntPtr hProcess, int dwFlags, StringBuilder lpExeName, ref int lpdwSize);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr hObject);

  // 保存在静态字段避免委托被 .NET GC 回收导致回调崩溃
  private static WinEventDelegate _hookProc;
  private static IntPtr _lastHwnd = IntPtr.Zero;
  private static bool _lastIconic = false;
  private static int _lastIsHarness = -1;

  private static string GetProcessNameForPid(uint pid) {
    if (pid == 0) return "";
    IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (hProc != IntPtr.Zero) {
      try {
        StringBuilder sb = new StringBuilder(1024);
        int len = sb.Capacity;
        if (QueryFullProcessImageName(hProc, 0, sb, ref len)) {
          return Path.GetFileNameWithoutExtension(sb.ToString());
        }
      } finally {
        CloseHandle(hProc);
      }
    }
    try {
      using (Process p = Process.GetProcessById((int)pid)) {
        return p.ProcessName ?? "";
      }
    } catch {
      return "";
    }
  }

  private static void EvaluateAndEmit() {
    IntPtr hwnd = GetForegroundWindow();
    bool iconic = (hwnd == IntPtr.Zero) || IsIconic(hwnd);
    if (hwnd == _lastHwnd && iconic == _lastIconic && _lastIsHarness != -1) {
      return;
    }
    _lastHwnd = hwnd;
    _lastIconic = iconic;

    bool isHarness = false;
    if (!iconic) {
      uint pid = 0;
      GetWindowThreadProcessId(hwnd, out pid);
      if (pid != 0) {
        string name = GetProcessNameForPid(pid);
        isHarness = !string.IsNullOrEmpty(name) &&
                string.Equals(name, "Harness", StringComparison.OrdinalIgnoreCase);
      }
    }

    int code = isHarness ? 1 : 0;
    if (code != _lastIsHarness) {
      _lastIsHarness = code;
      Console.WriteLine(code == 1 ? "1" : "0");
      Console.Out.Flush();
    }
  }

  private static void OnWinEvent(
    IntPtr hWinEventHook, uint eventType, IntPtr hwnd,
    int idObject, int idChild, uint dwEventThread, uint dwmsEventTime
  ) {
    EvaluateAndEmit();
  }

  public static void Main(string[] args) {
    uint mainThreadId = GetCurrentThreadId();
    Thread stdinGuard = new Thread(() => {
      try {
        Stream stdin = Console.OpenStandardInput();
        while (stdin.ReadByte() != -1) { }
      } catch {
      }
      try { PostThreadMessage(mainThreadId, WM_QUIT, UIntPtr.Zero, IntPtr.Zero); } catch { }
      Environment.Exit(0);
    });
    stdinGuard.IsBackground = true;
    stdinGuard.Start();

    _hookProc = new WinEventDelegate(OnWinEvent);
    IntPtr hHookFg = SetWinEventHook(
      EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND,
      IntPtr.Zero, _hookProc, 0, 0, WINEVENT_OUTOFCONTEXT
    );
    IntPtr hHookMin = SetWinEventHook(
      EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND,
      IntPtr.Zero, _hookProc, 0, 0, WINEVENT_OUTOFCONTEXT
    );

    EvaluateAndEmit();

    MSG msg;
    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) {
      TranslateMessage(ref msg);
      DispatchMessage(ref msg);
    }

    if (hHookFg != IntPtr.Zero) UnhookWinEvent(hHookFg);
    if (hHookMin != IntPtr.Zero) UnhookWinEvent(hHookMin);
  }
}
`;

function ensureNativeForegroundWatcherExe() {
  if (fs.existsSync(FG_WATCHER_EXE_PATH)) {
    return Promise.resolve(FG_WATCHER_EXE_PATH);
  }
  if (!fs.existsSync(CSC_COMPILER_PATH)) {
    return Promise.resolve(null);
  }
  const binDir = path.dirname(FG_WATCHER_EXE_PATH);
  const csPath = path.join(binDir, `fg-watcher-${process.pid}.cs`);
  try {
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(csPath, NATIVE_FG_WATCHER_CS, 'utf8');
  } catch {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    execFile(
      CSC_COMPILER_PATH,
      ['/nologo', '/optimize+', '/target:exe', `/out:${FG_WATCHER_EXE_PATH}`, csPath],
      { windowsHide: true, timeout: 15_000 },
      (err) => {
        try {
          if (fs.existsSync(csPath)) fs.unlinkSync(csPath);
        } catch {}
        if (!err && fs.existsSync(FG_WATCHER_EXE_PATH)) {
          resolve(FG_WATCHER_EXE_PATH);
        } else {
          resolve(null);
        }
      }
    );
  });
}

/**
 * 监听 Windows 前台窗口是否属于 Harness IDE (`Harness.exe`)。
 * 优先按需编译并使用原生事件驱动 `SetWinEventHook` 极轻量化守护程序（~8MB RAM / 0% 闲置 CPU），
 * 若无法编译则无缝回退至低频 PowerShell 轮询；二者均绑定 stdin EOF 自动退出防残留。
 *
 * @param {{ onState?: (isForeground: boolean) => void, pollMs?: number }} [options]
 */
export function createHarnessForegroundWatcher({ onState, pollMs = 250 } = {}) {
  const safePollMs = Math.max(120, Math.min(2000, Math.round(Number(pollMs) || 250)));
  const MAX_RESTARTS = 5;
  const STABLE_RUN_MS = 30_000;

  let child = null;
  let stopped = false;
  let isForeground = false;
  let hasInitialState = false;
  let restartCount = 0;
  let startedAt = 0;
  let restartTimer = null;
  let stdoutBuf = '';
  let fallbackEncodedCommand = null;

  function getFallbackCommand() {
    if (fallbackEncodedCommand) return fallbackEncodedCommand;
    const psScript = `
$ErrorActionPreference = 'Stop'
$cs = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class HarnessFgWatcher {
  private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr hProcess, int dwFlags, StringBuilder lpExeName, ref int lpdwSize);
  [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr hObject);

  private static string GetProcessNameForPid(uint pid) {
    if (pid == 0) return "";
    IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (hProc != IntPtr.Zero) {
      try {
        StringBuilder sb = new StringBuilder(1024);
        int len = sb.Capacity;
        if (QueryFullProcessImageName(hProc, 0, sb, ref len)) {
          return Path.GetFileNameWithoutExtension(sb.ToString());
        }
      } finally {
        CloseHandle(hProc);
      }
    }
    try { using (Process p = Process.GetProcessById((int)pid)) { return p.ProcessName ?? ""; } }
    catch { return ""; }
  }

  public static void Run(int pollMs) {
    Thread stdinGuard = new Thread(() => {
      try { Stream stdin = Console.OpenStandardInput(); while (stdin.ReadByte() != -1) { } } catch { }
      Environment.Exit(0);
    });
    stdinGuard.IsBackground = true;
    stdinGuard.Start();

    IntPtr lastHwnd = IntPtr.Zero;
    bool lastIconic = false;
    int lastIsHarness = -1;

    while (true) {
      IntPtr hwnd = GetForegroundWindow();
      bool iconic = (hwnd == IntPtr.Zero) || IsIconic(hwnd);
      if (hwnd != lastHwnd || iconic != lastIconic || lastIsHarness == -1) {
        lastHwnd = hwnd;
        lastIconic = iconic;
        bool isHarness = false;
        if (!iconic) {
          uint pid = 0;
          GetWindowThreadProcessId(hwnd, out pid);
          if (pid != 0) {
            string name = GetProcessNameForPid(pid);
            isHarness = !string.IsNullOrEmpty(name) && string.Equals(name, "Harness", StringComparison.OrdinalIgnoreCase);
          }
        }
        int code = isHarness ? 1 : 0;
        if (code != lastIsHarness) {
          lastIsHarness = code;
          Console.WriteLine(code == 1 ? "1" : "0");
          Console.Out.Flush();
        }
      }
      Thread.Sleep(pollMs);
    }
  }
}
'@
Add-Type -TypeDefinition $cs -Language CSharp
[HarnessFgWatcher]::Run(${safePollMs})
`;
    fallbackEncodedCommand = Buffer.from(psScript, 'utf16le').toString('base64');
    return fallbackEncodedCommand;
  }

  let nativeDisabled = false;
  let spawning = false;

  function emitState(next) {
    const normalized = Boolean(next);
    if (!hasInitialState || normalized !== isForeground) {
      hasInitialState = true;
      isForeground = normalized;
      onState?.(normalized);
    }
  }

  function handleStdoutChunk(chunk) {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (line === '1') emitState(true);
      else if (line === '0') emitState(false);
    }
  }

  async function spawnWatcher() {
    if (stopped || child || spawning) return;
    spawning = true;
    try {
      const nativeExe = nativeDisabled ? null : await ensureNativeForegroundWatcherExe();
      if (stopped || child) return;

      stdoutBuf = '';
      startedAt = Date.now();
      const useNative = Boolean(nativeExe);
      const cmd = useNative ? nativeExe : 'powershell.exe';
      const args = useNative
        ? []
        : ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', getFallbackCommand()];

      const proc = spawn(cmd, args, {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
      child = proc;

      proc.stdin?.on('error', () => {});
      proc.stdout?.on('data', handleStdoutChunk);

      proc.on('error', () => {
        if (child === proc) child = null;
        if (useNative) nativeDisabled = true;
      });

      proc.on('exit', () => {
        if (child === proc) child = null;
        if (stopped) return;

        if (useNative && Date.now() - startedAt < 2500) {
          nativeDisabled = true;
        }

        if (isForeground) {
          emitState(false);
        }

        if (Date.now() - startedAt >= STABLE_RUN_MS) {
          restartCount = 0;
        }

        if (restartCount < MAX_RESTARTS) {
          restartCount += 1;
          const delay = useNative && nativeDisabled ? 200 : restartCount * 1000;
          restartTimer = setTimeout(() => {
            restartTimer = null;
            spawnWatcher().catch(() => {});
          }, delay);
        }
      });
    } finally {
      spawning = false;
    }
  }

  function start() {
    if (stopped) return;
    spawnWatcher().catch(() => {});
  }

  function stop() {
    stopped = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (child) {
      const proc = child;
      child = null;
      try {
        proc.stdin?.end();
      } catch {}
      try {
        if (!proc.killed) proc.kill();
      } catch {}
    }
  }

  return {
    start,
    stop,
    isForeground: () => isForeground,
    hasInitialState: () => hasInitialState,
  };
}
