/**
 * 半色调四芒星尘背景引擎（稳态 0fps + 收起 0×0 Canvas 显存回收 + 颜色合批绘制）。
 * - 仅在胶囊形变脉冲期以 ~24fps 绘制光波；落位静置后定格并停止 RAF 循环（0% 闲置 CPU/GPU）；
 * - 收起隐藏后自动归零 Canvas 尺寸，彻底释放后端位图缓冲内存。
 */
window.createSparkleController = function createSparkleController({ canvas, getState }) {
  const ctx = canvas.getContext('2d');
  const ACTIVE_FRAME_MS = 50; // 形变期 ~20fps 渲染，稳态自动降为 0fps 静态帧
  const HIDDEN_RECLAIM_MS = 320;
  const COMPACT_RECLAIM_MS = 1000;

  let canvasRafId = null;
  let sleepTimer = null;
  let lastDrawMs = 0;
  let lastStaticSignature = '';
  let brandTransitionActive = false;
  let lastBrandDrawMs = 0;
  let lastPhase = 0.85;

  function reclaimVram() {
    if (canvasRafId) {
      cancelAnimationFrame(canvasRafId);
      canvasRafId = null;
    }
    brandTransitionActive = false;
    canvas.style.width = '';
    canvas.style.height = '';
    lastStaticSignature = '';
    if (canvas.width !== 0 || canvas.height !== 0) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  function scheduleIdleSleep() {
    if (sleepTimer) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    const { currentMode } = getState();
    if (currentMode === 'hidden' || currentMode === 'compact' || currentMode === 'activity') {
      const delay = currentMode === 'hidden' ? HIDDEN_RECLAIM_MS : COMPACT_RECLAIM_MS;
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        const latest = getState();
        if (
          (latest.currentMode === 'hidden' ||
            latest.currentMode === 'compact' ||
            latest.currentMode === 'activity') &&
          latest.morphEnergy < 0.02
        ) {
          reclaimVram();
        }
      }, delay);
    }
  }

  function wake() {
    if (sleepTimer) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    if (brandTransitionActive) return;
    lastStaticSignature = '';
    if (!canvasRafId) {
      lastDrawMs = 0;
      canvasRafId = requestAnimationFrame(renderFrame);
    }
  }

  function traceMicroSparkle(c, x, y, r) {
    if (r <= 0.35) return;
    const ctrl = r * 0.16;
    c.moveTo(x, y - r);
    c.quadraticCurveTo(x + ctrl, y - ctrl, x + r, y);
    c.quadraticCurveTo(x + ctrl, y + ctrl, x, y + r);
    c.quadraticCurveTo(x - ctrl, y + ctrl, x - r, y);
    c.quadraticCurveTo(x - ctrl, y - ctrl, x, y - r);
  }

  function drawSparkles({ w, h, morphEnergy, visibleFactor, phase }) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const cx = w * 0.5;
    const cy = h * 0.96;
    const maxRadius = Math.max(w * 0.62, h * 0.88);

    const bgGrad = ctx.createRadialGradient(cx, h * 0.78, 8, cx, h * 0.82, maxRadius * 0.9);
    bgGrad.addColorStop(0, `rgba(176, 94, 182, ${(0.11 + morphEnergy * 0.08) * visibleFactor})`);
    bgGrad.addColorStop(0.5, `rgba(104, 88, 184, ${(0.07 + morphEnergy * 0.06) * visibleFactor})`);
    bgGrad.addColorStop(1, 'rgba(18, 18, 22, 0)');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // 按三档色彩分批合批路径一次 fill，消除数百次 ctx.save()/restore() 开销
    const buckets = [
      { color: '#b86ca8', alpha: Math.min(0.42, 0.36 * visibleFactor), pts: [] },
      { color: '#8672be', alpha: Math.min(0.34, 0.25 * visibleFactor), pts: [] },
      { color: '#6079b8', alpha: Math.min(0.24, 0.16 * visibleFactor), pts: [] },
    ];

    const spacing = 13.5;
    const startY = Math.max(54, h * 0.32);
    for (let gy = startY; gy < h + 6; gy += spacing) {
      const rowOffset = (Math.floor(gy / spacing) % 2) * (spacing * 0.5);
      for (let gx = -6 + rowOffset; gx < w + 8; gx += spacing) {
        const dx = (gx - cx) / (w * 0.56);
        const dy = (gy - cy) / (h * 0.76);
        const dist = Math.hypot(dx, dy);
        if (dist > 1.05) continue;

        const wave = Math.sin(dist * 6.5 - phase * 1.8) * 0.5 + 0.5;
        const archY = gy - (1 - Math.min(1, dx * dx)) * 10;
        const edgeFade = Math.max(0, 1 - Math.pow(dist / 1.04, 2.2));
        const topFade = Math.min(1, Math.max(0, (archY - startY + 10) / 56));
        const size = (1.1 + edgeFade * 1.65 + wave * 0.32 + morphEnergy * 0.3) * topFade;
        if (size <= 0.35) continue;

        const bIdx = dist < 0.46 ? 0 : dist < 0.74 ? 1 : 2;
        buckets[bIdx].pts.push(gx, archY, size);
      }
    }

    for (const bucket of buckets) {
      const pts = bucket.pts;
      if (pts.length === 0 || bucket.alpha <= 0.015) continue;
      ctx.globalAlpha = bucket.alpha;
      ctx.fillStyle = bucket.color;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 3) {
        traceMicroSparkle(ctx, pts[i], pts[i + 1], pts[i + 2]);
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function renderFrame(timeMs) {
    if (brandTransitionActive) {
      canvasRafId = null;
      return;
    }
    const { currentMode, morphEnergy, isAnimating, width, height } = getState();
    const isActivelyMorphing = isAnimating || morphEnergy > 0.04;
    const shouldBeVisible =
      currentMode === 'expanded' ||
      currentMode === 'conversation' ||
      currentMode === 'toast' ||
      morphEnergy > 0.02;

    if (!shouldBeVisible) {
      reclaimVram();
      return;
    }

    const w = Math.max(120, Math.round(width));
    const h = Math.max(32, Math.round(height));
    const staticSig = `${currentMode}:${w}x${h}`;

    // 稳态（展开且形变结束）只需绘一帧静态星尘即可挂起 RAF 循环，实现 0% 闲置功耗
    if (!isActivelyMorphing && staticSig === lastStaticSignature) {
      canvasRafId = null;
      return;
    }

    if (isActivelyMorphing && timeMs - lastDrawMs < ACTIVE_FRAME_MS) {
      canvasRafId = requestAnimationFrame(renderFrame);
      return;
    }
    lastDrawMs = timeMs;

    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const visibleFactor =
      currentMode === 'expanded'
        ? 1
        : currentMode === 'conversation'
        ? 0.55
        : currentMode === 'toast'
        ? 0.45
        : morphEnergy * 0.35;

    const phase = isActivelyMorphing ? timeMs * 0.0007 : lastPhase;
    if (isActivelyMorphing) lastPhase = phase;
    drawSparkles({ w, h, morphEnergy, visibleFactor, phase });

    if (isActivelyMorphing) {
      lastStaticSignature = '';
      canvasRafId = requestAnimationFrame(renderFrame);
    } else {
      lastStaticSignature = staticSig;
      canvasRafId = null;
    }
  }

  function beginBrandTransition({ maxWidth, maxHeight, width, height, now = performance.now() }) {
    if (canvasRafId) {
      cancelAnimationFrame(canvasRafId);
      canvasRafId = null;
    }
    if (sleepTimer) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    brandTransitionActive = true;
    lastBrandDrawMs = now;
    lastStaticSignature = '';

    const bufW = Math.max(120, Math.round(maxWidth));
    const bufH = Math.max(32, Math.round(maxHeight));
    if (canvas.width !== bufW || canvas.height !== bufH) {
      canvas.width = bufW;
      canvas.height = bufH;
    }
    canvas.style.width = `${bufW}px`;
    canvas.style.height = `${bufH}px`;

    drawSparkles({
      w: Math.max(120, Math.round(width)),
      h: Math.max(32, Math.round(height)),
      morphEnergy: getState().morphEnergy || 0,
      visibleFactor: 1,
      phase: lastPhase,
    });
  }

  function updateBrandTransition({ now, width, height, morphEnergy = 0 }) {
    if (!brandTransitionActive) return;
    if (lastBrandDrawMs && now - lastBrandDrawMs < ACTIVE_FRAME_MS) return;
    lastBrandDrawMs = now;
    lastPhase = now * 0.0007;
    drawSparkles({
      w: Math.max(120, Math.round(width)),
      h: Math.max(32, Math.round(height)),
      morphEnergy,
      visibleFactor: 1,
      phase: lastPhase,
    });
  }

  function endBrandTransition({ width, height, interrupted = false }) {
    brandTransitionActive = false;
    canvas.style.width = '';
    canvas.style.height = '';
    if (interrupted) {
      lastStaticSignature = '';
      return;
    }
    const w = Math.max(120, Math.round(width));
    const h = Math.max(32, Math.round(height));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    drawSparkles({ w, h, morphEnergy: 0, visibleFactor: 1, phase: lastPhase });
    lastStaticSignature = `${getState().currentMode}:${w}x${h}`;
    if (canvasRafId) {
      cancelAnimationFrame(canvasRafId);
      canvasRafId = null;
    }
  }

  return {
    wake,
    reclaimVram,
    scheduleIdleSleep,
    beginBrandTransition,
    updateBrandTransition,
    endBrandTransition,
  };
};
