/**
 * 账户余额推算（纯函数）。
 *
 * 不做复式、不自动改余额：用户填一次「某天结束时这个账户有多少钱」，
 * 之后按账本流水推算现在应该有多少。推出来的数和银行 App 对不上，
 * 就说明中间漏了账——这才是对账的意义。
 *
 * 退款算「回到账户」，所以是加；转账/还款不进收支，也不动这个账户的推算
 * （它们的另一条腿在别的账户上，当前模型没有成对记录）。
 */

import type { Account, Entry } from '../model/types'

export interface AccountBalance {
  openingCents: number
  /** 期初之后的净变动（分） */
  deltaCents: number
  currentCents: number
  /** 参与推算的条目数 */
  entryCount: number
}

export function computeAccountBalance(
  entries: Entry[],
  account: Account,
): AccountBalance | null {
  if (account.openingBalanceCents === undefined || account.balanceAsOf === undefined) {
    return null
  }

  const openingCents = account.openingBalanceCents
  const asOf = account.balanceAsOf
  let deltaCents = 0
  let entryCount = 0

  for (const entry of entries) {
    if (entry.fromAccountId !== account.id) continue
    if (entry.date <= asOf) continue

    if (entry.flowType === 'expense') deltaCents -= entry.amountCents
    else if (entry.flowType === 'income' || entry.flowType === 'refund') {
      deltaCents += entry.amountCents
    } else {
      continue
    }
    entryCount += 1
  }

  return {
    openingCents,
    deltaCents,
    currentCents: openingCents + deltaCents,
    entryCount,
  }
}
