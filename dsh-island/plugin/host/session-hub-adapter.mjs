/**
 * 把原版 `src/host/session-hub.mjs` 的对外接口适配到 Harness 运行时。
 *
 * 初衷：移植不该重写原版逻辑。原版 `planner-bridge.mjs` / `agent-bridge.mjs`
 * 已经写好了「构造提示词 → 入队 → 等模型返回 → 回调」的完整流程，
 * 它们只依赖 sessionHub 的四个方法：
 *
 *   buildSkillHeader(skillName, extraHint, opts) -> string
 *   enqueueTurn(job)                             -> void
 *   getSnapshot()                                -> object
 *   resetSession() / cancelActiveTurn() / stopPolling() / setConfig()
 *
 * 本文件就是这四个方法的 Harness 实现，让原版桥接层原样跑起来。
 *
 * 与真正 session-hub 的差异只有一处，且是运行环境决定的：
 *   原版通过 `agentapi` 子进程轮询 transcript；这里走 Harness 的
 *   sessionController + 事件流。job 的回调时序保持一致。
 */
import path from 'node:path';
import { readFileSync } from 'node:fs';

import { BUNDLE_ROOT } from './paths.mjs';

/** 技能规范目录（与原项目 `src/skills/<name>/SKILL.md` 同构）。 */
const SKILLS_DIR = path.join(BUNDLE_ROOT, 'src', 'skills');

/**
 * 构造原版形状的 sessionHub。
 *
 * @param {object} options
 * @param {(request: object) => Promise<any>} options.submit - 把一轮送进 Harness
 * @param {(job: object) => void} [options.onJobQueued] - 排队时的通知钩子
 * @param {() => object} [options.getRuntimeSnapshot] - 运行时状态
 * @returns {object}
 */
