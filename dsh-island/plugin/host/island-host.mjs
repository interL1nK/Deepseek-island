/**
 * Host 编排：把原插件的 `src/sidecar-host.mjs` 嫁接进 Harness 插件生命周期。
 *
 * 移植后不再需要：
 *   - sidecars/island/entry.mjs 与 sidecar.json（Harness 插件本身就是常驻宿主）
 *   - HTTP 桥 47891 上的旧宿主接管逻辑（单实例由 Harness 保证）
 * 保留：
 *   - 令牌鉴权的回环 NDJSON 通道（`src/host/control-socket.mjs` 同款协议）
 *   - Helper 看门狗式重启（`src/host/helper-watchdog.mjs` 同款行为）
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { startControlServer } from './control-server.mjs';
import { HelperSupervisor, HELPER_MAIN } from './helper.mjs';
import { HarnessRuntime } from './harness-runtime.mjs';
import { findElectron, dataDir, readJson, writeJson, VENDOR_ROOT, BUNDLE_ROOT } from './paths.mjs';
import { probeVision, agentToolNames, serviceToolNames } from './vision-guard.mjs';
import { createSessionHubAdapter } from './session-hub-adapter.mjs';
import { sanitizePlannerItems } from './planner-validate.mjs';
import { pathToFileURL } from 'node:url';
import { registerTakeoverTools } from './takeover-tools.mjs';

/**
 * vendored 的 OTA 更新服务（原 `src/host/update-service.mjs`，逐字节移植）。
 *
 * 原版由 `sidecar-host.mjs` 在启动时创建、经 HTTP 桥的 `/update*` 路由和
 * 托盘的 `check_update` 消息驱动。插件版没有对外 HTTP 桥（DSH 插件不对外暴露端口），
 * 所以这里只保留托盘 → `check_update` 这一条入口，服务本体逻辑一行不改。
 *
 * 用动态 import 是因为它是 ESM 且依赖 `shared/constants.mjs` 的
 * `APP_VERSION`（读 `package.json`），启动期解析即可，不必阻塞构造。
 */
const UPDATE_SERVICE_URL = pathToFileURL(
  path.join(BUNDLE_ROOT, 'src', 'src', 'host', 'update-service.mjs'),
).href;
const PREFERENCES_URL = pathToFileURL(
  path.join(BUNDLE_ROOT, 'src', 'src', 'shared', 'preferences.mjs'),
).href;

/** 探针与诊断日志。 */
const HELPER_LOG = path.join(dataDir(), 'helper.log');

/** 技能规范目录（与原项目 `src/skills/<name>/SKILL.md` 同构）。 */
const SKILLS_DIR = path.join(BUNDLE_ROOT, 'src', 'skills');

/**
 * 读取某个 skill 的正文（去掉 YAML frontmatter）。
 *
 * 原版 `sessionHub.buildSkillHeader()` 会让模型用 `read_file` 自己去读；
 * 移植版没有那趟工具往返，直接把正文贴进提示词，契约完全一致。
 *
 * @param {string} name - 'island-chat' | 'island-planner' | ...
 * @returns {string}
 */
function readSkill(name) {
  try {
    const raw = readFileSync(path.join(SKILLS_DIR, name, 'SKILL.md'), 'utf8');
    return raw.replace(/^---[\s\S]*?---\s*/, '').trim();
  } catch {
    return '';
  }
}

/** 原版识屏 JSON 解析器，直接复用，不重写契约。 */
const SCREEN_PARSER_URL = pathToFileURL(
  path.join(VENDOR_ROOT, 'src', 'host', 'prompts', 'chat-parsers.mjs'),
).href;

/**
 * 原版对话解析器（`chat-parsers.mjs`）在模块加载时就取来。
 *
 * 原版 `agent-bridge.mjs` 用到了里面四个导出，移植时漏了后三个：
 *   SCHEDULE_HINT_REGEX        对话涉及日程时注入紧凑索引
 *   stripStreamingPlannerPatch 流式阶段隐藏未闭合的 planner-patch
 *   extractPlannerPatchFromChat 轮末抽出补丁并入库
 */
const chatParsersReady = import(SCREEN_PARSER_URL);

/**
 * 原版时间规划桥接模块。
 *
 * 这是移植的关键：`createPlannerBridge` 是原项目写好的完整流程，
 * 移植时不该重写它，只该给它一个 Harness 版的 sessionHub。
 */
const PLANNER_BRIDGE_URL = pathToFileURL(
  path.join(VENDOR_ROOT, 'src', 'host', 'planner-bridge.mjs'),
).href;
const createPlannerBridgeReady = import(PLANNER_BRIDGE_URL);

/**
 * 日程提示的补充正则。
 *
 * 原版 `SCHEDULE_HINT_REGEX` 覆盖了「明天/后天/下周/今天/几点/截止」，
 * 但漏掉了「明早」「今晚」「明晚」「中午」这类极常见的说法，
 * 导致「顺便记一下明早9点开会」不会注入日程索引，模型也就不输出补丁。
 *
 * 原版文件保持逐字节不变，扩展规则放在这里叠加。
 */
const EXTRA_SCHEDULE_HINT =
  /明早|明晚|今晚|今早|今儿|上午|下午|晚上|中午|凌晨|半小时后|小时后|分钟|开会|会议|上课|考试|作业|组会|面试|约/i;

const DEFAULT_PRESET = 'island';

/**
 * 灵动岛宿主：把原工程的 `sidecar-host.mjs` 编排逻辑接进 DSH 的插件生命周期。
 *
 * 职责分四块：
 *   1. 控制通道 —— 起一个令牌鉴权的回环 NDJSON 服务（`control-server.mjs`），
 *      Electron Helper 连上来后双方按原版协议收发消息。
 *   2. 进程托管 —— 用 `HelperSupervisor` 拉起并看护 Helper，崩溃后退避重启。
 *   3. 消息分发 —— `onMessage()` 对应原版 `handleHelperMessage()`，逐条转给
 *      对话、识屏、备忘录、电脑接管各条车道。
 *   4. 模型调用 —— 交给 `HarnessRuntime`，把原版的 agentapi 轮询换成 DSH 会话。
 *
 * 移植边界：业务逻辑尽量直接复用原版模块（`planner-bridge`、`chat-parsers`、
 * `takeover-prompt`），本类只负责「接线」与环境差异适配。
 */
