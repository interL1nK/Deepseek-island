/**
 * 时间规划公共计算模块（供灵动岛主窗口 mini 进度条与附属时间规划视窗共同复用）。
 * 统一日期格式化、分钟解析、实时时间差文案、时间段光影氛围映射以及逐日分组排序逻辑。
 */
window.DeepseekPlannerUtils = (() => {
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getLocalDateStr(d = new Date()) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function addDays(baseDate, offsetDays) {
    return new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + offsetDays);
  }

  function parseDateStr(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function getDayDiff(dateStr, now = new Date()) {
    const target = parseDateStr(dateStr);
    if (!target) return 0;
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((target - today) / 86_400_000);
  }

  /**
   * 格式化清晰友好的逐日标题（如「今天 · 11月26日 周四」「明天 · 11月27日 周五」「12月3日 · 周四 · 7天后」）。
   */
  function formatDayHeading(dateStr, now = new Date()) {
    const d = parseDateStr(dateStr);
    if (!d) {
      return { shortLabel: dateStr, dateLabel: dateStr, weekday: '', dayNum: '--', fullLabel: dateStr, dayDiff: 0 };
    }
    const diff = getDayDiff(dateStr, now);
    const weekday = WEEKDAYS[d.getDay()];
    const md = `${d.getMonth() + 1}月${d.getDate()}日`;

    let rel = weekday;
    if (diff === 0) rel = '今天';
    else if (diff === 1) rel = '明天';
    else if (diff === 2) rel = '后天';
    else if (diff === -1) rel = '昨天';

    const suffix =
      diff === 0 || diff === 1 || diff === 2
        ? `${md} ${weekday}`
        : diff > 2
        ? `${weekday} · ${diff}天后`
        : `${weekday} · ${Math.abs(diff)}天前`;

    return {
      shortLabel: rel,
      dateLabel: md,
      weekday,
      dayNum: String(d.getDate()).padStart(2, '0'),
      fullLabel: diff === 0 || diff === 1 || diff === 2 ? `${rel} · ${md} ${weekday}` : `${md} · ${suffix}`,
      dayDiff: diff,
    };
  }

  function parseMinutes(hhmm) {
    if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  }

  function formatDurationMinutes(absMins) {
    const mins = Math.max(0, Math.round(absMins));
    if (mins < 60) return `${mins}分`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m === 0 ? `${h}小时` : `${h}小时${m}分`;
  }

  /**
   * 根据一天中的分钟数（0~1439）映射所属光影氛围阶段与天体轨迹坐标。
   * 用于页面随真实时间流转以及鼠标悬停进度条便签时平滑切换对应时段氛围。
   * @param {number} minutesOfDay
   */
  function getTimeAtmosphere(minutesOfDay) {
    const mins = Math.max(0, Math.min(1439, Number(minutesOfDay) || 0));
    const hour = mins / 60;

    // 太阳/月亮在顶部穹顶的柔和抛物线轨迹（x: 12% -> 88%, y: 低 -> 高 -> 低）
    const isDaytime = hour >= 6 && hour < 18.5;
    let arcProgress = 0.5;
    if (isDaytime) {
      arcProgress = (hour - 6) / 13.5;
    } else {
      const nightHours = hour >= 19.5 ? hour - 19.5 : hour + 4.5;
      arcProgress = nightHours / 10.5;
    }
    const orbX = 12 + arcProgress * 76;
    const orbY = 34 - Math.sin(arcProgress * Math.PI) * 26;

    if (hour < 5) {
      return { phase: 'late-night', name: '深夜', icon: '🌌', tagline: '星夜沉静', orbX, orbY };
    }
    if (hour < 8) {
      return { phase: 'dawn', name: '破晓', icon: '🌅', tagline: '晨曦微露', orbX, orbY };
    }
    if (hour < 11.5) {
      return { phase: 'morning', name: '上午', icon: '🌤️', tagline: '清朗晨光', orbX, orbY };
    }
    if (hour < 14.5) {
      return { phase: 'noon', name: '正午', icon: '☀️', tagline: '晴日当空', orbX, orbY };
    }
    if (hour < 17.5) {
      return { phase: 'afternoon', name: '午后', icon: '⛅', tagline: '暖阳斜照', orbX, orbY };
    }
    if (hour < 18.5) {
      return { phase: 'dusk', name: '黄昏', icon: '🌇', tagline: '落日熔金', orbX, orbY };
    }
    return { phase: 'night', name: '夜晚', icon: '🌙', tagline: '月华流光', orbX, orbY };
  }

  /**
   * 计算单条日程相对于当前时刻的状态与可读时间差。
   * @param {object} item
   * @param {Date} [now]
   */
  function evaluateItemTiming(item, now = new Date()) {
    if (item.done) {
      return { kind: 'done', label: '已完成', sortDiff: Infinity };
    }

    const today = getLocalDateStr(now);
    const nowMins = now.getHours() * 60 + now.getMinutes();

    if (item.date === today) {
      const startMins = parseMinutes(item.startTime);
      const endMins = parseMinutes(item.endTime);

      if (startMins === null) {
        return { kind: 'upcoming', label: '今日待办', sortDiff: 4000 };
      }
      if (endMins !== null && nowMins >= startMins && nowMins < endMins) {
        return {
          kind: 'ongoing',
          label: `进行中 · 剩${formatDurationMinutes(endMins - nowMins)}`,
          sortDiff: -1,
        };
      }
      if (nowMins < startMins) {
        const diff = startMins - nowMins;
        return {
          kind: diff <= 30 ? 'urgent' : 'upcoming',
          label: `还有 ${formatDurationMinutes(diff)}`,
          sortDiff: diff,
        };
      }
      const passed = nowMins - (endMins ?? startMins);
      return {
        kind: 'overdue',
        label: passed <= 1 ? '刚刚开始' : `已过 ${formatDurationMinutes(passed)}`,
        sortDiff: 5000 + passed,
      };
    }

    const dayDiff = getDayDiff(item.date, now);

    if (dayDiff === 1) {
      return {
        kind: 'upcoming',
        label: item.startTime ? `明天 ${item.startTime}` : '明天',
        sortDiff: 20000,
      };
    }
    if (dayDiff > 1) {
      return {
        kind: 'upcoming',
        label: `${dayDiff}天后`,
        sortDiff: 20000 + dayDiff * 1440,
      };
    }
    return {
      kind: 'overdue',
      label: `逾期 ${Math.abs(dayDiff)}天`,
      sortDiff: 9000,
    };
  }

  /**
   * 从待办列表选出最需要关注的一条（进行中 > 今日即将开始 > 今日待办 > 逾期 > 后续日期）。
   */
  function pickFocusItem(items, now = new Date()) {
    const pending = (items || [])
      .filter((it) => !it.done)
      .map((item) => ({ item, timing: evaluateItemTiming(item, now) }))
      .sort((a, b) => a.timing.sortDiff - b.timing.sortDiff);
    return pending[0] || null;
  }

  /**
   * 将日程按精确日期（YYYY-MM-DD）分组并升序排列，避免未来日期混杂堆叠。
   */
  function groupItemsByDate(items) {
    const map = new Map();
    for (const item of items || []) {
      const key = item.date || getLocalDateStr();
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(item);
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, list]) => ({ date, items: list }));
  }

  /**
   * 生成顶部日期切换条的日期集合：未来连续 7 天 + 所有含日程的额外精确日期。
   */
  function buildDateStripDays(items, now = new Date(), minDays = 7) {
    const dateSet = new Set();
    for (let i = 0; i < minDays; i++) {
      dateSet.add(getLocalDateStr(addDays(now, i)));
    }
    for (const item of items || []) {
      if (item?.date && /^\d{4}-\d{2}-\d{2}$/.test(item.date)) {
        dateSet.add(item.date);
      }
    }
    return Array.from(dateSet).sort((a, b) => a.localeCompare(b));
  }

  return {
    escapeHtml,
    getLocalDateStr,
    addDays,
    parseDateStr,
    getDayDiff,
    formatDayHeading,
    parseMinutes,
    formatDurationMinutes,
    getTimeAtmosphere,
    evaluateItemTiming,
    pickFocusItem,
    groupItemsByDate,
    buildDateStripDays,
  };
})();
