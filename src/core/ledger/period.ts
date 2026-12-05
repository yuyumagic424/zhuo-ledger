/**
 * 账本的时间维度：日 / 月 / 年。
 *
 * 账单页要在三种粒度之间切换，切的时候只动锚点（年月日），
 * 由这里统一换算成闭区间——UI 不自己拼日期字符串，也不自己算月末。
 * 纯函数，不碰 IO，不 import obsidian。
 */

export type PeriodDim = 'day' | 'month' | 'year'

export interface PeriodAnchor {
  year: number
  /** 1-12 */
  month: number
  /** 1-31 */
  day: number
}

export interface DateRange {
  /** YYYY-MM-DD，闭区间 */
  from: string
  /** YYYY-MM-DD，闭区间 */
  to: string
}

export function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function dateText(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`
}

/** 按公历算，闰年 2 月给 29 */
export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

/** 日超出当月天数时收敛到最后一天；月/年由调用方保证合法 */
export function clampAnchor(anchor: PeriodAnchor): PeriodAnchor {
  const day = Math.min(Math.max(1, anchor.day), daysInMonth(anchor.year, anchor.month))
  return { year: anchor.year, month: anchor.month, day }
}

export function rangeOf(dim: PeriodDim, anchor: PeriodAnchor): DateRange {
  const safe = clampAnchor(anchor)

  if (dim === 'day') {
    const day = dateText(safe.year, safe.month, safe.day)
    return { from: day, to: day }
  }

  if (dim === 'month') {
    return {
      from: dateText(safe.year, safe.month, 1),
      to: dateText(safe.year, safe.month, daysInMonth(safe.year, safe.month)),
    }
  }

  return { from: `${safe.year}-01-01`, to: `${safe.year}-12-31` }
}

export function stepAnchor(dim: PeriodDim, anchor: PeriodAnchor, delta: number): PeriodAnchor {
  if (dim === 'day') {
    // 用 Date 走：跨月、跨年、闰日都由它处理，比手写月份表可靠
    const next = new Date(anchor.year, anchor.month - 1, anchor.day + delta)
    return anchorOf(next)
  }

  if (dim === 'month') {
    const index = anchor.year * 12 + (anchor.month - 1) + delta
    const year = Math.floor(index / 12)
    const month = ((index % 12) + 12) % 12 + 1
    return clampAnchor({ year, month, day: anchor.day })
  }

  return clampAnchor({ year: anchor.year + delta, month: anchor.month, day: anchor.day })
}

/** 取本地日期分量；UTC 方法会把「晚上 8 点」算成第二天 */
export function anchorOf(date: Date): PeriodAnchor {
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
  }
}

export function periodLabel(dim: PeriodDim, anchor: PeriodAnchor): string {
  if (dim === 'day') {
    return t('bills.dim.dayLabel', { year: anchor.year, month: anchor.month, day: anchor.day })
  }
  if (dim === 'month') return t('bills.anchorLabel', { year: anchor.year, month: anchor.month })
  return t('bills.yearLabel', { year: anchor.year })
}import { t } from '../../i18n/strings'

