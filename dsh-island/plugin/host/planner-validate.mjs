/**
 * 模型输出校验：禁止把原文里推不出来的时间「补」进去。
 *
 * 背景：DeepSeek 本身读不了图，它看到的是视觉插件转述的画面文字。
 * 模型很容易在这种二手信息上「合理化」——用户没说时间，它按常识补一个。
 * 提示词里的约束只是软要求，这里做硬校验。
 *
 * 【核心原则】校验的是「能不能从原文推出这个时刻」，不是「原文里有没有这串字符」。
 *
 * 反例（曾经因此误杀正确结果）：
 *   用户打「明天七点到八点半晚自习」
 *   模型正确换算成 startTime=19:00 endTime=20:30
 *   旧的逐字匹配校验："19:00 在原文中找不到" → 丢弃
 *
 * 所以这里要真的理解中文时间表达：
 *   19:00  ←  七点 / 7点 / 十九点 / 晚上七点 / 7:00
 *   20:30  ←  八点半 / 8点半 / 20:30
 *   真幻觉：用户只说「开会」，模型给 09:00 → 必须拒绝
 */

/**
 * @typedef {object} Rejection
 * @property {string} title
 * @property {string} reason
 */

/** 中文数字 → 阿拉伯数字（覆盖 0-59 的常见写法）。 */
const CN_DIGITS = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
}

/**
 * 把中文数字串转成数值，例如 七→7、十一→11、二十→20、二十五→25。
 * @param {string} text
 * @returns {number|null}
 */
function parseChineseNumber(text) {
  if (!text) return null
  if (Object.prototype.hasOwnProperty.call(CN_DIGITS, text)) return CN_DIGITS[text]
  const match = text.match(/^([一二两三四五六七八九])?十([一二三四五六七八九])?$/)
  if (match) {
    const tens = match[1] ? CN_DIGITS[match[1]] : 1
    const ones = match[2] ? CN_DIGITS[match[2]] : 0
    return tens * 10 + ones
  }
  return null
}

/**
 * 从文本里抽出所有「看起来是时刻」的表达，转成 { hour, minute }。
 *
 * 支持：
 *   7:00 / 7：00 / 19:30        阿拉伯数字冒号格式
 *   七点 / 7点 / 十九点          点/时格式
 *   七点半 / 7点半 / 八点十五     带分钟
 *   晚上七点 / 下午3点           带时段前缀
 *
 * @param {string} text
 * @returns {Array<{ hour: number, minute: number }>}
 */
function extractClocks(text) {
  const found = []
  const source = String(text ?? '')

  // 1) 阿拉伯数字冒号：19:00 / 7：30
  const colonRe = /(\d{1,2})\s*[:：]\s*(\d{2})/g
  let m
  while ((m = colonRe.exec(source)) !== null) {
    const hour = Number(m[1])
    const minute = Number(m[2])
    if (hour <= 23 && minute <= 59) found.push({ hour, minute })
  }

  // 2) 中文/阿拉伯「点」格式：七点半 / 8点15 / 十九点 / 七点三十分
  //    分钟部分必须紧跟「点」，中间不许有空格——否则「七点 八点半」
  //    会把下一个时刻的小时数字误当成分钟。
  const cnNum = '[零〇一二两三四五六七八九十]'
  const anyNum = `(?:\\d{1,2}|${cnNum}{1,3})`
  const dotRe = new RegExp(`(${anyNum})[点时](半|${anyNum}\\s*分|(?=${anyNum})${anyNum})?`, 'g')
  while ((m = dotRe.exec(source)) !== null) {
    const hourRaw = m[1]
    const hour = /^\d+$/.test(hourRaw) ? Number(hourRaw) : parseChineseNumber(hourRaw)
    if (hour === null || hour > 23) continue

    let minute = 0
    const tail = (m[2] ?? '').trim()
    if (tail) {
      if (tail.startsWith('半')) {
        minute = 30
      } else {
        const numRaw = tail.replace(/分$/, '').trim()
        const parsed = /^\d+$/.test(numRaw) ? Number(numRaw) : parseChineseNumber(numRaw)
        if (parsed !== null && parsed <= 59) minute = parsed
      }
    }
    found.push({ hour, minute })
  }

  return found
}

