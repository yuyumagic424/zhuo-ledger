import { describe, expect, it } from 'vitest'

import { groupByMerchant } from '../src/core/review'
import type { Decision, Txn } from '../src/core/model/types'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'txn_1',
    batchId: 'batch_1',
    occurredAt: '2026-03-02T07:32:00+08:00',
    date: '2026-03-02',
    amountCents: 1500,
    direction: 'out',
    flowType: 'expense',
    merchant: '天豪',
    merchantKey: '天豪',
    categoryId: 'cat_other',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'batch_1', rowNo: 2 },
    externalId: null,
    fingerprint: 'fp_1',
    dedupKey: 'wechat|txn_1',
    ...overrides,
  }
}

function unknown(txnId: string, overrides: Partial<Decision> = {}): Decision {
  return {
    txnId,
    action: 'accept',
    confidence: 0.3,
    origin: 'rule',
    locked: false,
    state: 'pending',
    issueGroup: 'merchant_unknown',
    reasonText: '商户未识别，分类待确认',
    ...overrides,
  }
}

/** 造 n 笔同商户的交易 */
function repeat(n: number, base: Partial<Txn> = {}): { txns: Txn[]; decisions: Decision[] } {
  const txns: Txn[] = []
  const decisions: Decision[] = []
  for (let index = 0; index < n; index += 1) {
    const id = `${base.merchantKey ?? '天豪'}_${index}`
    txns.push(txn({ ...base, id, sourceRef: { source: 'wechat', batchId: 'batch_1', rowNo: index + 2 } }))
    decisions.push(unknown(id))
  }
  return { txns, decisions }
}

describe('groupByMerchant', () => {
  it('同商户的 11 笔合成一组，笔数与合计对得上', () => {
    const { txns, decisions } = repeat(11)
    const groups = groupByMerchant(txns, decisions)

    expect(groups).toHaveLength(1)
    expect(groups[0]!.merchantKey).toBe('天豪')
    expect(groups[0]!.count).toBe(11)
    expect(groups[0]!.totalCents).toBe(1500 * 11)
    expect(groups[0]!.txnIds).toHaveLength(11)
  })

  it('每笔金额一致时给出 uniformCents，不一致时为 undefined', () => {
    const same = repeat(4)
    expect(groupByMerchant(same.txns, same.decisions)[0]!.uniformCents).toBe(1500)

    const mixed = repeat(2)
    mixed.txns[1]!.amountCents = 3200
    expect(groupByMerchant(mixed.txns, mixed.decisions)[0]!.uniformCents).toBeUndefined()
  })

  it('时间范围取组内最早与最晚', () => {
    const txns = [
      txn({ id: 'a', occurredAt: '2026-03-05T07:00:00+08:00' }),
      txn({ id: 'b', occurredAt: '2026-01-02T07:00:00+08:00' }),
      txn({ id: 'c', occurredAt: '2026-02-10T07:00:00+08:00' }),
    ]
    const decisions = txns.map((t) => unknown(t.id))
    const group = groupByMerchant(txns, decisions)[0]!

    expect(group.firstAt).toBe('2026-01-02T07:00:00+08:00')
    expect(group.lastAt).toBe('2026-03-05T07:00:00+08:00')
  })

  it('按笔数降序，笔数相同按合计降序', () => {
    const a = repeat(3, { merchant: '天豪', merchantKey: '天豪' })
    const b = repeat(5, { merchant: '大马猴', merchantKey: '大马猴' })
    const c = repeat(5, { merchant: '贵货', merchantKey: '贵货', amountCents: 9900 })

    const groups = groupByMerchant(
      [...a.txns, ...b.txns, ...c.txns],
      [...a.decisions, ...b.decisions, ...c.decisions],
    )

    expect(groups.map((g) => g.merchantKey)).toEqual(['贵货', '大马猴', '天豪'])
  })

  it('同一商户名在支出与退款下分成两组', () => {
    const spend = repeat(2)
    const refund = repeat(1, { flowType: 'refund', direction: 'in' })
    const groups = groupByMerchant(
      [...spend.txns, ...refund.txns],
      [...spend.decisions, ...refund.decisions],
    )

    expect(groups).toHaveLength(2)
    expect(groups.map((g) => g.flowType).sort()).toEqual(['expense', 'refund'])
  })

  it('不碰删除/合并/疑似重复的行', () => {
    const txns = [
      txn({ id: 'drop_me' }),
      txn({ id: 'dup_me' }),
      txn({ id: 'keep_me' }),
    ]
    const decisions = [
      unknown('drop_me', { action: 'drop', dropReason: 'duplicate', issueGroup: undefined }),
      unknown('dup_me', { action: 'unknown', issueGroup: 'dup_suspect' }),
      unknown('keep_me'),
    ]

    const groups = groupByMerchant(txns, decisions)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.txnIds).toEqual(['keep_me'])
  })

  it('空商户名不成组（没有可分组的东西）', () => {
    const txns = [txn({ id: 'x', merchant: '', merchantKey: '' })]
    expect(groupByMerchant(txns, [unknown('x')])).toEqual([])
  })

  it('AI 已给分类时组上带 categoryId，组内不一致就取第一个', () => {
    const { txns, decisions } = repeat(3)
    txns[0]!.categoryId = 'cat_food'
    txns[0]!.subCategoryId = 'cat_food_dinein'
    decisions[0]!.origin = 'ai'
    decisions[0]!.confidence = 0.8

    const group = groupByMerchant(txns, decisions)[0]!
    expect(group.categoryId).toBe('cat_food')
    expect(group.subCategoryId).toBe('cat_food_dinein')
  })

  it('分类器的兜底 cat_other 不算「已分类」', () => {
    const { txns, decisions } = repeat(2)
    // 兜底：categoryId 被填成 cat_other，但置信度只有 0.3
    txns[0]!.categoryId = 'cat_other'
    decisions[0]!.confidence = 0.3

    expect(groupByMerchant(txns, decisions)[0]!.categoryId).toBeUndefined()
  })

  it('用户亲手改过的分类（置信 1）算已分类', () => {
    const { txns, decisions } = repeat(2)
    txns[0]!.categoryId = 'cat_medical'
    txns[0]!.subCategoryId = 'cat_medical_clinic'
    decisions[0]!.confidence = 1

    const group = groupByMerchant(txns, decisions)[0]!
    expect(group.subCategoryId).toBe('cat_medical_clinic')
  })

  it('组的 tier 跟着成员走：全员 accept 且置信 0.8 仍是 yellow', () => {
    const { txns, decisions } = repeat(2)
    for (const decision of decisions) decision.confidence = 0.8

    expect(groupByMerchant(txns, decisions)[0]!.tier).toBe('yellow')
  })

  it('decision 与 txn 对不上时跳过（不抛错）', () => {
    const txns = [txn({ id: 'real' })]
    const decisions = [unknown('ghost')]

    expect(groupByMerchant(txns, decisions)).toEqual([])
  })
})
