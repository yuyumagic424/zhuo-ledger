import { describe, expect, it } from 'vitest'

import { computeAccountBalance } from '../src/core/account/balance'
import type { Account, Entry } from '../src/core/model/types'

const ACCOUNT: Account = {
  id: 'acct_wechat_wallet',
  name: '微信零钱',
  kind: 'wallet',
  currency: 'CNY',
  archived: false,
  openingBalanceCents: 10000,
  balanceAsOf: '2026-11-01',
}

function entry(id: string, date: string, amountCents: number, flowType: Entry['flowType']): Entry {
  return {
    id,
    batchId: 'b',
    date,
    occurredAt: `${date}T12:00:00+08:00`,
    amountCents,
    direction: flowType === 'expense' ? 'out' : 'in',
    flowType,
    merchant: 'm',
    merchantKey: 'm',
    tags: [],
    fromAccountId: ACCOUNT.id,
    accountOrigin: 'rule',
    sourceRef: { source: 'wechat', batchId: 'b', rowNo: 1 },
    externalId: null,
    fingerprint: id,
    dedupKey: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  }
}

describe('computeAccountBalance', () => {
  it('支出减、收入加、退款加回', () => {
    const balance = computeAccountBalance(
      [
        entry('e1', '2026-11-02', 1800, 'expense'),
        entry('e2', '2026-11-03', 5000, 'income'),
        entry('e3', '2026-11-04', 1800, 'refund'),
      ],
      ACCOUNT,
    )
    expect(balance).not.toBeNull()
    expect(balance?.deltaCents).toBe(5000)
    expect(balance?.currentCents).toBe(15000)
    expect(balance?.entryCount).toBe(3)
  })

  it('期初当天及之前的流水不计入', () => {
    const balance = computeAccountBalance(
      [entry('e1', '2026-11-01', 9999, 'expense'), entry('e2', '2026-11-02', 1000, 'expense')],
      ACCOUNT,
    )
    expect(balance?.deltaCents).toBe(-1000)
  })

  it('别的账户的流水不算进来', () => {
    const other = { ...entry('e1', '2026-11-02', 5000, 'expense'), fromAccountId: 'acct_cash' }
    expect(computeAccountBalance([other], ACCOUNT)?.entryCount).toBe(0)
  })

  it('没设期初返回 null', () => {
    const bare: Account = { ...ACCOUNT, openingBalanceCents: undefined, balanceAsOf: undefined }
    expect(computeAccountBalance([], bare)).toBeNull()
  })
})
