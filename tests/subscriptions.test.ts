import { describe, expect, it } from 'vitest'

import { detectSubscriptions } from '../src/core/insight/subscriptions'
import type { Entry } from '../src/core/model/types'

function entry(id: string, date: string, amountCents = 2500, merchantKey = '网易云音乐'): Entry {
  return {
    id,
    batchId: 'b',
    date,
    occurredAt: `${date}T12:00:00+08:00`,
    amountCents,
    direction: 'out',
    flowType: 'expense',
    merchant: merchantKey,
    merchantKey,
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'b', rowNo: 1 },
    externalId: null,
    fingerprint: id,
    dedupKey: '',
    createdAt: `${date}T00:00:00.000Z`,
    updatedAt: `${date}T00:00:00.000Z`,
  }
}

describe('detectSubscriptions', () => {
  it('每月同额同商户、至少 3 次 → 识别为月订阅', () => {
    const items = detectSubscriptions(
      [entry('1', '2026-08-05'), entry('2', '2026-09-05'), entry('3', '2026-10-05')],
      { now: '2026-11-01' },
    )
    expect(items).toHaveLength(1)
    expect(items[0]?.cadenceDays).toBe(30)
    expect(items[0]?.nextDate.startsWith('2026-11-04')).toBe(true)
  })

  it('金额波动超过 10% 不算订阅', () => {
    const items = detectSubscriptions(
      [entry('1', '2026-08-05', 2000), entry('2', '2026-09-05', 4000), entry('3', '2026-10-05', 3000)],
      { now: '2026-11-01' },
    )
    expect(items).toEqual([])
  })

  it('不足 3 次不猜', () => {
    const items = detectSubscriptions([entry('1', '2026-09-05'), entry('2', '2026-10-05')], {
      now: '2026-11-01',
    })
    expect(items).toEqual([])
  })

  it('周订阅也能识别', () => {
    const items = detectSubscriptions(
      [
        entry('1', '2026-10-01', 1500),
        entry('2', '2026-10-08', 1500),
        entry('3', '2026-10-15', 1500),
        entry('4', '2026-10-22', 1500),
      ],
      { now: '2026-10-25' },
    )
    expect(items[0]?.cadenceDays).toBe(7)
  })

  it('间隔忽长忽短不识别', () => {
    const items = detectSubscriptions(
      [entry('1', '2026-01-01'), entry('2', '2026-03-15'), entry('3', '2026-04-02')],
      { now: '2026-05-01' },
    )
    expect(items).toEqual([])
  })
})
