/**
 * 移植适配层：用 Harness 会话替换原插件的 Harness `agentapi` 运行时。
 *
 * 原实现（`src/host/agentapi-core.mjs` + `session-hub.mjs`）通过
 *   execFile(agentapi ...) -> 轮询 transcript_full.jsonl -> 解析 step
 * 产出一轮回答；本文件保持同样的产品行为与同样的 `agent_event` 事件形状，
 * 只把「大脑」换成 Harness 会话：
 *   sessionController.prompt(...) -> sessions.get(id).snapshotEvents()
 *
 * 双车道语义保留：
 *   - 持久统一主车道（isolated: false）：chat / 识屏 / 文件分析 / 时间规划
 *   - 隔离临时车道（isolated: true）：Task 模式与电脑接管，绝不写进 session.json
 */
import { randomUUID } from 'node:crypto';

/** 轮询周期，与原 `POLL_MS` 一致 */
const POLL_MS = 90;
/** 单轮超时，与原 `TURN_TIMEOUT_MS` 一致 */
const TURN_TIMEOUT_MS = 180_000;

/**
 * @typedef {object} TurnRequest
 * @property {string} id - 前端请求 id
 * @property {string} kind - 'chat' | 'screen_analyze' | 'takeover' | 'files_analyze'
 * @property {string} prompt - 已拼好的完整提示词
 * @property {string} model - UI 模型标识
 * @property {string} mode - 'chat' | 'task'
 * @property {boolean} isolated - 是否走隔离临时车道
 */

export class HarnessRuntime {
  /**
   * @param {object} options
   * @param {object} options.ctx - 带 sessionController / sessions 的 Host 上下文
   * @param {string} options.agentPreset - 会话预设 id
   * @param {(event: object) => void} options.emit - 发射 `agent_event`
   * @param {(message: string) => void} [options.log]
   * @param {(sessionId: string) => void} [options.onSession]
   */
  constructor({ ctx, agentPreset, emit, log, onSession, beforeTurnDone, displayFilter, afterTurnComplete, promptTransform }) {
    this.ctx = ctx;
    this.agentPreset = agentPreset;
    this.emit = emit;
    this.log = log ?? (() => {});
    this.onSession = onSession;
    /** 在 turn_done 之前调用，给识屏这类需要后处理输出的轮次留一个钩子。 */
    this.beforeTurnDone = beforeTurnDone;
    /**
     * 流式净化钩子，对应原 `agent-bridge` 的 `stripStreamingPlannerPatch`：
     * 对话里内嵌的 ```planner-patch 块在未闭合前不该闪到气泡里。
     * @type {((text: string) => string) | undefined}
     */
    this.displayFilter = displayFilter;
    /**
     * 轮末改写钩子，对应原 `extractPlannerPatchFromChat`：
     * 抽出对话里的 planner-patch 并入库，返回要展示给用户的文本。
     * @type {((turn: object) => string | undefined) | undefined}
     */
    this.afterTurnComplete = afterTurnComplete;
    /**
     * 提示词适配钩子：所有车道发出的提示词都先过这里。
     *
     * 用来抹平原工程与 DSH 的运行时差异（例如原版的 `read_file` 工具在
     * DSH 里叫 `read`）。放在唯一入口，避免每条提示词各改一遍还漏掉。
     * @type {((prompt: string) => string) | undefined}
     */
    this.promptTransform = promptTransform;

    /** 持久统一主车道 */
    this.unified = { sessionId: undefined, creating: undefined };
    /** 隔离临时车道（内存态，绝不落盘） */
    this.task = { sessionId: undefined };

    this.watermark = 0;
    this.queue = [];
    this.turn = undefined;
    this.timer = undefined;
  }

  /** 运行时是否就绪（对应原 `agentApiReady`）。 */
  healthCheck() {
    return typeof this.ctx.sessionController?.prompt === 'function';
  }

