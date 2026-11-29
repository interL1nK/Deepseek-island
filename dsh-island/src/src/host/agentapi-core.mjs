/**
 * @layer Host 宿主适配层（跨 Agent 移植必改入口）
 * @porting 移植到其他 Agent 平台（Claude Code / Codex / OpenAI API / 本地运行时）时，
 *          保持导出函数签名或改写为目标 Agent 的 SDK/CLI/HTTP 流式适配器即可，上层 UI 与窗口无需改动。
 *
 * Harness `agentapi` 内核适配层。
 * 负责安全定位并调用 `agentapi` CLI（不使用 `shell: true`），并通过字节偏移缓存增量解析会话 `transcript_full.jsonl`。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { BRAIN_ROOT, WORKSPACE_ROOT, hasAgentApiEnv } from '../shared/constants.mjs';

/**
 * 解析 Harness `agentapi` 可执行入口。
 * 优先使用原生 Sidecar 注入的 `HARNESS_AGENTAPI_EXE`，其次回退到默认安装路径。
 * @param {string[]} args
 */
export function resolveAgentApiInvocation(args) {
  if (process.env.HARNESS_AGENTAPI_EXE && fs.existsSync(process.env.HARNESS_AGENTAPI_EXE)) {
    return { cmd: process.env.HARNESS_AGENTAPI_EXE, args: ['agentapi', ...args] };
  }

  const defaultExe = path.join(
    os.homedir(),
    'AppData',
    'Local',
    'Programs',
    'harness',
    'resources',
    'bin',
    'language_server.exe'
  );
  if (fs.existsSync(defaultExe)) {
    return { cmd: defaultExe, args: ['agentapi', ...args] };
  }

  return { cmd: 'agentapi', args };
}

/**
 * 调用 `agentapi` CLI（严禁使用 `shell: true`，避免用户输入中的引号或命令注入风险）。
 * @param {string[]} args
 * @returns {Promise<object>}
 */
export function runAgentApi(args) {
  return new Promise((resolve, reject) => {
    const inv = resolveAgentApiInvocation(args);
    if (!hasAgentApiEnv()) {
      return reject(
        new Error(
          '当前为离线预览态，尚未绑定到Harness原生 Sidecar。请在 Harness 的插件/Sidecar 设置中启用「Deepseek Island」并绑定目标项目，即可免 Key 直连Harness对话。'
        )
      );
    }

    execFile(
      inv.cmd,
      inv.args,
      {
        cwd: WORKSPACE_ROOT,
        windowsHide: true,
        timeout: 25_000,
        maxBuffer: 4 * 1024 * 1024,
        env: process.env,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || stdout || err.message || '').trim();
          return reject(new Error(detail || 'agentapi 调用失败'));
        }
        const out = String(stdout || '').trim();
        try {
          resolve(JSON.parse(out));
        } catch {
          resolve({ raw: out });
        }
      }
    );
  });
}

const transcriptCache = new Map();
const MAX_CACHED_STEPS = 80;

function slimTranscriptStep(step) {
  if (!step || typeof step !== 'object') return null;
  const slim = {
    step_index: Number(step.step_index) || 0,
    type: step.type,
  };
  if (step.status !== undefined) slim.status = step.status;
  if (step.model) slim.model = step.model;
  if (typeof step.thinking === 'string' && step.thinking) slim.thinking = step.thinking;
  if (typeof step.content === 'string' && step.content) slim.content = step.content;
  if (Array.isArray(step.tool_calls) && step.tool_calls.length > 0) {
    slim.tool_calls = step.tool_calls
      .filter((tc) => tc && tc.name)
      .map((tc) => {
        const rawTool = tc.args?.ToolName;
        const mcpTool = typeof rawTool === 'string' ? rawTool.replace(/^"|"$/g, '').trim() : '';
        return { name: mcpTool || tc.name };
      });
  }
  if (step.input_tokens) slim.input_tokens = step.input_tokens;
  if (step.output_tokens) slim.output_tokens = step.output_tokens;
  if (step.cache_read_tokens) slim.cache_read_tokens = step.cache_read_tokens;
  if (step.error) slim.error = step.error;
  return slim;
}

/**
 * 清理指定会话（或全部会话）的 transcript 增量读取缓存。
 * @param {string} [conversationId]
 */
