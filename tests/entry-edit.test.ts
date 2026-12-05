import { describe, expect, it } from 'vitest'

import { buildEntryPatch, buildTxnPatch, parseTagText } from '../src/core/entry/edit'
import type { Entry } from '../src/core/model/types'

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e_1',
    txnId: 't_1',
    batchId: 'batch_1',
    date: '2026-11-01',
    occurredAt: '2026-11-01T12:31:00+08:00',
    amountCents: 1800,
    direction: 'out',
    flowType: 'expense',
    merchant: '瑞幸咖啡',
    merchantKey: '瑞幸咖啡',
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'batch_1', rowNo: 2 },
    externalId: null,
    fingerprint: 'oldfingerprint',
    dedupKey: 'wechat|abc',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

function draft(overrides: Partial<Parameters<typeof buildEntryPatch>[1]> = {}) {
  return {
    amount: '18.00',
    date: '2026-11-01',
    time: '12:31',
    merchant: '瑞幸咖啡',
    categoryId: 'cat_food',
    subCategoryId: 'cat_food_coffee',
    note: '',
    tags: [],
    reimbursement: 'none' as const,
    ...overrides,
  }
}

describe('buildEntryPatch', () => {
  it('改金额会同步重算指纹', () => {
    const result = buildEntryPatch(entry(), draft({ amount: '25.50' }))
    expect(result.ok).toBe(true)
    expect(result.patch?.amountCents).toBe(2550)
    expect(result.patch?.fingerprint).not.toBe('oldfingerprint')
  })

  it('改日期会同时改记账日与发生时间，并保留原时分', () => {
    const result = buildEntryPatch(entry(), draft({ date: '2026-10-31' }))
    expect(result.patch?.date).toBe('2026-10-31')
    expect(result.patch?.occurredAt?.startsWith('2026-10-31T12:31')).toBe(true)
  })

  it('改商户会重算 merchantKey', () => {
    const result = buildEntryPatch(entry(), draft({ merchant: ' 瑞幸 咖啡 ' }))
    expect(result.patch?.merchant).toBe('瑞幸 咖啡')
    // merchantKey 保留词间空格（指纹自己会去掉空白），但首尾必须清掉
    expect(result.patch?.merchantKey).toBe('瑞幸 咖啡')
  })

  it('金额非法时给出可读错误', () => {
    expect(buildEntryPatch(entry(), draft({ amount: 'abc' })).errors).toContain('金额格式不对')
    expect(buildEntryPatch(entry(), draft({ amount: '0' })).errors).toContain('金额要大于 0')
  })

  it('日期或时间非法时报错', () => {
    expect(buildEntryPatch(entry(), draft({ date: '2026-02-31' })).ok).toBe(false)
    expect(buildEntryPatch(entry(), draft({ time: '99:99' })).ok).toBe(false)
  })

  it('清空备注会移除字段，二级分类必须带父级', () => {
    const cleared = buildEntryPatch(entry({ note: '公司报销' }), draft({ note: '' }))
    expect(cleared.patch?.note).toBeUndefined()

    const orphan = buildEntryPatch(entry(), draft({ categoryId: '', subCategoryId: 'cat_food_coffee' }))
    expect(orphan.ok).toBe(false)
    expect(orphan.errors).toContain('二级分类缺少父级')
  })

  it('报销状态 none 会清掉字段', () => {
    const result = buildEntryPatch(entry({ reimbursement: 'pending' }), draft({ reimbursement: 'none' }))
    expect(result.patch?.reimbursement).toBeUndefined()
  })

  it('标签去重、去空白', () => {
    const result = buildEntryPatch(entry(), draft({ tags: ['出差', '出差', ' 客户 '] }))
    expect(result.patch?.tags).toEqual(['出差', '客户'])
  })
})

describe('parseTagText', () => {
  it('中英文逗号、空格、换行都能分', () => {
    expect(parseTagText('出差, 客户 报销\n出差')).toEqual(['出差', '客户', '报销'])
  })

  it('空文本返回空数组', () => {
    expect(parseTagText('   ')).toEqual([])
  })
})

describe('buildTxnPatch（审核阶段）', () => {
  const txn = {
    id: 'b:1',
    batchId: 'b',
    sourceRef: { source: 'screenshot' as const, batchId: 'b', rowNo: 1 },
    externalId: null,
    fingerprint: 'old',
    dedupKey: '',
    occurredAt: '2026-11-27T12:31:00+08:00',
    date: '2026-11-27',
    amountCents: 1800,
    direction: 'out' as const,
    flowType: 'expense' as const,
    merchant: '瑞幸',
    merchantKey: '瑞幸',
    tags: [],
  }

  it('改金额重算指纹，单号不动', () => {
    const result = buildTxnPatch(txn, {
      amount: '25.00',
      date: '2026-11-27',
      time: '12:31',
      merchant: '瑞幸',
    })
    expect(result.ok).toBe(true)
    expect(result.patch?.amountCents).toBe(2500)
    expect(result.patch?.fingerprint).not.toBe('old')
    expect(result.patch?.dedupKey).toBeUndefined()
  })

  it('非法金额给可读错误', () => {
    const result = buildTxnPatch(txn, {
      amount: '-1',
      date: '2026-11-27',
      time: '12:31',
      merchant: '瑞幸',
    })
    expect(result.ok).toBe(false)
    expect(result.errors).toContain('金额要大于 0')
  })
})
