import { describe, expect, it } from 'vitest'
import type { Category } from '../src/core/model/types'
import { categoryPath, validateCategoryTree, validateProductDetails } from '../src/core/entry/itemized'

const category = (id: string, parentId?: string): Category => ({
  id, name: id, parentId, kind: 'expense', builtin: false, hidden: false, order: 0,
})

describe('product details', () => {
  it('reconciles one transaction with multiple product details', () => {
    expect(validateProductDetails(6200, [
      { id: 'food', name: '雞胸肉', quantity: 1, unit: '盒', paidAmountCents: 5000 },
      { id: 'drink', name: '茶', quantity: 3, paidAmountCents: 1200 },
    ])).toEqual({ complete: true, errors: [] })
  })
  it('allows missing source values without inventing amounts', () => {
    expect(validateProductDetails(6200, [{ id: 'a', name: '茶' }])).toEqual({ complete: false, errors: [] })
  })
  it('rejects mismatched allocations and invalid amounts', () => {
    expect(validateProductDetails(6200, [{ id: 'a', paidAmountCents: 6500 }]).errors).toContain('allocation-mismatch')
    expect(validateProductDetails(6200, [{ id: 'a', paidAmountCents: 6000 }]).errors).toContain('allocation-mismatch')
    expect(validateProductDetails(6200, [{ id: 'a', unitPriceCents: -1 }]).errors).toContain('invalid-amount')
  })
  it('rejects duplicate identities and invalid quantities', () => {
    const result = validateProductDetails(6200, [{ id: 'a', quantity: 0 }, { id: 'a' }])
    expect(result.errors).toContain('invalid-item-id')
    expect(result.errors).toContain('invalid-quantity')
  })
})

describe('category hierarchy', () => {
  it('resolves arbitrary-depth paths', () => {
    const categories = Array.from({ length: 12 }, (_, i) => category(String(i), i ? String(i - 1) : undefined))
    expect(() => validateCategoryTree(categories)).not.toThrow()
    expect(categoryPath(categories, '11').map(c => c.id)).toEqual(categories.map(c => c.id))
  })
  it('rejects missing parents, cycles and duplicate identifiers', () => {
    expect(() => validateCategoryTree([category('a', 'missing')])).toThrow('missing-category')
    expect(() => validateCategoryTree([category('a', 'b'), category('b', 'a')])).toThrow('category-cycle')
    expect(() => validateCategoryTree([category('a'), category('a')])).toThrow('duplicate-category-id')
  })
  it('rejects duplicate sibling names, including normalization variants', () => {
    expect(() => validateCategoryTree([category('a'), { ...category('b'), name: ' A ' }])).toThrow('duplicate-category-name')
  })
  it('rejects incompatible parent kinds', () => {
    expect(() => validateCategoryTree([category('a'), { ...category('b', 'a'), kind: 'income' }])).toThrow('category-kind-mismatch')
  })
})
