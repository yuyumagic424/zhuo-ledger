/**
 * 账单页用的轻量统计：总额、分类桶、月度桶。
 *
 * 和 `insight/summary.ts` 的区别是这里不做异常、商户、订阅，
 * 只回答「这一段花了多少、花在哪、每个月多少」。
 * 纯函数，不碰 IO。
 */

import type { Entry } from '../model/types'
import { expenseAllocations } from '../entry/itemized-stats'

export interface Totals {
  /** 支出原额，不含退款冲减 */
  expenseCents: number
  refundCents: number
  incomeCents: number
  /** 支出 − 退款 */
  netExpenseCents: number
  /** 收入 − 净支出，可以为负 */
  balanceCents: number
  count: number
  /** 有支出或退款的不同日期数 */
  activeDays: number
}

export interface CategoryBucket {
  categoryId: string
  /** 净额，退款已冲减 */
  amountCents: number
  count: number
}

export interface CategoryBuckets {
  /** 支出分类，净额 > 0，按金额降序 */
  expense: CategoryBucket[]
  incomeCents: number
}

export interface MonthBucket {
  /** 1-12 */
  month: number
  expenseCents: number
  incomeCents: number
  count: number
}

/** 没分类的支出归到这里，和 `insight/summary.ts` 的口径一致 */
const FALLBACK_CATEGORY = 'cat_other'

export function totalsOf(entries: Entry[]): Totals {
  let expenseCents = 0
  let refundCents = 0
  let incomeCents = 0
  const active = new Set<string>()

  for (const entry of entries) {
    if (entry.flowType === 'expense') {
      expenseCents += entry.amountCents
      active.add(entry.date)
    } else if (entry.flowType === 'refund') {
      refundCents += entry.amountCents
      active.add(entry.date)
    } else if (entry.flowType === 'income') {
      incomeCents += entry.amountCents
    }
  }

  const netExpenseCents = expenseCents - refundCents
  return {
    expenseCents,
    refundCents,
    incomeCents,
    netExpenseCents,
    balanceCents: incomeCents - netExpenseCents,
    count: entries.length,
    activeDays: active.size,
  }
}

export function categoryBuckets(entries: Entry[]): CategoryBuckets {
  const map = new Map<string, CategoryBucket>()
  let incomeCents = 0

  for (const entry of entries) {
    if (entry.flowType === 'income') {
      incomeCents += entry.amountCents
      continue
    }
    // 转账不参与收支统计，和总额的口径保持一致
    if (entry.flowType === 'transfer') continue

    const allocations = entry.productDetails?.length
      ? expenseAllocations(entry)
      : [{ categoryId: entry.categoryId ?? FALLBACK_CATEGORY, amountCents: entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents }]
    const counted = new Set<string>()
    for (const allocation of allocations) {
      const categoryId = allocation.categoryId
      const bucket = map.get(categoryId) ?? { categoryId, amountCents: 0, count: 0 }
      bucket.amountCents += allocation.amountCents
      if (entry.flowType === 'expense' && !counted.has(categoryId)) bucket.count += 1
      counted.add(categoryId)
      map.set(categoryId, bucket)
    }
  }

  const expense = [...map.values()]
    .filter((bucket) => bucket.amountCents > 0)
    .sort((a, b) => b.amountCents - a.amountCents)

  return { expense, incomeCents }
}

export function monthBuckets(entries: Entry[], year: number): MonthBucket[] {
  const buckets: MonthBucket[] = Array.from({ length: 12 }, (_, index) => ({
    month: index + 1,
    expenseCents: 0,
    incomeCents: 0,
    count: 0,
  }))

  const prefix = `${year}-`
  for (const entry of entries) {
    if (!entry.date.startsWith(prefix)) continue
    const month = Number(entry.date.slice(5, 7))
    const bucket = buckets[month - 1]
    if (bucket === undefined) continue

    bucket.count += 1
    if (entry.flowType === 'expense') bucket.expenseCents += entry.amountCents
    else if (entry.flowType === 'refund') bucket.expenseCents -= entry.amountCents
    else if (entry.flowType === 'income') bucket.incomeCents += entry.amountCents
  }

  return buckets
}

export function yearsOf(entries: Entry[]): number[] {
  const years = new Set<number>()
  for (const entry of entries) {
    const year = Number(entry.date.slice(0, 4))
    if (Number.isFinite(year)) years.add(year)
  }
  return [...years].sort((a, b) => a - b)
}

/**
 * 分类筛选。`'income'` 是独立值，不是分类 ID——
 * 收入不属于任何支出大类，混进 `cat_food` 那种筛里会自相矛盾。
 */
export function filterByCategory(entries: Entry[], categoryId: string | null): Entry[] {
  if (categoryId === null) return entries
  if (categoryId === 'income') return entries.filter((entry) => entry.flowType === 'income')
  return entries.filter((entry) => entry.productDetails?.length
    ? expenseAllocations(entry).some(a => a.categoryId === categoryId)
    : entry.categoryId === categoryId)
}
