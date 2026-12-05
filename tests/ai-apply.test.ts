import { describe, expect, it } from 'vitest'

import { applySuggestions } from '../src/core/ai/apply'
import type { AiSuggestion } from '../src/core/ai/types'
import type { Decision, Txn } from '../src/core/model/types'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 't1',
    batchId: 'b1',
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp',
    dedupKey: '',
    occurredAt: '2026-11-01T12:00:00+08:00',
    date: '2026-11-01',
    amountCents: 1800,
    direction: 'out',
    flowType: 'expense',
    merchant: '瑞幸',
    merchantKey: '瑞幸',
    tags: [],
    ...overrides,
  }
}

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    txnId: 't1',
    action: 'accept',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'pending',
    ...overrides,
  }
}

function suggestion(overrides: Partial<AiSuggestion> = {}): AiSuggestion {
  return {
    flowType: 'expense',
    merchantKey: '瑞幸',
    categoryId: 'cat_food',
    subCategoryId: 'cat_food_coffee',
    confidence: 0.8,
    model: 'test',
    createdAt: '2026-11-27T00:00:00.000Z',
    ...overrides,
  }
}

describe('applySuggestions review 模式', () => {
  it('已有分类时不覆盖，只标冲突', () => {
    const result = applySuggestions(
      [txn({ categoryId: 'cat_shopping' })],
      [decision()],
      [suggestion()],
      { mode: 'review' },
    )
    expect(result.txns[0]?.categoryId).toBe('cat_shopping')
    expect(result.decisions[0]?.issueGroup).toBe('category_conflict')
    expect(result.decisions[0]?.reasonText).toContain('AI 建议改为')
  })

  it('AI 与现有分类一致时只更新理由', () => {
    const result = applySuggestions(
      [txn({ categoryId: 'cat_food', subCategoryId: 'cat_food_coffee' })],
      [decision()],
      [suggestion()],
      { mode: 'review' },
    )
    expect(result.txns[0]?.categoryId).toBe('cat_food')
    expect(result.decisions[0]?.issueGroup).toBeUndefined()
    expect(result.decisions[0]?.reasonText).toContain('AI 也认为是')
  })

  it('未分类的行仍然直接采纳', () => {
    const result = applySuggestions([txn({ categoryId: 'cat_other' })], [decision()], [suggestion()], {
      mode: 'review',
    })
    expect(result.txns[0]?.categoryId).toBe('cat_food')
    expect(result.txns[0]?.subCategoryId).toBe('cat_food_coffee')
  })

  it('unknown 模式不碰已有分类的行', () => {
    const result = applySuggestions(
      [txn({ categoryId: 'cat_shopping' })],
      [decision()],
      [suggestion()],
    )
    expect(result.txns[0]?.categoryId).toBe('cat_shopping')
    expect(result.decisions[0]?.issueGroup).toBeUndefined()
  })
})
