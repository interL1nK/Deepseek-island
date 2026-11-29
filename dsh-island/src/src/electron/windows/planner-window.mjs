/**
 * 时间规划备忘录独立视窗管理器。
 * 基于通用 `createSubPanelManager` 封装，自动继承灵动岛紧邻停靠、充裕阴影画布、
 * 分裂展开/回吸联动、常态化桌面置顶及透明空域点击穿透能力。
 */
import { createSubPanelManager } from './subpanel-window.mjs';

const CARD_WIDTH = 466;
const MAX_CARD_HEIGHT = 656;

export function createPlannerWindowManager({
  getPlannerState,
  getAnchorScreenRect,
  onBoundsMoved,
  onVisibilityChange,
}) {
  return createSubPanelManager({
    id: 'planner',
    htmlFile: 'planner/planner.html',
    preloadFile: 'planner.cjs',
    cardWidth: CARD_WIDTH,
    maxCardHeight: MAX_CARD_HEIGHT,
    padX: 36,
    padTop: 14,
    padBottom: 32,
    dockGap: 10,
    stateChannel: 'planner:state',
    getAnchorScreenRect,
    getPanelState: getPlannerState,
    isPinnedToDesktop: () => Boolean(getPlannerState()?.alwaysShowWindow),
    onBoundsMoved,
    onVisibilityChange,
  });
}