  /**
   * 确保指定车道已有会话。
   * @param {boolean} isolated
   * @param {string | undefined} savedSessionId - 主车道上次的会话
   * @returns {Promise<string>}
   */
  async ensureSession(isolated, savedSessionId) {
    const lane = isolated ? this.task : this.unified;
    if (lane.sessionId) return lane.sessionId;
    const creating = this.createSession(isolated, savedSessionId);
    if (isolated) {
      lane.creating = creating;
    } else {
      this.unified.creating = creating;
    }
    try {
      return await creating;
    } finally {
      if (isolated) lane.creating = undefined;
      else this.unified.creating = undefined;
    }
  }

  /**
   * @param {boolean} isolated
   * @param {string | undefined} savedSessionId
   * @returns {Promise<string>}
   */
  async createSession(isolated, savedSessionId) {
    if (!isolated && savedSessionId) {
      const adopted = await this.adopt(savedSessionId, false);
      if (adopted) return adopted;
    }
    let created;
    try {
      created = await this.ctx.sessionController.create({ agentPreset: this.agentPreset });
    } catch (error) {
      this.log(`preset "${this.agentPreset}" 不可用（${error?.message ?? error}），回退默认预设`);
      created = await this.ctx.sessionController.create({});
    }
    return this.bind(created.sessionId, isolated);
  }

  /**
   * 尝试接管一个已存在的 Harness 会话。
   * @param {string} sessionId
   * @param {boolean} isolated
   * @returns {Promise<string | undefined>}
   */
  async adopt(sessionId, isolated) {
    try {
      const resolved = await this.ctx.sessionController.resolveAgent(sessionId);
      if (!resolved || 'error' in resolved) return undefined;
      return this.bind(sessionId, isolated);
    } catch {
      return undefined;
    }
  }

  /**
   * @param {string} sessionId
   * @param {boolean} isolated
   */
  bind(sessionId, isolated) {
    if (isolated) {
      this.task.sessionId = sessionId;
      return sessionId;
    }
    this.unified.sessionId = sessionId;
    this.onSession?.(sessionId);
    return sessionId;
  }

  /** 当前车道的会话 id。 */
  activeSessionId() {
    return this.turn?.isolated ? this.task.sessionId : this.unified.sessionId;
  }

  /**
   * 取一个会话对应的 agent 对象。
   *
   * 接管工具必须注册到 `agent.ctx` 而不是插件根 ctx，否则主对话里也会出现
   * `desktop_*`。调用方用它拿 `agent.ctx` 做作用域注册。
   *
   * @param {string} sessionId
   * @returns {Promise<any | undefined>} 拿不到时返回 undefined（调用方应降级处理）
   */
  async getAgent(sessionId) {
    if (!sessionId) return undefined;
    try {
      const resolved = await this.ctx.sessionController.resolveAgent(sessionId);
      if (!resolved || 'error' in resolved) return undefined;
      // resolveAgent 的返回形状在不同版本略有差异，兼容几种常见字段
      return resolved.agent ?? resolved;
    } catch {
      return undefined;
    }
  }

  /** 把水位推到当前日志末尾，避免重放历史。 */
  syncWatermark(sessionId) {
    const session = sessionId ? this.ctx.sessions.get(sessionId) : undefined;
    if (!session) return;
    for (const event of session.snapshotEvents()) {
      const seq = Number(event.seq) || 0;
      if (seq > this.watermark) this.watermark = seq;
    }
  }

  /**
   * 提交一轮。busy 时排队（对应原 FIR/串行 FIFO 队列）。
   * @param {TurnRequest} request
   * @returns {Promise<{ queued: boolean }>}
   */
  async submit(request) {
    if (this.turn && !this.turn.done) {
      this.queue.push(request);
      this.emit({ type: 'thought', id: request.id, text: '排队中…' });
      return { queued: true };
    }
    await this.runTurn(request);
    return { queued: false };
  }

