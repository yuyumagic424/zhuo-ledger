import type { Category } from '../model/types'
import { validateCategoryTree } from './itemized'

export type CategoryChange =
  | { type: 'create'; category: Category }
  | { type: 'rename'; id: string; name: string }
  | { type: 'move'; id: string; parentId?: string }

/** Pure preview. AI proposals must be explicitly confirmed by the caller before saving. */
export function previewCategoryChange(categories: readonly Category[], change: CategoryChange): Category[] {
  const next = categories.map(c => ({ ...c }))
  if (change.type === 'create') {
    next.push({ ...change.category, name: change.category.name.trim(), builtin: false })
  } else {
    const target = next.find(c => c.id === change.id)
    if (!target || target.hidden) throw new Error('missing-category')
    if (change.type === 'rename') target.name = change.name.trim()
    else target.parentId = change.parentId
  }
  validateCategoryTree(next)
  return next
}
