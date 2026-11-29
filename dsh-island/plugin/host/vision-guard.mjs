/**
 * 识屏能力探测。
 *
 * 灵动岛不内置任何视觉能力：识屏依赖外部插件 `dsh-vision-router` 提供的
 * `vision_describe` 工具。这里只回答一个问题——现在能不能识屏。
 *
 * 能就调用，不能就让用户去装。不做细分诊断，那是用户自己的事。
 */

/** 识屏所依赖的工具名。 */
export const VISION_TOOL = 'vision_describe';

/** 其它可替代的识图工具，按优先级排列。 */
export const VISION_TOOL_ALIASES = ['vision_describe', 'vision_ocr', 'vision_bootstrap'];

/**
 * 从任意「工具集合」里抽出工具名。
 * 兼容 `[{name}]`、`[string]`、`{ [name]: def }`、`Map`。
 * @param {any} collection
 * @returns {string[]}
 */
function extractNames(collection) {
  if (!collection) return [];
  const names = [];
  const push = (entry) => {
    if (typeof entry === 'string') names.push(entry);
    else if (entry && typeof entry.name === 'string') names.push(entry.name);
  };
  if (Array.isArray(collection)) {
    for (const entry of collection) push(entry);
    return names;
  }
  if (collection instanceof Map) {
    for (const [key, value] of collection) {
      names.push(String(key));
      push(value);
    }
    return names;
  }
  if (typeof collection === 'object') {
    for (const [key, value] of Object.entries(collection)) {
      if (typeof value === 'function') continue;
      names.push(key);
      push(value);
    }
  }
  return names;
}

/**
 * 从 Agent 读取当前会话可用的工具名。
 * @param {any} agent
 * @returns {string[]}
 */
export function agentToolNames(agent) {
  if (!agent) return [];
  const candidates = [
    agent.tools,
    agent.toolset,
    agent.toolNames,
    agent.toolTable,
    agent.registry,
    typeof agent.toolNames === 'function' ? agent.toolNames() : undefined,
    typeof agent.listTools === 'function' ? agent.listTools() : undefined,
  ];
  const names = [];
  for (const candidate of candidates) {
    names.push(...extractNames(candidate));
  }
  return names;
}

/**
 * 从 ctx.tools 服务里读全局工具表。
 * @param {any} tools
 * @returns {string[]}
 */
export function serviceToolNames(tools) {
  if (!tools) return [];
  const names = [];
  for (const method of ['list', 'names', 'all', 'entries', 'values']) {
    if (typeof tools[method] !== 'function') continue;
    try {
      names.push(...extractNames(tools[method]()));
    } catch {
      /* 某个方法不可用就跳过 */
    }
  }
  // 有些实现把工具表直接挂在属性上。
  for (const key of ['tools', 'registry', 'map', 'table']) {
    names.push(...extractNames(tools[key]));
  }
  return names;
}

/**
 * 探测识屏能力。
 *
 * 三种探测源，任一命中即可：
 *   1) 会话 Agent 的工具表（最准确：真正的执行面）
 *   2) ctx.tools 的全局注册表
 *   3) 显式注入的额外工具名（调用方已知时）
 *
 * @param {object} options
 * @param {any} [options.agent]
 * @param {any} [options.tools]
 * @param {string[]} [options.extraTools]
 * @returns {{ ok: boolean, tool: boolean, via?: string }}
 */
export function probeVision({ agent, tools, extraTools } = {}) {
  const fromAgent = agentToolNames(agent);
  const fromService = serviceToolNames(tools);
  const all = new Set([...fromAgent, ...fromService, ...(Array.isArray(extraTools) ? extraTools : [])]);

  for (const name of VISION_TOOL_ALIASES) {
    if (all.has(name)) return { ok: true, tool: true, via: name };
  }
  return { ok: false, tool: false };
}
