import { describe, expect, it } from 'vitest'
import type { Category, Entry } from '../src/core/model/types'
import { previewCategoryChange } from '../src/core/entry/category-change'
import { previewReclassification, reverseCategoryPatches } from '../src/core/entry/reclassify'

const cat = (id: string, parentId?: string): Category => ({
  id, name: id, parentId, kind: 'expense', builtin: false, hidden: false, order: 0,
})
const categories = [cat('food'), cat('drink', 'food'), cat('sparkling', 'drink')]
const entry = {
  id: 'e', flowType: 'expense', amountCents: 6200, categoryId: 'food',
  productDetails: [{ id: 'a', name: '茶', paidAmountCents: 5000, categoryId: 'drink' },
    { id: 'b', name: '氣泡水', paidAmountCents: 1200, categoryId: 'drink' }],
} as Entry

describe('category changes', () => {
  it('creates a child without changing the original tree', () => {
    const next = previewCategoryChange(categories, { type: 'create', category: cat('tea', 'drink') })
    expect(next).toHaveLength(4)
    expect(categories).toHaveLength(3)
  })
  it('renames and moves without changing identity', () => {
    const next = previewCategoryChange(categories, { type: 'rename', id: 'drink', name: '飲品' })
    expect(next[1]).toMatchObject({ id: 'drink', name: '飲品' })
    expect(previewCategoryChange(next, { type: 'move', id: 'sparkling', parentId: 'food' })[2]?.parentId).toBe('food')
  })
  it('blocks circular moves', () => {
    expect(() => previewCategoryChange(categories, { type: 'move', id: 'food', parentId: 'sparkling' })).toThrow('category-cycle')
  })
  it('changes only the selected product and produces an inverse', () => {
    const patches = previewReclassification(categories, [entry], [{ entryId: 'e', itemId: 'b' }], 'sparkling')
    expect(patches[0]?.after.productDetails?.map(i => i.categoryId)).toEqual(['drink', 'sparkling'])
    expect(entry.productDetails?.[1]?.categoryId).toBe('drink')
    expect(patches[0]?.after.amountCents).toBeUndefined()
    expect(reverseCategoryPatches(patches)[0]?.after).toEqual(patches[0]?.before)
  })
  it('rejects missing product and ambiguous whole-order selection', () => {
    expect(() => previewReclassification(categories, [entry], [{ entryId: 'e', itemId: 'missing' }], 'sparkling')).toThrow('missing-item')
    expect(() => previewReclassification(categories, [entry], [{ entryId: 'e' }], 'sparkling')).toThrow('select-product-details')
  })
})
