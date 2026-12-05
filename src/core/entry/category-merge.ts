import type { Category, Entry } from '../model/types'
import { categoryPath, validateCategoryTree } from './itemized'
import type { CategoryPatch } from './reclassify'

/** Preview a merge of a leaf category; keep the old id archived for historical references. */
export function previewCategoryMerge(categories: readonly Category[], entries: readonly Entry[], sourceId: string, targetId: string) {
  validateCategoryTree(categories)
  const source = categories.find(c => c.id === sourceId)
  const target = categories.find(c => c.id === targetId)
  if (!source || !target || source.hidden || target.hidden || sourceId === targetId || source.kind !== target.kind) throw new Error('invalid-merge')
  if (source.builtin) throw new Error('builtin-merge-not-supported')
  if (categories.some(c => c.parentId === sourceId)) throw new Error('merge-children-first')
  const path = categoryPath(categories, targetId)
  const next = categories.map(c => c.id === sourceId ? { ...c, hidden: true } : { ...c })
  const patches: CategoryPatch[] = []
  for (const entry of entries) {
    const before: Partial<Entry> = {}
    const after: Partial<Entry> = {}
    if ((entry.subCategoryId ?? entry.categoryId) === sourceId) {
      before.categoryId = entry.categoryId
      before.subCategoryId = entry.subCategoryId
      after.categoryId = path[0]!.id
      after.subCategoryId = path.length > 1 ? targetId : undefined
    }
    if (entry.productDetails?.some(d => d.categoryId === sourceId)) {
      before.productDetails = entry.productDetails
      after.productDetails = entry.productDetails.map(d => d.categoryId === sourceId ? { ...d, categoryId: targetId } : { ...d })
    }
    if (Object.keys(after).length) patches.push({ id: entry.id, before, after })
  }
  return { categories: next, patches }
}
