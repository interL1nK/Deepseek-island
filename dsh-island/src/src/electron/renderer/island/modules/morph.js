/**
 * 锁相单进度弹簧形变引擎。
 * 采用单一进度弹簧 `morph.p (0 -> 1)` 同步插值 width / height / borderRadius，
 * 确保灵动岛左右边与底边在同一帧同步落位，中途打断时将速度矢量投影到新目标方向实现零顿挫衔接。
 */
window.createMorphEngine = function createMorphEngine({
  shellEl,
  islandEl,
  initialMode,
  springCfg,
  onBoundsChange,
  onSettle,
}) {
  const morph = {
    from: { w: initialMode.width, h: initialMode.height, r: initialMode.radius, composerExtraHeight: 0, attachmentHeight: 0 },
    to: { w: initialMode.width, h: initialMode.height, r: initialMode.radius, composerExtraHeight: 0, attachmentHeight: 0 },
    p: 1,
    vel: 0,
  };

  const scaleSpring = { val: 1, vel: 0, target: 1 };
  const current = {
    w: initialMode.width,
    h: initialMode.height,
    r: initialMode.radius,
    composerExtraHeight: 0,
    attachmentHeight: 0,
    vw: 0,
    vh: 0,
  };

  let morphEnergy = 0;
  let pulseBoost = 0;
  let rafId = null;
  let externalOwnerId = null;
  let pendingPulse = null;
  let lastTime = performance.now();
  let lastBoundsReportAt = 0;
  let lastWStr = '';
  let lastHStr = '';
  let lastComposerExtraStr = '';
  let lastAttachmentHeightStr = '';
  let lastRStr = '';
  let lastScaleStr = '';
  let lastEnergyStr = '';

  function snapPhysicalPx(val) {
    const dpr = window.devicePixelRatio || 1;
    return Math.round(val * dpr) / dpr;
  }

  function writeShellStyles(w, h, r, scaleVal, energy) {
    const wStr = `${snapPhysicalPx(Math.max(120, w))}px`;
    const snappedHeight = snapPhysicalPx(Math.max(28, h));
    const hStr = `${snappedHeight}px`;
    const baseHeight = snapPhysicalPx(Math.max(28, h - current.composerExtraHeight));
    const composerExtraStr = `${snappedHeight - baseHeight}px`;
    const attachmentHeight = snapPhysicalPx(Math.max(0, current.attachmentHeight));
    const attachmentHeightStr = `${Math.min(attachmentHeight, Math.max(0, snappedHeight - baseHeight))}px`;
    const rStr = `${Math.max(14, r).toFixed(1)}px`;
    const scaleStr = `scale(${scaleVal.toFixed(4)})`;
    const energyStr = energy <= 0.0005 ? '0' : energy.toFixed(3);

    if (wStr !== lastWStr) {
      lastWStr = wStr;
      islandEl.style.width = wStr;
    }
    if (hStr !== lastHStr) {
      lastHStr = hStr;
      islandEl.style.height = hStr;
    }
    if (composerExtraStr !== lastComposerExtraStr) {
      lastComposerExtraStr = composerExtraStr;
      islandEl.style.setProperty('--composer-extra-height', composerExtraStr);
    }
    if (attachmentHeightStr !== lastAttachmentHeightStr) {
      lastAttachmentHeightStr = attachmentHeightStr;
      islandEl.style.setProperty('--composer-attachment-height', attachmentHeightStr);
    }
    if (rStr !== lastRStr) {
      lastRStr = rStr;
      islandEl.style.borderRadius = rStr;
    }
    if (scaleStr !== lastScaleStr) {
      lastScaleStr = scaleStr;
      islandEl.style.transform = scaleStr;
    }
    if (energyStr !== lastEnergyStr) {
      lastEnergyStr = energyStr;
      shellEl.style.setProperty('--morph-energy', energyStr);
    }
  }

  function stepMorph(dt) {
    const accel = (-springCfg.stiffness * (morph.p - 1) - springCfg.damping * morph.vel) / springCfg.mass;
    morph.vel += accel * dt;
    morph.p += morph.vel * dt;
    if (Math.abs(1 - morph.p) < 0.0012 && Math.abs(morph.vel) < 0.008) {
      morph.p = 1;
      morph.vel = 0;
      return true;
    }
    return false;
  }

  function stepScale(dt) {
    const k = springCfg.stiffness * 1.05;
    const c = springCfg.damping * 1.05;
    const accel = (-k * (scaleSpring.val - scaleSpring.target) - c * scaleSpring.vel) / springCfg.mass;
    scaleSpring.vel += accel * dt;
    scaleSpring.val += scaleSpring.vel * dt;
    if (Math.abs(scaleSpring.val - scaleSpring.target) < 0.002 && Math.abs(scaleSpring.vel) < 0.008) {
      scaleSpring.val = scaleSpring.target;
      scaleSpring.vel = 0;
      return true;
    }
    return false;
  }

  function syncGeometry() {
    const dw = morph.to.w - morph.from.w;
    const dh = morph.to.h - morph.from.h;
    const dr = morph.to.r - morph.from.r;
    current.w = morph.from.w + dw * morph.p;
    current.h = morph.from.h + dh * morph.p;
    current.r = morph.from.r + dr * morph.p;
    current.composerExtraHeight = morph.from.composerExtraHeight +
      (morph.to.composerExtraHeight - morph.from.composerExtraHeight) * morph.p;
    current.attachmentHeight = morph.from.attachmentHeight +
      (morph.to.attachmentHeight - morph.from.attachmentHeight) * morph.p;
    current.vw = dw * morph.vel;
    current.vh = dh * morph.vel;
  }

  function tick(now) {
    const dt = Math.min((now - lastTime) / 1000, 0.033);
    lastTime = now;

    const subDt = dt / 2;
    let settled = false;
    for (let i = 0; i < 2; i++) {
      const mDone = stepMorph(subDt);
      const sDone = stepScale(subDt);
      settled = mDone && sDone;
    }

    syncGeometry();

    const speed = Math.hypot(current.vw, current.vh);
    const targetEnergy = Math.min(1, speed / 900 + pulseBoost);
    morphEnergy += (targetEnergy - morphEnergy) * Math.min(1, dt * 8);
    pulseBoost = Math.max(0, pulseBoost - dt * 1.4);

    writeShellStyles(current.w, current.h, current.r, scaleSpring.val, morphEnergy);

    const done = settled && morphEnergy <= 0.012 && pulseBoost <= 0.01;
    if (done || now - lastBoundsReportAt >= 64) {
      lastBoundsReportAt = now;
      onBoundsChange();
    }

    if (!done) {
      rafId = requestAnimationFrame(tick);
    } else {
      if (lastEnergyStr !== '0') {
        lastEnergyStr = '0';
        shellEl.style.setProperty('--morph-energy', '0');
      }
      islandEl.classList.remove('is-morphing');
      rafId = null;
      onBoundsChange();
      onSettle();
    }
  }

  function ensureAnimating(promoteShell = true) {
    if (externalOwnerId !== null) return;
    if (promoteShell) islandEl.classList.add('is-morphing');
    if (!rafId) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  function transitionTo(target, glow = 0.4) {
    if (externalOwnerId !== null) return;
    const composerExtraHeight = target.composerExtraHeight ?? 0;
    const attachmentHeight = target.attachmentHeight ?? 0;
    const shellChanged =
      Math.abs(morph.to.w - target.width) > 0.01 ||
      Math.abs((morph.to.h - morph.to.composerExtraHeight) - (target.height - composerExtraHeight)) > 0.01 ||
      Math.abs(morph.to.r - target.radius) > 0.01;
    const changed = shellChanged || Math.abs(morph.to.composerExtraHeight - composerExtraHeight) > 0.01 ||
      Math.abs(morph.to.attachmentHeight - attachmentHeight) > 0.01;

    if (changed) {
      syncGeometry();
      const dx = target.width - current.w;
      const dy = target.height - current.h;
      const denom = dx * dx + dy * dy;
      const projectedVel =
        denom > 1 ? Math.max(-3.5, Math.min(3.5, (current.vw * dx + current.vh * dy) / denom)) : 0;

      morph.from.w = current.w;
      morph.from.h = current.h;
      morph.from.r = current.r;
      morph.from.composerExtraHeight = current.composerExtraHeight;
      morph.from.attachmentHeight = current.attachmentHeight;
      morph.to.w = target.width;
      morph.to.h = target.height;
      morph.to.r = target.radius;
      morph.to.composerExtraHeight = composerExtraHeight;
      morph.to.attachmentHeight = attachmentHeight;
      morph.p = 0;
      morph.vel = projectedVel;
    }

    scaleSpring.target = 1;
    if (changed) {
      pulseBoost = Math.min(0.85, Math.max(pulseBoost, glow));
      lastBoundsReportAt = performance.now();
      onBoundsChange();
    }
    ensureAnimating(shellChanged);
  }

  function pulse(scaleKick = 0.06, glow = 0.4) {
    if (externalOwnerId !== null) {
      if (!pendingPulse) {
        pendingPulse = { scaleKick, glow };
      } else {
        pendingPulse = {
          scaleKick:
            Math.abs(scaleKick) >= Math.abs(pendingPulse.scaleKick) ? scaleKick : pendingPulse.scaleKick,
          glow: Math.max(pendingPulse.glow, glow),
        };
      }
      return;
    }
    scaleSpring.vel += scaleKick;
    pulseBoost = Math.min(0.85, Math.max(pulseBoost, glow));
    ensureAnimating();
  }

  function snapGeometry(target) {
    if (externalOwnerId !== null || !target) return;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    morph.from.w = target.width;
    morph.from.h = target.height;
    morph.from.r = target.radius;
    morph.from.composerExtraHeight = target.composerExtraHeight ?? 0;
    morph.from.attachmentHeight = target.attachmentHeight ?? 0;
    morph.to.w = target.width;
    morph.to.h = target.height;
    morph.to.r = target.radius;
    morph.to.composerExtraHeight = morph.from.composerExtraHeight;
    morph.to.attachmentHeight = morph.from.attachmentHeight;
    morph.p = 1;
    morph.vel = 0;
    current.w = target.width;
    current.h = target.height;
    current.r = target.radius;
    current.composerExtraHeight = morph.to.composerExtraHeight;
    current.attachmentHeight = morph.to.attachmentHeight;
    current.vw = 0;
    current.vh = 0;
    scaleSpring.val = 1;
    scaleSpring.vel = 0;
    scaleSpring.target = 1;
    morphEnergy = 0;
    pulseBoost = 0;
    pendingPulse = null;
    writeShellStyles(current.w, current.h, current.r, 1, 0);
    islandEl.classList.remove('is-morphing');
    lastBoundsReportAt = performance.now();
    onBoundsChange();
    onSettle();
  }

  function beginExternalGeometry(id) {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (externalOwnerId === null) {
      syncGeometry();
    }
    externalOwnerId = id;
    // 品牌动画沿用静止外壳的栅格化方式。临时提升整个外壳会在分数 DPI 下使文字和轮廓在收尾时偏移。
    islandEl.classList.remove('is-morphing');
    return {
      width: current.w,
      height: current.h,
      radius: current.r,
      scale: scaleSpring.val,
      morphEnergy,
      vw: current.vw,
      vh: current.vh,
    };
  }

  function applyExternalGeometry(id, metrics) {
    if (externalOwnerId !== id || !metrics) return;
    current.w = metrics.width;
    current.h = metrics.height;
    current.r = metrics.radius;
    current.vw = metrics.vw ?? 0;
    current.vh = metrics.vh ?? 0;
    scaleSpring.val = metrics.scale ?? 1;
    morphEnergy = metrics.morphEnergy ?? 0;
    writeShellStyles(current.w, current.h, current.r, scaleSpring.val, morphEnergy);
  }

  function flushExternalBounds(id, now = performance.now(), { force = false } = {}) {
    if (externalOwnerId !== id) return;
    if (force || now - lastBoundsReportAt >= 64) {
      lastBoundsReportAt = now;
      onBoundsChange();
    }
  }

  function endExternalGeometry(id, outcome = 'complete') {
    if (externalOwnerId !== id) return;
    morph.from.w = current.w;
    morph.from.h = current.h;
    morph.from.r = current.r;
    morph.from.composerExtraHeight = current.composerExtraHeight;
    morph.from.attachmentHeight = current.attachmentHeight;
    morph.to.w = current.w;
    morph.to.h = current.h;
    morph.to.r = current.r;
    morph.to.composerExtraHeight = current.composerExtraHeight;
    morph.to.attachmentHeight = current.attachmentHeight;
    morph.p = 1;
    morph.vel = 0;
    scaleSpring.target = 1;
    scaleSpring.vel = 0;
    pulseBoost = 0;

    if (outcome === 'complete' || outcome === 'snap') {
      scaleSpring.val = 1;
      morphEnergy = 0;
      writeShellStyles(current.w, current.h, current.r, 1, 0);
      islandEl.classList.remove('is-morphing');
    }

    externalOwnerId = null;
    lastBoundsReportAt = performance.now();
    onBoundsChange();

    const deferred = pendingPulse;
    pendingPulse = null;
    if (outcome === 'complete' && deferred) {
      pulse(deferred.scaleKick, deferred.glow);
    } else if (outcome === 'complete' || outcome === 'snap') {
      onSettle();
    }
  }

  return {
    transitionTo,
    pulse,
    snapGeometry,
    beginExternalGeometry,
    applyExternalGeometry,
    flushExternalBounds,
    endExternalGeometry,
    isExternallyDriven: () => externalOwnerId !== null,
    getMetrics: () => ({
      width: current.w,
      height: current.h,
      radius: current.r,
      scale: scaleSpring.val,
      morphEnergy,
      isAnimating: Boolean(rafId || externalOwnerId !== null),
      composerExtraHeight: current.composerExtraHeight,
      attachmentHeight: current.attachmentHeight,
    }),
  };
};
