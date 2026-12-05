import { describe, expect, it } from 'vitest'

import { monthlyReportSelection, toMonthlyReport } from '../src/core/export/report'
import type { Entry } from '../src/core/model/types'

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e1',
    batchId: 'b',
    date: '2026-11-03',
    occurredAt: '2026-11-03T12:00:00+08:00',
    amountCents: 1800,
    direction: 'out',
    flowType: 'expense',
    merchant: '瑞幸',
    merchantKey: '瑞幸',
    categoryId: 'cat_food',
    subCategoryId: 'cat_food_coffee',
    tags: [],
    fromAccountId: 'acct_wechat_wallet',
    accountOrigin: 'rule',
    sourceRef: { source: 'wechat', batchId: 'b', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp',
    dedupKey: '',
    createdAt: '2026-11-03T00:00:00.000Z',
    updatedAt: '2026-11-03T00:00:00.000Z',
    ...overrides,
  }
}

describe('toMonthlyReport', () => {
  it('生成带 frontmatter、KPI、分类与明细的月报', () => {
    const md = toMonthlyReport([entry()], '2026-11', {
      categoryNameMap: { cat_food: '餐饮', cat_food_coffee: '咖啡' },
    })
    expect(md.startsWith('---')).toBe(true)
    expect(md).toContain('type: bz-bill-monthly')
    expect(md).toContain('# 2026-11 账单报告')
    expect(md).toContain('餐饮')
    expect(md).toContain('瑞幸')
    expect(md).toContain('18.00')
  })

  it('只统计目标月份', () => {
    const md = toMonthlyReport(
      [entry(), entry({ id: 'e2', date: '2026-10-03', occurredAt: '2026-10-03T12:00:00+08:00', merchant: '十月商户' })],
      '2026-11',
    )
    expect(md).toContain('瑞幸')
    expect(md).not.toContain('十月商户')
  })

  it('空月份也能生成，不抛错', () => {
    const md = toMonthlyReport([], '2026-11')
    expect(md).toContain('# 2026-11 账单报告')
    expect(md).toContain('没有支出')
  })

  it('明细可以限制条数', () => {
    const many = Array.from({ length: 5 }, (_, index) =>
      entry({ id: `e${index}`, merchant: `商户${index}` }),
    )
    const md = toMonthlyReport(many, '2026-11', { detailLimit: 2 })
    expect(md).toContain('商户0')
    expect(md).toContain('共 5 笔')
  })

  it('转义表格里的竖线', () => {
    const md = toMonthlyReport([entry({ merchant: 'A|B' })], '2026-11')
    expect(md).toContain('A\\|B')
  })
})

describe('monthly report selection and signed totals', () => {
  it('uses the displayed month rather than the latest date in the ledger', () => {
    const november = monthlyReportSelection('month', { year: 2026, month: 11, day: 30 })
    const december = monthlyReportSelection('day', { year: 2026, month: 12, day: 1 })
    expect(november).toEqual({ month: '2026-11', from: '2026-11-01', to: '2026-11-30' })
    expect(december?.month).toBe('2026-12')
    expect(monthlyReportSelection('year', { year: 2026, month: 11, day: 30 })).toBeNull()
    const payment = entry({ id: 'purchase', date: '2026-11-30', amountCents: 6000 })
    const refund = entry({
      id: 'refund', date: '2026-12-01', amountCents: 6000, direction: 'in',
      flowType: 'refund', refundOf: payment.id,
    })
    const ledger = [payment, refund]
    const nov = toMonthlyReport(ledger, november!.month)
    const dec = toMonthlyReport(ledger, december!.month)
    expect(nov).toContain('| 净支出 | 60.00 元 |')
    expect(nov).not.toContain('2026-12-01')
    expect(dec).toContain('| 净支出 | -60.00 元 |')
    expect(dec).toContain('| 收入 | 0.00 元 |')
    expect(dec).not.toContain('找不到对应消费')
    expect(dec).not.toContain('2026-11-30')
  })
})
