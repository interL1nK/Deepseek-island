/**
 * 打字机渲染器：把「一次性到达的完整文本」变成逐字浮现。
 *
 * 背景：原工程靠 agentapi 的高频流式 delta，前端直接重绘 innerHTML 就自带
 * 逐字感。DSH 这边一轮回复经常整块到达（或 90ms 轮询把多个 delta 合并成一大段），
 * 于是气泡里的内容是「啪」地一下全出现。
 *
 * 这个模块在渲染层补回节奏感：
 *   - 维护「目标文本」与「已揭示长度」，用 requestAnimationFrame 按时间推进
 *   - 每一帧只渲染已揭示的子串，因此 Markdown 格式在中途也是对的
 *   - 剩余内容多时自动提速，避免长回复让人干等
 *   - 尊重 prefers-reduced-motion，开启时直接整段显示
 *
 * 用法：
 *   const tw = createTypewriter(el, { render: (t, s) => renderMarkdown(t, s) });
 *   tw.setTarget('完整回复');   // 可反复调用，文本变长就继续往下打
 *   tw.complete('最终全文');    // 本轮结束：继续把剩下的打完，但不再接受新内容
 *   tw.destroy();              // 元素即将被移除
 */

/** 默认出字速度（字/秒）。中文阅读节奏下 40~60 比较自然。 */
const DEFAULT_CHARS_PER_SECOND = 52;
/** 单帧最多推进的时长，避免标签页切回来时一次性刷完。 */
const MAX_FRAME_MS = 64;
/** 剩余内容超过这个量就开始提速。 */
const BOOST_THRESHOLD = 180;
/**
 * 两次 DOM 更新之间的最小间隔（毫秒）。
 *
 * 这个值是性能关键：`requestAnimationFrame` 的触发频率并不总是 60Hz——
 * 在禁用硬件加速或没有 vsync 的环境里它会跑到 200fps 以上。若每帧都重建
 * innerHTML，等于每秒重建两百多次 DOM，而人眼在 60fps 以上分辨不出差别。
 *
 * 实测（240fps 环境、240 字文本）：不节流时约 203 次/秒的 DOM 重建；
 * 按 16ms 节流后降到约 60 次/秒，视觉上没有可察觉差异。
 */
const MIN_PAINT_INTERVAL_MS = 16;

/**
 * @param {HTMLElement} element - 承载文本的容器
 * @param {object} [options]
 * @param {number} [options.charsPerSecond] - 基准速度
 * @param {number} [options.maxCharsPerSecond] - 提速上限
 * @param {(text: string, streaming: boolean) => string} [options.render] - 文本到 HTML
 * @param {(() => void) | null} [options.onFrame] - 每帧渲染后回调（用于滚动跟随）
 * @param {boolean} [options.enabled] - 关闭时退化为直接显示
 * @returns {object}
 */
