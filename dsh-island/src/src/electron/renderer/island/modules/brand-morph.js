/**
 * Deepseek <-> Harness 统一单帧品牌形变控制器。
 *
 * 设计约束（详见 Dsh-Island-品牌切换动画修改方案.md）：
 * 1. 单一 RAF + 递增 transitionId 统领外壳、输入栏、Hero Logo、控制区轮廓、引导行与星尘；
 * 2. 准备阶段在同一个 JS 任务内采样当前画面、冻结 #view-expanded 目标高度、应用目标品牌并批量测量布局坐标，
 *    从第 0 帧即把真控件、输入栏与退出快照对齐到可见坐标，彻底消除 ~0.2s 槛跃与重影抖动；
 * 3. 目标内容在真实目标尺寸内排版，仅对专用包裹层做平移/显隐；HARNESS 轮廓抵达目标后，边框和阴影由真实控件直接绘制；
 * 4. 完整支持同目标去重、中途连续反向、外部模式打断以及缺节点/异常时的安全降级。
 */
(function initBrandMorphModule(global) {
  const CONFIG = {
    durationMs: 750,
    minReverseDurationMs: 220,
    shellEndU: 0.50,
    deckEndU: 0.87,
    deckEaseDelay: 0.18,
    styleStartP: 0.20,
    styleEndP: 0.75,
    targetContentStartP: 0.35,
    targetContentEndP: 0.85,
    exitContentEndP: 0.28,
    rowOutStartP: 0.18,
    rowOutEndP: 0.54,
    rowInStartP: 0.25,
    rowInEndP: 0.70,
    rowStaggerP: 0.045,
    rowShiftOutPx: -3.5,
    rowShiftInPx: 4,
    handoffStartU: 0.87,
    rippleBloomEndU: 0.46,
    rippleFadeEndU: 0.92,
    rippleRiseP: 0.42,
    rippleRestScale: 0.72,
    colorStartU: 0.12,
    colorEndU: 0.88,
    seamGapFadeStartPx: 0.5,
    seamGapFadeEndPx: 4.5,
    triggerVisStartP: 0.02,
    triggerVisEndP: 0.28,
    plannerBgAlpha: 0.86,
    harnessBgAlpha: 0.96,
  };

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const mix = (a, b, t) => a + (b - a) * t;
  const smoothstep = (e0, e1, x) => {
    if (e1 <= e0) return x >= e1 ? 1 : 0;
    const t = clamp01((x - e0) / (e1 - e0));
    return t * t * (3 - 2 * t);
  };

  // 五次平滑阻尼曲线：u=0 与 u=1 处一阶导数均为 0
  const ease = (x) => {
    const t = clamp01(x);
    return 1 - Math.pow(1 - t, 5) * (1 + 5 * t);
  };

  function snapPhysicalPx(val) {
    const dpr = global.devicePixelRatio || 1;
    return Math.round(val * dpr) / dpr;
  }

  // 等阿尔法交叉混合：防止底层轮廓淡出与顶层材质淡入叠加时亮度短暂塌陷
  function constantAlphaBottom(topAlpha, surfaceAlpha) {
    const a = clamp01(topAlpha);
    const denom = Math.max(0.02, 1 - clamp01(surfaceAlpha) * a);
    return clamp01((1 - a) / denom);
  }

  function readAccumulatedScale(el) {
    let sx = 1;
    let sy = 1;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const tr = global.getComputedStyle(cur).transform;
      if (tr && tr !== 'none') {
        try {
          const m = new DOMMatrixReadOnly(tr);
          sx *= Math.hypot(m.a, m.b) || 1;
          sy *= Math.hypot(m.c, m.d) || 1;
        } catch {
          // 忽略无法解析的矩阵
        }
      }
      cur = cur.parentElement;
    }
    return { sx: sx || 1, sy: sy || 1 };
  }

  function measureLayoutRect(el, containerEl) {
    if (!el || !containerEl) return null;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (w < 4 || h < 4) return null;

    let x = 0;
    let y = 0;
    let cur = el;
    let reached = false;
    while (cur && cur !== containerEl) {
      x += cur.offsetLeft;
      y += cur.offsetTop;
      const parent = cur.offsetParent;
      if (parent === containerEl) {
        reached = true;
        break;
      }
      if (!parent) break;
      x += parent.clientLeft || 0;
      y += parent.clientTop || 0;
      cur = parent;
    }

    if (reached) {
      return { x, y, w, h };
    }

    // 降级：若 offsetParent 链因定位上下文未直达容器，使用消除祖先缩放后的视口矩形差
    const r = el.getBoundingClientRect();
    const c = containerEl.getBoundingClientRect();
    const { sx, sy } = readAccumulatedScale(containerEl);
    if (r.width < 4 || r.height < 4 || c.width < 4) return null;
    return {
      x: (r.left - c.left) / sx,
      y: (r.top - c.top) / sy,
      w: r.width / sx,
      h: r.height / sy,
    };
  }

  function readVisualTransform(el) {
    if (!el) return { opacity: 1, scale: 1 };
    const cs = global.getComputedStyle(el);
    const op = parseFloat(cs.opacity);
    let scale = 1;
    if (cs.transform && cs.transform !== 'none') {
      try {
        const m = new DOMMatrixReadOnly(cs.transform);
        scale = Math.hypot(m.a, m.b) || 1;
      } catch {
        scale = 1;
      }
    }
    return {
      opacity: Number.isFinite(op) ? clamp01(op) : 1,
      scale: Number.isFinite(scale) && scale > 0.1 ? scale : 1,
    };
  }

  function stripInteractiveAttrs(node) {
    if (!node || node.nodeType !== 1) return;
    node.removeAttribute('id');
    node.removeAttribute('tabindex');
    node.removeAttribute('role');
    node.removeAttribute('aria-expanded');
    node.removeAttribute('aria-selected');
    node.setAttribute('aria-hidden', 'true');
    if ('disabled' in node) node.disabled = true;
  }

  function cloneStaticNode(el) {
    if (!el) return null;
    const clone = el.cloneNode(true);
    stripInteractiveAttrs(clone);
    if (clone.style) {
      clone.style.opacity = '';
      clone.style.transform = '';
    }
    clone.querySelectorAll?.('*').forEach((n) => {
      stripInteractiveAttrs(n);
      if (n.style) {
        n.style.opacity = '';
        n.style.transform = '';
      }
    });
    return clone;
  }

  function getMenuRowElements(gridEl) {
    if (!gridEl) return [];
    return Array.from(gridEl.children).filter(
      (el) => el.classList.contains('menu-card') || el.classList.contains('planner-split-slot')
    );
  }

  function mixRect(a, b, t, verticalT) {
    return {
      x: mix(a.x, b.x, t),
      y: mix(a.y, b.y, verticalT),
      w: Math.max(12, mix(a.w, b.w, t)),
      h: Math.max(12, mix(a.h, b.h, verticalT)),
    };
  }

  function createBrandMorphController({
    heroLogoEl,
    heroBrandMarkEl,
    viewExpandedEl,
    welcomeBodyEl,
    plannerMiniEl,
    harnessDeckEl,
    deckMorphStageEl,
    composerMorphWrapEl,
    brandRippleEl,
    morphEngine,
    sparkleController,
    getTargetShellRect,
    onBeforePrepare,
    applyVisual,
    onComplete,
  }) {
    let settledBrand = 'deepseek';
    let transitionId = 0;
    let rafId = null;
    let activeTransition = null;

    const ctaEl = document.getElementById('btn-harness-takeover');
    const trackEl = document.getElementById('harness-scheme-track');
    const triggerEl = document.getElementById('harness-win-trigger');
    const winDeckWrapEl = document.getElementById('harness-win-deck-wrap');
    const menuDeepseekEl = document.getElementById('menu-grid-deepseek');
    const menuHarnessEl = document.getElementById('menu-grid-harness');
    const plannerContentEl = document.getElementById('planner-mini-content');
    const ctaContentEl = document.getElementById('harness-cta-content');
    const trackContentEl = document.getElementById('harness-track-content');
    const triggerContentEl = document.getElementById('harness-trigger-content');

    function setHeroColor(weight) {
      // 原版在同一裁切轮廓里交接两种图案；移植版两种模式共用鲸鱼轮廓。
      // 单条路径直接插值填色，避免两个半透明图层在中间帧透出底色。
      const red = mix(77, 255, weight).toFixed(2);
      const green = mix(107, 255, weight).toFixed(2);
      const blue = mix(254, 255, weight).toFixed(2);
      heroBrandMarkEl?.setAttribute('fill', `rgb(${red}, ${green}, ${blue})`);
    }

    function setTargetsInert(locked) {
      const val = Boolean(locked);
      [plannerMiniEl, harnessDeckEl, menuDeepseekEl, menuHarnessEl, deckMorphStageEl].forEach((el) => {
        if (el) el.inert = val;
      });
    }

    function resetTargetInlineStyles() {
      [
        plannerContentEl,
        ctaContentEl,
        trackContentEl,
        triggerContentEl,
        composerMorphWrapEl,
        heroLogoEl,
        viewExpandedEl,
        welcomeBodyEl,
      ].forEach((el) => {
        if (!el) return;
        el.style.opacity = '';
        el.style.transform = '';
      });

      if (heroLogoEl) heroLogoEl.style.padding = '';
      if (brandRippleEl) {
        brandRippleEl.style.opacity = '';
        brandRippleEl.style.top = '';
        brandRippleEl.style.transform = '';
      }

      [...getMenuRowElements(menuDeepseekEl), ...getMenuRowElements(menuHarnessEl)].forEach((row) => {
        row.style.opacity = '';
        row.style.transform = '';
      });
    }

    function clearStageAndMorphClass() {
      if (deckMorphStageEl) deckMorphStageEl.innerHTML = '';
      harnessDeckEl?.classList.remove('uses-morph-outline');
      heroLogoEl?.classList.remove('is-brand-swapping');
      setTargetsInert(false);
      resetTargetInlineStyles();
      if (viewExpandedEl) {
        viewExpandedEl.style.removeProperty('--brand-morph-frozen-h');
        viewExpandedEl.style.removeProperty('--deck-real-chrome');
        // 必须先重置行内样式并强刷布局，再移除 .is-brand-morphing，防止 .stagger-2 等补播过渡引起闪烁
        void viewExpandedEl.offsetWidth;
        if (viewExpandedEl.classList.replace('is-brand-morphing', 'is-brand-settling')) {
          // 先提交真实按钮的描边和阴影，再恢复日常交互过渡。
          void viewExpandedEl.offsetWidth;
          viewExpandedEl.classList.remove('is-brand-settling');
        }
      }
    }

    function createOutlineShell(cls, { isRunning = false, isPlannerActive = false } = {}) {
      const shell = document.createElement('div');
      shell.className = `deck-outline-shell ${cls}${isRunning ? ' is-running' : ''}`;
      const plannerLayer = document.createElement('div');
      plannerLayer.className = `deck-outline-layer layer-planner${isPlannerActive ? ' is-active' : ''}`;
      const harnessLayer = document.createElement('div');
      harnessLayer.className = 'deck-outline-layer layer-harness';
      shell.appendChild(plannerLayer);
      shell.appendChild(harnessLayer);
      return { shell, plannerLayer, harnessLayer };
    }

    function createExitDeckWrapper(el, rect) {
      if (!el || !rect) return null;
      const wrap = document.createElement('div');
      wrap.className = 'deck-exit-layer';
      wrap.style.width = `${rect.w.toFixed(2)}px`;
      wrap.style.height = `${rect.h.toFixed(2)}px`;
      const clone = cloneStaticNode(el);
      if (clone) wrap.appendChild(clone);
      return { el: wrap, rect };
    }

    function createExitRowClone(el, rect) {
      if (!el || !rect) return null;
      const wrap = document.createElement('div');
      wrap.className = 'deck-exit-row';
      wrap.style.left = `${rect.x.toFixed(2)}px`;
      wrap.style.top = `${rect.y.toFixed(2)}px`;
      wrap.style.width = `${rect.w.toFixed(2)}px`;
      wrap.style.height = `${rect.h.toFixed(2)}px`;
      const clone = cloneStaticNode(el);
      if (clone) wrap.appendChild(clone);
      return { el: wrap, rect };
    }

    function applyOutlineRect(el, rect) {
      el.style.left = `${rect.x.toFixed(2)}px`;
      el.style.top = `${rect.y.toFixed(2)}px`;
      el.style.width = `${rect.w.toFixed(2)}px`;
      el.style.height = `${rect.h.toFixed(2)}px`;
    }

    function buildSplitOutlinesFromPlanner(pRect, refCtaW) {
      const splitW = snapPhysicalPx(Math.min(pRect.w - 40, Math.max(40, refCtaW)));
      const rightX = pRect.x + splitW;
      const rightW = Math.max(20, pRect.w - splitW);
      return {
        cta: { x: pRect.x, y: pRect.y, w: splitW, h: pRect.h },
        track: { x: rightX, y: pRect.y, w: rightW, h: pRect.h },
        trigger: { x: rightX, y: pRect.y, w: rightW, h: pRect.h },
      };
    }

    function measureDeckSource(brand) {
      if (brand === 'deepseek') {
        const planner = measureLayoutRect(plannerMiniEl, viewExpandedEl);
        if (!planner) return null;
        return { brand, planner };
      }
      const cta = measureLayoutRect(ctaEl, viewExpandedEl);
      const track = measureLayoutRect(trackEl, viewExpandedEl);
      const trigger = measureLayoutRect(triggerEl, viewExpandedEl);
      if (!cta || !track || !trigger) return null;
      return {
        brand,
        cta,
        track,
        trigger,
        isUiaStacked: Boolean(winDeckWrapEl && !winDeckWrapEl.classList.contains('is-single')),
      };
    }

    function measureRowRects(gridEl) {
      const rows = getMenuRowElements(gridEl);
      const rects = [];
      for (const row of rows) {
        const r = measureLayoutRect(row, viewExpandedEl);
        if (!r) return null;
        rects.push({ el: row, rect: r });
      }
      return rects;
    }

    function snapTo(brand) {
      const target = brand === 'harness' ? 'harness' : 'deepseek';
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      const oldTransition = activeTransition;
      activeTransition = null;
      ++transitionId;

      if (oldTransition) {
        clearStageAndMorphClass();
        morphEngine?.endExternalGeometry?.(oldTransition.id, 'snap');
        sparkleController?.endBrandTransition?.({ width: 0, height: 0, interrupted: true });
      }

      applyVisual(target);
      setHeroColor(target === 'harness' ? 1 : 0);
      settledBrand = target;
    }

    function interrupt(reason = 'external') {
      if (!activeTransition) return;
      const { id, targetBrand, lastFrame } = activeTransition;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      activeTransition = null;
      ++transitionId;

      clearStageAndMorphClass();
      applyVisual(targetBrand);
      setHeroColor(targetBrand === 'harness' ? 1 : 0);
      settledBrand = targetBrand;

      morphEngine?.endExternalGeometry?.(id, 'interrupt');
      sparkleController?.endBrandTransition?.({
        width: lastFrame?.shell?.width || 432,
        height: lastFrame?.shell?.height || 378,
        interrupted: true,
        reason,
      });
    }

    function cleanupAndDegrade(id, target) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      activeTransition = null;
      clearStageAndMorphClass();
      applyVisual(target);
      setHeroColor(target === 'harness' ? 1 : 0);
      settledBrand = target;

      if (id !== null && morphEngine?.isExternallyDriven?.()) {
        morphEngine.endExternalGeometry(id, 'snap');
      }
      const targetShell = getTargetShellRect?.(target);
      if (targetShell && currentExpandedSyncAllowed()) {
        morphEngine?.snapGeometry?.(targetShell);
      }
      sparkleController?.endBrandTransition?.({ width: 0, height: 0, interrupted: true });
    }

    function currentExpandedSyncAllowed() {
      const mode = document.getElementById('island')?.dataset?.mode;
      return mode === 'expanded';
    }

    function start(targetBrand) {
      const target = targetBrand === 'harness' ? 'harness' : 'deepseek';

      if (activeTransition && activeTransition.targetBrand === target) {
        return { reused: true, id: activeTransition.id };
      }
      if (!activeTransition && settledBrand === target) {
        return { noop: true };
      }

      const prevTransition = activeTransition;
      let ownedId = null;

      try {
        if (!heroBrandMarkEl || !viewExpandedEl || !deckMorphStageEl || !morphEngine) {
          cleanupAndDegrade(null, target);
          return { degraded: true };
        }

        // === A. 采样当前可见画面（稳态或中途反向） ===
        let durationMs = CONFIG.durationMs;
        let prevLast = null;
        let preState = null;

        if (prevTransition) {
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          prevLast = prevTransition.lastFrame;
          durationMs = Math.max(
            CONFIG.minReverseDurationMs,
            Math.round(mix(CONFIG.minReverseDurationMs, CONFIG.durationMs, clamp01(prevLast.deckProgress)))
          );

          // 若上次已处于某个目标品牌（如中途正在向 targetA 过渡），先在切换前克隆当前真实退出内容
          const curSourceBrand = prevTransition.targetBrand;
          const curDeckMeasure = measureDeckSource(curSourceBrand);
          const curComposerRect = composerMorphWrapEl
            ? measureLayoutRect(composerMorphWrapEl, viewExpandedEl)
            : null;
          const curHeroRect = measureLayoutRect(heroLogoEl, viewExpandedEl);
          const curMenuEl = curSourceBrand === 'harness' ? menuHarnessEl : menuDeepseekEl;
          const curRowRects = measureRowRects(curMenuEl);

          preState = {
            sourceBrand: curSourceBrand,
            isReversal: true,
            recession: prevLast.recession,
            composerY: prevLast.composerY,
            heroRect: curHeroRect,
            heroColorMix: prevLast.heroColorMix,
            heroPaddingPx: prevLast.heroPaddingPx,
            harnessWeight: prevLast.harnessWeight,
            outlines: prevLast.outlines,
            exitDeck: curDeckMeasure,
            exitContentInitOpacity: prevLast.targetContentOpacity,
            exitRowClones: curRowRects
              ? curRowRects.map((item, idx) => ({
                  clone: createExitRowClone(item.el, item.rect),
                  initOpacity: prevLast.targetRowStates[idx]?.opacity ?? 0,
                  initTy: prevLast.targetRowStates[idx]?.ty ?? 0,
                }))
              : [],
            targetContentInitOpacity: prevLast.exitContentOpacity,
            targetRowInitStates: prevLast.exitRowStates,
            isUiaStacked: curDeckMeasure?.isUiaStacked ?? prevLast.isUiaStacked,
            isRunning: Boolean(ctaEl?.classList.contains('is-running')),
            isPlannerActive: Boolean(plannerMiniEl?.classList.contains('subpanel-active')),
          };

          // 清除旧舞台 DOM（保留外部外壳所有权与 .is-brand-morphing）
          if (deckMorphStageEl) deckMorphStageEl.innerHTML = '';
        } else {
          const sourceBrand = settledBrand;
          const expRec = readVisualTransform(viewExpandedEl);
          const wbRec = readVisualTransform(welcomeBodyEl);
          const needsRecession =
            Math.abs(expRec.opacity - 1) > 0.01 ||
            Math.abs(expRec.scale - 1) > 0.002 ||
            Math.abs(wbRec.opacity - 1) > 0.01 ||
            Math.abs(wbRec.scale - 1) > 0.002;

          const srcDeck = measureDeckSource(sourceBrand);
          const srcComposer = composerMorphWrapEl
            ? measureLayoutRect(composerMorphWrapEl, viewExpandedEl)
            : null;
          const srcHero = measureLayoutRect(heroLogoEl, viewExpandedEl);
          const srcMenuEl = sourceBrand === 'harness' ? menuHarnessEl : menuDeepseekEl;
          const srcRows = measureRowRects(srcMenuEl);

          if (!srcDeck || !srcComposer || !srcHero || !srcRows || srcRows.length === 0) {
            onBeforePrepare?.();
            cleanupAndDegrade(null, target);
            return { degraded: true };
          }

          preState = {
            sourceBrand,
            isReversal: false,
            recession: needsRecession
              ? {
                  expOpacity: expRec.opacity,
                  expScale: expRec.scale,
                  wbOpacity: wbRec.opacity,
                  wbScale: wbRec.scale,
                }
              : null,
            composerY: srcComposer.y,
            heroRect: srcHero,
            heroColorMix: sourceBrand === 'harness' ? 1 : 0,
            heroPaddingPx: sourceBrand === 'harness' ? 0 : 2,
            harnessWeight: sourceBrand === 'harness' ? 1 : 0,
            outlines: null, // 若 sourceBrand 为 deepseek，需结合目标 cta.w 决定切分线
            exitDeck: srcDeck,
            exitContentInitOpacity: 1,
            exitRowClones: srcRows.map((item) => ({
              clone: createExitRowClone(item.el, item.rect),
              initOpacity: 1,
              initTy: 0,
            })),
            targetContentInitOpacity: 0,
            targetRowInitStates: [],
            isUiaStacked: Boolean(winDeckWrapEl && !winDeckWrapEl.classList.contains('is-single')),
            isRunning: Boolean(ctaEl?.classList.contains('is-running')),
            isPlannerActive: Boolean(plannerMiniEl?.classList.contains('subpanel-active')),
          };
        }

        // === B. 同任务冻结目标布局、关闭弹窗并测量目标终点 ===
        onBeforePrepare?.();

        const id = ++transitionId;
        ownedId = id;
        const shellStart = morphEngine.beginExternalGeometry(id);
        const targetShellRect = getTargetShellRect(target);

        viewExpandedEl.style.setProperty('--brand-morph-frozen-h', `${targetShellRect.height}px`);
        viewExpandedEl.style.setProperty('--deck-real-chrome', '0');
        viewExpandedEl.classList.add('is-brand-morphing');
        harnessDeckEl?.classList.remove('uses-morph-outline');

        applyVisual(target);

        const targetDeck = measureDeckSource(target);
        const targetComposerRect = composerMorphWrapEl
          ? measureLayoutRect(composerMorphWrapEl, viewExpandedEl)
          : null;
        const targetHeroRect = measureLayoutRect(heroLogoEl, viewExpandedEl);
        const targetMenuEl = target === 'harness' ? menuHarnessEl : menuDeepseekEl;
        const targetRows = measureRowRects(targetMenuEl);

        if (!targetDeck || !targetComposerRect || !targetHeroRect || !targetRows || targetRows.length === 0) {
          cleanupAndDegrade(id, target);
          return { degraded: true };
        }

        const isTargetHarness = target === 'harness';
        const refCtaW = isTargetHarness
          ? targetDeck.cta.w
          : preState.exitDeck?.cta?.w || preState.outlines?.cta?.w || 126;

        const sourceOutlines =
          preState.outlines ||
          (preState.sourceBrand === 'deepseek'
            ? buildSplitOutlinesFromPlanner(preState.exitDeck.planner, refCtaW)
            : {
                cta: preState.exitDeck.cta,
                track: preState.exitDeck.track,
                trigger: preState.exitDeck.trigger,
              });

        const targetOutlines = isTargetHarness
          ? {
              cta: targetDeck.cta,
              track: targetDeck.track,
              trigger: targetDeck.trigger,
            }
          : buildSplitOutlinesFromPlanner(targetDeck.planner, refCtaW);

        // === C. 构建轮廓舞台与退出快照，锁定真实交互 ===
        setTargetsInert(true);

        const outlineCta = createOutlineShell('outline-cta', {
          isRunning: preState.isRunning,
          isPlannerActive: preState.isPlannerActive,
        });
        const outlineTrack = createOutlineShell('outline-track', {
          isPlannerActive: preState.isPlannerActive,
        });
        const outlineTrigger = createOutlineShell('outline-trigger', {
          isPlannerActive: preState.isPlannerActive,
        });

        const triggerGroupEl = document.createElement('div');
        triggerGroupEl.className = 'deck-outline-trigger-group';

        const showStackedLip = isTargetHarness ? targetDeck.isUiaStacked : preState.isUiaStacked;
        let outlineLipEl = null;
        if (showStackedLip) {
          outlineLipEl = document.createElement('div');
          outlineLipEl.className = 'deck-outline-lip';
          triggerGroupEl.appendChild(outlineLipEl);
        }
        triggerGroupEl.appendChild(outlineTrigger.shell);

        // 挂载图层顺序：triggerGroup(z=1), cta(z=2), track(z=2)
        outlineCta.shell.style.zIndex = '2';
        outlineTrack.shell.style.zIndex = '2';
        deckMorphStageEl.appendChild(triggerGroupEl);
        deckMorphStageEl.appendChild(outlineCta.shell);
        deckMorphStageEl.appendChild(outlineTrack.shell);

        // 挂载退出内容快照（仅文字/图标内容，背景与边框已置透明）
        const exitDeckItems = [];
        if (preState.exitDeck?.brand === 'deepseek') {
          const w = createExitDeckWrapper(plannerMiniEl, preState.exitDeck.planner);
          if (w) {
            deckMorphStageEl.appendChild(w.el);
            exitDeckItems.push({ kind: 'planner', ...w, initOpacity: preState.exitContentInitOpacity });
          }
        } else if (preState.exitDeck?.brand === 'harness') {
          [
            ['cta', ctaEl, preState.exitDeck.cta],
            ['track', trackEl, preState.exitDeck.track],
            ['trigger', triggerEl, preState.exitDeck.trigger],
          ].forEach(([kind, node, rect]) => {
            const w = createExitDeckWrapper(node, rect);
            if (w) {
              deckMorphStageEl.appendChild(w.el);
              exitDeckItems.push({ kind, ...w, initOpacity: preState.exitContentInitOpacity });
            }
          });
        }

        const exitRowItems = [];
        preState.exitRowClones.forEach((item) => {
          if (!item.clone) return;
          deckMorphStageEl.appendChild(item.clone.el);
          exitRowItems.push({
            el: item.clone.el,
            rect: item.clone.rect,
            initOpacity: item.initOpacity,
            initTy: item.initTy,
          });
        });

        const targetRowItems = targetRows.map((item, idx) => ({
          el: item.el,
          rect: item.rect,
          initOpacity: preState.targetRowInitStates[idx]?.opacity ?? 0,
          initTy: preState.targetRowInitStates[idx]?.ty ?? CONFIG.rowShiftInPx,
        }));

        const targetDeckMeta = isTargetHarness
          ? {
              kind: 'harness',
              cta: { el: ctaContentEl, rect: targetDeck.cta },
              track: { el: trackContentEl, rect: targetDeck.track },
              trigger: { el: triggerContentEl, rect: targetDeck.trigger },
            }
          : {
              kind: 'planner',
              planner: { el: plannerContentEl, rect: targetDeck.planner },
            };

        const transition = {
          id,
          sourceBrand: preState.sourceBrand,
          targetBrand: target,
          startTime: performance.now(),
          durationMs,
          shellStart: {
            width: shellStart.width,
            height: shellStart.height,
            radius: shellStart.radius,
            scale: shellStart.scale,
            morphEnergy: shellStart.morphEnergy,
          },
          shellEnd: {
            width: targetShellRect.width,
            height: targetShellRect.height,
            radius: targetShellRect.radius,
          },
          recession: preState.recession,
          fromComposerY: preState.composerY,
          targetComposerRect,
          fromTriggerSync: prevLast?.triggerSync ?? (isTargetHarness ? 0 : 1),
          heroDyOffset: preState.heroRect.y - targetHeroRect.y,
          fromRipple: prevLast?.ripple,
          sourceRippleY: prevLast?.ripple?.y ?? preState.heroRect.y + preState.heroRect.h / 2,
          targetRippleY: targetHeroRect.y + targetHeroRect.h / 2,
          fromColorMix: preState.heroColorMix,
          toColorMix: isTargetHarness ? 1 : 0,
          fromPadding: preState.heroPaddingPx,
          toPadding: isTargetHarness ? 0 : 2,
          fromHarnessWeight: preState.harnessWeight,
          toHarnessWeight: isTargetHarness ? 1 : 0,
          sourceOutlines,
          targetOutlines,
          isRunning: preState.isRunning,
          isUiaStacked: showStackedLip,
          outlinesUi: { outlineCta, outlineTrack, outlineTrigger, triggerGroupEl },
          exitDeckItems,
          exitRowItems,
          targetDeckMeta,
          targetContentInitOpacity: preState.targetContentInitOpacity,
          targetRowItems,
          lastFrame: null,
        };

        activeTransition = transition;
        heroLogoEl?.classList.add('is-brand-swapping');
        if (brandRippleEl) {
          // 目标中心在准备阶段确定，逐帧只写 transform 和 opacity。
          brandRippleEl.style.top = `${transition.targetRippleY.toFixed(2)}px`;
          if (!transition.fromRipple) brandRippleEl.dataset.brand = target;
        }

        sparkleController?.beginBrandTransition?.({
          maxWidth: Math.max(shellStart.width, targetShellRect.width),
          maxHeight: Math.max(shellStart.height, targetShellRect.height),
          width: shellStart.width,
          height: shellStart.height,
          now: transition.startTime,
        });

        // 同步写入第 0 帧：首帧几何与退出前的可见画面完全对齐
        renderAtTime(transition, transition.startTime);
        morphEngine.flushExternalBounds(id, transition.startTime, { force: false });

        rafId = requestAnimationFrame(step);
        return { started: true, id };
      } catch {
        onBeforePrepare?.();
        cleanupAndDegrade(ownedId, target);
        return { degraded: true };
      }
    }

    function renderAtTime(tr, now) {
      const elapsed = Math.max(0, now - tr.startTime);
      const u = clamp01(elapsed / tr.durationMs);
      const shellP = ease(clamp01(u / CONFIG.shellEndU));
      const deckU = clamp01(u / CONFIG.deckEndU);
      // 原版曲线前段推进较快。引导行、底栏轮廓和内容一起放慢，仍在原帧交接真实控件。
      const deckP = ease(deckU - CONFIG.deckEaseDelay * deckU * (1 - deckU));

      // 1. 外壳与输入栏（同源 shellP，严格锁相）
      const shellW = mix(tr.shellStart.width, tr.shellEnd.width, shellP);
      const shellH = mix(tr.shellStart.height, tr.shellEnd.height, shellP);
      const shellR = mix(tr.shellStart.radius, tr.shellEnd.radius, shellP);
      const shellScale = mix(tr.shellStart.scale, 1, shellP);
      const speedPulse = Math.sin(Math.PI * clamp01(u / CONFIG.shellEndU));
      const energy = clamp01(mix(tr.shellStart.morphEnergy, 0, shellP) + speedPulse * 0.48);

      morphEngine.applyExternalGeometry(tr.id, {
        width: shellW,
        height: shellH,
        radius: shellR,
        scale: shellScale,
        morphEnergy: energy,
      });

      const curComposerY = mix(tr.fromComposerY, tr.targetComposerRect.y, shellP);
      if (composerMorphWrapEl) {
        const composerDy = curComposerY - tr.targetComposerRect.y;
        composerMorphWrapEl.style.transform =
          Math.abs(composerDy) < 0.02 ? 'translate3d(0, 0, 0)' : `translate3d(0, ${composerDy.toFixed(2)}px, 0)`;
      }

      // 2. Hero Logo 配色与内边距（同源 u）
      const colorMix = mix(tr.fromColorMix, tr.toColorMix, smoothstep(CONFIG.colorStartU, CONFIG.colorEndU, u));
      setHeroColor(colorMix);

      const curPadding = mix(tr.fromPadding, tr.toPadding, ease(u));
      if (heroLogoEl) {
        heroLogoEl.style.padding = `${curPadding.toFixed(2)}px`;
        if (Math.abs(tr.heroDyOffset) > 0.15) {
          const heroDy = mix(tr.heroDyOffset, 0, shellP);
          heroLogoEl.style.transform = `translate3d(0, ${heroDy.toFixed(2)}px, 0)`;
        }
      }

      // 3. 原版涟漪只向外扩散。这里缩短绽放，留出更长的回缩，在控件交接时收定半径，再淡尽余光。
      let ripple = null;
      if (brandRippleEl) {
        const from = tr.fromRipple;
        const returnStartU = from ? 0 : CONFIG.rippleBloomEndU;
        const bloomP = ease(u / CONFIG.rippleBloomEndU);
        const radiusReturnP = smoothstep(returnStartU, CONFIG.handoffStartU, u);
        const fadeP = smoothstep(returnStartU, CONFIG.rippleFadeEndU, u);
        const bloomScale = from?.scale ?? mix(0.18, 2.3, bloomP);
        const scale = mix(bloomScale, Math.min(bloomScale, CONFIG.rippleRestScale), radiusReturnP);
        const bloomAlpha = from?.alpha ?? (smoothstep(0, CONFIG.rippleRiseP, bloomP) * mix(0.30, 0.20, bloomP));
        const alpha = bloomAlpha * (1 - fadeP);
        const y = mix(tr.sourceRippleY, tr.targetRippleY, shellP);
        brandRippleEl.style.opacity = alpha.toFixed(3);
        brandRippleEl.style.transform = `translateY(${(y - tr.targetRippleY).toFixed(2)}px) scale(${scale.toFixed(3)})`;
        if (alpha >= 0.0005) ripple = { scale, alpha, y };
      }

      // 4. 若准备前存在菜单退缩，随 shellP 平滑归位
      if (tr.recession) {
        if (viewExpandedEl) {
          const eo = mix(tr.recession.expOpacity, 1, shellP);
          const es = mix(tr.recession.expScale, 1, shellP);
          viewExpandedEl.style.opacity = eo.toFixed(3);
          viewExpandedEl.style.transform = `scale(${es.toFixed(4)})`;
        }
        if (welcomeBodyEl) {
          const wo = mix(tr.recession.wbOpacity, 1, shellP);
          const ws = mix(tr.recession.wbScale, 1, shellP);
          welcomeBodyEl.style.opacity = wo.toFixed(3);
          welcomeBodyEl.style.transform = `scale(${ws.toFixed(4)})`;
        }
      }

      // 5. 控制区 3 分区轮廓 + 窗口背板同组编排
      const returningToPlanner = tr.targetBrand === 'deepseek';
      const harnessWeight = mix(tr.fromHarnessWeight, tr.toHarnessWeight, deckP);
      // 回缩时，轮廓底边和输入栏用同一进度插值，保留两端布局之间的间距。
      const verticalP = returningToPlanner ? shellP : deckP;
      const curCta = mixRect(tr.sourceOutlines.cta, tr.targetOutlines.cta, deckP, verticalP);
      const curTrack = mixRect(tr.sourceOutlines.track, tr.targetOutlines.track, deckP, verticalP);
      const curTrigger = mixRect(tr.sourceOutlines.trigger, tr.targetOutlines.trigger, deckP, verticalP);

      const { outlineCta, outlineTrack, outlineTrigger, triggerGroupEl } = tr.outlinesUi;
      applyOutlineRect(outlineCta.shell, curCta);
      applyOutlineRect(outlineTrack.shell, curTrack);
      applyOutlineRect(triggerGroupEl, curTrigger);

      const styleT = smoothstep(CONFIG.styleStartP, CONFIG.styleEndP, harnessWeight);
      const gapX = curTrack.x - (curCta.x + curCta.w);
      const seamVis = smoothstep(CONFIG.seamGapFadeStartPx, CONFIG.seamGapFadeEndPx, gapX);
      const triggerVis = smoothstep(CONFIG.triggerVisStartP, CONFIG.triggerVisEndP, harnessWeight);
      const exitDecay = smoothstep(0, CONFIG.exitContentEndP, deckP);
      const triggerSync = mix(tr.fromTriggerSync, returningToPlanner ? 1 : 0, exitDecay);

      const ctaOuterR = mix(14, 20, styleT);
      const ctaInnerR = mix(0, 20, seamVis);
      outlineCta.shell.style.borderRadius = `${ctaOuterR.toFixed(1)}px ${ctaInnerR.toFixed(1)}px ${ctaInnerR.toFixed(1)}px ${ctaOuterR.toFixed(1)}px`;

      const trackOuterR = mix(14, 20.5, styleT);
      const trackInnerR = mix(0, 20.5, seamVis);
      outlineTrack.shell.style.borderRadius = `${trackInnerR.toFixed(1)}px ${trackOuterR.toFixed(1)}px ${trackOuterR.toFixed(1)}px ${trackInnerR.toFixed(1)}px`;

      triggerGroupEl.style.borderRadius = '14px';
      outlineTrigger.shell.style.borderRadius = '14px';

      // 共边裁切：仅当横向间隙打开后再显影 HARNESS 内侧描边
      const ctaSeamColor = tr.isRunning
        ? `rgba(224, 122, 132, ${(0.40 * seamVis).toFixed(3)})`
        : `rgba(154, 174, 255, ${(0.22 * seamVis).toFixed(3)})`;
      outlineCta.harnessLayer.style.borderRightColor = ctaSeamColor;
      outlineTrack.harnessLayer.style.borderLeftColor = `rgba(255, 255, 255, ${(0.085 * seamVis).toFixed(3)})`;

      // Planner <-> HARNESS 双层等阿尔法交叉
      const plannerBottomAlpha = constantAlphaBottom(styleT, CONFIG.harnessBgAlpha);
      outlineCta.harnessLayer.style.opacity = styleT.toFixed(3);
      outlineCta.plannerLayer.style.opacity = plannerBottomAlpha.toFixed(3);
      outlineTrack.harnessLayer.style.opacity = styleT.toFixed(3);
      outlineTrack.plannerLayer.style.opacity = plannerBottomAlpha.toFixed(3);
      // 回到备忘录时，窗口轮廓及其叠层与接管轮廓共用 HARNESS 退场进度。
      outlineTrigger.harnessLayer.style.opacity = mix(styleT, 1, triggerSync).toFixed(3);
      outlineTrigger.plannerLayer.style.opacity = (plannerBottomAlpha * (1 - triggerSync)).toFixed(3);

      // HARNESS 的阴影和半透明描边只能画一次。轮廓抵达目标的同一帧改由真实按钮绘制。
      let stageOutlineAlpha;
      if (tr.targetBrand === 'harness') {
        const moving = u < CONFIG.deckEndU;
        harnessDeckEl?.classList.toggle('uses-morph-outline', moving);
        stageOutlineAlpha = moving ? 1 : 0;
      } else {
        const realChrome = smoothstep(CONFIG.handoffStartU, 1, u);
        viewExpandedEl.style.setProperty('--deck-real-chrome', realChrome.toFixed(3));
        stageOutlineAlpha = constantAlphaBottom(realChrome, CONFIG.plannerBgAlpha);
      }
      outlineCta.shell.style.opacity = stageOutlineAlpha.toFixed(3);
      outlineTrack.shell.style.opacity = stageOutlineAlpha.toFixed(3);
      triggerGroupEl.style.opacity = (mix(triggerVis, styleT, triggerSync) * stageOutlineAlpha).toFixed(3);

      // 6. 真实目标控制内容显影（仅在专用内包层写平移与透明度）
      const targetContentIn = smoothstep(CONFIG.targetContentStartP, CONFIG.targetContentEndP, deckP);
      const targetContentOpacity = mix(tr.targetContentInitOpacity, 1, targetContentIn);

      if (tr.targetDeckMeta.kind === 'planner') {
        const pm = tr.targetDeckMeta.planner;
        if (pm.el) {
          const combCx = (curCta.x + curTrack.x + curTrack.w) * 0.5;
          const combCy = curTrack.y + curTrack.h * 0.5;
          const dstCx = pm.rect.x + pm.rect.w * 0.5;
          const dstCy = pm.rect.y + pm.rect.h * 0.5;
          pm.el.style.opacity = targetContentOpacity.toFixed(3);
          pm.el.style.transform = `translate3d(${(combCx - dstCx).toFixed(2)}px, ${(combCy - dstCy).toFixed(2)}px, 0)`;
        }
      } else {
        const pairs = [
          [tr.targetDeckMeta.cta, curCta],
          [tr.targetDeckMeta.track, curTrack],
          [tr.targetDeckMeta.trigger, curTrigger],
        ];
        for (const [meta, curR] of pairs) {
          if (!meta.el) continue;
          const dx = curR.x + curR.w * 0.5 - (meta.rect.x + meta.rect.w * 0.5);
          const dy = curR.y + curR.h * 0.5 - (meta.rect.y + meta.rect.h * 0.5);
          meta.el.style.opacity = targetContentOpacity.toFixed(3);
          meta.el.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px)`;
        }
      }

      // 7. 退出控制内容快照（跟随对应轮廓中心淡出）
      for (const item of tr.exitDeckItems) {
        const curAlpha = mix(item.initOpacity, 0, exitDecay);
        let cx = item.rect.x + item.rect.w * 0.5;
        let cy = item.rect.y + item.rect.h * 0.5;
        if (item.kind === 'planner') {
          cx = (curCta.x + curTrack.x + curTrack.w) * 0.5;
          cy = curTrack.y + curTrack.h * 0.5;
        } else if (item.kind === 'cta') {
          cx = curCta.x + curCta.w * 0.5;
          cy = curCta.y + curCta.h * 0.5;
        } else if (item.kind === 'track') {
          cx = curTrack.x + curTrack.w * 0.5;
          cy = curTrack.y + curTrack.h * 0.5;
        } else if (item.kind === 'trigger') {
          cx = curTrigger.x + curTrigger.w * 0.5;
          cy = curTrigger.y + curTrigger.h * 0.5;
        }
        const tx = cx - item.rect.w * 0.5;
        const ty = cy - item.rect.h * 0.5;
        item.el.style.opacity = curAlpha.toFixed(3);
        item.el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
      }
      const exitContentOpacity = tr.exitDeckItems.length > 0 ? mix(tr.exitDeckItems[0].initOpacity, 0, exitDecay) : 0;

      // 8. 引导行整行交接（同步区间交叉显隐，<=4 CSS px 轻位移）
      const exitRowStates = [];
      for (let i = 0; i < tr.exitRowItems.length; i++) {
        const row = tr.exitRowItems[i];
        const off = i * CONFIG.rowStaggerP;
        const pOut = smoothstep(CONFIG.rowOutStartP + off, CONFIG.rowOutEndP + off, deckP);
        const op = mix(row.initOpacity, 0, pOut);
        const ty = mix(row.initTy, CONFIG.rowShiftOutPx, pOut);
        row.el.style.opacity = op.toFixed(3);
        row.el.style.transform = `translate3d(0, ${ty.toFixed(2)}px, 0)`;
        exitRowStates.push({ opacity: op, ty });
      }

      const targetRowStates = [];
      for (let i = 0; i < tr.targetRowItems.length; i++) {
        const row = tr.targetRowItems[i];
        const off = i * CONFIG.rowStaggerP;
        const pIn = smoothstep(CONFIG.rowInStartP + off, CONFIG.rowInEndP + off, deckP);
        const op = mix(row.initOpacity, 1, pIn);
        const ty = mix(row.initTy, 0, pIn);
        row.el.style.opacity = op.toFixed(3);
        row.el.style.transform = `translate3d(0, ${ty.toFixed(2)}px, 0)`;
        targetRowStates.push({ opacity: op, ty });
      }

      // 9. 更新星尘背景帧并保存断点帧快照
      sparkleController?.updateBrandTransition?.({
        now,
        width: shellW,
        height: shellH,
        morphEnergy: energy,
      });

      tr.lastFrame = {
        u,
        shellProgress: shellP,
        deckProgress: deckP,
        harnessWeight,
        triggerSync,
        recession: tr.recession
          ? {
              expOpacity: mix(tr.recession.expOpacity, 1, shellP),
              expScale: mix(tr.recession.expScale, 1, shellP),
              wbOpacity: mix(tr.recession.wbOpacity, 1, shellP),
              wbScale: mix(tr.recession.wbScale, 1, shellP),
            }
          : null,
        shell: {
          width: shellW,
          height: shellH,
          radius: shellR,
          scale: shellScale,
          morphEnergy: energy,
        },
        composerY: curComposerY,
        ripple,
        heroColorMix: colorMix,
        heroPaddingPx: curPadding,
        outlines: { cta: curCta, track: curTrack, trigger: curTrigger },
        isUiaStacked: tr.isUiaStacked,
        targetContentOpacity,
        exitContentOpacity,
        targetRowStates,
        exitRowStates,
      };

      return { u, shellW, shellH };
    }

    function step(now) {
      const tr = activeTransition;
      if (!tr || tr.id !== transitionId) {
        rafId = null;
        return;
      }

      const frame = renderAtTime(tr, now);
      morphEngine.flushExternalBounds(tr.id, now, { force: false });

      if (frame.u < 1) {
        rafId = requestAnimationFrame(step);
        return;
      }

      // 正常完成：先落定精确状态，再清理舞台与冻结样式，最后释放外壳和触发回调
      rafId = null;
      activeTransition = null;
      settledBrand = tr.targetBrand;

      setHeroColor(tr.targetBrand === 'harness' ? 1 : 0);
      clearStageAndMorphClass();
      morphEngine.endExternalGeometry(tr.id, 'complete');
      sparkleController?.endBrandTransition?.({
        width: tr.shellEnd.width,
        height: tr.shellEnd.height,
        interrupted: false,
      });

      onComplete?.({ brand: tr.targetBrand, transitionId: tr.id });
    }

    return {
      start,
      interrupt,
      snapTo,
      isTransitioning: () => Boolean(activeTransition),
      getState: () => ({
        settledBrand,
        targetBrand: activeTransition ? activeTransition.targetBrand : settledBrand,
        transitionId,
        activeId: activeTransition ? activeTransition.id : null,
      }),
    };
  }

  global.createBrandMorphController = createBrandMorphController;
})(window);