export function clearTranscriptCache(conversationId) {
  if (!conversationId) {
    transcriptCache.clear();
    return;
  }
  const prefix = path.join(BRAIN_ROOT, conversationId);
  for (const key of transcriptCache.keys()) {
    if (key.startsWith(prefix)) {
      transcriptCache.delete(key);
    }
  }
}

/**
 * 回合结束后裁剪指定会话内存中的步骤缓存，仅保留字节偏移量与最大 step_index 供下次零开销续读。
 * @param {string} conversationId
 */
export function trimTranscriptCache(conversationId) {
  if (!conversationId) return;
  const prefix = path.join(BRAIN_ROOT, conversationId);
  for (const [key, entry] of transcriptCache.entries()) {
    if (key.startsWith(prefix) && entry) {
      entry.steps = [];
    }
  }
}

function resolveTranscriptPath(conversationId) {
  if (!conversationId) return null;
  const logsDir = path.join(BRAIN_ROOT, conversationId, '.system_generated', 'logs');
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  const compactPath = path.join(logsDir, 'transcript.jsonl');
  return fs.existsSync(fullPath)
    ? fullPath
    : fs.existsSync(compactPath)
    ? compactPath
    : null;
}

function syncTranscriptCache(conversationId) {
  const targetPath = resolveTranscriptPath(conversationId);
  if (!targetPath) return { steps: [], maxStepIndex: -1 };

  try {
    const stat = fs.statSync(targetPath);
    const cached = transcriptCache.get(targetPath);

    if (cached && stat.size === cached.size && stat.mtimeMs === cached.mtimeMs) {
      return { steps: cached.steps, maxStepIndex: cached.maxStepIndex };
    }

    let offset = 0;
    let partialLine = '';
    let steps = [];
    let maxStepIndex = -1;

    if (cached && stat.size >= cached.offset) {
      offset = cached.offset;
      partialLine = cached.partialLine;
      steps = cached.steps;
      maxStepIndex = cached.maxStepIndex;
    }

    const bytesToRead = stat.size - offset;
    if (bytesToRead <= 0) {
      transcriptCache.set(targetPath, {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        offset: stat.size,
        partialLine,
        steps,
        maxStepIndex,
      });
      return { steps, maxStepIndex };
    }

    const buf = Buffer.allocUnsafe(bytesToRead);
    const fd = fs.openSync(targetPath, 'r');
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, buf, 0, bytesToRead, offset);
    } finally {
      fs.closeSync(fd);
    }

    const chunkStr = partialLine + buf.toString('utf8', 0, bytesRead);
    const endsWithNewline = chunkStr.endsWith('\n');
    const lines = chunkStr.split(/\r?\n/);
    let nextPartial = endsWithNewline ? '' : (lines.pop() ?? '');

    const pushParsedLine = (jsonLine) => {
      const parsed = JSON.parse(jsonLine);
      const slim = slimTranscriptStep(parsed);
      if (slim) {
        if (slim.step_index > maxStepIndex) maxStepIndex = slim.step_index;
        steps.push(slim);
      }
    };

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      try {
        pushParsedLine(trimmed);
      } catch {
        // 忽略异常脏行，确保不中断后续完整事件
      }
    }

    if (!endsWithNewline && nextPartial.trim()) {
      try {
        pushParsedLine(nextPartial.trim());
        nextPartial = '';
      } catch {
        // 半行写入中，保留至下次轮询字节续接补全
      }
    }

    if (steps.length > MAX_CACHED_STEPS) {
      steps.splice(0, steps.length - MAX_CACHED_STEPS);
    }

    transcriptCache.set(targetPath, {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      offset: offset + bytesRead,
      partialLine: nextPartial,
      steps,
      maxStepIndex,
    });
    return { steps, maxStepIndex };
  } catch {
    return { steps: [], maxStepIndex: -1 };
  }
}

/**
 * 增量读取指定 Harness 会话的轻量化 transcript 步骤流（基于文件字节偏移缓存 + 最多保留最近 80 步）。
 * 文件未增长时直接返回缓存数组；增长时仅读取新增字节段，避免高频率轮询重复全量解析。
 * @param {string} conversationId
 * @returns {Array<object>}
 */
export function readTranscriptSteps(conversationId) {
  return syncTranscriptCache(conversationId).steps;
}

/**
 * 获取指定 Harness 会话当前已知的最大 `step_index`（无记录时返回 `-1`）。
 * @param {string} conversationId
 * @returns {number}
 */
export function getLatestStepIndex(conversationId) {
  return syncTranscriptCache(conversationId).maxStepIndex;
}