  /** @param {TurnRequest} request */
  async runTurn(request) {
    const t0 = Date.now();
    const mark = (label) => {
      try {
        this.log(`[turn] ${request.id} ${label} t+${Date.now() - t0}ms`);
      } catch {
        /* 诊断失败不影响主流程 */
      }
    };
    mark('start');
    this.startPolling();
    const sessionId = await this.ensureSession(request.isolated, request.isolated ? undefined : this.unified.sessionId);
    mark(`session=${sessionId}`);
    this.syncWatermark(sessionId);
    this.beginTurn(request, sessionId);
    try {
      // 识屏就是「发一条带图的消息」：文本在前，图片块在后。
      // 带图的那一轮由外部视觉插件接管，DeepSeek 仍是会话模型。
      // 提示词先过适配钩子（工具名、路径写法等环境差异集中在这里处理）。
      const promptText = this.promptTransform ? this.promptTransform(request.prompt) : request.prompt;
      const content = [{ type: 'text', text: promptText }];
      if (Array.isArray(request.images)) {
        for (const ref of request.images) content.push({ type: 'image', attachment: ref });
      }
      await this.ctx.sessionController.prompt(
        {
          requestId: randomUUID(),
          sessionId,
          mode: 'queue',
          content,
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
        new AbortController().signal
      );
      mark('prompt accepted');
      this.drain();
      mark('drained');
    } catch (error) {
      const message = error?.message ?? String(error);
      this.log(`prompt failed: ${message}`);
      this.emit({ type: 'error', id: request.id, message });
      this.finishTurn(undefined, true);
    }
  }

  /**
   * @param {TurnRequest} request
   * @param {string} sessionId
   */
  beginTurn(request, sessionId) {
    this.turn = {
      id: request.id,
      kind: request.kind,
      model: request.model,
      mode: request.mode,
      isolated: request.isolated,
      sessionId,
      /** 本轮可供校验的证据文字（如用户原话），供轮末钩子使用。 */
      evidence: Array.isArray(request.evidence) ? request.evidence : undefined,
      text: '',
      thought: '',
      lastTool: '',
      done: false,
      deadline: Date.now() + TURN_TIMEOUT_MS,
    };
    this.emit({
      type: 'turn_start',
      id: request.id,
      kind: request.kind,
      modelId: request.model,
      sdkModel: request.model,
      mode: request.mode,
    });
    this.emit({
      type: 'session_bound',
      id: request.id,
      kind: request.kind,
      conversationId: sessionId,
      modelId: request.model,
      sdkModel: request.model,
      mode: request.mode,
    });
  }

  /** @param {number | undefined} usage */
  finishTurn(usage, failed = false) {
    const turn = this.turn;
    this.turn = undefined;
    if (!turn) return;
    if (!failed) {
      // 轮末改写：对话里若内嵌 planner-patch，这里抽出补丁并入库，
      // 返回值替换最终显示文本（对应原 `extractPlannerPatchFromChat`）。
      try {
        const replaced = this.afterTurnComplete?.(turn);
        if (typeof replaced === 'string') turn.text = replaced;
      } catch (error) {
        this.log(`afterTurnComplete failed: ${error?.message ?? error}`);
      }
      // 识别屏这类轮次：先让 Host 把输出二次加工成结构化事件，
      // 再发 turn_done，顺序与原版一致。
      try {
        this.beforeTurnDone?.(turn);
      } catch (error) {
        this.log(`beforeTurnDone failed: ${error?.message ?? error}`);
      }
      this.emit({
        type: 'turn_done',
        id: turn.id,
        text: turn.text,
        model: turn.model,
        modelId: turn.model,
        mode: turn.mode,
        conversationId: turn.sessionId,
        ...(usage === undefined ? {} : { usage }),
      });
    }
    this.next();
  }

  /** 取队列里的下一轮。 */
  next() {
    const next = this.queue.shift();
    if (!next) {
      this.stopPolling();
      return;
    }
    void this.runTurn(next);
  }

  /** 取消当前轮（对应原 `cancel`）。 */
  async cancel() {
    const turn = this.turn;
    if (!turn) return;
    try {
      await this.ctx.sessionController.cancel({ sessionId: turn.sessionId });
    } catch (error) {
      this.log(`cancel failed: ${error?.message ?? error}`);
    }
    this.emit({ type: 'turn_cancelled', id: turn.id });
    this.turn = undefined;
    this.next();
  }

  /**
   * 重置会话。对应原 `resetSession()`：
   * 只清空隔离临时车道与排队，保留统一主车道。
   * @param {{ all?: boolean }} [options]
   */
  reset(options = {}) {
    this.queue = [];
    this.task.sessionId = undefined;
    if (options.all) {
      this.turn = undefined;
      this.unified.sessionId = undefined;
    }
  }

  startPolling() {
    if (this.timer) return;
    this.timer = setInterval(() => this.drain(), POLL_MS);
  }

  stopPolling() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** 读取新事件并翻译。 */
  drain() {
    const turn = this.turn;
    if (!turn) return;
    const session = this.ctx.sessions.get(turn.sessionId);
    if (!session) return;
    let events;
    try {
      events = session.snapshotEvents();
    } catch (error) {
      this.log(`session read failed: ${error?.message ?? error}`);
      return;
    }
    for (const event of events) {
      const seq = Number(event.seq) || 0;
      if (seq <= this.watermark) continue;
      this.watermark = seq;
      try {
        this.consume(event.type, event.data);
      } catch (error) {
        this.log(`event ${event.type} failed: ${error?.message ?? error}`);
      }
    }
    if (this.turn && Date.now() > this.turn.deadline) {
      this.emit({ type: 'error', id: this.turn.id, message: '等待超时，本轮已放弃' });
      this.finishTurn(undefined, true);
    }
  }

  /**
   * @param {string} type
   * @param {any} data
   */
  consume(type, data) {
    const turn = this.turn;
    if (!turn) return;

    if (type === 'assistant/chunk') {
      const chunk = data?.chunk;
      if (!chunk) return;
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        turn.text += chunk.text;
        // 流式阶段先滤掉未闭合的 planner-patch 草稿，避免原始 JSON 闪进气泡。
        const display = this.displayFilter ? this.displayFilter(turn.text) : turn.text;
        if (display) this.emit({ type: 'content_update', id: turn.id, text: display, model: turn.model });
        return;
      }
      if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
        turn.thought += chunk.text;
        this.emit({ type: 'thought', id: turn.id, text: turn.thought });
        return;
      }
      if (chunk.type === 'tool-call-delta' && typeof chunk.name === 'string' && chunk.name) {
        this.emitTool(turn, chunk.name);
      }
      return;
    }