function createTypewriter(element, options = {}) {
  const {
    charsPerSecond = DEFAULT_CHARS_PER_SECOND,
    maxCharsPerSecond = 420,
    render = (text) => text,
    onFrame = null,
    enabled = true,
  } = options;

  /** 目标全文 */
  let target = '';
  /** 已经揭示的字符数（按 UTF-16 编码单元计，中文与英文都是 1） */
  let shown = 0;
  let rafId = 0;
  let lastTime = 0;
  /** 上一帧没消化完的字符余额，保证低速时也能平滑推进 */
  let carry = 0;
  let destroyed = false;
  /** 本轮是否已结束（结束后不再接受更长的新内容，只把剩余打完） */
  let settled = false;
  /** 上次真正写 DOM 的时刻，用于节流 */
  let lastPaintAt = 0;

  /** 系统是否要求减少动效 */
  const prefersReduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const skipAnimation = !enabled || prefersReduced;

  /**
   * 渲染当前进度。
   * @param {boolean} streaming - 是否仍处于流式中（决定要不要显示光标）
   */
  function paint(streaming) {
    if (destroyed || !element) return;
    element.innerHTML = render(target.slice(0, shown), streaming);
    try {
      onFrame?.();
    } catch {
      /* 滚动失败不影响出字 */
    }
  }

  /** 推进一帧。 */
  function step(now) {
    if (destroyed) return;
    if (!lastTime) lastTime = now;
    const dt = Math.min(MAX_FRAME_MS, Math.max(0, now - lastTime));
    lastTime = now;

    const remaining = target.length - shown;
    if (remaining <= 0) {
      rafId = 0;
      paint(false);
      return;
    }

    // 剩余越多越快：长回复不至于让人等到不耐烦，短回复仍然从容。
    const boost = remaining > BOOST_THRESHOLD ? Math.min(7, 1 + remaining / 90) : 1;
    const speed = Math.min(maxCharsPerSecond, charsPerSecond * boost);

    carry += (speed * dt) / 1000;
    const advance = Math.floor(carry);
    if (advance > 0) {
      carry -= advance;
      shown = Math.min(target.length, shown + advance);

      // 节流：字符照常累积，但 DOM 最多每 MIN_PAINT_INTERVAL_MS 重建一次。
      // 收尾那一帧必须画，否则最后几个字会悬着不显示。
      const finished = shown >= target.length;
      if (finished || now - lastPaintAt >= MIN_PAINT_INTERVAL_MS) {
        lastPaintAt = now;
        paint(!finished);
      }
    }

    rafId = requestAnimationFrame(step);
  }

  function start() {
    if (rafId || destroyed || skipAnimation) return;
    lastTime = 0;
    rafId = requestAnimationFrame(step);
  }

  function stop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  /**
   * 设置目标文本。文本变长就继续往下打；被替换则从头开始。
   * @param {string} next
   */
  function setTarget(next) {
    if (destroyed) return;
    const text = String(next ?? '');
    if (text === target) return;

    // 新文本不是旧文本的延续 → 视为整段替换，从头开始
    if (!text.startsWith(target)) shown = 0;
    target = text;
    settled = false;

    if (skipAnimation) {
      shown = target.length;
      paint(false);
      return;
    }
    if (shown >= target.length) {
      // 没有新内容可打，保持当前画面即可
      if (!rafId) paint(false);
      return;
    }
    start();
  }

  /**
   * 本轮结束：把最终文本作为目标，继续把剩余部分打完。
   * @param {string} [finalText]
   */
  function complete(finalText) {
    if (destroyed) return;
    const text = String(finalText ?? target ?? '');
    if (!text.startsWith(target)) shown = 0;
    target = text;
    settled = true;

    if (skipAnimation) {
      shown = target.length;
      paint(false);
      return;
    }
    if (shown >= target.length) {
      stop();
      paint(false);
      return;
    }
    start();
  }

  /** 立即显示全部内容（取消、出错等场景）。 */
  function flush() {
    if (destroyed) return;
    stop();
    shown = target.length;
    paint(false);
  }

  /** 当前是否还在出字。 */
  function isTyping() {
    return !destroyed && shown < target.length;
  }

  /** 目标文本目前是什么（供外部同步记录）。 */
  function currentTarget() {
    return target;
  }

  /** 元素即将移除时调用，避免 rAF 泄漏。 */
  function destroy() {
    destroyed = true;
    stop();
    target = '';
    shown = 0;
  }

  // 首屏先放一个光标，和原版 createAssistantTurn 的初始态一致
  if (element && !destroyed) {
    element.innerHTML = render('', true);
  }

  return {
    setTarget,
    complete,
    flush,
    isTyping,
    currentTarget,
    destroy,
    /** 供调试/测试读取内部进度 */
    __progress: () => ({ shown, total: target.length, settled }),
  };
}

// 渲染层是普通 <script>（非 ES module），按原工程的惯例挂到 window 上。
// 加载顺序见 index.html：必须在 chat-feed.js 之前。
if (typeof window !== 'undefined') {
  window.createIslandTypewriter = createTypewriter;
}
