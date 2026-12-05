import { describe, expect, it } from 'vitest'

import {
  categoryBuckets,
  filterByCategory,
  monthBuckets,
  totalsOf,
  yearsOf,
} from '../src/core/ledger/stats'
import { stepAnchor } from '../src/core/ledger/period'
import type { Entry } from '../src/core/model/types'

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e_1',
    txnId: 't_1',
    batchId: 'batch_1',
    date: '2026-11-01',
    occurredAt: '2026-11-01T12:00:00+08:00',
    amountCents: 1000,
    direction: 'out',
    flowType: 'expense',
    merchant: '测试',
    merchantKey: '测试',
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'manual', batchId: 'batch_1', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp_1',
    dedupKey: 'dk_1',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('totalsOf', () => {
  it('支出、退款、收入各自记账，结余按净支出算', () => {
    const totals = totalsOf([
      entry({ date: '2026-11-01', amountCents: 10000, flowType: 'expense' }),
      entry({ date: '2026-11-02', amountCents: 2000, flowType: 'refund' }),
      entry({ date: '2026-11-03', amountCents: 5000, flowType: 'income', direction: 'in' }),
      entry({ date: '2026-11-03', amountCents: 300, flowType: 'transfer' }),
    ])

    expect(totals.expenseCents).toBe(10000)
    expect(totals.refundCents).toBe(2000)
    expect(totals.incomeCents).toBe(5000)
    expect(totals.netExpenseCents).toBe(8000)
    expect(totals.balanceCents).toBe(-3000)
    expect(totals.count).toBe(4)
    expect(totals.activeDays).toBe(2)
  })

  it('空列表全为 0', () => {
    expect(totalsOf([])).toEqual({
      expenseCents: 0,
      refundCents: 0,
      incomeCents: 0,
      netExpenseCents: 0,
      balanceCents: 0,
      count: 0,
      activeDays: 0,
    })
  })
})

describe('categoryBuckets', () => {
  it('按一级分类聚合，退款冲减同分类', () => {
    const result = categoryBuckets([
      entry({ categoryId: 'cat_food', amountCents: 1000 }),
      entry({ categoryId: 'cat_food', amountCents: 2000 }),
      entry({ categoryId: 'cat_food', amountCents: 300, flowType: 'refund', direction: 'in' }),
      entry({ categoryId: 'cat_transport', amountCents: 500 }),
    ])

    expect(result.expense).toEqual([
      { categoryId: 'cat_food', amountCents: 2700, count: 2 },
      { categoryId: 'cat_transport', amountCents: 500, count: 1 },
    ])
    expect(result.incomeCents).toBe(0)
  })

  it('收入单独给，不混进支出分类', () => {
    const result = categoryBuckets([
      entry({ categoryId: 'cat_food', amountCents: 1000 }),
      entry({ categoryId: 'cat_income', amountCents: 800000, flowType: 'income', direction: 'in' }),
    ])

    expect(result.expense.map((item) => item.categoryId)).toEqual(['cat_food'])
    expect(result.incomeCents).toBe(800000)
  })

  it('没有分类的支出归到「其他」，凑不满的净额不出现', () => {
    const result = categoryBuckets([
      entry({ categoryId: undefined, amountCents: 800 }),
      entry({ categoryId: 'cat_food', amountCents: 900 }),
      entry({ categoryId: 'cat_food', amountCents: 1000, flowType: 'refund', direction: 'in' }),
    ])

    expect(result.expense).toEqual([
      { categoryId: 'cat_other', amountCents: 800, count: 1 },
    ])
  })
})

describe('monthBuckets', () => {
  it('固定 12 个月，只统计当年', () => {
    const buckets = monthBuckets(
      [
        entry({ date: '2026-01-10', amountCents: 1000 }),
        entry({ date: '2026-01-20', amountCents: 500 }),
        entry({ date: '2026-11-27', amountCents: 3000 }),
        entry({ date: '2026-11-08', amountCents: 8000, flowType: 'income', direction: 'in' }),
        entry({ date: '2025-11-27', amountCents: 9999 }),
      ],
      2026,
    )

    expect(buckets).toHaveLength(12)
    expect(buckets[0]).toEqual({ month: 1, expenseCents: 1500, incomeCents: 0, count: 2 })
    expect(buckets[10]).toEqual({ month: 11, expenseCents: 3000, incomeCents: 8000, count: 2 })
    expect(buckets[11]).toEqual({ month: 12, expenseCents: 0, incomeCents: 0, count: 0 })
  })
})

describe('yearsOf', () => {
  it('去重、升序，空账本给空数组', () => {
    expect(
      yearsOf([
        entry({ date: '2026-11-27' }),
        entry({ date: '2024-02-01' }),
        entry({ date: '2025-12-31' }),
        entry({ date: '2026-01-01' }),
      ]),
    ).toEqual([2024, 2025, 2026])
    expect(yearsOf([])).toEqual([])
  })
})

describe('filterByCategory', () => {
  const rows = [
    entry({ id: 'a', categoryId: 'cat_food' }),
    entry({ id: 'b', categoryId: 'cat_food', subCategoryId: 'cat_food_coffee' }),
    entry({ id: 'c', categoryId: 'cat_transport' }),
    entry({ id: 'd', flowType: 'income', direction: 'in', categoryId: 'cat_income' }),
  ]

  it('null 原样返回', () => {
    expect(filterByCategory(rows, null)).toEqual(rows)
  })

  it('按一级分类筛，二级也算在同一类里', () => {
    expect(filterByCategory(rows, 'cat_food').map((row) => row.id)).toEqual(['a', 'b'])
  })

  it('「收入」是独立筛选值，不会混进支出分类', () => {
    expect(filterByCategory(rows, 'income').map((row) => row.id)).toEqual(['d'])
  })
})

describe('stepAnchor 与筛选组合', () => {
  it('切月后锚点收敛，不会出现 2 月 31 日', () => {
    expect(stepAnchor('month', { year: 2026, month: 1, day: 31 }, 1)).toEqual({
      year: 2026,
      month: 2,
      day: 28,
    })
  })
})
