/**
 * 退款配对（纯函数）。
 *
 * 退款在账本里是独立一条（flowType='refund'），但用户真正想知道的是
 * 「这笔退款冲的是哪次消费」。统计上退款已经冲减了总支出，这里补的是
 * 归属关系：详情页能显示「冲销的原账」，分析页的「退款找不到原消费」
 * 才不会误报。
 *
 * 规则刻意保守：
 * - 同商户（merchantKey 精确相等），不做模糊匹配；
 * - 退款日期不早于消费日期，且不超过 30 天；
 * - 退款金额不超过消费金额（支持部分退款，一笔支出可被多次退）。
 */

import type { Entry } from '../model/types'

export interface RefundPair {
  refundId: string
  expenseId: string
  amountCents: number
  /** 1 表示金额完全相等，越小越不像 */
  score: number
}

export interface RefundPairOptions {
  /** 退款最多往回找多少天，默认 30 */
  windowDays?: number
}

const DEFAULT_WINDOW_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

function dateMs(date: string): number | null {
  const ms = Date.parse(`${date}T00:00:00Z`)
  return Number.isNaN(ms) ? null : ms
}

export function pairRefunds(entries: Entry[], opts: RefundPairOptions = {}): RefundPair[] {
  const windowDays = opts.windowDays ?? DEFAULT_WINDOW_DAYS
  const windowMs = windowDays * DAY_MS

  const expensesByMerchant = new Map<string, Entry[]>()
  for (const entry of entries) {
    if (entry.flowType !== 'expense') continue
    const list = expensesByMerchant.get(entry.merchantKey)
    if (list) list.push(entry)
    else expensesByMerchant.set(entry.merchantKey, [entry])
  }

  const pairs: RefundPair[] = []
  /** 每笔支出已经配掉的金额：一笔支出可以被多笔部分退款各配一次，但总和不能超过原额 */
  const matchedByExpense = new Map<string, number>()
  for (const refund of entries) {
    if (refund.flowType !== 'refund') continue
    if (refund.refundOf !== undefined && refund.refundOf !== '') continue

    const candidates = expensesByMerchant.get(refund.merchantKey) ?? []
    const refundMs = dateMs(refund.date)
    if (refundMs === null) continue

    let best: { expense: Entry; diff: number; days: number } | null = null
    for (const expense of candidates) {
      const expenseMs = dateMs(expense.date)
      if (expenseMs === null) continue

      const elapsed = refundMs - expenseMs
      if (elapsed < 0 || elapsed > windowMs) continue
      const already = matchedByExpense.get(expense.id) ?? 0
      if (already + refund.amountCents > expense.amountCents) continue

      const diff = expense.amountCents - already - refund.amountCents
      const days = elapsed / DAY_MS
      if (
        best === null ||
        diff < best.diff ||
        (diff === best.diff && days < best.days)
      ) {
        best = { expense, diff, days }
      }
    }

    if (best === null) continue
    const used = matchedByExpense.get(best.expense.id) ?? 0
    matchedByExpense.set(best.expense.id, used + refund.amountCents)
    pairs.push({
      refundId: refund.id,
      expenseId: best.expense.id,
      amountCents: refund.amountCents,
      score: best.expense.amountCents === 0 ? 0 : refund.amountCents / best.expense.amountCents,
    })
  }

  return pairs
}