export function createSessionHubAdapter({ submit, getRuntimeSnapshot, transformContent, takeImages }) {
  /** 已加载过技能的会话集合，对应原版 `session.loadedSkills`。 */
  const loadedSkills = new Set();
  /** 进行中的 job：turnId -> job。用于把 Harness 的 turn 结束映射回原版回调。 */
  const pendingJobs = new Map();

  /**
   * 原版 `buildSkillHeader` 的等价实现。
   *
   * 首次调用返回「请先读取技能规范 …」的指令，后续返回「沿用已加载规范」，
   * 语义与原版一致——只有一处替换：
   *
   * 原工程运行环境里读文件的工具叫 `read_file`，本环境（DSH）里叫 `read`。
   * 不改的话模型会去调一个不存在的工具，表现为「界面停在思考中、什么都不发生」。
   *
   * @param {string} skillName
   * @param {string} [extraFirstLoadHint]
   * @param {{ forceFirstLoad?: boolean | null }} [opts]
   * @returns {string}
   */
  function buildSkillHeader(skillName, extraFirstLoadHint = '', { forceFirstLoad = null } = {}) {
    const skillPath = path
      .join(SKILLS_DIR, skillName, 'SKILL.md')
      .replace(/\\/g, '/');

    const alreadyLoaded =
      typeof forceFirstLoad === 'boolean' ? !forceFirstLoad : loadedSkills.has(skillName);

    if (!alreadyLoaded) {
      loadedSkills.add(skillName);
      return `[Skill:${skillName}] 请先用 read 读取技能规范 ${skillPath}${extraFirstLoadHint}（本会话内后续自动沿用，无需重复读取）。`;
    }
    return `[Skill:${skillName}] 沿用已加载规范直接执行。`;
  }

  /**
   * 原版 `enqueueTurn` 的等价实现。
   *
   * 原版把 job 推进串行队列；这里直接交给 Harness 运行时（它自带串行队列，
   * 且已经处理了「忙时排队」）。job 的生命周期回调按原版时序触发。
   *
   * @param {object} job
   */
  function enqueueTurn(job) {
    if (!job || typeof job !== 'object') return;
    const turnId = String(job.turnId ?? `turn-${Date.now()}`);

    let prompt;
    try {
      // 原版把 isFirstSkillLoad 交给 buildPrompt，这里按 loadedSkills 推断。
      const isFirstSkillLoad = job.skillName ? !loadedSkills.has(job.skillName) : false;
      prompt = job.buildPrompt?.({ isFirstSkillLoad });
    } catch (error) {
      job.onError?.(`构造提示词失败：${error?.message ?? error}`);
      return;
    }

    pendingJobs.set(turnId, job);

    // 原版 onQueued 只在已有 activeTurn 时触发；Harness 运行时会在忙时返回 queued。
    //
    // 图像通道的差异：原版让模型 read_file 读取截图文件路径，因为 Harness
    // 能直接读图。Harness 里图片必须作为 attachment 随消息发出，所以在 submit
    // 时把调用方预先备好的图片一起带上。
    let images;
    try {
      images = takeImages?.();
    } catch {
      images = undefined;
    }

    void submit({
      id: turnId,
      kind: job.kind === 'planner' ? 'planner_ingest' : job.kind ?? 'chat',
      prompt: String(prompt ?? ''),
      images,
      model: job.model ?? '',
      mode: job.mode === 'task' ? 'task' : 'chat',
      isolated: Boolean(job.isolated),
    }).catch((error) => {
      pendingJobs.delete(turnId);
      job.onError?.(error?.message ?? String(error));
    });
  }

  /**
   * 轮末：把 Harness 的一轮结果交回原版 job 的 onComplete。
   *
   * @param {{ id: string, text: string, sessionId?: string, model?: string }} turn
   */
  function finishJob(turn) {
    const job = pendingJobs.get(turn.id);
    if (!job) return;
    pendingJobs.delete(turn.id);

    // 可选的输出过滤：反幻觉校验这类原版没有、但移植方要求的能力，
    // 在这里对模型原文做一次改写，之后仍交给原版 onComplete 处理。
    // 注意：过滤器只处理 content 字符串本身，不介入合并逻辑。
    let content = turn.text ?? '';
    if (typeof transformContent === 'function') {
      try {
        content = transformContent(content, turn) ?? content;
      } catch {
        /* 过滤失败就按原样交给原版 */
      }
    }

    try {
      job.onComplete?.({
        content,
        conversationId: turn.sessionId,
        modelId: turn.model,
        model: turn.model,
        usage: undefined,
      });
    } catch (error) {
      job.onError?.(`处理模型结果失败：${error?.message ?? error}`);
    }
  }

  /**
   * 轮失败：交回 onError。
   * @param {string} turnId
   * @param {string} message
   */
  function failJob(turnId, message) {
    const job = pendingJobs.get(String(turnId));
    if (!job) return;
    pendingJobs.delete(String(turnId));
    job.onError?.(message);
  }

  /**
   * 原版 `cancelActiveTurn` / `resetSession` 的等价实现。
   * @param {boolean} [dropQueue]
   */
  function cancelAll(dropQueue = false) {
    for (const [turnId, job] of pendingJobs) {
      if (dropQueue) job.onCancel?.();
      pendingJobs.delete(turnId);
    }
    if (!dropQueue) {
      for (const job of pendingJobs.values()) job.onCancel?.();
      pendingJobs.clear();
    }
  }

  /** 原版 `getSnapshot` 的等价实现。 */
  function getSnapshot() {
    const runtime = getRuntimeSnapshot?.() ?? {};
    return {
      activeModel: runtime.model ?? '',
      activeMode: runtime.mode ?? 'chat',
      activeConversationId: runtime.sessionId,
      unifiedConversationId: runtime.sessionId,
      taskConversationId: runtime.taskSessionId,
      loadedSkills: [...loadedSkills],
      agentBusy: Boolean(runtime.busy),
      queueLength: Number(runtime.queueLength) || 0,
    };
  }

  /** 读取技能正文（供需要内联提示词的调用方使用）。 */
  function readSkillText(skillName) {
    try {
      return readFileSync(path.join(SKILLS_DIR, skillName, 'SKILL.md'), 'utf8')
        .replace(/^---[\s\S]*?---\s*/, '')
        .trim();
    } catch {
      return '';
    }
  }

  return {
    buildSkillHeader,
    enqueueTurn,
    getSnapshot,
    resetSession: () => cancelAll(true),
    cancelActiveTurn: () => cancelAll(false),
    stopPolling: () => {},
    setConfig: () => {},
    // 移植侧扩展：把 Harness 轮次结果交回原版 job
    __finishJob: finishJob,
    __failJob: failJob,
    __readSkillText: readSkillText,
    __hasPending: (turnId) => pendingJobs.has(String(turnId)),
  };
}
