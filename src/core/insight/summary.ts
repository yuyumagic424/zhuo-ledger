/**
 * 账本统计：把 Entry[] 压成一份「给人看 + 给模型看」的摘要。
 *
 * 为什么先算确定性摘要、再让 AI 基于摘要说话：
 * - 995 笔原文塞进 prompt 要十几万 token，且模型会算错加总
 * - 加总、占比、环比这些事确定性代码一行就能算对
 * - AI 的价值在「解释」和「建议」，不在算术
 *
 * 纯函数，无 IO。所有金额仍是整数分，输出给 UI / prompt 时才转元。
 */

import { t } from '../../i18n/strings'
import { centsToYuan } from '../normalize/money'

import type { Entry } from '../model/types'
import { expenseAllocations } from '../entry/itemized-stats'

export interface InsightRange {
  from?: string
  to?: string
}

export interface CategoryStat {
  categoryId: string
  /** 净支出（退款已冲减），可能为 0 */
  amountCents: number
  count: number
  /** 占净支出比例 0..1；净支出为 0 时为 0 */
  share: number
}

export interface MonthStat {
  /** `YYYY-MM` */
  month: string
  expenseCents: number
  refundCents: number
  incomeCents: number
  /** 支出 - 退款 */
  netCents: number
  count: number
}

export interface MerchantStat {
  merchant: string
  merchantKey: string
  netCents: number
  count: number
}

export interface LargestItem {
  entryId: string
  date: string
  merchant: string
  amountCents: number
  categoryId?: string
}

export type AnomalyKind =
  // 基础版四类：确定性、一眼能懂
  | 'amount_outlier'
  | 'category_spike'
  | 'merchant_concentration'
  | 'refund_unpaired'
  // 高级版再加六类（由 deep.ts 产出，不参与基础版摘要与 AI prompt）
  | 'merchant_spike'
  | 'weekend_heavy'
  | 'reimbursement_overdue'
  | 'same_day_burst'
  | 'small_frequent'
  | 'payday_splurge'

export interface AnomalyItem {
  kind: AnomalyKind
  /** 用户可见的一句话 */
  text: string
  entryId?: string
}

export interface InsightSummary {
  range: { from: string; to: string }
  entryCount: number
  /** 有支出/退款记录的天数，日均按它算 */
  activeDays: number
  expenseCents: number
  refundCents: number
  incomeCents: number
  netExpenseCents: number
  avgDailyCents: number
  months: MonthStat[]
  categories: CategoryStat[]
  merchants: MerchantStat[]
  largest: LargestItem[]
  anomalies: AnomalyItem[]
  currentMonth?: MonthStat
  previousMonth?: MonthStat
  /** 环比变化比例（正数=涨了）；上月为 0 时没有 */
  momRatio?: number
}

export interface InsightOptions extends InsightRange {
  /** 参考「今天」，用于本月/上月口径；默认取真实时间 */
  now?: string
  /** 分类名，仅用于异常文案 */
  categoryNames?: Record<string, string>
}

/** 单笔「异常大额」的绝对下限：300 元。低于这个数不值得打扰用户 */
const OUTLIER_MIN_CENTS = 30_000

/** 相对中位数的倍数门槛 */
const OUTLIER_MULTIPLIER = 5

/** 分类环比：本月至少比上月多花 300 元，且翻倍 */
const SPIKE_MIN_DELTA_CENTS = 30_000
const SPIKE_RATIO = 2

/** 单一商户占净支出 40% 以上，且至少 5 笔 */
const CONCENTRATION_SHARE = 0.4
const CONCENTRATION_MIN_COUNT = 5

/** 退款寻找原消费的时间窗（天） */
const REFUND_WINDOW_DAYS = 30

const FALLBACK_CATEGORY = 'cat_other'

function categoryLabel(id: string, names: Record<string, string> | undefined): string {
  return names?.[id] ?? id
}

function dateOf(iso: string): string {
  return iso.slice(0, 10)
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0
  return Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2)
}

function monthOf(date: string): string {
  return date.slice(0, 7)
}

function monthShift(month: string, delta: number): string {
  const year = Number(month.slice(0, 4))
  const index = Number(month.slice(5, 7)) - 1 + delta
  const nextYear = year + Math.floor(index / 12)
  const nextMonth = ((index % 12) + 12) % 12
  return `${nextYear}-${String(nextMonth + 1).padStart(2, '0')}`
}

/** 空区间也要给出可读范围：没有数据时用今天兜底 */
function resolveRange(entries: Entry[], opts: InsightOptions): { from: string; to: string } {
  let min = ''
  let max = ''
  for (const entry of entries) {
    const date = dateOf(entry.date)
    if (min === '' || date < min) min = date
    if (max === '' || date > max) max = date
  }
  const today = (opts.now ?? new Date().toISOString()).slice(0, 10)
  return {
    from: opts.from ?? (min !== '' ? min : today),
    to: opts.to ?? (max !== '' ? max : today),
  }
}

/**
 * 汇总账本。
 *
 * `from` / `to` 是**闭区间**的记账日期。不传时取数据的实际范围，
 * 这样「全部」与「某个月」用同一个函数，UI 不用写两套。
 */
