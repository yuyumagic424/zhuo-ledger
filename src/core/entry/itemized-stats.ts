import type { Entry, Category } from '../model/types'
import { categoryPath, validateProductDetails } from './itemized'

export interface Allocation { categoryId: string; amountCents: number }
const fallback = 'cat_other'

/** Count the transaction exactly once. Unknown allocations remain visibly unassigned. */
export function expenseAllocations(entry: Entry): Allocation[] {
  if (entry.flowType !== 'expense' && entry.flowType !== 'refund') return []
  const sign = entry.flowType === 'refund' ? -1 : 1
  const details = entry.productDetails
  if (!details?.length) return [{ categoryId: entry.subCategoryId ?? entry.categoryId ?? fallback, amountCents: sign * entry.amountCents }]
  if (validateProductDetails(entry.amountCents, details).errors.length) throw new Error('invalid-product-allocation')
  const result = details.filter(d => d.paidAmountCents !== undefined).map(d => ({
    categoryId: d.categoryId ?? fallback,
    amountCents: sign * d.paidAmountCents!,
  }))
  const remainder = entry.amountCents - result.reduce((sum, a) => sum + sign * a.amountCents, 0)
  if (remainder) result.push({ categoryId: fallback, amountCents: sign * remainder })
  return result
}

/** Direct totals are disjoint; subtree totals include descendants and must not be summed together. */
export function itemizedCategoryTotals(entries: readonly Entry[], categories: readonly Category[]) {
  const direct = new Map<string, number>()
  const subtree = new Map<string, number>()
  const add = (map: Map<string, number>, id: string, cents: number) => map.set(id, (map.get(id) ?? 0) + cents)
  for (const entry of entries) {
    for (const allocation of expenseAllocations(entry)) {
      add(direct, allocation.categoryId, allocation.amountCents)
      const path = categories.some(c => c.id === allocation.categoryId)
        ? categoryPath(categories, allocation.categoryId).map(c => c.id)
        : [allocation.categoryId]
      for (const id of path) add(subtree, id, allocation.amountCents)
    }
  }
  return { direct, subtree }
}
