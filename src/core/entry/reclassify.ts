import type { Category, Entry } from '../model/types'
import { categoryPath, validateCategoryTree } from './itemized'

export interface CategoryPatch {
  id: string
  before: Partial<Entry>
  after: Partial<Entry>
}

/** Preview explicit item/transaction selections; never mutate the supplied entries. */
export function previewReclassification(
  categories: readonly Category[],
  entries: readonly Entry[],
  selections: readonly { entryId: string; itemId?: string }[],
  targetId: string,
): CategoryPatch[] {
  validateCategoryTree(categories)
  const path = categoryPath(categories, targetId)
  const target = path[path.length - 1]!
  if (target.hidden) throw new Error('hidden-category')
  const byId = new Map(entries.map(e => [e.id, e]))
  const patches = new Map<string, CategoryPatch>()
  for (const selection of selections) {
    const entry = byId.get(selection.entryId)
    if (!entry) throw new Error('missing-entry')
    const kind = entry.flowType === 'refund' ? 'expense' : entry.flowType
    if (kind !== target.kind) throw new Error('category-kind-mismatch')
    const patch = patches.get(entry.id) ?? { id: entry.id, before: {}, after: {} }
    if (selection.itemId !== undefined) {
      if (!entry.productDetails?.some(i => i.id === selection.itemId)) throw new Error('missing-item')
      patch.before.productDetails = entry.productDetails
      patch.after.productDetails = (patch.after.productDetails ?? entry.productDetails).map(i =>
        i.id === selection.itemId ? { ...i, categoryId: targetId } : { ...i },
      )
    } else {
      if (entry.productDetails?.length) throw new Error('select-product-details')
      patch.before.categoryId = entry.categoryId
      patch.before.subCategoryId = entry.subCategoryId
      patch.after.categoryId = path[0]!.id
      patch.after.subCategoryId = path.length > 1 ? targetId : undefined
    }
    patches.set(entry.id, patch)
  }
  return [...patches.values()]
}

/** Undo is itself a preview and must pass the same confirmation and stale-data checks. */
export function reverseCategoryPatches(patches: readonly CategoryPatch[]): CategoryPatch[] {
  return patches.map(p => ({ id: p.id, before: p.after, after: p.before }))
}
