/**
 * @layer 插件入口（Host 半）
 * @porting 原工程是「Electron 应用 + Node sidecar 宿主」的结构。接进 DSH 后，
 *          sidecar 那一半（常驻宿主）由本插件顶替：它把 vendored 的 `src/`
 *          接到 DSH 服务上，并负责拉起 Electron Helper。
 *
 * 接缝以下全部是原版未改动的代码：`src/electron/**`、每条 CSS 规则、
 * `src/shared/constants.mjs` 里的每个常量（仅根路径与品牌词按移植要求替换）。
 */
import { IslandHost } from './host/island-host.mjs'
import { registerIslandTools } from './host/island-tools.mjs'

/** 行名，必须与 `cordis.patch.yml` 里的 `name` 一致。 */
export const name = 'dsh-island'

/**
 * 依赖的 DSH 服务。
 * `tools` 用于注册灵动岛控制工具（对应原工程的 MCP 工具）。
 */
export const inject = ['sessionController', 'sessions', 'tools']

/**
 * 插件挂载点。DSH 加载本插件时调用一次。
 *
 * @param {object} ctx - Cordis 上下文
 * @param {object} [config]
 * @param {boolean} [config.autoStart] - 是否自动拉起 Helper，默认开启
 * @param {string} [config.electronPath] - 手动指定 Electron 可执行文件
 * @param {string} [config.agentPreset] - 会话使用的 agent 预设，默认 `island`
 */
export function apply(ctx, config = {}) {
  const host = new IslandHost(ctx, config)
  // 交给 DSH 的生命周期管理：插件卸载时自动停掉 Host 与 Helper。
  ctx.effect(() => {
    host.start().catch((error) => {
      console.error(`dsh-island: 启动失败: ${error?.message ?? error}`)
    })
    return () => host.stop()
  })
  // 注册「控制灵动岛」的四个工具（原工程通过 MCP 暴露，这里改走 DSH 原生工具）
  try {
    registerIslandTools(ctx, host)
  } catch (error) {
    console.error(`dsh-island: 注册工具失败: ${error?.message ?? error}`)
  }
  // 注意：接管工具族（desktop_*）**不在这里注册**。
  // 它们必须挂在接管车道的 agent 作用域上（见 host.armTakeoverTools），
  // 否则主对话也会出现 desktop_*，等于让普通对话能直接操作桌面。
  // 暴露给其它插件（如 MCP 工具）按需取用
  if (typeof ctx.provide === 'function') ctx.provide('dshIsland', host)
}
