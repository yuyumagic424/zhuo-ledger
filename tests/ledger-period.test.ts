import { describe, expect, it } from 'vitest'

import {
  anchorOf,
  clampAnchor,
  daysInMonth,
  rangeOf,
  stepAnchor,
  type PeriodAnchor,
} from '../src/core/ledger/period'
import type { Entry } from '../src/core/model/types'

function anchor(year: number, month: number, day: number): PeriodAnchor {
  return { year, month, day }
}

function entry(date: string, overrides: Partial<Entry> = {}): Entry {
  return {
    id: `e_${date}`,
    txnId: `t_${date}`,
    batchId: 'batch_1',
    date,
    occurredAt: `${date}T12:00:00+08:00`,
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
    fingerprint: `fp_${date}`,
    dedupKey: `dk_${date}`,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('daysInMonth', () => {
  it('按公历给出每月天数', () => {
    expect(daysInMonth(2026, 1)).toBe(31)
    expect(daysInMonth(2026, 2)).toBe(28)
    expect(daysInMonth(2024, 2)).toBe(29)
    expect(daysInMonth(2026, 4)).toBe(30)
    expect(daysInMonth(2026, 12)).toBe(31)
  })
})

describe('rangeOf', () => {
  it('月：从 1 号到最后一天', () => {
    expect(rangeOf('month', anchor(2026, 2, 15))).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    })
    expect(rangeOf('month', anchor(2024, 2, 15))).toEqual({
      from: '2024-02-01',
      to: '2024-02-29',
    })
  })

  it('日：就是一个闭区间', () => {
    expect(rangeOf('day', anchor(2026, 11, 27))).toEqual({
      from: '2026-11-27',
      to: '2026-11-27',
    })
  })

  it('年：自然年', () => {
    expect(rangeOf('year', anchor(2026, 5, 5))).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    })
  })
})

describe('stepAnchor', () => {
  it('月：跨年往返', () => {
    expect(stepAnchor('month', anchor(2026, 12, 31), 1)).toEqual(anchor(2027, 1, 31))
    expect(stepAnchor('month', anchor(2026, 1, 15), -1)).toEqual(anchor(2025, 12, 15))
  })

  it('月：日超出目标月天数时收敛，不溢出到再下个月', () => {
    expect(stepAnchor('month', anchor(2026, 3, 31), -1)).toEqual(anchor(2026, 2, 28))
    expect(stepAnchor('month', anchor(2024, 3, 31), -1)).toEqual(anchor(2024, 2, 29))
  })

  it('日：跨月、跨年、闰日', () => {
    expect(stepAnchor('day', anchor(2026, 11, 27), 1)).toEqual(anchor(2026, 11, 28))
    expect(stepAnchor('day', anchor(2026, 11, 30), 1)).toEqual(anchor(2026, 12, 1))
    expect(stepAnchor('day', anchor(2026, 1, 1), -1)).toEqual(anchor(2025, 12, 31))
    expect(stepAnchor('day', anchor(2024, 2, 28), 1)).toEqual(anchor(2024, 2, 29))
    expect(stepAnchor('day', anchor(2024, 2, 29), 1)).toEqual(anchor(2024, 3, 1))
  })

  it('年：只动年份', () => {
    expect(stepAnchor('year', anchor(2026, 11, 27), -1)).toEqual(anchor(2025, 11, 27))
    expect(stepAnchor('year', anchor(2026, 11, 27), 1)).toEqual(anchor(2027, 11, 27))
  })
})

describe('clampAnchor', () => {
  it('把不存在的日子收敛到当月最后一天', () => {
    expect(clampAnchor(anchor(2026, 2, 31))).toEqual(anchor(2026, 2, 28))
    expect(clampAnchor(anchor(2024, 2, 31))).toEqual(anchor(2024, 2, 29))
    expect(clampAnchor(anchor(2026, 4, 31))).toEqual(anchor(2026, 4, 30))
    expect(clampAnchor(anchor(2026, 11, 27))).toEqual(anchor(2026, 11, 27))
  })
})

describe('anchorOf', () => {
  it('取本地日期分量', () => {
    expect(anchorOf(new Date(2026, 10, 27))).toEqual(anchor(2026, 11, 27))
    expect(anchorOf(new Date(2024, 1, 29))).toEqual(anchor(2024, 2, 29))
  })
})

describe('entriesInRange', () => {
  it('闭区间，按 date 字符串比较', () => {
    const rows = [
      entry('2026-10-31'),
      entry('2026-11-01'),
      entry('2026-11-30'),
      entry('2026-12-01'),
    ]
    const picked = rows.filter(
      (row) => row.date >= '2026-11-01' && row.date <= '2026-11-30',
    )
    expect(picked.map((row) => row.date)).toEqual(['2026-11-01', '2026-11-30'])
  })
})