export class IslandHost {
  /**
   * @param {object} ctx - DSH Host 上下文（提供 sessionController / sessions / attachments 等）
   * @param {object} [config]
   */
  constructor(ctx, config = {}) {
    this.ctx = ctx;
    this.config = config;
    this.dataDir = dataDir();
    this.sessionFile = path.join(this.dataDir, 'session.json');
    this.saved = readJson(this.sessionFile, { conversationId: undefined });
    this.token = randomBytes(32);
    this.server = undefined;
    this.helper = undefined;
    this.stopped = false;

    /** `edge-peek` | `always-pill`', mirrors the original Host state. */
    this.interactionMode = 'edge-peek';
    /** `{ active, scheme: 'uia' | 'mouse', targets[] }`, set by the takeover deck. */
    this.takeoverState = { active: false, scheme: 'uia', targets: [] };
    /** 已挂载 desktop_* 工具的接管会话 id，避免每轮重复注册。 */
    this.takeoverArmedSessionId = undefined;
    /** Last `ui_state` frame from the helper. */
    this.lastUiState = undefined;
    /** 进行中的识屏轮：id -> 模型标识。用于轮末把输出解析成 screen_options。 */
    this.pendingScreenParse = new Map();
    /** 待随下一轮备忘录入发出的图片附件（新截图）。 */
    this.pendingPlannerImages = undefined;
    /** 反幻觉过滤上下文：用户原话与目标日期。 */
    this.plannerEvidence = undefined;
    this.plannerTargetDate = '';
    /** 原版 chat-parsers 模块，加载完成后可同步使用。 */
    this.parsers = undefined;
    void chatParsersReady.then((mod) => {
      this.parsers = mod;
    }).catch((error) => {
      console.error(`dsh-island: chat-parsers 加载失败 ${error?.message ?? error}`);
    });

    this.runtime = new HarnessRuntime({
      ctx,
      agentPreset: config.agentPreset ?? DEFAULT_PRESET,
      emit: (event) => {
        // helper 未连接时 broadcast 是空循环，事件会静默消失（界面可能永久转圈）。
        // 这里留痕：日志是诊断这类问题时唯一的证据，静默丢弃不可接受。
        if (!this.server?.connected?.()) {
          appendFileSync(
            HELPER_LOG,
            `${new Date().toISOString()} [emit-drop] helper 未连接，丢弃事件 type=${event?.type ?? '?'} id=${event?.id ?? '-'}\n`,
          );
        }
        this.server?.broadcast({ type: 'agent_event', event });
      },
      log: (message) => console.error(`dsh-island: ${message}`),
      onSession: (sessionId) => this.rememberSession(sessionId),
      /**
       * 流式净化：对应原 `agent-bridge` 的 `stripStreamingPlannerPatch`。
       * 只对普通对话生效——备忘录/识屏轮的输出需要原样保留给解析器。
       */
      displayFilter: (text) => this.filterStreamingText(text),
      /**
       * 提示词适配：所有车道发出的提示词都先过这里。
       * 原工程用 `read_file` 读文件；本环境（DSH）里对应的工具叫 `read`。
       */
      promptTransform: (prompt) => this.adaptToolNames(prompt),
      /**
       * 轮末改写：对应原 `extractPlannerPatchFromChat`。
       * 用户顺口说「记一下明早9点开会」时，模型会在回复末尾附 planner-patch，
       * 这里抽出补丁写进备忘录，并把 JSON 从展示文本里剥掉。
       */
      afterTurnComplete: (turn) => {
        if (turn.kind !== 'chat') return undefined;
        const replaced = this.applyChatPlannerPatch(turn);
        // 补丁入库是异步的，这里只同步返回要展示的干净文本。
        return replaced;
      },
      beforeTurnDone: (turn) => {
        appendFileSync(
          HELPER_LOG,
          `${new Date().toISOString()} [turn done] kind=${turn.kind} id=${turn.id} textLen=${turn.text?.length ?? 0}\n`,
        );
        if (turn.kind === 'planner_ingest') {
          this.finishPlannerTurn(turn);
          return;
        }
        if (turn.kind !== 'screen_analyze') return;
        const id = turn.id;
        this.pendingScreenParse.delete(id);
        void this.emitScreenOptions(id, turn.text).then((ok) => {
          if (ok) return;
          // 模型没按契约吐 JSON：把原文当普通消息展示，并提示重试，
          // 避免识屏轮结束后界面上什么都没有。
          this.server?.broadcast({
            type: 'agent_event',
            event: {
              type: 'error',
              id,
              message: '识屏未返回可解析的选项，请再试一次。',
            },
          });
        });
      },
    });

    // ---------------------------------------------------------------------
    // OTA 更新：原版 `update-service.mjs` 原样复用，只有入口不同。
    //
    // 原版经 HTTP 桥 `/update*` + 托盘 `check_update` 两处驱动；插件版不对外
    // 暴露端口，所以只保留托盘这条。服务本体（版本比对、Manifest 解析、
    // SHA-256 暂存校验）一行不改。加载是异步的，晚到一步不影响运行。
    // ---------------------------------------------------------------------
    this.updateService = undefined;
    void (async () => {
      try {
        const [updateMod, prefMod] = await Promise.all([
          import(UPDATE_SERVICE_URL),
          import(PREFERENCES_URL),
        ]);
        const notify = (payload) => this.server?.broadcast({ type: 'notify', payload });
        this.updateService = updateMod.createUpdateService({
          getPreferences: prefMod.loadPreferences,
          savePreferences: prefMod.savePreferences,
          pushNotification: notify,
        });
      } catch (error) {
        console.error(`dsh-island: 更新服务不可用 ${error?.message ?? error}`);
      }
    })();

    // ---------------------------------------------------------------------
    // 备忘录：直接用**原版** planner-bridge，不再自己重写一套。
    //
    // 原版 `createPlannerBridge` 需要四个协作对象：sessionHub、pushStatus、
    // pushNotification、broadcastPlannerState。这里全部用适配器接上，
    // 原版逻辑（提示词、增量补丁、合并、广播）一行不改。
    // ---------------------------------------------------------------------
    this.sessionHub = createSessionHubAdapter({
      // 把原版 job 送进 Harness 运行时。
      submit: (request) =>
        this.runtime.submit({
          ...request,
          prompt: this.adaptPromptForAttachments(request.prompt, Array.isArray(request.images) && request.images.length > 0),
        }),
      getRuntimeSnapshot: () => ({
        model: this.saved.modelId,
        mode: this.interactionMode ? 'chat' : 'chat',
        sessionId: this.runtime.unified.sessionId,
        taskSessionId: this.runtime.task.sessionId,
        busy: Boolean(this.runtime.turn),
        queueLength: this.runtime.queue.length,
      }),
      // 原版让模型读取截图文件；Harness 只能收附件，图片由这里转交。
      takeImages: () => {
        const images = this.pendingPlannerImages;
        this.pendingPlannerImages = undefined;
        return images;
      },
      // 反幻觉过滤：原版没有这层，是移植方的额外要求。
      // 只改写 content 文本，不介入原版的合并逻辑。
      transformContent: (content) => this.filterPlannerHallucination(content),
    });

    void createPlannerBridgeReady
      .then(() => this.ensurePlannerBridge())
      .catch((error) => {
        console.error(`dsh-island: planner-bridge 加载失败 ${error?.message ?? error}`);
      });
  }

  /**
   * 同步调用原版 planner-bridge 上的一个方法。
   *
   * 原版 `handleHelperMessage` 里这些都是 `plannerBridge?.xxx(...)` 直接调用；
   * 移植版因为 bridge 是异步加载的，包一层等它就绪即可。
   *
   * @param {string} method
   * @param {...unknown} args
   */
  callPlanner(method, ...args) {
    void this.ensurePlannerBridge()
      .then((bridge) => {
        const fn = bridge?.[method];
        if (typeof fn === 'function') fn.apply(bridge, args);
      })
      .catch((error) => {
        console.error(`dsh-island: plannerBridge.${method} 失败 ${error?.message ?? error}`);
      });
  }

  /**
   * 取（必要时创建）原版 planner-bridge 单例。
   *
   * 必须单例：`createPlannerBridge` 内部各自持有 store 副本，
   * 若并发创建出两个实例，它们会互相覆盖 planner.json，
   * 表现为「刚加进去的条目过一会儿不见了」。
   *
   * @returns {Promise<object>}
   */
  async ensurePlannerBridge() {
    if (this.plannerBridge) return this.plannerBridge;
    if (!this.plannerBridgePromise) {
      this.plannerBridgePromise = createPlannerBridgeReady
        .then((mod) => {
          this.plannerBridge = mod.createPlannerBridge(this.plannerBridgeDeps());
          return this.plannerBridge;
        })
        .catch((error) => {
          this.plannerBridgePromise = undefined;
          throw error;
        });
    }
    return this.plannerBridgePromise;
  }

  /**
   * 原版 `createPlannerBridge` 需要的协作对象。
   *
   * 原版签名：createPlannerBridge({ sessionHub, pushStatus, pushNotification, broadcastPlannerState })
   * 这里把四个都接上 Host 的广播通道，原版逻辑不需要任何改动。
   *
   * @returns {object}
   */
  plannerBridgeDeps() {
    return {
      sessionHub: this.sessionHub,
      pushStatus: (payload) => this.server?.broadcast({ type: 'status', payload }),
      pushNotification: (payload) => this.server?.broadcast({ type: 'notify', payload }),
      broadcastPlannerState: (snapshot) =>
        this.server?.broadcast({
          type: 'planner_state',
          planner: {
            ...snapshot,
            // UI 需要的额外字段由过滤器记录，原版快照里没有。
            ...(this.plannerFilterReport ?? {}),
          },
        }),
    };
  }