/**
 * 时刻是否能在证据里找到（含中文数字换算与 12/24 小时等价）。
 *
 * @param {string} clock - 规范化的 HH:MM
 * @param {string[]} evidence
 * @returns {boolean}
 */
function clockSupportedBy(clock, evidence) {
  const [hhRaw, mmRaw] = clock.split(':')
  const hour = Number(hhRaw)
  const minute = Number(mmRaw)
  const hay = evidence.join('\n')

  // 先把原文里所有「点/冒号」表达抽出来，逐个比对数值。
  for (const candidate of extractClocks(hay)) {
    if (candidate.minute !== minute) continue
    // 24 小时等价：19:00 ≡ 晚上7点 ≡ 7:00（口语省略上午下午）
    if (candidate.hour === hour) return true
    if (candidate.hour === hour - 12) return true
    if (candidate.hour === hour + 12) return true
  }

  // 兜底：纯字符串包含（覆盖「19:00」直接写出来的情况）
  const patterns = [`${clock}`, `${hhRaw}:${mmRaw}`, `${hhRaw}：${mmRaw}`]
  return patterns.some((pattern) => hay.includes(pattern))
}

/**
 * 标题是否有原文佐证。
 *
 * 与时刻不同，标题允许模型做轻度归纳（「开会」→「会议」），
 * 但必须有实际重叠：取标题里最长的非空白片段，检查它是否出现在原文中，
 * 或者原文里有足够长的片段出现在标题中。
 *
 * @param {string} title
 * @param {string[]} evidence
 * @returns {boolean}
 */
function titleSupportedBy(title, evidence) {
  const hay = evidence.join('\n').toLowerCase()
  const titleLower = title.toLowerCase()

  // 原文里出现完整标题（或标题是原文的子串）
  if (hay.includes(titleLower)) return true

  const parts = title
    .split(/[\s,，、.。:：;；|/\\()（）[\]【】]+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2)

  // 标题任一片段出现在原文
  if (parts.some((part) => hay.includes(part.toLowerCase()))) return true

  // 原文任一片段出现在标题（处理「开会」→「14:30 开会」这类归纳）
  const hayParts = evidence
    .join(' ')
    .split(/[\s,，、.。:：;；|/\\()（）[\]【】]+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2)
  return hayParts.some((part) => titleLower.includes(part.toLowerCase()))
}

/**
 * @param {unknown} value
 * @returns {string} 合法的 HH:MM，否则空串
 */
