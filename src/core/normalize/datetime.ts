/**
 * 时间归一化：账单里各种时间写法 → 本地时区 ISO 8601（带偏移，保留秒）。
 *
 * 支持：
 * - `2026-03-02 12:31:05`
 * - `2026/03/02 12:31`
 * - `2026-03-02 12:31`
 * - `2026-03-02T12:31:05+08:00`（含 `Z`、`+0800` 这类偏移写法）
 * - `2026-03-02`（只有日期 → 当天 00:00:00）
 *
 * 输出形如 `2026-03-02T12:31:05+08:00`，偏移取运行环境本地时区。
 * 非法输入（含不存在的日期，如 2026-02-30）返回 `null`，绝不抛错。
 */

/** 日期 + 时间（可选秒，可选偏移） */
const DATE_TIME_PATTERN =
  /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?\s*(Z|[+-]\d{2}:?\d{2})?$/

/** 只有日期 */
const DATE_ONLY_PATTERN = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/

/**
 * 合理年份区间。
 *
 * 下限 1900 是硬要求：1900 年之前的时间不可能出现在真实账单里，
 * 1900 附近的本地时区偏移还带着 +08:05 这类 LMT 秒级偏移，
 * 放进来只会把 Excel 序列号误判（`8` → 1900-01-07）写成真交易。
 */
const MIN_YEAR = 1900
const MAX_YEAR = 9999

/** `+08:00` / `+0800` / `Z` → 分钟数（东八区为 480） */
function parseOffsetMinutes(raw: string): number | null {
  if (raw === 'Z') return 0
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(raw)
  if (!match) return null
  const sign = match[1] === '-' ? -1 : 1
  const hours = Number(match[2])
  const minutes = Number(match[3])
  if (hours > 23 || minutes > 59) return null
  return sign * (hours * 60 + minutes)
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/**
 * 以本地时间分量构造 Date，并回读校验，防止 2026-02-30 被 JS 滚到 3 月 2 日。
 */
function buildLocalDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): Date | null {
  if (year < MIN_YEAR || year > MAX_YEAR) return null
  if (month < 1 || month > 12) return null
  if (day < 1 || day > 31) return null
  if (hour > 23 || minute > 59 || second > 59) return null

  const dt = new Date(year, month - 1, day, hour, minute, second)
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day ||
    dt.getHours() !== hour ||
    dt.getMinutes() !== minute ||
    dt.getSeconds() !== second
  ) {
    return null
  }
  return dt
}

/** 把 Date 渲染成本地时区 ISO（带 ±HH:mm 偏移，秒精度） */
function toLocalIsoString(dt: Date): string {
  const offsetMinutes = -dt.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const offsetHours = Math.floor(Math.abs(offsetMinutes) / 60)
  const offsetMins = Math.abs(offsetMinutes) % 60

  return (
    `${String(dt.getFullYear()).padStart(4, '0')}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}` +
    `T${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}` +
    `${sign}${pad2(offsetHours)}:${pad2(offsetMins)}`
  )
}

/**
 * 解析账单时间字符串，返回本地时区 ISO 8601（带偏移）。
 * 解析不出返回 `null`。
 */
export function parseDateTime(s: string): string | null {
  if (typeof s !== 'string') return null

  const text = s.trim()
  if (text === '') return null

  // 只有日期 → 当天 00:00:00
  const dateOnly = DATE_ONLY_PATTERN.exec(text)
  if (dateOnly) {
    const dt = buildLocalDate(
      Number(dateOnly[1]),
      Number(dateOnly[2]),
      Number(dateOnly[3]),
      0,
      0,
      0,
    )
    return dt ? toLocalIsoString(dt) : null
  }

  const match = DATE_TIME_PATTERN.exec(text)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] === undefined ? 0 : Number(match[6])
  const offsetText = match[7]

  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second)
  ) {
    return null
  }

  // 年份下限对带偏移的写法同样生效（Date.UTC 不会替我们拦 1899）
  if (year < MIN_YEAR || year > MAX_YEAR) return null

  if (offsetText === undefined) {
    // 没写偏移 → 按本地时间理解
    const dt = buildLocalDate(year, month, day, hour, minute, second)
    return dt ? toLocalIsoString(dt) : null
  }

  // 写了偏移 → 先换算成绝对时间点，再按本地时区渲染
  const offsetMinutes = parseOffsetMinutes(offsetText)
  if (offsetMinutes === null) return null

  // 用 UTC 分量做基准校验，避免本地 Date 构造带来的滚动
  const utcCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day ||
    utcCheck.getUTCHours() !== hour ||
    utcCheck.getUTCMinutes() !== minute ||
    utcCheck.getUTCSeconds() !== second
  ) {
    return null
  }

  const instant = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60_000
  const dt = new Date(instant)
  if (Number.isNaN(dt.getTime())) return null
  return toLocalIsoString(dt)
}