  async start() {
    if (this.stopped) return;
    const electron = findElectron(this.config.electronPath);
    if (!electron) {
      console.error(
        'dsh-island: 未找到 Electron 运行时。请在 dsh-island-host 行填写 electronPath，' +
          '或安装 dsh-orb（它下载的运行时会被复用）。'
      );
      return;
    }

    try {
      await this.runtime.ensureSession(false, this.saved.conversationId);
    } catch (error) {
      console.error(`dsh-island: 会话不可用: ${error?.message ?? error}`);
    }

    console.error(`dsh-island: 使用原版入口 ${HELPER_MAIN}`);

    this.server = await startControlServer({
      token: this.token,
      onMessage: (message) => this.onMessage(message),
      // helper 一连上就立刻把完整快照推过去。
      // 原版在 `auth_ok` 里带 planner 快照，helper 靠它初始化备忘录；
      // 少了这一步，helper 的 plannerState 会一直停在初始空值，
      // 表现为「重启后备忘录里的东西全没了」——数据其实还在 planner.json。
      onConnect: () => {
        // 连接耗时是排查「Helper 未就绪」的关键指标：从 spawn 到握手成功
        // 这段时间里发出的 broadcast 都会被静默丢弃。
        // 之前这里只打 console，helper.log 里查不到，等于关键证据缺失。
        const ms = this.helperSpawnedAt ? Date.now() - this.helperSpawnedAt : -1;
        const line = `${new Date().toISOString()} helper connected${
          ms >= 0 ? ` (spawn→连接 ${ms}ms)` : ''
        }`;
        console.error(`dsh-island: ${line}`);
        appendFileSync(HELPER_LOG, `${line}\n`);
        void this.sendBootstrap();
      },
      onDisconnect: () => {
        console.error('dsh-island: helper disconnected');
        appendFileSync(HELPER_LOG, `${new Date().toISOString()} helper disconnected\n`);
      },
    });

    this.helper = new HelperSupervisor({
      binary: electron,
      dataDir: path.join(this.dataDir, 'electron-profile'),
      env: () => ({
        ...process.env,
        // These three names MUST match what the vendored helper reads.
        // The brand rewrite turned DSH_ISLAND_CONTROL_* into DSH_ISLAND_CONTROL_*,
        // and the original entry exits (app.exit(0)) when it cannot find a control
        // port + token — it assumes it is being launched standalone and hands off.
        DSH_ISLAND_CONTROL_PORT: String(this.server?.port ?? 0),
        DSH_ISLAND_CONTROL_TOKEN: this.token.toString('hex'),
        DSH_ISLAND_ALLOW_STANDALONE: '0',
        HARNESS_ISLAND_RUNTIME: '1',
        ISLAND_HELPER_DATA: path.join(this.dataDir, 'electron-profile'),
      }),
      onLog: (line) => {
        // 记下 spawn 时刻，供 onConnect 算出「spawn→连接」耗时。
        if (line.startsWith('helper started')) this.helperSpawnedAt = Date.now();
        console.error(`dsh-island helper: ${line}`);
        try {
          appendFileSync(path.join(this.dataDir, 'helper.log'), `${new Date().toISOString()} ${line}\n`);
        } catch {
          /* logging must never break startup */
        }
      },
    });
    if (this.config.autoStart !== false) this.helper.launch();
  }

  async stop() {
    this.stopped = true;
    this.runtime.stopPolling();
    await this.helper?.stop();
    await this.server?.close();
    this.server = undefined;
  }

  /**
   * 处理一帧来自 Helper 的已鉴权消息（对应原 sidecar-host 的 message 分发）。
   * @param {any} message
   */
  onMessage(message) {
    const type = String(message?.type ?? '');
    if (type === 'auth' || type === 'ready') return;
    if (type === 'chat') {
      void this.onChat(message);
      return;
    }
    if (type === 'screen_analyze' || type === 'files_analyze') {
      void this.onAnalyze(type, message);
      return;
    }
    if (type === 'planner_ingest') {
      void this.onPlannerIngest(message);
      return;
    }
    // ---------------------------------------------------------------------
    // 备忘录的其余写操作，逐个对齐原版 handleHelperMessage：
    // 原版把这几条全部转给 plannerBridge，少接一条对应功能就"不记忆"。
    // ---------------------------------------------------------------------
    if (type === 'planner_toggle_done') {
      this.callPlanner('toggleItemDone', String(message?.id ?? ''));
      return;
    }
    if (type === 'planner_delete_item') {
      this.callPlanner('deleteItem', String(message?.id ?? ''));
      return;
    }
    if (type === 'planner_clear_completed') {
      this.callPlanner('clearCompleted');
      return;
    }
    if (type === 'planner_set_always_show') {
      this.callPlanner('setAlwaysShow', Boolean(message?.enabled));
      return;
    }
    if (type === 'planner_set_bounds') {
      this.callPlanner('setWindowBounds', message?.bounds);
      return;
    }
    if (type === 'cancel') {
      void this.runtime.cancel();
      return;
    }
    if (type === 'new_chat') {
      this.runtime.reset();
      void this.sendBootstrap();
      return;
    }
    if (type === 'set_config') {
      void this.onSetConfig(message);
      return;
    }
    if (type === 'probe_vision') {
      // helper 在截屏之前先问一次：没有视觉工具就不要截图、不要建轮次。
      void this.onProbeVision(message);
      return;
    }
    if (type === 'set_interaction_mode') {
      this.interactionMode = String(message?.interactionMode ?? 'edge-peek');
      // 原版会回发确认，helper 据此更新本地状态。
      this.server?.broadcast({
        type: 'interaction_mode',
        interactionMode: this.interactionMode,
      });
      return;
    }
    if (type === 'takeover_state') {
      this.takeoverState = message?.takeover ?? { active: false, scheme: 'uia', targets: [] };
      return;
    }
    if (type === 'ui_state') {
      // The helper reports pill geometry and focus; echo it so a late-joining
      // listener still sees the current state (the original Host did the same).
      this.lastUiState = message?.state;
      return;
    }
    if (type === 'check_update') {
      void this.onCheckUpdate();
      return;
    }
    if (type === 'control') {
      this.onControl(message?.payload?.action);
    }
  }

  /**
   * 处理 Helper 收到的控制动作。
   *
   * 原版 `sidecar-host.mjs` 的 `onControl` 只特判 `restart-helper`（直接重启 Helper），
   * 其余动作原样转发给 helper 渲染层（`{ type: 'control', payload: { action } }`）。
   * 插件版没有对外 HTTP 桥，所以 `restart-helper` 这条目前只有 Helper 自己发得来——
   * 保留它是为了和原版行为一致（例如托盘菜单将来要加热重启入口）。
   *
   * @param {string} [action]
   */
  onControl(action) {
    const name = String(action ?? '');
    if (!name) return;
    if (name === 'restart-helper') {
      this.helper?.restart();
      return;
    }
    this.server?.broadcast({ type: 'control', payload: { action: name } });
  }

  /**
   * 对应原 `sidecar-host.mjs` 的 `check_update` 分支：
   * 托盘「检查更新」经 `hostClient.send({ type: 'check_update' })` 过来，
   * 这里转交给 OTA 服务并把结果用通知胶囊回给用户。
   */
  async onCheckUpdate() {
    // updateService 是异步加载的，可能还没就绪；原版这里就是 `?.`，
    // 少了它会在 import 完成前点「检查更新」时抛未捕获异常。
    const result = await this.updateService?.checkForUpdates({ notify: true });
    if (result?.status === 'error') {
      console.error(`dsh-island: 检查更新失败 ${result?.error ?? ''}`);
    }
  }

  /**
   * 答复 helper 的识屏能力探测。只回一个布尔值。
   * @param {{ id?: string }} message
   */
  async onProbeVision(message) {
    const probe = await this.probeVision();
    this.server?.broadcast({
      type: 'vision_probe',
      id: String(message?.id ?? ''),
      ok: probe.ok,
    });
  }

