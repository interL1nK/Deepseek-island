/**
 * @layer 前端视觉动效层（平台无关）
 * @porting 胶囊态 (`compact`/`activity`) 与主岛展开态 (`expanded`) 之间双向品牌图标接力控制器。
 * - 坐标系：以外壳顶部水平中点 `(x=0, y=0)` 为原点，严格不修改 `morph.js` 外壳物理参数；
 * - 进度跟随：每帧读取 `morph.js` 实时宽高反推出归一化进度 `p`，使飞行图标位置与尺寸精确贴合胶囊与主岛锚点；
 * - 尺寸与光晕插值：`sizeProgress = clamp01((size - 19) / 43)`，驱动投影半径 `mix(6,9)/scale` 与 `.deepseek-logo-halo` 透明度 `0.65*(1-sizeProgress)`；
 * - 退化与中断：支持飞行途中反向接续，并在 `prefers-reduced-motion: reduce` 下自动降级为瞬时切换。
 */
window.createIslandLogoTransfer = function createIslandLogoTransfer({
  island, compact, hero, layer, getShellGeometry,
}) {
  const compactArt = compact.querySelector('svg');
  const heroArt = hero.querySelector('svg');
  const art = layer.querySelector('svg');
  const symbol = art.querySelector('use');
  const halo = layer.querySelector('.deepseek-logo-halo');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const isCapsule = mode => mode === 'compact' || mode === 'activity';
  const mix = (a, b, p) => a + (b - a) * p;
  let frameId = null;
  let flight = null;

  function viewOpacity(element) {
    let opacity = 1;
    for (let ancestor = element; ancestor && ancestor !== island; ancestor = ancestor.parentElement) {
      opacity *= Number(getComputedStyle(ancestor).opacity);
    }
    return opacity;
  }

  function actualPosition(svg) {
    const rect = svg.getBoundingClientRect();
    const shell = island.getBoundingClientRect();
    const scale = shell.width / parseFloat(getComputedStyle(island).width) || 1;
    return {
      x: (rect.left + rect.width / 2 - shell.left - shell.width / 2) / scale,
      y: (rect.top + rect.height / 2 - shell.top) / scale,
      size: rect.width / scale,
    };
  }

  function layoutPosition(destination, target) {
    const anchor = destination === 'expanded' ? hero : compact;
    const svg = anchor === hero ? heroArt : compactArt;
    let x = anchor.offsetWidth / 2;
    let y = anchor.offsetHeight / 2;
    for (let el = anchor; el && el !== island; el = el.offsetParent) {
      x += el.offsetLeft;
      y += el.offsetTop;
    }
    return {
      x: x - (anchor === hero ? island.offsetWidth : target.width) / 2,
      y: anchor === hero ? y : target.height / 2,
      size: parseFloat(getComputedStyle(svg).width),
      opacity: 1,
    };
  }

  function paint(frame) {
    const scale = frame.size / 66;
    const sizeProgress = Math.max(0, Math.min(1, (frame.size - 19) / 43));
    const href = hero.dataset.brand === 'harness' ? '#harness-logo' : '#deepseek-sparkle';
    if (symbol.getAttribute('href') !== href) symbol.setAttribute('href', href);
    layer.style.transform = `translate3d(${frame.x - 33}px, ${frame.y - 33}px, 0) scale(${scale})`;
    layer.style.opacity = frame.opacity;
    const shadow = `rgb(${mix(130, 96, sizeProgress)} ${mix(155, 158, sizeProgress)} ${mix(235, 255, sizeProgress)} / ${mix(0.28, 0.34, sizeProgress)})`;
    art.style.filter = `drop-shadow(0 0 ${mix(6, 9, sizeProgress) / scale}px ${shadow})`;
    halo.style.opacity = 0.65 * (1 - sizeProgress);
  }

  function finish() {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
    flight = null;
    layer.hidden = true;
    island.classList.remove('is-logo-transferring');
  }

  function prepare(previous, next) {
    if (previous === next) return null;
    const opening = next === 'expanded' && (isCapsule(previous) || Boolean(flight));
    const closing = (isCapsule(next) || next === 'hidden') && (previous === 'expanded' || Boolean(flight));
    if (reducedMotion.matches || (!opening && !closing)) {
      if (flight) finish();
      return null;
    }

    const source = opening ? compactArt : heroArt;
    const from = flight?.frame || { ...actualPosition(source), opacity: viewOpacity(source) };
    if (!Number.isFinite(from.size) || from.size <= 0) return null;
    return { from, destination: next, shellStart: getShellGeometry() };
  }

  function tick(now) {
    const move = flight;
    if (!move) return;
    const shell = getShellGeometry();
    // 宽、高由同一个外壳进度驱动，优先取宽度，避开输入框改高时的目标变化。
    const progress = move.shellDistance !== 0
      ? (shell[move.axis] - move.shellStart) / move.shellDistance
      : 1;
    if (move.arrivedAt === null && (progress >= 0.998 || !shell.isAnimating)) move.arrivedAt = now;
    const p = move.arrivedAt === null ? progress : 1;
    const fade = Math.min(1, Math.max(0, p * 2));
    const { from, to } = move;
    const paintedFrame = move.frame;
    move.frame = {
      x: mix(from.x, to.x, p),
      y: mix(from.y, to.y, p),
      size: Math.max(1, mix(from.size, to.size, p)),
      opacity: mix(from.opacity, 1, fade * fade * (3 - 2 * fade)),
    };
    if (move.arrivedAt !== null) {
      const settledFor = now - move.arrivedAt;
      if (settledFor >= 320 || (move.destination === 'hidden' &&
          Number(getComputedStyle(island.parentElement).opacity) < 0.02)) {
        finish();
        return;
      }
      if (move.destination !== 'hidden' && canHandoff(move, settledFor, paintedFrame)) {
        finish();
        return;
      }
    }
    paint(move.frame);
    frameId = requestAnimationFrame(tick);
  }

  function canHandoff(move, settledFor, paintedFrame) {
    const svg = move.destination === 'expanded' ? heroArt : compactArt;
    const live = actualPosition(svg);
    const { to, frame } = move;
    const distance = Math.hypot(live.x - to.x, live.y - to.y);
    if (distance >= 2) return false;
    const settle = Math.min(1, settledFor / 95);
    const positionBlend = settle * Math.min(1, (2 - distance) / 1.35);
    frame.x = mix(to.x, live.x, positionBlend);
    frame.y = mix(to.y, live.y, positionBlend);
    frame.size = mix(to.size, live.size, settle);
    // 外壳接近终点后，等真实图标的透明度和位置对齐再交接。
    return Math.hypot(live.x - paintedFrame.x, live.y - paintedFrame.y) < 0.75 &&
      Math.abs(live.size - paintedFrame.size) < 0.55 && viewOpacity(svg.parentElement) > 0.985;
  }

  function start(prepared, target) {
    const { from, destination, shellStart } = prepared;
    if (frameId !== null) cancelAnimationFrame(frameId);
    compact.classList.remove('deepseek-flourish');
    hero.classList.remove('deepseek-flourish');
    island.classList.add('is-logo-transferring');
    const to = layoutPosition(destination, target);
    if (!Number.isFinite(to.size) || to.size <= 0) {
      finish();
      return;
    }
    const axis = Math.abs(target.width - shellStart.width) >= 1 ? 'width' : 'height';
    flight = {
      from, to, destination, axis,
      shellStart: shellStart[axis],
      shellDistance: target[axis] - shellStart[axis],
      arrivedAt: null,
      frame: from,
    };
    layer.hidden = false;
    paint(from);
    frameId = requestAnimationFrame(tick);
  }

  return { prepare, start, finish, isRunning: () => Boolean(flight) };
};