export function summarizeEntries(entries: Entry[], opts: InsightOptions = {}): InsightSummary {
  const range = resolveRange(entries, opts)
  const filtered = entries.filter((entry) => entry.date >= range.from && entry.date <= range.to)

  const categoryNames = opts.categoryNames
  let expenseCents = 0
  let refundCents = 0
  let incomeCents = 0

  const activeDates = new Set<string>()
  const monthMap = new Map<string, MonthStat>()
  const categoryMap = new Map<string, { amountCents: number; count: number }>()
  const merchantMap = new Map<string, { merchant: string; netCents: number; count: number }>()
  const expenses: Entry[] = []
  const refunds: Entry[] = []

  for (const entry of filtered) {
    const month = monthOf(entry.date)
    let monthStat = monthMap.get(month)
    if (monthStat === undefined) {
      monthStat = {
        month,
        expenseCents: 0,
        refundCents: 0,
        incomeCents: 0,
        netCents: 0,
        count: 0,
      }
      monthMap.set(month, monthStat)
    }
    monthStat.count += 1

    if (entry.flowType === 'income') {
      incomeCents += entry.amountCents
      monthStat.incomeCents += entry.amountCents
      continue
    }

    if (entry.flowType !== 'expense' && entry.flowType !== 'refund') continue

    activeDates.add(dateOf(entry.date))
    const delta = entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents

    if (entry.flowType === 'expense') {
      expenseCents += entry.amountCents
      monthStat.expenseCents += entry.amountCents
      expenses.push(entry)
    } else {
      refundCents += entry.amountCents
      monthStat.refundCents += entry.amountCents
      refunds.push(entry)
    }
    monthStat.netCents += delta

    const allocations = entry.productDetails?.length
      ? expenseAllocations(entry)
      : [{ categoryId: entry.categoryId ?? FALLBACK_CATEGORY, amountCents: delta }]
    const counted = new Set<string>()
    for (const allocation of allocations) {
      const category = categoryMap.get(allocation.categoryId) ?? { amountCents: 0, count: 0 }
      category.amountCents += allocation.amountCents
      if (!counted.has(allocation.categoryId)) category.count += 1
      counted.add(allocation.categoryId)
      categoryMap.set(allocation.categoryId, category)
    }

    const merchantKey = entry.merchantKey
    const merchant = merchantMap.get(merchantKey) ?? {
      merchant: entry.merchant,
      netCents: 0,
      count: 0,
    }
    merchant.netCents += delta
    merchant.count += 1
    merchantMap.set(merchantKey, merchant)
  }

  const netExpenseCents = expenseCents - refundCents
  const activeDays = activeDates.size

  const months = [...monthMap.values()].sort((a, b) => a.month.localeCompare(b.month))

  const categories: CategoryStat[] = [...categoryMap.entries()]
    .map(([categoryId, value]) => ({
      categoryId,
      amountCents: value.amountCents,
      count: value.count,
      share: netExpenseCents > 0 ? value.amountCents / netExpenseCents : 0,
    }))
    .sort((a, b) => b.amountCents - a.amountCents)

  const merchants: MerchantStat[] = [...merchantMap.entries()]
    .map(([merchantKey, value]) => ({
      merchant: value.merchant,
      merchantKey,
      netCents: value.netCents,
      count: value.count,
    }))
    .sort((a, b) => b.netCents - a.netCents)
    .slice(0, 10)

  const largest: LargestItem[] = [...expenses]
    .sort((a, b) => b.amountCents - a.amountCents)
    .slice(0, 5)
    .map((entry) => {
      const item: LargestItem = {
        entryId: entry.id,
        date: dateOf(entry.date),
        merchant: entry.merchant,
        amountCents: entry.amountCents,
      }
      if (entry.categoryId !== undefined) item.categoryId = entry.categoryId
      return item
    })

  const todayMonth = (opts.now ?? new Date().toISOString()).slice(0, 7)
  const currentMonth = monthMap.get(todayMonth) ?? monthMap.get(months[months.length - 1]?.month ?? '')
  const previousMonth = monthMap.get(monthShift(currentMonth?.month ?? todayMonth, -1))

  const summary: InsightSummary = {
    range,
    entryCount: filtered.length,
    activeDays,
    expenseCents,
    refundCents,
    incomeCents,
    netExpenseCents,
    avgDailyCents: activeDays > 0 ? Math.round(netExpenseCents / activeDays) : 0,
    months,
    categories,
    merchants,
    largest,
    anomalies: [],
  }
  if (currentMonth !== undefined) summary.currentMonth = currentMonth
  if (previousMonth !== undefined) summary.previousMonth = previousMonth
  if (
    currentMonth !== undefined &&
    previousMonth !== undefined &&
    previousMonth.netCents > 0
  ) {
    summary.momRatio =
      (currentMonth.netCents - previousMonth.netCents) / previousMonth.netCents
  }
  summary.anomalies = detectAnomalies(summary, expenses, refunds, entries, categoryNames)
  return summary
}