  /**
   * 对应原 `agent-bridge.mjs` 的 `submitChat(msg)`。
   *
   * 【引用逻辑】原版的入口参数里带 `files`，构造提示词时把它拼成附件上下文：
   *
   *   const files = Array.isArray(msg.files) ? msg.files : [];
   *   const attachmentContext = files.length > 0 ? ['本条消息附带的文件：', buildFileContext(files)] : [];
   *   … lines.push(...attachmentContext, `用户需求：${text}`);
   *
   * helper 侧 `island:submit-prompt` 正是发 `files` 过来的；
   * 之前这里没有读它，附件等于被丢弃，模型只能凭空猜「这是什么」。
   */
  async onChat(message) {
    const text = String(message?.text ?? '');
    if (!text.trim()) return;
    const takeover = message?.takeover?.active ? message.takeover : null;
    const mode = takeover ? 'task' : message?.mode === 'task' ? 'task' : 'chat';
    const isolated = Boolean(takeover || (mode === 'task' && !message?.reuseConversation));

    // 附件：文本文件交给模型自己读，图片转成附件随消息发出。
    const files = Array.isArray(message?.files) ? message.files.filter(Boolean) : [];
    const prepared = await this.prepareFileAttachments(files);

    const prompt = takeover
      ? [buildTakeoverPrompt({ text, takeover }), prepared.context].filter(Boolean).join('\n')
      : await this.buildChatPrompt(text, mode, Boolean(message?.reuseConversation), prepared.context);

    // 接管任务必须在提交之前，把 desktop_* 工具注册到**它自己的 agent 作用域**上。
    // 注册到插件根 ctx 会让主对话也能操作桌面（权限边界错误），
    // 见 takeover-tools.mjs 顶部的「作用域」说明。
    if (takeover) {
      await this.armTakeoverTools();
    }

    try {
      await this.runtime.submit({
        id: String(message?.id ?? ''),
        kind: takeover ? 'takeover' : 'chat',
        prompt,
        images: prepared.images,
          // 用户原话作为反幻觉证据：轮末若模型内嵌 planner-patch，
          // 时间与标题必须能从这句话里推出，否则该条目会被丢弃。
          evidence: text.trim() ? [text] : undefined,
        model: String(message?.model ?? ''),
        mode,
        isolated,
      });
    } catch (error) {
      this.server?.broadcast({
        type: 'agent_event',
        event: { type: 'error', id: message?.id, message: error?.message ?? String(error) },
      });
    }
  }

  /**
   * 给接管车道的 agent 挂上 `desktop_*` 工具。
   *
   * 时机很重要：必须先有会话、拿到 agent，再注册，最后才提交这一轮；
   * 否则本轮的工具表已经冻结，新注册的工具要下一轮才生效。
   *
   * 同一个 agent 只挂一次（记在 `takeoverArmedSessionId` 上），重复调用直接返回。
   *
   * @returns {Promise<boolean>} 是否成功挂上
   */
  async armTakeoverTools() {
    try {
      const sessionId = await this.runtime.ensureSession(true, undefined);
      if (!sessionId) return false;
      const agent = await this.runtime.getAgent(sessionId);

      // 缓存命中不能直接信：`runtime.reset()`（新建对话）会清掉 task.sessionId，
      // 之后重建的会话理论上可能复用同一个 id，那时工具早已随旧 agent 销毁。
      // 所以命中时再确认一次工具真的还在，不在就重新注册。
      if (this.takeoverArmedSessionId === sessionId && this.hasTakeoverTools(agent)) {
        return true;
      }

      // 【诊断】打印 resolveAgent 实际拿到的结构，确认 agent.ctx 可用
      appendFileSync(
        HELPER_LOG,
        `${new Date().toISOString()} [takeover-debug] agent 存在=${Boolean(agent)} keys=${agent ? Object.keys(agent).slice(0, 12).join(",") : "-"} 有ctx=${Boolean(agent?.ctx)} 有tools=${Boolean(agent?.ctx?.tools)}\n`,
      );
      const agentCtx = agent?.ctx;
      if (!agentCtx?.tools || typeof agentCtx.tools.register !== 'function') {
        appendFileSync(
          HELPER_LOG,
          `${new Date().toISOString()} [takeover] 拿不到 agent.ctx，跳过工具注册（session=${sessionId}）\n`,
        );
        return false;
      }

      // `ctx.tools.register()` 内部已经用 `this.layers.effect(this.ctx, ...)` 挂到
      // agentCtx 上，所以直接调用即可——agent 销毁时自动移除，无需再包一层 effect。
      registerTakeoverTools(agentCtx, this);

      this.takeoverArmedSessionId = sessionId;
      appendFileSync(
        HELPER_LOG,
        `${new Date().toISOString()} [takeover] 已给 agent 挂载 desktop_* 工具（session=${sessionId}）\n`,
      );
      return true;
    } catch (error) {
      appendFileSync(
        HELPER_LOG,
        `${new Date().toISOString()} [takeover] 挂载工具失败: ${error?.message ?? error}\n`,
      );
      return false;
    }
  }

  /**
   * 确认 `desktop_*` 工具确实还挂在这个 agent 上。
   *
   * 只查一个代表工具（`desktop_click`）就够：它们由 `registerTakeoverTools`
   * 一次性整组注册、随 agent 一起销毁，不存在只丢一个的情况。
   * `ctx.tools` 的查询接口在不同 DSH 版本上形态不一，所以逐个 try，
   * 全都探不出来时**返回 true**（宁可信任缓存，也不要每轮重复注册）。
   *
   * @param {any} agent
   * @returns {boolean}
   */
  hasTakeoverTools(agent) {
    const tools = agent?.ctx?.tools;
    if (!tools) return false;
    try {
      if (typeof tools.get === 'function' && tools.get('desktop_click')) return true;
    } catch {
      /* 继续尝试下一种形态 */
    }
    try {
      const list = tools.list?.();
      if (Array.isArray(list)) return list.some((t) => (t?.name ?? t) === 'desktop_click');
      if (list && typeof list === 'object') return Object.keys(list).includes('desktop_click');
    } catch {
      /* 继续尝试下一种形态 */
    }
    return true;
  }

  /**
   * 把 helper 传过来的 `files` 拆成「文字上下文」与「图片附件」两部分。
   *
   * 原版只需 `buildFileContext(files)`：它让模型去 `read_file` 读每个路径，
   * 而原工程跑的模型能直接读图片。
   *
   * DSH 的会话模型读不了图片二进制，所以：
   *   - 文本文件 → 保留原版 `buildFileContext()` 的清单，模型用 `read` 自己读
   *   - 图片文件 → 从清单里剔除，改由 attachment 通道随消息发出
   *
   * @param {object[]} files
   * @returns {Promise<{ context: string, images: object[] | undefined }>}
   */
  async prepareFileAttachments(files) {
    const list = Array.isArray(files) ? files.filter(Boolean) : [];
    if (list.length === 0) return { context: '', images: undefined };

    const parsers = await chatParsersReady;
    const imageFiles = list.filter((f) => isImageFile(String(f?.stagedPath ?? f?.name ?? '')));
    const otherFiles = list.filter((f) => !isImageFile(String(f?.stagedPath ?? f?.name ?? '')));

    // 文本类：完全走原版清单
    const contextParts = [];
    if (otherFiles.length > 0) {
      contextParts.push('本条消息附带的文件：', parsers.buildFileContext(otherFiles));
    }

    let images;
    if (imageFiles.length > 0) {
      const attachments = this.ctx.get('attachments');
      const payload = [];
      const failed = [];
      // 真正进入 payload（也就是真发给模型）的文件名。
      // 不能直接用 imageFiles 的名字：暂存失败的图片没进 payload，
      // 却被写成「已作为附件随消息发出」，模型会凭空编造那张图的内容。
      const sentNames = [];
      if (attachments && typeof attachments.saveImages === 'function') {
        for (const f of imageFiles) {
          const filePath = String(f?.stagedPath ?? '');
          if (!filePath) {
            failed.push(String(f?.name ?? '图片'));
            continue;
          }
          try {
            payload.push({
              data: readFileSync(filePath),
              mediaType: mediaTypeFor(filePath),
              name: String(f?.name ?? path.basename(filePath)),
            });
            sentNames.push(String(f?.name ?? path.basename(filePath)));
          } catch (error) {
            failed.push(String(f?.name ?? filePath));
            appendFileSync(
              HELPER_LOG,
              `${new Date().toISOString()} [files] 读取图片失败 ${filePath}: ${error?.message ?? error}\n`,
            );
          }
        }
        if (payload.length > 0) images = await attachments.saveImages(payload);
      } else {
        for (const f of imageFiles) failed.push(String(f?.name ?? '图片'));
      }

      if (payload.length > 0) {
        contextParts.push(
          `本条消息还附带 ${payload.length} 个图片文件：${sentNames.join('、')}。`,
          '这些图片已经作为图片附件随本消息发出，请直接观察画面内容，不要尝试读取文件路径。',
        );
      }
      if (failed.length > 0) {
        contextParts.push(`以下图片无法读取，请如实告知用户需要重新拖入，不要猜测其内容：${failed.join('、')}。`);
      }
    }

    return { context: contextParts.filter(Boolean).join('\n'), images };
  }

