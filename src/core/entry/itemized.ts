import type { Category, ProductDetail } from '../model/types'

/** Missing amounts are valid source data, but not a complete allocation. */
export function validateProductDetails(totalCents: number, details: readonly ProductDetail[]): { complete: boolean; errors: string[] } {
  const errors: string[] = []
  const ids = new Set<string>()
  let sum = 0
  let complete = details.length > 0
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) errors.push('invalid-total')
  for (const item of details) {
    if (!item.id || ids.has(item.id)) errors.push('invalid-item-id')
    ids.add(item.id)
    if (item.quantity !== undefined && (!Number.isFinite(item.quantity) || item.quantity <= 0)) errors.push('invalid-quantity')
    for (const amount of [item.unitPriceCents, item.originalSubtotalCents, item.paidAmountCents]) {
      if (amount !== undefined && (!Number.isSafeInteger(amount) || amount < 0)) errors.push('invalid-amount')
    }
    if (item.paidAmountCents === undefined) complete = false
    else sum += item.paidAmountCents
  }
  if (!Number.isSafeInteger(sum) || sum > totalCents || (complete && sum !== totalCents)) errors.push('allocation-mismatch')
  return { complete: complete && errors.length === 0, errors }
}

/** Resolve arbitrary-depth paths without recursion; reject missing parents and cycles. */
export function categoryPath(categories: readonly Category[], id: string): Category[] {
  const map = new Map(categories.map(c => [c.id, c]))
  const seen = new Set<string>()
  const path: Category[] = []
  let next: string | undefined = id
  while (next !== undefined) {
    if (seen.has(next)) throw new Error('category-cycle')
    seen.add(next)
    const category = map.get(next)
    if (!category) throw new Error('missing-category')
    if (path.length && path[0]!.kind !== category.kind) throw new Error('category-kind-mismatch')
    path.push(category)
    next = category.parentId
  }
  return path.reverse()
}

/** Validate a candidate tree before persistence, including sibling name uniqueness. */
export function validateCategoryTree(categories: readonly Category[]): void {
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const category of categories) {
    if (!category.id || ids.has(category.id)) throw new Error('duplicate-category-id')
    ids.add(category.id)
    const name = category.name.trim().normalize('NFKC').toLowerCase()
    if (!name) throw new Error('empty-category-name')
    const key = JSON.stringify([category.kind, category.parentId ?? null, name])
    if (!category.hidden && names.has(key)) throw new Error('duplicate-category-name')
    if (!category.hidden) names.add(key)
  }
  for (const category of categories) categoryPath(categories, category.id)
}
