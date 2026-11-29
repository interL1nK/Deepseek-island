/**
 * @layer 前端局部动效层（平台无关）
 * @porting 文件托盘（File Shelf）内容局部 FLIP 与交互微弹动画控制器，窗口整体开合仍由 `subpanel-motion.js` 独立驱动。
 * - 统一缓动：`cubic-bezier(0.22, 1, 0.36, 1)`；
 * - 动作时序：入场 `390ms`（交错延迟 `20ms` 上限 5 项）、重排 `430ms`、退场 ghost `270ms`（上移 `6px` + 缩放 `0.975`）；
 * - 选中脉冲：`selection()` 使用关键帧 `scale(1 -> 1.022 / 0.987 @ offset 0.43 -> 1)`（`320ms`，交错 `17ms`）；
 *   清空退场 `clearGrid()` `245ms`，空态显现 `revealEmpty()` `420ms`（`cubic-bezier(0.32, 0.72, 0.24, 1)`）。
 */
window.createShelfMotion = function createShelfMotion({ body, list, emptyButton, layer }) {
  const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const selectionAnimations = new WeakMap();
  const emptyKey = Symbol('empty');

  function capture(visibleOnly = true) {
    const frames = new Map();
    if (reducedMotion.matches) return frames;
    const bounds = body.getBoundingClientRect();
    const scale = bounds.width / body.offsetWidth || 1;
    const entries = list.children.length
      ? Array.from(list.children, row => [row.dataset.itemId, row])
      : [[emptyKey, emptyButton]];
    for (const [id, el] of entries) {
      const rect = el.getBoundingClientRect();
      const visible = rect.bottom > bounds.top && rect.top < bounds.bottom;
      if (!rect.width || (visibleOnly && !visible)) continue;
      frames.set(id, {
        el,
        visible,
        x: (rect.left - bounds.left) / scale,
        y: (rect.top - bounds.top) / scale,
        width: rect.width / scale,
        height: rect.height / scale,
        opacity: Number(getComputedStyle(el).opacity),
      });
    }
    return frames;
  }

  function play(previous) {
    layer.replaceChildren();
    if (reducedMotion.matches) return;
    const next = capture(false);
    let entering = 0;
    let leaving = 0;
    for (const [id, frame] of next) {
      const old = previous.get(id);
      if (!old) {
        if (!frame.visible) continue;
        frame.el.animate(
          [{ opacity: 0, translate: '0 8px' }, { opacity: frame.opacity, translate: 'none' }],
          {
            duration: 390,
            delay: id === emptyKey ? 145 : (previous.has(emptyKey) ? 65 : 24) + Math.min(entering++, 5) * 20,
            easing,
            fill: 'backwards',
          }
        );
        continue;
      }
      const dx = old.x - frame.x;
      const dy = old.y - frame.y;
      if (Math.hypot(dx, dy) < 0.75 && Math.abs(old.opacity - frame.opacity) < 0.05) continue;
      frame.el.animate(
        [{ translate: `${dx}px ${dy}px`, opacity: old.opacity }, { translate: 'none', opacity: frame.opacity }],
        { duration: 430, easing }
      );
    }

    for (const [id, frame] of previous) {
      if (next.has(id) || frame.opacity < 0.02) continue;
      const ghost = frame.el.cloneNode(true);
      ghost.removeAttribute('id');
      ghost.inert = true;
      ghost.classList.add('shelf-motion-ghost');
      Object.assign(ghost.style, {
        left: `${frame.x + body.scrollLeft}px`,
        top: `${frame.y + body.scrollTop}px`,
        width: `${frame.width}px`,
        height: `${frame.height}px`,
      });
      layer.append(ghost);
      ghost.animate(
        [{ opacity: frame.opacity, translate: 'none', scale: 1 }, { opacity: 0, translate: '0 -6px', scale: 0.975 }],
        { duration: 270, delay: Math.min(leaving++, 5) * 14, easing, fill: 'both' }
      ).onfinish = () => ghost.remove();
    }
  }

  function selection(rows, selecting) {
    if (reducedMotion.matches) return;
    const visible = new Set([...capture().values()].map(frame => frame.el));
    let index = 0;
    for (const row of rows) {
      const previous = selectionAnimations.get(row);
      const startScale = getComputedStyle(row).scale;
      previous?.cancel();
      if (!visible.has(row)) continue;
      const animation = row.animate(
        [{ scale: startScale }, { scale: selecting ? 1.022 : 0.987, offset: 0.43 }, { scale: 1 }],
        { duration: 320, delay: Math.min(index++, 6) * 17, easing, fill: 'backwards' }
      );
      selectionAnimations.set(row, animation);
    }
  }

  function feedback(button) {
    if (reducedMotion.matches) return;
    button.animate([{ scale: 0.94 }, { scale: 1.025, offset: 0.44 }, { scale: 1 }], { duration: 290, easing });
  }

  function clearGrid() {
    if (reducedMotion.matches) return null;
    return list.animate(
      [{ opacity: 1, translate: 'none' }, { opacity: 0, translate: '0 -4px' }],
      { duration: 245, easing, fill: 'forwards' }
    );
  }

  function revealEmpty() {
    if (reducedMotion.matches) return;
    emptyButton.animate(
      [
        { opacity: 0, translate: '0 6px' },
        { opacity: 0.38, offset: 0.34 },
        { opacity: 1, translate: 'none' },
      ],
      { delay: 30, duration: 420, easing: 'cubic-bezier(0.32, 0.72, 0.24, 1)', fill: 'backwards' }
    );
  }

  return { capture, play, selection, feedback, clearGrid, revealEmpty };
};