  /**
   * 构造常规对话提示词，对应原 `agent-bridge` 的 `buildPrompt`。
   *
   * 与原版逐项对齐：
   *   1) island-chat 技能规范（原版用 read_file 让模型自己读，这里直接贴正文）
   *   2) Chat / Task 模式标签
   *   3) 复用前文截图时的上下文提示
   *   4) 涉及日程时注入紧凑索引，让模型能按 id 输出 planner-patch
   *   5) 附件上下文（原版 `attachmentContext`），位置在「用户需求」之前
   *
   * @param {string} text - 用户原话
   * @param {string} mode - 'chat' | 'task'
   * @param {boolean} reuseConversation
   * @param {string} [filesContext] - 附件清单（来自 prepareFileAttachments）
   * @returns {Promise<string>}
   */
  async buildChatPrompt(text, mode, reuseConversation, filesContext = '') {
    const parsers = await chatParsersReady;
    const lines = [];

    const chatSkill = readSkill('island-chat');
    if (chatSkill) lines.push(`[技能规范 island-chat]\n${chatSkill}\n`);

    lines.push(
      mode === 'task'
        ? '模式：Task（可执行工作区工程任务）'
        : '模式：Chat（极简直接作答，严禁修改工作区文件）',
    );

    if (reuseConversation) {
      lines.push('上下文：直接结合同会话前文刚刚识别的屏幕内容作答，无需重新读图。');
    }

    // 原版：只有话里可能涉及日程时才注入索引，避免每轮都塞 token。
    if (parsers.SCHEDULE_HINT_REGEX.test(text) || EXTRA_SCHEDULE_HINT.test(text)) {
      const index = await this.plannerCompactIndex();
      if (index && index !== '（空）') {
        lines.push('当前已有日程索引（若用户顺手调整日程可按此 id 输出 planner-patch）：', index);
      }
    }

    // 原版：lines.push(...attachmentContext, `用户需求：${text}`);
    if (filesContext) lines.push(filesContext);

    lines.push(`用户需求：${text}`);
    return lines.join('\n');
  }

  /**
   * 取备忘录紧凑索引，对应原 `plannerBridge.getCompactIndex()`。
   * @returns {Promise<string>}
   */
  async plannerCompactIndex() {
    try {
      // 原版 createPlannerBridge 自带 getCompactIndex，直接用它，不再自己读库。
      const bridge = await this.ensurePlannerBridge();
      return bridge.getCompactIndex();
    } catch {
      return '';
    }
  }

  /**
   * 流式净化：隐藏尚未闭合的 ```planner-patch 草稿。
   * 对应原 `stripStreamingPlannerPatch`。
   * @param {string} text
   * @returns {string}
   */
  filterStreamingText(text) {
    // 模块已加载过就是同步拿到；未加载时先原样返回，下一帧会补上。
    if (!this.parsers) return text;
    try {
      return this.parsers.stripStreamingPlannerPatch(text);
    } catch {
      return text;
    }
  }

  /**
   * 从对话输出里抽出 planner-patch 并写入备忘录。
   * 对应原 `agent-bridge` 的 `onComplete` 分支。
   *
   * @param {{ text: string, sessionId?: string, model?: string }} turn
   * @returns {string | undefined} 替换后的展示文本；无补丁时返回 undefined
   */
  applyChatPlannerPatch(turn) {
    if (!this.parsers) return undefined;
    let extracted;
    try {
      extracted = this.parsers.extractPlannerPatchFromChat(turn.text);
    } catch {
      return undefined;
    }
    if (!extracted?.patch) return undefined;

    // 原版在这里同步拿 `applyExternalPatch` 的结果，然后把
    // 「已同步至时间规划」拼进展示文本。移植版的 bridge 是懒加载的，
    // 若尚未就绪就先预热并退回异步路径（那条路径没有可见提示）。
    const bridge = this.plannerBridge;
    if (!bridge) {
      void this.ensurePlannerBridge()
        .then((ready) => this.applyPatchSync(ready, extracted.patch, turn))
        .catch(() => {});
      return extracted.cleanText || '';
    }

    return this.applyPatchSync(bridge, extracted.patch, turn);
  }

  /**
   * 同步合并补丁，并返回带「已同步」提示的展示文本。
   *
   * @param {object} bridge - 原版 planner-bridge 实例
   * @param {object} patch - 模型给出的 planner-patch
   * @param {{ text: string, sessionId?: string, model?: string }} turn
   * @returns {string} 替换后的展示文本
   */
  applyPatchSync(bridge, patch, turn) {
    let cleanText = '';
    try {
      cleanText = this.parsers?.extractPlannerPatchFromChat(turn.text)?.cleanText ?? '';
    } catch {
      cleanText = turn.text ?? '';
    }

    // 反幻觉过滤：对话通道同样不能成为幻觉后门。
    // 证据取用户原话（由 onChat 随 request.evidence 传下来）；
    // 没有证据时 sanitize 会跳过时间校验，所以这里必须拿到它。
    const list = Array.isArray(patch.upsert) ? patch.upsert : [];
    let safePatch = patch;
    if (list.length > 0) {
      const evidence = Array.isArray(turn.evidence) && turn.evidence.length > 0 ? turn.evidence : undefined;
      if (!evidence) {
        appendFileSync(
          HELPER_LOG,
          `${new Date().toISOString()} [chat-patch] 警告：本轮没有用户原话证据，跳过时间校验\n`,
        );
      }
      const { accepted, rejected } = sanitizePlannerItems(list, { evidence, targetDate: '' });
      if (rejected.length > 0) {
        appendFileSync(
          HELPER_LOG,
          `${new Date().toISOString()} [chat-patch] rejected=${JSON.stringify(rejected.map((r) => r.reason))}\n`,
        );
      }
      safePatch = { ...patch, upsert: accepted };
    }

    let summary = '';
    try {
      // 原版：合并 → 保存 → 广播 planner_state → 弹「时间规划已同步」通知
      const result = bridge.applyExternalPatch(safePatch, 'chat', {
        conversationId: turn.sessionId,
        modelId: turn.model,
      });
      summary = String(result?.summary ?? '').trim();
      appendFileSync(
        HELPER_LOG,
        `${new Date().toISOString()} [chat-patch] ok=${result?.ok} count=${result?.itemCount} summary=${summary}\n`,
      );
    } catch (error) {
      appendFileSync(
        HELPER_LOG,
        `${new Date().toISOString()} [chat-patch] failed ${error?.message ?? error}\n`,
      );
      return cleanText || turn.text || '';
    }

    // 与原版逐字对齐的可见反馈，让用户知道这句话已经进了备忘录
    if (!summary) return cleanText || turn.text || '';
    return cleanText
      ? `${cleanText}\n\n> 📅 **已同步至时间规划**：${summary}`
      : `> 📅 **已同步至时间规划**：${summary}`;
  }


