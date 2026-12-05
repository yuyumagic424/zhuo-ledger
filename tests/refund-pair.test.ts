import { describe, expect, it } from 'vitest'

import { pairRefunds } from '../src/core/refund/pair'
import type { Entry } from '../src/core/model/types'

function entry(id: string, overrides: Partial<Entry> = {}): Entry {
  return {
    id,
    batchId: 'b',
    date: '2026-11-01',
    occurredAt: '2026-11-01T12:00:00+08:00',
    amountCents: 10000,
    direction: 'out',
    flowType: 'expense',
    merchant: '京东',
    merchantKey: '京东',
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'b', rowNo: 1 },
    externalId: null,
    fingerprint: id,
    dedupKey: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('pairRefunds', () => {
  it('同商户、金额相等、退款在消费之后 → 配对', () => {
    const pairs = pairRefunds([
      entry('e1', { amountCents: 10000 }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 10000,
        date: '2026-11-05',
        occurredAt: '2026-11-05T12:00:00+08:00',
      }),
    ])
    expect(pairs).toEqual([{ refundId: 'r1', expenseId: 'e1', amountCents: 10000, score: 1 }])
  })

  it('部分退款也能配，优先金额最接近的那笔', () => {
    const pairs = pairRefunds([
      entry('e1', { amountCents: 5000 }),
      entry('e2', { amountCents: 10000 }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 9000,
        date: '2026-11-06',
        occurredAt: '2026-11-06T12:00:00+08:00',
      }),
    ])
    expect(pairs[0]?.expenseId).toBe('e2')
  })

  it('退款早于消费、超过时间窗、不同商户都不配', () => {
    expect(
      pairRefunds([
        entry('e1'),
        entry('r1', {
          flowType: 'refund',
          direction: 'in',
          amountCents: 10000,
          date: '2026-10-01',
          occurredAt: '2026-10-01T12:00:00+08:00',
        }),
      ]),
    ).toEqual([])

    expect(
      pairRefunds([
        entry('e1', { date: '2026-01-01', occurredAt: '2026-01-01T12:00:00+08:00' }),
        entry('r1', {
          flowType: 'refund',
          direction: 'in',
          amountCents: 10000,
          date: '2026-03-01',
          occurredAt: '2026-03-01T12:00:00+08:00',
        }),
      ]),
    ).toEqual([])

    expect(
      pairRefunds([
        entry('e1', { merchant: '京东', merchantKey: '京东' }),
        entry('r1', {
          flowType: 'refund',
          direction: 'in',
          merchant: '淘宝',
          merchantKey: '淘宝',
        }),
      ]),
    ).toEqual([])
  })

  it('已配过的不再重复配', () => {
    const pairs = pairRefunds([
      entry('e1'),
      entry('r1', { flowType: 'refund', direction: 'in', refundOf: 'e1' }),
    ])
    expect(pairs).toEqual([])
  })

  it('一笔支出可以被多次部分退款各配一次', () => {
    const pairs = pairRefunds([
      entry('e1', { amountCents: 10000 }),
      entry('r1', { flowType: 'refund', direction: 'in', amountCents: 3000, date: '2026-11-03' }),
      entry('r2', { flowType: 'refund', direction: 'in', amountCents: 7000, date: '2026-11-04' }),
    ])
    expect(pairs.map((pair) => pair.refundId).sort()).toEqual(['r1', 'r2'])
    expect(new Set(pairs.map((pair) => pair.expenseId))).toEqual(new Set(['e1']))
  })
})