    if (type === 'assistant/message') {
      const parts = data?.message?.content;
      const text = Array.isArray(parts)
        ? parts
            .filter((part) => part?.type === 'text' && typeof part.text === 'string')
            .map((part) => part.text)
            .join('')
        : typeof parts === 'string'
          ? parts
          : '';
      if (text.trim()) {
        turn.text = text;
        this.emit({ type: 'content_update', id: turn.id, text: turn.text, model: turn.model });
      }
      return;
    }

    if (type === 'tool/call') {
      const name = data?.name ?? data?.tool?.name ?? data?.call?.name;
      if (typeof name === 'string' && name) this.emitTool(turn, name);
      return;
    }

    if (type === 'turn/end') {
      const usage = data?.usage;
      this.finishTurn(typeof usage === 'object' && usage !== null ? usage : undefined);
      return;
    }

    if (type === 'turn/error') {
      this.emit({ type: 'error', id: turn.id, message: String(data?.message ?? '模型调用失败') });
      this.finishTurn(undefined, true);
    }
  }

  /**
   * @param {{ id: string, lastTool: string }} turn
   * @param {string} name
   */
  emitTool(turn, name) {
    if (turn.lastTool === name) return;
    turn.lastTool = name;
    this.emit({ type: 'tool_call', id: turn.id, name, label: labelForTool(name) });
  }
}

/** 工具名 -> 中文标签，保持原插件的状态条观感。 */
export function labelForTool(name) {
  const labels = {
    pwsh: '执行命令',
    bash: '执行命令',
    read: '读取文件',
    write: '写入文件',
    edit: '修改文件',
    glob: '查找文件',
    grep: '搜索内容',
    web_search: '联网搜索',
    web_fetch: '抓取网页',
    ask_user_question: '向你确认',
    todo_write: '整理计划',
    screenshot: '截取屏幕',
    click: '点击屏幕',
    input_text: '输入文字',
    hotkey: '发送快捷键',
    scroll: '滚动屏幕',
    drag: '拖拽',
    wait: '等待',
    long_wait: '长时间等待',
    long_press: '长按',
    list_apps: '列举应用',
    open_app: '打开应用',
    input_text_desktop: '输入文字',
  };
  return labels[name] ?? `执行 ${name}`;
}