  /**
   * 识屏与文件分析。
   *
   * 文件分析对齐原版 `agent-bridge.mjs` 的 `analyzeFiles(msg)`：
   *   从 `msg.files` 取文件清单 → 用原版 `buildFileAnalysisPrompt()` 构造提示词
   *   → 走 island-chat 技能 → kind 记为 chat。
   *
   * 之前这里错读 `message.text`（helper 根本不发这个字段），
   * 于是 `if (!text.trim()) return` 直接把整轮吞掉，
   * 界面停在「读取思考」后再无下文。
   */
  async onAnalyze(kind, message) {
    if (kind === 'screen_analyze') {
      await this.onScreenAnalyze(message);
      return;
    }

    const files = Array.isArray(message?.files) ? message.files.filter(Boolean) : [];
    if (files.length === 0) return;

    const mode = message?.mode === 'task' ? 'task' : 'chat';
    const id = String(message?.id ?? '');

    try {
      const parsers = await chatParsersReady;
      const skillHeader = this.sessionHub.buildSkillHeader('island-chat');
      // 原版 analyzeFiles：buildFileAnalysisPrompt({ files, mode, skillHeader })
      let prompt = parsers.buildFileAnalysisPrompt({ files, mode, skillHeader });

      // 图片文件不能靠 read，必须转 attachment：把清单里的图片行剔除，
      // 换成「已作为附件发出」的说明。文本文件保持原版清单不动。
      const prepared = await this.prepareFileAttachments(files);
      const imageFiles = files.filter((f) => isImageFile(String(f?.stagedPath ?? f?.name ?? '')));
      for (const f of imageFiles) {
        const raw = String(f?.stagedPath ?? '');
        if (!raw) continue;
        const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        prompt = prompt.replace(new RegExp(`[^\\n]*${escaped}[^\\n]*\\n?`, 'g'), '');
      }
      if (imageFiles.length > 0 && prepared.images && prepared.images.length > 0) {
        prompt += `\n\n附注：本次有 ${prepared.images.length} 个图片文件已经作为图片附件随本消息发出，请直接观察画面内容，不要尝试读取文件。`;
      } else if (imageFiles.length > 0) {
        prompt += '\n\n附注：本次的图片文件无法作为附件读取，请如实告知用户需要重新拖入，不要猜测其内容。';
      }

      await this.runtime.submit({
        id,
        // 原版 analyzeFiles 用的是 kind: 'chat'，不是单独的 files 类型。
        kind: 'chat',
        prompt,
        images: prepared.images,
        model: String(message?.model ?? ''),
        mode,
        isolated: mode === 'task',
      });
    } catch (error) {
      this.server?.broadcast({
        type: 'agent_event',
        event: { type: 'error', id, message: error?.message ?? String(error) },
      });
    }
  }

  /**
   * 把原版提示词里的工具名换成本环境真实存在的名字。
   *
   * 原工程用 `read_file` 读文件；本环境（DSH）里读文件的工具叫 `read`。
   * 不改的话模型会去调用一个不存在的工具，看起来就像「没有在思考」。
   *
   * @param {string} prompt
   * @returns {string}
   */
  adaptToolNames(prompt) {
    return String(prompt ?? '').replace(/\bread_file\b/g, 'read');
  }

  /**
   * 识屏 = 发一条带图的消息。
   *
   * 做法与在岛里打字完全相同，唯一区别是消息里多了一个 image 块：
   *   读截图 -> ctx.attachments.saveImages() 存成附件 -> 作为 image 块发出去。
   * 带图的那一轮由外部视觉插件接管，DeepSeek 仍是会话模型。
   *
   * @param {{ id?: string, imagePath?: string, model?: string, mode?: string }} message
   */
  async onScreenAnalyze(message) {
    const id = String(message?.id ?? '');
    const imagePath = String(message?.imagePath ?? '');
    if (!imagePath) {
      this.broadcastAgentError(id, '没有拿到截图路径');
      return;
    }

    const attachments = this.ctx.get('attachments');
    if (!attachments || typeof attachments.saveImages !== 'function') {
      this.server?.broadcast({ type: 'agent_event', event: { type: 'vision_guard', id, code: 'missing-tool' } });
      return;
    }

    let images;
    try {
      const data = readFileSync(imagePath);
      images = await attachments.saveImages([
        { data, mediaType: mediaTypeFor(imagePath), name: path.basename(imagePath) },
      ]);
    } catch (error) {
      this.broadcastAgentError(id, `截图存入附件失败：${error?.message ?? error}`);
      return;
    }

    this.pendingScreenParse.set(id, String(message?.model ?? ''));

    try {
      await this.runtime.submit({
        id,
        kind: 'screen_analyze',
        prompt: buildScreenSensePrompt(),
        images,
        model: String(message?.model ?? ''),
        mode: message?.mode === 'task' ? 'task' : 'chat',
        isolated: false,
      });
    } catch (error) {
      this.pendingScreenParse.delete(id);
      this.broadcastAgentError(id, error?.message ?? String(error));
    }
  }

  /**
   * @param {string} id
   * @param {string} message
   */
  broadcastAgentError(id, message) {
    this.server?.broadcast({ type: 'agent_event', event: { type: 'error', id, message } });
  }


  /**
   * 识屏轮结束的收尾：把 JSON 解析成 `screen_options`。
   *
   * 放在 turn_done 之前调用，让前端先收到结构化选项、再收到结束信号——
   * 顺序与原版一致（原版的 `screen_options` 也是先于 `turn_done` 发出的）。
   * @param {string} id
   * @param {string} text - 模型的完整输出
   * @returns {Promise<boolean>} 是否成功解析出选项
   */
  async emitScreenOptions(id, text) {
    let parsed;
    try {
      const parserModule = await import(SCREEN_PARSER_URL);
      parsed = parserModule.parseScreenAnalysisResponse(text);
    } catch (error) {
      console.error(`dsh-island: 识屏解析失败: ${error?.message ?? error}`);
      return false;
    }
    if (!parsed || !Array.isArray(parsed.options) || parsed.options.length === 0) return false;
    this.server?.broadcast({
      type: 'agent_event',
      event: {
        type: 'screen_options',
        id,
        conversationId: this.runtime.unified.sessionId,
        summary: parsed.summary ?? '',
        options: parsed.options,
        category: parsed.category,
        model: this.pendingScreenParse.get(id) ?? '',
      },
    });
    return true;
  }

  /**
   * 探测识屏能力：完成一次识屏需要两件事——
   *   1) 附件服务 `ctx.attachments`，用来把截图存成 image 块
   *   2) 会话里存在视觉工具（vision-router 提供），由它接管带图的那一轮
   *
   * 只回答「能不能识屏」，不做细分诊断。
   */
  async probeVision() {
    const attachments = this.ctx.get('attachments')
    const canAttach = Boolean(attachments && typeof attachments.saveImages === 'function')
    const result = canAttach ? { ok: true, tool: true, via: 'attachments' } : { ok: false, tool: false }
    appendFileSync(
      HELPER_LOG,
      `${new Date().toISOString()} [probe] ok=${result.ok} attachments=${canAttach} ` +
        `hasVisionTool=${this.hasVisionTool()}\n`,
    )
    return result
  }

  /**
   * 会话里是否有视觉工具。仅用于日志，不参与探测判定。
   */
  hasVisionTool() {
    try {
      const agent = this.runtime.lastAgent
      const tools = agent?.ctx?.get?.('tools') ?? this.ctx.get('tools')
      return serviceToolNames(tools).some((name) => name.startsWith('vision_'))
    } catch {
      return false
    }
  }


  /**
   * 备忘录入库：交给**原版** `planner-bridge.mjs` 的 `ingest()` 处理。
   *
   * 移植边界（这才是正确的移植方式）：
   *   原版负责  构造提示词 → 入队 → 解析模型补丁 → 合并 planner.json → 广播
   *   本层负责  把原版「让模型读取截图文件路径」的做法，换成 attachment 通道
   *            （本环境的会话模型读不了图片文件，只能接收图片附件）
   *
   * 三条输入路径与原版一致：
   *   manual       备忘录底部输入框，用户直接打字
   *   screen       备忘录左上「识屏」，截图随消息发出
   *   screen-reuse 识屏选项里选「加入时间规划」，复用会话前文那张图
   *
   * @param {{ id?: string, imagePath?: string, source?: string, targetDate?: string, text?: string, model?: string }} message
   */
  async onPlannerIngest(message) {
    const imagePath = String(message?.imagePath ?? '');
    const text = String(message?.text ?? '').trim();
    const source = String(message?.source ?? 'manual');
    const targetDate = String(message?.targetDate ?? '');
    const model = String(message?.model ?? '');

    appendFileSync(
      HELPER_LOG,
      `${new Date().toISOString()} [planner] ingest source=${source} ` +
        `text=${JSON.stringify(text.slice(0, 40))} image=${imagePath ? 'yes' : 'no'}\n`,
    );

    if (!imagePath && !text) {
      this.server?.broadcast({
        type: 'planner_state',
        planner: { busy: false, lastError: '没有收到可解析的内容' },
      });
      return;
    }

    // 新截图必须转成 attachment：原版让模型 read_file 读图片路径，
    // Harness 的模型读不了图片文件，只能接收图片附件。
    this.pendingPlannerImages = undefined;
    if (source === 'screen' && imagePath) {
      const attachments = this.ctx.get('attachments');
      if (!attachments || typeof attachments.saveImages !== 'function') {
        this.server?.broadcast({ type: 'agent_event', event: { type: 'vision_guard', code: 'missing-tool' } });
        return;
      }
      try {
        this.pendingPlannerImages = await attachments.saveImages([
          {
            data: readFileSync(imagePath),
            mediaType: mediaTypeFor(imagePath),
            name: path.basename(imagePath),
          },
        ]);
      } catch (error) {
        this.server?.broadcast({
          type: 'planner_state',
          planner: { busy: false, lastError: `读取截图失败：${error?.message ?? error}` },
        });
        return;
      }
    }

    // 反幻觉过滤用的上下文：纯文字输入时以用户原话为依据。
    this.plannerEvidence = source === 'screen' ? undefined : [text];
    this.plannerTargetDate = targetDate;

    try {
      // 原版 ingest 自己管理 busy 状态、提示词、合并与广播。
      const bridge = await this.ensurePlannerBridge();
      await bridge.ingest({
        source,
        text,
        imagePath,
        targetDate,
        model,
      });
    } catch (error) {
      this.server?.broadcast({
        type: 'planner_state',
        planner: { busy: false, busyMessage: '', lastError: String(error?.message ?? error) },
      });
    } finally {
      this.pendingPlannerImages = undefined;
    }
  }