function normalizeClock(value) {
  if (!value || typeof value !== 'string') return ''
  const match = value.trim().match(/^(\d{1,2})[:：](\d{2})$/)
  if (!match) return ''
  const hh = Number(match[1])
  const mm = Number(match[2])
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return ''
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

/**
 * 校验并净化模型给出的条目。
 *
 * @param {unknown[]} items - 模型输出的 upsert 条目
 * @param {object} [options]
 * @param {string[]} [options.evidence] - 可用于佐证的文字（用户原话 / 画面文字）
 * @param {string} [options.targetDate] - 用户没给日期时的兜底目标日期
 * @returns {{ accepted: unknown[], rejected: Rejection[] }}
 */
export function sanitizePlannerItems(items, options = {}) {
  const accepted = []
  const rejected = []
  const evidence = Array.isArray(options.evidence) ? options.evidence : []
  const targetDate = String(options.targetDate ?? '').trim()

  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw || typeof raw !== 'object') continue
    const title = String(raw.title ?? '').trim()
    if (!title) continue

    // 1) 日期：模型给了就用；没给时，有 targetDate 就用 targetDate。
    //    仍然不默认「今天」——那是幻觉的主要来源。
    let date = String(raw.date ?? '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      if (targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
        date = targetDate
      } else {
        rejected.push({ title, reason: '缺少明确日期' })
        continue
      }
    }

    // 2) 时间只接受合法 HH:MM
    let startTime = normalizeClock(raw.startTime)
    let endTime = normalizeClock(raw.endTime)
    if (raw.startTime && !startTime) {
      rejected.push({ title, reason: `开始时间格式非法：${raw.startTime}` })
      continue
    }
    if (raw.endTime && !endTime) {
      rejected.push({ title, reason: `结束时间格式非法：${raw.endTime}` })
      continue
    }
    if (startTime && endTime && endTime < startTime) {
      rejected.push({ title, reason: '结束时间早于开始时间' })
      continue
    }

    // 3) 时间必须能从原文推出（支持中文数字与 12/24 小时换算）。
    //    这才是真正的幻觉防线：原文没有可换算的时刻，模型给出的就是编的。
    //
    //    两条不同策略：
    //      startTime 无依据 → 整条丢弃（开始时间是这条日程的核心）
    //      endTime   无依据 → 只清空结束时间，保留条目
    //    因为「用户说三点开会」这种输入天然只有开始时间，
    //    模型习惯性补一个 16:00 结束时间属于合理推断，
    //    不该因此把整条日程丢掉。
    if (evidence.length > 0) {
      if (startTime && !clockSupportedBy(startTime, evidence)) {
        rejected.push({ title, reason: `开始时间 ${startTime} 无法从原文推出` })
        continue
      }
      if (endTime && !clockSupportedBy(endTime, evidence)) {
        endTime = ''
      }
    }

    // 4) 标题需在原文中有依据
    if (evidence.length > 0 && !titleSupportedBy(title, evidence)) {
      rejected.push({ title, reason: '标题在原文中找不到依据' })
      continue
    }

    // 5) 标题瘦身：把节次、星期、教室、教师这些附加信息从标题里剥出去，
    //    塞回 note。SKILL.md 要求 title ≤20 字且只写事项本身。
    const cleaned = splitTitleAndNote(title, String(raw.note ?? '').trim());

    accepted.push({
      title: cleaned.title,
      date,
      startTime,
      endTime,
      note: cleaned.note.slice(0, 64),
      priority: ['high', 'medium', 'low'].includes(raw.priority) ? raw.priority : 'medium',
    })
  }

  return { accepted, rejected }
}

/** SKILL.md 规定标题最多 20 字。 */
const TITLE_MAX = 20;

/**
 * 从标题里剥掉不属于「事项名」的附加信息，转移到备注。
 *
 * 例：
 *   「第1-2节 高等数学」          → title=高等数学, note=第1-2节 杨琳 明德楼404
 *   「高等数学（周一1-2节·杨琳）」 → title=高等数学, note=周一1-2节 杨琳
 *
 * @param {string} title
 * @param {string} note
 * @returns {{ title: string, note: string }}
 */
