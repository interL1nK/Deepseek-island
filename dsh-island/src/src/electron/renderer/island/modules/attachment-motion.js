/**
 * @layer 前端局部 FLIP 动效层（平台无关）
 * @porting 输入框附件卡片局部 FLIP 动画控制器。
 * - 坐标基准：以 `#composer-attachment-list` 左上角为局部坐标原点并消除祖先变换缩放，外壳弹簧伸缩时无需反向抵消；
 * - 曲线与时序：统一使用 `cubic-bezier(0.22, 1, 0.36, 1)`，入场 `420ms`（阶梯延迟 `delay + min(i,3)*18ms`）、重排 `520ms`、
 *   退场克隆 `.is-leaving` (`inert` + `aria-hidden`) 上浮 `5px` 淡出 `280ms` 后自毁。
 */
window.createComposerAttachmentMotion = function createComposerAttachmentMotion(list) {
  const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function capture() {
    const frames = new Map();
    if (reducedMotion.matches) return frames;
    const bounds = list.getBoundingClientRect();
    const width = parseFloat(getComputedStyle(list).width);
    const scale = (width && bounds.width / width) || 1;
    for (const card of list.querySelectorAll('[data-attachment-id]')) {
      const rect = card.getBoundingClientRect();
      frames.set(card.dataset.attachmentId, {
        card,
        x: (rect.left - bounds.left) / scale,
        y: (rect.top - bounds.top) / scale,
        width: rect.width / scale,
        height: rect.height / scale,
        opacity: Number(getComputedStyle(card).opacity),
      });
    }
    return frames;
  }

  function play(previous, { opening = false } = {}) {
    if (reducedMotion.matches) return;
    const target = capture();
    let entering = 0;

    for (const [id, frame] of target) {
      const old = previous.get(id);
      if (!old || opening) {
        frame.card.animate(
          [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }],
          { delay: (opening ? 90 : 24) + Math.min(entering++, 3) * 18, duration: 420, easing, fill: 'backwards' }
        );
        continue;
      }
      const dx = old.x - frame.x;
      const dy = old.y - frame.y;
      const moved = Math.max(Math.abs(dx), Math.abs(dy),
        Math.abs(old.width - frame.width), Math.abs(old.height - frame.height)) > 0.75;
      if (!moved && old.opacity >= 0.99) continue;
      frame.card.animate(
        [
          { opacity: old.opacity, transform: `translate(${dx}px, ${dy}px)`, width: `${old.width}px`, height: `${old.height}px` },
          { opacity: 1, transform: 'translate(0, 0)', width: '100%', height: '100%' },
        ],
        { duration: 520, easing }
      );
    }

    for (const [id, frame] of previous) {
      if (target.has(id) || frame.opacity <= 0.01 || opening) continue;
      const ghost = frame.card.cloneNode(true);
      ghost.classList.add('is-leaving');
      ghost.inert = true;
      ghost.setAttribute('aria-hidden', 'true');
      Object.assign(ghost.style, {
        left: `${frame.x}px`, top: `${frame.y}px`, width: `${frame.width}px`, height: `${frame.height}px`,
      });
      list.append(ghost);
      ghost.animate(
        [{ opacity: frame.opacity, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-5px)' }],
        { duration: 280, easing, fill: 'forwards' }
      ).onfinish = () => ghost.remove();
    }
  }

  return { capture, play };
};