  /**
   * 原版把「截图路径（请读取并提取…）」写进提示词。
   * Harness 里图是附件，模型读不了文件，所以这一行要换成附件说明。
   *
   * @param {string} prompt
   * @param {boolean} hasImages
   * @returns {string}
   */
  adaptPromptForAttachments(prompt, hasImages) {
    if (!hasImages) return prompt;
    return String(prompt).replace(
      /截图路径（请读取并提取日程\/提醒\/课表）：[^\n]*/g,
      '截图已作为图片随本消息附上，请直接观察画面提取日程（无需读取任何文件）。',
    );
  }

  /**
   * 反幻觉过滤器：原版 trust the model，这里按要求加一道硬校验。
   *
   * 只改模型输出的 JSON 内容（丢掉编造的时间/标题），
   * 之后仍然交给原版 `onComplete` 走它自己的解析与合并流程。
   *
   * @param {string} content - 模型原始输出
   * @returns {string}
   */
  filterPlannerHallucination(content) {
    const raw = String(content ?? '');
    this.plannerFilterReport = undefined;
    try {
      // 从输出里取出 json 代码块
      const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const jsonText = fenced?.[1]?.trim() ?? '';
      const start = jsonText.indexOf('{');
      const end = jsonText.lastIndexOf('}');
      if (start === -1 || end <= start) return raw;

      const parsed = JSON.parse(jsonText.slice(start, end + 1));
      const list = Array.isArray(parsed.upsert)
        ? parsed.upsert
        : Array.isArray(parsed.items)
          ? parsed.items
          : null;
      if (!list) return raw;

      const { accepted, rejected } = sanitizePlannerItems(list, {
        evidence: this.plannerEvidence,
        targetDate: this.plannerTargetDate ?? '',
      });

      if (rejected.length > 0) {
        this.plannerFilterReport = {
          rejectedCount: rejected.length,
          rejectedReason: rejected.map((r) => `${r.title}：${r.reason}`).join('；'),
        };
      }
      if (accepted.length === 0 && list.length > 0) {
        // 全部被拦下：告诉用户模型编了什么，同时给出空补丁。
        return `\`\`\`json\n${JSON.stringify({ summary: '未发现可确认的时间安排', upsert: [], removeIds: [] })}\n\`\`\``;
      }

      const patched = { ...parsed, upsert: accepted };
      delete patched.items;
      return `\`\`\`json\n${JSON.stringify(patched)}\n\`\`\``;
    } catch {
      // 解析失败就原样放行，交给原版的降级逻辑处理。
      return raw;
    }
  }

  /**
   * 备忘录轮的收尾：交给原版 job 的 onComplete。
   *
   * 原版 `planner-bridge` 的 `onComplete` 会自己解析补丁、合并 planner.json、
   * 广播状态并弹通知。这里只负责把 Harness 的轮次结果投递给它。
   *
   * @param {{ id: string, text: string, sessionId?: string, model?: string }} turn
   */
  finishPlannerTurn(turn) {
    appendFileSync(
      HELPER_LOG,
      `${new Date().toISOString()} [planner] finish id=${turn.id} ` +
        `raw=${JSON.stringify(String(turn.text ?? "").slice(0, 300))}\n`,
    );
    this.sessionHub.__finishJob(turn);
    this.plannerEvidence = undefined;
    this.plannerTargetDate = undefined;
  }

  /**
   * 当前接管方案。
   *
   * 由接管 deck 通过 `takeover_state` 消息推送上来（`scheme: 'uia' | 'mouse'`）。
   * 接管工具族用它决定是否允许物理鼠标类命令、是否给 CLI 加 `--headed`。
   *
   * @returns {'uia' | 'mouse'}
   */
  getScheme() {
    return this.takeoverState?.scheme === 'mouse' ? 'mouse' : 'uia';
  }

  /**
   * 模型切换。
   *
   * 与原版的差异：原版 `setConfig()` 只改内存变量（agentapi 每轮用 `--model` 指定），
   * 不可能失败；DSH 的模型是会话级的，必须走 `selectModel()`，因此可能失败。
   *
   * 失败处理原则：**绝不能把 error 状态永久留在胶囊上**。
   * 之前失败时广播一次 `status: error` 就再无人清除，胶囊会一直挂着
   * 「切换模型失败」，看起来像插件坏了。现在改为记日志 + 回退到真实模型
   * + 弹一条会自己消失的通知。
   */
  async onSetConfig(message) {
    const model = String(message?.model ?? '');
    if (!model) return;
    const provider = String(message?.provider ?? this.defaultProvider());

    try {
      const sessionId = await this.runtime.ensureSession(false, this.saved.conversationId);
      await this.ctx.sessionController.selectModel({ sessionId, provider, model });
      // 只有真正成功才记住这个偏好
      this.prefsModel = model;
      this.saved = { ...this.saved, modelId: model };
      writeJson(this.sessionFile, this.saved);
      appendFileSync(HELPER_LOG, `${new Date().toISOString()} [model] 已切换 model=${model} provider=${provider}\n`);
    } catch (error) {
      const detail = String(error?.message ?? error);
      appendFileSync(
        HELPER_LOG,
        `${new Date().toISOString()} [model] 切换失败 model=${model} provider=${provider}: ${detail}\n`,
      );
      // 丢弃无效偏好，回到 DSH 的真实默认
      this.prefsModel = undefined;
      const real = this.currentSelection();
      // 把胶囊从 error 状态救回来（idle 会重新显示模型名）
      this.server?.broadcast({ type: 'status', payload: { status: 'idle', label: '', detail: '' } });
      // 用会自己消失的通知告知用户，而不是留一条永久错误
      this.server?.broadcast({
        type: 'notify',
        payload: {
          title: '模型未切换',
          message: `「${model}」在当前环境不可用，已保持 ${real?.model ?? '默认模型'}`,
          type: 'warning',
          durationMs: 4000,
        },
      });
    }
  }

  defaultProvider() {
    try {
      const current = this.ctx.get('agentDefaultModel')?.currentSelection?.();
      if (current?.provider) return String(current.provider);
    } catch {
      /* 可选服务 */
    }
    return 'deepseek-account';
  }

  /**
   * 当前模型选择：优先用户在本岛内选过的，否则用 Harness 的默认模型。
   * @returns {{ provider?: string, model?: string, reasoningEffort?: string } | undefined}
   */
  currentSelection() {
    if (this.prefsModel) {
      return { provider: this.defaultProvider(), model: this.prefsModel };
    }
    try {
      const current = this.ctx.get('agentDefaultModel')?.currentSelection?.();
      if (current?.model) return current;
    } catch {
      /* 可选服务 */
    }
    return undefined;
  }

