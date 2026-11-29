/**
 * @layer 进程托管看门狗（平台无关）
 * @porting 负责使用独立 `--user-data-dir` 拉起并监控 Electron UI Helper，提供异常崩溃最多 3 次退避重启与无退避极速 `restart()`；
 *          移植时务必保留 `delete env.ELECTRON_RUN_AS_NODE` 与非零 `quit` 联动策略。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HELPER_USER_DATA, WORKSPACE_ROOT } from '../shared/constants.mjs';

const MAX_HELPER_RESTARTS = 3;
const STABLE_RUN_MS = 30_000;

function resolveElectronBinary() {
  const exePath = path.join(WORKSPACE_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  return fs.existsSync(exePath) ? exePath : null;
}

/**
 * 创建 Electron UI Helper 看门狗。
 * 使用独立的 `--user-data-dir` 启动 Electron，并在异常崩溃时执行最多 3 次退避重启；
 * 若用户从托盘主动退出（code === 0），则联动关闭宿主进程。
 */
export function createHelperWatchdog({ getControlEndpoint, isShuttingDown, onCleanHelperExit }) {
  let helperProc = null;
  let startedAt = 0;
  let restartCount = 0;
  let restarting = false;

  function launch() {
    if (isShuttingDown()) return;
    const electronBin = resolveElectronBinary();
    if (!electronBin) {
      console.error('[Deepseek Island Host] Electron binary not found.');
      return;
    }

    const { port, token } = getControlEndpoint();
    fs.mkdirSync(HELPER_USER_DATA, { recursive: true });

    const env = {
      ...process.env,
      DSH_ISLAND_CONTROL_PORT: String(port),
      DSH_ISLAND_CONTROL_TOKEN: token,
      DSH_ISLAND_USER_DATA: HELPER_USER_DATA,
    };
    // 防止从 Electron/IDE 子进程继承 ELECTRON_RUN_AS_NODE 导致无法以 GUI 模式启动
    delete env.ELECTRON_RUN_AS_NODE;

    startedAt = Date.now();
    helperProc = spawn(
      electronBin,
      [`--user-data-dir=${HELPER_USER_DATA}`, WORKSPACE_ROOT],
      {
        cwd: WORKSPACE_ROOT,
        stdio: 'ignore',
        windowsHide: false,
        env,
      }
    );

    helperProc.on('exit', (code) => {
      helperProc = null;
      if (isShuttingDown()) return;

      if (restarting) {
        restarting = false;
        setTimeout(launch, 120);
        return;
      }

      if (code === 0) {
        onCleanHelperExit();
        return;
      }

      if (Date.now() - startedAt >= STABLE_RUN_MS) {
        restartCount = 0;
      }

      if (restartCount < MAX_HELPER_RESTARTS) {
        restartCount += 1;
        const delay = restartCount * 800;
        console.error(
          `[Deepseek Island Host] Helper exited unexpectedly (code=${code}), restarting (${restartCount}/${MAX_HELPER_RESTARTS}) in ${delay}ms...`
        );
        setTimeout(launch, delay);
      } else {
        console.error('[Deepseek Island Host] Helper crashed too many times; giving up restarts.');
      }
    });
  }

  function restart() {
    if (isShuttingDown()) return;
    restartCount = 0;
    if (helperProc && !helperProc.killed) {
      restarting = true;
      try {
        helperProc.kill();
      } catch {
        restarting = false;
        setTimeout(launch, 120);
      }
      return;
    }
    restarting = false;
    launch();
  }

  function forceKillIfAlive() {
    if (helperProc && !helperProc.killed) {
      try {
        helperProc.kill();
      } catch {}
    }
  }

  return {
    launch,
    restart,
    hasActiveProcess: () => Boolean(helperProc && !helperProc.killed),
    forceKillIfAlive,
  };
}