function splitTitleAndNote(title, note) {
  let rest = String(title || '').trim();
  const moved = [];

  // 括号里的信息整体搬走：全角/半角 ()（）
  const parenRe = /[（(]([^）)]*)[）)]/g;
  rest = rest.replace(parenRe, (_all, inner) => {
    if (inner && inner.trim()) moved.push(inner.trim());
    return ' ';
  });

  // 开头的节次前缀：「第1-2节」「第3、4节」「1-2节」
  const sectionPrefix = /^\s*第?\s*\d+(?:\s*[-–~、,，]\s*\d+)?\s*节\s*/;
  if (sectionPrefix.test(rest)) {
    const m = rest.match(sectionPrefix);
    moved.unshift(m[0].trim());
    rest = rest.replace(sectionPrefix, '');
  }

  // 剩余部分里出现的星期，整体搬到 note。
  // 注意必须按「周X到周Y」「周X和周Y」这类连续区间整体匹配，
  // 否则「周日到周四…」会被拆成「周日」「周四」两个碎片留在标题里。
  const weekdayRangeRe =
    /(?:周|星期|礼拜)[一二三四五六日天](?:\s*(?:到|至|-|~|、|和|及)\s*(?:周|星期|礼拜)?[一二三四五六日天])*/g;
  for (const m of rest.match(weekdayRangeRe) ?? []) moved.push(m);

  // 教室/楼栋：xx楼123 / 教1-201 / A301
  const roomRe = /[\u4e00-\u9fa5A-Za-z]{1,4}\d{2,4}(?:室|教室)?/g;
  const roomCandidates = rest.match(roomRe) ?? [];
  for (const cand of roomCandidates) {
    // 只搬走看起来像房间号的（含「楼」「教」「室」或字母+数字）
    if (/(?:楼|教|室)/.test(cand) || /^[A-Za-z]\d{2,4}$/.test(cand)) moved.push(cand);
  }

  // 把上面识别出的片段从标题正文里移除（而不是只记录、不移除）
  let body = rest;
  for (const m of rest.match(weekdayRangeRe) ?? []) body = body.replace(m, ' ');
  for (const cand of roomCandidates) {
    if (/(?:楼|教|室)/.test(cand) || /^[A-Za-z]\d{2,4}$/.test(cand)) body = body.replace(cand, ' ');
  }
  // 频率限定词也不属于事项名
  body = body.replace(/每天|每日|每晚|都要|都要上|重复|每周/g, ' ');
  // 口语动词前缀：「上晚自习」「去开会」「做作业」→ 「晚自习」「开会」「作业」
  body = body.trim().replace(/^(?:要|去|上|做|参加|进行)+/, '');

  // 清理多余空白与分隔符
  rest = body
    .replace(/[\s·•|/\\,，、;；]+/g, ' ')
    .trim();

  // 剥完如果空了或只剩零碎，就保留原标题（宁可长也不要空）。
  // 判据：剩余部分至少要有 2 个连续汉字，否则视为剥离过度。
  const meaningful = /[\u4e00-\u9fa5]{2,}/.test(rest);
  let finalTitle = meaningful ? rest : String(title || '').trim();

  // 仍然超长：按字数硬截断，把多出来的部分也挪进 note
  if (finalTitle.length > TITLE_MAX) {
    const head = finalTitle.slice(0, TITLE_MAX);
    const tail = finalTitle.slice(TITLE_MAX);
    finalTitle = head;
    moved.push(tail);
  }

  // 去重：note 里已经出现过的整串，就不在 extra 里重复添加。
  // 例：note="周一第1-2节·杨琳·明德楼404"，extra="第1-2节" → 丢弃 extra
  const extraParts = moved
    .filter(Boolean)
    .map((p) => p.trim())
    .filter((p) => p && !note.includes(p));
  const extra = extraParts.join(' ').replace(/\s+/g, ' ').trim();
  let nextNote = [note, extra].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

  // 备注只保留有信息量的内容：
  //   「当天待办」「当天晚自习」这类复述标题的空话一律丢弃，
  //   否则会看到「当天待办 当天晚自习 周日 周四」这种噪声。
  const titleCore = finalTitle.replace(/\s+/g, '');
  const keepSegment = (seg) => {
    const s = seg.trim();
    if (!s) return false;
    if (/^当天(?:待办|安排|事项)?$/.test(s)) return false;
    // 只是标题本身或「当天+标题」的复述
    if (s === titleCore) return false;
    if (s.replace(/^当天/, '') === titleCore) return false;
    return true;
  };
  const keptSegments = nextNote
    .split(/[\s·•|,，、;；]+/)
    .filter(keepSegment);
  nextNote = [...new Set(keptSegments)].join(' ').slice(0, 64).trim();

  return { title: finalTitle, note: nextNote };
}
