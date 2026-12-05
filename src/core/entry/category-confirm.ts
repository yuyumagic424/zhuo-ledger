import type { Entry, Repo } from '../model/types'
import type { CategoryPatch } from './reclassify'

const keys = ['categoryId', 'subCategoryId', 'productDetails'] as const
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Only category fields may change; product fields other than category must remain identical. */
export function validateCategoryPatch(entry: Entry, patch: CategoryPatch): void {
  if (Object.keys(patch.after).some(k => !keys.some(allowed => allowed === k))) throw new Error('forbidden-field')
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(patch.after, key)) {
      if (!Object.prototype.hasOwnProperty.call(patch.before, key) || !equal(entry[key], patch.before[key])) throw new Error('stale-preview')
    }
  }
  if ('productDetails' in patch.after) {
    const strip = (items: Entry['productDetails']) => items?.map(({ categoryId: _categoryId, ...rest }) => rest)
    if (!equal(strip(entry.productDetails), strip(patch.after.productDetails))) throw new Error('product-data-changed')
  }
}

/** Requires explicit confirmation at the caller boundary; not a cross-process transaction. */
export async function applyConfirmedCategoryPatches(repo: Repo, patches: readonly CategoryPatch[], confirmed: boolean): Promise<void> {
  if (!confirmed) throw new Error('confirmation-required')
  const seen = new Set<string>()
  for (const patch of patches) {
    if (seen.has(patch.id)) throw new Error('duplicate-patch')
    seen.add(patch.id)
    const entry = await repo.getEntry(patch.id)
    if (!entry) throw new Error('missing-entry')
    validateCategoryPatch(entry, patch)
  }
  await repo.updateEntries(patches.map(p => ({ id: p.id, patch: p.after })))
}
