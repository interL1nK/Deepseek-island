/**
 * 通用灵动岛附属二级视窗——统一锁相 2D 容器弹簧形变引擎。
 *
 * 将「分裂展开」「日常自适应高度调节」与「跟随回吸收起」全部收敛为同一锁相单进度物理弹簧：
 * - 完全在透明窗口安全阴影画布内部通过 width / height / borderRadius / opacity 形变，
 *   配合定宽 `.planner-inner` 彻底消除直角切割与非等比拉伸失真；
 * - 支持任意帧中途打断（速度矢量平滑投影），展开/回吸/高度变化如丝般顺滑；
 * - 物理像素对齐渲染，且仅在初始化、向上扩展高度及动画落位时上报 `cardBounds`，零逐帧 IPC。
 */
window.createSubPanelMotion = function createSubPanelMotion({
  frameEl,
  surfaceEl,
  energyEl = surfaceEl,
  fullWidth = 466,
  minHeight = 336,
  maxHeight = 656,
  padX = 24,
  padTop = 10,
  onReportBounds,
  onOpenSettled,
  onRetractDone,
}) {
  const DOCKED_W = 56;
  const DOCKED_H = 56;
  const DOCKED_R = 28;
  const OPEN_R = 34;

  const SPRINGS = {
    open: { stiffness: 232, damping: 25.2, mass: 0.96 },
    height: { stiffness: 198, damping: 26.6, mass: 1.0 },
    retract: { stiffness: 248, damping: 26.5, mass: 0.96 },
  };

  let mode = 'docked'; // 'docked' | 'opening' | 'open' | 'retracting'
  let desiredOpenH = maxHeight;
  let retractSeq = 0;
  let currentDockSide = 'right';

  // 分裂展开时左右停靠面板保持顶部 ty=0，与主岛顶边像素级齐平
  function getOpenOffset(dockSide) {
    if (dockSide === 'right') return { tx: -26, ty: 0 };
    if (dockSide === 'left') return { tx: 26, ty: 0 };
    return { tx: 0, ty: -10 };
  }

  // 回吸收起时轻微向上内敛，随灵动岛一同滑回顶部胶囊态
  function getRetractOffset(dockSide) {
    if (dockSide === 'right') return { tx: -28, ty: -8 };
    if (dockSide === 'left') return { tx: 28, ty: -8 };
    return { tx: 0, ty: -10 };
  }

  let from = { w: DOCKED_W, h: DOCKED_H, r: DOCKED_R, o: 0, tx: -26, ty: 0 };
  let to = { w: DOCKED_W, h: DOCKED_H, r: DOCKED_R, o: 0, tx: -26, ty: 0 };
  let cur = { w: DOCKED_W, h: DOCKED_H, r: DOCKED_R, o: 0, tx: -26, ty: 0 };
  let p = 1;
  let vel = 0;
  let vw = 0;
  let vh = 0;

  let morphEnergy = 0;
  let pulseBoost = 0;
  let rafId = null;
  let lastTime = performance.now();
  let lastReportedH = -1;
  let lastReportedW = -1;

  function clampH(h) {
    return Math.max(minHeight, Math.min(maxHeight, Math.round(h)));
  }

  function snapPhysicalPx(val) {
    const dpr = window.devicePixelRatio || 1;
    return Math.round(val * dpr) / dpr;
  }

  function reportCardBounds(w, h) {
    const rw = Math.max(DOCKED_W, Math.min(fullWidth, Math.round(w)));
    const rh = Math.max(DOCKED_H, Math.min(maxHeight, Math.round(h)));
    if (Math.abs(rw - lastReportedW) < 1 && Math.abs(rh - lastReportedH) < 1) return;
    lastReportedW = rw;
    lastReportedH = rh;
    onReportBounds?.({ x: padX, y: padTop, width: rw, height: rh });
  }

  function applySurfaceStyles() {
    if (!surfaceEl) return;
    surfaceEl.style.width = `${snapPhysicalPx(cur.w)}px`;
    surfaceEl.style.height = `${snapPhysicalPx(cur.h)}px`;
    surfaceEl.style.borderRadius = `${Math.max(18, cur.r).toFixed(1)}px`;
    surfaceEl.style.opacity = cur.o.toFixed(3);
    surfaceEl.style.transform = `translate3d(${snapPhysicalPx(cur.tx)}px, ${snapPhysicalPx(cur.ty)}px, 0)`;
    energyEl.style.setProperty('--morph-energy', morphEnergy.toFixed(3));
    surfaceEl.style.setProperty('--target-h', `${clampH(desiredOpenH)}px`);
  }

  function startTransition(nextTarget, springKey, glow = 0.35) {
    const dx = nextTarget.w - cur.w;
    const dy = nextTarget.h - cur.h;
    const denom = dx * dx + dy * dy;
    const projectedVel =
      denom > 4 ? Math.max(-3.5, Math.min(3.5, (vw * dx + vh * dy) / denom)) : 0;

    from = { ...cur };
    to = { ...nextTarget };
    p = 0;
    vel = projectedVel;
    pulseBoost = Math.min(0.85, Math.max(pulseBoost, glow));
    surfaceEl?.dataset && (surfaceEl.dataset.spring = springKey);
    surfaceEl?.classList.add('is-morphing');

    if (!rafId) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  function stepSpring(dt, cfg) {
    const accel = (-cfg.stiffness * (p - 1) - cfg.damping * vel) / cfg.mass;
    vel += accel * dt;
    p += vel * dt;
    if (Math.abs(1 - p) < 0.0012 && Math.abs(vel) < 0.008) {
      p = 1;
      vel = 0;
      return true;
    }
    return false;
  }

  function syncGeometry() {
    const dw = to.w - from.w;
    const dh = to.h - from.h;
    const dr = to.r - from.r;
    const dtx = to.tx - from.tx;
    const dty = to.ty - from.ty;
    cur.w = from.w + dw * p;
    cur.h = from.h + dh * p;
    cur.r = from.r + dr * p;
    cur.tx = from.tx + dtx * p;
    cur.ty = from.ty + dty * p;
    vw = dw * vel;
    vh = dh * vel;

    if (mode === 'opening') {
      // 展开前段容器快速平滑显影，待宽度舒展过半再展现内部控件避免侧边挤压感
      const op = Math.min(1, Math.max(0, p * 2.2));
      cur.o = from.o + (to.o - from.o) * op;
      if (p >= 0.24 && cur.w >= fullWidth * 0.52) {
        surfaceEl?.classList.add('is-content-visible');
      }
    } else if (mode === 'retracting') {
      // 回吸阶段同步向灵动岛靠拢并柔和溶入
      const fade = Math.max(0, Math.min(1, 1 - Math.pow(Math.max(0, p), 1.5)));
      cur.o = from.o * fade;
    } else {
      cur.o = to.o;
    }
  }

  function tick(now) {
    const dt = Math.max(0.001, Math.min((now - lastTime) / 1000, 0.025));
    lastTime = now;

    const springKey = mode === 'opening' ? 'open' : mode === 'retracting' ? 'retract' : 'height';
    const cfg = SPRINGS[springKey];

    const subDt = dt / 2;
    let settled = false;
    for (let i = 0; i < 2; i++) {
      settled = stepSpring(subDt, cfg);
    }

    syncGeometry();

    const speed = Math.hypot(vw, vh);
    const targetEnergy = Math.min(1, speed / 900 + pulseBoost);
    morphEnergy += (targetEnergy - morphEnergy) * Math.min(1, dt * 8);
    pulseBoost = Math.max(0, pulseBoost - dt * 1.45);

    applySurfaceStyles();

    const canStop = settled && (mode === 'retracting' || (morphEnergy <= 0.012 && pulseBoost <= 0.01));
    if (!canStop) {
      rafId = requestAnimationFrame(tick);
      return;
    }

    rafId = null;
    cur = { ...to };
    morphEnergy = 0;
    pulseBoost = 0;
    surfaceEl?.classList.remove('is-morphing');
    applySurfaceStyles();

    if (mode === 'opening') {
      mode = 'open';
      surfaceEl?.classList.add('is-content-visible');
      reportCardBounds(fullWidth, to.h);
      onOpenSettled?.();
      if (Math.abs(cur.h - desiredOpenH) > 3) {
        morphHeight(desiredOpenH, { glow: 0.12 });
      }
    } else if (mode === 'open') {
      reportCardBounds(fullWidth, to.h);
    } else if (mode === 'retracting') {
      mode = 'docked';
      onRetractDone?.(retractSeq);
    }
  }

  function applyLifecycle(ev) {
    if (!ev || !surfaceEl) return;
    if (ev.dockSide) {
      currentDockSide = ev.dockSide;
      if (frameEl) frameEl.dataset.dockSide = ev.dockSide;
    }

    if (ev.phase === 'open-immediate') {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      mode = 'open';
      p = 1;
      vel = 0;
      vw = 0;
      vh = 0;
      morphEnergy = 0;
      pulseBoost = 0;
      from = { w: fullWidth, h: desiredOpenH, r: OPEN_R, o: 1, tx: 0, ty: 0 };
      to = { ...from };
      cur = { ...from };
      surfaceEl.classList.remove('is-morphing');
      surfaceEl.classList.add('is-content-visible');
      applySurfaceStyles();
      reportCardBounds(fullWidth, desiredOpenH);
      onOpenSettled?.();
      return;
    }

    if (ev.phase === 'open') {
      const openOff = getOpenOffset(currentDockSide);
      if (mode === 'docked') {
        cur = { w: DOCKED_W, h: DOCKED_H, r: DOCKED_R, o: 0.08, tx: openOff.tx, ty: openOff.ty };
        from = { ...cur };
        applySurfaceStyles();
      }
      mode = 'opening';
      surfaceEl.classList.remove('is-content-visible');
      reportCardBounds(fullWidth, desiredOpenH);
      startTransition({ w: fullWidth, h: desiredOpenH, r: OPEN_R, o: 1, tx: 0, ty: 0 }, 'open', 0.42);
      return;
    }

    if (ev.phase === 'retract') {
      if (mode === 'docked') {
        onRetractDone?.(ev.seq);
        return;
      }
      const retractOff = getRetractOffset(currentDockSide);
      retractSeq = ev.seq;
      mode = 'retracting';
      surfaceEl.classList.remove('is-content-visible');
      startTransition(
        { w: DOCKED_W, h: DOCKED_H, r: DOCKED_R, o: 0, tx: retractOff.tx, ty: retractOff.ty },
        'retract',
        0.28
      );
    }
  }

  function morphHeight(targetH, { immediate = false, glow = 0.22 } = {}) {
    const clamped = clampH(targetH);
    desiredOpenH = clamped;

    if (mode === 'docked' || mode === 'retracting') {
      return;
    }

    // 分裂展开过程中绝不取消或重置 p，连续更新终点高度保持 C0 连续
    if (mode === 'opening') {
      if (Math.abs(to.h - clamped) > 2 && p < 0.78) {
        if (p > 0.01) {
          const solvedFrom = (cur.h - clamped * p) / (1 - p);
          if (solvedFrom >= DOCKED_H - 12 && solvedFrom <= maxHeight + 12) {
            from.h = solvedFrom;
            to.h = clamped;
          }
        } else {
          to.h = clamped;
        }
        reportCardBounds(fullWidth, Math.max(to.h, clamped));
      }
      return;
    }

    if (immediate) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      mode = 'open';
      p = 1;
      vel = 0;
      vw = 0;
      vh = 0;
      morphEnergy = 0;
      pulseBoost = 0;
      from = { w: fullWidth, h: clamped, r: OPEN_R, o: 1, tx: 0, ty: 0 };
      to = { ...from };
      cur = { ...from };
      surfaceEl?.classList.remove('is-morphing');
      surfaceEl?.classList.add('is-content-visible');
      applySurfaceStyles();
      reportCardBounds(fullWidth, clamped);
      return;
    }

    const changed = Math.abs(to.h - clamped) > 3;
    if (changed) {
      if (clamped > cur.h + 2) {
        reportCardBounds(fullWidth, clamped);
      }
      startTransition({ w: fullWidth, h: clamped, r: OPEN_R, o: 1, tx: 0, ty: 0 }, 'height', glow);
    } else if (glow > 0.05) {
      pulse(glow);
    }
  }

  function pulse(glow = 0.25) {
    if (mode !== 'open' && mode !== 'opening') return;
    pulseBoost = Math.min(0.75, Math.max(pulseBoost, glow));
    if (!rafId) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  applySurfaceStyles();

  return {
    applyLifecycle,
    morphHeight,
    pulse,
    getTargetHeight: () => desiredOpenH,
  };
};