  /** 对应原 `auth_ok` 首帧：把会话、模型与就绪状态交给前端。 */
  /**
   * 对应原版 createControlSocketServer 的 `sendToHelper({ type: 'auth_ok', ...getAuthSnapshot() })`。
   *
   * 【关键】原版的 auth_ok 里带 planner 快照，helper 收到后会：
   *   plannerState = msg.planner; plannerWindowManager.syncState(...);
   * 并把它转给渲染层。少了 planner 字段，helper 就永远停在初始空状态，
   * 重启后备忘录看起来是空的（实际数据仍在 planner.json）。
   */
  /**
   * 列出本环境真实可用的模型，供前端渲染模型选择器。
   *
   * 前端 `index.html` 里原本硬编码了原工程的三个模型
   * （`deepseek-hydrogen` / `deepseek-neon` / `deepseek-carbon`）。
   * 那些 id 在 DSH 里并不存在，用户点选必然触发
   * `Select an available model before sending a message`。
   *
   * 这里不再猜 DSH 的目录服务形态，只取「DSH 实际在用的那个选择」，
   * 保证列出来的每一项都能真正选中。
   *
   * @returns {Array<{ id: string, provider: string, short: string, name: string }>}
   */
  listAvailableModels() {
    const out = [];
    const seen = new Set();
    const add = (provider, model) => {
      const id = String(model ?? '').trim();
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push({
        id,
        provider: String(provider ?? ''),
        short: shortModelLabel(id),
        name: fullModelLabel(id),
      });
    };

    try {
      const current = this.ctx.get('agentDefaultModel')?.currentSelection?.();
      if (current?.model) add(current.provider, current.model);
    } catch {
      /* 服务缺失时走兜底 */
    }
    // 兜底至少给出一项，避免前端拿到空列表
    add(this.defaultProvider(), defaultModel());
    return out;
  }

  async sendBootstrap() {
    const selection = this.currentSelection();

    // 从磁盘读一次备忘录快照（原版 getAuthSnapshot 里的 planner: plannerBridge.getSnapshot()）。
    let planner;
    try {
      const bridge = await this.ensurePlannerBridge();
      planner = bridge.getSnapshot();
      // 原版会把 alwaysShowWindow 持久化并据此自动开窗，这里同步一次。
      if (planner?.alwaysShowWindow) {
        this.config.alwaysShowWindow = true;
      }
    } catch (error) {
      console.error(`dsh-island: 读取备忘录快照失败 ${error?.message ?? error}`);
    }

    this.server?.broadcast({
      type: 'auth_ok',
      agentApiReady: this.runtime.healthCheck(),
      activeModel: this.prefsModel ?? selection?.model ?? defaultModel(),
      activeMode: 'chat',
      interactionMode: this.interactionMode,
      conversationId: this.runtime.unified.sessionId,
      // 真实模型清单：前端据此渲染选择器，不再用写死的原工程模型名
      models: this.listAvailableModels(),
      ...(planner ? { planner } : {}),
      ...(this.lastStatusPayload ? { state: this.lastStatusPayload } : {}),
    });
  }

  rememberSession(sessionId) {
    if (this.saved.conversationId === sessionId) return;
    // 只换会话 id，不能整对象覆盖——否则 saved.modelId 会被一起抹掉，
    // getRuntimeSnapshot().model 之后永远取不到模型（原版是 {...saved, conversationId}）。
    this.saved = { ...this.saved, conversationId: sessionId };
    writeJson(this.sessionFile, this.saved);
  }
}

function defaultModel() {
  return 'deepseek-flash';
}

/**
 * 模型 id → 胶囊上用短名。
 * `deepseek-flash` → `Flash`
 * @param {string} id
 * @returns {string}
 */
function shortModelLabel(id) {
  const tail = String(id ?? '').split(/[-_/]/).filter(Boolean).pop() ?? '';
  if (!tail) return String(id ?? '');
  return tail.charAt(0).toUpperCase() + tail.slice(1);
}

/**
 * 模型 id → 选择器里的完整名。
 * `deepseek-flash` → `DeepSeek Flash`
 * @param {string} id
 * @returns {string}
 */
function fullModelLabel(id) {
  const raw = String(id ?? '').trim();
  if (!raw) return '';
  return raw
    .split(/[-_/]/)
    .filter(Boolean)
    .map((part) => {
      if (/^deepseek$/i.test(part)) return 'DeepSeek';
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

/** 电脑接管提示词：原样保留双方案分派，只换工具族。 */
function buildTakeoverPrompt({ text, takeover }) {
  const isMouse = takeover?.scheme === 'mouse';
  const targets = Array.isArray(takeover?.targets) ? takeover.targets : [];
  const serverName = isMouse ? 'agent-desktop-headed' : 'agent-desktop';
  const schemeLabel = isMouse
    ? `鼠标接管（单窗物理键鼠）：ServerName="${serverName}"`
    : `无障碍接管（后台多窗 UIA 零抢焦点）：ServerName="${serverName}"`;
  const targetLines =
    targets.length > 0
      ? targets.map((t, i) => {
          const winId = t?.hwnd ? `w-${t.hwnd}` : String(t?.id || '').startsWith('w-') ? t.id : '';
          const idTag = winId ? ` [window_id="${winId}"]` : '';
          return `  ${i + 1}. ${t?.title || t?.shortName || t?.id || '未命名窗口'}${idTag}`;
        })
      : ['  （未指定窗口，先调 desktop_list_windows {} 获取）'];

  return [
    '[Skill:island-takeover · 极速直连模式] 目标 ≤3 轮完成，严禁调用 run_command("agent-desktop.cmd")。',
    `方案：${schemeLabel}`,
    '选定目标窗口：',
    ...targetLines,
    '极速执行铁律：',
    '1. 全部桌面操作通过 call_mcp_tool(ServerName, ToolName, Arguments) 执行；无需再 read_file 读取 SKILL.md。',
    '2. 默认禁止 desktop_screenshot（截屏+读图极慢且易 DPI 偏位）：一律先用 desktop_find({ window_id, text/name/role, limit: 5 }) 或浅层 desktop_snapshot({ window_id, interactive_only: true, compact: true, max_depth: 6, include_bounds: true }) 直接取 ref_id 与绝对屏幕坐标 bounds；仅在 UIA 返回 0 匹配（纯自绘/游戏画面）时才截屏，点击后禁止例行截屏复验。',
    `3. 有 ref_id 优先用 desktop_click / desktop_double_click / desktop_set_value；若 desktop_find 命中但 ref_id 为 null（如文字标签/卡片子节点），直接用其绝对 bounds { x, y, width, height } 算出中心点 xy="\${Math.round(x+width/2)},\${Math.round(y+height/2)}" 调 desktop_mouse_click（必要时 count: 2 双击）。`,
    `4. ${isMouse ? '首轮请并行调用 desktop_focus_window + desktop_find/snapshot；' : '勿随意 focus 抢焦点；'}连续确定性动作合并用 desktop_batch({ commands_json, stop_on_error: true })；动作已返回 succeeded/delivered_verified 直接结束并中文简短汇报，禁做冗余复验。`,
    `用户指令：${text}`,
  ].join('\n');
}

/**
 * 判断一个路径是不是图片。
 *
 * 注意不能拿 `mediaTypeFor()` 反推：它对未知扩展名默认返回 image/jpeg，
 * 用它判断会把 txt/pdf 全当成图片。
 * @param {string} filePath
 * @returns {boolean}
 */
function isImageFile(filePath) {
  return /\.(png|jpe?g|webp|gif)$/i.test(String(filePath ?? ''));
}

/**
 * 由文件扩展名推断图片媒体类型。附件服务只接受它声明支持的几种。
 * @param {string} filePath
 * @returns {string}
 */
function mediaTypeFor(filePath) {
  const ext = path.extname(String(filePath)).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

/**
 * 识屏提示词。
 *
 * 识屏时图片作为 image 块随消息一起发出，模型直接看图，无需读文件路径。
 * 输出契约来自原项目 `src/skills/island-screen-sense/SKILL.md`，
 * 这里直接贴正文，不再手抄一份简化版——原版对「3~4 项」「严禁臆测」
 * 「优先给 planner 选项」都有明确要求，漏一条就会退化成泛泛而谈。
 * @returns {string}
 */
function buildScreenSensePrompt() {
  const skill = readSkill('island-screen-sense');
  const lines = [];
  if (skill) lines.push(`[技能规范 island-screen-sense]\n${skill}\n`);
  lines.push('当前屏幕截图已作为图片随本消息附带，请直接观察画面，无需读取文件路径。');
  return lines.join('\n');
}
