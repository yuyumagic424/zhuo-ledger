import { describe, expect, it } from 'vitest'
import type { Category, Entry } from '../src/core/model/types'
import { MemoryRepo } from '../src/core/store'
import { expenseAllocations, itemizedCategoryTotals } from '../src/core/entry/itemized-stats'
import { applyConfirmedCategoryPatches } from '../src/core/entry/category-confirm'
import { previewCategoryMerge } from '../src/core/entry/category-merge'
import { previewReclassification, reverseCategoryPatches } from '../src/core/entry/reclassify'

const cat = (id: string, parentId?: string): Category => ({
  id, name: id, parentId, kind: 'expense', builtin: false, hidden: false, order: 0,
})
const cats = [cat('food'), cat('ingredients', 'food'), cat('drink', 'food'), cat('water', 'drink'), cat('other')]
const entry = {
  id: 'e', date: '2026-12-03', flowType: 'expense', amountCents: 6200,
  categoryId: 'food', fingerprint: '', dedupKey: '',
  productDetails: [
    { id: 'a', name: '雞蛋', paidAmountCents: 5000, categoryId: 'ingredients' },
    { id: 'b', name: '氣泡水', paidAmountCents: 1200, categoryId: 'water' },
  ],
} as Entry

describe('itemized totals', () => {
  it('counts a mixed order once while rolling up all ancestors', () => {
    const totals = itemizedCategoryTotals([entry], cats)
    expect([...totals.direct.values()].reduce((a, b) => a + b, 0)).toBe(6200)
    expect(totals.subtree.get('food')).toBe(6200)
    expect(totals.subtree.get('drink')).toBe(1200)
  })
  it('retains unallocated money without guessing the missing item price', () => {
    const allocations = expenseAllocations({ ...entry, productDetails: [{ id: 'a', paidAmountCents: 5000, categoryId: 'ingredients' }, { id: 'b' }] })
    expect(allocations).toEqual([{ categoryId: 'ingredients', amountCents: 5000 }, { categoryId: 'cat_other', amountCents: 1200 }])
  })
  it('handles ordinary transactions and refunds without double counting', () => {
    const ordinary = { ...entry, productDetails: undefined, amountCents: 100, subCategoryId: 'drink' }
    expect(expenseAllocations(ordinary)).toEqual([{ categoryId: 'drink', amountCents: 100 }])
    expect(expenseAllocations({ ...ordinary, flowType: 'refund' })[0]?.amountCents).toBe(-100)
    expect(expenseAllocations({ ...ordinary, flowType: 'transfer' })).toEqual([])
  })
  it('rejects corrupt overallocated orders', () => {
    expect(() => expenseAllocations({ ...entry, amountCents: 100 })).toThrow('invalid-product-allocation')
  })
})

describe('category merge', () => {
  it('archives the old category and previews selected item changes', () => {
    const preview = previewCategoryMerge(cats, [entry], 'water', 'drink')
    expect(preview.categories.find(c => c.id === 'water')?.hidden).toBe(true)
    expect(preview.patches[0]?.after.productDetails?.map(d => d.categoryId)).toEqual(['ingredients', 'drink'])
    expect(entry.productDetails?.[1]?.categoryId).toBe('water')
  })
  it('blocks a parent merge until children are resolved', () => {
    expect(() => previewCategoryMerge(cats, [entry], 'drink', 'other')).toThrow('merge-children-first')
  })
})

describe('confirmed changes', () => {
  it('requires confirmation and can restore the original classification', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([entry])
    const patches = previewReclassification(cats, [entry], [{ entryId: 'e', itemId: 'b' }], 'drink')
    await expect(applyConfirmedCategoryPatches(repo, patches, false)).rejects.toThrow('confirmation-required')
    await applyConfirmedCategoryPatches(repo, patches, true)
    expect((await repo.getEntry('e'))?.productDetails?.[1]?.categoryId).toBe('drink')
    await applyConfirmedCategoryPatches(repo, reverseCategoryPatches(patches), true)
    expect((await repo.getEntry('e'))?.productDetails?.[1]?.categoryId).toBe('water')
    expect((await repo.getEntry('e'))?.amountCents).toBe(6200)
  })
  it('rejects stale previews and changes to amounts', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([entry])
    const patches = previewReclassification(cats, [entry], [{ entryId: 'e', itemId: 'b' }], 'drink')
    await applyConfirmedCategoryPatches(repo, patches, true)
    await expect(applyConfirmedCategoryPatches(repo, patches, true)).rejects.toThrow('stale-preview')
    await expect(applyConfirmedCategoryPatches(repo, [{ id: 'e', before: { amountCents: 6200 }, after: { amountCents: 1 } }], true)).rejects.toThrow('forbidden-field')
  })
})
