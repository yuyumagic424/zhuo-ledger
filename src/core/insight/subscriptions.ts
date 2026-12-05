/**
 * 订阅 / 固定支出识别（纯函数）。
 *
 * 用户真正想砍掉的不是「这个月花了多少」，而是「哪些钱每月都在自动走」。
 * 判据刻意保守：同商户、至少 3 次、金额波动 ≤10%、间隔落在周/月/年附近。
 * 宁可不报，也不要把「每周都去同一家便利店」说成订阅。
 */

import type { Entry } from '../model/types'

export type SubscriptionCadence = 'weekly' | 'monthly' | 'yearly'

export interface SubscriptionItem {
  merchantKey: string
  merchant: string
  count: number
  /** 中位金额（分） */
  avgCents: number
  cadence: SubscriptionCadence
  /** 间隔天数，展示用 */
  cadenceDays: number
  lastDate: string
  nextDate: string
}

export interface SubscriptionOptions {
  minCount?: number
  /** 金额允许的波动比例，默认 0.1 */
  tolerance?: number
  /** 参考「今天」：只返回下次扣款还没过期的；不传则不过滤 */
  now?: string
}

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_MIN_COUNT = 3
const DEFAULT_TOLERANCE = 0.1

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function addDays(date: string, days: number): string {
  const ms = Date.parse(`${date}T00:00:00Z`)
  if (Number.isNaN(ms)) return date
  const next = new Date(ms + days * DAY_MS)
  return `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())}`
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2)
}

function cadenceOf(days: number): { cadence: SubscriptionCadence; days: number } | null {
  if (days >= 6 && days <= 8) return { cadence: 'weekly', days: 7 }
  if (days >= 27 && days <= 33) return { cadence: 'monthly', days: 30 }
  if (days >= 360 && days <= 370) return { cadence: 'yearly', days: 365 }
  return null
}

export function detectSubscriptions(
  entries: Entry[],
  opts: SubscriptionOptions = {},
): SubscriptionItem[] {
  const minCount = opts.minCount ?? DEFAULT_MIN_COUNT
  const tolerance = opts.tolerance ?? DEFAULT_TOLERANCE

  const byMerchant = new Map<string, Entry[]>()
  for (const entry of entries) {
    if (entry.flowType !== 'expense') continue
    const key = entry.merchantKey
    if (key === '') continue
    const list = byMerchant.get(key)
    if (list) list.push(entry)
    else byMerchant.set(key, [entry])
  }

  const items: SubscriptionItem[] = []
  for (const [merchantKey, group] of byMerchant) {
    if (group.length < minCount) continue

    const sorted = [...group].sort((a, b) => a.date.localeCompare(b.date))
    const gaps: number[] = []
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = Date.parse(`${sorted[i - 1]!.date}T00:00:00Z`)
      const next = Date.parse(`${sorted[i]!.date}T00:00:00Z`)
      if (Number.isNaN(prev) || Number.isNaN(next)) continue
      gaps.push(Math.round((next - prev) / DAY_MS))
    }
    if (gaps.length < minCount - 1) continue

    const medianGap = median(gaps)
    const cadence = cadenceOf(medianGap)
    if (cadence === null) continue

    // 间隔的离散度也要小：忽长忽短说明不是固定周期
    const spread = gaps.some((gap) => Math.abs(gap - medianGap) > 5)
    if (spread) continue

    const amounts = sorted.map((entry) => entry.amountCents)
    const avg = median(amounts)
    if (avg <= 0) continue
    const min = Math.min(...amounts)
    const max = Math.max(...amounts)
    if ((max - min) / avg > tolerance) continue

    const last = sorted[sorted.length - 1]!
    const nextDate = addDays(last.date, cadence.days)
    items.push({
      merchantKey,
      merchant: last.merchant || merchantKey,
      count: sorted.length,
      avgCents: avg,
      cadence: cadence.cadence,
      cadenceDays: cadence.days,
      lastDate: last.date,
      nextDate,
    })
  }

  return items
    .filter((item) => (opts.now === undefined ? true : item.nextDate >= opts.now))
    .sort((a, b) => a.nextDate.localeCompare(b.nextDate))
}