/**
 * 确定性异常检测。
 *
 * 只做「用户自己很难发现、但一看就懂」的四类，不做五花八门的评分：
 * 单笔异常大额、分类月度暴涨、单一商户集中、退款找不到原消费。
 */
function detectAnomalies(
  summary: InsightSummary,
  expenses: Entry[],
  refunds: Entry[],
  ledger: Entry[],
  categoryNames: Record<string, string> | undefined,
): AnomalyItem[] {
  const anomalies: AnomalyItem[] = []

  // 1. 单笔异常大额：绝对门槛 + 相对中位数
  const baseline = median(expenses.map((entry) => entry.amountCents))
  const threshold = Math.max(OUTLIER_MIN_CENTS, baseline * OUTLIER_MULTIPLIER)
  if (baseline > 0) {
    const outliers = [...expenses]
      .filter((entry) => entry.amountCents >= threshold)
      .sort((a, b) => b.amountCents - a.amountCents)
      .slice(0, 3)
    for (const entry of outliers) {
      const times = Math.max(2, Math.round(entry.amountCents / baseline))
      anomalies.push({
        kind: 'amount_outlier',
        entryId: entry.id,
        text: t('anomaly.large', {
          merchant: entry.merchant || t('exp.report.noParty'),
          date: dateOf(entry.date),
          amount: centsToYuan(entry.amountCents),
          times,
        }),
      })
    }
  }

  // 2a. 某分类吃掉区间内 60% 以上的支出
  const dominant = summary.categories.find(
    (stat) => stat.amountCents >= SPIKE_MIN_DELTA_CENTS && stat.share >= 0.6,
  )
  if (dominant !== undefined) {
    anomalies.push({
      kind: 'category_spike',
      text: t('anomaly.dominant', {
        category: categoryLabel(dominant.categoryId, categoryNames),
        percent: Math.round(dominant.share * 100),
        amount: centsToYuan(dominant.amountCents),
      }),
    })
  }

  // 2b. 本月净支出相对上月翻倍，且多花超过 300 元
  const current = summary.currentMonth
  const previous = summary.previousMonth
  if (
    current !== undefined &&
    previous !== undefined &&
    previous.netCents > 0 &&
    current.netCents - previous.netCents >= SPIKE_MIN_DELTA_CENTS &&
    current.netCents >= previous.netCents * SPIKE_RATIO
  ) {
    anomalies.push({
      kind: 'category_spike',
      text: t('anomaly.mom', {
        current: centsToYuan(current.netCents),
        ratio: (current.netCents / previous.netCents).toFixed(1),
      }),
    })
  }

  // 3. 单一商户集中
  const top = summary.merchants[0]
  if (
    top !== undefined &&
    summary.netExpenseCents > 0 &&
    top.count >= CONCENTRATION_MIN_COUNT &&
    top.netCents / summary.netExpenseCents >= CONCENTRATION_SHARE
  ) {
    anomalies.push({
      kind: 'merchant_concentration',
      text: t('anomaly.merchant', {
        merchant: top.merchant,
        percent: Math.round((top.netCents / summary.netExpenseCents) * 100),
        count: top.count,
        amount: centsToYuan(top.netCents),
      }),
    })
  }

  // 4. 退款找不到原消费
  const unpaired: Entry[] = []
  if (refunds.length > 0) {
    // Dates limit the refunds being reported, not the original payments we check.
    const history = ledger.filter((entry) => entry.flowType === 'expense')
    const byId = new Map(history.map((entry) => [entry.id, entry]))
    for (const refund of refunds) {
      let hasSource: boolean
      if (refund.refundOf) {
        const original = byId.get(refund.refundOf)
        hasSource = original !== undefined && original.date <= refund.date &&
          original.amountCents >= refund.amountCents
      } else {
        // Existing ledgers may contain legacy refunds without a saved relation.
        hasSource = refund.merchantKey !== '' && history.some((entry) =>
          entry.merchantKey === refund.merchantKey && entry.sourceRef.source === refund.sourceRef.source &&
          entry.date <= refund.date && entry.amountCents >= refund.amountCents &&
          dateDiffDays(dateOf(refund.date), dateOf(entry.date)) <= REFUND_WINDOW_DAYS,
        )
      }
      if (!hasSource) unpaired.push(refund)
    }
  }
  if (unpaired.length > 0) {
    const total = unpaired.reduce((sum, entry) => sum + entry.amountCents, 0)
    anomalies.push({
      kind: 'refund_unpaired',
      text: t('anomaly.refund', {
        count: unpaired.length,
        amount: centsToYuan(total),
        days: REFUND_WINDOW_DAYS,
      }),
    })
  }

  return anomalies.slice(0, 6)
}

function dateDiffDays(a: string, b: string): number {
  const left = Date.parse(`${a}T00:00:00Z`)
  const right = Date.parse(`${b}T00:00:00Z`)
  if (Number.isNaN(left) || Number.isNaN(right)) return Number.MAX_SAFE_INTEGER
  return Math.round((left - right) / 86_400_000)
}

/** 供外部复用：`YYYY-MM` 往前/后挪 */
export { monthShift }
